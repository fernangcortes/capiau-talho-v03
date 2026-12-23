// Painéis Abrir e Importar timeline: regras de lista, datas, conferência e ligação com o app.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    formatarData, formatarDuracao, frasesDoConteudo, htmlMiniatura, montarLista, situacaoDaMidia, sugerirMidias, tipoDaTimeline,
} from "../src/ui/js/timelineCatalogo.js";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ler = f => readFileSync(path.join(raiz, "src", "ui", f), "utf8");
let n = 0;
const ok = msg => console.log(`  ✔ [${++n}] ${msg}`);

const T = (id, name, updated_at, extra = {}) => ({ id, name, updated_at, kind: "sequence", description: "Corte criado no editor", ...extra });
const base = [
    T(1, "Versão 1 - Rascunho", "2026-08-26 01:00:00", { duracao_s: 50 }),
    T(2, "Versão 1 - Rascunho", "2026-10-09 17:40:13", { duracao_s: 10 }),
    T(3, "88 (export 2026-10-09 17:34)", "2026-10-09 17:34:16"),
    T(4, "88", "2026-10-09 16:48:43", { duracao_s: 90 }),
    T(5, "Rascunho (export 2026-09-29 21:51) (Clone)", "2026-12-13 03:17:29", { kind: "ai_clone" }),
    T(6, "7v3", "2026-08-24 15:10:09", { description: "Versão salva pelo painel de exportação" }),
];

assert.deepEqual(base.map(tipoDaTimeline), ["edicao", "edicao", "export", "edicao", "clone", "export"]);
ok("clone vence exportação; exportação reconhecida pelo nome ou pela descrição");

let r = montarLista(base);
assert.deepEqual(r.contagem, { edicao: 3, export: 2, clone: 1 });
assert.deepEqual(r.grupos.map(g => g.itens.map(t => t.id)), [[2, 1], [4]]);
ok("mesmo nome vira um grupo, a mais recente na frente");
assert.deepEqual(montarLista(base, { ordem: "duracao" }).grupos.map(g => g.itens[0].id), [4, 1]);
assert.deepEqual(montarLista(base, { ordem: "nome" }).grupos.map(g => g.nome), ["88", "Versão 1 - Rascunho"]);
ok("ordena por duração e por nome");
r = montarLista(base, { busca: "VERSAO rasc" });
assert.deepEqual(r.grupos.flatMap(g => g.itens.map(t => t.id)), [2, 1]);
assert.equal(montarLista(base, { busca: "88" }).grupos.length, 2, "a busca atravessa as abas");
assert.deepEqual(montarLista(null).grupos, []);
ok("busca ignora acento e caixa e vale para todas as abas");

const agora = new Date(2026, 11, 22, 15, 0).getTime();
assert.equal(formatarData(new Date(2026, 11, 22, 9, 5).getTime(), agora), "hoje 09:05");
assert.equal(formatarData(new Date(2026, 11, 21, 23, 59).getTime(), agora), "ontem 23:59");
assert.equal(formatarData(new Date(2026, 9, 9, 17, 40).getTime(), agora), "09/10/2026 17:40");
assert.deepEqual([formatarDuracao(0), formatarDuracao(200), formatarDuracao(8048)], ["00:00", "03:20", "2:14:08"]);
ok("datas relativas e durações");

const mini = htmlMiniatura([{ id: '"><b>', kind: "audio", blocos: [[0, 500, "ok"], [500, 1000, "offline"]] }], { rotulos: true });
assert.ok(mini.includes("left:50.0%;width:50.0%") && mini.includes("falta") && !mini.includes("<b>"));
ok("miniatura posiciona, marca offline e escapa o nome da pista");

const sit = (estado, fora_da_duracao = 0) => situacaoDaMidia({ estado, fora_da_duracao }).grupo;
assert.deepEqual([sit("ausente"), sit("ambiguo"), sit("nome"), sit("outro_projeto"), sit("exato"), sit("escolhida"), sit("exato", 2)],
    ["falta", "falta", "conferir", "conferir", "ok", "ok", "conferir"]);
ok("situação de cada mídia na conferência");
assert.deepEqual(frasesDoConteudo({ transicoes: 1, efeitos_ignorados: 2 }), { vem: ["Cortes e pistas", "1 transição"], fora: ["2 efeitos ficam de fora"] });
const comTitulos = frasesDoConteudo({ marcadores: 7, titulos: 1, titulos_sem_texto: 2, titulos_ignorados: 1, legendas_ignoradas: 6 });
assert.deepEqual(comTitulos.vem, ["Cortes e pistas", "1 título", "7 marcadores"]);
assert.equal(comTitulos.fora.length, 3);
assert.ok(comTitulos.fora[0].startsWith("2 títulos vieram sem o texto") && comTitulos.fora[2] === "6 legendas ficam de fora");
ok("diz o que vem e o que se perde");

const acervo = [{ nome: "IMG_2367.MOV" }, { nome: "C0127_proxy.mp4" }, { nome: "C0128.MP4" }];
assert.equal(sugerirMidias("C0127.MP4", acervo)[0].nome, "C0127_proxy.mp4");
assert.equal(sugerirMidias("", acervo).length, 3);
assert.equal(sugerirMidias("zzz", acervo).length, 0);
ok("sugere a mídia parecida ao localizar");

const paineis = ler("js/panels.js");
assert.ok(paineis.includes("abrirPainelTimelines(") && paineis.includes("abrirImportacao("));
assert.ok(!paineis.includes("Digite o ID da timeline"), "não pede mais ID digitado");
assert.ok(!ler("index.html").includes("import-timeline-modal"), "modal antigo removido");
assert.ok(ler("js/timelineRenderer.js").includes("cut.offline"));
const css = ler("styles.css");
for (const c of [".tl-janela", ".tl-linha.sel", ".tl-midia", ".tl-bloco.falta"]) assert.ok(css.includes(c), c);
ok("ligado aos botões da barra e aos estilos");
console.log(`\n✅ ${n} verificações passaram.`);
