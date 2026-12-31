// Autoteste das pendências T4 do 4C em H5 / API / UI (asr.forced_aligner, usar_neural e realignTranscript).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CapIAuAPI, extractApiErrorDetail, formatRealignFeedback, formatDialogueAlignmentMode } from "../src/ui/js/api.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), "utf8");

const { coletarRascunhosDeFala, casarRascunhosDeFala, aplicarRascunhoDeFala, marcarFalaSalva } = await import("../src/ui/js/rascunhosFala.js");

console.log("=== INICIANDO AUTOTESTE: REVISÃO T4 4C (H5 / REALIGN / FORCED ALIGNER) ===");

const origRequest = CapIAuAPI.request;
try {
    let calls = [];
    let settingsMode = "lcs_energia";
    let settingsOrigin = "default";

    CapIAuAPI.request = async (endpoint, options = {}) => {
        calls.push({ endpoint, options });
        if (endpoint.startsWith("/api/settings")) {
            return {
                status: "success",
                project_id: 2,
                values: {
                    "asr.forced_aligner": { value: settingsMode, origin: settingsOrigin }
                }
            };
        }
        return { status: "success", mode: settingsMode === "ctc_ptbr" ? "ctc_ptbr" : "energia", updated_words: 4 };
    };

    // 1. Default lcs_energia -> usar_neural: false
    calls = [];
    settingsMode = "lcs_energia";
    settingsOrigin = "default";
    assert.equal(await CapIAuAPI.resolveForcedAlignerNeural(2), false);
    await CapIAuAPI.editDialogueSegment(10, 1.0, 2.5, "Olá mundo", "A", { projectId: 2 });
    const editBody1 = JSON.parse(calls.find(c => c.endpoint === "/api/video/10/edit-dialogue").options.body);
    assert.equal(editBody1.usar_neural, false);

    calls = [];
    await CapIAuAPI.realignTranscript(10, { projectId: 2 });
    const realignBody1 = JSON.parse(calls.find(c => c.endpoint === "/api/video/10/transcript/realign").options.body);
    assert.deepEqual(realignBody1, { usar_neural: false });

    // 2. ctc_ptbr -> usar_neural: true
    calls = [];
    settingsMode = "ctc_ptbr";
    settingsOrigin = "project";
    assert.equal(await CapIAuAPI.resolveForcedAlignerNeural(2), true);
    await CapIAuAPI.editDialogueSegment(10, 1.0, 2.5, "Olá mundo", "A", { projectId: 2 });
    const editBody2 = JSON.parse(calls.find(c => c.endpoint === "/api/video/10/edit-dialogue").options.body);
    assert.equal(editBody2.usar_neural, true);

    calls = [];
    await CapIAuAPI.realignTranscript(10, { startTime: 1.5, endTime: 4.0, projectId: 2 });
    const realignBody2 = JSON.parse(calls.find(c => c.endpoint === "/api/video/10/transcript/realign").options.body);
    assert.deepEqual(realignBody2, { usar_neural: true, start_time: 1.5, end_time: 4.0 });

    // 3. Override explícito prevalece sem consultar /api/settings
    calls = [];
    settingsMode = "ctc_ptbr";
    await CapIAuAPI.editDialogueSegment(10, 1.0, 2.5, "Texto", "A", { usarNeural: false });
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(calls[0].options.body).usar_neural, false);

    calls = [];
    await CapIAuAPI.editDialogueSegment(10, 1.0, 2.5, "Texto", "A", true);
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(calls[0].options.body).usar_neural, true);

    calls = [];
    await CapIAuAPI.realignTranscript(10, { usarNeural: false, startTime: 0, endTime: 2 });
    assert.equal(calls.length, 1);
    assert.deepEqual(JSON.parse(calls[0].options.body), { usar_neural: false, start_time: 0, end_time: 2 });

    // 4. Fallback gracioso quando /api/settings falha
    CapIAuAPI.request = async () => { throw new Error("rede indisponível"); };
    assert.equal(await CapIAuAPI.resolveForcedAlignerNeural(2), false);
    console.log("✔ 1 passou: resolveForcedAlignerNeural, editDialogueSegment e realignTranscript.");
} finally {
    CapIAuAPI.request = origRequest;
}

// 5. Checagem estrutural dos controles e ganchos na UI
{
    const indexHtml = read("src", "ui", "index.html");
    const panelsJs = read("src", "ui", "js", "panels.js");
    const libraryJs = read("src", "ui", "js", "library.js");
    const modelosJs = read("src", "ui", "js", "modelosLocais.js");

    assert.equal((indexHtml.match(/id="btn-realign-transcript"/g) || []).length, 1, "index.html tem 1 #btn-realign-transcript");
    assert.equal((indexHtml.match(/id="btn-inspector-realign-all"/g) || []).length, 1, "index.html tem 1 #btn-inspector-realign-all");

    assert.ok(panelsJs.includes("realignActiveTranscript("), "panels.js define realignActiveTranscript");
    assert.ok(panelsJs.includes("btn-realign-transcript"), "panels.js conecta #btn-realign-transcript");
    assert.ok(panelsJs.includes("btn-realign-inspector-bubble"), "panels.js conecta #btn-realign-inspector-bubble");
    assert.ok(panelsJs.includes("ctx-realign-bubble"), "panels.js conecta #ctx-realign-bubble");
    assert.ok(panelsJs.includes("CapIAuAPI.realignTranscript("), "panels.js chama CapIAuAPI.realignTranscript");

    assert.ok(libraryJs.includes("btn-inspector-realign-all"), "library.js conecta #btn-inspector-realign-all");
    assert.ok(libraryJs.includes("btn-dialogue-realign"), "library.js renderiza e conecta .btn-dialogue-realign");
    assert.ok(libraryJs.includes("CapIAuAPI.realignTranscript("), "library.js chama CapIAuAPI.realignTranscript");
    assert.ok(libraryJs.includes("CapIAuAPI.editDialogueSegment(video.id, d.start_time, d.end_time, txtVal, selectedSpeaker, { projectId: STATE.currentProjectId })"), "library.js passa projectId em editDialogueSegment");

    assert.ok(modelosJs.includes('"asr.forced_aligner"'), "modelosLocais.js rotula asr.forced_aligner");
    assert.ok(panelsJs.includes("_preserveInspectorOnNextRender"), "panels.js preserva inspetor sem fechar/reabrir");
    assert.ok(panelsJs.includes("inspector-bubble-start-tc"), "panels.js atualiza timecodes in-place");
    assert.ok(panelsJs.includes("dataset.realignBusy"), "panels.js protege botão contra re-entrância");
    assert.ok(libraryJs.includes("dataset.realignBusy"), "library.js protege botões contra race condition");
    assert.ok(libraryJs.includes("preserveScrollTop"), "library.js preserva scroll ao recarregar diálogos");
    assert.ok(libraryJs.includes("extractApiErrorDetail("), "library.js extrai detail de erro JSON");
    assert.ok(libraryJs.includes("formatRealignFeedback("), "library.js usa formatRealignFeedback");
    console.log("✔ 2 passou: controles e ganchos presentes em index.html, panels.js, library.js e modelosLocais.js.");
}

// 6. Helpers puros de erro e feedback
{
    assert.equal(
        extractApiErrorDetail(new Error(JSON.stringify({ detail: "Arquivo inacessível." }))),
        "Arquivo inacessível."
    );
    assert.equal(
        extractApiErrorDetail(new Error(JSON.stringify({ detail: [{ msg: "campo inválido" }] }))),
        "campo inválido"
    );
    assert.equal(extractApiErrorDetail(new Error("Falha simples")), "Falha simples");

    assert.equal(formatDialogueAlignmentMode("ctc_ptbr"), "Wav2Vec2 CTC");
    assert.equal(formatDialogueAlignmentMode("lcs_energia"), "LCS + energia");
    assert.equal(formatDialogueAlignmentMode("lcs"), "LCS");
    assert.equal(formatDialogueAlignmentMode("energia"), "LCS + energia");

    assert.deepEqual(
        formatRealignFeedback({ mode: "energia", updated_words: 1 }),
        { ok: true, toastType: "success", message: "Tempos realinhados (1 palavra · LCS + energia)." }
    );
    assert.deepEqual(
        formatRealignFeedback({ mode: "ctc_ptbr", updated_words: 5 }),
        { ok: true, toastType: "success", message: "Tempos realinhados (5 palavras · Wav2Vec2 CTC)." }
    );
    assert.deepEqual(
        formatRealignFeedback({ mode: "energia", updated_words: 4, aviso: "Modelo ausente." }),
        { ok: true, toastType: "warning", message: "Tempos realinhados (4 palavras · LCS + energia). Modelo ausente." }
    );
    assert.deepEqual(
        formatRealignFeedback({ mode: "inalterado", updated_words: 4 }),
        { ok: false, toastType: "warning", message: "Áudio não encontrado (nem o original nem o proxy local). Tempos mantidos sem alteração." }
    );
    assert.deepEqual(
        formatRealignFeedback({ mode: "vazio", updated_words: 0 }),
        { ok: false, toastType: "warning", message: "Nenhuma palavra encontrada nesse trecho para realinhar." }
    );
    assert.deepEqual(
        formatRealignFeedback({ mode: "sem_palavras_no_trecho", updated_words: 0 }),
        { ok: false, toastType: "warning", message: "Nenhuma palavra encontrada nesse trecho para realinhar." }
    );
    console.log("✔ 3 passou: extractApiErrorDetail, formatDialogueAlignmentMode e formatRealignFeedback.");
}

// 6. Texto não salvo sobrevive à recarga do editor (rascunhosFala.js)
{
    const bloco = (fala, { texto = fala.text, falante = fala.speaker_id, salvo = false } = {}) => {
        const el = {
            ".txt-dialogue-text": { value: texto, defaultValue: fala.text },
            ".sel-dialogue-speaker": { value: falante, style: {}, options: ["A", "B", "_new_"].map(value => ({ value })) },
            ".input-new-speaker": { value: "", style: {} }
        };
        const block = { _fala: fala, querySelector: sel => el[sel], el };
        if (salvo) marcarFalaSalva(block, { ...fala, text: texto });
        return block;
    };
    const editor = blocos => ({ querySelectorAll: () => blocos });
    const f = (text, start_time, speaker_id = "A") => ({ text, start_time, speaker_id });

    // Só o que mudou e não foi salvo vira rascunho.
    const antes = [f("Sim.", 1), f("Ola pessoal", 4), f("Sim.", 9), f("Ja salva", 12), f("Troca", 15)];
    const rasc = coletarRascunhosDeFala(editor([
        bloco(antes[0]),
        bloco(antes[1], { texto: "Olá, pessoal" }),
        bloco(antes[2], { texto: "Sim!" }),
        bloco(antes[3], { texto: "Já salva", salvo: true }),
        bloco(antes[4], { falante: "B" })
    ]));
    assert.deepEqual(rasc.map(r => [r.texto, r.falante]), [["Olá, pessoal", null], ["Sim!", null], [null, "B"]]);

    // Depois do realinhamento os tempos andam; o texto repetido volta para a fala certa.
    const depois = [f("Sim.", 1.06), f("Ola pessoal", 3.95), f("Sim.", 9.07), f("Já salva", 12), f("Troca", 15)];
    const casados = casarRascunhosDeFala(rasc, depois);
    assert.deepEqual([...casados.porIndice.keys()], [1, 2, 4]);
    assert.equal(casados.orfaos.length, 0);

    const novo = bloco(depois[1]);
    aplicarRascunhoDeFala(novo, casados.porIndice.get(1));
    assert.equal(novo.el[".txt-dialogue-text"].value, "Olá, pessoal");
    assert.equal(novo.el[".txt-dialogue-text"].defaultValue, "Ola pessoal", "continua marcado como não salvo");

    // Falante novo, que não está na lista, volta para o campo de texto.
    const comNovo = bloco(depois[4]);
    aplicarRascunhoDeFala(comNovo, { texto: null, falante: "Wambier" });
    assert.equal(comNovo.el[".input-new-speaker"].value, "Wambier");
    assert.equal(comNovo.el[".sel-dialogue-speaker"].style.display, "none");

    // Fala dividida: não casa com nenhuma e vira aviso, em vez de sumir ou cair na fala errada.
    const dividida = casarRascunhosDeFala(rasc.slice(0, 1), [f("Ola", 4), f("pessoal", 4.4, "B")]);
    assert.equal(dividida.porIndice.size, 0);
    assert.equal(dividida.orfaos.length, 1);
    // Texto igual, mas longe no tempo, é outra fala.
    assert.equal(casarRascunhosDeFala(rasc.slice(1, 2), [f("Sim.", 60)]).orfaos.length, 1);
    console.log("✔ 4 passou: rascunho de fala volta à fala certa; fala dividida vira aviso.");
}

console.log("\n=== AUTOTESTE REVISÃO T4 4C (H5) CONCLUÍDO COM SUCESSO ===");
