// tests/autoteste_legenda_avisos.mjs — Cobertura de todos os 12 códigos de aviso (Estágio 4B E1).
import assert from "node:assert/strict";
import { avaliarCue, metricasCue } from "../src/ui/js/legendaAvisos.js";

const cods = (cue, prox = null, regras = {}, ctx = {}) => avaliarCue(cue, prox, regras, ctx).map(a => a.codigo);

// CPL + LINHAS
assert.ok(cods({ ini: 0, fim: 4, linhas: ["x".repeat(45)] }).includes("CPL"));
assert.ok(cods({ ini: 0, fim: 4, linhas: ["a", "b", "c"] }).includes("LINHAS"));

// CPS_ALTO (warn > 17.5, error > 20)
const cWarn = avaliarCue({ ini: 0, fim: 2, linhas: ["1234567890123456789012345678901234567"] }); // 18.5 cps
assert.equal(cWarn.find(a => a.codigo === "CPS_ALTO")?.nivel, "warn");
const cErr = avaliarCue({ ini: 0, fim: 1, linhas: ["Texto muito longo aqui!"] }); // 23 cps
assert.equal(cErr.find(a => a.codigo === "CPS_ALTO")?.nivel, "error");

// DUR_CURTA e DUR_LONGA
assert.ok(cods({ ini: 0, fim: 0.5, linhas: ["Oi"] }).includes("DUR_CURTA"));
assert.ok(cods({ ini: 0, fim: 8.0, linhas: ["Longo"] }).includes("DUR_LONGA"));

// INTERVALO e SOBREPOE_PROXIMA
assert.ok(cods({ ini: 0, fim: 2.0, linhas: ["Um"] }, { ini: 2.02, fim: 4.0, linhas: ["Dois"] }, { fps: 24, gap_quadros: 2 }).includes("INTERVALO"));
assert.ok(cods({ ini: 0, fim: 2.5, linhas: ["Um"] }, { ini: 2.0, fim: 4.0, linhas: ["Dois"] }).includes("SOBREPOE_PROXIMA"));

// SAI_ANTES_FALA
assert.ok(cods({ ini: 0, fim: 2.0, fim_fala: 2.8, linhas: ["Corte"] }, { ini: 4.0, fim: 6.0, linhas: ["Prox"] }).includes("SAI_ANTES_FALA"));

// PISCA_CORTE
assert.ok(cods({ ini: 1.0, fim: 4.0, linhas: ["Teste"] }, null, {}, { cortesVideo: [1.2] }).includes("PISCA_CORTE"));
assert.ok(cods({ ini: 1.0, fim: 4.0, linhas: ["Teste"] }, null, {}, { cortesVideo: [3.8] }).includes("PISCA_CORTE"));

// INICIO_ADIANTADO e FIM_SUSPEITO
assert.ok(cods({ ini: 1.0, fim: 3.0, linhas: ["Teste"], suspeitas: ["INICIO_ADIANTADO"], inicio_sugerido_tl: 1.7 }).includes("INICIO_ADIANTADO"));
assert.ok(cods({ ini: 1.0, fim: 3.0, linhas: ["Teste"], suspeitas: ["FIM_SUSPEITO"] }).includes("FIM_SUSPEITO"));

// CC_NAO_CABE
assert.ok(cods({ ini: 0, fim: 4, linhas: ["a".repeat(40), "b".repeat(40)], falante_tag: "[Thiago]" }).includes("CC_NAO_CABE"));

// metricasCue
const m = metricasCue({ ini: 1, fim: 3, linhas: ["Olá", "mundo"] });
assert.equal(m.linhas, 2);
assert.equal(m.maxLinha, 5);
assert.equal(m.chars, 9);
assert.equal(m.cps, 4.5);

console.log("OK autoteste_legenda_avisos.mjs (12 códigos + metricasCue)");
