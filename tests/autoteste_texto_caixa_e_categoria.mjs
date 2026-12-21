// tests/autoteste_texto_caixa_e_categoria.mjs
// 4B / teste manual (20/12/2026):
//  A. A caixa de seleção/transformação tem de ficar justa em volta do texto. Legenda com
//     âncora "baixo" (base do texto no ponto) ou posição esq/dir/topo: caixa e texto usam a
//     MESMA geometria (geometriaTitulo), também ao arrastar, girar e escalar.
//  B. Trocar a Categoria no painel muda funcionamento (bloco de legenda) e visual (preset).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.window = globalThis;
const { geometriaTitulo, transformTitulo, transformCaixaTitulo } = await import("../src/ui/js/tituloRender.js");
const { aplicarCategoriaTexto, presetPadraoDaCategoria } = await import("../src/ui/js/textPresets.js");

let passed = 0;
function ok(msg) { passed += 1; console.log(`  ✔ [${passed}] ${msg}`); }

console.log("=== AUTOTESTE 4B: caixa justa no texto + troca de categoria ===\n");

// ── A. Geometria única ──
const legBaixo = { type: "text", text: "Eu sou a Virshna Cunha,", posX: 0, posY: 42, legenda: { ancora: "baixo", posicao: "centro" } };
let g = geometriaTitulo(legBaixo, 0, 42);
assert.deepEqual(g, { left: "calc(50% + 0%)", top: "calc(50% + 42%)", translateY: "-100%" });
assert.equal(transformTitulo(g, 1, 0), "translate(-50%, -100%) scale(1) rotate(0deg)");
const gTopo = geometriaTitulo({ legenda: { posicao: "topo" } }, 5, 30);
assert.equal(gTopo.left, "calc(50% + 5%)");
assert.equal(gTopo.top, "calc(50% + 30%)");
assert.equal(gTopo.translateY, "0%");
assert.equal(geometriaTitulo({ legenda: { posicao: "topo", ancora: "topo" } }, 0, -42).top, "calc(50% + -42%)");
assert.equal(geometriaTitulo({ legenda: { posicao: "dir" } }, 0, 0).left, "calc(42% + 0%)");
assert.equal(geometriaTitulo({ text: "GC" }, -25, 34).translateY, "-50%", "título comum continua centrado");
ok("geometria: âncora baixo/topo e posições esq/dir/topo");

// Caixa: sem scale() (borda e alças finas); centro = centro do texto escalado.
assert.equal(transformCaixaTitulo(geometriaTitulo(legBaixo, 0, 42), 20, 0),
    "translate(-50%, -50%) translate(0px, -10px) rotate(0deg)", "âncora baixo: centro meia altura acima do ponto");
assert.equal(transformCaixaTitulo(geometriaTitulo({ text: "GC" }, 0, 0), 20, 15),
    "translate(-50%, -50%) translate(0px, 0px) rotate(15deg)");
assert.equal(transformCaixaTitulo({ translateY: "0%" }, 20, 0),
    "translate(-50%, -50%) translate(0px, 10px) rotate(0deg)", "âncora topo: centro meia altura abaixo");
{
    const ov = readFileSync(new URL("../src/ui/js/playerTextOverlay.js", import.meta.url), "utf8");
    const trecho = ov.slice(ov.indexOf("\n    renderBoundingBox("), ov.indexOf("\n    startInlineEdit("));
    assert.equal(/box\.style\.transform\s*=\s*transformTitulo\(/.test(trecho), false, "caixa não pode usar o transform (com scale) do texto");
    assert.equal(/box\.style\.transform\s*=\s*`[^`]*scale\(/.test(trecho), false, "caixa não pode receber scale()");
    assert.ok(trecho.includes("box._tamanhoCaixa(newScale)"), "escalar muda a área da caixa");
    // Os arrastos ficam em attachInteractiveBoxListeners: não podem usar variáveis locais de renderBoundingBox.
    const arrastos = ov.slice(ov.indexOf("\n    attachInteractiveBoxListeners("), ov.indexOf("\n    startInlineEdit("));
    assert.ok(arrastos.length > 1000);
    assert.equal(/\bunscaled[WH]\b|[^_]tamanhoCaixa\(/.test(arrastos), false, "arrasto usa box._tamanhoCaixa/_alturaTexto");
}
ok("caixa escala pela área, mantendo borda e alças com tamanho fixo");

// A caixa do player não pode mais centralizar à força.
const overlay = readFileSync(new URL("../src/ui/js/playerTextOverlay.js", import.meta.url), "utf8");
assert.equal(/translate\(-50%, -50%\)/.test(overlay.slice(overlay.indexOf("\n    renderBoundingBox("), overlay.indexOf("\n    startInlineEdit("))), false,
    "renderBoundingBox e os arrastos não podem usar translate(-50%, -50%) fixo");
assert.ok(overlay.includes("geometriaTitulo(clip, posX, posY)"), "caixa usa geometriaTitulo");
assert.ok(overlay.includes("geometriaTitulo(targetClip, finalX, finalY)"), "arrasto move texto e caixa pela geometria");
ok("caixa de seleção, arrasto, giro e escala usam a geometria do texto");

// ── B. Troca de categoria ──
const karaoke = {
    id: "k", type: "text", text: "Eu sou a Virshna Cunha,", textCategory: "subtitle",
    fontFamily: "Montserrat", fontSize: 72, strokeWidth: 4, posX: 0, posY: 42,
    keyframes: { posX: [{ time_offset_s: 0, value: 3 }], opacity: [{ time_offset_s: 0, value: 1 }] },
    effects: [{ type: "transform", x: 0, y: 42 }],
    legenda: { v: 1, modo: "dinamica", palavras: [{ t: "Eu", i: 0.7, f: 0.8 }], fonte: { video_id: 6 } },
};
const gc = aplicarCategoriaTexto(karaoke, "lower_third");
const pGc = presetPadraoDaCategoria("lower_third");
assert.equal(gc.textCategory, "lower_third");
assert.equal(gc.legenda, undefined, "sai das legendas (SRT/VTT/Índice usam o bloco legenda)");
assert.deepEqual(gc.legendaGuardada, karaoke.legenda, "karaokê guardado, não perdido");
assert.equal(gc.fontFamily, pGc.fontFamily);
assert.equal(gc.posX, pGc.posX);
assert.equal(gc.posY, pGc.posY);
assert.equal(gc.effects[0].x, pGc.posX, "efeito transform também muda de posição");
assert.equal(gc.keyframes.posX, undefined, "keyframe de posição antigo não puxa o texto de volta");
assert.ok(gc.keyframes.opacity, "animação de opacidade fica");
assert.equal(gc.text, karaoke.text);
assert.equal(gc.strokeWidth, pGc.strokeWidth ?? 0);
assert.equal(karaoke.legenda.modo, "dinamica", "função pura: não altera o original");
ok("legenda → GC: sai das exportações de legenda, ganha o visual de GC, karaokê guardado");

const devolta = aplicarCategoriaTexto(gc, "subtitle");
assert.deepEqual(devolta.legenda, karaoke.legenda, "o karaokê volta igual");
assert.equal(devolta.legendaGuardada, undefined);
assert.equal(devolta.presetId, "subtitle_dinamica_palavra", "dinâmica volta com o preset de karaokê");
assert.equal(devolta.fontFamily, "Montserrat");
ok("GC → legenda: devolve o bloco guardado e o preset dinâmico");

const titulo = { id: "t", type: "text", text: "Capítulo 1", textCategory: "title", posX: 0, posY: 0 };
const virouLeg = aplicarCategoriaTexto(titulo, "subtitle");
assert.equal(virouLeg.legenda.modo, "classica");
assert.equal(virouLeg.legenda.editada, true, "regeneração não apaga legenda criada à mão");
assert.equal(virouLeg.presetId, "subtitle_documentario");
assert.equal(virouLeg.posY, 42);
ok("título → legenda: cria bloco de legenda clássica (entra no SRT e no Índice)");

for (const cat of ["quote", "chapter", "title", "lower_third"]) {
    const r = aplicarCategoriaTexto(titulo, cat);
    assert.equal(r.presetId, presetPadraoDaCategoria(cat).id);
    assert.equal(r.legenda, undefined);
}
ok("todas as categorias aplicam o preset padrão delas");

// Painel mostra "Legenda" para clipe com bloco de legenda sem textCategory.
const ti = readFileSync(new URL("../src/ui/js/timelineInteraction.js", import.meta.url), "utf8");
assert.ok(ti.includes('clip.textCategory || (clip.legenda ? "subtitle" : "lower_third")'));
assert.ok(ti.includes("aplicarCategoriaTexto(cuts[idx], input.value)"));
ok("painel: categoria certa na abertura e troca via aplicarCategoriaTexto");

console.log(`\nOK — ${passed} verificações.`);
