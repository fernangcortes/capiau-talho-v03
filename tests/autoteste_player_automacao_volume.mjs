// Autoteste de automacao de volume no ProgramPlayer (DOM falso).
// Execucao: node tests/autoteste_player_automacao_volume.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { amostrar, amostrarClipVolume } from "../src/ui/js/automacaoFaixa.js";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

class FakeNo {
    constructor() {
        this.connections = [];
        this.gain = { value: 0 };
        this.frequency = { value: 0 };
        this.Q = { value: 0 };
        this.threshold = { value: 0 };
        this.ratio = { value: 0 };
    }
    connect(n) { this.connections.push(n); return n; }
    disconnect() { this.connections.length = 0; }
}

class FakeContexto {
    static criados = { contextos: 0, ganhos: 0, fontes: 0 };
    constructor() {
        FakeContexto.criados.contextos++;
        this.state = "running";
        this.destination = new FakeNo();
        this.fontesCriadas = new Map();
    }
    get audioWorklet() {
        return { addModule: () => Promise.resolve() };
    }
    resume() { this.state = "running"; return Promise.resolve(); }
    createBiquadFilter() { return new FakeNo(); }
    createDynamicsCompressor() { return new FakeNo(); }
    createGain() { FakeContexto.criados.ganhos++; return new FakeNo(); }
    createMediaElementSource(el) {
        FakeContexto.criados.fontes++;
        this.fontesCriadas.set(el, (this.fontesCriadas.get(el) || 0) + 1);
        return new FakeNo();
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
        this.error = null;
        this.preload = "";
        this.preservesPitch = true;
        this.webkitPreservesPitch = true;
    }
    getAttribute(k) { return k === "src" ? this._src : null; }
    setAttribute(k, v) { if (k === "src") this._src = v; }
    removeAttribute(k) { if (k === "src") this._src = ""; }
    get currentSrc() { return this._src; }
    set src(v) { this._src = v; }
    get src() { return this._src; }
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
    removeEventListener(t, f) {
        const a = this.listeners[t];
        if (a) { const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); }
    }
    load() { this.readyState = 4; this.seeking = false; }
    play() { this.paused = false; return Promise.resolve(); }
    pause() { this.paused = true; }
    remove() {}
}

function evaluateFadeCurveStub(p, curve = "linear", tension = 0) {
    const t = Math.max(0, Math.min(1, Number(p) || 0));
    if (curve === "equal_power") return Math.sin(t * Math.PI * 0.5);
    if (curve === "logarithmic" || tension > 0) return Math.pow(t, 1 / (1 + Math.abs(tension || 0.5)));
    if (curve === "exponential" || tension < 0) return Math.pow(t, 1 + Math.abs(tension || 0.5));
    return t;
}

const stateStub = {
    activeTimelineCuts: [],
    allVideos: [
        { id: "10", proxy_path: "/proxies/v10.mp4", duration: 120 },
        { id: "11", proxy_path: "/proxies/v11.mp4", duration: 120 },
    ],
    on() {},
    emit() {},
};

const timelineStub = {
    fps: 24,
    playheadFrame: 0,
    muteHiddenTracksPlayback: false,
    transitions: [],
    tracks: [{ id: "A1", kind: "audio", volume: 1.0, muted: false }],
};

const limparModulo = (src) => src
    .replace(/^import\s.*$/gm, "")
    .replace(/^export\s+(?=(function|class|const|let|var))/gm, "")
    .replace(/^export\s*\{[^}]*\};?/gm, "");

const codigoCadeia = limparModulo(readFileSync(path.join(raiz, "src/ui/js/audioCadeia.js"), "utf8"));
const codigoPlayer = limparModulo(readFileSync(path.join(raiz, "src/ui/js/player.js"), "utf8"));

const codigo = `
const STATE = __d.state;
const CapIAuAPI = {};
const FaceManager = {};
const TIMELINE_STATE = __d.timeline;
const TIMELINE_HISTORY = { begin() {}, commit() {} };
const evaluateFadeCurve = __d.evaluateFadeCurve;
const computeAdjustmentFadeFactor = () => 1.0;
const computeClipFadeFactor = () => 1.0;
const formatRulerTimecode = () => "00:00:00:00";
const getActiveElement = () => null;
const DEFAULT_SAFE_MARGINS_CONFIG = { aspectMask: "none" };
const SAFE_MARGINS_ASPECT_PRESETS = { none: { id: "none", label: "Livre", shortLabel: "Livre", ratio: null } };
const SAFE_MARGINS_ASPECT_ORDER = ["none"];
const computeSafeMarginsGeometry = () => ({});
const RENDER_CACHE_MANAGER = null;
const themeColor = () => "#000000";
const amostrarClipVolume = __d.amostrarClipVolume;
` + codigoCadeia + "\n" + codigoPlayer + "\nglobalThis.__exports = { ProgramPlayer };\n";

const sandbox = {
    __d: { state: stateStub, timeline: timelineStub, evaluateFadeCurve: evaluateFadeCurveStub, amostrarClipVolume },
    window: { AudioContext: FakeContexto, STATE: stateStub },
    document: {
        createElement: (tag) => new FakeMedia(tag),
        getElementById: () => null,
        body: { appendChild() {}, removeChild() {} },
        addEventListener() {},
    },
    console,
    performance,
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    fetch: () => Promise.resolve(),
};

vm.createContext(sandbox);
vm.runInContext(codigo, sandbox, { filename: "player.js" });
const { ProgramPlayer } = sandbox.__exports;

function quaseIgual(a, b, msg) {
    const diff = Math.abs(a - b);
    assert.ok(diff <= 1e-6, `${msg} (obtido=${a}, esperado=${b}, |Δ|=${diff})`);
}

console.log("--- Autoteste Player Automacao de Volume ---");

const player = new ProgramPlayer();
const trackA1 = timelineStub.tracks[0];
const el = player.getAudioElement("A1");

const cutRampa = {
    id: "c_auto",
    track: "A1",
    video_id: "10",
    inFrame: 0,
    outFrame: 240, // 10s
    timelineStartFrame: 24, // inicia em 1.0s na timeline
    in: 0,
    out: 10,
    effects: [],
    keyframes: {
        volume: [
            { time_offset_s: 0.0, value: 1.0, easing: "linear" },
            { time_offset_s: 2.0, value: 0.2, easing: "linear" },
            { time_offset_s: 4.0, value: 0.8, easing: "hold" },
            { time_offset_s: 6.0, value: 0.4, easing: "linear" },
        ],
    },
};

// 1. Seek em varios instantes (inclusive antes do 1o ponto, meio da rampa, plato hold, salto, apos ultimo ponto)
{
    player.isPlaying = true;
    player.playbackSpeed = 1.0;
    const frames = [24, 36, 48, 72, 96, 120, 144, 168, 216];
    for (const f of frames) {
        player._syncSingleAudioElement(el, cutRampa, f, 1.0, trackA1, 24);
        const localT = (f - 24) / 24;
        const esperado = amostrar(cutRampa.keyframes.volume, localT, 1.0);
        quaseIgual(el.volume, esperado, `Seek frame ${f} (t=${localT}s)`);
    }
    console.log("OK 1: Seek segue faixa(t) com |Δ| <= 1e-6");
}

// 2. Loop (vai ate o fim e volta ao inicio sem AudioParam preso)
{
    player._syncSingleAudioElement(el, cutRampa, 168, 1.0, trackA1, 24);
    quaseIgual(el.volume, 0.4, "Loop antes de voltar");
    player._syncSingleAudioElement(el, cutRampa, 24, 1.0, trackA1, 24);
    quaseIgual(el.volume, 1.0, "Loop voltou para inicio (t=0)");
    player._syncSingleAudioElement(el, cutRampa, 72, 1.0, trackA1, 24);
    quaseIgual(el.volume, 0.2, "Loop no vale (t=2s)");
    console.log("OK 2: Loop reavalia faixa(t) corretamente");
}

// 3. Pausa (scrubbing parado mantém volume exato e elemento pausado)
{
    player.isPlaying = false;
    player._syncSingleAudioElement(el, cutRampa, 48, 1.0, trackA1, 24); // t = 1.0s => 0.6
    quaseIgual(el.volume, 0.6, "Pausa no frame 48 (t=1s)");
    assert.strictEqual(el.paused, true, "Elemento permanece pausado em pausa");
    console.log("OK 3: Pausa mantém el.volume = faixa(t)");
}

// 4. JKL <= 2x
{
    player.isPlaying = true;
    for (const spd of [0.5, 1.0, 1.5, 2.0]) {
        player.playbackSpeed = spd;
        player._syncSingleAudioElement(el, cutRampa, 48, 1.0, trackA1, 24);
        quaseIgual(el.volume, 0.6, `JKL velocidade ${spd}x`);
    }
    console.log("OK 4: JKL <= 2x segue faixa(t)");
}

// 5. Reverso e velocidade > 2x ficam mudos
{
    player.isPlaying = true;
    player.playbackSpeed = -1.0;
    player._syncSingleAudioElement(el, cutRampa, 48, 1.0, trackA1, 24);
    assert.strictEqual(el.volume, 0, "Reverso do player (J) deve ficar mudo");

    player.playbackSpeed = 2.5;
    player._syncSingleAudioElement(el, cutRampa, 48, 1.0, trackA1, 24);
    assert.strictEqual(el.volume, 0, "Velocidade > 2x (L duplo) deve ficar muda");

    player.playbackSpeed = 1.5;
    const cut2x = { ...cutRampa, speed: 2.0 };
    player._syncSingleAudioElement(el, cut2x, 48, 1.0, trackA1, 24);
    assert.strictEqual(el.volume, 0, "Produto playbackSpeed * clip.speed > 2x deve ficar mudo");

    const cutRev = { ...cutRampa, reverse: true };
    player.playbackSpeed = 1.0;
    player._syncSingleAudioElement(el, cutRev, 48, 1.0, trackA1, 24);
    assert.strictEqual(el.volume, 0, "Clipe reverso deve ficar mudo");
    console.log("OK 5: Reverso e velocidade > 2x permanecem mudos");
}

// 6. Combinacao: track.volume * clipVol * volume * volume_nivelador * fade * crossfade
{
    player.isPlaying = true;
    player.playbackSpeed = 1.0;
    trackA1.volume = 0.8;

    const cutA = {
        id: "cA",
        track: "A1",
        video_id: "10",
        inFrame: 0,
        outFrame: 96, // frames 0..96 (4s)
        timelineStartFrame: 0,
        in: 0,
        out: 4,
        effects: [
            { type: "volume", level: 0.9 },
            { type: "crossfade", side: "in", duration_s: 2.0, curve: "linear" },
        ],
        keyframes: {
            volume: [
                { time_offset_s: 0.0, value: 1.0, easing: "linear" },
                { time_offset_s: 2.0, value: 0.5, easing: "linear" },
            ],
            volume_nivelador: [
                { time_offset_s: 0.0, value: 0.8, easing: "linear" },
                { time_offset_s: 2.0, value: 0.6, easing: "linear" },
            ],
        },
    };
    const cutB = {
        id: "cB",
        track: "A1",
        video_id: "11",
        inFrame: 48,
        outFrame: 144,
        timelineStartFrame: 96,
        in: 2,
        out: 6,
        effects: [{ type: "volume", level: 0.85 }],
        keyframes: {
            volume: [{ time_offset_s: 0.0, value: 0.5, easing: "linear" }],
            volume_nivelador: [{ time_offset_s: 0.0, value: 0.9, easing: "linear" }],
        },
    };

    timelineStub.transitions = [{
        id: "tr1",
        kind: "audio",
        track: "A1",
        clipAId: "cA",
        clipBId: "cB",
        cutFrame: 96,
        halfAFrames: 24,
        halfBFrames: 24,
        curve: "equal_power",
        tension: 0,
    }];
    stateStub.activeTimelineCuts = [cutA, cutB];

    // Frame 84: dentro do crossfade [72, 120) -> progress = (84-72)/48 = 0.25
    // Tambem dentro do fade-in [0, 48) -> nao! tIn = 84/24 = 3.5s >= 2.0s, entao testemos tambem tIn < 2.0s no frame 36 fora da transicao
    player.syncAudioTracks(stateStub.activeTimelineCuts, 36); // t = 1.5s => fade-in = 1.5/2.0 = 0.75
    const auto36 = 0.625 * 0.65; // volume(1.5)=0.625, niv(1.5)=0.65
    const esp36 = 0.8 * 0.9 * auto36 * 0.75 * 1.0;
    quaseIgual(el.volume, esp36, "Combinacao fora da transicao (track * clipVol * volume * niv * fade)");

    // Agora frame 84 dentro da transicao (e fade-in de 4s para testar todos 5 fatores simultaneos!)
    cutA.effects[1].duration_s = 4.0;
    player.syncAudioTracks(stateStub.activeTimelineCuts, 84); // t = 3.5s (hold nas pontas => vol=0.5, niv=0.6)
    const elTr = player.getTransitionAudioElement("A1");
    const progress = (84 - 72) / 48;
    const gainA = evaluateFadeCurveStub(1 - progress, "equal_power", 0);
    const gainB = evaluateFadeCurveStub(progress, "equal_power", 0);
    const fadeIn84 = (84 / 24) / 4.0;
    const espA = 0.8 * 0.9 * (0.5 * 0.6) * fadeIn84 * gainA;
    const espB = 0.8 * 0.85 * (0.5 * 0.9) * 1.0 * gainB;
    quaseIgual(el.volume, espA, "Combinacao completa cA (com fade + crossfade + volume + nivelador)");
    quaseIgual(elTr.volume, espB, "Combinacao completa cB (par de crossfade)");
    console.log("OK 6: Produto combinado volume * volume_nivelador * fade * crossfade dentro de |Δ| <= 1e-6");
}

// 7. Clipe com timeline_start definido sem timelineStartFrame
{
    trackA1.volume = 1.0;
    const cutSemFrame = {
        id: "c_sec",
        track: "A1",
        video_id: "10",
        inFrame: 0,
        outFrame: 120,
        timeline_start: 2.0, // frame 48
        effects: [],
        keyframes: {
            volume: [
                { time_offset_s: 0.0, value: 1.0, easing: "linear" },
                { time_offset_s: 2.0, value: 0.25, easing: "linear" },
            ],
        },
    };
    player._syncSingleAudioElement(el, cutSemFrame, 72, 1.0, trackA1, 24); // t_local = (72-48)/24 = 1.0s => 0.625
    quaseIgual(el.volume, 0.625, "Fallback de timeline_start quando timelineStartFrame ausente");
    console.log("OK 7: Fallback de timeline_start validado");
}

// 8. Reforco acima de 0 dB: el.volume (<= 1) x no `reforco` = ganho pedido, sem vazar nos
{
    const nivel = (db) => Math.pow(10, db / 20);
    const est = player._estadoAudioAoVivo();
    const reforcoDe = (e) => {
        const g = est.grafos.get(e);
        return g && g.topologia.includes("reforco") ? g.nos.reforco.gain.value : 1;
    };
    const ganho = (e) => {
        assert.ok(e.volume >= 0 && e.volume <= 1, `el.volume fora de [0,1]: ${e.volume}`);
        return e.volume * reforcoDe(e);
    };
    const clipe = (id, db, extra = {}) => ({
        id, track: "A1", video_id: "10", inFrame: 0, outFrame: 96, timelineStartFrame: 0, in: 0, out: 4,
        effects: [{ type: "volume", level: nivel(db) }], ...extra,
    });
    player.isPlaying = true;
    timelineStub.transitions = [];

    for (const db of [-6, 0, 6, 13]) {
        const kf = { volume: [{ time_offset_s: 0, value: 1, easing: "linear" }, { time_offset_s: 2, value: 0.4, easing: "linear" }] };
        const c = clipe(`r${db}`, db, { keyframes: kf });
        c.effects.push({ type: "crossfade", side: "in", duration_s: 2, curve: "linear" });
        player.syncAudioTracks([c], 24);
        quaseIgual(ganho(player.audioPool.A1), nivel(db) * 0.7 * 0.5, `${db} dB com fade e automacao`);
    }
    const alto = clipe("teto", 40);
    player.syncAudioTracks([alto], 24);
    quaseIgual(ganho(player.audioPool.A1), 5.6234, "teto de +15 dB");
    trackA1.volume = 0.5;
    player.syncAudioTracks([clipe("pista", 6)], 24);
    quaseIgual(ganho(player.audioPool.A1), nivel(6) * 0.5, "volume da pista multiplica o reforco");
    trackA1.volume = 2;
    player.syncAudioTracks([clipe("pista2", 0)], 24);
    quaseIgual(ganho(player.audioPool.A1), 1, "pista acima de 1 continua parando em 0 dB");
    trackA1.volume = 1;

    // Cruzamento +13 -> +6: cada lado com o seu reforco
    const cA = clipe("xA", 13);
    const cB = clipe("xB", 6, { video_id: "11", timelineStartFrame: 96, inFrame: 48, outFrame: 144, in: 2, out: 6 });
    timelineStub.transitions = [{ id: "tx", track: "A1", clipAId: "xA", clipBId: "xB", cutFrame: 96, halfAFrames: 24, halfBFrames: 24, curve: "equal_power", tension: 0 }];
    player.syncAudioTracks([cA, cB], 84);
    quaseIgual(ganho(player.audioPool.A1), nivel(13) * Math.sin(0.75 * Math.PI / 2), "lado que sai");
    quaseIgual(ganho(player.audioTransitionPool.A1), nivel(6) * Math.sin(0.25 * Math.PI / 2), "lado que entra");
    timelineStub.transitions = [];

    // Alternar clipes reaproveita o grafo do elemento: nenhum no ou contexto novo
    const antes = { ...FakeContexto.criados };
    for (let i = 0; i < 200; i++) player.syncAudioTracks([clipe(`alt${i}`, i % 2 ? 13 : -6)], 24);
    assert.deepStrictEqual({ ...FakeContexto.criados }, antes, "200 trocas de clipe nao criam nos");

    // Contexto suspenso: toca a 0 dB pelo caminho normal, e o reforco volta quando ele acorda
    est.ctx.state = "suspended";
    est.ctx.resume = () => new Promise(() => {});
    player.liberarAudioAoVivo(player.audioPool.A1);
    player.syncAudioTracks([clipe("susp", 13)], 24);
    quaseIgual(ganho(player.audioPool.A1), 1, "suspenso: 0 dB, nunca mais baixo");
    est.ctx.state = "running";
    player.syncAudioTracks([clipe("susp", 13)], 25);
    quaseIgual(ganho(player.audioPool.A1), nivel(13), "acordou: reforco inteiro");
    console.log("OK 8: reforco acima de 0 dB no player");
}

console.log("\nTODOS OS AUTOTESTES DE AUTOMACAO DE VOLUME NO PLAYER PASSARAM!");
