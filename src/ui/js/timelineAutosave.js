import { STATE } from "./state.js";
import { TIMELINE_STATE, TIMELINE_HISTORY, SEQUENCE_MANAGER } from "./timelineState.js";

const AUTOSAVE_VERSION = 2;

let isAutosaveSuspended = false;
let autosaveTimeout = null;
let _tabsHydrator = null;

/**
 * Permite que o gerenciador de abas (`sequenceTabs.js`) assuma a coordenação da
 * restauração por projeto (SQLite + autosave local v2) sem corrida entre ouvintes.
 */
export function registerProjectTabsHydrator(fn) {
    _tabsHydrator = typeof fn === "function" ? fn : null;
}

export function suspendAutosave(flag = true) {
    isAutosaveSuspended = Boolean(flag);
    if (isAutosaveSuspended && autosaveTimeout) {
        clearTimeout(autosaveTimeout);
        autosaveTimeout = null;
    }
}

export function isAutosaveCurrentlySuspended() {
    return isAutosaveSuspended;
}

function _storageKey(projectId) {
    return `capiau_timeline_autosave_${projectId}`;
}

/**
 * Lê e normaliza o backup local do projeto (suporta v2 multi-abas e legado v1).
 * @param {number|string} projectId
 * @returns {Object|null}
 */
export function readProjectAutosave(projectId) {
    if (!projectId || typeof localStorage === "undefined" || !localStorage.getItem) return null;
    const raw = localStorage.getItem(_storageKey(projectId));
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return null;

        if (parsed.version === AUTOSAVE_VERSION && parsed.sequences && typeof parsed.sequences === "object") {
            return parsed;
        }

        // Migração transparente do formato legado v1 (sequência única) para v2
        const legacyId = "seq_default";
        const legacySnap = {
            id: legacyId,
            name: parsed.name || "Sequência Principal",
            kind: "edit",
            dbId: null,
            parentTimelineDbId: null,
            tabOrder: 0,
            isDirty: Array.isArray(parsed.cuts) && parsed.cuts.length > 0,
            cuts: Array.isArray(parsed.cuts) ? parsed.cuts : [],
            tracks: Array.isArray(parsed.tracks) ? parsed.tracks : undefined,
            ghostTrack: Array.isArray(parsed.ghosts) ? parsed.ghosts : [],
            markers: Array.isArray(parsed.markers) ? parsed.markers : [],
            transitions: Array.isArray(parsed.transitions) ? parsed.transitions : [],
            playheadFrame: parsed.playheadFrame || 0,
            zoom: parsed.zoom || 0.5,
            scrollLeftFrame: parsed.scrollLeftFrame || 0,
            scrollTop: parsed.scrollTop || 0,
            trackHeightScale: parsed.trackHeightScale || 1.0,
            selectedClipId: parsed.selectedClipId ?? null,
            selectedClipIds: Array.isArray(parsed.selectedClipIds) ? parsed.selectedClipIds : [],
            activeTool: parsed.activeTool || "select",
            selectedTrack: parsed.selectedTrack || "V1",
            fps: parsed.fps || 24,
            width: parsed.width || 1920,
            height: parsed.height || 1080,
            previewZoom: parsed.previewZoom || "fit",
            previewPanX: parsed.previewPanX || 0,
            previewPanY: parsed.previewPanY || 0,
            inFrame: parsed.inFrame ?? null,
            outFrame: parsed.outFrame ?? null,
            history: {
                undoStack: Array.isArray(parsed.undoStack) ? parsed.undoStack : [],
                redoStack: Array.isArray(parsed.redoStack) ? parsed.redoStack : [],
            },
        };
        return {
            version: AUTOSAVE_VERSION,
            migratedFromV1: true,
            projectId: Number(projectId),
            savedAt: Date.now(),
            activeSequenceId: legacyId,
            tabOrder: [legacyId],
            sequences: { [legacyId]: legacySnap },
        };
    } catch (e) {
        console.error("[Autosave] Falha ao interpretar backup local:", e);
        return null;
    }
}

/**
 * Dispara o processo de salvamento automático com debounce de 800ms.
 */
export function triggerAutosave() {
    if (isAutosaveSuspended) return;
    if (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER && SEQUENCE_MANAGER.isSwitchingSequence) {
        return;
    }

    if (autosaveTimeout) {
        clearTimeout(autosaveTimeout);
    }

    autosaveTimeout = setTimeout(() => {
        autosaveTimeout = null;
        performAutosave();
    }, 800);
}

/**
 * Salva o estado isolado de TODAS as abas abertas (incluindo histórico Undo/Redo individual)
 * no localStorage em formato v2.
 */
export function performAutosave() {
    const projectId = STATE.currentProjectId;
    if (!projectId || typeof localStorage === "undefined" || !localStorage.setItem) return false;

    try {
        const list = (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER && typeof SEQUENCE_MANAGER.listSequences === "function")
            ? SEQUENCE_MANAGER.listSequences()
            : [];

        const sequences = {};
        const tabOrder = [];

        if (list.length > 0) {
            list.forEach((seq, idx) => {
                if (!seq) return;
                const snap = seq.toSnapshot({ includeHistory: true });
                snap.tabOrder = idx;
                sequences[seq.id] = snap;
                tabOrder.push(seq.id);
            });
        } else {
            // Fallback defensivo caso SEQUENCE_MANAGER não esteja povoado
            const fallbackId = "seq_default";
            tabOrder.push(fallbackId);
            sequences[fallbackId] = {
                id: fallbackId,
                name: "Sequência Principal",
                kind: "edit",
                dbId: null,
                cuts: STATE.activeTimelineCuts || [],
                tracks: TIMELINE_STATE.tracks,
                ghostTrack: TIMELINE_STATE.ghostTrack,
                playheadFrame: TIMELINE_STATE.playheadFrame,
                zoom: TIMELINE_STATE.zoom,
                scrollLeftFrame: TIMELINE_STATE.scrollLeftFrame,
                scrollTop: TIMELINE_STATE.scrollTop,
                trackHeightScale: TIMELINE_STATE.trackHeightScale || 1.0,
                selectedClipId: TIMELINE_STATE.selectedClipId,
                selectedClipIds: Array.from(TIMELINE_STATE.selectedClipIds || []),
                activeTool: TIMELINE_STATE.activeTool || "select",
                selectedTrack: TIMELINE_STATE.selectedTrack,
                fps: TIMELINE_STATE.fps,
                width: TIMELINE_STATE.width || 1920,
                height: TIMELINE_STATE.height || 1080,
                previewZoom: TIMELINE_STATE.previewZoom || "fit",
                previewPanX: TIMELINE_STATE.previewPanX || 0,
                previewPanY: TIMELINE_STATE.previewPanY || 0,
                markers: TIMELINE_STATE.markers,
                transitions: TIMELINE_STATE.transitions,
                inFrame: TIMELINE_STATE.inFrame,
                outFrame: TIMELINE_STATE.outFrame,
                history: {
                    undoStack: TIMELINE_HISTORY.undoStack || [],
                    redoStack: TIMELINE_HISTORY.redoStack || [],
                },
            };
        }

        const activeSequenceId = (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER && SEQUENCE_MANAGER.getActiveSequenceId())
            || tabOrder[0]
            || "seq_default";

        const data = {
            version: AUTOSAVE_VERSION,
            projectId: Number(projectId),
            savedAt: Date.now(),
            activeSequenceId,
            tabOrder,
            sequences,
        };

        try {
            localStorage.setItem(_storageKey(projectId), JSON.stringify(data));
        } catch (quotaErr) {
            // Se o histórico Undo/Redo de muitas abas estourar a cota do localStorage,
            // faz fallback compacto preservando todas as abas e aparando pilhas de undo.
            for (const sid of Object.keys(data.sequences)) {
                const s = data.sequences[sid];
                if (s && s.history) {
                    s.history = {
                        undoStack: (s.history.undoStack || []).slice(-15),
                        redoStack: (s.history.redoStack || []).slice(-5),
                    };
                }
            }
            localStorage.setItem(_storageKey(projectId), JSON.stringify(data));
        }

        if (typeof window !== "undefined" && window.logManager) {
            window.logManager.log("Autosave", `Estado de ${tabOrder.length} aba(s) salvo localmente para o projeto ${projectId}.`, "INFO");
        }
        return true;
    } catch (e) {
        console.error("[Autosave] Erro ao salvar no localStorage:", e);
        if (typeof window !== "undefined" && window.logManager) {
            window.logManager.log("Autosave", `Erro ao salvar no localStorage: ${e.message}`, "ERROR");
        }
        return false;
    }
}

/**
 * Restaura o estado salvo de múltiplas abas (v2) ou legado (v1) do localStorage para o projeto atual.
 * @param {number} projectId
 */
export function restoreAutosave(projectId) {
    if (!projectId) return false;

    const data = readProjectAutosave(projectId);
    if (!data || !data.sequences || Object.keys(data.sequences).length === 0) {
        if (typeof window !== "undefined" && window.logManager) {
            window.logManager.log("Autosave", `Nenhum backup local encontrado para o projeto ${projectId}.`, "INFO");
        }
        suspendAutosave(true);
        try {
            SEQUENCE_MANAGER.resetToSingleSequence({
                id: "seq_default",
                name: "Sequência Principal",
                kind: "edit",
                dbId: null,
            });
        } finally {
            suspendAutosave(false);
        }
        return false;
    }

    try {
        if (typeof window !== "undefined" && window.logManager) {
            window.logManager.log("Autosave", `Restaurando backup v2 (${(data.tabOrder || []).length} aba(s)) do projeto ${projectId}...`, "INFO");
        }

        suspendAutosave(true);

        const orderedIds = Array.isArray(data.tabOrder) && data.tabOrder.length > 0
            ? data.tabOrder.filter(id => Boolean(data.sequences[id]))
            : Object.keys(data.sequences);

        if (orderedIds.length === 0) {
            SEQUENCE_MANAGER.resetToSingleSequence({
                id: "seq_default",
                name: "Sequência Principal",
                kind: "edit",
                dbId: null,
            });
            return false;
        }

        const firstId = orderedIds[0];
        const firstSnap = data.sequences[firstId];
        const firstSeq = SEQUENCE_MANAGER.resetToSingleSequence({
            id: firstId,
            name: firstSnap.name || "Sequência Principal",
            kind: firstSnap.kind || "edit",
            dbId: firstSnap.dbId ?? null,
        });
        firstSeq.loadSnapshot(firstSnap, { silent: true });

        for (let i = 1; i < orderedIds.length; i++) {
            const sid = orderedIds[i];
            const snap = data.sequences[sid];
            if (!snap) continue;
            SEQUENCE_MANAGER.createSequenceFromSnapshot(snap, {
                id: sid,
                tabOrder: i,
                activate: false,
            });
        }

        const targetActiveId = (data.activeSequenceId && SEQUENCE_MANAGER.hasSequence(data.activeSequenceId))
            ? data.activeSequenceId
            : firstId;

        if (SEQUENCE_MANAGER.getActiveSequenceId() !== targetActiveId) {
            SEQUENCE_MANAGER.setActiveSequence(targetActiveId);
        } else {
            // Re-emite eventos de sincronização para a aba ativa restaurada
            SEQUENCE_MANAGER._emitActiveSequenceSwitchEvents(SEQUENCE_MANAGER.getActiveSequence(), null);
        }

        if (typeof window !== "undefined") {
            if (window.panelsManager && typeof window.panelsManager.renderTimeline === "function") {
                window.panelsManager.renderTimeline();
            } else if (window.timelineRenderer && typeof window.timelineRenderer.render === "function") {
                window.timelineRenderer.render();
            }
        }

        setTimeout(() => {
            suspendAutosave(false);
            if (typeof window !== "undefined" && window.logManager) {
                window.logManager.log("Autosave", `Projeto ${projectId} restaurado (${orderedIds.length} aba(s)).`, "INFO");
            }
        }, 120);

        return true;
    } catch (e) {
        suspendAutosave(false);
        console.error("[Autosave] Falha ao restaurar autosave:", e);
        if (typeof window !== "undefined" && window.logManager) {
            window.logManager.log("Autosave", `Falha ao restaurar autosave: ${e.message}`, "ERROR");
        }
        return false;
    }
}

/**
 * Inicializa a escuta de eventos para o auto-salvamento isolado por aba.
 */
export function initAutosave() {
    let lastHandledProjectId = Number(STATE.currentProjectId) || null;

    // Escuta mudança real de projeto (ignora emits sem projectId disparados por refresh de mídia)
    STATE.on("projectChanged", (projectId) => {
        if (projectId === undefined || projectId === null) return;
        const pid = Number(projectId);
        if (!Number.isFinite(pid)) return;
        if (pid === lastHandledProjectId && _tabsHydrator) return;
        lastHandledProjectId = pid;

        suspendAutosave(true);
        if (_tabsHydrator) {
            _tabsHydrator(pid);
        } else {
            setTimeout(() => {
                restoreAutosave(pid);
            }, 100);
        }
    });

    // Escuta mudanças que devem disparar salvamento automático
    const events = [
        "timelineCutsUpdated",
        "timelineTracksChanged",
        "timelineGhostUpdated",
        "timelineHistoryChanged",
        "timelinePlayheadChanged",
        "timelineZoomChanged",
        "timelineScrollChanged",
        "timelineVScrollChanged",
        "timelineMarkersChanged",
        "timelineTransitionsChanged",
        "timelineAvisosChanged",
        "timelineInOutChanged",
        "timelinePropertiesChanged",
        "activeSequenceChanged",
        "sequencesListChanged",
        "sequenceRenamed",
        "sequenceDirtyChanged",
    ];

    events.forEach(event => {
        STATE.on(event, () => {
            triggerAutosave();
        });
    });
}
