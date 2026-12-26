// Autoteste da demora das miniaturas (item 19 dos defeitos de 25/12):
//  1. arrastar com slip ou slide não reabre, a cada movimento, o vídeo que já está aberto;
//  2. a troca de verdade continua valendo (foto → vídeo, vídeo → foto → o mesmo vídeo, lista recarregada, clique);
//  3. as miniaturas dos grupos de rosto só são pedidas quando aparecem na tela.
//
// Executa em Node.js: node tests/autoteste_arraste_sem_rebusca.mjs
// Contra outra cópia do código: TALHO_JS=/caminho/src/ui/js node tests/autoteste_arraste_sem_rebusca.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.localStorage = {
    _data: {},
    getItem(k) { return this._data[k] || null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; },
    clear() { this._data = {}; }
};
const elemento = () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    children: [], innerHTML: "", getContext: () => null, addEventListener() {}, removeEventListener() {}, setAttribute() {},
    appendChild(f) { this.children.push(f); return f; }, querySelector: () => elemento(), querySelectorAll: () => [] });
const fonte = { currentTime: 0 };
const listaDeRostos = elemento();
const porId = { "source-video": fonte, "face-clusters-list": listaDeRostos };
globalThis.document = {
    defaultView: globalThis,
    getElementById: (id) => porId[id] || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    createElement: elemento,
    body: elemento()
};
listaDeRostos.ownerDocument = globalThis.document;

const aqui = path.dirname(fileURLToPath(import.meta.url));
const jsDir = process.env.TALHO_JS || path.resolve(aqui, "..", "src", "ui", "js");
const imp = (f) => import(pathToFileURL(path.join(jsDir, f)).href);
const { STATE } = await imp("state.js");
const { TIMELINE_STATE, TIMELINE_HISTORY } = await imp("timelineState.js");
const { CapiauTimelineInteraction } = await imp("timelineInteraction.js");
const { FaceManager } = await imp("faces.js");

console.log("=== ARRASTE SEM REBUSCA E ROSTOS SOB DEMANDA ===");

let falhas = 0;
function caso(nome, fn) {
    try { fn(); console.log(`  ✔ ${nome}`); }
    catch (e) { falhas++; console.log(`  ✘ ${nome}\n      ${e.message.split("\n").slice(0, 6).join("\n      ")}`); }
}
const fps = 24;
const mk = (id, start, inF, outF, extra = {}) => ({ id, track: "V1", type: "video", video_id: 1, mediaDurationFrames: 2000,
    timelineStartFrame: start, timeline_start: start / fps, inFrame: inF, outFrame: outF, in: inF / fps, out: outF / fps, link_id: null, ...extra });
const interacao = new CapiauTimelineInteraction({ rulerHeight: 30, requestRedraw: () => {}, getTrackAtY: () => "V1" }, null);
interacao.showSlipTooltip = () => {};
interacao.showSlideTooltip = () => {};

// Cada aviso destes é uma rodada de buscas: transcrição, quadros de visão e rostos do vídeo.
let aberturas = [];
STATE.on("activeVideoChanged", (v) => { if (v) aberturas.push(v.id); });

const V1 = { id: 1, duration: 100 }, V2 = { id: 2, duration: 100 }, F9 = { id: 9 };
const prepara = (cuts) => {
    STATE.allVideos = [V1, V2]; STATE.allPhotos = [F9];
    TIMELINE_STATE.fps = fps; TIMELINE_STATE.zoom = 1; TIMELINE_STATE.transitions = [];
    STATE.activeTimelineCuts = cuts; TIMELINE_STATE.clearClipSelection();
};
const arrasta = (estado, id, passos, entre = () => {}) => {
    const c = STATE.activeTimelineCuts.find((x) => x.id === id);
    const esq = STATE.activeTimelineCuts.find((x) => x.timelineStartFrame + x.outFrame - x.inFrame === c.timelineStartFrame);
    const dir = STATE.activeTimelineCuts.find((x) => x.timelineStartFrame === c.timelineStartFrame + c.outFrame - c.inFrame);
    Object.assign(interacao, { dragState: estado, draggedClipId: id, dragStartMouseX: 300, dragStartInFrame: c.inFrame, dragStartOutFrame: c.outFrame,
        dragPartnerStartInFrame: null, dragPartnerStartOutFrame: null,
        dragSlideBase: esq && dir ? { clipStart: c.timelineStartFrame, leftOut: esq.outFrame, rightIn: dir.inFrame, rightStart: dir.timelineStartFrame } : null,
        canvas: { style: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 300 }) } });
    TIMELINE_HISTORY.begin();
    for (let i = 1; i <= passos; i++) { interacao.onMouseMove({ clientX: 300 + i, clientY: 50, altKey: false, buttons: 1, preventDefault() {} }); entre(i); }
    TIMELINE_HISTORY.commit?.();
    interacao.dragState = null;
    return STATE.activeTimelineCuts.find((x) => x.id === id);
};

caso("slip: 20 movimentos não reabrem o vídeo que já está aberto", () => {
    prepara([mk("a", 0, 500, 600)]); STATE.activeVideo = V1; aberturas = [];
    const antes = STATE.activeTimelineCuts[0].inFrame;
    const c = arrasta("slip", "a", 20);
    assert.notEqual(c.inFrame, antes, "o slip tem de andar de verdade");
    assert.equal(aberturas.length, 0, `reabriu ${aberturas.length} vezes`);
});
caso("slip: o monitor da fonte continua acompanhando o plano", () => {
    prepara([mk("a", 0, 500, 600)]); STATE.activeVideo = V1; fonte.currentTime = 0;
    const vistos = new Set();
    const c = arrasta("slip", "a", 20, () => vistos.add(fonte.currentTime));
    assert.equal(fonte.currentTime, c.in);
    assert.ok(vistos.size >= 15, `só ${vistos.size} posições diferentes`);
});
caso("slide: 20 movimentos não reabrem o vídeo que já está aberto", () => {
    prepara([mk("e", 0, 500, 600), mk("m", 100, 500, 600), mk("d", 200, 500, 600)]); STATE.activeVideo = V1; aberturas = [];
    const c = arrasta("slide", "m", 20);
    assert.notEqual(c.timelineStartFrame, 100, "o slide tem de andar de verdade");
    assert.equal(aberturas.length, 0, `reabriu ${aberturas.length} vezes`);
});
caso("arraste de plano de outro vídeo abre esse vídeo, uma vez só", () => {
    prepara([mk("b", 0, 500, 600, { video_id: 2 })]); STATE.activeVideo = V1; aberturas = [];
    arrasta("slip", "b", 10);
    assert.deepEqual(aberturas, [2]);
    assert.equal(STATE.activeVideo, V2);
});
caso("foto → vídeo: com uma foto aberta, o arraste abre o vídeo", () => {
    prepara([mk("a", 0, 500, 600)]); STATE.activePhoto = F9; aberturas = [];
    arrasta("slip", "a", 5);
    assert.deepEqual(aberturas, [1]);
    assert.equal(STATE.activePhoto, null);
});
caso("vídeo → foto → o mesmo vídeo: volta a abrir", () => {
    prepara([mk("a", 0, 500, 600)]); STATE.activeVideo = V1;
    interacao.syncPlayerToClip({ type: "photo", photo_id: 9 });
    assert.equal(STATE.activePhoto, F9); assert.equal(STATE.activeVideo, null);
    aberturas = [];
    arrasta("slip", "a", 5);
    assert.deepEqual(aberturas, [1]);
});
caso("lista de vídeos recarregada no meio: o arraste abre a ficha nova, uma vez", () => {
    prepara([mk("a", 0, 500, 600)]); STATE.activeVideo = V1; aberturas = [];
    const novo = { ...V1 };
    arrasta("slip", "a", 10, (i) => { if (i === 5) STATE.allVideos = [novo, V2]; });
    assert.deepEqual(aberturas, [1]); assert.equal(STATE.activeVideo, novo);
});
caso("clique no plano continua reabrindo o vídeo (nova tentativa de uma transcrição que falhou)", () => {
    prepara([mk("a", 0, 500, 600)]); STATE.activeVideo = V1; aberturas = [];
    interacao.syncPlayerToClip(STATE.activeTimelineCuts[0]);
    assert.deepEqual(aberturas, [1]);
});
caso("rostos: a miniatura de cada grupo espera aparecer na tela (lazy antes do src)", () => {
    listaDeRostos.children = [];
    FaceManager.allClusters = [{ cluster_id: 0, rep_face_id: 11, occurrences: 3, name: "Ana" }, { cluster_id: 1, rep_face_id: 12, occurrences: 1, name: null }];
    FaceManager.renderFaceClusters();
    assert.equal(listaDeRostos.children.length, 2);
    for (const cartao of listaDeRostos.children) {
        const img = cartao.innerHTML.match(/<img class="face-cluster-thumb"[\s\S]*?src="[^"]*"/)?.[0] || "";
        assert.match(img, /\/api\/faces\/face\/1[12]\/thumbnail/);
        assert.match(img, /loading="lazy"/);
    }
});

if (falhas) { console.log(`\n${falhas} caso(s) falharam.`); process.exit(1); }
console.log("\nTodos os casos passaram.");
process.exit(0);
