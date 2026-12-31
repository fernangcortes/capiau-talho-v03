// Autoteste das pendências H1/H2 da revisão T4 do Estágio 2B (Áudio Completo).
// Cobre:
//   1. Gate preso na topologia ao vivo (audioCadeia.topologiaCadeia + ProgramPlayer._religarGrafo)
//   2. Descarte definitivo de nós WebAudio (descartarAudioAoVivo + syncAudioTracks removendo 1 e todas as pistas)
//   3. Nivelador enviando speed/reverse e _fetchPostJsonAutenticado (Bearer + retry 401) nos 4 POSTs de áudio
//   4. Opção forcar_denoise na UI (exibição proativa em trilha, envio mantendo preset, revelação por erro 400)
//   5. Escape HTML no menu de Auto-Ducking e duckTip
// Execução: node tests/autoteste_revisao_2b_t4_h1_h2.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import {
    normalizarEfeitosAudio,
    precisaGate,
    topologiaCadeia,
} from "../src/ui/js/audioCadeia.js";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ───────────────────── 1. audioCadeia.topologiaCadeia (defesa em profundidade) ─────────────────────
{
    const pSemGate = normalizarEfeitosAudio([
        { type: "audio_eq", hpf: 100, high: 2 },
        { type: "audio_dynamics", gate_db: -90, comp_ratio: 2.5 },
    ]);
    assert.strictEqual(precisaGate(pSemGate), false);
    assert.strictEqual(
        topologiaCadeia(pSemGate, true),
        "fonte>hpf>low>mid>high>comp>makeup>destino",
        "topologiaCadeia nunca deve incluir gate quando gate_db=-90"
    );

    const pDynOff = normalizarEfeitosAudio([
        { type: "audio_eq", hpf: 80 },
        { type: "audio_dynamics", disabled: true, gate_db: -40, comp_ratio: 3 },
    ]);
    assert.strictEqual(precisaGate(pDynOff), false);
    assert.ok(!topologiaCadeia(pDynOff, true).includes("gate"), "audio_dynamics disabled exclui gate mesmo com comGate=true");

    const pComGate = normalizarEfeitosAudio([
        { type: "audio_dynamics", gate_db: -40, comp_ratio: 2 },
    ]);
    assert.strictEqual(precisaGate(pComGate), true);
    assert.ok(topologiaCadeia(pComGate, true).includes("gate"), "gate ativo inclui nó gate");
    console.log("OK 1: audioCadeia.topologiaCadeia respeita precisaGate");
}

// ───────────────────── 2. ProgramPlayer: gate preso + descartarAudioAoVivo ─────────────────────
{
    class FakeNo {
        constructor(papel) {
            this.papel = papel;
            this.connections = [];
            this.gain = { value: 0 };
            this.frequency = { value: 0 };
            this.Q = { value: 0 };
            this.threshold = { value: 0 };
            this.ratio = { value: 0 };
            this.disconnects = 0;
        }
        connect(dest) {
            this.connections.push(dest);
            return dest;
        }
        disconnect() {
            this.connections.length = 0;
            this.disconnects++;
        }
    }

    class FakeGate extends FakeNo {
        constructor() {
            super("gate");
            this._params = new Map([["threshold", { value: -45 }]]);
            this.parameters = { get: (k) => this._params.get(k) };
            this.mensagens = [];
            this.port = { postMessage: (m) => this.mensagens.push(m) };
        }
    }

    class FakeAnalyser extends FakeNo {
        constructor(papel) {
            super(papel);
            this.fftSize = 2048;
            this.smoothingTimeConstant = 0;
        }
        getFloatTimeDomainData(buf) { buf.fill(0); }
    }

    class FakeContexto {
        constructor() {
            this.state = "running";
            this.destination = new FakeNo("destino");
            this.fontes = [];
            this.audioWorklet = { addModule: () => Promise.resolve() };
        }
        resume() { this.state = "running"; return Promise.resolve(); }
        createBiquadFilter() { return new FakeNo("biquad"); }
        createDynamicsCompressor() { return new FakeNo("comp"); }
        createGain() { return new FakeNo("gain"); }
        createChannelSplitter() { return new FakeNo("splitter"); }
        createAnalyser() { return new FakeAnalyser("analyser"); }
        createMediaElementSource(el) {
            const f = new FakeNo("fonte_" + (el.dataset?.trackId || "?"));
            this.fontes.push(f);
            return f;
        }
    }

    class FakeMedia {
        constructor(tag) {
            this.tagName = (tag || "audio").toUpperCase();
            this.dataset = {};
            this.listeners = {};
            this._src = "";
            this.currentTime = 0;
            this.playbackRate = 1.0;
            this.volume = 1.0;
            this.muted = false;
            this.paused = true;
            this.readyState = 4;
            this.seeking = false;
            this.removed = false;
        }
        get src() { return this._src; }
        set src(v) { this._src = v; }
        addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
        removeEventListener() {}
        load() { this.readyState = 4; }
        play() { this.paused = false; return Promise.resolve(); }
        pause() { this.paused = true; }
        remove() { this.removed = true; }
    }

    const limparModulo = (src) => src
        .replace(/^import\s.*$/gm, "")
        .replace(/^export\s+(?=(function|class|const|let|var))/gm, "")
        .replace(/^export\s*\{[^}]*\};?/gm, "");

    const codigoCadeia = limparModulo(readFileSync(path.join(raiz, "src/ui/js/audioCadeia.js"), "utf8"));
    const codigoPlayer = limparModulo(readFileSync(path.join(raiz, "src/ui/js/player.js"), "utf8"));

    const stateStub = {
        activeTimelineCuts: [],
        allVideos: [{ id: "1", proxy_path: "/proxies/v1.mp4", duration: 60 }],
        on() {},
        emit() {},
    };
    const timelineStub = {
        fps: 24,
        playheadFrame: 0,
        muteHiddenTracksPlayback: false,
        transitions: [],
        tracks: [
            { id: "A1", kind: "audio", volume: 1.0, muted: false },
            { id: "A2", kind: "audio", volume: 1.0, muted: false },
        ],
    };

    const meterEl = { id: "program-audio-meter", style: {}, classList: { add() {}, remove() {}, toggle() {} } };
    const sandbox = {
        console,
        Math,
        Set,
        Map,
        WeakMap,
        Array,
        Object,
        Number,
        String,
        Boolean,
        Promise,
        Float32Array,
        Uint8Array,
        Error,
        setTimeout,
        clearTimeout,
        requestAnimationFrame: (cb) => setTimeout(cb, 0),
        cancelAnimationFrame: (id) => clearTimeout(id),
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        AudioContext: FakeContexto,
        AudioWorkletNode: FakeGate,
        document: {
            getElementById: (id) => (id === "program-audio-meter" ? meterEl : null),
            createElement: (tag) => new FakeMedia(tag),
            querySelector: () => null,
            querySelectorAll: () => [],
            body: { appendChild() {}, removeChild() {} },
            addEventListener() {},
        },
        __d: { state: stateStub, timeline: timelineStub },
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;

    const script = `
        const STATE = __d.state;
        const CapIAuAPI = {};
        const FaceManager = {};
        const TIMELINE_STATE = __d.timeline;
        const TIMELINE_HISTORY = { begin() {}, commit() {} };
        const evaluateFadeCurve = (p) => Math.max(0, Math.min(1, p));
        const computeAdjustmentFadeFactor = () => 1.0;
        const computeClipFadeFactor = () => 1.0;
        const formatRulerTimecode = () => "00:00:00:00";
        const getActiveElement = (id) => document.getElementById(id);
        const DEFAULT_SAFE_MARGINS_CONFIG = { aspectMask: "none" };
        const SAFE_MARGINS_ASPECT_PRESETS = { none: { id: "none", label: "Livre", shortLabel: "Livre", ratio: null } };
        const SAFE_MARGINS_ASPECT_ORDER = ["none"];
        const computeSafeMarginsGeometry = () => ({});
        const RENDER_CACHE_MANAGER = null;
        const themeColor = () => "#000000";
        const amostrarClipVolume = () => 1.0;
        ${codigoCadeia}
        ${codigoPlayer}
        globalThis.__ProgramPlayer = ProgramPlayer;
    `;
    vm.runInNewContext(script, sandbox, { filename: "player_2b_t4_vm.js" });

    const player = new sandbox.__ProgramPlayer();
    player.isPlaying = true;
    const elA1 = player.getAudioElement("A1");

    // 2a. Gate liga, desliga via gate_db=-90, desliga via audio_dynamics.disabled, avança p/ só EQ / só reforço e religa
    const ctx = player._ctxAudioAoVivo();
    const est = player._estadoAudioAoVivo();
    est.gatePronto = true;

    player.aplicarAudioAoVivo(elA1, [
        { type: "audio_dynamics", gate_db: -40, comp_ratio: 2.5 },
    ]);
    const g = est.grafos.get(elA1);
    assert.ok(g && g.gate, "gate criado sob demanda");
    assert.strictEqual(g.topologia, "fonte>gate>comp>makeup>destino");

    player.aplicarAudioAoVivo(elA1, [
        { type: "audio_dynamics", gate_db: -90, comp_ratio: 2.5 },
    ]);
    assert.strictEqual(g.topologia, "fonte>comp>makeup>destino", "gate_db=-90 remove gate da topologia");

    player.aplicarAudioAoVivo(elA1, [
        { type: "audio_eq", hpf: 100 },
        { type: "audio_dynamics", disabled: true, gate_db: -40, comp_ratio: 2.5 },
    ]);
    assert.strictEqual(g.topologia, "fonte>hpf>low>mid>high>makeup>destino", "audio_dynamics disabled remove gate");

    player.aplicarAudioAoVivo(elA1, [
        { type: "volume", level: 2.0 },
    ]);
    assert.strictEqual(g.topologia, "fonte>reforco>destino", "só reforço não mantém gate preso");

    player.aplicarAudioAoVivo(elA1, [
        { type: "audio_dynamics", gate_db: -35, comp_ratio: 2.0 },
    ]);
    assert.strictEqual(g.topologia, "fonte>gate>comp>makeup>destino", "religar gate reutiliza nó existente");
    console.log("OK 2a: Gate conecta/desconecta dinamicamente sem ficar preso na topologia");

    // 2b. Descarte de pista única (com audioTransitionPool e _paresAudio) e remoção de todas as pistas
    const elA1Tr = player.getTransitionAudioElement("A1");
    const elA1ParB = new FakeMedia("audio");
    elA1ParB.dataset.trackId = "A1";
    player._paresAudio = { A1: { a: elA1, b: elA1ParB } };
    player.aplicarAudioAoVivo(elA1Tr, [{ type: "audio_eq", low: 3 }]);
    player.aplicarAudioAoVivo(elA1ParB, [{ type: "audio_eq", high: 2 }]);
    const gA1 = est.grafos.get(elA1);
    const gA1Tr = est.grafos.get(elA1Tr);
    const gA1ParB = est.grafos.get(elA1ParB);
    const gateA1 = gA1.gate;
    assert.deepEqual(gateA1.mensagens, [], "gate em uso (ou só desligado) nunca é encerrado");

    const elA2 = player.getAudioElement("A2");
    player.aplicarAudioAoVivo(elA2, [{ type: "audio_eq", mid: 1.5 }]);
    const gA2 = est.grafos.get(elA2);

    const cuts = [
        { id: "c1", track: "A1", video_id: "1", timelineStartFrame: 0, inFrame: 0, outFrame: 240, in: 0, out: 10, effects: [] },
        { id: "c2", track: "A2", video_id: "1", timelineStartFrame: 0, inFrame: 0, outFrame: 240, in: 0, out: 10, effects: [] },
    ];
    // Remove A1 (mantém A2)
    timelineStub.tracks = [{ id: "A2", kind: "audio", volume: 1.0, muted: false }];
    player.syncAudioTracks(cuts, 10);

    assert.strictEqual(gA1.nos.fonte.connections.length, 0, "fonte de A1 desconectada sem reconectar ao medidor");
    assert.deepEqual(gateA1.mensagens, ["encerrar"], "descarte encerra o processador do gate");
    assert.strictEqual(gA1Tr.nos.fonte.connections.length, 0, "fonte de transição A1 desconectada");
    assert.strictEqual(gA1ParB.nos.fonte.connections.length, 0, "fonte do par B de A1 desconectada");
    assert.strictEqual(est.grafos.has(elA1), false, "elA1 removido do WeakMap grafos");
    assert.strictEqual(est.grafos.has(elA1Tr), false, "elA1Tr removido do WeakMap grafos");
    assert.strictEqual(est.grafos.has(elA1ParB), false, "elA1ParB removido do WeakMap grafos");
    assert.strictEqual(est.ativos.has(gA1), false);
    assert.strictEqual(est.ativos.has(gA1Tr), false);
    assert.strictEqual(est.ativos.has(gA1ParB), false);
    assert.strictEqual(est.grafos.has(elA2), true, "A2 permanece ativa");

    // Remove todas as pistas e limpa cuts (garante descarte mesmo com cuts vazio!)
    timelineStub.tracks = [];
    player.syncAudioTracks([], 10);
    assert.strictEqual(gA2.nos.fonte.connections.length, 0, "fonte de A2 desconectada mesmo com cuts=[]");
    assert.strictEqual(est.grafos.has(elA2), false, "elA2 removido do WeakMap grafos");
    assert.strictEqual(est.ativos.size, 0, "nenhum grafo ativo restante");
    assert.strictEqual(Object.keys(player.audioPool).length, 0);
    console.log("OK 2b: descartarAudioAoVivo + syncAudioTracks sem retenção/reconexão");
}

// ───────────────────── 2c. Worklet do gate: só o aviso do descarte encerra o processador ─────────────────────
{
    let Gate = null;
    vm.runInNewContext(readFileSync(path.join(raiz, "src/ui/js/audioGateWorklet.js"), "utf8"), {
        AudioWorkletProcessor: class { constructor() { this.port = {}; } },
        registerProcessor: (_nome, classe) => { Gate = classe; },
        sampleRate: 48000,
    });
    const gate = new Gate();
    const params = { threshold: [-45], attack: [0.005], release: [0.08] };
    const bloco = () => [[new Float32Array(128)]];
    assert.strictEqual(gate.process(bloco(), bloco(), params), true);
    assert.strictEqual(gate.process([[]], bloco(), params), true, "clipe pausado (sem entrada) mantém o gate vivo");
    gate.port.onmessage({ data: "encerrar" });
    assert.strictEqual(gate.process(bloco(), bloco(), params), false, "após o descarte o processador termina");
    console.log("OK 2c: processador do gate encerra só no descarte");
}

// ───────────────────── 3, 4 e 5. Nivelador speed/reverse, Auth 401 retry, forcar_denoise e escapeHtml ─────────────────────
{
    const noopEl = () => ({
        style: {},
        dataset: {},
        classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
        addEventListener() {},
        removeEventListener() {},
        querySelector() { return null; },
        querySelectorAll() { return []; },
        appendChild() {},
        remove() {},
        getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 300 }; },
    });

    const menuItems = [];
    const fakeDoc = {
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: () => {
            const el = noopEl();
            el.innerHTML = "";
            el.children = [];
            el.querySelector = (sel) => (sel === ".menu-submenu" ? noopEl() : null);
            el.appendChild = (child) => { el.children.push(child); menuItems.push(child); };
            return el;
        },
        addEventListener() {},
        body: noopEl(),
    };
    const storeMem = new Map();
    globalThis.document = fakeDoc;
    globalThis.localStorage = {
        getItem: (k) => (storeMem.has(k) ? storeMem.get(k) : null),
        setItem: (k, v) => { storeMem.set(k, String(v)); },
        removeItem: (k) => { storeMem.delete(k); },
    };
    globalThis.window = {
        addEventListener() {},
        removeEventListener() {},
        showToast() {},
        localStorage: globalThis.localStorage,
        player: { programPlayer: null },
    };

    const { STATE } = await import("../src/ui/js/state.js");
    const { TIMELINE_STATE } = await import("../src/ui/js/timelineState.js");
    const { CapIAuAPI } = await import("../src/ui/js/api.js");
    const { CapiauTimelineInteraction } = await import("../src/ui/js/timelineInteraction.js");

    // Stub determinístico de token local (com rotação após clearLocalToken)
    let tokenSeq = 1;
    const origGetAuthHeaders = CapIAuAPI.getAuthHeaders;
    const origClearLocalToken = CapIAuAPI.clearLocalToken;
    CapIAuAPI.clearLocalToken = () => { tokenSeq++; };
    CapIAuAPI.getAuthHeaders = async (extra = {}, _forceRefresh = false) => ({
        ...extra,
        Authorization: `Bearer tok-${tokenSeq}`,
    });

    try {
        TIMELINE_STATE.fps = 24;
        TIMELINE_STATE.setTracks([
            { id: "V1", name: "Vídeo", kind: "video" },
            { id: "A1", name: "Voz", kind: "audio", audioRole: "voice" },
            { id: "A2", name: "Música", kind: "audio", audioRole: "music" },
        ]);
        STATE.allVideos = [
            { id: 10, category: "depoimento", duration: 30 },
            { id: 20, category: "trilha", duration: 30 },
        ];
        STATE.activeTimelineCuts = [
            { id: "v_cut", track: "A1", type: "video", video_id: 10, timelineStartFrame: 0, inFrame: 0, outFrame: 240, in: 0, out: 10, speed: 1.5, reverse: true, effects: [] },
            { id: "m_cut", track: "A2", type: "video", video_id: 20, timelineStartFrame: 0, inFrame: 0, outFrame: 240, in: 0, out: 10, speed: 1.0, reverse: false, effects: [] },
        ];

        const fakeCanvas = noopEl();
        fakeCanvas.ownerDocument = fakeDoc;
        const inter = new CapiauTimelineInteraction({ canvas: fakeCanvas, requestRedraw() {} });

        // 3a. Nivelador envia speed/reverse e Authorization: Bearer com retry em 401
        const chamadas = [];
        let falharPrimeira = true;
        inter._fetchAudioAutoDuble = async (url, init) => {
            chamadas.push({ url, headers: init.headers, body: JSON.parse(init.body) });
            if (falharPrimeira && url === "/api/audio/nivelador") {
                falharPrimeira = false;
                return { ok: false, status: 401, json: async () => ({ detail: "unauthorized" }) };
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    ok: true,
                    points: [{ time_offset_s: 0, value: 0.8, easing: "linear" }],
                    keyframes_meta: { origem: "nivelador", params: { modo: "baixar" } },
                }),
            };
        };

        const okNiv = await inter._aplicarNiveladorAudio("v_cut", "v_cut");
        assert.strictEqual(okNiv, true);
        assert.strictEqual(chamadas.length, 2, "401 dispara retry automático com novo token");
        assert.strictEqual(chamadas[0].headers.Authorization, "Bearer tok-1");
        assert.strictEqual(chamadas[1].headers.Authorization, "Bearer tok-2");
        assert.strictEqual(chamadas[1].body.speed, 1.5, "nivelador envia speed");
        assert.strictEqual(chamadas[1].body.reverse, true, "nivelador envia reverse");

        // 3b. Ducking envia Authorization: Bearer (usa voz não-reversa)
        chamadas.length = 0;
        const okDuck = await inter._aplicarDuckingAudio("m_cut", "m_cut", [{ ...STATE.activeTimelineCuts[0], reverse: false }]);
        assert.strictEqual(okDuck, true);
        assert.strictEqual(chamadas[0].url, "/api/audio/ducking");
        assert.strictEqual(chamadas[0].headers.Authorization, "Bearer tok-2");

        // 4a. forcar_denoise: exibição proativa em categoria trilha + preset com denoise
        const forcarWrap = { style: { display: "none" }, dataset: {} };
        const forcarCheck = { checked: true };
        const btnApl = { disabled: false, innerHTML: "Aplicar" };
        const btnPrev = { disabled: false, innerHTML: "Prever 15 s" };
        const saidaPrev = { innerHTML: "" };
        const containerTrilha = {
            isConnected: true,
            querySelector(sel) {
                if (sel === "#adj-ar-forcar-denoise-wrap") return forcarWrap;
                if (sel === "#adj-ar-forcar-denoise") return forcarCheck;
                if (sel === "#adj-ar-aplicar") return btnApl;
                if (sel === "#adj-ar-previa") return btnPrev;
                if (sel === "#adj-ar-previa-out") return saidaPrev;
                if (sel === "#adj-ar-preset") return { value: "resgate_estourado" };
                if (sel === "#adj-ar-reparo") return { checked: true };
                if (sel === "#adj-ar-ia") return { checked: false };
                if (sel === "#adj-ar-fala") return { checked: true };
                if (sel === "#adj-ar-loudnorm") return { checked: true };
                if (sel === "#adj-ar-limitador") return { checked: true };
                if (sel === "#adj-ar-lufs") return { value: "-16" };
                if (sel === "#adj-ar-teto") return { value: "-1.5" };
                if (sel === 'input[name="adj-ar-motor"]:checked') return { value: "local" };
                return null;
            },
            querySelectorAll() { return []; },
        };

        assert.strictEqual(inter._categoriaAudioSemFala(STATE.activeTimelineCuts[1]), "trilha");
        assert.strictEqual(inter._opcoesTemDenoise({ reparo: true, loudnorm: true, limitador: true, lufs: -16, teto: -1.5 }, "resgate_estourado"), true);
        const opTrilha = inter._lerOpcoesAudioRender(containerTrilha);
        assert.strictEqual(opTrilha.forcar_denoise, true);
        const corpoTrilha = inter._montarCorpoRender(opTrilha, 0, 10, false);
        assert.strictEqual(corpoTrilha.preset, "resgate_estourado", "forcar_denoise não muda preset para custom");
        assert.strictEqual(corpoTrilha.forcar_denoise, true, "forcar_denoise enviado no payload");

        // 4b. aplicarRenderAudio e _tocarPreviaAudioRender enviam Authorization + revelam #adj-ar-forcar-denoise-wrap em HTTP 400
        forcarWrap.style.display = "none";
        forcarWrap.dataset = {};
        forcarCheck.checked = false;
        const chamadasRender = [];
        inter._fetchRenderDuble = async (url, init) => {
            chamadasRender.push({ url, headers: init.headers, body: JSON.parse(init.body) });
            return {
                ok: false,
                status: 400,
                json: async () => ({ detail: "Denoise bloqueado para material sem fala. Passe 'forcar_denoise=true'." }),
            };
        };

        await inter.aplicarRenderAudio(containerTrilha, "m_cut");
        assert.strictEqual(chamadasRender[0].headers.Authorization, "Bearer tok-2");
        assert.strictEqual(forcarWrap.style.display, "", "aplicarRenderAudio revela forcar_denoise após HTTP 400");
        assert.strictEqual(forcarWrap.dataset.reveladoPorErro, "1");
        assert.strictEqual(inter._estadoForcarDenoise("m_cut").revelado, true, "revelação sobrevive ao redesenho do painel");

        forcarWrap.style.display = "none";
        forcarWrap.dataset = {};
        await inter._tocarPreviaAudioRender(containerTrilha, "m_cut");
        assert.strictEqual(chamadasRender[1].headers.Authorization, "Bearer tok-2");
        assert.strictEqual(forcarWrap.style.display, "", "_tocarPreviaAudioRender revela forcar_denoise após HTTP 400");

        // 4c. O filtro do Inspetor não pode reexibir a linha fora de contexto (com ou sem busca)
        const linha = (fora) => ({
            dataset: { controlId: "ar_forcar_denoise", foraDeContexto: fora }, style: { display: "none" },
            classList: { add() {}, remove() {} },
            querySelector: () => ({ textContent: "Forçar denoise em mídia sem fala" }),
        });
        const linhaFora = linha("1");
        const linhaDentro = linha("0");
        const secao = {
            dataset: { sectionId: "audio_render" }, style: {},
            querySelector: () => null, querySelectorAll: () => [linhaFora, linhaDentro],
        };
        const painelFiltro = { ownerDocument: fakeDoc, querySelectorAll: () => [secao], appendChild() {} };
        const getElFiltro = fakeDoc.getElementById;
        fakeDoc.getElementById = (id) => (id === "adjustments-panel-content" ? painelFiltro : null);
        for (const busca of ["", "denoise"]) {
            linhaFora.style.display = "";
            linhaDentro.style.display = "none";
            inter._filterAdjustmentsBySearch(busca);
            assert.strictEqual(linhaFora.style.display, "none", `busca "${busca}": linha fora de contexto segue oculta`);
            assert.strictEqual(linhaDentro.style.display, "", `busca "${busca}": linha em contexto aparece`);
        }
        fakeDoc.getElementById = getElFiltro;

        // 5. Escape HTML no inspetor (duckTip) e no menu de Auto-Ducking com ID de pista malicioso
        const idMalicioso = 'A1<img src=x onerror=alert(1)>';
        TIMELINE_STATE.setTracks([
            { id: idMalicioso, name: "Voz", kind: "audio", audioRole: "voice" },
            { id: "A2", name: "Música", kind: "audio", audioRole: "music" },
        ]);
        STATE.activeTimelineCuts = [
            { id: "v_xss", track: idMalicioso, type: "video", video_id: 10, timelineStartFrame: 0, inFrame: 0, outFrame: 120, in: 0, out: 5, effects: [] },
            { id: "m_xss", track: "A2", type: "video", video_id: 20, timelineStartFrame: 0, inFrame: 0, outFrame: 120, in: 0, out: 5, effects: [] },
        ];

        let htmlPainel = "";
        const fakePanel = {
            ownerDocument: fakeDoc,
            set innerHTML(v) { htmlPainel = String(v); },
            get innerHTML() { return htmlPainel; },
            querySelector: () => null,
            querySelectorAll: () => [],
            body: { appendChild() {}, removeChild() {} },
            addEventListener() {},
        };
        fakeDoc.getElementById = (id) => (id === "adjustments-panel-content" ? fakePanel : null);
        inter.renderAdjustmentsPanel(STATE.activeTimelineCuts[1]);
        assert.ok(!htmlPainel.includes("<img src=x onerror=alert(1)>"), "duckTip escapa HTML malicioso");
        assert.ok(htmlPainel.includes("&lt;img src=x onerror=alert(1)&gt;"), "duckTip contém entidades HTML escapadas");

        // Menu de contexto
        const origGetEl = fakeDoc.getElementById;
        menuItems.length = 0;
        const fakeBody = noopEl();
        const appended = [];
        fakeBody.appendChild = (el) => appended.push(el);
        fakeDoc.body = fakeBody;
        fakeDoc.getElementById = () => null;
        inter.showClipContextMenu(10, 10, STATE.activeTimelineCuts[1], 0);
        const htmlMenu = menuItems.map(m => m.innerHTML || "").join("\n");
        assert.ok(!htmlMenu.includes("<img src=x onerror=alert(1)>"), "menu de Auto-Ducking escapa HTML malicioso");
        assert.ok(htmlMenu.includes("&lt;img src=x onerror=alert(1)&gt;"), "menu de Auto-Ducking contém entidades HTML escapadas");
        fakeDoc.getElementById = origGetEl;

        console.log("OK 3-5: Nivelador speed/reverse, auth 401 retry, forcar_denoise UI e escapeHtml validados");
    } finally {
        CapIAuAPI.getAuthHeaders = origGetAuthHeaders;
        CapIAuAPI.clearLocalToken = origClearLocalToken;
    }
}

console.log("autoteste_revisao_2b_t4_h1_h2.mjs: TODAS as verificacoes passaram!");
