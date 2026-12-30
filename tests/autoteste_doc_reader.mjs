// ======================================================================
// Autoteste: Leitor de Documentos (Bloco 5J)
// Execução: node tests/autoteste_doc_reader.mjs
// ======================================================================

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    normalizeForSearch,
    buildDocumentParagraphs,
    resolveExcerptRange,
    findMatchesInDocument,
    renderHighlightedContent
} from "../src/ui/js/docReader.js";
import { TAB_NAMES, TAB_PANEL_IDS } from "../src/ui/js/dockModel.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...p) => readFileSync(path.join(rootDir, ...p), "utf8");

console.log("=== INICIANDO AUTOTESTE: LEITOR DE DOCUMENTOS (5J) ===\n");

// 1. Normalização case/acento-insensível
assert.equal(normalizeForSearch("Ação & Épica — São João!"), "acao & epica — sao joao!");
assert.equal(normalizeForSearch(""), "");
console.log("✔ 1 passou: normalizeForSearch remove diacríticos e normaliza caixa.");

// 2. Quebra de parágrafos preservando offsets
{
    const content = "INT. ESTÚDIO - DIA\n\nAna entra com a câmera.\nEla olha o monitor.\n\nFIM DA CENA.";
    const paras = buildDocumentParagraphs(content);
    assert.equal(paras.length, 3, "3 parágrafos separados por \\n\\n");
    for (const p of paras) {
        assert.equal(content.slice(p.charStart, p.charEnd), p.text, `offset exato do parágrafo ${p.paraIdx}`);
    }
    assert.equal(paras[0].paraIdx, 0);
    assert.equal(paras[1].text, "Ana entra com a câmera.\nEla olha o monitor.");
    assert.equal(paras[2].text, "FIM DA CENA.");

    const crlf = "Bloco 1\r\n\r\nBloco 2";
    const crlfParas = buildDocumentParagraphs(crlf);
    assert.equal(crlfParas.length, 2);
    assert.equal(crlf.slice(crlfParas[1].charStart, crlfParas[1].charEnd), "Bloco 2");
}
console.log("✔ 2 passou: buildDocumentParagraphs preserva texto e offsets exatos (LF e CRLF).");

// 3. Resolução de trecho (offset exato, offset inválido -> fallback texto, espaços/quebras, para_idx)
{
    const content = "CENA 1 — OFICINA\n\nMaria fala sobre  a   iluminação\ndo estúdio com muita emoção.\n\nCENA 2 — RUA\n\nSom ambiente de feira.";

    // 3a. Offset exato consistente com o texto
    const target = "Maria fala sobre  a   iluminação\ndo estúdio";
    const start = content.indexOf(target);
    const end = start + target.length;
    const rOffset = resolveExcerptRange(content, { char_start: start, char_end: end, text: target });
    assert.deepEqual(rOffset, { start, end, source: "offset" });
    assert.equal(content.slice(rOffset.start, rOffset.end), target);

    // 3b. Offset inválido (fora de faixa) -> fallback por texto
    const rOutOfBounds = resolveExcerptRange(content, { char_start: 9999, char_end: 10050, text: "Som ambiente de feira." });
    assert.equal(rOutOfBounds.source, "text");
    assert.equal(content.slice(rOutOfBounds.start, rOutOfBounds.end), "Som ambiente de feira.");

    // 3c. Offset válido mas texto divergente -> cai no fallback textual!
    const rMismatch = resolveExcerptRange(content, { char_start: 0, char_end: 16, text: "Som ambiente de feira." });
    assert.equal(rMismatch.source, "text");
    assert.equal(content.slice(rMismatch.start, rMismatch.end), "Som ambiente de feira.");

    // 3d. Fallback textual tolerando múltiplas quebras/espaços e falta de acento
    const rLoose = resolveExcerptRange(content, { text: "Maria fala sobre a iluminacao do estudio" });
    assert.equal(rLoose.source, "text");
    assert.equal(content.slice(rLoose.start, rLoose.end), target);

    // 3e. Fallback por para_idx quando sem offset e sem texto
    const rPara = resolveExcerptRange(content, { para_idx: 3 });
    assert.equal(rPara.source, "para");
    assert.equal(content.slice(rPara.start, rPara.end), "Som ambiente de feira.");

    // 3f. Texto inexistente e sem offset/parágrafo válido -> null
    assert.equal(resolveExcerptRange(content, { text: "trecho que nao existe" }), null);
    assert.equal(resolveExcerptRange("", { char_start: 0, char_end: 1 }), null);
}
console.log("✔ 3 passou: resolveExcerptRange cobre offset exato, fallback por texto divergente/múltiplos espaços e para_idx.");

// 4. Busca interna case/acento-insensível
{
    const content = "A direção pediu ação. Outra acao na câmera; AÇÃO final!";
    const matches = findMatchesInDocument(content, "acao");
    assert.equal(matches.length, 3, "3 ocorrências de acao/ação/AÇÃO");
    assert.deepEqual(
        matches.map(m => content.slice(m.start, m.end)),
        ["ação", "acao", "AÇÃO"]
    );
    assert.deepEqual(findMatchesInDocument(content, "   "), []);
    assert.deepEqual(findMatchesInDocument(content, "inexistente"), []);
}
console.log("✔ 4 passou: findMatchesInDocument encontra acentos e caixas com offsets exatos.");

// 5. Renderização segura (anti-XSS e sobreposição de <mark>)
{
    const content = "<script>alert(1)</script> ação importante";
    const primary = { start: content.indexOf("ação"), end: content.indexOf("ação") + "ação importante".length };
    const matches = findMatchesInDocument(content, "acao");
    const html = renderHighlightedContent(content, primary, matches, 0);
    assert.ok(!html.includes("<script>"), "HTML escapado contra XSS");
    assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert.ok(html.includes('data-doc-hit="primary"'));
    assert.ok(html.includes("doc-reader-hit doc-reader-search-hit active"));
    assert.ok(html.includes('data-doc-match-idx="0"'));
}
console.log("✔ 5 passou: renderHighlightedContent escapa HTML e mescla destaques sobrepostos.");

// 6. Verificação estrutural dos 7 arquivos do dock + entradas de integração
{
    assert.ok(TAB_NAMES.includes("docreader"), "dockModel.TAB_NAMES inclui docreader");
    assert.ok(TAB_PANEL_IDS.includes("tabpanel-docreader"), "dockModel.TAB_PANEL_IDS inclui tabpanel-docreader");

    const indexHtml = read("src", "ui", "index.html");
    const tabPanelsJs = read("src", "ui", "js", "tabPanels.js");
    const wmJs = read("src", "ui", "js", "workspaceManager.js");
    const panelHtml = read("src", "ui", "panel.html");
    const panelGroupHtml = read("src", "ui", "panel-group.html");
    const mainJs = read("src", "ui", "js", "main.js");
    const libraryJs = read("src", "ui", "js", "library.js");
    const chatJs = read("src", "ui", "js", "chat.js");
    const apiJs = read("src", "ui", "js", "api.js");
    const css = read("src", "ui", "styles.css");
    const docReaderJs = read("src", "ui", "js", "docReader.js");

    assert.equal(indexHtml.match(/id="btn-tab-docreader"/g)?.length, 1, "exatamente 1 botão #btn-tab-docreader");
    assert.equal(indexHtml.match(/id="doc-reader-container"/g)?.length, 1, "exatamente 1 container #doc-reader-container");
    assert.ok(indexHtml.includes('<option value="doc">Documentos</option>'), "filtro doc no #search-filter");

    assert.ok(tabPanelsJs.includes('docreader: { title: "Leitor", icon: "fa-file-lines", container: "doc-reader-container" }'));
    assert.ok(tabPanelsJs.includes('tab === "docreader"'));
    assert.ok(wmJs.includes('"tabpanel-docreader"'));
    assert.ok(panelHtml.includes('"tabpanel-docreader": "Leitor"'));
    assert.ok(panelGroupHtml.includes('"tabpanel-docreader": "Leitor"'));

    assert.ok(apiJs.includes("static fetchDocument(docId)"));
    assert.ok(mainJs.includes('docreader: document.getElementById("doc-reader-container")'));
    assert.ok(mainJs.includes("initDocReader()"));
    assert.ok(mainJs.includes("window.openDocumentInReader"));
    assert.ok(mainJs.includes('data-type="doc"'));
    assert.ok(mainJs.includes("btn-open-doc-reader"));

    assert.ok(libraryJs.includes("window.openDocumentInReader?.(doc.id)"));
    assert.ok(chatJs.includes("window.openDocumentInReader(item.id, { text: item.text || \"\" })"));
    assert.ok(css.includes("/* === 5J: Leitor de Documentos === */"));
    assert.ok(!/\btitle="/.test(docReaderJs), "docReader.js não usa atributo title nativo");
}
console.log("✔ 6 passou: registro completo nos 7 arquivos do dock, API, busca, biblioteca, chat e CSS.");

console.log("\n=== AUTOTESTE LEITOR DE DOCUMENTOS CONCLUÍDO COM SUCESSO ===");
