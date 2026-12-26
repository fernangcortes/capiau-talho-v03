// Autoteste do defeito 2: uma fusão (Ctrl+D, menu de contexto) sem sobra de imagem entra mesmo assim, mas o aviso
// diz qual plano congela e por quantos quadros. Cobre velocidade diferente de 1, plano invertido e limites travados.
// Com sobra, o aviso continua o de sempre.
//
// Executa em Node.js: node tests/autoteste_fusao_congelamento.mjs
// Contra outra cópia do código: TALHO_JS=/caminho/src/ui/js node tests/autoteste_fusao_congelamento.mjs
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
const { TIMELINE_STATE, TIMELINE_HISTORY, textoQuadros } = await imp("timelineState.js");
const { KEYMAP_SERVICE } = await imp("keymapService.js");
const { CapiauTimelineInteraction } = await imp("timelineInteraction.js");

console.log("=== FUSÃO SEM SOBRA DE IMAGEM: O AVISO DIZ O QUE CONGELA ===");

const fps = 30;
let falhas = 0;
function caso(nome, fn) {
    try { fn(); console.log(`  ✔ ${nome}`); }
    catch (e) { falhas++; console.log(`  ✘ ${nome}\n      ${e.message.split("\n").slice(0, 8).join("\n      ")}`); }
}
const mk = (id, start, inF, outF, extra = {}) => ({ id, track: "V1", type: "video", video_id: 1, mediaDurationFrames: 600,
    timelineStartFrame: start, timeline_start: start / fps, inFrame: inF, outFrame: outF, in: inF / fps, out: outF / fps, link_id: null, ...extra });
const poe = (a, b) => { STATE.activeTimelineCuts = [a, b]; TIMELINE_STATE.fps = fps; TIMELINE_STATE.transitions = []; TIMELINE_STATE.clearClipSelection(); };
/** Aplica pelo mesmo caminho do menu/Ctrl+D e devolve o aviso. */
function aplicar(duration_s = 1.0) {
    const r = TIMELINE_STATE.addVideoTransition({ clipAId: "A", clipBId: "B", trackId: "V1", duration_s });
    assert.ok(r, "a fusão entrou (mesmo sem sobra)");
    return { r, aviso: TIMELINE_STATE.descreverFusaoAplicada(r.transition) };
}

caso("plural: 1 quadro / 12 quadros", () => {
    assert.equal(textoQuadros(1), "1 quadro");
    assert.equal(textoQuadros(12), "12 quadros");
    assert.equal(textoQuadros(0), "0 quadros");
});

caso("com sobra dos dois lados: o aviso é o de sempre e nada congela", () => {
    poe(mk("A", 0, 100, 190), mk("B", 90, 100, 190));   // A tem 410 de sobra depois, B tem 100 antes
    const { aviso } = aplicar();
    assert.equal(aviso.level, "success");
    assert.equal(aviso.text, "Transição de Vídeo (Cross Dissolve) aplicada na emenda");
});

caso("B começa no quadro 0 do arquivo: B congela o primeiro quadro pelos 15 quadros da metade esquerda", () => {
    poe(mk("A", 0, 100, 190), mk("B", 90, 0, 90));
    const { aviso, r } = aplicar();
    assert.equal(r.transition.halfAFrames, 15);
    assert.equal(aviso.level, "warning");
    assert.ok(/o plano da direita segura o primeiro quadro por 15 quadros/.test(aviso.text), aviso.text);
    assert.ok(!/o plano da esquerda/.test(aviso.text), "A tem sobra, não congela");
    assert.equal(aviso.congela.b.frames, 15);
    assert.equal(aviso.congela.a, null);
});

caso("A termina no fim do arquivo: A congela o último quadro pelos 15 quadros da metade direita", () => {
    poe(mk("A", 0, 510, 600, { mediaDurationFrames: 600 }), mk("B", 90, 100, 190));
    const { aviso } = aplicar();
    assert.ok(/o plano da esquerda segura o último quadro por 15 quadros/.test(aviso.text), aviso.text);
    assert.ok(!/o plano da direita/.test(aviso.text));
});

caso("sobra parcial: só congela o que falta (B tem 10 quadros antes, precisa de 15 → congela 5)", () => {
    poe(mk("A", 0, 100, 190), mk("B", 90, 10, 100));
    const { aviso } = aplicar();
    assert.ok(/o plano da direita segura o primeiro quadro por 5 quadros/.test(aviso.text), aviso.text);
});

caso("falta de 1 quadro só: singular", () => {
    poe(mk("A", 0, 100, 190), mk("B", 90, 14, 104));
    const { aviso } = aplicar();
    assert.ok(/por 1 quadro \(/.test(aviso.text), aviso.text);
});

caso("os dois lados sem sobra: o aviso fala dos dois", () => {
    poe(mk("A", 0, 510, 600), mk("B", 90, 0, 90));
    const { aviso } = aplicar();
    assert.ok(/esquerda.*último quadro/.test(aviso.text) && /direita.*primeiro quadro/.test(aviso.text), aviso.text);
});

caso("velocidade 2×: a sobra de arquivo vale metade em quadros de timeline (B: 20 quadros de arquivo antes = 10 de timeline → congela 5)", () => {
    poe(mk("A", 0, 100, 190), mk("B", 90, 20, 110, { speed: 2, playbackRate: 2 }));
    const b = STATE.activeTimelineCuts[1];
    // o clipe a 2× ocupa 45 quadros de timeline para 90 de arquivo
    b.outFrame = b.inFrame + 45;
    const sobra = TIMELINE_STATE._sobraDeMidia(b);
    assert.equal(sobra.cabeca, 10, JSON.stringify(sobra));
    const { aviso } = aplicar();
    assert.ok(/o plano da direita segura o primeiro quadro por 5 quadros/.test(aviso.text), aviso.text);
});

caso("velocidade 0,5×: a sobra dobra em quadros de timeline (B: 6 de arquivo antes = 12 de timeline → congela 3)", () => {
    poe(mk("A", 0, 100, 190), mk("B", 90, 6, 96, { speed: 0.5, playbackRate: 0.5 }));
    const b = STATE.activeTimelineCuts[1];
    b.outFrame = b.inFrame + 180;
    const sobra = TIMELINE_STATE._sobraDeMidia(b);
    assert.equal(sobra.cabeca, 12, JSON.stringify(sobra));
    const { aviso } = aplicar();
    assert.ok(/o plano da direita segura o primeiro quadro por 3 quadros/.test(aviso.text), aviso.text);
});

caso("plano invertido que sai: a sobra está antes do trecho no arquivo", () => {
    poe(mk("A", 0, 100, 190, { reverse: true }), mk("B", 90, 100, 190));
    assert.equal(aplicar().aviso.level, "success", "100 quadros antes do trecho: nada congela");
    poe(mk("A", 0, 4, 94, { reverse: true }), mk("B", 90, 100, 190));
    const { aviso } = aplicar();
    assert.ok(/esquerda.*último quadro por 11 quadros \(o arquivo não tem mais imagem nessa ponta\)/.test(aviso.text), aviso.text);
});

caso("plano invertido que entra: a sobra está depois do trecho no arquivo", () => {
    poe(mk("A", 0, 100, 190), mk("B", 90, 0, 90, { reverse: true }));
    assert.equal(aplicar().aviso.level, "success", "510 quadros depois do trecho: nada congela, mesmo começando no quadro 0");
    poe(mk("A", 0, 100, 190), mk("B", 90, 506, 596, { reverse: true }));
    const { aviso } = aplicar();
    assert.ok(/direita.*primeiro quadro por 11 quadros \(o arquivo não tem mais imagem nessa ponta\)/.test(aviso.text), aviso.text);
});

caso("limites travados (hard_boundaries): congela as duas pontas mesmo com arquivo de sobra", () => {
    poe(mk("A", 0, 100, 190, { hard_boundaries: true }), mk("B", 90, 100, 190, { hard_boundaries: true }));
    const { aviso } = aplicar();
    assert.ok(/esquerda.*15 quadros \(os limites do trecho estão travados\)/.test(aviso.text), aviso.text);
    assert.ok(/direita.*15 quadros \(os limites do trecho estão travados\)/.test(aviso.text), aviso.text);
});

caso("foto ou quadro congelado: nunca congela (a imagem já é um quadro só)", () => {
    poe(mk("A", 0, 0, 90, { type: "photo" }), mk("B", 90, 0, 90, { is_freeze: true }));
    const { aviso } = aplicar();
    assert.equal(aviso.level, "success");
});

caso("o texto leva o nome do plano quando ele tem nome", () => {
    poe(mk("A", 0, 100, 190), mk("B", 90, 0, 90, { name: "Entrevista Wambier" }));
    const { aviso } = aplicar();
    assert.ok(/o plano da direita "Entrevista Wambier" segura/.test(aviso.text), aviso.text);
});

caso("o aviso do menu de contexto mantém a frase de antes quando há sobra", () => {
    poe(mk("A", 0, 100, 190), mk("B", 90, 100, 190));
    const r = TIMELINE_STATE.addVideoTransition({ clipAId: "A" });
    const aviso = TIMELINE_STATE.descreverFusaoAplicada(r.transition, "Transição de Vídeo (Cross Dissolve) aplicada");
    assert.equal(aviso.text, "Transição de Vídeo (Cross Dissolve) aplicada");
});

// ── Pelos dois caminhos reais: Ctrl+D no teclado ──
caso("Ctrl+D pelo teclado mostra o aviso de congelamento", () => {
    poe(mk("A", 0, 100, 190), mk("B", 90, 0, 90));
    TIMELINE_STATE.setPlayheadFrame(90);
    TIMELINE_STATE.selectClip("B");
    const avisos = [];
    window.showToast = (m, t) => avisos.push([m, t]);
    const interacao = new CapiauTimelineInteraction({ rulerHeight: 30, requestRedraw: () => {} }, null);
    interacao.refreshClipInspector = () => {};
    interacao.onKeyDown({ code: "KeyD", key: "d", ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, preventDefault() {}, stopPropagation() {}, target: { tagName: "DIV" } });
    window.showToast = undefined;
    assert.ok(avisos.some(([m, t]) => t === "warning" && /segura o primeiro quadro por 15 quadros/.test(m)), JSON.stringify(avisos));
});

console.log(falhas ? `\n✘ ${falhas} falha(s).` : "\n🎉 FUSÃO SEM SOBRA: TUDO PASSOU.");
process.exit(falhas ? 1 : 0);
