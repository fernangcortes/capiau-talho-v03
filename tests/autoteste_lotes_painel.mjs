/** Autoteste da faixa "Refazer em lote" (lotesPainel.js): frases da prévia e do estado, e ligação com a tela. */
import assert from "node:assert/strict";
import fs from "node:fs";

const guarda = new Map();
globalThis.localStorage = { getItem: k => guarda.get(k) ?? null, setItem: (k, v) => guarda.set(k, String(v)), removeItem: k => guarda.delete(k) };
globalThis.window = globalThis;
globalThis.addEventListener ??= () => {};
globalThis.document = new Proxy({ addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], documentElement: { style: {} }, body: null }, {});

const { textoDaPrevia, textoDoLote, textoDoCusto, initLotesPainel } = await import("../src/ui/js/lotesPainel.js");

assert.equal(textoDoCusto(0.002), "menos de US$ 0,01");
assert.equal(textoDoCusto(0.0941), "cerca de US$ 0,09");
assert.match(textoDoCusto(null), /não calculado/);
assert.equal(textoDaPrevia("quadros", { count: 0 }, { termo: "" }), "");
assert.equal(textoDaPrevia("quadros", { count: 0 }, { termo: "girafa" }), 'Nenhum quadro cita "girafa".');
assert.equal(textoDaPrevia("quadros", { count: 87, videos: 53, custo_maximo_usd: 0.0244 }, { termo: "celular" }), "87 quadros em 53 vídeos, cerca de US$ 0,02.");
assert.equal(textoDaPrevia("quadros", { count: 1, videos: 1, custo_maximo_usd: 0.001 }, { termo: "x" }), "1 quadro em 1 vídeo, menos de US$ 0,01.");
assert.match(textoDaPrevia("resumos", { count: 0 }), /já têm resumo/);
assert.match(textoDaPrevia("resumos", { count: 545, modelo: "m", custo_maximo_usd: 0.09 }), /^545 resumos com m/);
const base = { pedidos: 7, aplicados: 0, termo: "celular", criado: "hoje" };
assert.match(textoDoLote("quadros", { ...base, estado: "enviado", pronto: false }), /ainda processando/);
assert.equal(textoDoLote("quadros", { ...base, estado: "enviado", pronto: true }), '7 quadros que citam "celular": pronto.');
assert.match(textoDoLote("resumos", { ...base, termo: "", estado: "falhou" }), /7 resumos não terminou \(falhou\)/);
assert.equal(initLotesPainel(), null);

const html = fs.readFileSync(new URL("../src/ui/index.html", import.meta.url), "utf-8");
const visao = html.slice(html.indexOf('id="vision-container"'), html.indexOf('id="vision-feed-scroll"'));
assert.ok(visao.includes('id="btn-lotes"') && visao.includes('id="lotes-faixa"'), "botão e faixa ficam na aba Visão, antes da lista");
assert.ok(html.includes('<option value="person">'), "filtro Pessoas na busca");
const main = fs.readFileSync(new URL("../src/ui/js/main.js", import.meta.url), "utf-8");
assert.ok(main.includes("initLotesPainel();") && main.includes('data-type="person"'));
assert.match(main, /activeMediaFilter && SEARCH_STATE\.activeMediaFilter !== "person"/, "o filtro Pessoas não pode esvaziar a lista: nenhum resultado tem media_type person");
console.log("autoteste_lotes_painel: ok");
process.exit(0);
