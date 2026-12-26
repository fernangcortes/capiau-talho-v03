// Autoteste do defeito 10: com o rolling ativo, arrastar uma emenda que tem fusão move o corte e leva a fusão
// junto (mesmo transitionId, mesmos lados e duração). Se a fusão não couber mais, ela é encurtada e a pessoa é avisada.
// Com a ferramenta de seleção, clicar na fusão continua escolhendo a fusão.
//
// Executa em Node.js: node tests/autoteste_rolling_fusao.mjs
// Contra outra cópia do código: TALHO_JS=/caminho/src/ui/js node tests/autoteste_rolling_fusao.mjs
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

console.log("=== ROLLING COM FUSÃO NA EMENDA ===");

const fps = 30;
const dur = (c) => c.outFrame - c.inFrame;
const porId = (id) => STATE.activeTimelineCuts.find((c) => c.id === id);
let falhas = 0;
function caso(nome, fn) {
    try { fn(); console.log(`  ✔ ${nome}`); }
    catch (e) { falhas++; console.log(`  ✘ ${nome}\n      ${e.message.split("\n").slice(0, 14).join("\n      ")}`); }
}

/** V1: A (0-90, fonte 100-190) | B (90-180, fonte 100-190) | C (180-270). Fusão de 1 s (15+15) entre A e B. */
function montar({ audio = false } = {}) {
    const mk = (id, track, start, inF, outF, extra = {}) => ({ id, track, type: "video", video_id: 1, mediaDurationFrames: 600,
        timelineStartFrame: start, timeline_start: start / fps, inFrame: inF, outFrame: outF, in: inF / fps, out: outF / fps, link_id: null, ...extra });
    STATE.activeTimelineCuts = [
        mk("A", "V1", 0, 100, 190, audio ? { link_id: "LA" } : {}),
        mk("B", "V1", 90, 100, 190, audio ? { link_id: "LB" } : {}),
        mk("C", "V1", 180, 100, 190)
    ];
    if (audio) {
        STATE.activeTimelineCuts.push(mk("aA", "A1", 0, 100, 190, { link_id: "LA" }), mk("aB", "A1", 90, 100, 190, { link_id: "LB" }));
    }
    TIMELINE_STATE.fps = fps;
    TIMELINE_STATE.transitions = [];
    TIMELINE_STATE.zoom = 1;
    TIMELINE_STATE.scrollLeftFrame = 0;
    TIMELINE_STATE.clearClipSelection();
    const r = TIMELINE_STATE.addVideoTransition({ clipAId: "A", clipBId: "B", trackId: "V1", duration_s: 1.0 });
    assert.ok(r && r.transition, "a fusão entrou");
    return r.transition;
}
const efeitos = (id) => (porId(id).effects || []).filter((e) => e.type === "crossfade").map((e) => [e.side, e.transitionId, Math.round(e.duration_s * fps)]);

caso("a fusão existe e começa com 15+15 quadros", () => {
    const tr = montar();
    assert.equal(tr.halfAFrames, 15); assert.equal(tr.halfBFrames, 15); assert.equal(tr.cutFrame, 90);
    assert.deepEqual(efeitos("A"), [["out", tr.id, 15]]);
    assert.deepEqual(efeitos("B"), [["in", tr.id, 15]]);
});

caso("rolling +20: o corte vai para 110 e a fusão vai junto (mesmo id, mesmos lados, mesma duração)", () => {
    const tr = montar();
    const base = { leftClipId: "A", rightClipId: "B", leftStart: 0, leftIn: 100, leftOut: 190, rightStart: 90, rightIn: 100, rightOut: 190 };
    const res = TIMELINE_STATE.rollingEdit("A", "B", 20, true, base);
    assert.equal(res.appliedDelta, 20);
    const t = TIMELINE_STATE.transitions;
    assert.equal(t.length, 1, "continua uma fusão só");
    assert.equal(t[0].id, tr.id, "mesmo transitionId");
    assert.equal(t[0].cutFrame, 110, "a fusão está no corte novo");
    assert.equal(t[0].halfAFrames, 15); assert.equal(t[0].halfBFrames, 15);
    assert.equal(t[0].durationFrames, 30);
    assert.deepEqual(efeitos("A"), [["out", tr.id, 15]]);
    assert.deepEqual(efeitos("B"), [["in", tr.id, 15]]);
    assert.equal(res.fusoes[0].encurtada, false);
});

caso("rolling −30: o corte vai para 60 e a fusão vai junto", () => {
    const tr = montar();
    const base = { leftClipId: "A", rightClipId: "B", leftStart: 0, leftIn: 100, leftOut: 190, rightStart: 90, rightIn: 100, rightOut: 190 };
    TIMELINE_STATE.rollingEdit("A", "B", -30, true, base);
    assert.equal(TIMELINE_STATE.transitions[0].cutFrame, 60);
    assert.equal(TIMELINE_STATE.transitions[0].halfAFrames, 15);
    assert.equal(dur(porId("A")), 60);
});

caso("emenda encolhe o plano B até a fusão não caber: a fusão é encurtada (e o aviso vem no resultado)", () => {
    const tr = montar();
    const base = { leftClipId: "A", rightClipId: "B", leftStart: 0, leftIn: 100, leftOut: 190, rightStart: 90, rightIn: 100, rightOut: 190 };
    const res = TIMELINE_STATE.rollingEdit("A", "B", 80, true, base);
    assert.equal(dur(porId("B")), 10);
    const t = TIMELINE_STATE.transitions[0];
    assert.equal(t.id, tr.id);
    assert.ok(t.halfBFrames < 15, `lado B encurtado (veio ${t.halfBFrames})`);
    assert.ok(t.halfBFrames <= dur(porId("B")) - 4, "a fusão cabe no plano B com a folga de segurança");
    assert.equal(res.fusoes[0].encurtada, true);
    assert.deepEqual(res.fusoes[0].de, [15, 15]);
    assert.deepEqual(efeitos("B"), [["in", tr.id, t.halfBFrames]], "o efeito do plano B acompanha");
});

caso("o resultado só depende de onde o mouse está: ir longe e voltar devolve 15+15", () => {
    const tr = montar();
    const base = { leftClipId: "A", rightClipId: "B", leftStart: 0, leftIn: 100, leftOut: 190, rightStart: 90, rightIn: 100, rightOut: 190 };
    const direto = (() => { TIMELINE_STATE.rollingEdit("A", "B", 25, true, base); return JSON.stringify(TIMELINE_STATE.transitions); })();
    for (const d of [10, 80, 85, 30, -40, 0, 25]) TIMELINE_STATE.rollingEdit("A", "B", d, true, base);
    assert.equal(JSON.stringify(TIMELINE_STATE.transitions), direto, "mesmo caminho que ir direto a +25");
    TIMELINE_STATE.rollingEdit("A", "B", 80, true, base);
    TIMELINE_STATE.rollingEdit("A", "B", 0, true, base);
    const t = TIMELINE_STATE.transitions[0];
    assert.deepEqual([t.cutFrame, t.halfAFrames, t.halfBFrames], [90, 15, 15]);
});

caso("cancelar (Esc) devolve a fusão ao que era", () => {
    const tr = montar();
    const base = { leftClipId: "A", rightClipId: "B", leftStart: 0, leftIn: 100, leftOut: 190, rightStart: 90, rightIn: 100, rightOut: 190 };
    TIMELINE_STATE.rollingEdit("A", "B", 80, true, base);
    // o caminho do Esc devolve primeiro os planos ao que eram, depois a fusão
    Object.assign(porId("A"), { outFrame: 190 });
    Object.assign(porId("B"), { inFrame: 100, timelineStartFrame: 90 });
    TIMELINE_STATE.restaurarFusoesDoRolling(base);
    const t = TIMELINE_STATE.transitions[0];
    assert.deepEqual([t.cutFrame, t.halfAFrames, t.halfBFrames], [90, 15, 15]);
    assert.deepEqual(efeitos("B"), [["in", tr.id, 15]]);
});

caso("fusão assimétrica (10+20) mantém os lados quando cabe", () => {
    const tr = montar();
    TIMELINE_STATE.updateTransitionDuration(tr.id, 10, 20);
    const base = { leftClipId: "A", rightClipId: "B", leftStart: 0, leftIn: 100, leftOut: 190, rightStart: 90, rightIn: 100, rightOut: 190 };
    TIMELINE_STATE.rollingEdit("A", "B", 12, true, base);
    const t = TIMELINE_STATE.transitions[0];
    assert.deepEqual([t.cutFrame, t.halfAFrames, t.halfBFrames], [102, 10, 20]);
});

caso("sem fusão na emenda: rolling segue igual (nenhuma fusão é criada)", () => {
    montar();
    TIMELINE_STATE.transitions = [];
    const base = { leftClipId: "B", rightClipId: "C", leftStart: 90, leftIn: 100, leftOut: 190, rightStart: 180, rightIn: 100, rightOut: 190 };
    const res = TIMELINE_STATE.rollingEdit("B", "C", 10, true, base);
    assert.equal(res.appliedDelta, 10);
    assert.deepEqual(res.fusoes, []);
    assert.equal(TIMELINE_STATE.transitions.length, 0);
});

// ── Pela interação: o clique com o rolling ativo na emenda que tem fusão ──
const canvasFalso = { ownerDocument: globalThis.document, style: {}, closest: () => null, focus() {}, addEventListener() {}, removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 400 }) };
const interacao = new CapiauTimelineInteraction({ rulerHeight: 30, requestRedraw: () => {}, canvas: canvasFalso }, null);
interacao.canvas = canvasFalso;
interacao.getCoordinates = (cx, cy) => ({ x: cx, y: cy, frame: Math.round(cx), track: "V1" });
const evt = (x, extra = {}) => ({ button: 0, clientX: x, clientY: 100, altKey: false, ctrlKey: false, shiftKey: false, metaKey: false,
    preventDefault() {}, stopPropagation() {}, target: { ownerDocument: globalThis.document }, ...extra });

caso("rolling ativo: arrastar a emenda que tem fusão move o corte e leva a fusão junto (clique + arraste + soltar)", () => {
    const tr = montar();
    TIMELINE_STATE.setTool("rolling");
    interacao.onMouseDown(evt(90));
    assert.equal(interacao.dragState, "rolling", "pegou a emenda em vez de escolher a fusão");
    assert.equal(TIMELINE_STATE.selectedTransitionId, null, "a fusão não foi escolhida");
    interacao.onMouseMove(evt(105));
    interacao.onMouseMove(evt(110));
    interacao.onMouseUp(evt(110));
    const t = TIMELINE_STATE.transitions[0];
    assert.equal(t.id, tr.id);
    assert.deepEqual([t.cutFrame, t.halfAFrames, t.halfBFrames], [110, 15, 15]);
    assert.equal(porId("B").timelineStartFrame, 110);
    TIMELINE_HISTORY.undo();
    const u = TIMELINE_STATE.transitions[0];
    assert.deepEqual([u.cutFrame, u.halfAFrames, u.halfBFrames], [90, 15, 15], "um Ctrl+Z devolve tudo");
    assert.equal(porId("B").timelineStartFrame, 90);
    TIMELINE_STATE.setTool("select");
});

caso("rolling ativo e a fusão encurtada: o aviso aparece ao soltar", () => {
    montar();
    const avisos = [];
    window.showToast = (m, t) => avisos.push([m, t]);
    TIMELINE_STATE.setTool("rolling");
    interacao.onMouseDown(evt(90));
    interacao.onMouseMove(evt(170));
    interacao.onMouseUp(evt(170));
    window.showToast = undefined;
    assert.ok(avisos.some(([m]) => /Fusão encurtada/.test(m) && /quadro/.test(m)), JSON.stringify(avisos));
    TIMELINE_STATE.setTool("select");
});

caso("ferramenta de seleção: clicar na fusão continua escolhendo a fusão", () => {
    const tr = montar();
    TIMELINE_STATE.setTool("select");
    interacao.onMouseDown(evt(90));
    assert.equal(TIMELINE_STATE.selectedTransitionId, tr.id);
    assert.notEqual(interacao.dragState, "rolling");
    interacao.onMouseUp(evt(90));
});

console.log(falhas ? `\n✘ ${falhas} falha(s).` : "\n🎉 ROLLING COM FUSÃO: TUDO PASSOU.");
process.exit(falhas ? 1 : 0);
