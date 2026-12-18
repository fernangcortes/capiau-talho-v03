// ======================================================================
// Autoteste: selo de cor técnica no Índice (Estágio 4A, gancho 4A-idx)
// Execução: node tests/autoteste_indice_cor.mjs
// ======================================================================

import assert from "node:assert/strict";

import { TimelineSequenceState } from "../src/ui/js/timelineState.js";
import { buildSequenceIndexRows, detectColorStatus } from "../src/ui/js/sequenceIndex.js";

console.log("--- PARTE 1: detectColorStatus (puro) ---");
{
    const hlg = { id: 553, color_transfer: "arib-std-b67", color_profile: null };
    assert.equal(detectColorStatus(null), null);
    assert.equal(detectColorStatus({ color_transfer: "bt709", color_profile: "rec709" }), null, "SDR não ganha selo");

    let s = detectColorStatus({ ...hlg, cor_estado_proxy: "em_dia" });
    assert.deepEqual([s.text, s.tone, s.action], ["HDR→SDR", "info", "cor-hdr-desligar"]);

    s = detectColorStatus({ ...hlg, cor_estado_proxy: "cru" });
    assert.deepEqual([s.text, s.tone, s.action], ["HDR→SDR · PROXY ANTIGO", "amber", "cor-regenerar"]);
    s = detectColorStatus({ ...hlg, cor_estado_proxy: "desatualizado" });
    assert.equal(s.action, "cor-regenerar");

    s = detectColorStatus({ ...hlg, input_transform: JSON.stringify({ tipo: "nenhum" }) });
    assert.deepEqual([s.text, s.tone, s.action], ["HDR SEM CONVERSÃO", "amber", "cor-hdr-ligar"]);
    s = detectColorStatus({ ...hlg, input_transform: JSON.stringify({ tipo: "nenhum" }), cor_estado_proxy: "desatualizado" });
    assert.ok(s.tooltip.includes("proxy convertido anteriormente"));

    s = detectColorStatus({ color_transfer: "smpte2084", cor_estado_proxy: "em_dia" });
    assert.ok(s.tooltip.includes("PQ"), "PQ também é HDR");
    s = detectColorStatus({ color_profile: "hlg" });
    assert.equal(s.text, "HDR→SDR", "perfil hlg sem estado conhecido = convertido");

    s = detectColorStatus({ color_profile: "slog3" });
    assert.deepEqual([s.text, s.tone, s.action], ["LOG SEM COR", "amber", null]);
    assert.equal(detectColorStatus({ color_profile: "vlog", input_transform: '{"tipo":"lut","lut_id":"x"}' }), null,
        "log com LUT pedida não acende LOG SEM COR");
    assert.equal(detectColorStatus({ color_transfer: "arib-std-b67", input_transform: "{lixo" }).text, "HDR→SDR",
        "JSON inválido não derruba o Índice");
    console.log("  [OK] estados HDR, PQ, LOG e entrada inválida");
}

console.log("--- PARTE 2: linhas do Índice ---");
{
    const seq = new TimelineSequenceState({ id: "seq_cor", name: "Cor", fps: 24, headless: true });
    seq.width = 1920;
    seq.height = 1080;
    seq.setTracks([{ id: "V1", name: "V1", kind: "video", muted: false, locked: false, hidden: false }]);
    seq.setCuts([
        { id: "c1", type: "video", video_id: 1, track: "V1", timelineStartFrame: 0, inFrame: 0, outFrame: 48, in: 0, out: 2 },
        { id: "c2", type: "video", video_id: 2, track: "V1", timelineStartFrame: 48, inFrame: 0, outFrame: 48, in: 0, out: 2 },
        { id: "c3", type: "video", video_id: 3, track: "V1", timelineStartFrame: 96, inFrame: 0, outFrame: 48, in: 0, out: 2 }
    ]);
    const catalog = {
        allVideos: [
            { id: 1, title: "Entrevista SDR", fps: 24, resolution: "1920x1080", color_transfer: "bt709" },
            { id: 2, title: "iPhone HLG", fps: 24, resolution: "1920x1080", color_transfer: "arib-std-b67", cor_estado_proxy: "cru" },
            { id: 3, title: "iPhone HLG ok", fps: 24, resolution: "1920x1080", color_transfer: "arib-std-b67", cor_estado_proxy: "em_dia" }
        ],
        allPhotos: []
    };
    const rows = buildSequenceIndexRows(seq, catalog);
    const byId = (id) => rows.find(r => r.targetId === id || r.id === id || String(r.id).endsWith(id));
    const r1 = byId("c1"), r2 = byId("c2"), r3 = byId("c3");
    assert.equal(r1.colorStatus, null);
    assert.ok(!r1.badges.some(b => b.kind === "cor"));
    assert.ok(r2.badges.some(b => b.text === "HDR→SDR · PROXY ANTIGO" && b.tone === "amber"));
    assert.equal(r2.flags.colorAlert, true);
    assert.equal(r2.flags.hasAlert, true, "proxy antigo entra no filtro de alertas");
    assert.ok(r3.badges.some(b => b.text === "HDR→SDR" && b.tone === "info"));
    assert.equal(r3.flags.hasAlert, false, "HDR convertido e em dia não é alerta");
    console.log("  [OK] selo e alerta nas linhas");
}

console.log("\nautoteste_indice_cor: OK");
