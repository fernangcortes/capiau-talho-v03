// tests/autoteste_webmcp.mjs
// Estágio 3A-web: Contrato WebMCP client-side, detecção progressiva (document/navigator),
// descarte via AbortController/clearContext, execução integrada das 5 tools sobre
// SEQUENCE_MANAGER / TIMELINE_STATE / RENDER_CACHE_MANAGER e paridade 100% com Python.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKTREE_ROOT = path.resolve(__dirname, "..");

let testCount = 0;
function ok(msg) {
    testCount += 1;
    console.log(`  ✔ [${testCount}] ${msg}`);
}

function setGlobalProp(key, value) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {
        value,
        configurable: true,
        writable: true,
        enumerable: true,
    });
    return () => {
        if (prev) {
            Object.defineProperty(globalThis, key, prev);
        } else {
            delete globalThis[key];
        }
    };
}

console.log("=== AUTOTESTE ESTÁGIO 3A-web: WebMCP Client-Side & Paridade de Schemas ===\n");

const webmcp = await import("../src/ui/js/webmcp.js");
const {
    WEBMCP_TOOL_SPECS,
    executeWebMCPTool,
    initWebMCP,
    disposeWebMCP,
    syncSchemasFromBackend,
} = webmcp;

// ── 1. Degradação silenciosa sem modelContext ─────────────────────────────────
console.log("1. Testando degradação silenciosa quando não há modelContext...");
{
    const restoreWin = setGlobalProp("window", undefined);
    const restoreDoc = setGlobalProp("document", undefined);
    const restoreNav = setGlobalProp("navigator", undefined);

    const consoleErrors = [];
    const origError = console.error;
    console.error = (...args) => consoleErrors.push(args.join(" "));

    try {
        const res = initWebMCP();
        assert.deepEqual(res, {
            supported: false,
            mode: "none",
            registeredTools: [],
        });
        assert.equal(consoleErrors.length, 0, "Não deve emitir erros no console sem modelContext");

        // Mesmo sem modelContext, executeWebMCPTool deve funcionar e devolver envelope padrão
        const unknownRes = await executeWebMCPTool("tool_inexistente", {});
        assert.equal(unknownRes.isError, true);
        assert.equal(unknownRes.structuredContent.ok, false);
        assert.equal(typeof unknownRes.content[0].text, "string");
    } finally {
        console.error = origError;
        disposeWebMCP();
        restoreNav();
        restoreDoc();
        restoreWin();
    }
    ok("Degradação silenciosa zero-erro validada em Node sem window/document/navigator");
}

// ── 2. Registro via document.modelContext.registerTool e remoção via disposeWebMCP ──
console.log("\n2. Testando registro via document.modelContext.registerTool e AbortController...");
{
    const registered = new Map();
    const abortedNames = [];
    const mockWin = {};
    const mockDoc = {
        modelContext: {
            registerTool(toolDef, opts) {
                assert.ok(opts && opts.signal, "registerTool deve receber { signal } do AbortController");
                assert.equal(opts.signal.aborted, false);
                registered.set(toolDef.name, toolDef);
                opts.signal.addEventListener("abort", () => {
                    registered.delete(toolDef.name);
                    abortedNames.push(toolDef.name);
                });
            },
        },
    };

    const restoreWin = setGlobalProp("window", mockWin);
    const restoreDoc = setGlobalProp("document", mockDoc);
    const restoreNav = setGlobalProp("navigator", undefined);

    try {
        const initRes = initWebMCP();
        assert.equal(initRes.supported, true);
        assert.equal(initRes.mode, "document.modelContext.registerTool");
        assert.equal(initRes.registeredTools.length, 5);
        assert.equal(registered.size, 5);
        assert.ok(mockWin.CAPIAU_WEBMCP?.ready, "window.CAPIAU_WEBMCP deve ser publicado");
        assert.equal(mockWin.CAPIAU_WEBMCP.mode, "document.modelContext.registerTool");
        assert.equal(mockWin.CAPIAU_WEBMCP.specs, WEBMCP_TOOL_SPECS);

        disposeWebMCP();
        assert.equal(abortedNames.length, 5, "AbortSignal deve abortar todas as 5 tools no disposeWebMCP()");
        assert.equal(registered.size, 0, "Todas as tools devem ser removidas após abort");
        assert.equal(mockWin.CAPIAU_WEBMCP.ready, false);
        assert.equal(mockWin.CAPIAU_WEBMCP.mode, "none");
    } finally {
        disposeWebMCP();
        restoreNav();
        restoreDoc();
        restoreWin();
    }
    ok("Prioridade 1 (document.modelContext.registerTool + AbortController) validada");
}

// ── 3. Fallbacks navigator.modelContext.registerTool e provideContext ─────────
console.log("\n3. Testando fallbacks navigator.modelContext.registerTool e provideContext...");
{
    // 3a. navigator.modelContext.registerTool (incluindo fallback quando rejeita 2º arg signal)
    const registeredWithSignalFallback = [];
    const mockWinA = {};
    const mockNavA = {
        modelContext: {
            registerTool(toolDef, opts) {
                if (opts !== undefined) {
                    throw new TypeError("Signature does not accept options");
                }
                registeredWithSignalFallback.push(toolDef.name);
            },
        },
    };

    const restoreWinA = setGlobalProp("window", mockWinA);
    const restoreDocA = setGlobalProp("document", {});
    const restoreNavA = setGlobalProp("navigator", mockNavA);

    try {
        const resA = initWebMCP();
        assert.equal(resA.supported, true);
        assert.equal(resA.mode, "navigator.modelContext.registerTool");
        assert.equal(registeredWithSignalFallback.length, 5);
    } finally {
        disposeWebMCP();
        restoreNavA();
        restoreDocA();
        restoreWinA();
    }

    // 3b. navigator.modelContext.provideContext + clearContext()
    let providedPayload = null;
    let clearCalled = 0;
    const mockWinB = {};
    const mockNavB = {
        modelContext: {
            provideContext(payload) {
                providedPayload = payload;
            },
            clearContext() {
                clearCalled += 1;
                providedPayload = null;
            },
        },
    };

    const restoreWinB = setGlobalProp("window", mockWinB);
    const restoreDocB = setGlobalProp("document", {});
    const restoreNavB = setGlobalProp("navigator", mockNavB);

    try {
        const resB = initWebMCP();
        assert.equal(resB.supported, true);
        assert.equal(resB.mode, "navigator.modelContext.provideContext");
        assert.equal(resB.registeredTools.length, 5);
        assert.ok(Array.isArray(providedPayload?.tools) && providedPayload.tools.length === 5);

        // Executa uma tool via callback registrado no provideContext
        const listTool = providedPayload.tools.find(t => t.name === "list_sequence_tabs");
        const listOut = await listTool.execute({ include_ghosts: true });
        assert.equal(listOut.isError, false);
        assert.ok(Array.isArray(listOut.structuredContent.sequences));

        disposeWebMCP();
        assert.equal(clearCalled, 1, "disposeWebMCP deve chamar clearContext() no fallback legado");
        assert.equal(providedPayload, null);
    } finally {
        disposeWebMCP();
        restoreNavB();
        restoreDocB();
        restoreWinB();
    }
    ok("Fallbacks navigator.modelContext.registerTool e provideContext + clearContext validados");
}

// ── 4. Execução integrada real sobre SEQUENCE_MANAGER, TIMELINE_STATE e RENDER_CACHE_MANAGER ──
console.log("\n4. Testando execução integrada das 5 tools sobre módulos reais do editor...");
{
    // Prepara window mínimo antes de importar/manipular RenderCacheManager (renderCache.js referencia `window`)
    const mockWin = {};
    const restoreWin = setGlobalProp("window", mockWin);
    const restoreDoc = setGlobalProp("document", undefined);
    const restoreNav = setGlobalProp("navigator", undefined);

    const { STATE } = await import("../src/ui/js/state.js");
    const { SEQUENCE_MANAGER, TIMELINE_STATE } = await import("../src/ui/js/timelineState.js");
    const { RENDER_CACHE_MANAGER } = await import("../src/ui/js/renderCache.js");

    try {
        // Prepara ambiente controlado em memória
        SEQUENCE_MANAGER.resetToSingleSequence({
            id: "seq_main",
            name: "Edição Principal",
            headless: false,
            isolated: true,
        });

        STATE.allVideos = [
            { id: 101, title: "Entrevista", duration: 15, fps: 24, resolution: "1920x1080", has_audio: true, rotation: 0 },
        ];
        STATE.allPhotos = [
            { id: 202, title: "Foto Slide", rotation: 0 },
        ];

        const clipEffects = [
            { type: "color", brightness: 12, contrast: 8, saturation: 110 },
            { type: "transform", scale: 1.15, opacity: 0.9 },
        ];

        STATE.activeTimelineCuts = [
            {
                id: "clip_v1",
                track: "V1",
                type: "video",
                video_id: 101,
                inFrame: 0,
                outFrame: 120,
                timelineStartFrame: 0,
                effects: clipEffects,
            },
            {
                id: "clip_a1",
                track: "A1",
                type: "audio",
                video_id: 101,
                inFrame: 0,
                outFrame: 120,
                timelineStartFrame: 0,
            },
            {
                id: "clip_photo_v2",
                track: "V2",
                type: "photo",
                photo_id: 202,
                inFrame: 0,
                outFrame: 48,
                timelineStartFrame: 48,
                effects: [],
            },
        ];

        TIMELINE_STATE.selectClip("clip_v1");
        const m1 = TIMELINE_STATE.addMarker({ frame: 24, label: "Marco WebMCP" });
        TIMELINE_STATE.selectMarker(m1.id);
        TIMELINE_STATE.transitions = [
            { id: "tr_1", type: "cross_dissolve", track: "V1", durationFrames: 12 },
        ];
        TIMELINE_STATE.selectedTransitionId = "tr_1";

        // Cria aba secundária e clone fantasma
        SEQUENCE_MANAGER.createSequence({
            id: "seq_selects",
            name: "Selects",
            kind: "selects",
            fps: 30,
            width: 1080,
            height: 1920,
            headless: true,
            activate: false,
        });
        SEQUENCE_MANAGER.cloneSequence("seq_main", {
            id: "ghost_ia_1",
            name: "Clone · IA Ritmo",
            kind: "ghost",
            headless: true,
        });

        // Popula RENDER_CACHE_MANAGER com ImageBitmaps mockados e garante que NÃO são fechados
        RENDER_CACHE_MANAGER.invalidateAll();
        let closedCount = 0;
        const makeMockBitmap = (label) => ({
            label,
            width: 1920,
            height: 1080,
            close() {
                closedCount += 1;
            },
        });
        RENDER_CACHE_MANAGER.setFrame(24, makeMockBitmap("bmp_24"));
        RENDER_CACHE_MANAGER.setFrame(25, makeMockBitmap("bmp_25"));
        const savedToken = RENDER_CACHE_MANAGER.getCurrentToken();
        assert.ok(savedToken, "Token de snapshot deve ter sido gerado no setup");

        // Mock estruturado de player + DOM (sem HTML scraping)
        let syncCalls = 0;
        let updateViewCalls = 0;
        let expandedInspector = false;
        let expandedLeft = false;
        let expandedRight = false;
        let focusedTab = null;

        const videoElVisible = {
            id: "program-video-a",
            dataset: { activeClipId: "clip_v1" },
            currentTime: 1.0,
            readyState: 4,
            paused: true,
            seeking: false,
            _pendingSeekTarget: null,
            style: { display: "block", zIndex: "2", opacity: "1", clipPath: "", filter: "brightness(1.12)" },
        };
        const videoElHidden = {
            id: "program-video-b",
            dataset: { activeClipId: "" },
            currentTime: 0,
            readyState: 0,
            paused: true,
            seeking: false,
            _pendingSeekTarget: null,
            style: { display: "none", zIndex: "1", opacity: "1", clipPath: "", filter: "" },
        };
        const photoEl = {
            id: "program-player-photo",
            dataset: { activeClipId: "clip_photo_v2" },
            style: { display: "block", zIndex: "3", opacity: "0.85", clipPath: "inset(0% 0% 0% 0%)", filter: "", mixBlendMode: "normal" },
        };
        const matteEl = {
            id: "program-player-matte",
            dataset: { activeClipId: "matte_1" },
            style: { display: "block", backgroundColor: "#112233", zIndex: "1", opacity: "1", clipPath: "", filter: "", mixBlendMode: "normal" },
        };
        const adjEl = {
            id: "program-player-adjustment",
            dataset: { activeClipId: "adj_1" },
            style: { display: "block", zIndex: "20", opacity: "1", clipPath: "", backdropFilter: "contrast(1.1)", mixBlendMode: "normal" },
        };
        const programPanel = {
            id: "program-player-panel",
            getBoundingClientRect: () => ({ x: 100, y: 50, width: 960, height: 540, top: 50, right: 1060, bottom: 590, left: 100 }),
        };

        const domMap = new Map([
            ["program-video-a", videoElVisible],
            ["program-video-b", videoElHidden],
            ["program-player-photo", photoEl],
            ["program-player-matte", matteEl],
            ["program-player-adjustment", adjEl],
            ["program-player-panel", programPanel],
        ]);

        const mockDoc = {
            getElementById: (id) => domMap.get(id) || null,
        };

        const mockPlayer = {
            programPlayer: {
                isPlaying: false,
                _adjustmentElsCriados: 1,
                _videoPool: () => [videoElVisible, videoElHidden],
                syncVideoToPlayhead() {
                    syncCalls += 1;
                },
                updateProgramView() {
                    updateViewCalls += 1;
                },
            },
        };

        Object.assign(mockWin, {
            TIMELINE_STATE,
            SEQUENCE_MANAGER,
            RENDER_CACHE_MANAGER,
            STATE,
            player: mockPlayer,
            document: mockDoc,
            requestAnimationFrame: (cb) => setTimeout(cb, 0),
            tabPanels: { focus(tab) { focusedTab = tab; } },
            expandInspectorPanel() { expandedInspector = true; },
            expandLeftPanel() { expandedLeft = true; },
            expandRightPanel() { expandedRight = true; },
        });
        setGlobalProp("document", mockDoc);

        initWebMCP();

        // 4a. list_sequence_tabs (com e sem fantasmas)
        const tabsAll = await executeWebMCPTool("list_sequence_tabs", { include_ghosts: true });
        assert.equal(tabsAll.isError, false);
        assert.equal(tabsAll.structuredContent.activeSequenceId, "seq_main");
        assert.equal(tabsAll.structuredContent.count, 3);
        assert.ok(tabsAll.structuredContent.sequences.some(s => s.id === "ghost_ia_1" && s.kind === "ghost"));

        const tabsNoGhosts = await executeWebMCPTool("list_sequence_tabs", { include_ghosts: false });
        assert.equal(tabsNoGhosts.structuredContent.count, 2);
        assert.equal(tabsNoGhosts.structuredContent.sequences.some(s => s.kind === "ghost"), false);

        // 4b. get_active_selection (com e sem efeitos)
        const selWithEffects = await executeWebMCPTool("get_active_selection", { include_effects: true });
        assert.equal(selWithEffects.isError, false);
        assert.equal(selWithEffects.structuredContent.activeSequenceId, "seq_main");
        assert.equal(selWithEffects.structuredContent.selectedClipId, "clip_v1");
        assert.deepEqual(selWithEffects.structuredContent.selectedClipIds, ["clip_v1"]);
        assert.deepEqual(selWithEffects.structuredContent.selectedMarkerIds, [m1.id]);
        assert.equal(selWithEffects.structuredContent.selectedTransition.id, "tr_1");
        assert.equal(selWithEffects.structuredContent.selectedClip.effects.length, 2);

        const selNoEffects = await executeWebMCPTool("get_active_selection", { include_effects: false });
        assert.equal(selNoEffects.structuredContent.selectedClip.effects, undefined);

        // 4c. get_vram_cache_stats (100% read-only, sem fechar bitmaps)
        const statsRes = await executeWebMCPTool("get_vram_cache_stats", { include_tokens: true });
        assert.equal(statsRes.isError, false);
        const stats = statsRes.structuredContent;
        assert.equal(stats.available, true);
        assert.equal(stats.cachedFramesCount, 2);
        assert.equal(stats.snapshotsCount, 1);
        assert.equal(stats.currentToken, savedToken);
        assert.equal(stats.bitmapsCount, 2);
        assert.deepEqual(stats.tokens, [savedToken]);
        assert.equal(closedCount, 0, "get_vram_cache_stats NUNCA deve chamar bitmap.close()");
        assert.equal(RENDER_CACHE_MANAGER.hasFrame(24), true, "get_vram_cache_stats NUNCA deve invalidar frames");

        // 4d. prepare_manual_test_scene (com playhead_frame e aguardo de seeking)
        videoElVisible.seeking = true;
        setTimeout(() => { videoElVisible.seeking = false; }, 15);
        const prepRes = await executeWebMCPTool("prepare_manual_test_scene", {
            sequence_id: "seq_main",
            playhead_frame: 24,
            select_clip_id: "clip_photo_v2",
            open_tab: "inspector",
            expand_inspector: true,
            expand_left_panel: true,
            expand_right_panel: true,
            preview_zoom: 1.5,
            wait_media_ready_ms: 500,
        });
        assert.equal(prepRes.isError, false);
        const prep = prepRes.structuredContent;
        assert.equal(prep.ok, true);
        assert.equal(prep.humanApprovalRequired, true, "Deve exigir aprovação humana explicitamente");
        assert.equal(prep.applied.mediaReady, true);
        assert.equal(TIMELINE_STATE.playheadFrame, 24);
        assert.equal(TIMELINE_STATE.selectedClipId, "clip_photo_v2");
        assert.equal(TIMELINE_STATE.previewZoom, 1.5);
        assert.equal(focusedTab, "inspector");
        assert.equal(expandedInspector, true);
        assert.equal(expandedLeft, true);
        assert.equal(expandedRight, true);
        assert.equal(syncCalls, 1);
        assert.equal(updateViewCalls, 1);
        assert.equal(prep.selection.selectedClipId, "clip_photo_v2");

        // 4d-bis. prepare_manual_test_scene com playhead_seconds quando playhead_frame omitido
        const prepSecRes = await executeWebMCPTool("prepare_manual_test_scene", {
            playhead_seconds: 2.0,
            wait_media_ready_ms: 0,
        });
        assert.equal(prepSecRes.isError, false);
        assert.equal(TIMELINE_STATE.playheadFrame, 48, "playhead_seconds=2.0 @ 24fps deve posicionar frame 48");

        // Reposiciona para frame 24 (em cache) antes de ler get_live_player_state
        TIMELINE_STATE.setPlayheadFrame(24);

        // 4e. get_live_player_state (com audio tracks e domRect)
        const playerRes = await executeWebMCPTool("get_live_player_state", {
            include_audio_tracks: true,
            include_dom_rect: true,
        });
        assert.equal(playerRes.isError, false);
        const pState = playerRes.structuredContent;
        assert.equal(pState.playheadFrame, 24);
        assert.equal(pState.previewZoom, 1.5);
        assert.equal(pState.renderCacheHit, true);
        assert.equal(pState.videoLayers.length, 1, "Deve filtrar apenas camadas <video> visíveis");
        assert.equal(pState.videoLayers[0].id, "program-video-a");
        assert.equal(pState.videoLayers[0].activeClipId, "clip_v1");
        assert.equal(pState.photoLayers.length, 1);
        assert.equal(pState.matteLayers.length, 1);
        assert.equal(pState.adjustmentLayers.length, 1);
        assert.equal(pState.domRect.width, 960);
        assert.ok(Array.isArray(pState.audioTracks) && pState.audioTracks.length >= 1);

        // 4f. syncSchemasFromBackend offline-safe
        const origFetch = globalThis.fetch;
        globalThis.fetch = async () => { throw new Error("ECONNREFUSED"); };
        try {
            const offlineSync = await syncSchemasFromBackend("http://127.0.0.1:9999");
            assert.equal(offlineSync.ok, false);
            assert.deepEqual(offlineSync.webmcp_tools, []);
        } finally {
            globalThis.fetch = origFetch;
        }
    } finally {
        RENDER_CACHE_MANAGER.invalidateAll();
        disposeWebMCP();
        restoreNav();
        restoreDoc();
        restoreWin();
    }
    ok("Todas as 5 tools executadas sobre SEQUENCE_MANAGER, TIMELINE_STATE e RENDER_CACHE_MANAGER");
}

// ── 5. Paridade 100% entre WEBMCP_TOOL_SPECS e src/tools/webmcp_schemas.py ───
console.log("\n5. Verificando paridade 100% entre WEBMCP_TOOL_SPECS e src/tools/webmcp_schemas.py...");
{
    const pyScript = [
        "import json",
        "from src.tools.webmcp_schemas import export_webmcp_tool_specs",
        "print(json.dumps(export_webmcp_tool_specs(), ensure_ascii=False))",
    ].join("; ");

    const rawJson = execFileSync("python", ["-c", pyScript], {
        cwd: WORKTREE_ROOT,
        encoding: "utf8",
        env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });

    const pythonSpecs = JSON.parse(rawJson);
    assert.equal(WEBMCP_TOOL_SPECS.length, pythonSpecs.length, "Quantidade de specs WebMCP deve ser idêntica");
    assert.deepStrictEqual(
        WEBMCP_TOOL_SPECS,
        pythonSpecs,
        "WEBMCP_TOOL_SPECS em JS deve ter paridade 100% exata com export_webmcp_tool_specs() em Python"
    );
    ok("Paridade 100% exata confirmada entre webmcp.js e webmcp_schemas.py");
}

// ── 6. Delete ao vivo (ponte MCP) segue o Delete nativo: par A/V + transição órfã ──
console.log("\n6. Testando nle_live_edit_cut delete: par A/V do link_id e transição órfã no vizinho...");
{
    const mockWin = {};
    const restoreWin = setGlobalProp("window", mockWin);
    const restoreDoc = setGlobalProp("document", undefined);
    const restoreNav = setGlobalProp("navigator", undefined);

    const { STATE } = await import("../src/ui/js/state.js");
    const { SEQUENCE_MANAGER, TIMELINE_STATE } = await import("../src/ui/js/timelineState.js");
    const { executeLiveMcpCommand } = webmcp;

    try {
        SEQUENCE_MANAGER.resetToSingleSequence({
            id: "seq_live_delete",
            name: "Delete ao vivo",
            headless: false,
            isolated: true,
        });
        STATE.allVideos = [{ id: 101, title: "Entrevista", duration: 15, fps: 24, has_audio: true, rotation: 0 }];
        const trOut = { type: "crossfade", side: "out", transitionId: "tr_ab", duration_s: 0.5 };
        const trIn = { type: "crossfade", side: "in", transitionId: "tr_ab", duration_s: 0.5 };
        STATE.activeTimelineCuts = [
            { id: "clip_a", track: "V1", type: "video", video_id: 101, inFrame: 0, outFrame: 48, timelineStartFrame: 0, link_id: "lnk_a", effects: [trOut] },
            { id: "clip_a_aud", track: "A1", type: "audio", video_id: 101, inFrame: 0, outFrame: 48, timelineStartFrame: 0, link_id: "lnk_a" },
            { id: "clip_b", track: "V1", type: "video", video_id: 101, inFrame: 48, outFrame: 96, timelineStartFrame: 48, effects: [trIn] },
        ];
        TIMELINE_STATE.transitions = [
            { id: "tr_ab", type: "cross_dissolve", track: "V1", cutFrame: 48, clipAId: "clip_a", clipBId: "clip_b", durationFrames: 12 },
        ];
        Object.assign(mockWin, { TIMELINE_STATE, SEQUENCE_MANAGER, STATE });

        const res = await executeLiveMcpCommand("nle_live_edit_cut", { action: "delete", clip_id: "clip_a" });
        assert.equal(res.ok, true, `delete deve ter sucesso: ${JSON.stringify(res)}`);

        const ids = TIMELINE_STATE._getCuts().map(c => c.id).sort();
        assert.deepEqual(ids, ["clip_b"], "Apagar o vídeo leva junto o áudio do mesmo link_id");
        assert.equal(TIMELINE_STATE.transitions.length, 0, "Transição tr_ab órfã deve sair da lista");
        const b = TIMELINE_STATE._getCuts().find(c => c.id === "clip_b");
        assert.ok(!(b.effects || []).some(e => e.transitionId === "tr_ab"), "Face 'in' de tr_ab não pode sobrar no clipe B");

        const missing = await executeLiveMcpCommand("nle_live_edit_cut", { action: "delete", clip_id: "nao_existe" });
        assert.equal(missing.ok, false, "Apagar clipe inexistente deve falhar explicitamente");
    } finally {
        disposeWebMCP();
        restoreNav();
        restoreDoc();
        restoreWin();
    }
    ok("Delete ao vivo remove par A/V e limpa a transição órfã (paridade com o Delete nativo)");
}

console.log(`\n🎉 AUTOTESTE ESTÁGIO 3A-web CONCLUÍDO COM SUCESSO (${testCount}/${testCount} baterias)!`);
