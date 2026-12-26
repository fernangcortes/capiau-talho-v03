// Autoteste dos defeitos 12 e 13: as dicas dos botões da timeline e os avisos de ferramenta leem a tecla do
// perfil de atalhos ATIVO (e refazem ao trocar de perfil), e os textos estão em português.
//
// Executa em Node.js: node tests/autoteste_dicas_atalhos.mjs
// Contra outra cópia do código: TALHO_JS=/caminho/src/ui/js node tests/autoteste_dicas_atalhos.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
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
const { TIMELINE_STATE } = await imp("timelineState.js");
const { KEYMAP_SERVICE } = await imp("keymapService.js");
const { CapiauTimelineInteraction } = await imp("timelineInteraction.js");

console.log("=== DICAS DE ATALHO: TECLA DO PERFIL ATIVO E TEXTOS EM PORTUGUÊS ===");

let falhas = 0;
function caso(nome, fn) {
    try { fn(); console.log(`  ✔ ${nome}`); }
    catch (e) { falhas++; console.log(`  ✘ ${nome}\n      ${e.message.split("\n").slice(0, 8).join("\n      ")}`); }
}

// Lê o index.html e monta "elementos" de mentira para os botões que têm modelo de dica.
const htmlPath = path.resolve(aqui, "..", "src", "ui", "index.html");
const html = fs.readFileSync(htmlPath, "utf8");
const botoes = [];
for (const m of html.matchAll(/<button\b[^>]*data-tooltip-tpl="([^"]*)"[^>]*>/g)) {
    const idm = m[0].match(/\bid="([^"]+)"/);
    const attrs = { "data-tooltip-tpl": m[1], "data-tooltip": (m[0].match(/data-tooltip="([^"]*)"/) || [])[1] };
    botoes.push({ id: idm && idm[1], attrs, getAttribute(k) { return this.attrs[k]; }, setAttribute(k, v) { this.attrs[k] = v; } });
}
const docFalso = { querySelectorAll: (sel) => (sel === "[data-tooltip-tpl]" ? botoes : []), getElementById: () => null };
const interacao = new CapiauTimelineInteraction({ rulerHeight: 30, requestRedraw: () => {} }, null);
const dica = (id) => botoes.find(b => b.id === id).attrs["data-tooltip"];

caso("o index.html tem modelo de dica nos botões das ferramentas", () => {
    assert.ok(botoes.length >= 15, `só ${botoes.length}`);
    for (const id of ["btn-tool-slip", "btn-tool-slide", "btn-tool-rolling", "btn-tool-rate-stretch", "btn-tool-select", "btn-tool-blade"]) {
        assert.ok(botoes.some(b => b.id === id), id);
    }
});

caso("todo comando citado num modelo existe e o texto fixo de fábrica bate com o perfil Padrão", () => {
    KEYMAP_SERVICE.setPreset("capiau");
    for (const b of botoes) {
        const antes = b.attrs["data-tooltip"];
        interacao.atualizarDicasDeAtalho(docFalso);
        assert.ok(!/sem atalho/.test(b.attrs["data-tooltip"]), `${b.id}: ${b.attrs["data-tooltip"]}`);
        assert.equal(b.attrs["data-tooltip"], antes, `${b.id}: o texto fixo do HTML está diferente do gerado`);
    }
});

caso("rolling: Padrão mostra Shift + N; Premiere mostra N (não a tecla escrita à mão)", () => {
    KEYMAP_SERVICE.setPreset("capiau"); interacao.atualizarDicasDeAtalho(docFalso);
    assert.match(dica("btn-tool-rolling"), /\(Shift \+ N\)/);
    KEYMAP_SERVICE.setPreset("premiere"); interacao.atualizarDicasDeAtalho(docFalso);
    assert.match(dica("btn-tool-rolling"), /\(N\)/);
    assert.doesNotMatch(dica("btn-tool-rolling"), /Shift/);
});

caso("velocidade (Rate Stretch): cada perfil mostra a sua tecla", () => {
    const esperado = { capiau: /Shift \+ R ou X/, kdenlive: /\(Shift \+ R\)/, premiere: /\(R\)/, resolve: /R ou Shift \+ R/, finalcut: /\(R\)/ };
    for (const [p, re] of Object.entries(esperado)) {
        KEYMAP_SERVICE.setPreset(p); interacao.atualizarDicasDeAtalho(docFalso);
        assert.match(dica("btn-tool-rate-stretch"), re, `${p}: ${dica("btn-tool-rate-stretch")}`);
    }
});

caso("seleção de faixa, lâmina e dividir mudam junto com o perfil", () => {
    KEYMAP_SERVICE.setPreset("premiere"); interacao.atualizarDicasDeAtalho(docFalso);
    assert.match(dica("btn-tool-track-forward"), /\(A\)/);
    assert.match(dica("btn-split-playhead"), /Ctrl \+ K/);
    KEYMAP_SERVICE.setPreset("resolve"); interacao.atualizarDicasDeAtalho(docFalso);
    assert.match(dica("btn-tool-blade"), /\(B\)/);
});

caso("trocar de perfil pelo evento keymapChanged refaz as dicas sozinho", () => {
    // liga o mesmo ouvinte que a barra usa
    const ouvintes = [];
    const stateAntes = STATE.on;
    interacao.__dicasDeAtalhoLigadas = false;
    STATE.on = (nome, fn) => { if (nome === "keymapChanged") ouvintes.push(fn); };
    try {
        // reproduz o trecho de montagem: atualiza e registra o ouvinte
        interacao.atualizarDicasDeAtalho(docFalso);
        interacao.__dicasDeAtalhoLigadas = true;
        STATE.on("keymapChanged", () => interacao.atualizarDicasDeAtalho(docFalso));
    } finally { STATE.on = stateAntes; }
    KEYMAP_SERVICE.setPreset("capiau"); ouvintes.forEach(f => f());
    assert.match(dica("btn-tool-rolling"), /Shift \+ N/);
    KEYMAP_SERVICE.setPreset("kdenlive"); ouvintes.forEach(f => f());
    assert.doesNotMatch(dica("btn-tool-rolling"), /Shift/);
});

caso("atalho personalizado também aparece na dica", () => {
    KEYMAP_SERVICE.setPreset("capiau");
    KEYMAP_SERVICE.setBinding ? KEYMAP_SERVICE.setBinding("tools.rolling", ["Ctrl+KeyJ"]) : (KEYMAP_SERVICE.activeBindings["tools.rolling"] = ["Ctrl+KeyJ"]);
    interacao.atualizarDicasDeAtalho(docFalso);
    assert.match(dica("btn-tool-rolling"), /Ctrl \+ J/);
    KEYMAP_SERVICE.setPreset("capiau");
});

caso("o aviso ao ligar o rolling usa a tecla do perfil", () => {
    for (const [p, re] of [["capiau", /\(Shift \+ N\)/], ["premiere", /\(N\)/]]) {
        KEYMAP_SERVICE.setPreset(p);
        const avisos = [];
        window.showToast = (m) => avisos.push(m);
        const tecla = KEYMAP_SERVICE.activeBindings["tools.rolling"][0];
        const shift = /Shift/.test(tecla);
        interacao.onKeyDown({ code: "KeyN", key: shift ? "N" : "n", ctrlKey: false, shiftKey: shift, altKey: false, metaKey: false, preventDefault() {}, stopPropagation() {}, target: { tagName: "DIV" } });
        window.showToast = undefined;
        assert.ok(avisos.some(a => /Rolling/.test(a) && re.test(a)), `${p}: ${JSON.stringify(avisos)}`);
        assert.ok(!avisos.some(a => /Tool\b/.test(a)));
    }
    KEYMAP_SERVICE.setPreset("capiau");
});

caso("textos em português: nenhuma dica de ferramenta traz 'Tool' em inglês", () => {
    for (const b of botoes) assert.doesNotMatch(b.attrs["data-tooltip-tpl"], /\bTool\b/, b.id);
    const fontes = fs.readFileSync(path.join(jsDir, "timelineInteraction.js"), "utf8");
    const semComentarios = fontes.split(/\r?\n/).filter(l => !/^\s*\/\//.test(l)).join("\n");
    assert.ok(!/Ripple Trim /.test(semComentarios), "sobrou 'Ripple Trim' em português misturado nas mensagens");
    assert.ok(/Aparado do início até a agulha/.test(fontes) && /Aparado da agulha até o fim/.test(fontes));
    assert.ok(/Para usar o slide, o plano precisa ter um vizinho de cada lado, na mesma pista\./.test(fontes));
    assert.ok(!/Slide requer clipes adjacentes/.test(fontes));
});

caso("singular e plural: 1 quadro / 2 quadros nos avisos novos", () => {
    assert.equal(interacao.textoFusaoEncurtada({ de: 30, para: 1 }), "Fusão encurtada de 30 quadros para 1 quadro: o plano ficou curto para ela.");
    const rel = { nothingToMove: false, fullyClosed: false, blocked: false, actualDelta: 1, desiredDelta: 1 + 1, remaining: 1, leftovers: [{ track: "V1", frames: 1 }, { track: "A1", frames: 2 }], heldTracks: [] };
    const d = TIMELINE_STATE.describeRippleReport(rel, "Ripple");
    assert.match(d.text, /1 quadro na pista V1; 2 quadros na pista A1/);
    assert.match(d.text, /fechou 1 de 2 quadros/);
});

console.log(falhas ? `\n✘ ${falhas} falha(s).` : "\n🎉 DICAS DE ATALHO: TUDO PASSOU.");
process.exit(falhas ? 1 : 0);
