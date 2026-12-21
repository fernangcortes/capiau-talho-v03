// tests/autoteste_legenda_ui.mjs — Valida E4: atalho Alt+Shift+C, modal, titlesTab e 4B-idx.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STATE } from "../src/ui/js/state.js";
import { detectSubtitleStatus, buildSequenceIndexRows, computeSequenceIndexSummary, filterSequenceIndexRows, markSubtitleReviewed } from "../src/ui/js/sequenceIndex.js";

// 1. Atalho legendas.gerar -> Alt+Shift+KeyC livre em todos os presets
{
    const kmSrc = readFileSync(new URL("../src/ui/js/keymapService.js", import.meta.url), "utf8");
    assert.ok(kmSrc.includes('id: "legendas.gerar"'));
    assert.ok(kmSrc.includes('"legendas.gerar": ["Alt+Shift+KeyC"]'));
    // Garante que não colide com Alt+Shift+KeyL
    assert.ok(!kmSrc.includes('"legendas.gerar": ["Alt+Shift+KeyL"]'));
}

// 2. Modal existe em index.html, sem abrir sozinho (sem classe active) e botão existe em titlesTab.js
{
    const html = readFileSync(new URL("../src/ui/index.html", import.meta.url), "utf8");
    assert.ok(html.includes('id="subtitle-generator-modal" class="modal-overlay"'));
    assert.ok(html.includes('id="leg-gen-btn-apply"'));
    assert.ok(html.includes('id="leg-gen-avoid-gcs"'));
    assert.ok(html.includes('id="leg-gen-dash-dialogue"'));
    assert.ok(html.includes('id="chk-export-legendas-cc"'));
    assert.ok(html.includes('value="srv3"'));
    assert.ok(html.includes('value="smpte_xml"'));
    const panelsJs = readFileSync(new URL("../src/ui/js/panels.js", import.meta.url), "utf8");
    assert.ok(!panelsJs.includes('content = "WEBVTT\\n\\n"'), "cópia client-side VTT removida");
}

// 3. 4B-idx: detectSubtitleStatus, badges, filtros e markSubtitleReviewed
{
    const leg1 = {
        id: "leg_1",
        type: "text",
        track: "T1",
        textCategory: "subtitle",
        text: "Uma frase muito rápida aqui para ler em um segundo",
        timelineStartFrame: 0,
        inFrame: 0,
        outFrame: 24,
        in: 0,
        out: 1.0,
        timeline_start: 0,
        legenda: {
            v: 1, modo: "classica", tipo: "fala", posicao: "topo", ancora: "topo",
            revisao: { status: "pendente", tag: "ESCUTAR", nota: "Conferir nome" },
            regras: { cpl: 42, linhas: 2, cps: 17 },
        },
    };
    const leg2 = {
        id: "leg_2",
        type: "text",
        track: "T1",
        textCategory: "subtitle",
        text: "[música]",
        timelineStartFrame: 48,
        inFrame: 0,
        outFrame: 48,
        in: 0,
        out: 2.0,
        timeline_start: 2.0,
        legenda: {
            v: 1, modo: "classica", tipo: "som", posicao: "centro", ancora: "baixo",
            revisao: { status: "revisado", tag: "CONFIRMAR", nota: "" },
            regras: { cpl: 42, linhas: 2, cps: 17 },
        },
    };
    const st1 = detectSubtitleStatus(leg1, leg2, 24);
    assert.equal(st1.hasAlert, true);
    assert.ok(st1.badges.some(b => b.text.startsWith("CPS ")));
    assert.ok(st1.badges.some(b => b.text === "TOPO/GC"));
    assert.ok(st1.badges.some(b => b.text === "ESCUTAR"));

    const st2 = detectSubtitleStatus(leg2, null, 24);
    assert.ok(st2.badges.some(b => b.text === "CC/SOM"));
    assert.ok(st2.badges.some(b => b.text === "REVISADO"));

    const rows = buildSequenceIndexRows({
        cuts: [leg1, leg2],
        tracks: [{ id: "T1", name: "Legendas", kind: "text" }],
        fps: 24,
    });
    const summary = computeSequenceIndexSummary(rows);
    assert.equal(summary.subtitles, 2);
    assert.equal(summary.subtitleAlerts, 1);
    assert.equal(filterSequenceIndexRows(rows, { filter: "subtitles" }).length, 2);
    assert.equal(filterSequenceIndexRows(rows, { filter: "subtitle_alerts" }).length, 1);

    STATE.activeTimelineCuts = [leg1, leg2];
    const ok = markSubtitleReviewed("leg_1", "revisado");
    assert.equal(ok, true);
    assert.equal(STATE.activeTimelineCuts.find(c => c.id === "leg_1").legenda.revisao.status, "revisado");
}

console.log("OK autoteste_legenda_ui.mjs (atalho + modal + remoção JS + 4B-idx)");
