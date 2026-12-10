// tests/autoteste_multi_sequence.mjs
// Estágio 2D / Task 25: Sistema de Múltiplas Timelines em Abas, Clipboard entre Abas,
// Escopo de RenderCache por sequence_id (com bitmap.close() atômico), Autosave v2 por Aba,
// Paridade de Atalhos nos 5 Perfis NLE e Conformidade DOM/CSS do Design System.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Polyfills leves para execução Node ESM
const storageBacking = {};
globalThis.localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(storageBacking, k) ? storageBacking[k] : null),
    setItem: (k, v) => { storageBacking[k] = String(v); },
    removeItem: (k) => { delete storageBacking[k]; },
    clear: () => { for (const k of Object.keys(storageBacking)) delete storageBacking[k]; }
};
globalThis.window = globalThis;

let passed = 0;
function ok(msg) {
    passed += 1;
    console.log(`  ✔ [${passed}] ${msg}`);
}

console.log("=== AUTOTESTE TASK 25 / ESTÁGIO 2D: Múltiplas Timelines em Abas & Base Clones ===\n");

// ── 1. Estrutura DOM, CSS e Cache-Busters ────────────────────────────────────
console.log("1. Validando DOM, CSS flat seamless e cache-busters...");
const indexHtml = readFileSync(path.join(raiz, "src", "ui", "index.html"), "utf8");
const panelHtml = readFileSync(path.join(raiz, "src", "ui", "panel.html"), "utf8");
const panelGroupHtml = readFileSync(path.join(raiz, "src", "ui", "panel-group.html"), "utf8");
const stylesCss = readFileSync(path.join(raiz, "src", "ui", "styles.css"), "utf8");

assert.ok(/id=["']sequence-tabs-bar["']/.test(indexHtml), "index.html deve conter #sequence-tabs-bar");
assert.ok(/id=["']sequence-tabs-list["']/.test(indexHtml), "index.html deve conter #sequence-tabs-list");
assert.ok(/id=["']btn-seq-tab-new["']/.test(indexHtml), "index.html deve conter #btn-seq-tab-new");
assert.ok(/id=["']btn-seq-tab-menu["']/.test(indexHtml), "index.html deve conter #btn-seq-tab-menu");

// Cache-busters sincronizados entre index.html, panel.html e panel-group.html
const cssVerIndex = (indexHtml.match(/styles\.css\?v=(\d+)/) || [])[1];
const cssVerPanel = (panelHtml.match(/styles\.css\?v=(\d+)/) || [])[1];
const cssVerGroup = (panelGroupHtml.match(/styles\.css\?v=(\d+)/) || [])[1];
assert.ok(Number(cssVerIndex) >= 97, "styles.css cache-buster deve ter sido incrementado (>=97)");
assert.equal(cssVerIndex, cssVerPanel, "panel.html deve usar a mesma versão de styles.css");
assert.equal(cssVerIndex, cssVerGroup, "panel-group.html deve usar a mesma versão de styles.css");
const jsVerIndex = (indexHtml.match(/js\/main\.js\?v=(\d+)/) || [])[1];
assert.ok(Number(jsVerIndex) >= 82, "main.js cache-buster deve ter sido incrementado (>=82)");

for (const selector of [
    ".sequence-tabs-bar",
    ".sequence-tabs-list",
    ".seq-tab-item",
    ".seq-tab-item.active",
    ".seq-tab-item.is-clone",
    ".seq-tab-rename-input",
    ".seq-tabs-flyout",
    ".seq-tab-dirty",
    ".seq-tab-close",
]) {
    assert.ok(stylesCss.includes(selector), `styles.css deve conter regra ${selector}`);
}
ok("DOM (#sequence-tabs-bar), CSS flat/seamless e cache-busters validados");

// ── 2. Paridade de Atalhos nos 5 Perfis NLE & Preservação QWER/ASDF ──────────
console.log("\n2. Validando atalhos nos 5 perfis NLE e preservação do cluster QWER/ASDF...");
const { COMMANDS_CATALOG, KEYMAP_PRESETS } = await import("../src/ui/js/keymapService.js");

const requiredCommands = [
    "edit.copy_clips",
    "edit.cut_clips",
    "edit.paste_clips",
    "timeline.save_sequence",
    "timeline.new_sequence",
    "timeline.close_sequence_tab",
    "timeline.prev_sequence_tab",
    "timeline.next_sequence_tab",
];
const catalogIds = new Set(COMMANDS_CATALOG.map(c => c.id));
for (const cmdId of requiredCommands) {
    assert.ok(catalogIds.has(cmdId), `COMMANDS_CATALOG deve conter ${cmdId}`);
    for (const [presetName, map] of Object.entries(KEYMAP_PRESETS)) {
        assert.ok(Array.isArray(map[cmdId]) && map[cmdId].length > 0, `Preset '${presetName}' deve mapear ${cmdId}`);
    }
}

// Verifica ausência de conflito dos novos comandos com comandos existentes nos 5 presets
for (const [presetName, map] of Object.entries(KEYMAP_PRESETS)) {
    for (const cmdId of requiredCommands) {
        const keys = map[cmdId];
        for (const [otherId, otherKeys] of Object.entries(map)) {
            if (otherId === cmdId) continue;
            for (const k of keys) {
                assert.ok(
                    !otherKeys.includes(k),
                    `Conflito no preset '${presetName}': ${cmdId} colide com ${otherId} na tecla ${k}`
                );
            }
        }
    }
}
// Preservação do cluster Speed Editing QWER/ASDF no perfil capiau
assert.deepEqual(KEYMAP_PRESETS.capiau["edit.ripple_trim_head"], ["KeyQ"]);
assert.deepEqual(KEYMAP_PRESETS.capiau["edit.ripple_trim_tail"], ["KeyW"]);
assert.deepEqual(KEYMAP_PRESETS.capiau["edit.select_clip_at_playhead"], ["KeyD"]);
assert.deepEqual(KEYMAP_PRESETS.capiau["edit.toggle_clip_disable"], ["KeyF"]);
ok("Todos os 8 comandos 2D registrados nos 5 presets NLE com 0 conflitos e QWER/ASDF intacto");

// ── 3. Isolamento Multi-Abas, Renomeação, Reordenação & Navegação ────────────
console.log("\n3. Validando isolamento de estado, renomeação, reordenação e navegação entre abas...");
const { STATE } = await import("../src/ui/js/state.js");
const { SEQUENCE_MANAGER, TIMELINE_STATE, TIMELINE_HISTORY } = await import("../src/ui/js/timelineState.js");
const { RENDER_CACHE_MANAGER } = await import("../src/ui/js/renderCache.js");
const { performAutosave, restoreAutosave, readProjectAutosave } = await import("../src/ui/js/timelineAutosave.js");

STATE.currentProjectId = 77;
STATE.allVideos = [
    { id: 101, title: "Entrevista Principal", duration: 30, fps: 24, resolution: "1920x1080", has_audio: true },
    { id: 102, title: "B-Roll Cidade", duration: 20, fps: 24, resolution: "1920x1080", has_audio: true },
];

const mainSeq = SEQUENCE_MANAGER.resetToSingleSequence({ id: "seq_main", name: "Rough Cut", dbId: 10 });
STATE.activeTimelineCuts = [
    { id: "v_main_1", track: "V1", video_id: 101, inFrame: 0, outFrame: 72, timelineStartFrame: 0, link_id: "L_main_1", colorLabel: "cyan" },
    { id: "a_main_1", track: "A1", video_id: 101, inFrame: 0, outFrame: 72, timelineStartFrame: 0, link_id: "L_main_1" },
    { id: "v_main_2", track: "V1", video_id: 102, inFrame: 0, outFrame: 48, timelineStartFrame: 72, link_id: "L_main_2" },
    { id: "a_main_2", track: "A1", video_id: 102, inFrame: 0, outFrame: 48, timelineStartFrame: 72, link_id: "L_main_2" },
];
// Transição REAL (com efeitos crossfade out/in nos clipes), como o app cria.
const mainTrRes = TIMELINE_STATE.addVideoTransition({ clipAId: "v_main_1", clipBId: "v_main_2", durationFrames: 12, id: "tr_1" });
assert.ok(mainTrRes && mainTrRes.transition.id === "tr_1", "fixture deve criar transição real tr_1");
TIMELINE_STATE.setPlayheadFrame(30);
TIMELINE_STATE.setZoom(1.5);
TIMELINE_STATE.setInPoint(12);
TIMELINE_STATE.setOutPoint(96);
mainSeq.markSaved(10);
assert.equal(mainSeq.isDirty, false);

const selectsSeq = SEQUENCE_MANAGER.createSequence({
    id: "seq_selects",
    name: "Selects",
    fps: 24,
    dbId: 11,
    activate: true,
});
assert.equal(SEQUENCE_MANAGER.getActiveSequenceId(), "seq_selects");
assert.equal(STATE.activeTimelineCuts.length, 0);
assert.equal(TIMELINE_STATE.playheadFrame, 0);
assert.equal(TIMELINE_STATE.inFrame, null);

// Renomear e reordenar
SEQUENCE_MANAGER.renameSequence("seq_selects", "Selects Entrevistas");
assert.equal(selectsSeq.name, "Selects Entrevistas");
assert.equal(selectsSeq.isDirty, true);

SEQUENCE_MANAGER.reorderSequences(["seq_selects", "seq_main"]);
assert.deepEqual(SEQUENCE_MANAGER.listSequences().map(s => s.id), ["seq_selects", "seq_main"]);
assert.equal(selectsSeq.tabOrder, 0);
assert.equal(mainSeq.tabOrder, 1);

// Navegação cíclica next/prev
SEQUENCE_MANAGER.nextSequence();
assert.equal(SEQUENCE_MANAGER.getActiveSequenceId(), "seq_main");
assert.equal(TIMELINE_STATE.playheadFrame, 30);
assert.equal(TIMELINE_STATE.zoom, 1.5);
assert.equal(TIMELINE_STATE.inFrame, 12);
assert.equal(TIMELINE_STATE.outFrame, 96);
SEQUENCE_MANAGER.prevSequence();
assert.equal(SEQUENCE_MANAGER.getActiveSequenceId(), "seq_selects");
ok("Isolamento de estado, renomeação, reordenação e navegação cíclica validados");

// ── 4. Clipboard Compartilhado Entre Abas (Ctrl+C / Ctrl+V / Cross-FPS / Colisão / Lock) ──
console.log("\n4. Validando Copy/Paste entre abas (A/V, transições, cross-FPS, colisão e Track Lock)...");
SEQUENCE_MANAGER.setActiveSequence("seq_main");
TIMELINE_STATE.selectClips(["v_main_1", "v_main_2"]);
const copyRes = TIMELINE_STATE.copySelectedClips();
assert.equal(copyRes.count, 4, "Deve copiar os 2 clipes de vídeo + 2 pares de áudio vinculados");
assert.equal(SEQUENCE_MANAGER.clipboard.transitions.length, 1, "Deve copiar transição interna entre v_main_1 e v_main_2");

// Colar na aba Selects na agulha = 24
SEQUENCE_MANAGER.setActiveSequence("seq_selects");
TIMELINE_STATE.setPlayheadFrame(24);
const pasted1 = TIMELINE_STATE.pasteClipsAtPlayhead();
assert.equal(pasted1.length, 4, "Deve colar todos os 4 clipes em Selects");
assert.equal(STATE.activeTimelineCuts.length, 4);
assert.equal(TIMELINE_STATE.transitions.length, 1, "Transição interna deve ter sido remapeada para os novos IDs");
assert.notEqual(pasted1[0].id, "v_main_1", "IDs colados devem ser únicos");
assert.notEqual(pasted1[0].link_id, "L_main_1", "link_id colado deve ser remapeado");
const pastedV1 = pasted1.find(c => c.track === "V1" && c.timelineStartFrame === 24);
const pastedA1 = pasted1.find(c => c.track === "A1" && c.timelineStartFrame === 24);
assert.ok(pastedV1 && pastedA1, "Par A/V deve ter sido colado alinhado no frame 24");
assert.equal(pastedV1.link_id, pastedA1.link_id, "Par A/V colado deve permanecer vinculado entre si");
// Efeitos crossfade dos clipes colados devem apontar para a transição NOVA (não a original)
const pastedTr = TIMELINE_STATE.transitions[0];
assert.notEqual(pastedTr.id, "tr_1", "Transição colada deve ter id novo");
const pastedVideos = pasted1.filter(c => c.track === "V1");
const pOut = pastedVideos.flatMap(c => c.effects || []).filter(e => e.transitionId && e.side === "out");
const pIn = pastedVideos.flatMap(c => c.effects || []).filter(e => e.transitionId && e.side === "in");
assert.equal(pOut.length, 1);
assert.equal(pIn.length, 1);
assert.equal(pOut[0].transitionId, pastedTr.id, "Efeito out colado deve referenciar a transição remapeada");
assert.equal(pIn[0].transitionId, pastedTr.id, "Efeito in colado deve referenciar a transição remapeada");
assert.ok(!pastedVideos.some(c => (c.effects || []).some(e => e.transitionId === "tr_1")), "Nenhum efeito colado pode manter o transitionId original");
// Origem intacta
const origEffs = mainSeq.cuts.flatMap(c => c.effects || []).filter(e => e.transitionId);
assert.ok(origEffs.length === 2 && origEffs.every(e => e.transitionId === "tr_1"), "Efeitos da sequência de origem permanecem em tr_1");

// Colar novamente na MESMA agulha 24 -> deve deslocar automaticamente sem sobreposição (Task 3.5)
const pasted2 = TIMELINE_STATE.pasteClipsAtPlayhead();
assert.equal(pasted2.length, 4);
const p2MinStart = Math.min(...pasted2.map(c => c.timelineStartFrame));
assert.equal(p2MinStart, 24 + 120, "Segunda colagem deve evitar sobreposição encostando no fim do bloco anterior (144)");

// Undo atômico desfaz apenas a segunda colagem
assert.equal(TIMELINE_HISTORY.undo(), true);
assert.equal(STATE.activeTimelineCuts.length, 4, "1 Undo reverte toda a segunda colagem");

// Sequência principal permanece 100% intacta
assert.equal(mainSeq.cuts.length, 4);
assert.equal(mainSeq.cuts[0].id, "v_main_1");

// Cross-FPS (24fps -> 30fps) + Track Lock em V1
const seq30 = SEQUENCE_MANAGER.createSequence({ id: "seq_30fps", name: "Reels 30fps", fps: 30, width: 1080, height: 1920, activate: true });
seq30.toggleTrackLock("V1");
TIMELINE_STATE.setPlayheadFrame(0);
const pasted30 = TIMELINE_STATE.pasteClipsAtPlayhead();
assert.equal(pasted30.length, 4);
const v30 = pasted30.find(c => c.video_id === 101 && c.track !== "A1" && c.track !== "A2");
assert.ok(v30 && v30.track !== "V1", "Com V1 travada, clipe de vídeo colado deve ir para pista desbloqueada (ex.: V2)");
assert.equal(v30.outFrame - v30.inFrame, 90, "3 segundos (72f @ 24fps) devem virar 90 frames @ 30fps");
ok("Clipboard entre abas (A/V, transições, cross-FPS, anti-colisão, Track Lock e Undo) validado");

// ── 5. RenderCacheManager Escopado por sequence_id + bitmap.close() Atômico ──
console.log("\n5. Validando RenderCacheManager escopado por sequência e liberação VRAM (bitmap.close)...");
RENDER_CACHE_MANAGER.invalidateAll({ allSequences: true });

function makeMockBitmap(label) {
    return { label, closed: false, close() { this.closed = true; } };
}

SEQUENCE_MANAGER.setActiveSequence("seq_main");
const bmpMain0 = makeMockBitmap("main_0");
const bmpMain1 = makeMockBitmap("main_1");
RENDER_CACHE_MANAGER.setFrame(0, bmpMain0);
RENDER_CACHE_MANAGER.setFrame(1, bmpMain1);
assert.equal(RENDER_CACHE_MANAGER.hasFrame(0), true);

// Troca para Selects -> cache da seq_main NÃO vaza para seq_selects
SEQUENCE_MANAGER.setActiveSequence("seq_selects");
assert.equal(RENDER_CACHE_MANAGER.hasFrame(0), false, "Cache da seq_main não deve aparecer na seq_selects");
assert.equal(bmpMain0.closed, false, "Trocar de aba NÃO deve destruir bitmaps da aba em segundo plano");

const bmpSel0 = makeMockBitmap("sel_0");
const bmpSelSnap = makeMockBitmap("sel_snap");
RENDER_CACHE_MANAGER.setFrame(10, bmpSel0);
RENDER_CACHE_MANAGER.getCurrentToken(); // salva snapshot contendo bmpSel0
RENDER_CACHE_MANAGER.setFrame(11, bmpSelSnap);
assert.equal(RENDER_CACHE_MANAGER.hasFrame(10), true);

// Volta para seq_main -> cache de seq_main continua 100% preservado (guard isSwitchingSequence!)
SEQUENCE_MANAGER.setActiveSequence("seq_main");
assert.equal(RENDER_CACHE_MANAGER.hasFrame(0), true, "Cache da seq_main deve sobreviver à troca de abas");
assert.equal(RENDER_CACHE_MANAGER.getFrame(0), bmpMain0);

// Fecha seq_30fps e seq_selects -> deve chamar bitmap.close() em TODOS os bitmaps da aba fechada
assert.equal(SEQUENCE_MANAGER.removeSequence("seq_30fps"), true);
assert.equal(SEQUENCE_MANAGER.removeSequence("seq_selects"), true);
assert.equal(bmpSel0.closed, true, "disposeSequence deve fechar bitmap em cache da aba fechada");
assert.equal(bmpSelSnap.closed, true, "disposeSequence deve fechar bitmap extra da aba fechada");
assert.equal(bmpMain0.closed, false, "Fechar outra aba NÃO deve afetar bitmaps da aba principal");
assert.equal(bmpMain1.closed, false);

// Invalidação global (ex.: troca de projeto) fecha tudo
RENDER_CACHE_MANAGER.invalidateAll({ allSequences: true });
assert.equal(bmpMain0.closed, true, "invalidateAll({allSequences:true}) deve fechar todos os bitmaps");
assert.equal(bmpMain1.closed, true);
ok("RenderCache escopado por sequence_id e liberação VRAM atômica (bitmap.close) validados");

// ── 6. Autosave v2 Isolado por Aba + Migração Legada v1 ────────────────────
console.log("\n6. Validando Autosave v2 isolado por aba e migração do formato legado v1...");
SEQUENCE_MANAGER.resetToSingleSequence({ id: "seq_a", name: "Corte A", dbId: 50 });
TIMELINE_HISTORY.record(() => {
    STATE.activeTimelineCuts = [{ id: "ca1", track: "V1", video_id: 101, inFrame: 0, outFrame: 48, timelineStartFrame: 0 }];
});
TIMELINE_STATE.setPlayheadFrame(15);

const seqB = SEQUENCE_MANAGER.createSequence({ id: "seq_b", name: "Clone IA B", kind: "ai_clone", dbId: 51, parentTimelineDbId: 50, activate: true });
TIMELINE_HISTORY.record(() => {
    STATE.activeTimelineCuts = [{ id: "cb1", track: "V1", video_id: 102, inFrame: 0, outFrame: 24, timelineStartFrame: 10 }];
});
TIMELINE_STATE.setPlayheadFrame(22);

assert.equal(performAutosave(), true);
const savedV2 = readProjectAutosave(77);
assert.equal(savedV2.version, 2);
assert.deepEqual(savedV2.tabOrder, ["seq_a", "seq_b"]);
assert.equal(savedV2.activeSequenceId, "seq_b");
assert.equal(savedV2.sequences.seq_a.history.undoStack.length, 1);
assert.equal(savedV2.sequences.seq_b.history.undoStack.length, 1);

// Limpa memória e restaura do localStorage v2
SEQUENCE_MANAGER.resetToSingleSequence({ id: "tmp_blank", name: "Vazia" });
assert.equal(restoreAutosave(77), true);
assert.deepEqual(SEQUENCE_MANAGER.listSequences().map(s => s.id), ["seq_a", "seq_b"]);
assert.equal(SEQUENCE_MANAGER.getActiveSequenceId(), "seq_b");
assert.equal(TIMELINE_STATE.playheadFrame, 22);
assert.equal(TIMELINE_STATE.cuts[0].id, "cb1");
assert.equal(TIMELINE_STATE.kind, "ai_clone");
assert.equal(TIMELINE_STATE.parentTimelineDbId, 50);

SEQUENCE_MANAGER.setActiveSequence("seq_a");
assert.equal(TIMELINE_STATE.playheadFrame, 15);
assert.equal(TIMELINE_STATE.cuts[0].id, "ca1");
assert.equal(TIMELINE_HISTORY.undoStack.length, 1, "Histórico Undo da Aba A restaurado isoladamente");

// Migração legada v1 -> v2
localStorage.setItem("capiau_timeline_autosave_88", JSON.stringify({
    cuts: [{ id: "leg_1", track: "V1", video_id: 101, inFrame: 0, outFrame: 36, timelineStartFrame: 0 }],
    playheadFrame: 12,
    zoom: 2.0,
    fps: 24,
    undoStack: [],
    redoStack: [],
}));
const migrated = readProjectAutosave(88);
assert.equal(migrated.version, 2);
assert.equal(migrated.migratedFromV1, true);
assert.equal(migrated.sequences.seq_default.cuts.length, 1);
assert.equal(migrated.sequences.seq_default.playheadFrame, 12);
ok("Autosave v2 isolado por aba e migração legada v1 -> v2 validados");

console.log(`\n🎉 AUTOTESTE TASK 25 / ESTÁGIO 2D CONCLUÍDO COM SUCESSO (${passed}/${passed} baterias)!`);
