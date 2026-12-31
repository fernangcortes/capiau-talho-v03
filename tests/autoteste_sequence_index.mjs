// ======================================================================
// Autoteste: Índice de Sequência (Sequence Index — Estágio 2A)
// Execução: node tests/autoteste_sequence_index.mjs
// ======================================================================

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TimelineSequenceState, normalizeMarkerKind } from "../src/ui/js/timelineState.js";
import {
    FLASH_FRAME_MAX_FRAMES,
    isCutOffline,
    buildSequenceIndexRows,
    computeSequenceIndexSummary,
    filterSequenceIndexRows,
    exportSequenceIndexToCSV,
    jumpToSequenceIndexRow,
    MICRO_GAP_MAX_FRAMES,
    SEQ_INDEX_COLUMNS_STORAGE_KEY,
    SEQ_INDEX_DEFAULT_COLUMNS,
    detectTechnicalMismatch,
    detectOverlappingSpeech,
    isThroughEditPair,
    findThroughEdits,
    findMicroGaps,
    findDuplicateFrames,
    computeFilteredDuration,
    runSequenceIndexBatch,
    joinThroughEdits,
    closeMicroGaps,
    removeFlashFrames,
    removeClipsFromTimeline,
    setClipsDisabled,
    applyColorLabelToClips,
    removeMarkers,
    addTodoMarker,
    setTodoCompleted,
    findNextPendingTodo,
    loadSequenceIndexColumns,
    saveSequenceIndexColumns,
    detectSubtitleStatus,
    markSubtitleReviewed,
    SequenceIndex
} from "../src/ui/js/sequenceIndex.js";
import { SEQUENCE_MANAGER, TIMELINE_STATE, TIMELINE_HISTORY } from "../src/ui/js/timelineState.js";
import { TAB_NAMES, TAB_PANEL_IDS } from "../src/ui/js/dockModel.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...p) => readFileSync(path.join(rootDir, ...p), "utf8");

console.log("=== INICIANDO AUTOTESTE: ÍNDICE DE SEQUÊNCIA (ESTÁGIO 2A) ===\n");

// ----------------------------------------------------------------------
// PARTE 1: Detecção de mídia offline (isCutOffline)
// ----------------------------------------------------------------------
console.log("--- PARTE 1: Detecção de mídia offline ---");
{
    const catalog = {
        allVideos: [
            { id: 10, title: "Entrevista Ana", offline: false },
            { id: 11, title: "Cena Rua", offline: true },
            { id: 12, title: "Sem Proxy", proxy_status: "missing" }
        ],
        allPhotos: [
            { id: 20, title: "Foto Set 01" },
            { id: 21, title: "Foto Perdida", missing: true }
        ]
    };

    assert.equal(isCutOffline({ type: "video", video_id: 10 }, catalog), false, "vídeo online não é offline");
    assert.equal(isCutOffline({ type: "video", video_id: 11 }, catalog), true, "vídeo com flag offline=true");
    assert.equal(isCutOffline({ type: "video", video_id: 12 }, catalog), true, "vídeo com proxy_status=missing");
    assert.equal(isCutOffline({ type: "video", video_id: 999 }, catalog), true, "vídeo ausente no catálogo é offline");
    assert.equal(isCutOffline({ type: "video", video_id: "sub_1", parent_video_id: 10 }, catalog), false, "subclipe cujo vídeo-pai está online");
    assert.equal(isCutOffline({ type: "video", video_id: 10, source_available: false }, catalog), true, "clipe marcado source_available=false");

    assert.equal(isCutOffline({ type: "photo", photo_id: 20 }, catalog), false, "foto online");
    assert.equal(isCutOffline({ type: "photo", photo_id: 21 }, catalog), true, "foto missing=true");
    assert.equal(isCutOffline({ type: "photo", photo_id: 999 }, catalog), true, "foto ausente no catálogo");

    // Clipes sintéticos nunca são offline
    assert.equal(isCutOffline({ type: "text", text: "GC Diretora" }, catalog), false, "texto nunca é offline");
    assert.equal(isCutOffline({ type: "video", kind: "adjustment" }, catalog), false, "camada de ajuste nunca é offline");
    assert.equal(isCutOffline({ type: "video", kind: "color_matte", color: "#000000" }, catalog), false, "color matte nunca é offline");
}
console.log("✔ 1 passou: isCutOffline cobre vídeo, subclipe, foto e clipes sintéticos.");

// ----------------------------------------------------------------------
// PARTE 2: Construção de linhas, diagnósticos, transições e marcadores
// ----------------------------------------------------------------------
console.log("\n--- PARTE 2: Construção de linhas e diagnósticos ---");
{
    assert.equal(FLASH_FRAME_MAX_FRAMES, 5, "limiar padrão de flash frame = 5 quadros");

    const seq = new TimelineSequenceState({ id: "seq_idx_test", name: "Corte Principal", fps: 24, headless: true });
    seq.setTracks([
        { id: "AI", name: "IA — Sugestões", kind: "ai", muted: false, locked: true, hidden: false },
        { id: "T1", name: "Títulos & GCs", kind: "text", muted: false, locked: false, hidden: false },
        { id: "V2", name: "B-Roll", kind: "video", muted: false, locked: false, hidden: false },
        { id: "V1", name: "Falas", kind: "video", muted: false, locked: false, hidden: false },
        { id: "A1", name: "Áudio Falas", kind: "audio", muted: true, locked: false, hidden: false }
    ]);

    const catalog = {
        allVideos: [
            { id: 1, title: "Depoimento Maria" },
            { id: 2, title: "Plano Detalhe Mãos", offline: true },
            { id: 3, title: "Fachada Oficina" }
        ],
        allPhotos: [
            { id: 50, title: "Still Claquete" }
        ]
    };

    // Clipe V1 normal + par A1 dessincronizado em +2 frames (em pista mutada!)
    // Clipe V2 flash frame (4 frames <= 5) e cor "amber"
    // Clipe V2 offline (48 frames) e desativado
    // Foto V2 (120 frames)
    // Texto T1 com subtext
    seq.setCuts([
        {
            id: "c_v1",
            type: "video",
            video_id: 1,
            track: "V1",
            timelineStartFrame: 0,
            inFrame: 0,
            outFrame: 72,
            in: 0,
            out: 3,
            link_id: "link_1",
            colorLabel: "violet"
        },
        {
            id: "c_a1",
            type: "audio",
            video_id: 1,
            track: "A1",
            timelineStartFrame: 2,
            inFrame: 0,
            outFrame: 70,
            in: 0,
            out: 70 / 24,
            link_id: "link_1",
            syncOffset: 2
        },
        {
            id: "c_flash",
            type: "video",
            video_id: 3,
            track: "V2",
            timelineStartFrame: 48,
            inFrame: 10,
            outFrame: 14,
            colorLabel: "amber"
        },
        {
            id: "c_off_dis",
            type: "video",
            video_id: 2,
            track: "V1",
            timelineStartFrame: 72,
            inFrame: 0,
            outFrame: 48,
            disabled: true
        },
        {
            id: "c_photo",
            type: "photo",
            photo_id: 50,
            track: "V2",
            timelineStartFrame: 120,
            inFrame: 0,
            outFrame: 120
        },
        {
            id: "c_text",
            type: "text",
            track: "T1",
            text: "Maria Silva",
            subtext: "Mestre Artesã",
            timelineStartFrame: 12,
            inFrame: 0,
            outFrame: 96
        }
    ], { silent: true });

    seq.transitions = [
        {
            id: "tr_1",
            type: "video_cross_dissolve",
            kind: "video",
            track: "V1",
            cutFrame: 72,
            clipAId: "c_v1",
            clipBId: "c_off_dis",
            durationFrames: 24,
            halfAFrames: 12,
            halfBFrames: 12,
            alignment: "center",
            curve: "linear"
        }
    ];

    seq.markers = [
        { id: "mk_ruler", frame: 24, label: "Entrada música", color: "#06b6d4", comment: "Sobe trilha" },
        { id: "mk_clip", frame: 80, label: "Ajustar corte", color: "#f43f5e", clipId: "c_off_dis", offsetFrame: 8 }
    ];

    const rows = buildSequenceIndexRows(seq, catalog);
    assert.equal(rows.length, 9, "6 clipes + 1 transição + 2 marcadores = 9 linhas");

    // Ordem cronológica por timelineInFrame e numeração contínua 1..9
    for (let i = 0; i < rows.length; i++) {
        assert.equal(rows[i].index, i + 1, `índice sequencial ${i + 1}`);
        if (i > 0) {
            assert.ok(rows[i].timelineInFrame >= rows[i - 1].timelineInFrame, "ordem cronológica crescente");
        }
    }

    const rowV1 = rows.find(r => r.targetId === "c_v1");
    assert.equal(rowV1.name, "Depoimento Maria");
    assert.equal(rowV1.timelineInTc, "00:00:00:00");
    assert.equal(rowV1.timelineOutTc, "00:00:03:00");
    assert.equal(rowV1.durationFrames, 72);
    assert.equal(rowV1.colorLabel?.id, "violet");
    assert.equal(rowV1.flags.outOfSync, true, "c_v1 tem par dessincronizado");
    assert.equal(rowV1.flags.syncOffsetFrames, -2);
    assert.equal(rowV1.flags.flashFrame, false);
    assert.equal(rowV1.flags.offline, false);

    const rowA1 = rows.find(r => r.targetId === "c_a1");
    assert.equal(rowA1.flags.mutedTrack, true, "A1 está mutada");
    assert.equal(rowA1.flags.mutedOrDisabled, true);
    assert.equal(rowA1.flags.outOfSync, true);
    assert.equal(rowA1.flags.syncOffsetFrames, 2);

    const rowFlash = rows.find(r => r.targetId === "c_flash");
    assert.equal(rowFlash.durationFrames, 4);
    assert.equal(rowFlash.flags.flashFrame, true, "4 quadros <= 5 dispara flashFrame");
    assert.equal(rowFlash.badges.some(b => b.kind === "flash" && b.text === "FLASH 4f"), true);

    const rowOff = rows.find(r => r.targetId === "c_off_dis");
    assert.equal(rowOff.flags.offline, true, "vídeo 2 está offline");
    assert.equal(rowOff.flags.disabledClip, true, "c_off_dis está desativado");
    assert.equal(rowOff.flags.mutedOrDisabled, true);

    const rowPhoto = rows.find(r => r.targetId === "c_photo");
    assert.equal(rowPhoto.mediaKind, "photo");
    assert.equal(rowPhoto.sourceInTc, "—");

    const rowText = rows.find(r => r.targetId === "c_text");
    assert.equal(rowText.mediaKind, "text");
    assert.equal(rowText.name, "Maria Silva");
    assert.ok(rowText.notes.includes("Mestre Artesã"));

    const rowTr = rows.find(r => r.entryType === "transition");
    assert.equal(rowTr.name, "Cross Dissolve");
    assert.equal(rowTr.timelineInFrame, 60);
    assert.equal(rowTr.durationFrames, 24);
    assert.ok(rowTr.notes.includes("Depoimento Maria"));

    const rowMkRuler = rows.find(r => r.targetId === "mk_ruler");
    assert.equal(rowMkRuler.trackId, "RÉGUA");
    assert.equal(rowMkRuler.colorLabel?.id, "cyan");

    const rowMkClip = rows.find(r => r.targetId === "mk_clip");
    assert.equal(rowMkClip.trackId, "V1");
    assert.equal(rowMkClip.colorLabel?.id, "rose");

    // Resumo
    const summary = computeSequenceIndexSummary(rows);
    assert.deepEqual(summary, {
        total: 9,
        clips: 6,
        transitions: 1,
        markers: 2,
        alerts: 4,
        offline: 1,
        flashFrames: 1,
        muted: 2,
        outOfSync: 2,
        // Onda I (2A.2): cenário 2A não tem gaps/through edits/duplicados/mismatch/To-Do
        gaps: 0,
        throughEdits: 0,
        duplicates: 0,
        mismatch: 0,
        foraDoProjeto: 0,
        todoPending: 0,
        todoTotal: 0,
        titles: 1,
        // Estágio 4B (4B-idx): cenário 2A não tem legendas
        subtitles: 0,
        subtitleAlerts: 0
    });
    console.log("✔ 2 passou: linhas, flags diagnósticas (offline, flash <=5f, mutado/desativado, sync A/V), transições, marcadores e resumo.");

    // ------------------------------------------------------------------
    // PARTE 3: Filtros combinados e busca textual
    // ------------------------------------------------------------------
    console.log("\n--- PARTE 3: Filtros e busca textual ---");
    assert.equal(filterSequenceIndexRows(rows, { filter: "all" }).length, 9);
    assert.equal(filterSequenceIndexRows(rows, { filter: "clips" }).length, 6);
    assert.equal(filterSequenceIndexRows(rows, { filter: "transitions" }).length, 1);
    assert.equal(filterSequenceIndexRows(rows, { filter: "markers" }).length, 2);
    assert.equal(filterSequenceIndexRows(rows, { filter: "alerts" }).length, 4);
    assert.equal(filterSequenceIndexRows(rows, { filter: "offline" }).length, 1);
    assert.equal(filterSequenceIndexRows(rows, { filter: "flash" }).length, 1);
    assert.equal(filterSequenceIndexRows(rows, { filter: "muted" }).length, 2);
    assert.equal(filterSequenceIndexRows(rows, { filter: "sync" }).length, 2);

    assert.equal(filterSequenceIndexRows(rows, { trackFilter: "V2" }).length, 2);
    assert.equal(filterSequenceIndexRows(rows, { trackFilter: "RÉGUA" }).length, 1);
    assert.equal(filterSequenceIndexRows(rows, { colorFilter: "amber" }).length, 1);
    assert.equal(filterSequenceIndexRows(rows, { colorFilter: "cyan" }).length, 1);

    // Busca sem acentos
    const qArtesa = filterSequenceIndexRows(rows, { query: "artesa" });
    assert.equal(qArtesa.length, 1);
    assert.equal(qArtesa[0].targetId, "c_text");

    // Busca combinada + filtro
    const qV1Offline = filterSequenceIndexRows(rows, { filter: "offline", trackFilter: "V1", query: "maos" });
    assert.equal(qV1Offline.length, 1);
    assert.equal(qV1Offline[0].targetId, "c_off_dis");
    console.log("✔ 3 passou: filtros por tipo, diagnóstico, pista, cor e busca sem acento.");

    // ------------------------------------------------------------------
    // PARTE 4: Exportação CSV
    // ------------------------------------------------------------------
    console.log("\n--- PARTE 4: Exportação CSV ---");
    const csvSampleRows = [
        {
            ...rowText,
            index: 1,
            name: 'Maria "Artesã", Cena 1',
            notes: "Linha 1, com vírgula"
        },
        {
            ...rowFlash,
            index: 2
        }
    ];
    const csv = exportSequenceIndexToCSV(csvSampleRows, { name: seq.name, fps: seq.fps });
    assert.ok(csv.startsWith("\uFEFF#,Tipo,Pista,Nome,Timeline IN,Timeline OUT,Duracao,Frames,Fonte IN,Fonte OUT,Cor,Status,Notas"), "BOM UTF-8 e cabeçalho exato");
    assert.ok(csv.includes('"Maria ""Artesã"", Cena 1"'), "aspas e vírgulas escapadas segundo RFC 4180");
    assert.ok(csv.includes("FLASH 4f"), "status diagnóstico incluído no CSV");
    console.log("✔ 4 passou: exportação CSV válida com BOM e escape.");

    // ------------------------------------------------------------------
    // PARTE 5: Salto para o corte / transição / marcador (jumpToSequenceIndexRow)
    // ------------------------------------------------------------------
    console.log("\n--- PARTE 5: Salto para o corte na timeline ---");
    let ensuredFrame = null;
    let flashedIds = null;
    const mockInteraction = {
        ensureFrameVisible: (f) => { ensuredFrame = f; },
        renderer: {
            flashMatchOccurrences: (ids) => { flashedIds = ids; },
            requestRedraw: () => {}
        }
    };

    // Saltar para clipe normal (V2 flash frame em 48)
    assert.equal(jumpToSequenceIndexRow(rowFlash, seq, { interaction: mockInteraction }), true);
    assert.equal(seq.playheadFrame, 48);
    assert.equal(seq.selectedClipId, "c_flash");
    assert.equal(ensuredFrame, 48);
    assert.deepEqual(flashedIds, ["c_flash"]);

    // Saltar para marcador na régua (frame 24)
    assert.equal(jumpToSequenceIndexRow(rowMkRuler, seq, { interaction: mockInteraction }), true);
    assert.equal(seq.playheadFrame, 24);
    assert.equal(seq.selectedMarkerIds.has("mk_ruler"), true);

    // Saltar para transição (cutFrame 72)
    assert.equal(jumpToSequenceIndexRow(rowTr, seq, { interaction: mockInteraction }), true);
    assert.equal(seq.playheadFrame, 72);
    assert.equal(seq.selectedTransitionId, "tr_1");
    console.log("✔ 5 passou: salto atualiza playheadFrame, seleciona clipe/marcador/transição e garante visibilidade.");
}

// ----------------------------------------------------------------------
// PARTE 6: Integração estrutural com UI e Dock / TabPanels
// ----------------------------------------------------------------------
console.log("\n--- PARTE 6: Integração estrutural na UI e TabPanels ---");
{
    assert.ok(TAB_NAMES.includes("index"), "dockModel.TAB_NAMES contém index");
    assert.ok(TAB_PANEL_IDS.includes("tabpanel-index"), "dockModel.TAB_PANEL_IDS contém tabpanel-index");

    const indexHtml = read("src", "ui", "index.html");
    const mainJs = read("src", "ui", "js", "main.js");
    const tabPanelsJs = read("src", "ui", "js", "tabPanels.js");
    const wmJs = read("src", "ui", "js", "workspaceManager.js");
    const panelHtml = read("src", "ui", "panel.html");
    const panelGroupHtml = read("src", "ui", "panel-group.html");
    const stylesCss = read("src", "ui", "styles.css");

    // Sem duplicata no HTML
    assert.equal(indexHtml.match(/id="sequence-index-container"/g)?.length, 1, "exatamente 1 container #sequence-index-container em index.html");
    assert.equal(indexHtml.match(/id="btn-tab-index"/g)?.length, 1, "exatamente 1 botão #btn-tab-index em #right-tabs");

    assert.ok(mainJs.includes('import { initSequenceIndex } from "./sequenceIndex.js"'), "main.js importa sequenceIndex.js");
    assert.ok(mainJs.includes("initSequenceIndex()"), "main.js inicializa SequenceIndex");
    assert.ok(mainJs.includes('index: document.getElementById("sequence-index-container")'), "main.js registra container no mapa rightContainers");

    assert.ok(tabPanelsJs.includes('container: "sequence-index-container"'), "tabPanels.js registra aba index");
    assert.ok(tabPanelsJs.includes('window.SEQUENCE_INDEX?.render'), "tabPanels.js renderiza index ao destacar/ativar");
    assert.ok(wmJs.includes('"tabpanel-index"'), "workspaceManager.js conhece tabpanel-index");
    assert.ok(panelHtml.includes('"tabpanel-index": "Índice"'), "panel.html tem título de tabpanel-index");
    assert.ok(panelGroupHtml.includes('"tabpanel-index": "Índice"'), "panel-group.html tem título de tabpanel-index");
    assert.ok(stylesCss.includes(".seq-index-table") && stylesCss.includes(".seq-index-row.is-selected"), "styles.css define estilos do Índice de Sequência");
}
console.log("✔ 6 passou: integração completa em index.html, main.js, dockModel, tabPanels, workspaceManager, popouts e CSS.");

// ======================================================================
// ONDA I (2A.2): QC mecânico, lote atômico (1 undo), To-Do, títulos,
// somatório de duração e colunas configuráveis
// ======================================================================

function buildOndaISequence() {
    const seq = new TimelineSequenceState({ id: "seq_onda1", name: "Corte Onda I", fps: 24, headless: true });
    seq.width = 1920;
    seq.height = 1080;
    seq.setTracks([
        { id: "T1", name: "Títulos", kind: "text", muted: false, locked: false, hidden: false },
        { id: "V2", name: "B-Roll", kind: "video", muted: false, locked: false, hidden: false },
        { id: "V1", name: "Falas", kind: "video", muted: false, locked: false, hidden: false },
        { id: "A1", name: "Áudio", kind: "audio", muted: false, locked: false, hidden: false }
    ]);
    seq.setCuts([
        // Through edit V1 (c1|c2) + par de áudio também contínuo (a1|a2)
        { id: "c1", type: "video", video_id: 1, track: "V1", timelineStartFrame: 0, inFrame: 0, outFrame: 48, in: 0, out: 2, link_id: "L1" },
        { id: "c2", type: "video", video_id: 1, track: "V1", timelineStartFrame: 48, inFrame: 48, outFrame: 96, in: 2, out: 4, link_id: "L2" },
        { id: "a1", type: "audio", video_id: 1, track: "A1", timelineStartFrame: 0, inFrame: 0, outFrame: 48, in: 0, out: 2, link_id: "L1" },
        { id: "a2", type: "audio", video_id: 1, track: "A1", timelineStartFrame: 48, inFrame: 48, outFrame: 96, in: 2, out: 4, link_id: "L2" },
        // Micro-gap de 3f (96 → 99) e gap grande de 10f (147 → 157, não é micro)
        { id: "c3", type: "video", video_id: 2, track: "V1", timelineStartFrame: 99, inFrame: 0, outFrame: 48, in: 0, out: 2 },
        { id: "c4", type: "video", video_id: 3, track: "V1", timelineStartFrame: 157, inFrame: 0, outFrame: 48, in: 0, out: 2 },
        // Duplicado: V2 reusa o trecho 30–60 do vídeo 1 (já em c1/c2)
        { id: "c5", type: "video", video_id: 1, track: "V2", timelineStartFrame: 200, inFrame: 30, outFrame: 60, in: 1.25, out: 2.5 },
        // 4K na mesma proporção: sem alerta de mismatch; flash frame de 3f
        { id: "c6", type: "video", video_id: 4, track: "V2", timelineStartFrame: 300, inFrame: 0, outFrame: 3, in: 0, out: 0.125 },
        // Título
        { id: "t1", type: "text", text: "Maria — Artesã", track: "T1", timelineStartFrame: 0, inFrame: 0, outFrame: 48 },
        { id: "t2", type: "text", text: "Oficina", track: "T1", timelineStartFrame: 120, inFrame: 0, outFrame: 48 }
    ]);
    const catalog = {
        allVideos: [
            { id: 1, title: "Depoimento Maria", fps: 24, resolution: "1920x1080" },
            { id: 2, title: "Rua 30p", fps: "30000/1001", resolution: "1920x1080" },
            { id: 3, title: "Celular vertical", fps: 24, resolution: "1080x1920", fora_do_projeto: 1 },
            { id: 4, title: "Drone 4K", fps: "24", resolution: "3840x2160" }
        ],
        allPhotos: []
    };
    return { seq, catalog };
}

console.log("\n--- PARTE 7: Detectores puros (through edit, micro-gap, duplicado, mismatch) ---");
{
    const { seq, catalog } = buildOndaISequence();
    assert.equal(MICRO_GAP_MAX_FRAMES, 5, "micro-gap usa o mesmo limiar de 5 quadros");

    const pairs = findThroughEdits(seq.cuts, seq.transitions, 24);
    assert.deepEqual(pairs.map(p => `${p.aId}|${p.bId}`).sort(), ["a1|a2", "c1|c2"], "through edits em V1 e no áudio vinculado");

    // Transição no ponto ou atributo diferente anulam o through edit
    const [c1, c2] = [seq.cuts.find(c => c.id === "c1"), seq.cuts.find(c => c.id === "c2")];
    assert.equal(isThroughEditPair(c1, c2, [{ id: "tr", track: "V1", cutFrame: 48, clipAId: "c1", clipBId: "c2" }], 24), false, "transição no corte impede união");
    assert.equal(isThroughEditPair(c1, { ...c2, colorLabel: "rose" }, [], 24), false, "rótulo de cor diferente impede união");
    assert.equal(isThroughEditPair(c1, { ...c2, inFrame: 50 }, [], 24), false, "sem continuidade de fonte não é through edit");
    assert.equal(isThroughEditPair(c1, { ...c2, speed: 2 }, [], 24), false, "velocidade diferente impede união");

    const gaps = findMicroGaps(seq.cuts, 24);
    assert.deepEqual(gaps.map(g => `${g.trackId}:${g.startFrame}-${g.endFrame}`), ["V1:96-99"], "só o gap de 3f vira micro-gap (o de 10f não)");

    // Legendas: o respiro de 2f é proposital (gap_quadros); títulos comuns seguem acusando
    {
        const texto = (id, ini, legenda) => ({ id, type: "text", text: id, track: "T2", timelineStartFrame: ini, inFrame: 0, outFrame: 48, ...(legenda ? { legenda: { modo: "classica" } } : {}) });
        assert.deepEqual(findMicroGaps([texto("l1", 0, true), texto("l2", 50, true), texto("l3", 100, true)], 24), [], "respiro entre legendas não é micro-gap");
        assert.deepEqual(findMicroGaps([texto("l1", 0, true), texto("t9", 50, false)], 24), [], "legenda → título também não acusa");
        assert.equal(findMicroGaps([texto("t8", 0, false), texto("t9", 50, false)], 24).length, 1, "entre títulos comuns continua acusando");

        const comLegendas = { ...seq, cuts: [...seq.cuts, texto("l1", 0, true), texto("l2", 50, true)] };
        const linhas = buildSequenceIndexRows(comLegendas, catalog);
        assert.deepEqual(linhas.filter(r => r.entryType === "gap").map(r => r.id), ["gap:V1:96"], "índice só mostra o gap do vídeo");
        assert.equal(computeSequenceIndexSummary(linhas).gaps, 1, "chip Gaps não conta legendas");
    }

    const dups = findDuplicateFrames(seq.cuts, 24, (tid) => seq.trackKindOf(tid));
    assert.deepEqual([...dups.keys()].sort(), ["c1", "c2", "c5"], "c5 repete trecho de c1 e c2; áudio não conta");

    assert.deepEqual(detectTechnicalMismatch({ fps: "30000/1001" }, { fps: 24 }).fps, true, "29,97 fps em sequência 24 fps");
    assert.equal(detectTechnicalMismatch({ fps: 24, resolution: "3840x2160" }, { fps: 24, width: 1920, height: 1080 }).resolution, false, "4K 16:9 em HD 16:9 é conformação normal");
    assert.equal(detectTechnicalMismatch({ resolution: "1080x1920" }, { fps: 24, width: 1920, height: 1080 }).resolution, true, "vertical em sequência 16:9");

    const rows = buildSequenceIndexRows(seq, catalog);
    const byId = (id) => rows.find(r => r.id === id);
    const badgeTexts = (id) => byId(id).badges.map(b => b.text);

    assert.ok(badgeTexts("clip:c2").includes("CORTE INÚTIL"), "badge CORTE INÚTIL no clipe B");
    assert.ok(!badgeTexts("clip:c1").includes("CORTE INÚTIL"), "clipe A não recebe o badge");
    assert.deepEqual(byId("clip:c2").throughEdit, { aId: "c1", bId: "c2", cutFrame: 48 });

    const gapRow = byId("gap:V1:96");
    assert.ok(gapRow, "linha sintética de micro-gap");
    assert.equal(gapRow.entryType, "gap");
    assert.equal(gapRow.durationFrames, 3);
    assert.deepEqual(gapRow.badges.map(b => b.text), ["GAP 3f"]);

    assert.ok(badgeTexts("clip:c5").includes("DUPLICADO"), "badge DUPLICADO em c5");
    assert.ok(byId("clip:c5").notes.includes("00:00:00:00") && byId("clip:c5").notes.includes("00:00:02:00"), "notas listam os TCs onde o trecho já aparece");
    assert.ok(!badgeTexts("clip:a1").includes("DUPLICADO"), "áudio vinculado não é duplicado");

    assert.ok(badgeTexts("clip:c3").includes("FPS 29.97"), "badge FPS 29.97");
    assert.ok(badgeTexts("clip:c4").includes("RES 1080×1920"), "badge RES vertical");
    assert.ok(badgeTexts("clip:c4").includes("FORA DO PROJETO"), "badge FORA DO PROJETO");
    assert.equal(byId("clip:c6").flags.technicalMismatch, false, "4K 16:9 sem alerta");
    assert.equal(byId("clip:c6").flags.flashFrame, true, "flash frame de 3f");

    const summary = computeSequenceIndexSummary(rows);
    assert.equal(summary.gaps, 1);
    assert.equal(summary.throughEdits, 2, "c2 e a2");
    assert.equal(summary.duplicates, 3);
    assert.equal(summary.mismatch, 2);
    assert.equal(summary.foraDoProjeto, 1);
    assert.equal(summary.titles, 2);

    const f = (filter) => filterSequenceIndexRows(rows, { filter }).map(r => r.id);
    assert.deepEqual(f("gaps"), ["gap:V1:96"]);
    assert.deepEqual(f("through").sort(), ["clip:a2", "clip:c2"]);
    assert.deepEqual(f("mismatch").sort(), ["clip:c3", "clip:c4"]);
    assert.deepEqual(f("fora"), ["clip:c4"]);
    assert.deepEqual(f("titles"), ["clip:t1", "clip:t2"], "filtro Títulos em ordem de timeline");

    const csv = exportSequenceIndexToCSV(rows);
    assert.ok(csv.includes("GAP 3f") && csv.includes("CORTE INÚTIL") && csv.includes("FORA DO PROJETO"), "CSV de QC carrega os novos alertas");
}
console.log("✔ 7 passou: through edits, micro-gaps, duplicados, mismatch FPS/RES e FORA DO PROJETO.");

console.log("\n--- PARTE 8: Somatório de duração filtrada ---");
{
    const { seq, catalog } = buildOndaISequence();
    const rows = buildSequenceIndexRows(seq, catalog);
    // V1 c1 (48) + A1 a1 (48, mesmo link L1) contam uma vez = 48f = 00:00:02:00
    const linked = rows.filter(r => r.id === "clip:c1" || r.id === "clip:a1");
    assert.deepEqual(computeFilteredDuration(linked, 24), { frames: 48, clips: 2, timecode: "00:00:02:00" });
    // Gap não entra na soma
    const withGap = rows.filter(r => r.id === "clip:c3" || r.id === "gap:V1:96");
    assert.equal(computeFilteredDuration(withGap, 24).frames, 48);
    // Títulos filtrados: 2 × 48f
    assert.equal(computeFilteredDuration(filterSequenceIndexRows(rows, { filter: "titles" }), 24).timecode, "00:00:04:00");
}
console.log("✔ 8 passou: duração líquida sem contar V+A vinculados duas vezes.");

console.log("\n--- PARTE 9: Ações em lote atômicas (1 único undo) ---");
{
    const cutIds = (seq) => seq.cuts.map(c => c.id).sort().join(",");

    // 9a. Unir through edits (V1 + áudio vinculado) e realocar marcador do clipe B
    {
        const { seq } = buildOndaISequence();
        seq.addMarker({ frame: 60, label: "Respiro", clipId: "c2", offsetFrame: 12 });
        const before = cutIds(seq);
        const undoDepth = seq.history.undoStack.length;
        const res = joinThroughEdits(seq, [{ aId: "c1", bId: "c2" }]);
        assert.equal(res.joined, 1);
        assert.equal(seq.history.undoStack.length, undoDepth + 1, "uma única entrada no histórico");
        assert.ok(!seq.cuts.some(c => c.id === "c2") && !seq.cuts.some(c => c.id === "a2"), "B e o áudio vinculado de B absorvidos");
        assert.equal(seq.cuts.find(c => c.id === "c1").outFrame, 96);
        assert.equal(seq.cuts.find(c => c.id === "c1").out, 4);
        assert.equal(seq.cuts.find(c => c.id === "a1").outFrame, 96);
        const mk = seq.markers.find(m => m.label === "Respiro");
        assert.equal(mk.clipId, "c1");
        assert.equal(mk.offsetFrame, 60, "offset recalculado em relação ao clipe A");
        assert.equal(findThroughEdits(seq.cuts, seq.transitions, 24).length, 0, "nenhum corte inútil restante");

        assert.equal(seq.history.undo(), true);
        assert.equal(cutIds(seq), before, "1 undo restaura os dois pares");
        assert.equal(seq.markers.find(m => m.label === "Respiro").clipId, "c2", "1 undo restaura o marcador");
    }

    // 9b. Fechar micro-gap em ripple
    {
        const { seq } = buildOndaISequence();
        const res = closeMicroGaps(seq, findMicroGaps(seq.cuts, 24));
        assert.equal(res.closed, 1);
        assert.equal(seq.cuts.find(c => c.id === "c3").timelineStartFrame, 96, "c3 encosta em c2");
        assert.equal(findMicroGaps(seq.cuts, 24).length, 0);
        seq.history.undo();
        assert.equal(seq.cuts.find(c => c.id === "c3").timelineStartFrame, 99, "1 undo reabre o gap");
    }

    // 9c. Remover flash frames (ripple) ignora clipes que não são flash
    {
        const { seq } = buildOndaISequence();
        const res = removeFlashFrames(seq, ["c6", "c3"]);
        assert.equal(res.removed, 1, "só c6 (3f) é removido; c3 (48f) é ignorado");
        assert.ok(!seq.cuts.some(c => c.id === "c6"));
        seq.history.undo();
        assert.ok(seq.cuts.some(c => c.id === "c6"));
    }

    // 9d. Desativar com estado explícito (sem toggle duplo do par vinculado)
    {
        const { seq } = buildOndaISequence();
        const res = setClipsDisabled(seq, ["c1", "a1", "c3"], true);
        assert.equal(res.updated, 3);
        assert.deepEqual(seq.cuts.filter(c => c.disabled).map(c => c.id).sort(), ["a1", "c1", "c3"], "c1 e a1 desativados juntos, sem reverter um ao outro");
        seq.history.undo();
        assert.equal(seq.cuts.filter(c => c.disabled).length, 0);
    }

    // 9e. Lote combinado (cor + desativar + remover marcador) = 1 undo
    {
        const { seq } = buildOndaISequence();
        const mk = seq.addMarker({ frame: 250, label: "Apagar" });
        const depth = seq.history.undoStack.length;
        runSequenceIndexBatch(seq, () => {
            applyColorLabelToClips(seq, ["c1", "c3"], "rose");
            setClipsDisabled(seq, ["c4"], true);
            removeMarkers(seq, [mk.id]);
        });
        assert.equal(seq.history.undoStack.length, depth + 1, "lote combinado registra uma única entrada");
        assert.equal(seq.cuts.find(c => c.id === "c3").colorLabel, "rose");
        assert.equal(seq.cuts.find(c => c.id === "c4").disabled, true);
        assert.ok(!seq.markers.some(m => m.id === mk.id));
        seq.history.undo();
        assert.equal(seq.cuts.find(c => c.id === "c3").colorLabel ?? null, null);
        assert.ok(!seq.cuts.find(c => c.id === "c4").disabled);
        assert.ok(seq.markers.some(m => m.id === mk.id), "1 undo devolve cor, ativação e marcador");
    }

    // 9f. Remover clipes (lift) mantém o espaço
    {
        const { seq } = buildOndaISequence();
        const res = removeClipsFromTimeline(seq, ["c3"]);
        assert.equal(res.removed, 1);
        assert.equal(seq.cuts.find(c => c.id === "c4").timelineStartFrame, 157, "lift não puxa os clipes seguintes");
        seq.history.undo();
        assert.ok(seq.cuts.some(c => c.id === "c3"));
    }
}
console.log("✔ 9 passou: unir, fechar gap, remover flash, desativar, cor e remover — cada lote desfeito com 1 undo.");

console.log("\n--- PARTE 10: Marcadores To-Do (checklist de direção) ---");
{
    const { seq, catalog } = buildOndaISequence();
    const legacy = seq.addMarker({ frame: 10, label: "Antigo" });
    assert.equal(legacy.kind, "standard", "marcador comum ganha kind=standard");
    assert.equal(legacy.completed, false);

    const t1 = addTodoMarker(seq, { frame: 100, label: "Trocar plano" });
    const t2 = addTodoMarker(seq, { frame: 220 });
    assert.equal(t1.kind, "todo");
    assert.equal(t2.label, "To-Do 2", "rótulo automático numerado");

    // Converter marcador existente no mesmo ponto em To-Do
    const converted = addTodoMarker(seq, { frame: 10 });
    assert.equal(converted.id, legacy.id, "não duplica marcador no mesmo ponto");
    assert.equal(seq.getMarker(legacy.id).kind, "todo");

    let rows = buildSequenceIndexRows(seq, catalog);
    let summary = computeSequenceIndexSummary(rows);
    assert.equal(summary.todoPending, 3);
    assert.ok(rows.find(r => r.id === `marker:${t1.id}`).badges.some(b => b.text === "TO-DO"));
    assert.equal(rows.find(r => r.id === `marker:${t1.id}`).typeLabel, "To-Do");

    assert.equal(findNextPendingTodo(rows, 50).targetId, t1.id, "próximo pendente após a agulha");
    assert.equal(findNextPendingTodo(rows, 500).targetId, legacy.id, "volta ao início");

    setTodoCompleted(seq, t1.id, true);
    rows = buildSequenceIndexRows(seq, catalog);
    assert.equal(computeSequenceIndexSummary(rows).todoPending, 2);
    assert.ok(rows.find(r => r.id === `marker:${t1.id}`).badges.some(b => b.text === "FEITO"));
    assert.deepEqual(filterSequenceIndexRows(rows, { filter: "todo" }).map(r => r.targetId).sort(), [legacy.id, t2.id].sort());
    assert.equal(findNextPendingTodo(rows, 50).targetId, t2.id, "concluído sai da fila");

    seq.history.undo();
    assert.equal(seq.getMarker(t1.id).completed, false, "1 undo reabre o To-Do");

    // Persistência: setMarkers (autosave) e snapshot preservam kind/completed; projeto antigo vira standard
    setTodoCompleted(seq, t2.id, true);
    const saved = JSON.parse(JSON.stringify(seq.markers));
    seq.setMarkers(saved);
    assert.equal(seq.getMarker(t2.id).kind, "todo");
    assert.equal(seq.getMarker(t2.id).completed, true);
    seq.setMarkers([{ id: "old_1", frame: 5, label: "Projeto 2A" }]);
    assert.equal(seq.getMarker("old_1").kind, "standard", "marcador sem kind (projeto salvo antes) carrega como standard");
    assert.equal(seq.getMarker("old_1").completed, false);
    assert.equal(normalizeMarkerKind("qualquer"), "standard");
}
console.log("✔ 10 passou: To-Do cria, converte, conclui, filtra, navega, desfaz e persiste retrocompatível.");

console.log("\n--- PARTE 11: Colunas configuráveis (localStorage) ---");
{
    const mem = new Map();
    const fakeStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
    assert.deepEqual(loadSequenceIndexColumns(fakeStorage), { ...SEQ_INDEX_DEFAULT_COLUMNS }, "padrão sem nada salvo");
    saveSequenceIndexColumns({ ...SEQ_INDEX_DEFAULT_COLUMNS, thumb: true, notes: false }, fakeStorage);
    assert.deepEqual(loadSequenceIndexColumns(fakeStorage), { source: true, notes: false, color: true, thumb: true });
    mem.set(SEQ_INDEX_COLUMNS_STORAGE_KEY, "{corrompido");
    assert.deepEqual(loadSequenceIndexColumns(fakeStorage), { ...SEQ_INDEX_DEFAULT_COLUMNS }, "JSON corrompido cai no padrão");
    assert.equal(SEQ_INDEX_DEFAULT_COLUMNS.thumb, false, "miniatura desligada por padrão (sem requisições)");
}
console.log("✔ 11 passou: colunas persistem e degradam com segurança.");

console.log("\n--- PARTE 12: Integração estrutural da Onda I ---");
{
    const indexHtml = read("src", "ui", "index.html");
    const stylesCss = read("src", "ui", "styles.css");
    const seqJs = read("src", "ui", "js", "sequenceIndex.js");
    for (const id of ["btn-seq-index-add-todo", "btn-seq-index-columns", "seq-index-columns-popover", "seq-index-batch-bar"]) {
        assert.equal(indexHtml.match(new RegExp(`id="${id}"`, "g"))?.length, 1, `index.html tem exatamente 1 #${id}`);
    }
    assert.ok(stylesCss.includes(".seq-index-batch-bar") && stylesCss.includes(".seq-index-columns-popover"), "CSS da barra de lote e do popover");
    assert.ok(!/position:\s*fixed/.test(stylesCss.slice(stylesCss.indexOf("ONDA I (2A.2)"), stylesCss.indexOf("ONDA I (2A.2)") + 8000)), "nada fixo sobre a timeline");
    assert.ok(seqJs.includes("thumbnail-at") && seqJs.includes('loading="lazy"'), "miniatura sob demanda e preguiçosa");
}
console.log("✔ 12 passou: botões, barra de lote, popover de colunas e CSS presentes.");

console.log("\n--- PARTE 13: Gancho 4C-idx (FALA SOBREPOSTA) ---");
{
    const seq = new TimelineSequenceState({ id: "seq_4c_test", name: "Teste 4C", fps: 24, headless: true });
    seq.setTracks([{ id: "V1", name: "V1", kind: "video", muted: false, locked: false, hidden: false }]);
    seq.setCuts([
        { id: "c_limpo", type: "video", video_id: 517, track: "V1", in: 0, out: 5, timeline_start: 0 },
        { id: "c_overlap", type: "video", video_id: 517, track: "V1", in: 10, out: 18, timeline_start: 5 },
        { id: "c_sem_meta", type: "video", video_id: 23, track: "V1", in: 0, out: 4, timeline_start: 13 }
    ]);

    const catalog = {
        allVideos: [
            {
                id: 517,
                filename: "clip_517.mp4",
                overlapping_speech: [{ start_s: 12.0, end_s: 14.5, speaker_id: "Falante B" }]
            },
            { id: 23, filename: "clip_23.mp4" }
        ]
    };

    const rows = buildSequenceIndexRows(seq, catalog);
    const rowLimpo = rows.find(r => r.targetId === "c_limpo");
    const rowOverlap = rows.find(r => r.targetId === "c_overlap");
    const rowSemMeta = rows.find(r => r.targetId === "c_sem_meta");

    assert.equal(detectOverlappingSpeech(seq.cuts[0], catalog.allVideos[0], 24), null);
    assert.equal(rowLimpo.flags.overlappingSpeech, false);
    assert.equal(rowLimpo.flags.hasAlert, false);
    assert.ok(!rowLimpo.badges.some(b => b.text === "FALA SOBREPOSTA"));

    assert.equal(rowOverlap.flags.overlappingSpeech, true);
    assert.equal(rowOverlap.flags.hasAlert, true);
    assert.ok(rowOverlap.badges.some(b => b.text === "FALA SOBREPOSTA" && b.tone === "amber"));
    assert.equal(filterSequenceIndexRows(rows, { filter: "alerts" }).map(r => r.targetId).includes("c_overlap"), true);

    assert.equal(rowSemMeta.flags.overlappingSpeech, false);

    // Casos T4 (H5): speed != 1.0 deve priorizar cut.in/cut.out (segundos da fonte), não inFrame/outFrame.
    const seqSpeed = new TimelineSequenceState({ id: "seq_4c_speed", name: "Teste 4C Speed", fps: 24, headless: true });
    seqSpeed.setTracks([{ id: "V1", name: "V1", kind: "video", muted: false, locked: false, hidden: false }]);
    const cutsSpeed = [
        // 2x: fonte [10, 14] -> 4s fonte, 2s timeline (48f). Overlap em 13.0–13.8 está dentro de [10, 14].
        { id: "c_speed_2x", type: "video", video_id: 517, track: "V1", in: 10, out: 14, inFrame: 240, outFrame: 288, speed: 2.0, timeline_start: 0 },
        // 0.5x: fonte [10, 12] -> 2s fonte, 4s timeline (96f). Overlap em 13.0–13.8 está FORA de [10, 12].
        { id: "c_speed_05x", type: "video", video_id: 517, track: "V1", in: 10, out: 12, inFrame: 240, outFrame: 336, speed: 0.5, timeline_start: 2 },
        // Legado sem in/out: fallback usa inFrame/outFrame + speed.
        { id: "c_only_frames", type: "video", video_id: 517, track: "V1", inFrame: 240, outFrame: 288, speed: 2.0, timeline_start: 6 }
    ];
    seqSpeed.setCuts(cutsSpeed);
    const catalogSpeed = {
        allVideos: [
            {
                id: 517,
                filename: "clip_517.mp4",
                overlapping_speech: [{ start_s: 13.0, end_s: 13.8, speaker_id: "Falante B" }]
            }
        ]
    };
    const rowsSpeed = buildSequenceIndexRows(seqSpeed, catalogSpeed);
    const row2x = rowsSpeed.find(r => r.targetId === "c_speed_2x");
    const row05x = rowsSpeed.find(r => r.targetId === "c_speed_05x");
    const rowFrames = rowsSpeed.find(r => r.targetId === "c_only_frames");

    assert.ok(detectOverlappingSpeech(cutsSpeed[0], catalogSpeed.allVideos[0], 24), "speed 2x detecta overlap na 2a metade da fonte");
    assert.equal(row2x.flags.overlappingSpeech, true);
    assert.equal(detectOverlappingSpeech(cutsSpeed[1], catalogSpeed.allVideos[0], 24), null, "speed 0.5x não gera falso positivo além de cut.out");
    assert.equal(row05x.flags.overlappingSpeech, false);
    assert.ok(detectOverlappingSpeech(cutsSpeed[2], catalogSpeed.allVideos[0], 24), "fallback legado sem in/out aplica speed");
    const rowsFramesOnly = buildSequenceIndexRows(
        { fps: 24, tracks: [{ id: "V1", name: "V1", kind: "video", muted: false, locked: false, hidden: false }], cuts: [cutsSpeed[2]] },
        catalogSpeed
    );
    assert.equal(rowsFramesOnly[0].flags.overlappingSpeech, true, "buildSequenceIndexRows aplica fallback com speed para corte legado sem in/out");

    // Renderização da tabela deve expor data-tooltip com faixa de tempo no badge FALA SOBREPOSTA.
    const idxHtml = new SequenceIndex();
    idxHtml._allRows = rowsSpeed;
    idxHtml._filteredRows = [row2x];
    const htmlWrapper = { innerHTML: "" };
    idxHtml._el = (sel) => (sel === "#seq-index-table-wrapper" ? htmlWrapper : null);
    idxHtml._renderTable();
    assert.ok(
        htmlWrapper.innerHTML.includes('<span class="seq-index-badge is-overlap tone-amber" data-tooltip="1 trecho com vozes sobrepostas dentro deste corte (00:13–00:13).">FALA SOBREPOSTA</span>'),
        "badge FALA SOBREPOSTA renderiza data-tooltip com faixa de tempo"
    );

    // Fusão de 2 falantes simultâneos (dialogue_utterance) -> 1 único trecho sobreposto (sem double-counting).
    const mergedOv = detectOverlappingSpeech(
        { id: "c_merge", type: "video", video_id: 517, track: "V1", in: 10, out: 16, speed: 1.0 },
        {
            id: 517,
            overlapping_speech: [
                { start_s: 12.95, end_s: 13.85, speaker_id: "A" },
                { start_s: 12.90, end_s: 13.90, speaker_id: "B" }
            ]
        },
        24
    );
    assert.equal(mergedOv?.count, 1, "2 falantes simultâneos fundem em 1 trecho");
    assert.equal(mergedOv?.tooltip, "1 trecho com vozes sobrepostas dentro deste corte (00:12–00:13).");

    // Guarda: clipe freeze não acusa fala sobreposta.
    assert.equal(
        detectOverlappingSpeech(
            { id: "c_freeze", type: "video", video_id: 517, track: "V1", in: 10, out: 14, is_freeze: true },
            catalogSpeed.allVideos[0],
            24
        ),
        null,
        "clipe is_freeze ignora overlapping_speech"
    );

    // Fallback legado com velocidade negativa usa Math.abs(speed).
    const negOv = detectOverlappingSpeech(
        { id: "c_neg", type: "video", video_id: 517, track: "V1", inFrame: 240, outFrame: 288, speed: -2.0 },
        catalogSpeed.allVideos[0],
        24
    );
    assert.ok(negOv, "fallback legado com speed negativa aplica Math.abs(speed)");
}
console.log("✔ 13 passou: badge FALA SOBREPOSTA funde sobreposições, respeita speed/is_freeze e renderiza faixa no tooltip.");

console.log("\n--- PARTE 14: Revisão de legenda via _setCuts, Undo e clique no selo (Lote 2 T4) ---");
{
    const legRev = {
        id: "leg_rev_1",
        type: "text",
        track: "T1",
        textCategory: "subtitle",
        text: "Uma fala para conferir.",
        timelineStartFrame: 0,
        inFrame: 0,
        outFrame: 72,
        in: 0,
        out: 3.0,
        timeline_start: 0,
        legenda: {
            v: 1, modo: "classica", tipo: "fala", posicao: "topo", ancora: "topo",
            revisao: { status: "pendente", tag: "CONFIRMAR", nota: "Conferir" },
            regras: { cpl: 42, linhas: 2, cps: 17 },
        },
    };
    const stAntes = detectSubtitleStatus(legRev, null, 24);
    const badgeConfirmar = stAntes.badges.find(b => b.text === "CONFIRMAR");
    const badgeTopo = stAntes.badges.find(b => b.text === "TOPO/GC");
    assert.equal(badgeConfirmar?.action, "subtitle-review-toggle", "CONFIRMAR é clicável");
    assert.equal(badgeTopo?.action, undefined, "TOPO/GC não é clicável");

    const seq = new TimelineSequenceState({ id: "seq_rev_lote2", name: "Teste Revisão 4B", fps: 24, isolated: true, headless: true });
    seq.setTracks([{ id: "T1", name: "Legendas", kind: "text", muted: false, locked: false, hidden: false }]);
    seq.setCuts([legRev], { silent: true });
    seq.markSaved(70, { silent: true });

    const prevActive = SEQUENCE_MANAGER._activeSequenceId;
    SEQUENCE_MANAGER._sequences.set(seq.id, seq);
    SEQUENCE_MANAGER._activeSequenceId = seq.id;
    try {
        assert.equal(TIMELINE_STATE.isDirty, false);
        const origSetCuts = seq._setCuts.bind(seq);
        let chamouSetCuts = 0;
        seq._setCuts = (val, opts) => { chamouSetCuts += 1; return origSetCuts(val, opts); };

        assert.equal(markSubtitleReviewed("leg_rev_1", "revisado"), true);
        assert.equal(chamouSetCuts, 1, "markSubtitleReviewed grava via TIMELINE_STATE._setCuts");
        assert.equal(TIMELINE_STATE.isDirty, true, "_setCuts marca sequência como suja");
        assert.equal(TIMELINE_STATE.cuts[0].legenda.revisao.status, "revisado");

        // Undo restaura status pendente em 1 Ctrl+Z.
        assert.equal(TIMELINE_HISTORY.undo(), true);
        assert.equal(TIMELINE_STATE.cuts[0].legenda.revisao.status, "pendente");

        // runRowAction alterna CONFIRMAR -> REVISADO -> pendente.
        const idxInst = new SequenceIndex();
        idxInst._allRows = buildSequenceIndexRows(TIMELINE_STATE, { allVideos: [], allPhotos: [] });
        idxInst._filteredRows = [...idxInst._allRows];
        const wrapper = { innerHTML: "" };
        idxInst._el = (sel) => (sel === "#seq-index-table-wrapper" ? wrapper : null);
        idxInst.render = () => {
            idxInst._allRows = buildSequenceIndexRows(TIMELINE_STATE, { allVideos: [], allPhotos: [] });
            idxInst._filteredRows = [...idxInst._allRows];
            idxInst._renderTable();
        };
        idxInst._toast = () => {};

        idxInst._renderTable();
        assert.match(wrapper.innerHTML, /<button[^>]+data-seq-row-action="subtitle-review-toggle"[^>]*>CONFIRMAR<\/button>/);

        const row0 = idxInst._allRows.find(r => r.targetId === "leg_rev_1");
        idxInst.runRowAction(row0, "subtitle-review-toggle");
        assert.equal(TIMELINE_STATE.cuts[0].legenda.revisao.status, "revisado");
        assert.match(wrapper.innerHTML, /<button[^>]+data-seq-row-action="subtitle-review-toggle"[^>]*>REVISADO<\/button>/);

        const row1 = idxInst._allRows.find(r => r.targetId === "leg_rev_1");
        idxInst.runRowAction(row1, "subtitle-review-toggle");
        assert.equal(TIMELINE_STATE.cuts[0].legenda.revisao.status, "pendente");
        assert.match(wrapper.innerHTML, /<button[^>]+data-seq-row-action="subtitle-review-toggle"[^>]*>CONFIRMAR<\/button>/);

        // Status sem mudança retorna true sem disparar _setCuts.
        const antes = chamouSetCuts;
        assert.equal(markSubtitleReviewed("leg_rev_1", "pendente"), true);
        assert.equal(chamouSetCuts, antes);
    } finally {
        SEQUENCE_MANAGER._activeSequenceId = prevActive;
        SEQUENCE_MANAGER._sequences.delete(seq.id);
    }
}
console.log("✔ 14 passou: selos ESCUTAR/CONFIRMAR/REVISADO clicáveis via _setCuts com 1 Ctrl+Z.");

console.log("\n=== AUTOTESTE ÍNDICE DE SEQUÊNCIA CONCLUÍDO COM SUCESSO ===");
