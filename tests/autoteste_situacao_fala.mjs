// O painel vazio de transcrição diz por que está vazio. node tests/autoteste_situacao_fala.mjs
import assert from "node:assert/strict";
import { situacaoDaFala } from "../src/ui/js/situacaoFala.js";

const em = "2026-12-22 15:00:00";
let s = situacaoDaFala({ fala_resultado: "sem_fala", fala_em: em, fala_motivo: "O detector de voz não achou fala" });
assert.equal(s.texto, "Sem fala, conferido em 22/12. O detector de voz não achou fala.");
assert.equal(s.botao, "Transcrever mesmo assim");
s = situacaoDaFala({ fala_resultado: "falhou", fala_em: em, fala_motivo: "Arquivo não encontrado: a.mp4" });
assert.equal(s.texto, "A transcrição falhou em 22/12. Arquivo não encontrado: a.mp4.");
assert.equal(s.botao, "Tentar de novo");
assert.deepEqual(situacaoDaFala({ fala_resultado: "sem_audio", fala_em: em }), { texto: "Arquivo sem som.", botao: "" });
for (const v of [null, {}, { fala_resultado: null }]) assert.equal(situacaoDaFala(v).botao, "Transcrever");
assert.equal(situacaoDaFala({ fala_resultado: "falhou", fala_em: "lixo" }).texto, "A transcrição falhou.");
console.log("situacao_fala: ok");
