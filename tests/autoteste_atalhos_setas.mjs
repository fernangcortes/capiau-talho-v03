// Autoteste do defeito 9: a seta sozinha anda a agulha (com ou sem plano escolhido) em todos os perfis;
// empurrar o plano e aparar as pontas usam outras teclas, e nenhum par de comandos com seta ou colchete
// divide a mesma tecla.
//
// Executa em Node.js: node tests/autoteste_atalhos_setas.mjs
// Contra outra cópia do código: TALHO_JS=/caminho/src/ui/js node tests/autoteste_atalhos_setas.mjs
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

const { COMMANDS_CATALOG, KEYMAP_PRESETS, PRESET_NAMES } = await imp("keymapService.js");

console.log("=== ATALHOS DE SETA: UMA TECLA, UM COMANDO ===");
const interacao = new CapiauTimelineInteraction({ rulerHeight: 30, requestRedraw: () => {} }, null);

function tecla(code, key, extra = {}) {
    return { code, key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, target: { ownerDocument: globalThis.document }, ...extra };
}
/** Evento a partir de um atalho do catálogo ("Ctrl+Alt+ArrowLeft"). */
function evento(combo) {
    const partes = combo.split("+");
    const code = partes[partes.length - 1];
    const key = { ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight", ArrowUp: "ArrowUp", ArrowDown: "ArrowDown", BracketLeft: "[", BracketRight: "]", Comma: ",", Period: "." }[code] || code;
    return tecla(code, key, { ctrlKey: partes.includes("Ctrl"), shiftKey: partes.includes("Shift"), altKey: partes.includes("Alt") });
}

let falhas = 0;
function caso(nome, fn) {
    try { fn(); console.log(`  ✔ ${nome}`); }
    catch (e) { falhas++; console.log(`  ✘ ${nome}\n      ${e.message.split("\n").slice(0, 4).join("\n      ")}`); }
}

// ── 1. Nenhum par de comandos com seta ou colchete divide a mesma tecla, em nenhum perfil ──
// Exceção: jog (K + seta) e passo (seta) são o mesmo gesto do player, e o jog só vale com o K segurado.
const jogPar = new Set(["playback.jog_prev_frame", "playback.jog_next_frame", "playback.step_prev", "playback.step_next"]);
function tabelaDoPerfil(p) {
    const mapa = KEYMAP_PRESETS[p];
    const cheia = {};
    COMMANDS_CATALOG.forEach((c) => { cheia[c.id] = mapa[c.id] || KEYMAP_PRESETS.capiau[c.id] || []; });
    return cheia;
}
for (const p of Object.keys(KEYMAP_PRESETS)) {
    caso(`${PRESET_NAMES[p] || p}: nenhuma tecla com seta ou colchete serve a dois comandos`, () => {
        const rev = {};
        Object.entries(tabelaDoPerfil(p)).forEach(([id, combos]) => combos.forEach((k) => {
            if (/Arrow|Bracket/.test(k)) (rev[k] = rev[k] || []).push(id);
        }));
        const choques = Object.entries(rev).filter(([k, ids]) => ids.length > 1 && !ids.every((i) => jogPar.has(i)))
            .map(([k, ids]) => `${k} => ${ids.join(", ")}`);
        assert.deepEqual(choques, []);
    });
}

// ── 2. A tabela do perfil Padrão ──
caso("Padrão: seta anda a agulha; Alt+seta empurra; Ctrl+Alt+seta apara a entrada; [ e ] aparam entrada e saída", () => {
    const t = tabelaDoPerfil("capiau");
    assert.deepEqual(t["playback.step_prev"], ["ArrowLeft"]);
    assert.deepEqual(t["playback.step_next"], ["ArrowRight"]);
    assert.deepEqual(t["edit.nudge_left"], ["Alt+ArrowLeft"]);
    assert.deepEqual(t["edit.nudge_right"], ["Alt+ArrowRight"]);
    assert.deepEqual(t["edit.trim_in_nudge_left"], ["Ctrl+Alt+ArrowLeft", "BracketLeft"]);
    assert.deepEqual(t["edit.trim_in_nudge_right"], ["Ctrl+Alt+ArrowRight"]);
    assert.deepEqual(t["edit.trim_out_nudge_left"], ["Alt+Shift+ArrowLeft"]);
    assert.deepEqual(t["edit.trim_out_nudge_right"], ["Alt+Shift+ArrowRight", "BracketRight"]);
});

// ── 3. Em todos os perfis, a seta sozinha anda a agulha mesmo com plano escolhido, e o plano não se mexe ──
function montar() {
    STATE.activeTimelineCuts = [
        { id: "p1", track: "V1", inFrame: 0, outFrame: 90, timelineStartFrame: 0, link_id: "L1", video_id: 1, type: "video" },
        { id: "a1", track: "A1", inFrame: 0, outFrame: 90, timelineStartFrame: 0, link_id: "L1", video_id: 1, type: "video" },
        { id: "p2", track: "V1", inFrame: 0, outFrame: 90, timelineStartFrame: 120, link_id: null, video_id: 1, type: "video" }
    ];
    TIMELINE_STATE.fps = 30;
    TIMELINE_STATE.clearSelectedGap();
    TIMELINE_STATE.selectClip("p1", false);
    TIMELINE_STATE.setPlayheadFrame(40);
}
const inicio = (id) => STATE.activeTimelineCuts.find((c) => c.id === id).timelineStartFrame;
window._galleryController = { activeItem: null };
window.activeFocusedPlayer = "program";

for (const p of Object.keys(KEYMAP_PRESETS)) {
    caso(`${PRESET_NAMES[p] || p}: → e ← andam a agulha 1 quadro com um plano escolhido (o plano fica parado)`, () => {
        KEYMAP_SERVICE.setPreset(p);
        montar();
        interacao.onKeyDown(evento("ArrowRight"));
        assert.equal(TIMELINE_STATE.playheadFrame, 41);
        interacao.onKeyDown(evento("ArrowLeft"));
        interacao.onKeyDown(evento("ArrowLeft"));
        assert.equal(TIMELINE_STATE.playheadFrame, 39);
        assert.equal(inicio("p1"), 0, "o plano escolhido não andou");
        assert.equal(inicio("a1"), 0, "o par vinculado também não");
    });

    caso(`${PRESET_NAMES[p] || p}: a tecla de empurrar move o plano 1 quadro (com o par vinculado) e a agulha fica`, () => {
        KEYMAP_SERVICE.setPreset(p);
        montar();
        const combo = KEYMAP_SERVICE.getBindingsForCommand("edit.nudge_right")[0];
        interacao.onKeyDown(evento(combo));
        assert.equal(inicio("p1"), 1, `empurrou com ${combo}`);
        assert.equal(inicio("a1"), 1, "o som vinculado foi junto");
        assert.equal(TIMELINE_STATE.playheadFrame, 40, "a agulha não andou");
    });
}

caso("Padrão: Ctrl+Alt+→ apara a entrada do plano escolhido e a agulha não anda", () => {
    KEYMAP_SERVICE.setPreset("capiau");
    montar();
    const antes = STATE.activeTimelineCuts.find((c) => c.id === "p2");
    TIMELINE_STATE.selectClip("p2", false);
    interacao.onKeyDown(evento("Ctrl+Alt+ArrowRight"));
    const depois = STATE.activeTimelineCuts.find((c) => c.id === "p2");
    assert.equal(depois.inFrame, 1, "a entrada avançou 1 quadro na fonte");
    assert.equal(TIMELINE_STATE.playheadFrame, 40);
});

caso("Ctrl+Alt+→ apara 1 quadro a partir de onde o plano está (não das bases velhas de um arraste)", () => {
    KEYMAP_SERVICE.setPreset("capiau");
    montar();
    const p2 = STATE.activeTimelineCuts.find((c) => c.id === "p2");
    p2.inFrame = 50; p2.outFrame = 50 + (p2.outFrame - 0); p2.in = 50 / 30; p2.out = p2.outFrame / 30; p2.mediaDurationFrames = 1000;
    const ini = p2.timelineStartFrame, dur = p2.outFrame - p2.inFrame;
    interacao.dragState = null; interacao.dragStartClipFrame = 0; interacao.dragStartInFrame = 0; // sobras do começo ou do último arraste
    TIMELINE_STATE.selectClip("p2", false);
    interacao.onKeyDown(evento("Ctrl+Alt+ArrowRight"));
    const d = STATE.activeTimelineCuts.find((c) => c.id === "p2");
    assert.equal(d.inFrame, 51, "a entrada avançou exatamente 1 quadro");
    assert.equal(d.timelineStartFrame, ini + 1, "o começo na timeline avançou exatamente 1 quadro");
    assert.equal(d.outFrame - d.inFrame, dur - 1);
});

caso("sem plano escolhido, a seta anda a agulha também (caminho do player ou o da timeline)", () => {
    KEYMAP_SERVICE.setPreset("capiau");
    montar();
    TIMELINE_STATE.clearClipSelection();
    interacao.onKeyDown(evento("ArrowRight"));
    assert.equal(TIMELINE_STATE.playheadFrame, 41);
});

caso("evento já consumido pelo player (defaultPrevented): a timeline não anda a agulha de novo", () => {
    KEYMAP_SERVICE.setPreset("capiau");
    montar();
    const e = evento("ArrowRight"); e.defaultPrevented = true;
    interacao.onKeyDown(e);
    assert.equal(TIMELINE_STATE.playheadFrame, 40);
});

caso("monitor Source em foco: a timeline não mexe na agulha do programa", () => {
    KEYMAP_SERVICE.setPreset("capiau");
    montar();
    window.activeFocusedPlayer = "source";
    interacao.onKeyDown(evento("ArrowRight"));
    window.activeFocusedPlayer = "program";
    assert.equal(TIMELINE_STATE.playheadFrame, 40);
});

// ── 4. Quem personalizou não perde a personalização ──
caso("atalho personalizado de empurrar sobrevive à troca de perfil e vale mesmo na seta sozinha", () => {
    KEYMAP_SERVICE.setPreset("capiau");
    KEYMAP_SERVICE.setCustomBinding("edit.nudge_right", ["ArrowRight"]);
    assert.equal(KEYMAP_SERVICE.getActivePreset(), "custom");
    KEYMAP_SERVICE.setPreset("premiere");
    KEYMAP_SERVICE.setPreset("custom");
    assert.deepEqual(KEYMAP_SERVICE.getBindingsForCommand("edit.nudge_right"), ["ArrowRight"], "a personalização continua guardada");
    montar();
    interacao.onKeyDown(evento("ArrowRight"));
    assert.equal(inicio("p1"), 1, "a escolha da pessoa vale: empurrou em vez de andar a agulha");
    KEYMAP_SERVICE.resetAllToDefault();
});

caso("no modo personalizado, o que a pessoa não mexeu usa os padrões novos", () => {
    KEYMAP_SERVICE.setCustomBinding("tools.slip", ["KeyP"]);
    assert.deepEqual(KEYMAP_SERVICE.getBindingsForCommand("edit.nudge_right"), ["Alt+ArrowRight"]);
    assert.deepEqual(KEYMAP_SERVICE.getBindingsForCommand("tools.slip"), ["KeyP"]);
    KEYMAP_SERVICE.resetAllToDefault();
});

console.log(falhas ? `\n✘ ${falhas} falha(s).` : "\n🎉 ATALHOS DE SETA: TUDO PASSOU.");
process.exit(falhas ? 1 : 0);
