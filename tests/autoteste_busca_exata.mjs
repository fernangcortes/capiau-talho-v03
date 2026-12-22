// tests/autoteste_busca_exata.mjs — quando a consulta vira busca exata, resumo e destaque.
import assert from "node:assert/strict";
import { destacarExata, pedeBuscaExata, resumoExata } from "../src/ui/js/buscaExata.js";

for (const q of ['"som foi"', '"som foi" "câmera foi"', "“som foi” ou “câmera foi”", '"som foi", "ação"']) {
    assert.equal(pedeBuscaExata(q), true, q);
}
for (const q of ["som foi", 'cena do "monstro" na chuva', '"', '""', "", null]) {
    assert.equal(pedeBuscaExata(q), false, String(q));
}

assert.equal(resumoExata({ total: 39, total_videos: 33, mostrados: 39 }), "39 trechos em 33 vídeos");
assert.equal(resumoExata({ total: 1, total_videos: 1, mostrados: 1 }), "1 trecho em 1 vídeo");
assert.equal(resumoExata({ total: 1234, total_videos: 90, mostrados: 500 }), "1.234 trechos em 90 vídeos · mostrando os primeiros 500");
assert.equal(resumoExata({ total: 0 }), "Ninguém disse essas palavras");

const escapar = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
assert.equal(
    destacarExata("<b> som foi & já", [[4, 11]], escapar),
    '&lt;b> <mark class="search-highlight">som foi</mark> &amp; já'
);
assert.equal(destacarExata("nada", undefined, escapar), "nada");
console.log("autoteste_busca_exata: OK");
