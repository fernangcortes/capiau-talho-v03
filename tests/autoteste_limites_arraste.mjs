// Autoteste do defeito 11: slip, slide e rolling dizem POR QUE o arraste parou (fim ou começo do arquivo,
// qual vizinho, vizinho com um quadro), sem mudar nenhum limite.
//
// Executa em Node.js: node tests/autoteste_limites_arraste.mjs
// Contra outra cópia do código: TALHO_JS=/caminho/src/ui/js node tests/autoteste_limites_arraste.mjs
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
globalThis.document = {
    defaultView: globalThis,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    createElement: () => ({ style: {}, getContext: () => null }),
    body: { appendChild: () => {} }
};

const aqui = path.dirname(fileURLToPath(import.meta.url));
const jsDir = process.env.TALHO_JS || path.resolve(aqui, "..", "src", "ui", "js");
const imp = (f) => import(pathToFileURL(path.join(jsDir, f)).href);
const { STATE } = await imp("state.js");
const { TIMELINE_STATE, TIMELINE_HISTORY } = await imp("timelineState.js");
const { KEYMAP_SERVICE } = await imp("keymapService.js");
const { CapiauTimelineInteraction } = await imp("timelineInteraction.js");

console.log("=== LIMITES DO ARRASTE: O MOTIVO DA PARADA ===");

const fps = 30;
let falhas = 0;
function caso(nome, fn) {
    try { fn(); console.log(`  ✔ ${nome}`); }
    catch (e) { falhas++; console.log(`  ✘ ${nome}\n      ${e.message.split("\n").slice(0, 8).join("\n      ")}`); }
}
const mk = (id, track, start, inF, outF, extra = {}) => ({ id, track, type: "video", video_id: 1, mediaDurationFrames: 120,
    timelineStartFrame: start, timeline_start: start / fps, inFrame: inF, outFrame: outF, in: inF / fps, out: outF / fps, link_id: null, ...extra });
const poe = (cuts) => { STATE.activeTimelineCuts = cuts; TIMELINE_STATE.fps = fps; TIMELINE_STATE.transitions = []; TIMELINE_STATE.clearClipSelection(); };
const interacao = new CapiauTimelineInteraction({ rulerHeight: 30, requestRedraw: () => {}, getTrackAtY: () => "V1" }, null);

// ── slip ──
caso("slip: passou do fim do arquivo → 'fim do arquivo' (e o limite numérico é o mesmo de antes)", () => {
    poe([mk("c", "V1", 0, 10, 100)]); // fonte tem 120: pode avançar 20
    const r = TIMELINE_STATE.slipClip("c", 50, true, 10, 100);
    assert.equal(r.appliedDelta, 20);
    assert.ok(r.limite && /fim do arquivo/.test(r.limite.texto), JSON.stringify(r.limite));
    assert.equal(interacao.textoDoLimite(r), "Parou: fim do arquivo.");
});
caso("slip: passou do começo do arquivo → 'começo do arquivo'", () => {
    poe([mk("c", "V1", 0, 10, 100)]);
    const r = TIMELINE_STATE.slipClip("c", -50, true, 10, 100);
    assert.equal(r.appliedDelta, -10);
    assert.ok(/começo do arquivo/.test(r.limite.texto));
});
caso("slip: dentro dos limites não há motivo (nada a avisar)", () => {
    poe([mk("c", "V1", 0, 10, 100)]);
    const r = TIMELINE_STATE.slipClip("c", 5, true, 10, 100);
    assert.equal(r.appliedDelta, 5);
    assert.equal(r.limite, null);
    assert.equal(interacao.textoDoLimite(r), null);
});
caso("slip com som vinculado: o par vinculado é quem segura e o aviso diz isso", () => {
    poe([mk("v", "V1", 0, 10, 100, { link_id: "L" }), mk("a", "A1", 0, 10, 100, { link_id: "L", mediaDurationFrames: 105 })]);
    const r = TIMELINE_STATE.slipClip("v", 50, true, 10, 100, 10, 100);
    assert.equal(r.appliedDelta, 5);
    assert.ok(/fim do arquivo do par vinculado \(pista A1\)/.test(r.limite.texto), r.limite && r.limite.texto);
});

// ── slip com o mouse: a imagem acompanha a mão, como nos outros editores ──
const arrasta = (dx) => {
    poe([mk("c", "V1", 0, 40, 100)]); // fonte tem 120
    TIMELINE_STATE.zoom = 2;
    TIMELINE_HISTORY.begin();
    Object.assign(interacao, { dragState: "slip", draggedClipId: "c", dragStartMouseX: 300, dragStartMouseY: 50,
        dragStartInFrame: 40, dragStartOutFrame: 100, dragPartnerStartInFrame: null, dragPartnerStartOutFrame: null,
        canvas: { style: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 300 }) } });
    let dica = null;
    interacao.showSlipTooltip = (x, y, d, f, ind, aviso) => { dica = { d, aviso }; };
    interacao.syncPlayerToClip = () => {};
    interacao.onMouseMove({ clientX: 300 + dx, clientY: 50, altKey: false, buttons: 1, preventDefault() {} });
    TIMELINE_HISTORY.commit?.();
    interacao.dragState = null;
    const c = STATE.activeTimelineCuts[0];
    return { in: c.inFrame, out: c.outFrame, start: c.timelineStartFrame, ...dica };
};
caso("slip: arrastar para a direita mostra um momento anterior do arquivo", () => {
    const r = arrasta(20);
    assert.deepEqual([r.in, r.out, r.start, r.d], [30, 90, 0, -10]);
});
caso("slip: arrastar para a esquerda mostra um momento mais adiante", () => {
    const r = arrasta(-20);
    assert.deepEqual([r.in, r.out, r.start, r.d], [50, 110, 0, 10]);
});
caso("slip: para a direita, quem segura é o começo do arquivo; para a esquerda, o fim", () => {
    assert.match(arrasta(400).aviso || "", /começo do arquivo/);
    assert.match(arrasta(-400).aviso || "", /fim do arquivo/);
});
caso("slip: sem mover o mouse, o contador mostra 0, e não -0", () => {
    assert.ok(Object.is(arrasta(0).d, 0));
});

// ── slide ──
const trio = (extra = {}) => [
    mk("L", "V1", 0, 0, 60, { mediaDurationFrames: 70 }),            // esquerda: fonte tem 70, usa 60 → pode crescer 10
    mk("M", "V1", 60, 0, 30),
    mk("R", "V1", 90, 50, 80, { mediaDurationFrames: 120 }),        // direita: começa em 50 na fonte → pode crescer 50 para trás
    ...(extra.cuts || [])
];
caso("slide para a direita: acaba o arquivo do vizinho da esquerda", () => {
    poe(trio());
    const r = TIMELINE_STATE.slideClip("M", 25);
    assert.equal(r.appliedDelta, 10);
    assert.ok(/fim do arquivo do vizinho da esquerda/.test(r.limite.texto), r.limite && r.limite.texto);
});
caso("slide para a direita: o vizinho da direita chega a um quadro", () => {
    poe([mk("L", "V1", 0, 0, 60), mk("M", "V1", 60, 0, 30), mk("R", "V1", 90, 0, 8)]);
    const r = TIMELINE_STATE.slideClip("M", 20);
    assert.equal(r.appliedDelta, 7);
    assert.ok(/o vizinho da direita chegou a 1 quadro/.test(r.limite.texto), r.limite && r.limite.texto);
});
caso("slide para a esquerda: o vizinho da esquerda chega a um quadro", () => {
    poe([mk("L", "V1", 0, 0, 6), mk("M", "V1", 6, 0, 30), mk("R", "V1", 36, 50, 80)]);
    const r = TIMELINE_STATE.slideClip("M", -20);
    assert.equal(r.appliedDelta, -5);
    assert.ok(/o vizinho da esquerda chegou a 1 quadro/.test(r.limite.texto), r.limite && r.limite.texto);
});
caso("slide para a esquerda: acaba o começo do arquivo do vizinho da direita", () => {
    poe([mk("L", "V1", 0, 0, 60), mk("M", "V1", 60, 0, 30), mk("R", "V1", 90, 4, 34)]);
    const r = TIMELINE_STATE.slideClip("M", -20);
    assert.equal(r.appliedDelta, -4);
    assert.ok(/começo do arquivo do vizinho da direita/.test(r.limite.texto), r.limite && r.limite.texto);
});

// ── rolling ──
const base = (l, r) => ({ leftClipId: l.id, rightClipId: r.id, leftStart: l.timelineStartFrame, leftIn: l.inFrame, leftOut: l.outFrame,
    rightStart: r.timelineStartFrame, rightIn: r.inFrame, rightOut: r.outFrame });
caso("rolling: para a direita acaba o arquivo do plano da esquerda", () => {
    const l = mk("l", "V1", 0, 0, 60, { mediaDurationFrames: 70 }), r = mk("r", "V1", 60, 0, 60);
    poe([l, r]);
    const res = TIMELINE_STATE.rollingEdit("l", "r", 30, true, base(l, r));
    assert.equal(res.appliedDelta, 10);
    assert.ok(/fim do arquivo do plano da esquerda/.test(res.limite.texto), res.limite && res.limite.texto);
});
caso("rolling: o plano da direita chega a um quadro", () => {
    const l = mk("l", "V1", 0, 0, 60), r = mk("r", "V1", 60, 0, 9);
    poe([l, r]);
    const res = TIMELINE_STATE.rollingEdit("l", "r", 30, true, base(l, r));
    assert.equal(res.appliedDelta, 8);
    assert.ok(/o plano da direita chegou a 1 quadro/.test(res.limite.texto), res.limite && res.limite.texto);
});
caso("rolling: o plano da esquerda chega a um quadro", () => {
    const l = mk("l", "V1", 0, 0, 7), r = mk("r", "V1", 7, 40, 100);
    poe([l, r]);
    const res = TIMELINE_STATE.rollingEdit("l", "r", -30, true, base(l, r));
    assert.equal(res.appliedDelta, -6);
    assert.ok(/o plano da esquerda chegou a 1 quadro/.test(res.limite.texto), res.limite && res.limite.texto);
});
caso("rolling: acaba o começo do arquivo do plano da direita", () => {
    const l = mk("l", "V1", 0, 0, 60), r = mk("r", "V1", 60, 5, 60);
    poe([l, r]);
    const res = TIMELINE_STATE.rollingEdit("l", "r", -30, true, base(l, r));
    assert.equal(res.appliedDelta, -5);
    assert.ok(/começo do arquivo do plano da direita/.test(res.limite.texto), res.limite && res.limite.texto);
});
caso("rolling: sem bater em nada, não há motivo", () => {
    const l = mk("l", "V1", 0, 0, 60), r = mk("r", "V1", 60, 20, 80);
    poe([l, r]);
    const res = TIMELINE_STATE.rollingEdit("l", "r", 5, true, base(l, r));
    assert.equal(res.limite, null);
});

console.log(falhas ? `\n✘ ${falhas} falha(s).` : "\n🎉 LIMITES DO ARRASTE: TUDO PASSOU.");
process.exit(falhas ? 1 : 0);
