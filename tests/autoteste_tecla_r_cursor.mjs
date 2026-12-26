// Autoteste do defeito 6: a tecla R com o cursor sobre a galeria (ou o monitor Source) só gira a mídia;
// com o cursor na timeline, só apaga e fecha (Ripple Delete).
//
// Executa em Node.js: node tests/autoteste_tecla_r_cursor.mjs
// Contra outra cópia do código: TALHO_JS=/caminho/src/ui/js node tests/autoteste_tecla_r_cursor.mjs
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
const { TIMELINE_STATE } = await imp("timelineState.js");
const { KEYMAP_SERVICE } = await imp("keymapService.js");
const { CapiauTimelineInteraction } = await imp("timelineInteraction.js");

console.log("=== TECLA R: O CURSOR MANDA ===");
const interacao = new CapiauTimelineInteraction({ rulerHeight: 30, requestRedraw: () => {} }, null);

function tecla(code, key, extra = {}) {
    return { code, key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, target: { ownerDocument: globalThis.document }, ...extra };
}
function montar() {
    STATE.activeTimelineCuts = [
        { id: "p1", track: "V1", inFrame: 0, outFrame: 90, timelineStartFrame: 0 },
        { id: "p2", track: "V1", inFrame: 0, outFrame: 90, timelineStartFrame: 90 },
        { id: "p3", track: "V1", inFrame: 0, outFrame: 90, timelineStartFrame: 180 }
    ];
    TIMELINE_STATE.clearSelectedGap();
    TIMELINE_STATE.selectClip("p2", false);
}
const ids = () => STATE.activeTimelineCuts.map((c) => c.id).join(",");

let falhas = 0;
function caso(nome, fn) {
    try { fn(); console.log(`  ✔ ${nome}`); }
    catch (e) { falhas++; console.log(`  ✘ ${nome}\n      ${e.message.split("\n").slice(0, 3).join("\n      ")}`); }
}

KEYMAP_SERVICE.setPreset("capiau");

caso("o perfil Padrão liga R aos dois comandos (é o choque que o teste cobre)", () => {
    assert.ok(KEYMAP_SERVICE.matches(tecla("KeyR", "r"), "edit.ripple_delete"));
    assert.ok(KEYMAP_SERVICE.matches(tecla("KeyR", "r"), "tools.rotate_media"));
});

caso("cursor na timeline (nenhuma mídia sob o mouse): R apaga o plano e fecha o vão", () => {
    window._galleryController = { activeItem: null };
    montar();
    interacao.onKeyDown(tecla("KeyR", "r"));
    assert.equal(ids(), "p1,p3");
    assert.equal(STATE.activeTimelineCuts.find((c) => c.id === "p3").timelineStartFrame, 90);
});

caso("cursor sobre a galeria: R NÃO apaga nada na timeline", () => {
    window._galleryController = { activeItem: { id: "card" } };
    montar();
    const e = tecla("KeyR", "r");
    interacao.onKeyDown(e);
    assert.equal(ids(), "p1,p2,p3");
    assert.equal(e.defaultPrevented, false, "a timeline não consome a tecla: ela é da galeria");
});

caso("cursor sobre a galeria: Shift+R e Alt+R também são da galeria", () => {
    window._galleryController = { activeItem: { id: "card" } };
    for (const extra of [{ shiftKey: true }, { altKey: true }]) {
        montar();
        interacao.onKeyDown(tecla("KeyR", extra.shiftKey ? "R" : "r", extra));
        assert.equal(ids(), "p1,p2,p3", JSON.stringify(extra));
    }
});

caso("cursor sobre o monitor Source (mesmo sinal da galeria): R não apaga", () => {
    window._galleryController = { activeItem: { id: "source-video-wrapper" } };
    montar();
    interacao.onKeyDown(tecla("KeyR", "r"));
    assert.equal(ids(), "p1,p2,p3");
});

caso("Ctrl+R não é da galeria: o comando da timeline segue valendo (não é Ripple Delete)", () => {
    window._galleryController = { activeItem: { id: "card" } };
    assert.equal(interacao.teclaPertenceAoCursor(tecla("KeyR", "r", { ctrlKey: true })), false);
});

caso("outras teclas não são tomadas pela galeria: Backspace apaga com o cursor na galeria", () => {
    window._galleryController = { activeItem: { id: "card" } };
    montar();
    interacao.onKeyDown(tecla("Backspace", "Backspace"));
    assert.equal(ids(), "p1,p3", "Backspace segue sendo da timeline");
});

console.log(falhas ? `\n✘ ${falhas} falha(s).` : "\n🎉 TECLA R: O CURSOR MANDA — TUDO PASSOU.");
process.exit(falhas ? 1 : 0);
