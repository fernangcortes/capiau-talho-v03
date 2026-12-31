// Autoteste das pendências T4 do 4C em H5 / API / UI (asr.forced_aligner, usar_neural e realignTranscript).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CapIAuAPI, extractApiErrorDetail, formatRealignFeedback, formatDialogueAlignmentMode } from "../src/ui/js/api.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), "utf8");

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
        { ok: false, toastType: "warning", message: "Áudio original inacessível no disco — tempos mantidos sem alteração." }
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

console.log("\n=== AUTOTESTE REVISÃO T4 4C (H5) CONCLUÍDO COM SUCESSO ===");
