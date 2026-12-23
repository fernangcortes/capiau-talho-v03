/** Autoteste da Ficha Técnica (creditsNormalizer.js): lê o cadastro do projeto, sobrevive a recarregar e só corrige GC por palavra inteira. */
import assert from "node:assert/strict";
import fs from "node:fs";

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = globalThis;
globalThis.addEventListener ??= () => {};
globalThis.document = new Proxy({ addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], documentElement: { style: {} }, body: null }, {});

const { STATE } = await import("../src/ui/js/state.js");
const { CapIAuAPI } = await import("../src/ui/js/api.js");
const { CreditsNormalizer } = await import("../src/ui/js/creditsNormalizer.js");

// ── Servidor de mentira: o cadastro mora nele, não no navegador ──
const linha = (nome, funcao = "", apelidos = [], personagem = "", status = "confirmed") =>
    ({ nome, funcao, apelidos, personagem: { nome: personagem }, cadastro: { nome, status } });
const banco = {
    1: [linha("Ana Moura", "Diretora", ["Aninha"]), linha("Tim", "Som"), linha("Vitória Gris", "Elenco; Dublê", [], "Karin"), linha("Sugerida Pela IA", "", [], "", "suggested")],
    2: [linha("Otto Braga", "Motorista")],
};
CapIAuAPI.checkCast = async (id) => ({ linhas: banco[id] });
const nomes = (f) => f.getOfficialCredits().map(c => c.name);

STATE.currentProjectId = 1;
const ficha = new CreditsNormalizer();
await ficha.init();
assert.deepEqual(nomes(ficha), ["Ana Moura", "Tim", "Vitória Gris"], "só pessoas confirmadas, em ordem");
assert.equal(ficha.findMatchingCredit("vitoria gris").role, "Karin; Dublê", "o GC de quem é do elenco traz a personagem");

// ── Recarregar a página = instância nova, sem nada guardado no navegador ──
const recarregada = new CreditsNormalizer();
assert.deepEqual(nomes(recarregada), []);
await recarregada.init();
assert.deepEqual(nomes(recarregada), nomes(ficha));
assert.equal(recarregada.findMatchingCredit("ANA MOURA").name, "Ana Moura");

// ── Trocar de projeto não leva a lista junto, nem quando a resposta antiga chega depois ──
const espera = () => new Promise(r => setTimeout(r, 5));
STATE.currentProjectId = 2;
assert.deepEqual(nomes(ficha), [], "antes da resposta, nada do projeto anterior");
await espera();
assert.deepEqual(nomes(ficha), ["Otto Braga"]);
assert.equal(ficha.findMatchingCredit("Ana Moura"), null);
const pendentes = [];
CapIAuAPI.checkCast = (id) => new Promise(ok => pendentes.push(() => ok({ linhas: banco[id] })));
STATE.currentProjectId = 1; STATE.currentProjectId = 2; STATE.currentProjectId = 1;
pendentes.reverse().forEach(responder => responder());
await espera();
assert.deepEqual(nomes(ficha), ["Ana Moura", "Tim", "Vitória Gris"]);

// ── Gravar em "Preparar nomes" atualiza sem recarregar; falha de rede não apaga a lista ──
CapIAuAPI.checkCast = async (id) => ({ linhas: banco[id] });
banco[1].push(linha("Ana Lira"));
STATE.emit("elencoAtualizado", 1);
await espera();
assert.ok(nomes(ficha).includes("Ana Lira"));
CapIAuAPI.checkCast = async () => { throw new Error("fora do ar"); };
await ficha.loadOfficialCredits();
assert.equal(nomes(ficha).length, 4);
assert.equal(ficha.loadError, "fora do ar");

// ── Palavra inteira ──
const acha = (t) => ficha.findMatchingCredit(t)?.name ?? null;
assert.equal(acha("Último dia"), null, "'Tim' dentro de 'Último' não é o Tim");
assert.equal(acha("Entrevista_Tim-02.mp4"), "Tim");
assert.equal(acha("aninha"), "Ana Moura");
assert.equal(acha("Moura"), "Ana Moura");
assert.equal(acha("Mour"), null);
assert.equal(acha("Ana"), null, "duas Anas: não escolhe sozinho");
assert.equal(acha("Ana Moura e Tim"), null, "duas pessoas no texto");
assert.equal(acha(" - "), null);
ficha.credits.push({ name: "Ana", role: "", variations: [] });
assert.equal(acha("Entrevista Ana Moura"), "Ana Moura", "o nome mais completo vale");

// ── Corrigir GCs ──
const gc = (text, extra = {}) => ({ type: "text", text, subtext: "", textCategory: "lower_third", ...extra });
const clips = [gc("ana moura"), gc("Último dia"), gc("Depois a Ana Moura chegou.", { textCategory: "subtitle" }), gc("Depois a Ana Moura chegou.", { textCategory: undefined, legenda: {} }),
    gc("Capítulo 2: Tim", { textCategory: "chapter" }), { type: "video", text: "Tim" }, gc("Tim", { subtext: "Som" })];
const antes = structuredClone(clips);
assert.equal(ficha.corrigirGCs(clips), 1);
assert.deepEqual([clips[0].text, clips[0].subtext], ["Ana Moura", "Diretora"]);
assert.deepEqual(clips.slice(1), antes.slice(1), "legenda, capítulo e texto sem pessoa ficam intactos");

// ── Ligações ──
const ui = (p) => fs.readFileSync(new URL("../src/ui/" + p, import.meta.url), "utf8");
assert.ok(ui("js/main.js").includes("CREDITS_NORMALIZER.init();"));
assert.ok(!/official_credits|saveOfficialCredits/.test(ui("js/creditsNormalizer.js")), "não há segunda lista");
console.log("autoteste_ficha_tecnica: ok");
process.exit(0);
