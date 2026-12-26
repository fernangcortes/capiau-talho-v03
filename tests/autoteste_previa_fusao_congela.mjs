// tests/autoteste_previa_fusao_congela.mjs
// Item 1 de docs/DEFEITOS_DO_TALHO_2026-12-25.md — a prévia tocando de uma fusão tem de
// segurar o mesmo número de quadros que o arquivo exportado.
//
// Regra (paridade com o export, `tpad=clone`): enquanto o instante pedido do arquivo está preso
// no limite (começo do arquivo / `in` com hard_boundaries na cabeça do plano que entra; fim do
// arquivo / `out` com hard_boundaries na cauda do que sai), o <video> fica PAUSADO naquele
// quadro. Quando a agulha passa do ponto, dá play sem salto.
//
// O "relógio" abaixo imita o navegador: a cada quadro da timeline, um <video> que não está
// pausado avança `playbackRate / fps` segundos.

// 14. Teto Mútuo Cruzado e Margem Tátil em Clipes Assimétricos
// 15. Persistência e Ponte SQLite (timelinePersistencia.js e sequence_json)
// 16. Grafo FFmpeg de Vídeo (grafo_video.py sem encurtamento de timeline e com sincronia estrita)

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ── Polyfills de ambiente de navegador para execução em Node.js ESM ──
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
};
globalThis.localStorage = {
    _data: {},
    getItem(k) { return this._data[k] || null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; },
    clear() { this._data = {}; }
};
globalThis.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) });

const domRegistry = {};
function makeEl(id) {
    const el = {
        id: id || "",
        style: {
            display: "",
            position: "",
            inset: "",
            pointerEvents: "",
            opacity: "",
            zIndex: "",
            backgroundColor: "",
            transform: "",
            cursor: "",
            getPropertyValue(k) { return this[k] || null; },
            setProperty(k, v) { this[k] = String(v); },
            removeProperty(k) { delete this[k]; }
        },
        innerHTML: "",
        textContent: "",
        dataset: {},
        value: "",
        children: [],
        classList: {
            _classes: new Set(),
            add(c) { this._classes.add(c); },
            remove(c) { this._classes.delete(c); },
            contains(c) { return this._classes.has(c); },
            toggle(c, force) {
                if (force === true) { this._classes.add(c); return true; }
                if (force === false) { this._classes.delete(c); return false; }
                if (this._classes.has(c)) { this._classes.delete(c); return false; }
                this._classes.add(c); return true;
            }
        },
        setAttribute(k, v) { el[k] = v; },
        getAttribute(k) { return el[k] ?? null; },
        appendChild(child) {
            el.children.push(child);
            if (child && child.id) domRegistry[child.id] = child;
        },
        removeChild(child) {
            const idx = el.children.indexOf(child);
            if (idx >= 0) el.children.splice(idx, 1);
        },
        currentTime: 0,
        duration: 10,
        readyState: 4,
        paused: true,
        playbackRate: 1.0,
        load() {},
        play() { this.paused = false; return Promise.resolve(); },
        pause() { this.paused = true; },
        addEventListener() {},
        removeEventListener() {},
        querySelector(sel) {
            if (sel.startsWith("#")) {
                const searchId = sel.slice(1);
                return domRegistry[searchId] || el.children.find(c => c.id === searchId) || null;
            }
            return null;
        },
        querySelectorAll() { return []; }
    };
    return el;
}

const drawnOperations = [];
const canvasStub = {
    getContext: () => ({
        save() { drawnOperations.push({ op: "save" }); },
        restore() { drawnOperations.push({ op: "restore" }); },
        beginPath() { drawnOperations.push({ op: "beginPath" }); },
        rect(x, y, w, h) { drawnOperations.push({ op: "rect", x, y, w, h }); },
        clip() { drawnOperations.push({ op: "clip" }); },
        fillRect(x, y, w, h) { drawnOperations.push({ op: "fillRect", x, y, w, h }); },
        strokeRect(x, y, w, h) { drawnOperations.push({ op: "strokeRect", x, y, w, h }); },
        setLineDash(dash) { drawnOperations.push({ op: "setLineDash", dash }); },
        fill() { drawnOperations.push({ op: "fill" }); },
        stroke() { drawnOperations.push({ op: "stroke" }); },
        measureText: (text) => ({ width: text ? text.length * 6 : 40 }),
        fillText(text, x, y) { drawnOperations.push({ op: "fillText", text, x, y }); },
        scale() {},
        clearRect() {},
        moveTo(x, y) { drawnOperations.push({ op: "moveTo", x, y }); },
        lineTo(x, y) { drawnOperations.push({ op: "lineTo", x, y }); },
        closePath() { drawnOperations.push({ op: "closePath" }); },
        roundRect(x, y, w, h, r) { drawnOperations.push({ op: "roundRect", x, y, w, h }); }
    }),
    ownerDocument: null,
    parentNode: { getBoundingClientRect: () => ({ width: 1000, height: 400 }) },
    style: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 400 }),
    addEventListener: () => {},
    removeEventListener: () => {}
};

globalThis.document = {
    defaultView: globalThis,
    getElementById: (id) => {
        if (id === "timeline-canvas") return canvasStub;
        if (!domRegistry[id]) domRegistry[id] = makeEl(id);
        return domRegistry[id];
    },
    createElement: (tag) => makeEl(null),
    querySelector: (sel) => {
        if (sel.startsWith("#")) return globalThis.document.getElementById(sel.slice(1));
        return null;
    },
    querySelectorAll: () => [],
    body: { appendChild: (el) => { if (el && el.id) domRegistry[el.id] = el; } }
};
canvasStub.ownerDocument = globalThis.document;

const toasts = [];
globalThis.showToast = (msg, type) => toasts.push([msg, type]);

const { STATE } = await import("../src/ui/js/state.js");
const { TIMELINE_STATE } = await import("../src/ui/js/timelineState.js");
const { ProgramPlayer } = await import("../src/ui/js/player.js");

const FPS = 30;
const EPS = 1e-6;
TIMELINE_STATE.fps = FPS;
STATE.allVideos = [{ id: "vid_t", duration: 100, proxy_path: "/dummy_stream.mp4" }];

/** <video> de mentira que anda sozinho quando não está pausado, como o do navegador. */
function criarVideo(duracaoS) {
    const el = makeEl(null);
    el.duration = duracaoS;
    el.seeking = false;
    el.playbackRate = 1;
    el.paused = true;
    const playOriginal = el.play;
    el.play = function () {
        // Regra do HTML: play() num vídeo que acabou volta para o começo.
        if (this.currentTime >= this.duration - EPS) this.currentTime = 0;
        return playOriginal.call(this);
    };
    el.avancar = function (segundos) {
        if (this.paused) return;
        this.currentTime = Math.min(this.duration, this.currentTime + segundos * this.playbackRate);
        if (this.currentTime >= this.duration - EPS) this.paused = true; // "ended"
    };
    return el;
}

function criarPlano(extra = {}) {
    return Object.assign({
        id: "c_b", track: "V1", video_id: "vid_t", effects: [],
        timelineStartFrame: 60, inFrame: 0, outFrame: 60, in: 0, speed: 1,
    }, extra);
}

/**
 * Toca de `de` até `ate` (quadros da timeline). A cada quadro: sincroniza o buffer e anota o
 * que o espectador veria (instante do arquivo + se estava parado); depois deixa o relógio andar.
 */
function tocar(player, el, plano, de, ate, { aquecer = true, duracaoMidia = 100 } = {}) {
    if (aquecer) player._prepareBuffer(el, plano, de, false);
    player.isPlaying = true;
    const linhas = [];
    for (let f = de; f <= ate; f++) {
        player._prepareBuffer(el, plano, f, true);
        linhas.push({ f, t: el.currentTime, parado: el.paused, alvo: player._targetSecondsFor(plano, f), taxa: el.playbackRate });
        el.avancar(1 / FPS);
    }
    return linhas;
}

let total = 0;
const falhas = [];
function caso(titulo, fn) {
    total++;
    console.log(`▶ [Caso ${total}] ${titulo}`);
    try { fn(); console.log("  ✓ ok\n"); }
    catch (err) { falhas.push(`Caso ${total}: ${err.message}`); console.error(`  ✗ FALHA: ${err.message}\n`); }
}

const meiaFusao = FPS / 2; // fusão de 1 s: 15 quadros de cada lado

caso("Cabeça: plano que entra começa no quadro 0 do arquivo — fica parado na primeira metade da fusão", () => {
    const player = new ProgramPlayer();
    const el = criarVideo(100);
    const b = criarPlano();
    const linhas = tocar(player, el, b, 60 - meiaFusao, 60 + 10);
    const antes = linhas.filter(l => l.f < 60);
    assert.equal(antes.length, meiaFusao);
    for (const l of antes) {
        assert.ok(Math.abs(l.t - 0) < EPS, `quadro ${l.f}: o arquivo devia estar em 0 e está em ${l.t.toFixed(3)} s`);
        assert.ok(l.parado, `quadro ${l.f}: o vídeo devia estar pausado`);
    }
    // Depois do ponto: anda junto com a agulha, sem salto.
    for (const l of linhas.filter(l => l.f > 60)) {
        assert.ok(Math.abs(l.t - l.alvo) <= 1.5 / FPS, `quadro ${l.f}: t=${l.t.toFixed(3)} alvo=${l.alvo.toFixed(3)}`);
        assert.ok(!l.parado, `quadro ${l.f}: devia estar tocando`);
    }
    // Nunca volta para trás.
    for (let i = 1; i < linhas.length; i++) assert.ok(linhas[i].t >= linhas[i - 1].t - EPS, `voltou no quadro ${linhas[i].f}`);
});

caso("Cabeça com fusão de 3 s: 45 quadros parados, sem pulo para trás", () => {
    const player = new ProgramPlayer();
    const el = criarVideo(100);
    const b = criarPlano();
    const linhas = tocar(player, el, b, 60 - 45, 60 + 5);
    const parados = linhas.filter(l => l.f <= 60 && Math.abs(l.t) < EPS).length;
    assert.equal(parados, 46, "45 quadros da metade + o primeiro quadro do plano");
    for (let i = 1; i < linhas.length; i++) assert.ok(linhas[i].t >= linhas[i - 1].t - EPS, `pulou para trás no quadro ${linhas[i].f}`);
});

caso("Cabeça com sobra no arquivo (fusão com folga) continua tocando desde o primeiro quadro", () => {
    const player = new ProgramPlayer();
    const el = criarVideo(100);
    const b = criarPlano({ in: 2, inFrame: 60, outFrame: 120 }); // 2 s de folga
    const linhas = tocar(player, el, b, 60 - meiaFusao, 60 + 5);
    for (const l of linhas) {
        assert.ok(!l.parado, `quadro ${l.f}: com folga o vídeo toca desde o começo da fusão`);
        assert.ok(Math.abs(l.t - l.alvo) <= 1.5 / FPS, `quadro ${l.f}: t=${l.t.toFixed(3)} alvo=${l.alvo.toFixed(3)}`);
    }
    assert.ok(Math.abs(linhas[0].t - (2 - 0.5)) < 0.05, "começa 0,5 s antes do `in`");
});

caso("Cabeça com hard_boundaries: preso no `in` do plano mesmo havendo arquivo antes", () => {
    const player = new ProgramPlayer();
    const el = criarVideo(100);
    const b = criarPlano({ in: 2, inFrame: 60, outFrame: 120, hard_boundaries: true });
    const linhas = tocar(player, el, b, 60 - meiaFusao, 60 + 6);
    for (const l of linhas.filter(l => l.f < 60)) {
        assert.ok(Math.abs(l.t - 2) < EPS && l.parado, `quadro ${l.f}: devia estar parado em 2 s (t=${l.t.toFixed(3)}, parado=${l.parado})`);
    }
    for (const l of linhas.filter(l => l.f > 60)) assert.ok(Math.abs(l.t - l.alvo) <= 1.5 / FPS);
});

caso("Cabeça com velocidade 2x: parado até a agulha passar, depois toca a 2x", () => {
    const player = new ProgramPlayer();
    const el = criarVideo(100);
    const b = criarPlano({ speed: 2, outFrame: 120 });
    const linhas = tocar(player, el, b, 60 - meiaFusao, 60 + 8);
    for (const l of linhas.filter(l => l.f < 60)) assert.ok(Math.abs(l.t) < EPS && l.parado, `quadro ${l.f}: t=${l.t.toFixed(3)} parado=${l.parado}`);
    const depois = linhas.filter(l => l.f > 62);
    for (const l of depois) {
        assert.ok(Math.abs(l.t - l.alvo) <= 2.5 / FPS, `quadro ${l.f}: t=${l.t.toFixed(3)} alvo=${l.alvo.toFixed(3)}`);
        assert.ok(Math.abs(l.taxa - 2) < 0.3, `taxa ${l.taxa}`);
    }
});

caso("Cauda: plano que sai usa o arquivo até o fim — fica parado no último quadro, não volta ao começo", () => {
    const player = new ProgramPlayer();
    const durS = 60 / FPS;
    const el = criarVideo(durS);
    const a = criarPlano({ id: "c_a", timelineStartFrame: 0, inFrame: 0, outFrame: 60, in: 0, mediaDurationFrames: 60 });
    const linhas = tocar(player, el, a, 60 - 5, 60 + meiaFusao);
    const cauda = linhas.filter(l => l.f >= 60);
    for (const l of cauda) {
        assert.ok(Math.abs(l.t - durS) < 1.5 / FPS, `quadro ${l.f}: devia estar no fim (${durS.toFixed(3)} s) e está em ${l.t.toFixed(3)} s`);
    }
});

/**
 * Quadro do arquivo que o navegador mostra num instante `t`: o quadro cujo intervalo [k/FPS, (k+1)/FPS) contém `t`.
 * O plano [in, out) tem como último quadro `out·FPS − 1`; o `tpad=clone` do export congela esse quadro.
 */
const quadroMostrado = (t) => Math.floor(t * FPS + 1e-6);
/**
 * O instante tem folga (0,5 ms) dos dois lados do quadro: buscar exatamente no começo dele (ou no começo do
 * seguinte) pode cair no quadro vizinho por arredondamento do tempo do navegador.
 */
const dentroDoQuadro = (t) => { const k = quadroMostrado(t); return t - k / FPS >= 0.0005 && (k + 1) / FPS - t >= 0.0005; };

function conferirCaudaCongelada(linhas, ultimoQuadro, de) {
    for (const l of linhas.filter(l => l.f >= de)) {
        assert.equal(quadroMostrado(l.t), ultimoQuadro, `quadro ${l.f}: devia mostrar o quadro ${ultimoQuadro} do arquivo (último de dentro do plano) e mostra o ${quadroMostrado(l.t)} (t=${l.t.toFixed(4)})`);
        assert.ok(dentroDoQuadro(l.t), `quadro ${l.f}: o instante ${l.t.toFixed(4)} está a menos de 0,5 ms da borda do quadro — o navegador pode mostrar o vizinho`);
    }
}

caso("Cauda com hard_boundaries: o plano que sai congela no ÚLTIMO quadro de dentro (out − 1), não no primeiro de fora", () => {
    const player = new ProgramPlayer();
    const el = criarVideo(100);
    const a = criarPlano({ id: "c_a", timelineStartFrame: 0, inFrame: 0, outFrame: 60, in: 0, out: 2, hard_boundaries: true });
    const linhas = tocar(player, el, a, 60 - 5, 60 + meiaFusao);
    for (const l of linhas.filter(l => l.f >= 60)) assert.ok(l.parado, `quadro ${l.f}: devia estar pausado`);
    conferirCaudaCongelada(linhas, 59, 60);
    // o último quadro de dentro (59) ainda é tocado normalmente
    const ult = linhas.find(l => l.f === 59);
    assert.equal(quadroMostrado(ult.t), 59, "quadro 59 da timeline mostra o quadro 59 do arquivo");
});

caso("Cauda com hard_boundaries com a agulha PARADA em cada quadro da fusão: mostra o quadro out − 1", () => {
    const player = new ProgramPlayer();
    const el = criarVideo(100);
    const a = criarPlano({ id: "c_a", timelineStartFrame: 0, inFrame: 0, outFrame: 60, in: 0, out: 2, hard_boundaries: true });
    player.isPlaying = false;
    const linhas = [];
    for (let f = 55; f <= 60 + meiaFusao; f++) {
        player._prepareBuffer(el, a, f, true);
        linhas.push({ f, t: el.currentTime, parado: el.paused });
    }
    for (const l of linhas.filter(l => l.f <= 59)) assert.equal(quadroMostrado(l.t), l.f, `quadro ${l.f}: seguiu a agulha`);
    conferirCaudaCongelada(linhas, 59, 60);
});

caso("Cauda com hard_boundaries tocando a 2x (velocidade do player): congela no quadro out − 1", () => {
    const player = new ProgramPlayer();
    player.playbackSpeed = 2;
    const el = criarVideo(100);
    const a = criarPlano({ id: "c_a", timelineStartFrame: 0, inFrame: 0, outFrame: 60, in: 0, out: 2, hard_boundaries: true });
    player._prepareBuffer(el, a, 60 - 6, false);
    player.isPlaying = true;
    const linhas = [];
    // a 2x a agulha anda 2 quadros por passo; o relógio do <video> anda junto (taxa 2)
    for (let f = 60 - 6; f <= 60 + meiaFusao; f += 2) {
        player._prepareBuffer(el, a, f, true);
        linhas.push({ f, t: el.currentTime, parado: el.paused });
        el.avancar(2 / FPS / 2);
    }
    conferirCaudaCongelada(linhas, 59, 60);
});

caso("Cauda com hard_boundaries e plano a 2x: congela no quadro out − 1", () => {
    const player = new ProgramPlayer();
    const el = criarVideo(100);
    const a = criarPlano({ id: "c_a", timelineStartFrame: 0, inFrame: 0, outFrame: 120, in: 0, out: 2, speed: 2, hard_boundaries: true });
    const linhas = tocar(player, el, a, 60 - 5, 60 + meiaFusao);
    conferirCaudaCongelada(linhas, 59, 60);
});

caso("Cauda com sobra no arquivo continua tocando por cima do corte", () => {
    const player = new ProgramPlayer();
    const el = criarVideo(100);
    const a = criarPlano({ id: "c_a", timelineStartFrame: 0, inFrame: 0, outFrame: 60, in: 0 });
    const linhas = tocar(player, el, a, 60 - 5, 60 + meiaFusao);
    for (const l of linhas) {
        assert.ok(!l.parado, `quadro ${l.f}: com sobra o plano que sai segue tocando`);
        assert.ok(Math.abs(l.t - l.alvo) <= 1.5 / FPS, `quadro ${l.f}: t=${l.t.toFixed(3)} alvo=${l.alvo.toFixed(3)}`);
    }
});

caso("Plano invertido: continua pausado e seguindo a agulha (não é tocado)", () => {
    const player = new ProgramPlayer();
    const el = criarVideo(100);
    const b = criarPlano({ reverse: true, in: 0, out: 2, inFrame: 0, outFrame: 60 });
    const linhas = tocar(player, el, b, 60 - meiaFusao, 60 + 6);
    for (const l of linhas) {
        assert.ok(l.parado, `quadro ${l.f}: plano invertido nunca toca`);
        assert.ok(Math.abs(l.t - l.alvo) <= 1.5 / FPS, `quadro ${l.f}: t=${l.t.toFixed(3)} alvo=${l.alvo.toFixed(3)}`);
    }
});

// Plano INVERTIDO na fusão, como no export: usa a imagem que sobra (depois do `out` para quem entra, antes do `in` para
// quem sai) e só congela o que faltar no arquivo. Mesmos casos de tests/render_regressao/test_fusao_invertida.py,
// a 24 fps com arquivo de 144 quadros e 12 quadros de meia fusão; cada plano ocupa 24 quadros da timeline.
const N_ARQ = 144, MEIA_INV = 12;
const CASOS_INVERTIDOS = [
    // nome, papel, in, out, velocidade, travado, quadros congelados que o aviso tem de dizer
    ["entra, sobra inteira", "entra", 60, 84, 1, false, 0],
    ["entra, sobra parcial (5 quadros)", "entra", 115, 139, 1, false, 7],
    ["entra, sem sobra", "entra", 120, 144, 1, false, 12],
    ["entra, limites travados", "entra", 60, 84, 1, true, 12],
    ["entra a 2x, sobra inteira", "entra", 60, 108, 2, false, 0],
    ["entra a 2x, sobra parcial (10 de arquivo = 5)", "entra", 86, 134, 2, false, 7],
    ["entra a 2x, sobra parcial ímpar (9 de arquivo = 4)", "entra", 87, 135, 2, false, 8],
    ["entra a 0,5x, sobra inteira", "entra", 60, 72, 0.5, false, 0],
    ["entra a 0,5x, sobra parcial (3 de arquivo = 6)", "entra", 129, 141, 0.5, false, 6],
    ["sai, sobra inteira", "sai", 60, 84, 1, false, 0],
    ["sai, sobra parcial (5 quadros)", "sai", 5, 29, 1, false, 7],
    ["sai, sem sobra", "sai", 0, 24, 1, false, 12],
    ["sai, limites travados", "sai", 60, 84, 1, true, 12],
    ["sai a 2x, sobra inteira", "sai", 40, 88, 2, false, 0],
    ["sai a 2x, sobra parcial (10 de arquivo = 5)", "sai", 10, 58, 2, false, 7],
    ["sai a 2x, sobra parcial ímpar (9 de arquivo = 4)", "sai", 9, 57, 2, false, 8],
    ["sai a 0,5x, sobra inteira", "sai", 60, 72, 0.5, false, 0],
    ["sai a 0,5x, sobra parcial (3 de arquivo = 6)", "sai", 3, 15, 0.5, false, 6],
];
for (const [nome, papel, ini, fim, vel, travado, congelados] of CASOS_INVERTIDOS) {
    caso(`Plano invertido ${nome}: tocando, mostra o quadro certo do arquivo e o aviso diz ${congelados}`, () => {
        TIMELINE_STATE.fps = 24;
        try {
            const player = new ProgramPlayer();
            const el = criarVideo(N_ARQ / 24);
            const inv = { id: "inv", type: "video", track: "V1", video_id: "vid_t", effects: [], mediaDurationFrames: N_ARQ,
                timelineStartFrame: papel === "entra" ? 24 : 0, inFrame: ini, outFrame: ini + 24, in: ini / 24, out: fim / 24,
                speed: vel, reverse: true, hard_boundaries: travado };
            const outro = { ...inv, id: "outro", timelineStartFrame: papel === "entra" ? 0 : 24, inFrame: 50, outFrame: 74,
                in: 50 / 24, out: 74 / 24, speed: 1, reverse: false, hard_boundaries: false };
            const [piso, teto] = travado ? [ini, fim - 1] : [0, N_ARQ - 1];
            const [de, ate] = papel === "entra" ? [24 - MEIA_INV, 47] : [0, 24 + MEIA_INV - 1];
            player._prepareBuffer(el, inv, de, false);
            player.isPlaying = true;
            for (let q = de; q <= ate; q++) {
                player._prepareBuffer(el, inv, q, true);
                player._prepareBuffer(el, inv, q + 0.6, true); // a agulha anda em frações: o quadro não pode adiantar
                const esperado = Math.min(teto, Math.max(piso, fim - 1 - Math.floor((q - inv.timelineStartFrame) * vel)));
                assert.ok(Math.abs(el.currentTime * 24 - esperado) < 1e-6, `quadro ${q}: esperado ${esperado}, veio ${(el.currentTime * 24).toFixed(3)}`);
                assert.ok(el.paused, `quadro ${q}: plano invertido nunca toca, só segue a agulha`);
            }
            const antes = STATE.activeTimelineCuts;
            STATE.activeTimelineCuts = [inv, outro];
            const [a, b] = papel === "entra" ? ["outro", "inv"] : ["inv", "outro"];
            const c = TIMELINE_STATE.congelamentoDaFusao({ clipAId: a, clipBId: b, halfAFrames: MEIA_INV, halfBFrames: MEIA_INV });
            STATE.activeTimelineCuts = antes;
            assert.equal((papel === "entra" ? c.b : c.a)?.frames ?? 0, congelados, "quadros congelados no aviso");
            assert.equal(papel === "entra" ? c.a : c.b, null, "o outro plano tem sobra: não congela");
        } finally { TIMELINE_STATE.fps = FPS; }
    });
}

caso("Fora da fusão nada muda: plano invertido dentro do trecho e shuttle para trás de plano normal", () => {
    const player = new ProgramPlayer();
    const rev = criarPlano({ id: "c_r", timelineStartFrame: 10, inFrame: 60, outFrame: 120, in: 2, out: 4, reverse: true });
    for (let f = 10; f < 70; f++) {
        const esperado = 4 - 1 / FPS - (f - 10) / FPS;
        assert.ok(Math.abs(player._targetSecondsFor(rev, f) - esperado) < 1e-9, `invertido, quadro ${f}`);
    }
    const normal = criarPlano({ id: "c_n", timelineStartFrame: 10, inFrame: 60, outFrame: 120, in: 2, out: 4 });
    player.playbackSpeed = -1;
    for (let f = 10; f < 70; f++) {
        const esperado = 2 + (f - 10) / FPS;
        assert.ok(Math.abs(player._targetSecondsFor(normal, f) - esperado) < 1e-9, `normal com shuttle para trás, quadro ${f}`);
    }
});

caso("Pausa e retomada no meio da fusão: segue parado enquanto preso, toca depois do ponto", () => {
    const player = new ProgramPlayer();
    const el = criarVideo(100);
    const b = criarPlano();
    player.isPlaying = true;
    player._prepareBuffer(el, b, 60 - meiaFusao, false);
    for (let f = 60 - meiaFusao; f < 60 - 8; f++) { player._prepareBuffer(el, b, f, true); el.avancar(1 / FPS); }
    // pausa em 60-8 e fica um tempo parado
    player.isPlaying = false;
    for (let i = 0; i < 6; i++) { player._prepareBuffer(el, b, 60 - 8, true); el.avancar(1 / FPS); }
    assert.ok(el.paused && Math.abs(el.currentTime) < EPS, "pausado, ainda no quadro 0");
    // retoma ainda dentro da primeira metade
    player.isPlaying = true;
    const linhas = [];
    for (let f = 60 - 8; f <= 60 + 6; f++) {
        player._prepareBuffer(el, b, f, true);
        linhas.push({ f, t: el.currentTime, parado: el.paused, alvo: player._targetSecondsFor(b, f) });
        el.avancar(1 / FPS);
    }
    for (const l of linhas.filter(l => l.f < 60)) assert.ok(l.parado && Math.abs(l.t) < EPS, `quadro ${l.f}: t=${l.t.toFixed(3)}`);
    for (const l of linhas.filter(l => l.f > 60)) assert.ok(!l.parado && Math.abs(l.t - l.alvo) <= 1.5 / FPS, `quadro ${l.f}: t=${l.t.toFixed(3)} alvo=${l.alvo.toFixed(3)}`);
});

caso("Pré-aquecimento: o decodificador chega pronto no quadro 0 e não se mexe até a agulha passar", () => {
    const player = new ProgramPlayer();
    const el = criarVideo(100);
    el.currentTime = 7.3; // sobra de uso anterior
    const b = criarPlano();
    player._prepareBuffer(el, b, 60 - meiaFusao, false);
    assert.ok(Math.abs(el.currentTime) < EPS && el.paused, "pré-carga posiciona em 0 e fica parado");
});

caso("Mesmo arquivo nos dois planos (corte contíguo): o plano que entra, sozinho, também fica parado no quadro 0", () => {
    const player = new ProgramPlayer();
    const elB = criarVideo(100);
    const elA = criarVideo(100);
    const a = criarPlano({ id: "c_a", timelineStartFrame: 0, inFrame: 0, outFrame: 60, in: 0 });
    const b = criarPlano({ id: "c_b", in: 0, inFrame: 0, outFrame: 60 }); // mesmo arquivo, começa no 0
    player.isPlaying = true;
    player._prepareBuffer(elA, a, 60 - meiaFusao, false);
    player._prepareBuffer(elB, b, 60 - meiaFusao, false);
    for (let f = 60 - meiaFusao; f < 60; f++) {
        player._prepareBuffer(elA, a, f, true);
        player._prepareBuffer(elB, b, f, true);
        elA.avancar(1 / FPS); elB.avancar(1 / FPS);
    }
    assert.ok(elB.paused && Math.abs(elB.currentTime) < EPS, "B parado no 0");
    assert.ok(!elA.paused && elA.currentTime > 0.4, "A segue tocando");
});

if (falhas.length) {
    console.error(`\n✗ ${falhas.length} de ${total} casos falharam:\n - ${falhas.join("\n - ")}`);
    process.exit(1);
}
console.log(`\n✔ ${total} casos de prévia da fusão passaram.`);
