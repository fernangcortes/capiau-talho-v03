// tests/autoteste_caixa_sugestao_titulos.mjs — A caixa de sugestão da aba Títulos só é reescrita quando muda o que ela mostra.
// Cada reescrita acorda o observador da lista da biblioteca, que redesenha a faixa de cores inteira no meio do arraste.
import assert from "node:assert/strict";

// Página mínima: conta as reescritas da caixa e guarda os botões que o HTML dela declara.
class Caixa {
    constructor() { this.escritas = 0; this._html = ""; this.botoes = {}; }
    get innerHTML() { return this._html; }
    set innerHTML(html) {
        this.escritas++;
        this._html = html;
        this.botoes = Object.fromEntries([...html.matchAll(/<button id="([^"]+)"/g)].map(m => [m[1], {}]));
    }
    querySelector(sel) { return this.botoes[sel.slice(1)] || null; }
}
class Aba {
    constructor() { this.caixa = null; this.grade = { innerHTML: "", querySelectorAll: () => [] }; }
    set innerHTML(html) { this.caixa = html.includes('id="text-ai-suggestion-box"') ? new Caixa() : null; }
    querySelector(sel) {
        if (sel === "#text-ai-suggestion-box") return this.caixa;
        return sel === "#titles-presets-grid" ? this.grade : null;
    }
    querySelectorAll() { return []; }
}
const aba = new Aba();
globalThis.window = globalThis;
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document = {
    getElementById: (id) => (id === "tab-titles" ? aba : null),
    querySelector: () => null, querySelectorAll: () => [], addEventListener() {},
    createElement: () => ({ style: {}, setAttribute() {} }), head: { appendChild() {} },
};

const { STATE } = await import("../src/ui/js/state.js");
const { TIMELINE_STATE } = await import("../src/ui/js/timelineState.js");
const { TEXT_AI_ENGINE } = await import("../src/ui/js/textAIEngine.js");
const { TITLES_TAB } = await import("../src/ui/js/titlesTab.js");

const plano = (video_id, inicio) => ({ id: `c${video_id}`, type: "video", track: "V1", video_id, timelineStartFrame: inicio, inFrame: 0, outFrame: 240 });
const mostra = (...cortes) => { STATE.activeTimelineCuts = cortes; STATE.emit("timelineCutsUpdated", cortes); };
const reescreve = (acao) => { const antes = aba.caixa.escritas; acao(); return aba.caixa.escritas - antes; };

STATE.allVideos = [
    { id: 1, person: "Pessoa Um", role: "Direção" },
    { id: 2, person: "Pessoa Dois", role: "Direção" },
    { id: 3, title: "" },
];
TIMELINE_STATE.playheadFrame = 50;
TEXT_AI_ENGINE.init();
TITLES_TAB.init();

// 1. Arraste: muitos avisos com o mesmo conteúdo não reescrevem a caixa
{
    mostra(plano(1, 0));
    assert.match(aba.caixa.innerHTML, /Pessoa Um/);
    assert.equal(reescreve(() => { for (let i = 0; i < 25; i++) mostra(plano(1, 0)); }), 0, "mesma sugestão reescreveu a caixa");

    mostra(plano(3, 0));
    assert.match(aba.caixa.innerHTML, /IA ativa na agulha/);
    assert.equal(reescreve(() => { for (let i = 0; i < 25; i++) mostra(plano(3, 0)); }), 0, "sem sugestão, a caixa foi reescrita à toa");
}

// 2. Mudou a sugestão, ou só o ponto de entrada dela: reescreve
{
    mostra(plano(1, 0));
    assert.equal(reescreve(() => mostra(plano(2, 0))), 1, "outra pessoa tem de aparecer");
    assert.match(aba.caixa.innerHTML, /Pessoa Dois/);
    assert.equal(reescreve(() => mostra(plano(2, 12))), 1, "só o startFrame mudou: o botão precisa do valor novo");
}

// 3. Ligar e desligar a reatividade, pelo botão da própria caixa
{
    assert.ok(reescreve(() => aba.caixa.querySelector("#btn-toggle-text-ai").onclick()) >= 1);
    assert.equal(TEXT_AI_ENGINE.reactiveEnabled, false);
    assert.match(aba.caixa.innerHTML, /Reatividade da IA desativada/);
    assert.ok(reescreve(() => aba.caixa.querySelector("#btn-toggle-text-ai").onclick()) >= 1);
    assert.equal(TEXT_AI_ENGINE.reactiveEnabled, true);
    assert.match(aba.caixa.innerHTML, /Pessoa Dois/);

    mostra(plano(3, 0));
    aba.caixa.querySelector("#btn-toggle-text-ai").onclick();
    assert.equal(TEXT_AI_ENGINE.reactiveEnabled, false, "desligar também funciona sem sugestão");
    TEXT_AI_ENGINE.setReactiveEnabled(true);
}

// 4. render() cria outra caixa: ela volta preenchida e com os botões ligados, mesmo sem mudar a sugestão
{
    mostra(plano(1, 0));
    const antiga = aba.caixa;
    TITLES_TAB.render();
    assert.notEqual(aba.caixa, antiga);
    assert.match(aba.caixa.innerHTML, /Pessoa Um/);
    assert.equal(typeof aba.caixa.querySelector("#btn-apply-ai-suggestion").onclick, "function");
    assert.equal(typeof aba.caixa.querySelector("#btn-toggle-text-ai").onclick, "function");
}

// 5. Inserir usa a sugestão atual, inclusive o ponto de entrada depois de o plano andar
{
    mostra(plano(1, 0));
    mostra(plano(1, 30));
    mostra(plano(1, 30));
    aba.caixa.querySelector("#btn-apply-ai-suggestion").onclick();
    const texto = STATE.activeTimelineCuts.find(c => c.type === "text");
    assert.ok(texto, "o título entrou na timeline");
    assert.equal(texto.timelineStartFrame, 30);
    assert.match(JSON.stringify(texto), /Pessoa Um/);
    assert.match(aba.caixa.innerHTML, /IA ativa na agulha/, "depois de inserir, a sugestão sai da caixa");
}

console.log("✅ autoteste_caixa_sugestao_titulos: a caixa só é reescrita quando muda o que ela mostra");
