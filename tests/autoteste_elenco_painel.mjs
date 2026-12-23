/** Autoteste de "Preparar nomes" (elencoPainel.js): leitura dos créditos, escolhas, pedido e frases da janela de transcrição. */
import assert from "node:assert/strict";
import fs from "node:fs";

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = globalThis;
globalThis.addEventListener ??= () => {};
globalThis.document = new Proxy({ addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], documentElement: { style: {} }, body: null }, {});

const { itensDosCreditos, montarPedido, nomeDePersonagem, prepararLinha, textoDosNomes, initElencoPainel } = await import("../src/ui/js/elencoPainel.js");
const { CREDITS_NORMALIZER } = await import("../src/ui/js/creditsNormalizer.js");
const ler = (t) => itensDosCreditos(CREDITS_NORMALIZER.extractCreditsFromText(t));
const um = (lista, nome) => lista.find(i => i.nome === nome);

// ── Leitura ──
const md = ler(`# Créditos
## Elenco
Karin — VITÓRIA GRIS · Detetive Carlos — OTÁVIO REIS · Advogada — NINA PRADO
## Direção
Direção — ANA MOURA · Dublê — VITÓRIA GRIS
## Pós
**Making of** — Edição: CAIO LIRA
**Acessibilidade** — Legenda descritiva: ISA ROCHA · Libras: BRUNA SÁ`);
assert.deepEqual(um(md, "Vitória Gris"), { nome: "Vitória Gris", funcao: "Elenco; Dublê", personagem: "Karin" });
assert.equal(um(md, "Otávio Reis").personagem, "Detetive Carlos");
assert.equal(um(md, "Nina Prado").personagem, "", "'Advogada' é função, não nome de personagem");
assert.equal(um(md, "Ana Moura").personagem, "");
assert.ok(um(md, "Caio Lira") && um(md, "Isa Rocha") && um(md, "Bruna Sá"), "nome depois de subtítulo em negrito não se perde");

const pdf = ler("ELENCO\nKarin ........ VITÓRIA GRIS\nMabel\tNINA PRADO\n\nDireção de fotografia\nCAIO LIRA\n\nSom direto    ANA MOURA");
assert.equal(um(pdf, "Vitória Gris").personagem, "Karin");
assert.equal(um(pdf, "Nina Prado").personagem, "Mabel");
assert.deepEqual(um(pdf, "Caio Lira"), { nome: "Caio Lira", funcao: "Direção de fotografia", personagem: "" });
assert.equal(um(pdf, "Ana Moura").funcao, "Som direto");
assert.deepEqual(ler("Karin — VITÓRIA GRIS")[0], { nome: "Vitória Gris", funcao: "Elenco", personagem: "Karin" }, "sem título de seção");
assert.equal(nomeDePersonagem("Figuração (Casa de Chá)"), "");
assert.equal(ler("um texto qualquer").filter(i => i.personagem).length, 0);

// ── Escolhas ──
const linha = (l) => prepararLinha({ funcao: "", apelidos: [], candidatos: [], cadastro: null, personagem: { nome: "" }, ...l });
const novo = linha({ nome: "Ana Moura", situacao: "novo" });
const empresa = linha({ nome: "Lopes Advogados", situacao: "novo" });
const rejeitado = linha({ nome: "Otávio Reis", situacao: "novo", rejeitado: true });
assert.deepEqual([novo.marcado, empresa.marcado, rejeitado.marcado], [true, false, false]);

const grafia = linha({ nome: "Filipe Lira", situacao: "grafia", apelidos: ["Lipe"], cadastro: { nome: "Felipe Lira", apelidos: ["Lipe"] }, personagem: { nome: "Johnatan", no_roteiro: "JONATHAN" } });
assert.equal(grafia.escolha, "creditos", "a versão dos créditos vem marcada");
assert.deepEqual(montarPedido([grafia]).pessoas[0], { nome: "Filipe Lira", eram: ["Felipe Lira"], funcao: "", apelidos: ["Lipe"], personagem: "Johnatan", personagem_era: "JONATHAN" });
Object.assign(grafia, { escolha: "cadastro", nome: "Felipe Lira", usarRoteiro: true });
assert.deepEqual(montarPedido([grafia]).pessoas[0], { nome: "Felipe Lira", eram: [], funcao: "", apelidos: ["Lipe"], personagem: "JONATHAN", personagem_era: null });

const duvida = linha({ nome: "Raphael Farias", situacao: "duvida", cadastro: { nome: "Rafael", apelidos: [] } });
assert.deepEqual(montarPedido([duvida]), { pessoas: [], pendentes: 1 }, "dúvida sem resposta não grava nada");
Object.assign(duvida, { escolha: "outra", marcado: true });
assert.deepEqual(montarPedido([duvida]).pessoas[0].eram, [], "duas pessoas: o cadastro antigo fica como está");

const moura = linha({ nome: "Daniel Moura", situacao: "novo" });
const foto = linha({ nome: "Daniel Foto", situacao: "duvida", apelidos: ["Dani"], candidatos: ["Daniel Moura", "Daniel Madeira"], cadastro: { nome: "Daniel Foto", apelidos: ["Dani"] } });
assert.equal(montarPedido([moura, foto]).pendentes, 1);
foto.candidato = "Daniel Moura";
assert.deepEqual(montarPedido([foto, moura]), { pessoas: [{ nome: "Daniel Moura", eram: ["Daniel Foto"], funcao: "", apelidos: ["Dani"], personagem: "", personagem_era: null }], pendentes: 0 });
foto.candidato = "outra";
assert.equal(montarPedido([foto, moura]).pessoas.length, 1);

const igual = linha({ nome: "Radha Nunes", situacao: "igual", funcao: "Montadora", cadastro: { nome: "Radha Nunes", funcao: "Montadora", personagem: "" } });
assert.equal(igual.marcado, false, "quem já está certo não é regravado");

// ── Janela de transcrição ──
const nomes = { ligado: true, recebe: true, motor: "AssemblyAI Universal-3.5 Pro", no_projeto: 12, ensinados: 12 };
assert.match(textoDosNomes(nomes), /^Nomes: 12 serão ensinados/);
assert.match(textoDosNomes({ ...nomes, no_projeto: 1, ensinados: 1 }), /1 será ensinado/);
assert.match(textoDosNomes({ ...nomes, no_projeto: 0, ensinados: 0 }), /nenhum cadastrado/);
assert.match(textoDosNomes({ ...nomes, ligado: false, ensinados: 0 }), /desligado em Configurações/);
assert.match(textoDosNomes({ ...nomes, recebe: false, ensinados: 0, motor: "NVIDIA Parakeet" }), /NVIDIA Parakeet não recebe nomes/);
assert.match(textoDosNomes({ ...nomes, motor: "Deepgram Nova-3", ensinados: 9 }), /9 de 12 .*cabe em Deepgram/);
assert.equal(textoDosNomes(undefined), "");
assert.equal(initElencoPainel(), null);

// ── Ligações com a tela ──
const ui = (f) => fs.readFileSync(new URL(`../src/ui/${f}`, import.meta.url), "utf-8");
const html = ui("index.html");
const docs = html.slice(html.indexOf('id="tab-docs"'), html.indexOf('id="tab-faces"'));
assert.ok(docs.includes('id="btn-preparar-nomes"') && docs.includes('id="elenco-faixa"'), "a faixa fica na aba Docs");
assert.ok(docs.indexOf('id="elenco-faixa"') < docs.indexOf('id="doc-list"'), "e empurra a lista de documentos");
const biblioteca = ui("js/library.js");
assert.ok(biblioteca.includes("textoDosNomes(previa.nomes)") && biblioteca.includes('okTrans === "extra"'));
assert.equal(biblioteca.match(/CapIAuAPI\.transcribeVideo\(/g).length, biblioteca.match(/await conferirNomesAntes\(/g).length, "todo botão de um vídeo só passa pela conferência");
assert.ok(ui("js/main.js").includes("initElencoPainel();"));
assert.ok(ui("js/faces.js").includes('STATE.on("elencoAtualizado"'), "nomear rosto usa a lista gravada");
console.log("autoteste_elenco_painel: ok");
process.exit(0);
