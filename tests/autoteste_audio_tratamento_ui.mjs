// Autoteste UI — Tratamento de Áudio (propagação de detail HTTP, aviso IA proativo e layout Loudness alvo/teto).
// Rodar: node tests/autoteste_audio_tratamento_ui.mjs
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

const dir = path.dirname(url.fileURLToPath(import.meta.url));
const raiz = path.join(dir, "..");
const jsPath = path.join(raiz, "src", "ui", "js", "timelineInteraction.js");
const cssPath = path.join(raiz, "src", "ui", "styles.css");

const jsFonte = fs.readFileSync(jsPath, "utf8");
const cssFonte = fs.readFileSync(cssPath, "utf8");

// --- 1) Estrutura HTML/CSS sem label vazio e com sub-blocos de sliders explicados ---
assert.ok(
    jsFonte.includes('class="adjustments-row adj-ar-loudnorm-row" data-control-id="ar_loudnorm"'),
    "Linha ar_loudnorm usa adj-ar-loudnorm-row"
);
assert.ok(
    !jsFonte.includes('<div class="adjustments-row" data-control-id="ar_loudnorm">\n                            <label></label>'),
    "Removido <label></label> vazio que causava indentação falsa"
);
assert.ok(
    jsFonte.includes('id="adj-ar-ia-sliders"')
    && jsFonte.includes('id="adj-ar-ia-db"')
    && jsFonte.includes('id="adj-ar-ia-sem-limite"')
    && jsFonte.includes('id="adj-ar-ia-mix"'),
    "Controles de força, sem limite e mistura da IA presentes no HTML"
);
assert.ok(
    jsFonte.includes('id="adj-ar-loudnorm-sliders"')
    && jsFonte.includes('id="adj-ar-lufs"')
    && jsFonte.includes('id="adj-ar-teto"')
    && jsFonte.includes('data-ar-lufs-preset="-16"'),
    "Sliders e pílulas de Loudness alvo e Teto de pico presentes no HTML"
);
assert.ok(
    cssFonte.includes(".adj-ar-subsliders")
    && cssFonte.includes(".adj-ar-slider-desc")
    && cssFonte.includes(".adj-ar-pill-btn"),
    "CSS estiliza sub-sliders, micro-explicações e pílulas"
);
assert.ok(
    cssFonte.includes(".sidebar-minimal .adjustments-row.adj-ar-loudnorm-row .adj-ar-check-label"),
    "CSS preserva rótulo de checkbox visível em todos os modos de sidebar"
);
assert.ok(
    jsFonte.includes('id="btn-adj-ar-toggle-help"')
    && jsFonte.includes("adj-ar-hide-help")
    && (jsFonte.match(/adj-ar-help-text/g) || []).length >= 6,
    "Botão de ligar/desligar explicações e marcação .adj-ar-help-text presentes no HTML"
);
assert.ok(
    cssFonte.includes('[data-section-id="audio_render"].adj-ar-hide-help .adj-ar-help-text'),
    "CSS oculta .adj-ar-help-text quando .adj-ar-hide-help está ativo"
);

// --- 2) Ambiente mínimo para testar CapiauTimelineInteraction ---
const noopEl = () => ({
    style: {},
    classList: { add() {}, remove() {}, contains() { return false; } },
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 300 }; },
});
globalThis.document = {
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement() { return noopEl(); },
    addEventListener() {},
    body: noopEl(),
};
const storeMem = new Map();
globalThis.localStorage = {
    getItem: (k) => (storeMem.has(k) ? storeMem.get(k) : null),
    setItem: (k, v) => { storeMem.set(k, String(v)); },
    removeItem: (k) => { storeMem.delete(k); },
};
globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    showToast() {},
    localStorage: globalThis.localStorage,
    player: { programPlayer: null },
};

const { STATE } = await import("../src/ui/js/state.js");
const { TIMELINE_STATE } = await import("../src/ui/js/timelineState.js");
const { CapiauTimelineInteraction } = await import("../src/ui/js/timelineInteraction.js");

TIMELINE_STATE.fps = 24;
TIMELINE_STATE.setTracks([
    { id: "V1", name: "Vídeo", kind: "video" },
    { id: "A1", name: "Áudio", kind: "audio" },
]);

const inter = new CapiauTimelineInteraction({ canvas: noopEl(), requestRedraw() {} });

// 2a. _extrairErroHttpAudio extrai string, array Pydantic e cai no fallback sem JSON
assert.strictEqual(
    await inter._extrairErroHttpAudio({
        status: 400,
        json: async () => ({ detail: "Este preset usa denoise por IA, mas o motor de IA não está disponível." }),
    }),
    "Este preset usa denoise por IA, mas o motor de IA não está disponível."
);
assert.strictEqual(
    await inter._extrairErroHttpAudio({
        status: 422,
        json: async () => ({ detail: [{ msg: "Field required" }, { msg: "Invalid range" }] }),
    }),
    "Field required; Invalid range"
);
assert.strictEqual(
    await inter._extrairErroHttpAudio({
        status: 404,
        json: async () => { throw new Error("not json"); },
    }, "Rota de render não encontrada no servidor (HTTP 404)."),
    "Rota de render não encontrada no servidor (HTTP 404)."
);

// 2b. aplicarRenderAudio propaga detail HTTP 400 (não genérico "O servidor respondeu HTTP 400.")
STATE.activeTimelineCuts = [
    { id: "c_ia_1", type: "video", video_id: 52, track: "A1", in: 0, out: 15, effects: [] },
];
const btnApl = { disabled: false, innerHTML: "Aplicar" };
const btnPrev = { disabled: false, innerHTML: "Prever 15 s" };
const saidaPrev = { innerHTML: "" };
const fakeContainer = {
    isConnected: true,
    querySelector(sel) {
        if (sel === "#adj-ar-aplicar") return btnApl;
        if (sel === "#adj-ar-previa") return btnPrev;
        if (sel === "#adj-ar-previa-out") return saidaPrev;
        if (sel === "#adj-ar-preset") return { value: "resgate_ia" };
        if (sel === "#adj-ar-reparo") return { checked: true };
        if (sel === "#adj-ar-fala") return { checked: false };
        if (sel === "#adj-ar-loudnorm") return { checked: true };
        if (sel === "#adj-ar-limitador") return { checked: true };
        if (sel === "#adj-ar-lufs") return { value: "-16" };
        if (sel === "#adj-ar-teto") return { value: "-1.5" };
        if (sel === 'input[name="adj-ar-motor"]:checked') return { value: "local" };
        return null;
    },
};

const detalheEsperado = "Este preset usa denoise por IA, mas o motor de IA não está disponível nesta máquina.";
inter._fetchRenderDuble = async () => ({
    ok: false,
    status: 400,
    json: async () => ({ detail: detalheEsperado }),
});

await inter.aplicarRenderAudio(fakeContainer, "c_ia_1");
assert.strictEqual(inter._erroRenderDe("c_ia_1"), detalheEsperado, "aplicarRenderAudio registra detail real");
const efApl = STATE.activeTimelineCuts[0].effects.find((e) => e.type === "audio_render");
assert.strictEqual(efApl.status, "failed");

// 2c. _tocarPreviaAudioRender propaga detail HTTP 400 e erroPoll no polling
await inter._tocarPreviaAudioRender(fakeContainer, "c_ia_1");
assert.ok(saidaPrev.innerHTML.includes(detalheEsperado), "_tocarPreviaAudioRender exibe detail real no HTTP 400");
assert.ok(!saidaPrev.innerHTML.includes("O servidor respondeu HTTP 400."), "Sem mensagem genérica quando há detail");

inter._esperarRenderDuble = async () => {};
inter._fetchRenderDuble = async (url) => {
    if (String(url).endsWith("/audio/render")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, status: "pending", chain_hash: "abc12345" }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, status: "failed", erro: "Falha no worker durante o denoise." }) };
};
await inter._tocarPreviaAudioRender(fakeContainer, "c_ia_1");
assert.ok(saidaPrev.innerHTML.includes("Falha no worker durante o denoise."), "Polling de prévia propaga erro real do servidor");

// 2d. _consultarStatusMotorIa consulta /api/audio/denoise/status com cache TTL
let chamadasStatus = 0;
inter._fetchStatusIaDuble = async (u) => {
    chamadasStatus++;
    assert.strictEqual(u, "/api/audio/denoise/status");
    return {
        ok: true,
        json: async () => ({ ok: false, motor: "dpdfnet", motivo: "sherpa-onnx nao instalado" }),
    };
};
const st1 = await inter._consultarStatusMotorIa();
const st2 = await inter._consultarStatusMotorIa();
assert.strictEqual(chamadasStatus, 1, "Status IA usa cache TTL");
assert.strictEqual(st1.ok, false);
assert.strictEqual(st2.motivo, "sherpa-onnx nao instalado");

// 2e. Sliders da IA (Força, Remover limite, Mistura) + Loudness na montagem e reabertura
assert.deepStrictEqual(
    inter._montarCadeiaLocal({ reparo: true, ia: true, denoise_ia_db: 10, denoise_ia_mix: 70, loudnorm: true, lufs: -16, teto: -1.5, limitador: true }),
    ["adeclip", "adeclick", "denoise_ia:10:70", "loudnorm:-16:-1.5", "alimiter:-1.5"],
    "Mistura < 100% entra como 2o parâmetro de denoise_ia"
);
assert.deepStrictEqual(
    inter._montarCadeiaLocal({ ia: true, denoise_ia_sem_limite: true }),
    ["denoise_ia:sem_limite"],
    "sem_limite omitindo mix=100% gera denoise_ia:sem_limite"
);
assert.deepStrictEqual(
    inter._montarCadeiaLocal({ ia: true, denoise_ia_sem_limite: true, denoise_ia_mix: 80 }),
    ["denoise_ia:sem_limite:80"],
    "sem_limite + mix=80% gera denoise_ia:sem_limite:80"
);

const reaberta = inter._opcoesDeEfeitoAudioRender({
    chain: ["adeclip", "adeclick", "denoise_ia:10:70", "loudnorm:-14:-1", "alimiter:-1"],
});
assert.strictEqual(reaberta.ia, true);
assert.strictEqual(reaberta.denoise_ia_db, 10);
assert.strictEqual(reaberta.denoise_ia_sem_limite, false);
assert.strictEqual(reaberta.denoise_ia_mix, 70);
assert.strictEqual(reaberta.lufs, -14);
assert.strictEqual(reaberta.teto, -1);
assert.strictEqual(inter._presetDeOpcoesAudioRender(reaberta), null, "Sliders customizados viram null (custom)");

const fakeContainerSliders = {
    querySelector(sel) {
        if (sel === "#adj-ar-preset") return { value: "resgate_ia" };
        if (sel === "#adj-ar-reparo") return { checked: true };
        if (sel === "#adj-ar-ia") return { checked: true };
        if (sel === "#adj-ar-ia-db") return { value: "10" };
        if (sel === "#adj-ar-ia-sem-limite") return { checked: false };
        if (sel === "#adj-ar-ia-mix") return { value: "70" };
        if (sel === "#adj-ar-fala") return { checked: false };
        if (sel === "#adj-ar-loudnorm") return { checked: true };
        if (sel === "#adj-ar-limitador") return { checked: true };
        if (sel === "#adj-ar-lufs") return { value: "-16" };
        if (sel === "#adj-ar-teto") return { value: "-1.5" };
        return null;
    },
};
const opLidas = inter._lerOpcoesAudioRender(fakeContainerSliders);
assert.strictEqual(opLidas.ia, true);
assert.strictEqual(opLidas.denoise_ia_db, 10);
assert.strictEqual(opLidas.denoise_ia_mix, 70);
assert.strictEqual(inter._presetDeOpcoesAudioRender(opLidas), null);

// Descrições dinâmicas claras
assert.ok(inter._descreverForcaIa(6, false).includes("Leve"));
assert.ok(inter._descreverForcaIa(12, false).includes("Equilibrado"));
assert.ok(inter._descreverForcaIa(18, false).includes("Forte"));
assert.ok(inter._descreverForcaIa(18, true).includes("Modo extremo"));
assert.ok(inter._descreverMixIa(100).includes("100% IA"));
assert.ok(inter._descreverMixIa(70).includes("70% IA / 30% original"));
assert.ok(inter._descreverLoudnessAlvo(-23).includes("TV"));
assert.ok(inter._descreverLoudnessAlvo(-16).includes("web"));
assert.ok(inter._descreverLoudnessAlvo(-14).includes("YouTube"));
assert.ok(inter._estimativaRenderTexto(60, "local", "custom", true).includes("Estimativa (IA)"));

// Preferência de exibição das explicações (default ON, persiste em localStorage)
assert.strictEqual(inter._lerMostrarExplicacoesAudioRender(), true, "Explicações ligadas por padrão");
inter._salvarMostrarExplicacoesAudioRender(false);
assert.strictEqual(inter._lerMostrarExplicacoesAudioRender(), false, "Explicações desligam e persistem");
inter._salvarMostrarExplicacoesAudioRender(true);
assert.strictEqual(inter._lerMostrarExplicacoesAudioRender(), true, "Explicações religam e persistem");

console.log("OK: autoteste_audio_tratamento_ui.mjs passou em todas as verificacoes!");
