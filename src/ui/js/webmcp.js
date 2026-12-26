// src/ui/js/webmcp.js
// Integração client-side WebMCP (`3A-web`) com detecção progressiva e leitura estruturada do editor.
import { listarAvisos } from "./avisosSequencia.js";
import { framesToTimecode } from "./timelineState.js";

/**
 * Especificações canônicas das 6 ferramentas WebMCP em paridade exata com
 * `src/tools/webmcp_schemas.py::export_webmcp_tool_specs()`.
 */
export const WEBMCP_TOOL_SPECS = [
    {
        name: "get_live_player_state",
        description:
            "Retorna em JSON compacto o estado ao vivo do player Program (playhead, sequência ativa e camadas visíveis de vídeo/foto/matte/ajuste/título) sem scraping de DOM.",
        annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
        },
        inputSchema: {
            additionalProperties: false,
            properties: {
                include_audio_tracks: {
                    default: false,
                    description: "Se verdadeiro, inclui resumo dos canais/ganhos de áudio no ar.",
                    title: "Include Audio Tracks",
                    type: "boolean",
                },
                include_dom_rect: {
                    default: true,
                    description: "Se verdadeiro, inclui dimensões atuais do palco Program.",
                    title: "Include Dom Rect",
                    type: "boolean",
                },
            },
            type: "object",
        },
    },
    {
        name: "get_vram_cache_stats",
        description:
            "Inspeciona estatísticas somente-leitura do RenderCacheManager (frames em cache, snapshots e contagem de ImageBitmaps) sem invalidar ou fechar texturas.",
        annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
        },
        inputSchema: {
            additionalProperties: false,
            properties: {
                include_tokens: {
                    default: false,
                    description: "Se verdadeiro, lista os IDs/tokens dos snapshots históricos de cache.",
                    title: "Include Tokens",
                    type: "boolean",
                },
            },
            type: "object",
        },
    },
    {
        name: "get_active_selection",
        description:
            "Retorna seleção ativa na timeline (clipe, seleção múltipla, gap, transição, marcadores e resumo de efeitos no Inspector).",
        annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
        },
        inputSchema: {
            additionalProperties: false,
            properties: {
                include_effects: {
                    default: true,
                    description: "Se verdadeiro, inclui os efeitos do clipe selecionado.",
                    title: "Include Effects",
                    type: "boolean",
                },
            },
            type: "object",
        },
    },
    {
        name: "list_sequence_tabs",
        description:
            "Lista todas as sequências/abas e clones fantasmas gerenciados pelo SEQUENCE_MANAGER.",
        annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
        },
        inputSchema: {
            additionalProperties: false,
            properties: {
                include_ghosts: {
                    default: true,
                    description: "Se verdadeiro, inclui sequências fantasmas/clones na listagem.",
                    title: "Include Ghosts",
                    type: "boolean",
                },
            },
            type: "object",
        },
    },
    {
        name: "get_sequence_index_alerts",
        description:
            "Lista os possíveis problemas da sequência aberta (filtro 'Para conferir' do Índice): imagem parada na fusão, vão que sobrou porque uma pista segurou e fusão encurtada. Só lê: quem marca como visto é a pessoa.",
        annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
        },
        inputSchema: {
            additionalProperties: false,
            properties: {
                include_seen: {
                    default: false,
                    description: "Se verdadeiro, inclui os itens que a pessoa já marcou como vistos.",
                    title: "Include Seen",
                    type: "boolean",
                },
            },
            type: "object",
        },
    },
    {
        name: "prepare_manual_test_scene",
        description:
            "Pré-arma deterministicamente sequência, aba, painéis, seleção e playhead na UI para captura de evidência ou teste manual. Nunca substitui aprovação humana.",
        annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
        },
        inputSchema: {
            additionalProperties: false,
            properties: {
                sequence_id: {
                    type: "string",
                    description: "ID da sequência/aba a ativar antes do posicionamento.",
                    title: "Sequence Id",
                },
                playhead_frame: {
                    minimum: 0,
                    type: "integer",
                    description: "Quadro exato onde posicionar a agulha (tem prioridade sobre playhead_seconds).",
                    title: "Playhead Frame",
                },
                playhead_seconds: {
                    minimum: 0.0,
                    type: "number",
                    description: "Posição em segundos para converter para frame quando playhead_frame omitido.",
                    title: "Playhead Seconds",
                },
                select_clip_id: {
                    type: "string",
                    description: "ID do clipe a selecionar na timeline e abrir no Inspector.",
                    title: "Select Clip Id",
                },
                open_tab: {
                    type: "string",
                    description: "Nome/ID da aba lateral a focar (ex: 'library', 'search', 'index', 'chat', 'inspector').",
                    title: "Open Tab",
                },
                expand_inspector: {
                    default: false,
                    description: "Expande o painel Inspetor se recolhido.",
                    title: "Expand Inspector",
                    type: "boolean",
                },
                expand_left_panel: {
                    default: false,
                    description: "Expande o painel esquerdo se recolhido.",
                    title: "Expand Left Panel",
                    type: "boolean",
                },
                expand_right_panel: {
                    default: false,
                    description: "Expande o painel direito se recolhido.",
                    title: "Expand Right Panel",
                    type: "boolean",
                },
                preview_zoom: {
                    anyOf: [
                        { type: "number" },
                        { type: "string" },
                    ],
                    default: null,
                    description: "Zoom opcional do Program ('fit' ou fator numérico como 1.0, 2.0).",
                    title: "Preview Zoom",
                },
                wait_media_ready_ms: {
                    default: 1500,
                    description: "Tempo máximo em ms aguardando decodificadores <video> saírem de seeking.",
                    maximum: 10000,
                    minimum: 0,
                    type: "integer",
                    title: "Wait Media Ready Ms",
                },
            },
            type: "object",
        },
    },
];

let _activeController = null;
let _activeContextOwner = null;
let _activeMode = "none";
let _registeredTools = [];
let _uiBridgeController = null;
let _hudFadeTimer = null;

function _getWin() {
    if (typeof window !== "undefined") return window;
    if (typeof globalThis !== "undefined" && globalThis.window) return globalThis.window;
    return null;
}

function _getDoc() {
    if (typeof document !== "undefined") return document;
    const win = _getWin();
    if (win?.document) return win.document;
    if (typeof globalThis !== "undefined" && globalThis.document) return globalThis.document;
    return null;
}

function _getNav() {
    if (typeof navigator !== "undefined") return navigator;
    const win = _getWin();
    if (win?.navigator) return win.navigator;
    if (typeof globalThis !== "undefined" && globalThis.navigator) return globalThis.navigator;
    return null;
}

function _getEditorGlobal(key) {
    const win = _getWin();
    if (win && win[key] !== undefined && win[key] !== null) return win[key];
    if (typeof globalThis !== "undefined" && globalThis[key] !== undefined && globalThis[key] !== null) {
        return globalThis[key];
    }
    return null;
}

function _getComputedStyleSafe(el) {
    const win = _getWin();
    if (!win || typeof win.getComputedStyle !== "function" || !el) return null;
    try {
        return win.getComputedStyle(el);
    } catch {
        return null;
    }
}

function _isElementVisible(el) {
    if (!el) return false;
    if (el.style?.display === "none") return false;
    const cs = _getComputedStyleSafe(el);
    if (cs && cs.display === "none") return false;
    return true;
}

function _readStyleProp(el, prop, fallbackProp = null) {
    const inlineVal = el?.style?.[prop];
    if (inlineVal !== undefined && inlineVal !== null && inlineVal !== "") return String(inlineVal);
    if (fallbackProp) {
        const fbInline = el?.style?.[fallbackProp];
        if (fbInline !== undefined && fbInline !== null && fbInline !== "") return String(fbInline);
    }
    const cs = _getComputedStyleSafe(el);
    if (cs) {
        const compVal = cs[prop] ?? (fallbackProp ? cs[fallbackProp] : "");
        if (compVal !== undefined && compVal !== null && compVal !== "") return String(compVal);
    }
    return "";
}

function _getVideoPoolElements(programPlayer, doc) {
    if (programPlayer && typeof programPlayer._videoPool === "function") {
        try {
            const pool = programPlayer._videoPool();
            if (Array.isArray(pool) && pool.length > 0) return pool.filter(Boolean);
        } catch {
            // Fallback para lookup direto no document
        }
    }
    if (!doc || typeof doc.getElementById !== "function") return [];
    const ids = ["program-video-a", "program-video-b", "program-video-c", "program-video-d"];
    return ids.map(id => doc.getElementById(id)).filter(Boolean);
}

function _collectAdjustmentElements(programPlayer, doc) {
    if (!doc || typeof doc.getElementById !== "function") return [];
    const base = doc.getElementById("program-player-adjustment");
    if (!base) return [];
    const els = [base];
    const maxExtra = Math.max(Number(programPlayer?._adjustmentElsCriados) || 1, 8);
    for (let n = 2; n <= maxExtra; n++) {
        const extra = doc.getElementById(`program-player-adjustment-${n}`);
        if (!extra) {
            if (n > (Number(programPlayer?._adjustmentElsCriados) || 1)) break;
            continue;
        }
        els.push(extra);
    }
    return els;
}

function _wrapEnvelope(payload, isError = false) {
    return {
        content: [{ type: "text", text: JSON.stringify(payload) }],
        structuredContent: payload,
        isError: Boolean(isError),
    };
}

function _runGetLivePlayerState(args = {}) {
    const includeAudioTracks = Boolean(args?.include_audio_tracks);
    const includeDomRect = args?.include_dom_rect !== undefined ? Boolean(args.include_dom_rect) : true;

    const doc = _getDoc();
    const ts = _getEditorGlobal("TIMELINE_STATE");
    const seqMgr = _getEditorGlobal("SEQUENCE_MANAGER");
    const rcm = _getEditorGlobal("RENDER_CACHE_MANAGER");
    const player = _getEditorGlobal("player");
    const programPlayer = player?.programPlayer || null;

    const activeSeq = typeof seqMgr?.getActiveSequence === "function" ? seqMgr.getActiveSequence() : null;
    const playheadFrame = typeof ts?.playheadFrame === "number" ? ts.playheadFrame : (activeSeq?.playheadFrame ?? 0);
    const fps = typeof ts?.fps === "number" ? ts.fps : (activeSeq?.fps ?? 24);
    const previewZoom = ts?.previewZoom ?? activeSeq?.previewZoom ?? "fit";
    const width = typeof ts?.width === "number" ? ts.width : (activeSeq?.width ?? null);
    const height = typeof ts?.height === "number" ? ts.height : (activeSeq?.height ?? null);

    const videoLayers = _getVideoPoolElements(programPlayer, doc)
        .filter(_isElementVisible)
        .map(el => ({
            id: el.id || null,
            activeClipId: el.dataset?.activeClipId || null,
            currentTime: Number.isFinite(el.currentTime) ? el.currentTime : null,
            readyState: typeof el.readyState === "number" ? el.readyState : null,
            paused: typeof el.paused === "boolean" ? el.paused : null,
            seeking: typeof el.seeking === "boolean" ? el.seeking : null,
            pendingSeekTarget: el._pendingSeekTarget ?? null,
            zIndex: _readStyleProp(el, "zIndex"),
            opacity: _readStyleProp(el, "opacity"),
            clipPath: _readStyleProp(el, "clipPath"),
            filter: _readStyleProp(el, "filter"),
        }));

    const photoIds = ["program-player-photo", "program-player-photo-b"];
    const photoLayers = (doc && typeof doc.getElementById === "function")
        ? photoIds
            .map(id => doc.getElementById(id))
            .filter(_isElementVisible)
            .map(el => ({
                id: el.id || null,
                activeClipId: el.dataset?.activeClipId || null,
                zIndex: _readStyleProp(el, "zIndex"),
                opacity: _readStyleProp(el, "opacity"),
                clipPath: _readStyleProp(el, "clipPath"),
                filter: _readStyleProp(el, "filter"),
                mixBlendMode: _readStyleProp(el, "mixBlendMode"),
            }))
        : [];

    const matteIds = ["program-player-matte", "program-player-matte-b"];
    const matteLayers = (doc && typeof doc.getElementById === "function")
        ? matteIds
            .map(id => doc.getElementById(id))
            .filter(_isElementVisible)
            .map(el => ({
                id: el.id || null,
                activeClipId: el.dataset?.activeClipId || null,
                backgroundColor: _readStyleProp(el, "backgroundColor"),
                zIndex: _readStyleProp(el, "zIndex"),
                opacity: _readStyleProp(el, "opacity"),
                clipPath: _readStyleProp(el, "clipPath"),
                filter: _readStyleProp(el, "filter"),
                mixBlendMode: _readStyleProp(el, "mixBlendMode"),
            }))
        : [];

    const adjustmentLayers = _collectAdjustmentElements(programPlayer, doc)
        .filter(_isElementVisible)
        .map(el => ({
            id: el.id || null,
            activeClipId: el.dataset?.activeClipId || null,
            zIndex: _readStyleProp(el, "zIndex"),
            opacity: _readStyleProp(el, "opacity"),
            clipPath: _readStyleProp(el, "clipPath"),
            backdropFilter: _readStyleProp(el, "backdropFilter", "webkitBackdropFilter"),
            mixBlendMode: _readStyleProp(el, "mixBlendMode"),
        }));

    const payload = {
        available: Boolean(ts || activeSeq || programPlayer),
        playheadFrame,
        fps,
        previewZoom,
        width,
        height,
        isPlaying: Boolean(programPlayer?.isPlaying),
        renderCacheHit: Boolean(typeof rcm?.hasFrame === "function" && rcm.hasFrame(playheadFrame)),
        activeSequence: activeSeq
            ? {
                id: activeSeq.id,
                name: activeSeq.name,
                kind: activeSeq.kind ?? "edit",
                revision: activeSeq.revision ?? null,
            }
            : null,
        videoLayers,
        photoLayers,
        matteLayers,
        adjustmentLayers,
    };

    if (includeDomRect) {
        let domRect = null;
        if (doc && typeof doc.getElementById === "function") {
            const targetEl = doc.getElementById("program-player-panel") || doc.getElementById("program-video-wrapper");
            if (targetEl && typeof targetEl.getBoundingClientRect === "function") {
                const r = targetEl.getBoundingClientRect();
                if (r) {
                    domRect = {
                        elementId: targetEl.id || null,
                        x: r.x ?? r.left ?? 0,
                        y: r.y ?? r.top ?? 0,
                        width: r.width ?? 0,
                        height: r.height ?? 0,
                        top: r.top ?? 0,
                        right: r.right ?? 0,
                        bottom: r.bottom ?? 0,
                        left: r.left ?? 0,
                    };
                }
            }
        }
        payload.domRect = domRect;
    }

    if (includeAudioTracks) {
        const rawTracks = typeof ts?.getAudioTracks === "function"
            ? ts.getAudioTracks()
            : (Array.isArray(ts?.tracks) ? ts.tracks.filter(t => t?.kind === "audio") : []);
        payload.audioTracks = rawTracks.map(t => ({
            id: t.id,
            name: t.name ?? t.id,
            muted: Boolean(t.muted),
            solo: Boolean(t.solo),
            locked: Boolean(t.locked),
            volume: t.volume ?? 1,
            pan: t.pan ?? 0,
        }));
    }

    return payload;
}

function _runGetVramCacheStats(args = {}) {
    const includeTokens = Boolean(args?.include_tokens);
    const rcm = _getEditorGlobal("RENDER_CACHE_MANAGER");

    if (!rcm) {
        const empty = {
            available: false,
            cachedFramesCount: 0,
            snapshotsCount: 0,
            currentToken: null,
            isRendering: false,
            dirty: false,
            bitmapsCount: 0,
        };
        if (includeTokens) empty.tokens = [];
        return empty;
    }

    const frames = rcm._frames;
    const snapshots = rcm._snapshots;
    let bitmapsCount = 0;
    if (frames && typeof frames.values === "function") {
        for (const val of frames.values()) {
            if (val && typeof val.close === "function") {
                bitmapsCount += 1;
            }
        }
    }

    const payload = {
        available: true,
        activeSequenceId: typeof rcm.getActiveSequenceId === "function" ? rcm.getActiveSequenceId() : null,
        bucketsCount: typeof rcm.getBucketCount === "function" ? rcm.getBucketCount() : 1,
        cachedFramesCount: frames && typeof frames.size === "number" ? frames.size : 0,
        snapshotsCount: snapshots && typeof snapshots.size === "number" ? snapshots.size : 0,
        currentToken: rcm._currentToken ?? null,
        isRendering: Boolean(rcm._isRendering),
        dirty: Boolean(rcm._dirty),
        bitmapsCount,
    };

    if (includeTokens) {
        payload.tokens = snapshots && typeof snapshots.keys === "function"
            ? Array.from(snapshots.keys())
            : [];
    }

    return payload;
}

function _runGetActiveSelection(args = {}) {
    const includeEffects = args?.include_effects !== undefined ? Boolean(args.include_effects) : true;
    const seqMgr = _getEditorGlobal("SEQUENCE_MANAGER");
    const ts = _getEditorGlobal("TIMELINE_STATE") || seqMgr?.getActiveSequence?.() || null;

    const activeSequenceId = typeof seqMgr?.getActiveSequenceId === "function"
        ? seqMgr.getActiveSequenceId()
        : (ts?.id ?? null);

    const selectedClipId = ts?.selectedClipId ?? null;
    const selectedClipIds = ts?.selectedClipIds ? Array.from(ts.selectedClipIds) : [];
    const selectedGap = ts?.selectedGap ?? null;
    const selectedMarkerIds = ts?.selectedMarkerIds ? Array.from(ts.selectedMarkerIds) : [];

    let selectedTransition = null;
    if (ts?.selectedTransition !== undefined && ts.selectedTransition !== null) {
        selectedTransition = ts.selectedTransition;
    } else if (ts?.selectedTransitionId) {
        const found = Array.isArray(ts.transitions)
            ? ts.transitions.find(t => String(t?.id) === String(ts.selectedTransitionId))
            : null;
        selectedTransition = found || { id: ts.selectedTransitionId };
    }

    let selectedClip = null;
    if (selectedClipId && Array.isArray(ts?.cuts)) {
        const clip = ts.cuts.find(c => String(c?.id) === String(selectedClipId));
        if (clip) {
            selectedClip = {
                id: clip.id,
                track: clip.track ?? null,
                type: clip.type ?? clip.kind ?? null,
                video_id: clip.video_id ?? null,
                photo_id: clip.photo_id ?? null,
                inFrame: clip.inFrame ?? null,
                outFrame: clip.outFrame ?? null,
                timelineStartFrame: clip.timelineStartFrame ?? null,
            };
            if (includeEffects) {
                selectedClip.effects = Array.isArray(clip.effects) ? clip.effects : [];
            }
        }
    }

    return {
        activeSequenceId,
        selectedClipId,
        selectedClipIds,
        selectedGap,
        selectedTransition,
        selectedMarkerIds,
        selectedClip,
    };
}

function _runGetSequenceIndexAlerts(args = {}) {
    const seqMgr = _getEditorGlobal("SEQUENCE_MANAGER");
    const ts = _getEditorGlobal("TIMELINE_STATE") || seqMgr?.getActiveSequence?.() || null;
    const fps = Number(ts?.fps) || 24;
    const todos = listarAvisos(ts);
    const itens = todos.filter(i => !i.visto || Boolean(args?.include_seen)).map(i => ({
        id: i.chave,
        tipo: i.tipo,
        origem: i.origem,
        titulo: i.titulo,
        frase: i.frase,
        pista: i.pista,
        inicio: i.inicio,
        fim: i.fim,
        tc: framesToTimecode(i.inicio, fps),
        quadros: i.quadros,
        ...(i.seguraram ? { pistas_que_seguraram: i.seguraram } : {}),
        quando: i.quando ?? null,
        visto: i.visto,
    }));
    const vistos = todos.filter(i => i.visto).length;
    return {
        sequenceId: ts?.id ?? null,
        sequenceName: ts?.name ?? null,
        fps,
        pendentes: todos.length - vistos,
        vistos,
        itens,
    };
}

function _runListSequenceTabs(args = {}) {
    const includeGhosts = args?.include_ghosts !== undefined ? Boolean(args.include_ghosts) : true;
    const seqMgr = _getEditorGlobal("SEQUENCE_MANAGER");
    const activeSequenceId = typeof seqMgr?.getActiveSequenceId === "function"
        ? seqMgr.getActiveSequenceId()
        : null;

    const rawList = typeof seqMgr?.listSequences === "function" ? seqMgr.listSequences() : [];
    const filtered = includeGhosts ? rawList : rawList.filter(seq => seq?.kind !== "ghost" && seq?.kind !== "ai_clone");

    const sequences = filtered.map(seq => ({
        id: seq.id,
        dbId: seq.dbId ?? null,
        name: seq.name,
        kind: seq.kind ?? "edit",
        isActive: seq.id === activeSequenceId,
        isDirty: Boolean(seq.isDirty),
        tabOrder: seq.tabOrder ?? 0,
        baseSequenceId: seq.baseSequenceId ?? null,
        parentTimelineDbId: seq.parentTimelineDbId ?? null,
        clipsCount: Array.isArray(seq.cuts) ? seq.cuts.length : 0,
        tracksCount: Array.isArray(seq.tracks) ? seq.tracks.length : 0,
        fps: seq.fps ?? null,
        width: seq.width ?? null,
        height: seq.height ?? null,
        revision: seq.revision ?? null,
    }));

    return {
        activeSequenceId,
        count: sequences.length,
        sequences,
    };
}

async function _waitForMediaAndPaint(programPlayer, doc, win, waitMs) {
    const maxMs = Math.max(0, Math.min(10000, Number(waitMs) || 0));
    if (maxMs <= 0 || !doc || !win || typeof win.requestAnimationFrame !== "function") {
        return { waited: false, mediaReady: true };
    }

    const deadline = Date.now() + maxMs;
    const isPoolReady = () => {
        const visibleVideos = _getVideoPoolElements(programPlayer, doc).filter(_isElementVisible);
        return visibleVideos.every(el => {
            const ready = typeof el.readyState === "number" ? el.readyState >= 2 : true;
            const notSeeking = !el.seeking && (el._pendingSeekTarget === null || el._pendingSeekTarget === undefined);
            return ready && notSeeking;
        });
    };

    while (!isPoolReady() && Date.now() < deadline) {
        const stepMs = Math.min(25, Math.max(1, deadline - Date.now()));
        await new Promise(resolve => setTimeout(resolve, stepMs));
    }

    const mediaReady = isPoolReady();
    const waitOneRaf = () => new Promise(resolve => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
            resolve();
            return;
        }
        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                resolve();
            }
        }, Math.max(1, remaining));
        win.requestAnimationFrame(() => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolve();
            }
        });
    });

    await waitOneRaf();
    await waitOneRaf();

    return { waited: true, mediaReady };
}

async function _runPrepareManualTestScene(args = {}) {
    const win = _getWin();
    const doc = _getDoc();
    const seqMgr = _getEditorGlobal("SEQUENCE_MANAGER");
    const ts = _getEditorGlobal("TIMELINE_STATE");
    const player = _getEditorGlobal("player");
    const programPlayer = player?.programPlayer || null;
    const stateBus = _getEditorGlobal("STATE");

    const applied = {};

    if (args?.sequence_id !== undefined && args.sequence_id !== null && typeof seqMgr?.setActiveSequence === "function") {
        const switched = seqMgr.setActiveSequence(args.sequence_id);
        applied.sequence_id = switched ? switched.id : null;
    }

    if (args?.open_tab) {
        let opened = false;
        if (doc && typeof doc.getElementById === "function") {
            const btn = doc.getElementById(`btn-tab-${args.open_tab}`);
            if (btn && typeof btn.click === "function") {
                btn.click();
                opened = true;
            }
        }
        if (typeof win?.tabPanels?.focus === "function") {
            win.tabPanels.focus(args.open_tab);
            opened = true;
        }
        if (opened) {
            applied.open_tab = args.open_tab;
        }
    }

    if (args?.expand_inspector && typeof win?.expandInspectorPanel === "function") {
        win.expandInspectorPanel();
        applied.expand_inspector = true;
    }
    if (args?.expand_left_panel && typeof win?.expandLeftPanel === "function") {
        win.expandLeftPanel();
        applied.expand_left_panel = true;
    }
    if (args?.expand_right_panel && typeof win?.expandRightPanel === "function") {
        win.expandRightPanel();
        applied.expand_right_panel = true;
    }

    const activeTs = _getEditorGlobal("TIMELINE_STATE") || seqMgr?.getActiveSequence?.() || ts;

    if (args?.preview_zoom !== undefined && args.preview_zoom !== null && activeTs) {
        if (typeof activeTs.setPreviewZoom === "function") {
            activeTs.setPreviewZoom(args.preview_zoom);
        } else {
            activeTs.previewZoom = args.preview_zoom;
            if (typeof stateBus?.emit === "function") {
                stateBus.emit("previewZoomChanged", args.preview_zoom);
            }
        }
        applied.preview_zoom = args.preview_zoom;
    }

    let targetFrame = null;
    if (typeof args?.playhead_frame === "number" && Number.isFinite(args.playhead_frame)) {
        targetFrame = Math.max(0, Math.round(args.playhead_frame));
    } else if (typeof args?.playhead_seconds === "number" && Number.isFinite(args.playhead_seconds)) {
        const fpsVal = typeof activeTs?.fps === "number" && activeTs.fps > 0 ? activeTs.fps : 24;
        targetFrame = Math.max(0, Math.round(args.playhead_seconds * fpsVal));
    }

    // Posiciona o playhead ANTES de selectClip para que selectionFollowsPlayhead não sobrescreva select_clip_id explícito
    if (targetFrame !== null) {
        if (typeof activeTs?.setPlayheadFrame === "function") {
            activeTs.setPlayheadFrame(targetFrame);
        } else if (activeTs) {
            activeTs.playheadFrame = targetFrame;
        }
        applied.playhead_frame = targetFrame;
    }

    if (args?.select_clip_id !== undefined && args.select_clip_id !== null && typeof activeTs?.selectClip === "function") {
        applied.select_clip_id = activeTs.selectClip(args.select_clip_id);
        if (typeof win?.timelineInteraction?.refreshClipInspector === "function") {
            win.timelineInteraction.refreshClipInspector();
        }
    }

    if (targetFrame !== null) {
        if (typeof programPlayer?.syncVideoToPlayhead === "function") {
            programPlayer.syncVideoToPlayhead();
        } else if (typeof player?.syncVideoToPlayhead === "function") {
            player.syncVideoToPlayhead();
        }
        if (typeof programPlayer?.updateProgramView === "function") {
            programPlayer.updateProgramView();
        } else if (typeof player?.updateProgramView === "function") {
            player.updateProgramView();
        }
    }

    const waitMs = args?.wait_media_ready_ms !== undefined ? args.wait_media_ready_ms : 1500;
    const waitResult = await _waitForMediaAndPaint(programPlayer, doc, win, waitMs);
    if (waitResult.waited) {
        applied.mediaReady = waitResult.mediaReady;
    }

    return {
        ok: true,
        humanApprovalRequired: true,
        note: "Cena pré-armada na aba; aprovação humana obrigatória antes de qualquer aprovação de entrega.",
        applied,
        playerState: _runGetLivePlayerState({ include_audio_tracks: false, include_dom_rect: true }),
        selection: _runGetActiveSelection({ include_effects: true }),
    };
}

/**
 * Executa uma das 6 ferramentas WebMCP e devolve sempre o envelope padrão MCP.
 */
export async function executeWebMCPTool(name, args = {}) {
    const safeArgs = args && typeof args === "object" ? args : {};
    try {
        switch (name) {
            case "get_live_player_state":
                return _wrapEnvelope(_runGetLivePlayerState(safeArgs), false);
            case "get_vram_cache_stats":
                return _wrapEnvelope(_runGetVramCacheStats(safeArgs), false);
            case "get_active_selection":
                return _wrapEnvelope(_runGetActiveSelection(safeArgs), false);
            case "list_sequence_tabs":
                return _wrapEnvelope(_runListSequenceTabs(safeArgs), false);
            case "get_sequence_index_alerts":
                return _wrapEnvelope(_runGetSequenceIndexAlerts(safeArgs), false);
            case "prepare_manual_test_scene":
                return _wrapEnvelope(await _runPrepareManualTestScene(safeArgs), false);
            default:
                return _wrapEnvelope(
                    { ok: false, error: `Unknown WebMCP tool: ${String(name)}` },
                    true
                );
        }
    } catch (err) {
        return _wrapEnvelope(
            { ok: false, error: err?.message || String(err) },
            true
        );
    }
}

function _buildToolDescriptors() {
    return WEBMCP_TOOL_SPECS.map(spec => ({
        name: spec.name,
        description: spec.description,
        annotations: { ...spec.annotations },
        inputSchema: spec.inputSchema,
        execute: (args) => executeWebMCPTool(spec.name, args),
    }));
}

function _publishWindowBridge(mode, registeredTools, ready) {
    const win = _getWin();
    if (!win) return;
    win.CAPIAU_WEBMCP = {
        ready: Boolean(ready),
        mode,
        registeredTools: [...registeredTools],
        specs: WEBMCP_TOOL_SPECS,
        execute: executeWebMCPTool,
        executeLiveMcpCommand,
        syncSchemasFromBackend,
        dispose: disposeWebMCP,
    };
}

function _ensureHudElement(doc) {
    if (!doc || typeof doc.getElementById !== "function" || typeof doc.createElement !== "function") return null;
    let hud = doc.getElementById("capiau-mcp-live-hud");
    if (!hud && doc.body) {
        hud = doc.createElement("div");
        hud.id = "capiau-mcp-live-hud";
        hud.style.cssText = [
            "position:fixed",
            "top:48px",
            "left:50%",
            "transform:translateX(-50%)",
            "z-index:99999",
            "pointer-events:none",
            "display:none",
            "align-items:center",
            "gap:10px",
            "padding:7px 14px",
            "border-radius:999px",
            "background:rgba(9, 13, 22, 0.92)",
            "border:1px solid rgba(6, 182, 212, 0.65)",
            "box-shadow:0 8px 28px rgba(0, 0, 0, 0.55)",
            "color:#e2e8f0",
            "font:600 12px/1.2 system-ui,-apple-system,sans-serif",
            "letter-spacing:0.2px",
            "backdrop-filter:blur(8px)",
            "transition:opacity 0.2s ease",
        ].join(";");
        doc.body.appendChild(hud);
    }
    return hud;
}

function _showLiveHud(toolName, label) {
    const doc = _getDoc();
    const hud = _ensureHudElement(doc);
    if (!hud) return;
    if (_hudFadeTimer) {
        clearTimeout(_hudFadeTimer);
        _hudFadeTimer = null;
    }
    hud.innerHTML = "";
    const dot = doc.createElement("span");
    dot.style.cssText = "width:8px;height:8px;border-radius:50%;background:#10b981;box-shadow:0 0 8px #10b981;flex-shrink:0;";
    const badge = doc.createElement("span");
    badge.style.cssText = "color:#22d3ee;font-family:monospace;font-size:11px;";
    badge.textContent = `MCP · ${toolName}`;
    const desc = doc.createElement("span");
    desc.style.cssText = "color:#f8fafc;max-width:520px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
    desc.textContent = label || "Executando na UI ao vivo";
    hud.appendChild(dot);
    hud.appendChild(badge);
    hud.appendChild(desc);
    hud.style.display = "flex";
    hud.style.opacity = "1";
    _hudFadeTimer = setTimeout(() => {
        hud.style.opacity = "0";
        setTimeout(() => {
            if (hud.style.opacity === "0") hud.style.display = "none";
        }, 250);
    }, 4500);
}

function _syncProgramAndTimeline() {
    const player = _getEditorGlobal("player");
    const programPlayer = player?.programPlayer || null;
    const panels = _getEditorGlobal("panelsManager");
    const ti = _getEditorGlobal("timelineInteraction");
    try { programPlayer?.syncVideoToPlayhead?.(); } catch {}
    try { programPlayer?.updateProgramView?.(); } catch {}
    try { panels?.timelineRenderer?.requestRedraw?.(); } catch {}
    try { ti?.refreshClipInspector?.(); } catch {}
}

function _liveStateSummary(extra = {}) {
    const seqMgr = _getEditorGlobal("SEQUENCE_MANAGER");
    const ts = _getEditorGlobal("TIMELINE_STATE");
    const state = _getEditorGlobal("STATE");
    const cuts = state?.activeTimelineCuts || ts?._getCuts?.() || [];
    const transitions = typeof ts?.getTransitions === "function" ? ts.getTransitions() : (ts?.transitions || []);
    return {
        ok: true,
        playheadFrame: ts?.playheadFrame ?? 0,
        fps: ts?.fps || 24,
        clipsCount: Array.isArray(cuts) ? cuts.length : 0,
        transitionsCount: Array.isArray(transitions) ? transitions.length : 0,
        markersCount: Array.isArray(ts?.markers) ? ts.markers.length : 0,
        activeSequenceId: seqMgr?.getActiveSequenceId?.() ?? null,
        selectedClipId: ts?.selectedClipId ?? null,
        ...extra,
    };
}

function _ensureTrack(ts, trackId) {
    if (!ts || !trackId) return;
    if (typeof ts.getTrack === "function" && ts.getTrack(trackId)) return;
    if (trackId.startsWith("V") && typeof ts.addVideoTrack === "function") {
        let safety = 6;
        while (!ts.getTrack(trackId) && safety-- > 0) {
            ts.addVideoTrack(`${trackId} Camada`);
        }
    } else if (trackId.startsWith("A") && typeof ts.addAudioTrack === "function") {
        let safety = 6;
        while (!ts.getTrack(trackId) && safety-- > 0) {
            ts.addAudioTrack(`${trackId} Áudio`);
        }
    } else if (trackId.startsWith("T") && typeof ts.addTextTrack === "function") {
        let safety = 4;
        while (!ts.getTrack(trackId) && safety-- > 0) {
            ts.addTextTrack("Títulos & GCs");
        }
    }
}

async function _execLiveEditCut(args = {}) {
    const ts = _getEditorGlobal("TIMELINE_STATE");
    const state = _getEditorGlobal("STATE");
    const hist = _getEditorGlobal("TIMELINE_HISTORY");
    if (!ts || !state) return { ok: false, error: "TIMELINE_STATE ou STATE indisponível." };
    const fps = ts.fps || 24;
    const action = args.action;

    if (action === "reset_and_seed") {
        const cuts = Array.isArray(args.cuts) ? JSON.parse(JSON.stringify(args.cuts)) : [];
        const tracksNeeded = new Set(cuts.map(c => c.track).filter(Boolean));
        tracksNeeded.forEach(tId => _ensureTrack(ts, tId));
        try { ts.transitions = []; } catch {}
        try { ts.setMarkers?.([]); } catch {}
        try { ts.setGhostSuggestions?.([]); } catch {}
        try { ts.selectClip?.(null); } catch {}
        state.activeTimelineCuts = cuts;
        if (typeof ts.setPlayheadFrame === "function") ts.setPlayheadFrame(0);
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, seeded: cuts.length });
    }

    if (action === "insert") {
        const trackId = args.track || "V1";
        _ensureTrack(ts, trackId);
        const videoId = Number(args.video_id);
        const inS = Number(args.in_s ?? 0);
        const outS = Number(args.out_s ?? (inS + 4.0));
        const tlStart = args.timeline_start !== undefined && args.timeline_start !== null
            ? Number(args.timeline_start)
            : (ts.playheadFrame || 0) / fps;
        const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
        const newClipId = args.clip_id || `cut_mcp_${stamp}`;
        const linkId = trackId === "V1" ? `lnk_mcp_${stamp}` : null;
        const isAudio = typeof ts.trackKindOf === "function" && ts.trackKindOf(trackId) === "audio";
        const runMut = () => {
            const list = JSON.parse(JSON.stringify(state.activeTimelineCuts || []));
            list.push({
                id: newClipId,
                type: isAudio ? "audio" : "video",
                video_id: videoId,
                in: inS,
                out: outS,
                timeline_start: tlStart,
                timelineStartFrame: Math.round(tlStart * fps),
                inFrame: Math.round(inS * fps),
                outFrame: Math.round(outS * fps),
                track: trackId,
                link_id: linkId,
                effects: [],
            });
            if (linkId && typeof ts.pairedAudioTrackId === "function") {
                const aTrack = ts.pairedAudioTrackId(trackId);
                if (aTrack) {
                    _ensureTrack(ts, aTrack);
                    list.push({
                        id: `${newClipId}_a`,
                        type: "audio",
                        video_id: videoId,
                        in: inS,
                        out: outS,
                        timeline_start: tlStart,
                        timelineStartFrame: Math.round(tlStart * fps),
                        inFrame: Math.round(inS * fps),
                        outFrame: Math.round(outS * fps),
                        track: aTrack,
                        link_id: linkId,
                        effects: [],
                    });
                }
            }
            state.activeTimelineCuts = list;
        };
        if (hist?.record) hist.record(runMut); else runMut();
        try { ts.selectClip?.(newClipId); } catch {}
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, clip_id: newClipId });
    }

    if (action === "split") {
        const atFrame = args.at_s !== undefined && args.at_s !== null ? Math.round(Number(args.at_s) * fps) : ts.playheadFrame;
        const ok = ts.splitClipAtFrame?.(args.clip_id, atFrame, true);
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, split: Boolean(ok), atFrame });
    }

    if (action === "trim") {
        const clipId = args.clip_id;
        const edge = args.edge || "right";
        const deltaS = Number(args.delta_s || 0);
        const deltaF = Math.round(deltaS * fps);
        let updated = false;
        const runMut = () => {
            const list = JSON.parse(JSON.stringify(state.activeTimelineCuts || []));
            const target = list.find(c => String(c.id) === String(clipId));
            if (!target) return;
            const applyTrim = (c) => {
                if (edge === "left") {
                    c.inFrame = Math.max(0, (c.inFrame || 0) + deltaF);
                    c.in = c.inFrame / fps;
                    c.timelineStartFrame = Math.max(0, (c.timelineStartFrame || 0) + deltaF);
                    c.timeline_start = c.timelineStartFrame / fps;
                } else {
                    c.outFrame = Math.max((c.inFrame || 0) + 12, (c.outFrame || 0) + deltaF);
                    c.out = c.outFrame / fps;
                }
            };
            applyTrim(target);
            if (target.link_id) {
                list.filter(c => c.id !== target.id && c.link_id === target.link_id).forEach(applyTrim);
            }
            state.activeTimelineCuts = list;
            updated = true;
        };
        if (hist?.record) hist.record(runMut); else runMut();
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, updated, clip_id: clipId });
    }

    if (action === "move") {
        const clipId = args.clip_id;
        const toTrack = args.to_track;
        const toS = args.to_s !== undefined && args.to_s !== null ? Number(args.to_s) : null;
        if (toTrack) _ensureTrack(ts, toTrack);
        let moved = false;
        const runMut = () => {
            const list = JSON.parse(JSON.stringify(state.activeTimelineCuts || []));
            const target = list.find(c => String(c.id) === String(clipId));
            if (!target) return;
            if (toTrack) target.track = toTrack;
            if (toS !== null) {
                target.timelineStartFrame = Math.max(0, Math.round(toS * fps));
                target.timeline_start = target.timelineStartFrame / fps;
            }
            state.activeTimelineCuts = list;
            moved = true;
        };
        if (hist?.record) hist.record(runMut); else runMut();
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, moved, clip_id: clipId });
    }

    if (action === "set_av_offset") {
        const clipId = args.clip_id;
        const leadS = Number(args.audio_lead_s || 0);
        const leadF = Math.round(leadS * fps);
        let updated = false;
        const runMut = () => {
            const list = JSON.parse(JSON.stringify(state.activeTimelineCuts || []));
            const target = list.find(c => String(c.id) === String(clipId));
            if (!target) return;
            const audioCut = target.link_id
                ? list.find(c => c.id !== target.id && c.link_id === target.link_id && ts.trackKindOf?.(c.track) === "audio")
                : target;
            if (!audioCut) return;
            const maxShift = Math.min(leadF, audioCut.inFrame || 0, audioCut.timelineStartFrame || 0);
            if (leadF >= 0) {
                const effLead = maxShift > 0 ? maxShift : Math.min(leadF, audioCut.timelineStartFrame || 0);
                audioCut.timelineStartFrame = Math.max(0, (audioCut.timelineStartFrame || 0) - effLead);
                audioCut.timeline_start = audioCut.timelineStartFrame / fps;
                audioCut.inFrame = Math.max(0, (audioCut.inFrame || 0) - maxShift);
                audioCut.in = audioCut.inFrame / fps;
            } else {
                const shift = Math.abs(leadF);
                audioCut.timelineStartFrame = (audioCut.timelineStartFrame || 0) + shift;
                audioCut.timeline_start = audioCut.timelineStartFrame / fps;
                audioCut.inFrame = (audioCut.inFrame || 0) + shift;
                audioCut.in = audioCut.inFrame / fps;
            }
            state.activeTimelineCuts = list;
            updated = true;
        };
        if (hist?.record) hist.record(runMut); else runMut();
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, updated, audio_lead_s: leadS });
    }

    if (action === "color_label") {
        ts.setClipColorLabel?.([args.clip_id], args.color_label || "teal");
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, clip_id: args.clip_id, color_label: args.color_label });
    }

    if (action === "ripple_delete") {
        ts.rippleDeleteClip?.(args.clip_id);
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, clip_id: args.clip_id });
    }

    if (action === "delete") {
        // Mesmo caminho do Delete nativo (lift): leva junto o par A/V do `link_id`,
        // respeita cadeado de pista e limpa seleção. Em seguida as transições que
        // ficaram órfãs (face "in"/"out" do mesmo `transitionId` no vizinho) saem
        // pelo `validateTransitions`, que o `_setCuts` não roda fora do modo isolado.
        const clipId = args.clip_id;
        const exists = (state.activeTimelineCuts || []).some(c => String(c.id) === String(clipId));
        if (!exists) return { ok: false, action, clip_id: clipId, error: `Clipe não encontrado: ${clipId}` };
        if (typeof ts.liftDeleteClip !== "function") {
            return { ok: false, action, clip_id: clipId, error: "TIMELINE_STATE.liftDeleteClip indisponível." };
        }
        const deleted = ts.liftDeleteClip(clipId) !== false;
        if (deleted) {
            try { ts.validateTransitions?.(); } catch {}
        }
        _syncProgramAndTimeline();
        if (!deleted) {
            return { ok: false, action, clip_id: clipId, error: "Clipe em pista travada (cadeado); nada foi apagado." };
        }
        return _liveStateSummary({ action, clip_id: clipId, deleted: true });
    }

    if (action === "save_timeline") {
        const [{ CapIAuAPI }, { cortesParaSalvar }] = await Promise.all([
            import("./api.js"),
            import("./timelinePersistencia.js"),
        ]);
        const name = args.timeline_name || "Corte Ao Vivo MCP";
        const cutsToSave = cortesParaSalvar(state.activeTimelineCuts || [], fps);
        const tracks = typeof ts.serializeTracks === "function" ? ts.serializeTracks() : null;
        const resp = await CapIAuAPI.saveTimeline(
            state.currentProjectId,
            name,
            "Montagem executada ao vivo via ponte MCP",
            cutsToSave,
            tracks,
            fps,
            ts.width || 1920,
            ts.height || 1080
        );
        return _liveStateSummary({ action, saved: resp, timeline_id: resp?.id || resp?.timeline_id || null });
    }

    return { ok: false, error: `Ação desconhecida em nle_live_edit_cut: ${action}` };
}

function _execLiveSetClipEffects(args = {}) {
    const win = _getWin();
    const ts = _getEditorGlobal("TIMELINE_STATE");
    const ti = _getEditorGlobal("timelineInteraction");
    if (!ts || !ti) return { ok: false, error: "TIMELINE_STATE ou timelineInteraction indisponível." };

    const clipId = args.clip_id;
    ts.selectClip?.(clipId);
    if (args.select_and_reveal && typeof win?.expandInspectorPanel === "function") {
        win.expandInspectorPanel();
    }

    if (args.transform && typeof args.transform === "object") {
        for (const [k, v] of Object.entries(args.transform)) {
            if (k === "blend_mode" || k === "blendMode") {
                ti.setClipBlendMode?.(clipId, String(v));
            } else {
                ti.setClipTransform?.(clipId, k, Number(v));
            }
        }
    }
    if (args.color && typeof args.color === "object") {
        for (const [k, v] of Object.entries(args.color)) {
            ti.setClipColor?.(clipId, k, Number(v));
        }
    }
    if (args.crop && typeof args.crop === "object") {
        for (const [k, v] of Object.entries(args.crop)) {
            ti.setClipCrop?.(clipId, k, Number(v));
        }
    }
    if (args.fade_in && typeof args.fade_in === "object") {
        ti.setClipFade?.(
            clipId,
            "in",
            args.fade_in.duration_s !== undefined ? Number(args.fade_in.duration_s) : 0.6,
            args.fade_in.curve ?? null,
            args.fade_in.tension ?? null
        );
    }
    if (args.fade_out && typeof args.fade_out === "object") {
        ti.setClipFade?.(
            clipId,
            "out",
            args.fade_out.duration_s !== undefined ? Number(args.fade_out.duration_s) : 0.6,
            args.fade_out.curve ?? null,
            args.fade_out.tension ?? null
        );
    }
    if (args.audio && typeof args.audio === "object") {
        const a = args.audio;
        if (a.volume !== undefined) ti.setClipVolume?.(clipId, Number(a.volume));
        for (const k of ["hpf", "low", "mid", "high"]) {
            if (a[k] !== undefined) ti.setClipAudioEq?.(clipId, k, Number(a[k]));
        }
        for (const k of ["gate_db", "comp_ratio", "comp_thresh_db", "makeup_db"]) {
            if (a[k] !== undefined) ti.setClipAudioDynamics?.(clipId, k, Number(a[k]));
        }
    }

    _syncProgramAndTimeline();
    return _liveStateSummary({ clip_id: clipId });
}

function _execLiveManageTransition(args = {}) {
    const ts = _getEditorGlobal("TIMELINE_STATE");
    if (!ts) return { ok: false, error: "TIMELINE_STATE indisponível." };
    const fps = ts.fps || 24;
    const action = args.action;

    if (action === "add") {
        const res = ts.addVideoTransition?.({
            clipAId: args.clip_a_id,
            clipBId: args.clip_b_id,
            trackId: args.track,
            type: args.transition_type || "video_cross_dissolve",
            duration_s: Number(args.duration_s || 1.0),
            alignment: args.alignment || "center",
            curve: args.curve || "linear",
        });
        _syncProgramAndTimeline();
        if (!res?.transition) {
            return { ok: false, error: "Não foi possível criar transição entre os clipes informados." };
        }
        return _liveStateSummary({ action, transition: res.transition });
    }

    if (action === "update_duration") {
        const half = Math.max(1, Math.round((Number(args.duration_s || 1.0) * fps) / 2));
        const ok = ts.updateTransitionDuration?.(args.transition_id, half, half, true);
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, updated: Boolean(ok), transition_id: args.transition_id });
    }

    if (action === "remove") {
        const ok = ts.removeTransition?.(args.transition_id);
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, removed: Boolean(ok), transition_id: args.transition_id });
    }

    return { ok: false, error: `Ação de transição desconhecida: ${action}` };
}

function _execLiveInsertTitle(args = {}) {
    const engine = _getEditorGlobal("TEXT_AI_ENGINE");
    const ts = _getEditorGlobal("TIMELINE_STATE");
    const state = _getEditorGlobal("STATE");
    if (!engine || !ts || !state) return { ok: false, error: "TEXT_AI_ENGINE indisponível." };
    const fps = ts.fps || 24;
    const startFrame = args.start_s !== undefined && args.start_s !== null
        ? Math.round(Number(args.start_s) * fps)
        : (ts.playheadFrame || 0);

    const clip = engine.insertSuggestion(
        {
            presetId: args.preset_id || "gc_cinema_classic",
            title: args.title,
            subtitle: args.subtitle || "",
            startFrame,
        },
        args.track || "T1"
    );

    if (clip && args.duration_s !== undefined && args.duration_s !== null) {
        const durF = Math.max(12, Math.round(Number(args.duration_s) * fps));
        const list = (state.activeTimelineCuts || []).map(c => {
            if (String(c.id) !== String(clip.id)) return c;
            return {
                ...c,
                inFrame: 0,
                outFrame: durF,
                in: 0,
                out: durF / fps,
                duration: durF / fps,
                duration_seconds: durF / fps,
            };
        });
        state.activeTimelineCuts = list;
    }

    if (typeof ts.setPlayheadFrame === "function") {
        ts.setPlayheadFrame(startFrame + Math.round(0.6 * fps));
    }
    if (clip?.id) ts.selectClip?.(clip.id);
    _syncProgramAndTimeline();
    return _liveStateSummary({ clip_id: clip?.id || null, track: clip?.track || args.track || "T1" });
}

function _execLiveInsertGenerator(args = {}) {
    const win = _getWin();
    const ts = _getEditorGlobal("TIMELINE_STATE");
    if (!ts) return { ok: false, error: "TIMELINE_STATE indisponível." };
    const fps = ts.fps || 24;
    const trackId = args.track || "V3";
    _ensureTrack(ts, trackId);
    const startFrame = Math.round(Number(args.start_s || 0) * fps);

    let created = null;
    if (args.kind === "adjustment") {
        created = ts.addAdjustmentCut?.({
            name: args.name || "Camada de Ajuste MCP",
            durationSec: Number(args.duration_s || 4.0),
            track: trackId,
            timelineStartFrame: startFrame,
            effects: Array.isArray(args.effects) ? args.effects : [],
        });
    } else {
        created = ts.addColorMatteCut?.({
            color: args.color_hex || "#000000",
            name: args.name || `Matte (${args.color_hex || "#000000"})`,
            durationSec: Number(args.duration_s || 4.0),
            track: trackId,
            timelineStartFrame: startFrame,
            blend_mode: args.blend_mode || "normal",
        });
    }

    if (created?.id) {
        if (args.blend_mode && args.kind === "adjustment") {
            _getEditorGlobal("timelineInteraction")?.setClipBlendMode?.(created.id, args.blend_mode);
        }
        ts.selectClip?.(created.id);
        win?.expandInspectorPanel?.();
    }
    _syncProgramAndTimeline();
    return _liveStateSummary({ clip_id: created?.id || null, kind: args.kind, track: created?.track || trackId });
}

async function _execLiveTransportAndView(args = {}) {
    const win = _getWin();
    const doc = _getDoc();
    const ts = _getEditorGlobal("TIMELINE_STATE");
    const hist = _getEditorGlobal("TIMELINE_HISTORY");
    const seqMgr = _getEditorGlobal("SEQUENCE_MANAGER");
    const player = _getEditorGlobal("player");
    const programPlayer = player?.programPlayer || null;
    if (!ts) return { ok: false, error: "TIMELINE_STATE indisponível." };
    const fps = ts.fps || 24;
    const action = args.action;

    if (action === "focus_ui") {
        const state = _getEditorGlobal("STATE");
        if (args.dismiss_welcome_hub) {
            try { win?.welcomeHub?.hide?.(); } catch {}
            const overlay = doc?.getElementById?.("welcome-hub-overlay");
            if (overlay) overlay.style.display = "none";
        }
        if (args.project_id !== undefined && args.project_id !== null && state) {
            try { win?.localStorage?.setItem?.("activeProjectId", String(args.project_id)); } catch {}
            try { win?.localStorage?.setItem?.("capiau_project_explicitly_chosen", "true"); } catch {}
            if (Number(state.currentProjectId) !== Number(args.project_id)) {
                state.currentProjectId = Number(args.project_id);
            }
            const deadline = Date.now() + 6000;
            while ((!Array.isArray(state.allVideos) || state.allVideos.length === 0) && Date.now() < deadline) {
                await new Promise(r => setTimeout(r, 80));
            }
        }
        const res = await _runPrepareManualTestScene({
            playhead_frame: args.frame,
            playhead_seconds: args.seconds,
            select_clip_id: args.select_clip_id,
            open_tab: args.open_tab,
            expand_inspector: Boolean(args.expand_inspector),
            expand_right_panel: Boolean(args.expand_right_panel),
            wait_media_ready_ms: 1200,
        });
        return _liveStateSummary({ action, applied: res.applied });
    }

    if (action === "seek") {
        const targetFrame = args.frame !== undefined && args.frame !== null
            ? Math.max(0, Math.round(Number(args.frame)))
            : Math.max(0, Math.round(Number(args.seconds || 0) * fps));
        ts.setPlayheadFrame?.(targetFrame);
        _syncProgramAndTimeline();
        await _waitForMediaAndPaint(programPlayer, doc, win, 1200);
        return _liveStateSummary({ action, playheadFrame: targetFrame });
    }

    if (action === "scrub_range") {
        const fromF = Math.max(0, Math.round(Number(args.from_s ?? 0) * fps));
        const toF = Math.max(0, Math.round(Number(args.to_s ?? 2) * fps));
        const steps = Math.max(2, Number(args.steps || 20));
        const durMs = Math.max(100, Number(args.duration_ms || 1200));
        const stepDelay = Math.max(20, Math.floor(durMs / steps));
        for (let i = 0; i <= steps; i++) {
            const f = Math.round(fromF + ((toF - fromF) * i) / steps);
            ts.setPlayheadFrame?.(f);
            programPlayer?.syncVideoToPlayhead?.();
            programPlayer?.updateProgramView?.();
            _getEditorGlobal("panelsManager")?.timelineRenderer?.requestRedraw?.();
            await new Promise(r => setTimeout(r, stepDelay));
        }
        return _liveStateSummary({ action, fromF, toF });
    }

    if (action === "play_for") {
        const durMs = Math.max(200, Number(args.duration_ms || 3000));
        if (typeof programPlayer?.play === "function") {
            programPlayer.play();
        } else {
            doc?.getElementById?.("btn-play-program")?.click?.();
        }
        await new Promise(r => setTimeout(r, durMs));
        if (typeof programPlayer?.pause === "function") {
            programPlayer.pause();
        } else {
            doc?.getElementById?.("btn-pause-program")?.click?.();
        }
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, played_ms: durMs });
    }

    if (action === "pause") {
        programPlayer?.pause?.();
        _syncProgramAndTimeline();
        return _liveStateSummary({ action });
    }

    if (action === "add_marker") {
        const frame = args.frame !== undefined && args.frame !== null
            ? Math.round(Number(args.frame))
            : Math.round(Number(args.seconds ?? (ts.playheadFrame || 0) / fps) * fps);
        const marker = ts.addMarker?.({
            frame,
            label: args.marker_label || "Marcador MCP",
            color: args.marker_color || "#06b6d4",
            comment: args.marker_comment || "",
        });
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, marker });
    }

    if (action === "set_ghost_suggestions") {
        ts.setGhostSuggestions?.(Array.isArray(args.suggestions) ? args.suggestions : []);
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, suggestionsCount: (args.suggestions || []).length });
    }

    if (action === "clear_ghost_suggestions") {
        ts.setGhostSuggestions?.([]);
        _syncProgramAndTimeline();
        return _liveStateSummary({ action });
    }

    if (action === "create_ghost_clone") {
        const clone = seqMgr?.cloneSequence?.(undefined, {
            name: args.clone_name || "Clone IA — Versão Diretor",
            kind: "ghost",
        });
        if (clone?.id) seqMgr?.setActiveSequence?.(clone.id);
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, cloneId: clone?.id || null });
    }

    if (action === "switch_sequence") {
        const switched = seqMgr?.setActiveSequence?.(args.sequence_id || "seq_default");
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, activeSequenceId: switched?.id || null });
    }

    if (action === "undo") {
        const ok = hist?.undo?.();
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, undone: Boolean(ok) });
    }

    if (action === "redo") {
        const ok = hist?.redo?.();
        _syncProgramAndTimeline();
        return _liveStateSummary({ action, redone: Boolean(ok) });
    }

    return { ok: false, error: `Ação desconhecida em nle_live_transport_and_view: ${action}` };
}

/**
 * Executa localmente no navegador um comando recebido via barramento SSE MCP <-> UI.
 */
export async function executeLiveMcpCommand(toolName, args = {}) {
    _showLiveHud(toolName, args?.hud_label || args?.action || args?.kind || "");
    try {
        switch (toolName) {
            case "nle_live_edit_cut":
                return await _execLiveEditCut(args);
            case "nle_live_set_clip_effects":
                return _execLiveSetClipEffects(args);
            case "nle_live_manage_transition":
                return _execLiveManageTransition(args);
            case "nle_live_insert_title":
                return _execLiveInsertTitle(args);
            case "nle_live_insert_generator":
                return _execLiveInsertGenerator(args);
            case "nle_live_transport_and_view":
                return await _execLiveTransportAndView(args);
            default:
                return { ok: false, error: `Ferramenta ao vivo desconhecida: ${toolName}` };
        }
    } catch (err) {
        return { ok: false, tool: toolName, error: err?.message || String(err) };
    }
}

async function _resolveLocalAuthToken(forceRefresh = false) {
    try {
        const mod = await import("./api.js");
        if (mod?.CapIAuAPI && typeof mod.CapIAuAPI.getLocalToken === "function") {
            const tok = await mod.CapIAuAPI.getLocalToken(Boolean(forceRefresh));
            if (tok) return tok;
        }
    } catch {}
    try {
        const r = await fetch("/api/auth/local-token", { cache: "no-store" });
        if (r && r.ok) {
            const j = await r.json();
            if (typeof j?.token === "string" && j.token.trim()) return j.token.trim();
        }
    } catch {}
    return null;
}

async function _sendUiAck(token, reqId, result) {
    try {
        await fetch("/api/mcp/ui-ack", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ req_id: reqId, result }),
        });
    } catch {}
}

let _uiBridgeClientId = null;
let _uiBridgeFocusCleanup = null;

async function _sendUiFocus(token) {
    if (!_uiBridgeClientId || !token) return;
    try {
        const resp = await fetch("/api/mcp/ui-focus", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ client_id: _uiBridgeClientId }),
        });
        if (resp && resp.status === 401) {
            const refreshed = await _resolveLocalAuthToken(true);
            if (refreshed && refreshed !== token) {
                await fetch("/api/mcp/ui-focus", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        Authorization: `Bearer ${refreshed}`,
                    },
                    body: JSON.stringify({ client_id: _uiBridgeClientId }),
                });
            }
        }
    } catch {}
}

/**
 * A ponte entrega cada comando a UMA aba (a usada por último). Esta aba se
 * anuncia como ativa ao ganhar foco ou voltar a ficar visível.
 */
function _installUiFocusReporter(win, doc) {
    if (_uiBridgeFocusCleanup) {
        try { _uiBridgeFocusCleanup(); } catch {}
        _uiBridgeFocusCleanup = null;
    }
    if (!win?.addEventListener) return;
    const report = async () => {
        if (!_uiBridgeClientId) return;
        if (doc?.visibilityState && doc.visibilityState !== "visible") return;
        const token = await _resolveLocalAuthToken(false);
        await _sendUiFocus(token);
    };
    const onVisibility = () => { if (doc?.visibilityState === "visible") report(); };
    win.addEventListener("focus", report);
    doc?.addEventListener?.("visibilitychange", onVisibility);
    _uiBridgeFocusCleanup = () => {
        win.removeEventListener?.("focus", report);
        doc?.removeEventListener?.("visibilitychange", onVisibility);
    };
}

function _startUiBridgeStream() {
    const win = _getWin();
    const doc = _getDoc();
    const isHttpBrowser = Boolean(win?.location?.protocol?.startsWith("http") && typeof fetch === "function" && doc?.body);
    if (!isHttpBrowser) return;

    if (_uiBridgeController) {
        try { _uiBridgeController.abort(); } catch {}
    }
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    _uiBridgeController = controller;
    const signal = controller?.signal;
    _installUiFocusReporter(win, doc);

    const pump = async () => {
        while (!signal?.aborted) {
            try {
                const token = await _resolveLocalAuthToken(false);
                if (!token || signal?.aborted) {
                    await new Promise(r => setTimeout(r, 1000));
                    continue;
                }
                const resp = await fetch("/api/mcp/ui-events", {
                    method: "GET",
                    headers: {
                        Accept: "text/event-stream",
                        Authorization: `Bearer ${token}`,
                    },
                    signal,
                });
                if (resp && resp.status === 401) {
                    await _resolveLocalAuthToken(true);
                }
                if (!resp || !resp.ok || !resp.body || typeof resp.body.getReader !== "function") {
                    await new Promise(r => setTimeout(r, 1500));
                    continue;
                }
                const reader = resp.body.getReader();
                const decoder = new TextDecoder("utf-8");
                let buffer = "";
                while (!signal?.aborted) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });
                    let sepIdx;
                    while ((sepIdx = buffer.indexOf("\n\n")) !== -1) {
                        const rawEvent = buffer.slice(0, sepIdx);
                        buffer = buffer.slice(sepIdx + 2);
                        let eventName = "message";
                        const dataLines = [];
                        for (const line of rawEvent.split(/\r?\n/)) {
                            if (line.startsWith(":")) continue;
                            if (line.startsWith("event:")) eventName = line.slice(6).trim();
                            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
                        }
                        if (eventName === "hello" && dataLines.length > 0) {
                            let hello = null;
                            try { hello = JSON.parse(dataLines.join("\n")); } catch {}
                            if (hello?.client_id) {
                                _uiBridgeClientId = hello.client_id;
                                // Aba recém-conectada só toma a frente se estiver em uso.
                                const inUse = typeof doc?.hasFocus === "function"
                                    ? doc.hasFocus()
                                    : doc?.visibilityState === "visible";
                                if (inUse) await _sendUiFocus(token);
                            }
                        } else if (eventName === "mcp_command" && dataLines.length > 0) {
                            let cmd = null;
                            try { cmd = JSON.parse(dataLines.join("\n")); } catch {}
                            if (cmd && cmd.req_id && cmd.tool) {
                                const result = await executeLiveMcpCommand(cmd.tool, cmd.args || {});
                                await _sendUiAck(token, cmd.req_id, result);
                            }
                        }
                    }
                }
            } catch {
                if (signal?.aborted) break;
                await new Promise(r => setTimeout(r, 1500));
            }
        }
    };

    pump();
}

/**
 * Remove registros ativos no modelContext (via AbortController e clearContext legado).
 */
export function disposeWebMCP() {
    if (_uiBridgeController) {
        try {
            _uiBridgeController.abort();
        } catch {
            // Silencioso em ambientes sem AbortController completo
        }
        _uiBridgeController = null;
    }
    if (_uiBridgeFocusCleanup) {
        try { _uiBridgeFocusCleanup(); } catch {}
        _uiBridgeFocusCleanup = null;
    }
    _uiBridgeClientId = null;
    if (_activeController) {
        try {
            _activeController.abort();
        } catch {
            // Silencioso em ambientes sem AbortController completo
        }
        _activeController = null;
    }

    if (_activeContextOwner && typeof _activeContextOwner.clearContext === "function") {
        try {
            _activeContextOwner.clearContext();
        } catch {
            // Degradação zero-erro
        }
    }
    _activeContextOwner = null;
    _activeMode = "none";
    _registeredTools = [];
    _publishWindowBridge("none", [], false);
}

/**
 * Inicializa e registra as tools WebMCP usando detecção progressiva:
 * 1. document.modelContext.registerTool({ ... }, { signal })
 * 2. navigator.modelContext.registerTool({ ... }, { signal }?)
 * 3. navigator.modelContext.provideContext({ tools })
 * Degrada silenciosamente quando nenhuma API WebMCP estiver disponível.
 */
export function initWebMCP(options = {}) {
    void options;
    disposeWebMCP();

    const doc = _getDoc();
    const nav = _getNav();
    const descriptors = _buildToolDescriptors();

    let supported = false;
    let mode = "none";
    const registeredTools = [];

    // Prioridade 1: document.modelContext.registerTool (Chrome Dev moderna com AbortSignal)
    if (doc?.modelContext && typeof doc.modelContext.registerTool === "function") {
        try {
            const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
            for (const toolDef of descriptors) {
                const res = controller
                    ? doc.modelContext.registerTool(toolDef, { signal: controller.signal })
                    : doc.modelContext.registerTool(toolDef);
                if (res && typeof res.catch === "function") res.catch(() => {});
                registeredTools.push(toolDef.name);
            }
            _activeController = controller;
            supported = true;
            mode = "document.modelContext.registerTool";
        } catch {
            registeredTools.length = 0;
            _activeController = null;
        }
    }

    // Prioridade 2: navigator.modelContext.registerTool (com signal quando aceito)
    if (!supported && nav?.modelContext && typeof nav.modelContext.registerTool === "function") {
        try {
            const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
            for (const toolDef of descriptors) {
                let res;
                if (controller) {
                    try {
                        res = nav.modelContext.registerTool(toolDef, { signal: controller.signal });
                    } catch {
                        res = nav.modelContext.registerTool(toolDef);
                    }
                } else {
                    res = nav.modelContext.registerTool(toolDef);
                }
                if (res && typeof res.catch === "function") res.catch(() => {});
                registeredTools.push(toolDef.name);
            }
            _activeController = controller;
            if (typeof nav.modelContext.clearContext === "function") {
                _activeContextOwner = nav.modelContext;
            }
            supported = true;
            mode = "navigator.modelContext.registerTool";
        } catch {
            registeredTools.length = 0;
            _activeController = null;
            _activeContextOwner = null;
        }
    }

    // Prioridade 3: navigator.modelContext.provideContext({ tools })
    if (!supported && nav?.modelContext && typeof nav.modelContext.provideContext === "function") {
        try {
            const res = nav.modelContext.provideContext({ tools: descriptors });
            if (res && typeof res.catch === "function") res.catch(() => {});
            for (const toolDef of descriptors) {
                registeredTools.push(toolDef.name);
            }
            _activeContextOwner = nav.modelContext;
            supported = true;
            mode = "navigator.modelContext.provideContext";
        } catch {
            registeredTools.length = 0;
            _activeContextOwner = null;
        }
    }

    _activeMode = mode;
    _registeredTools = [...registeredTools];
    _publishWindowBridge(_activeMode, _registeredTools, true);
    _startUiBridgeStream();

    return {
        supported,
        mode: _activeMode,
        registeredTools: [..._registeredTools],
    };
}

/**
 * Busca os schemas WebMCP no backend (`GET /api/tools/schemas`) sem falhar se offline.
 */
export async function syncSchemasFromBackend(baseUrl = "") {
    try {
        if (typeof fetch !== "function") {
            return { ok: false, webmcp_tools: [], error: "fetch unavailable" };
        }
        const normalizedBase = typeof baseUrl === "string" ? baseUrl.replace(/\/+$/, "") : "";
        const url = `${normalizedBase}/api/tools/schemas`;
        const resp = await fetch(url, {
            method: "GET",
            headers: { Accept: "application/json" },
        });
        if (!resp || !resp.ok) {
            return { ok: false, webmcp_tools: [], status: resp?.status ?? 0 };
        }
        const data = await resp.json();
        const webmcpTools = Array.isArray(data?.webmcp_tools) ? data.webmcp_tools : [];
        return { ok: true, webmcp_tools: webmcpTools };
    } catch (err) {
        return {
            ok: false,
            webmcp_tools: [],
            error: err?.message || String(err),
        };
    }
}
