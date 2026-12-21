// tests/autoteste_audio_fim_de_clipe.mjs
// Regressão: o áudio de um clipe que já terminou NÃO pode seguir tocando o resto do
// arquivo-fonte quando a pista fica vazia (vão) ou quando outro clipe entra em outra pista.
//
// Caso real: timeline 70 do projeto 2 ("Teste 4B — Legendas completo"). Felipe em A2
// termina aos 58 s e a voz dele seguia por cima da Luciana (A1); o mesmo valia para o
// B-roll (A1, 28 s), o Gabriel (A3, 74 s) e o áudio da Luciana (A1, 76 s).
// Causa: a refatoração do crossfade (1d1ad26) trocou o ramo "sem clipe → pausa" por
// `_syncSingleAudioElement(el, undefined)`, que só retornava, sem pausar.
//
// O teste percorre a timeline quadro a quadro com o player "tocando" e confere, em cada
// quadro, que todo <audio> que está tocando pertence a um clipe que cobre aquele quadro
// na mesma pista, e que todo clipe sob a agulha tem um <audio> tocando.

import assert from "node:assert/strict";

// ── Ambiente mínimo de navegador ──
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.localStorage = {
    _data: {},
    getItem(k) { return this._data[k] ?? null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; },
    clear() { this._data = {}; },
};
globalThis.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) });

const elementosAudio = [];
function makeEl(tag) {
    const el = {
        tagName: String(tag || "").toUpperCase(),
        id: "", style: {}, innerHTML: "", textContent: "", dataset: {}, value: "",
        paused: true, volume: 1.0, muted: false, currentTime: 0, playbackRate: 1.0,
        readyState: 4, seeking: false, src: "", preload: "",
        play() { el.paused = false; return Promise.resolve(); },
        pause() { el.paused = true; },
        load() {},
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        setAttribute(k, v) { el[k] = v; }, getAttribute(k) { return el[k] ?? null; },
        appendChild() {}, remove() {}, addEventListener() {}, removeEventListener() {},
        querySelector() { return null; }, querySelectorAll() { return []; },
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
        focus() {}, blur() {},
    };
    if (el.tagName === "AUDIO") elementosAudio.push(el);
    return el;
}
const domRegistry = {};
globalThis.document = {
    defaultView: globalThis,
    getElementById: (id) => (domRegistry[id] ||= makeEl("div")),
    createElement: (tag) => makeEl(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    body: { appendChild() {} },
    addEventListener() {}, removeEventListener() {},
};
globalThis.showToast = () => {};

const { STATE } = await import("../src/ui/js/state.js");
const { TIMELINE_STATE } = await import("../src/ui/js/timelineState.js");
const { ProgramPlayer } = await import("../src/ui/js/player.js");

// ── Timeline 70 (só o áudio), em quadros a 29,97 fps ──
const FPS = 29.97;
const fr = (s) => Math.round(s * FPS);
function audioCut(id, track, videoId, inS, outS, tlS) {
    return {
        id, track, type: "video", video_id: videoId, effects: [],
        in: inS, out: outS, inFrame: fr(inS), outFrame: fr(outS), timelineStartFrame: fr(tlS),
    };
}
const cuts = [
    audioCut("julia_nina_a", "A1", 17, 74, 94, 0),
    audioCut("broll_a", "A1", 29, 0, 8, 20),
    audioCut("felipe_a", "A2", 8, 60, 90, 28),
    audioCut("luciana_a", "A1", 554, 650, 668, 58),        // áudio termina 2 s antes do vídeo
    audioCut("gabriel_a", "A3", 12, 300, 310, 64),          // PiP
    audioCut("suzana_a", "A2", 5, 298, 320, 76),            // J-cut: entra 2 s antes do vídeo
    audioCut("julia_virshna_a", "A1", 6, 19.5, 32.2, 98),
];
STATE.allVideos = [17, 29, 8, 554, 12, 5, 6].map(id => ({
    id, duration: 3600, proxy_path: `/media/v${id}.mp4`, file_path: `/media/v${id}.mp4`,
}));
STATE.activeTimelineCuts = cuts;
TIMELINE_STATE.fps = FPS;
TIMELINE_STATE.transitions = [];
TIMELINE_STATE.tracks = ["A1", "A2", "A3"].map((id, i) => ({
    id, kind: "audio", order: i, volume: 1.0, muted: false, locked: false, hidden: false,
}));

const player = new ProgramPlayer();
player.isPlaying = true;
player.playbackSpeed = 1;

const cobre = (c, f) => f >= c.timelineStartFrame && f < c.timelineStartFrame + (c.outFrame - c.inFrame);
const fimTimeline = Math.max(...cuts.map(c => c.timelineStartFrame + c.outFrame - c.inFrame)) + fr(3);

const vazamentos = [];
const silencios = [];
for (let f = 0; f <= fimTimeline; f++) {
    player._preloadUpcomingAudio(cuts, f);
    player.syncAudioTracks(cuts, f);

    for (const el of elementosAudio) {
        if (el.paused) continue;
        const dono = cuts.find(c => String(c.id) === el.dataset.activeClipId);
        if (!dono || dono.track !== el.dataset.trackId || !cobre(dono, f)) {
            vazamentos.push({ s: +(f / FPS).toFixed(2), pista: el.dataset.trackId, clipe: el.dataset.activeClipId || "(vazio)" });
        }
    }
    for (const c of cuts.filter(c => cobre(c, f))) {
        const tocando = elementosAudio.some(el => !el.paused && el.dataset.activeClipId === String(c.id));
        if (!tocando) silencios.push({ s: +(f / FPS).toFixed(2), clipe: c.id });
    }
}

const resumo = (lista) => {
    const porChave = new Map();
    for (const v of lista) {
        const k = `${v.pista ?? ""}|${v.clipe}`;
        const r = porChave.get(k) || { ...v, de: v.s, ate: v.s, quadros: 0 };
        r.ate = v.s; r.quadros++;
        porChave.set(k, r);
    }
    return [...porChave.values()].map(({ pista, clipe, de, ate, quadros }) => ({ pista, clipe, de, ate, quadros }));
};

console.log(`Quadros percorridos: ${fimTimeline + 1} (${(fimTimeline / FPS).toFixed(1)} s)`);
if (vazamentos.length) console.log("Áudio fora do clipe:", resumo(vazamentos));
if (silencios.length) console.log("Clipe sem áudio tocando:", resumo(silencios));

assert.equal(vazamentos.length, 0, `${vazamentos.length} quadros com áudio tocando fora do intervalo do seu clipe`);
assert.equal(silencios.length, 0, `${silencios.length} quadros com clipe sob a agulha sem áudio tocando`);

// Bordas citadas no caso real: logo depois de cada fim, a pista correspondente está muda.
for (const [nome, track, s] of [["B-roll", "A1", 28.5], ["Felipe", "A2", 58.5], ["Gabriel", "A3", 74.5], ["Luciana", "A1", 76.5]]) {
    const f = fr(s);
    player.syncAudioTracks(cuts, f);
    const tocandoNaPista = elementosAudio.filter(el => !el.paused && el.dataset.trackId === track)
        .map(el => el.dataset.activeClipId);
    const esperado = cuts.filter(c => c.track === track && cobre(c, f)).map(c => c.id);
    assert.deepEqual(tocandoNaPista, esperado, `${nome}: pista ${track} em ${s}s deveria tocar ${JSON.stringify(esperado)}`);
}

console.log("OK — nenhum áudio toca fora do intervalo do seu clipe (B-roll, Felipe, Gabriel, Luciana, Suzana J-cut).");
