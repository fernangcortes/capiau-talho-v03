// src/ui/js/sequenceTabs.js
// Estágio 2D (Task 25): Sistema de Múltiplas Timelines / Sequências em Abas + Base para Clones da IA.
// Segue rigorosamente o Design System Flat & Seamless NLE (SKILL.md):
// - Barra de abas flat sem scrollbars visíveis (scroll horizontal lerp por wheel)
// - Renomeação inline (sem prompt()) com borda e caret na cor de interação
// - Menus flutuantes desacoplados no ownerDocument.body (position: fixed; z-index: 999999)
// - Compatível com janelas destacadas (popout) via getActiveElement()
// - Persistência SQLite (Gate H3 SCHEMA_VERSION=2) + autosave v2 isolado por aba

import { STATE } from "./state.js";
import { CapIAuAPI } from "./api.js";
import { SEQUENCE_MANAGER, TIMELINE_STATE, TIMELINE_HISTORY } from "./timelineState.js";
import { cortesParaSalvar, cortesDoBanco } from "./timelinePersistencia.js";
import { getActiveElement } from "./workspaceManager.js";
import { showConfirmModal, showPromptDialog } from "./dialogs.js";
import { abrirPainelTimelines } from "./abrirTimeline.js";
import {
    registerProjectTabsHydrator,
    suspendAutosave,
    performAutosave,
    readProjectAutosave,
    restoreAutosave,
} from "./timelineAutosave.js";

const TABS_BAR_COLLAPSED_KEY = "capiau_sequence_tabs_collapsed";

function _escapeHtml(txt) {
    return String(txt ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function _parseDbTimestampMs(ts) {
    if (!ts) return 0;
    const norm = String(ts).includes("T") ? String(ts) : `${String(ts).replace(" ", "T")}Z`;
    const parsed = Date.parse(norm);
    return Number.isFinite(parsed) ? parsed : 0;
}

export class SequenceTabsManager {
    constructor() {
        this._initialized = false;
        this._hydratedProjectId = null;
        this._hydrateGen = 0;
        this._hydrating = false;
        this._hydrateFetchFailed = false;
        this._saveLocks = new Map();
        this._syncTabsTimer = null;
        this._uiStateSaveTimer = null;
        this._draggingSeqId = null;
        this._activeFlyout = null;
        this._activeContextMenu = null;
        this._renamingSeqId = null;
        this._wheelTargetScroll = null;
        this._wheelRaf = null;
        this._boundListEl = null;
        this._boundBarEl = null;
    }

    init() {
        if (this._initialized) return this;
        this._initialized = true;

        registerProjectTabsHydrator((projectId) => this.hydrateProjectTabs(projectId));

        this._bindBarControls();
        this._bindStateEvents();
        this._bindGlobalDismiss();

        this.renderTabs();
        this.syncActiveTitleDisplay();

        if (typeof window !== "undefined") {
            window.sequenceTabsManager = this;
        }
        return this;
    }

    _getDoc() {
        const bar = getActiveElement("sequence-tabs-bar");
        return (bar && bar.ownerDocument) || (typeof document !== "undefined" ? document : null);
    }

    _bindBarControls() {
        const bar = getActiveElement("sequence-tabs-bar");
        const listEl = getActiveElement("sequence-tabs-list");
        const btnNew = getActiveElement("btn-seq-tab-new");
        const btnMenu = getActiveElement("btn-seq-tab-menu");

        if (bar && bar !== this._boundBarEl) {
            this._boundBarEl = bar;
            // Gesto universal: duplo clique no espaço vazio recolhe a própria barra (SKILL.md §15)
            bar.addEventListener("dblclick", (e) => {
                if (e.target.closest(".seq-tab-item, button, input, select, option, label, a")) return;
                e.preventDefault();
                const doc = bar.ownerDocument || document;
                doc.defaultView?.getSelection?.()?.removeAllRanges();
                this.setTabsBarCollapsed(true);
            });
            // Estado salvo: reabre do jeito que o usuário deixou (mesmo padrão do cabeçalho da timeline)
            this.setTabsBarCollapsed(this.isTabsBarCollapsedSaved(), { persist: false });
        }

        const btnCollapse = getActiveElement("btn-seq-tabs-collapse");
        if (btnCollapse && !btnCollapse._seqTabBound) {
            btnCollapse._seqTabBound = true;
            btnCollapse.addEventListener("click", (e) => {
                e.stopPropagation();
                this.setTabsBarCollapsed(true);
            });
        }
        const reopen = getActiveElement("reopen-sequence-tabs");
        if (reopen && !reopen._seqTabBound) {
            reopen._seqTabBound = true;
            reopen.addEventListener("click", () => this.setTabsBarCollapsed(false));
        }

        if (listEl && listEl !== this._boundListEl) {
            this._boundListEl = listEl;
            // Rolagem horizontal suave via interpolação lerp (SKILL.md §13)
            listEl.addEventListener("wheel", (e) => {
                if (listEl.scrollWidth <= listEl.clientWidth + 1) return;
                const rawDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
                const delta = e.deltaMode === 1 ? rawDelta * 22 : rawDelta;
                if (!delta) return;
                e.preventDefault();
                const maxScroll = Math.max(0, listEl.scrollWidth - listEl.clientWidth);
                if (this._wheelTargetScroll === null) {
                    this._wheelTargetScroll = listEl.scrollLeft;
                }
                this._wheelTargetScroll = Math.max(0, Math.min(maxScroll, this._wheelTargetScroll + delta));
                if (!this._wheelRaf) {
                    const step = () => {
                        if (this._wheelTargetScroll === null) {
                            this._wheelRaf = null;
                            return;
                        }
                        const diff = this._wheelTargetScroll - listEl.scrollLeft;
                        if (Math.abs(diff) < 0.75) {
                            listEl.scrollLeft = this._wheelTargetScroll;
                            this._wheelTargetScroll = null;
                            this._wheelRaf = null;
                            return;
                        }
                        listEl.scrollLeft += diff * 0.24;
                        this._wheelRaf = (listEl.ownerDocument?.defaultView?.requestAnimationFrame || requestAnimationFrame)(step);
                    };
                    this._wheelRaf = (listEl.ownerDocument?.defaultView?.requestAnimationFrame || requestAnimationFrame)(step);
                }
            }, { passive: false });
        }

        if (btnNew && !btnNew._seqTabBound) {
            btnNew._seqTabBound = true;
            btnNew.addEventListener("click", (e) => {
                e.stopPropagation();
                this.closePopups();
                this.createNewSequence({ activate: true, persist: true });
            });
            btnNew.addEventListener("contextmenu", (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.toggleNewSequenceMenu(btnNew);
            });
        }

        if (btnMenu && !btnMenu._seqTabBound) {
            btnMenu._seqTabBound = true;
            btnMenu.addEventListener("click", (e) => {
                e.stopPropagation();
                this.toggleNewSequenceMenu(btnMenu);
            });
        }
    }

    isTabsBarCollapsedSaved() {
        try { return localStorage.getItem(TABS_BAR_COLLAPSED_KEY) === "true"; } catch (_) { return false; }
    }

    isTabsBarCollapsed() {
        const bar = getActiveElement("sequence-tabs-bar");
        return !!bar && bar.classList.contains("collapsed");
    }

    /** Recolhe/expande a barra de abas: some a barra e fica a linha ciano de 4px no lugar. */
    setTabsBarCollapsed(collapsed, { persist = true } = {}) {
        const bar = getActiveElement("sequence-tabs-bar");
        const reopen = getActiveElement("reopen-sequence-tabs");
        if (!bar || !reopen) return;
        const want = !!collapsed;
        if (want) this.closePopups();
        bar.classList.toggle("collapsed", want);
        reopen.style.display = want ? "block" : "none";
        if (persist) {
            try { localStorage.setItem(TABS_BAR_COLLAPSED_KEY, want ? "true" : "false"); } catch (_) { /* sem storage */ }
        }
        const win = (bar.ownerDocument || document).defaultView || window;
        win.dispatchEvent(new Event("resize"));
    }

    toggleTabsBarCollapsed() {
        this.setTabsBarCollapsed(!this.isTabsBarCollapsed());
    }

    _bindStateEvents() {
        STATE.on("sequencesListChanged", () => {
            this.renderTabs();
        });

        STATE.on("activeSequenceChanged", (info) => {
            this.renderTabs();
            this.syncActiveTitleDisplay();
            this._scrollActiveTabIntoView();

            // Persiste ui_state_json da aba anterior apenas se estiver salva e limpa (não toca updated_at de rascunho dirty)
            if (info && info.previousSequenceId) {
                const prevSeq = SEQUENCE_MANAGER.getSequence(info.previousSequenceId);
                if (prevSeq && prevSeq.dbId && !prevSeq.isDirty) {
                    this._persistUiStateForSequence(prevSeq);
                }
            }
            this.scheduleSyncTabsStateToDb();
        });

        STATE.on("sequenceRenamed", () => {
            this.renderTabs();
            this.syncActiveTitleDisplay();
        });

        STATE.on("sequenceDirtyChanged", () => {
            this.renderTabs();
        });

        // Lista "Para conferir": marcar como visto não é edição, então grava só o estado da aba, e só se ela
        // estiver salva e limpa. Com edição pendente, vai junto no próximo salvar (e no rascunho local).
        STATE.on("timelineAvisosChanged", (sequenceId) => {
            // No próximo turno: se o evento veio de uma edição, a aba já terá sido marcada como não salva.
            setTimeout(() => {
                const seq = SEQUENCE_MANAGER.getSequence(sequenceId);
                if (seq && seq.dbId && !seq.isDirty) this._persistUiStateForSequence(seq);
            }, 0);
        });

        // Re-vincula controles caso a timeline seja destacada/redockada em popout
        STATE.on("workspaceLayoutChanged", () => {
            this._bindBarControls();
            this.renderTabs();
            this.syncActiveTitleDisplay();
        });
    }

    _bindGlobalDismiss() {
        if (typeof document === "undefined") return;
        const dismiss = (e) => {
            if (this._activeFlyout && !this._activeFlyout.contains(e.target) && !e.target.closest?.("#btn-seq-tab-menu, #btn-seq-tab-new")) {
                this._closeFlyout();
            }
            if (this._activeContextMenu && !this._activeContextMenu.contains(e.target)) {
                this._closeContextMenu();
            }
        };
        document.addEventListener("mousedown", dismiss, true);
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape") this.closePopups();
        }, true);
    }

    closePopups() {
        this._closeFlyout();
        this._closeContextMenu();
    }

    _closeFlyout() {
        if (this._activeFlyout) {
            try { this._activeFlyout.remove(); } catch (_) {}
            this._activeFlyout = null;
        }
    }

    _closeContextMenu() {
        if (this._activeContextMenu) {
            try { this._activeContextMenu.remove(); } catch (_) {}
            this._activeContextMenu = null;
        }
    }

    /**
     * Mantém `#timeline-name-display` e `#timeline-name-input` (Zona 1) em paridade
     * estrita com o nome da sequência ativa.
     */
    syncActiveTitleDisplay() {
        const active = SEQUENCE_MANAGER.getActiveSequence();
        if (!active) return;
        const cleanName = active.name || "Sequência Principal";

        const nameDisplay = getActiveElement("timeline-name-display");
        if (nameDisplay) nameDisplay.textContent = cleanName;

        const nameInput = getActiveElement("timeline-name-input");
        if (nameInput) nameInput.value = cleanName;

        const btnRename = getActiveElement("btn-rename-timeline");
        if (btnRename) {
            btnRename.setAttribute("data-tooltip", `Renomear Timeline (Atual: ${cleanName})`);
        }
    }

    _nextDefaultSequenceName(basePrefix = "Sequência") {
        const existingNames = new Set(
            SEQUENCE_MANAGER.listSequences().map(s => String(s.name || "").trim().toLowerCase())
        );
        let idx = SEQUENCE_MANAGER.listSequences().length + 1;
        while (existingNames.has(`${basePrefix} ${idx}`.toLowerCase())) {
            idx += 1;
        }
        return `${basePrefix} ${idx}`;
    }

    /**
     * Hidrata abas abertas do projeto (SQLite `is_open=1` + autosave local v2/v1),
     * preservando histórico Undo/Redo e eventuais rascunhos locais não salvos.
     */
    async hydrateProjectTabs(projectId) {
        const pid = Number(projectId);
        if (!Number.isFinite(pid) || pid <= 0) return;

        const gen = ++this._hydrateGen;
        this._hydratedProjectId = pid;
        this._hydrating = true;
        this._hydrateFetchFailed = false;
        if (this._syncTabsTimer) {
            clearTimeout(this._syncTabsTimer);
            this._syncTabsTimer = null;
        }
        suspendAutosave(true);

        let openDbTimelines = [];
        try {
            const resp = await CapIAuAPI.fetchTimelines(pid, { openOnly: true, includeSequence: true });
            if (Array.isArray(resp)) openDbTimelines = resp;
            else this._hydrateFetchFailed = true;
        } catch (err) {
            this._hydrateFetchFailed = true;
            console.warn("[SequenceTabs] Backend indisponível ao hidratar abas; usando autosave local.", err);
        }

        // Ignora resposta obsoleta se o usuário trocou de projeto no meio
        if (gen !== this._hydrateGen) return;

        const localBackup = readProjectAutosave(pid);
        const localByDbId = new Map();
        const localUnbound = [];
        if (localBackup && localBackup.sequences) {
            const order = Array.isArray(localBackup.tabOrder) && localBackup.tabOrder.length > 0
                ? localBackup.tabOrder
                : Object.keys(localBackup.sequences);
            for (const sid of order) {
                const snap = localBackup.sequences[sid];
                if (!snap) continue;
                if (snap.dbId !== undefined && snap.dbId !== null && Number.isFinite(Number(snap.dbId))) {
                    localByDbId.set(Number(snap.dbId), snap);
                } else {
                    localUnbound.push(snap);
                }
            }
        }

        const recoveredDrafts = [];
        try {
            if (openDbTimelines.length > 0) {
                let firstCreated = false;
                let activeSeqId = null;

                openDbTimelines.forEach((detail, idx) => {
                    const dbId = Number(detail.id);
                    const seqId = `db_${dbId}`;
                    const seqData = detail.sequence || {};
                    const fps = Number(seqData.fps) || 24;
                    const width = Number(seqData.width) || 1920;
                    const height = Number(seqData.height) || 1080;
                    const localSnap = localByDbId.get(dbId) || null;
                    const dbUpdatedStr = detail.updated_at || detail.created_at || null;
                    const dbUpdatedMs = _parseDbTimestampMs(dbUpdatedStr);
                    const localUpdatedMs = localSnap ? _parseDbTimestampMs(localSnap.updatedAt) : 0;
                    const sameDbBaseline = Boolean(localSnap && localSnap.dbUpdatedAt && dbUpdatedStr && localSnap.dbUpdatedAt === dbUpdatedStr);
                    const useLocalDraft = Boolean(
                        localSnap && localSnap.isDirty && (sameDbBaseline || localUpdatedMs >= dbUpdatedMs)
                    );

                    const clientKind = detail.kind === "ai_clone" ? "ai_clone" : "edit";
                    let seq;
                    if (!firstCreated) {
                        seq = SEQUENCE_MANAGER.resetToSingleSequence({
                            id: seqId,
                            name: detail.name || `Sequência ${dbId}`,
                            kind: clientKind,
                            dbId,
                        });
                        firstCreated = true;
                    } else {
                        seq = SEQUENCE_MANAGER.createSequence({
                            id: seqId,
                            name: detail.name || `Sequência ${dbId}`,
                            kind: clientKind,
                            dbId,
                            tabOrder: idx,
                            activate: false,
                        });
                    }

                    seq.parentTimelineDbId = detail.parent_timeline_id ?? null;
                    seq.description = detail.description || "";
                    seq.tabOrder = idx;

                    if (useLocalDraft) {
                        seq.loadSnapshot({ ...localSnap, id: seqId, dbId, dbUpdatedAt: dbUpdatedStr }, { silent: true });
                    } else {
                        seq.fps = fps;
                        seq.width = width;
                        seq.height = height;
                        if (Array.isArray(seqData.tracks) && seqData.tracks.length > 0) {
                            seq.setTracks(seqData.tracks);
                        }
                        seq.applyUiStatePayload(detail.ui_state_json, { silent: true });
                        const loadedCuts = cortesDoBanco(seqData.clips || [], fps);
                        seq.setCuts(seq.migrateCutsToAV(loadedCuts), { silent: true, preserveRevision: true });
                        seq.dbUpdatedAt = dbUpdatedStr;
                        seq.markSaved(dbId, { silent: true });

                        // Rascunho local sujo, mas o banco é mais novo: não descarta em silêncio.
                        // Vira uma aba separada (não vinculada) para o usuário decidir.
                        if (localSnap && localSnap.isDirty) {
                            recoveredDrafts.push({ snap: localSnap, name: detail.name || `Sequência ${dbId}` });
                        }

                        // Só anexa o Undo/Redo local quando ele pertence a este conteúdo (mesma base do banco)
                        if (sameDbBaseline && localSnap && localSnap.history && seq.history) {
                            seq.history.undoStack = Array.isArray(localSnap.history.undoStack) ? localSnap.history.undoStack : [];
                            seq.history.redoStack = Array.isArray(localSnap.history.redoStack) ? localSnap.history.redoStack : [];
                        }
                    }

                    if (Number(detail.is_active) === 1) {
                        activeSeqId = seq.id;
                    }
                });

                // Reanexa abas locais ainda não salvas no banco (ex.: rascunho criado offline)
                for (const draftSnap of localUnbound) {
                    const hasContent = (Array.isArray(draftSnap.cuts) && draftSnap.cuts.length > 0) || draftSnap.isDirty;
                    if (!hasContent) continue;
                    const draftId = SEQUENCE_MANAGER.hasSequence(draftSnap.id)
                        ? `local_${Date.now().toString(36)}_${Math.floor(Math.random() * 1000)}`
                        : draftSnap.id;
                    SEQUENCE_MANAGER.createSequenceFromSnapshot(draftSnap, {
                        id: draftId,
                        dbId: null,
                        activate: false,
                    });
                }

                for (const rec of recoveredDrafts) {
                    let recId = `local_rec_${Date.now().toString(36)}_${Math.floor(Math.random() * 100000)}`;
                    while (SEQUENCE_MANAGER.hasSequence(recId)) recId += "x";
                    const recSeq = SEQUENCE_MANAGER.createSequenceFromSnapshot(rec.snap, {
                        id: recId,
                        name: `${rec.name} (rascunho recuperado)`,
                        dbId: null,
                        parentTimelineDbId: null,
                        activate: false,
                    });
                    recSeq.dbId = null;
                    recSeq.name = `${rec.name} (rascunho recuperado)`;
                    recSeq.isDirty = true;
                }
                if (recoveredDrafts.length > 0 && typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast(
                        `${recoveredDrafts.length} rascunho(s) local(is) mais antigo(s) que o banco foram recuperados em aba(s) separada(s).`,
                        "warning"
                    );
                }

                if (!activeSeqId) {
                    if (localBackup?.activeSequenceId && SEQUENCE_MANAGER.hasSequence(localBackup.activeSequenceId)) {
                        activeSeqId = localBackup.activeSequenceId;
                    } else {
                        activeSeqId = SEQUENCE_MANAGER.listSequences()[0]?.id || null;
                    }
                }

                if (activeSeqId) {
                    if (SEQUENCE_MANAGER.getActiveSequenceId() !== activeSeqId) {
                        SEQUENCE_MANAGER.setActiveSequence(activeSeqId);
                    } else {
                        SEQUENCE_MANAGER._emitActiveSequenceSwitchEvents(SEQUENCE_MANAGER.getActiveSequence(), null);
                    }
                }
            } else if (localBackup && localBackup.sequences && Object.keys(localBackup.sequences).length > 0) {
                restoreAutosave(pid);
            } else {
                SEQUENCE_MANAGER.resetToSingleSequence({
                    id: "seq_default",
                    name: "Sequência Principal",
                    kind: "edit",
                    dbId: null,
                });
            }
        } finally {
            if (gen === this._hydrateGen) this._hydrating = false;
            this._bindBarControls();
            this.renderTabs();
            this.syncActiveTitleDisplay();
            if (typeof window !== "undefined" && window.panelsManager && typeof window.panelsManager.renderTimeline === "function") {
                window.panelsManager.renderTimeline();
            }
            setTimeout(() => {
                if (gen === this._hydrateGen) {
                    suspendAutosave(false);
                }
            }, 140);
        }
    }

    /**
     * Cria uma nova sequência vazia em uma nova aba (persistida no SQLite quando possível).
     */
    async createNewSequence({ name = null, activate = true, persist = true, fps = null, width = null, height = null } = {}) {
        const active = SEQUENCE_MANAGER.getActiveSequence();
        const seqName = (name && String(name).trim()) || this._nextDefaultSequenceName("Sequência");
        const targetFps = Number(fps) || (active && active.fps) || 24;
        const targetWidth = Number(width) || (active && active.width) || 1920;
        const targetHeight = Number(height) || (active && active.height) || 1080;
        const tabOrder = SEQUENCE_MANAGER.listSequences().length;

        const seq = SEQUENCE_MANAGER.createSequence({
            name: seqName,
            kind: "edit",
            dbId: null,
            fps: targetFps,
            width: targetWidth,
            height: targetHeight,
            tabOrder,
            activate: Boolean(activate),
        });

        if (persist && STATE.currentProjectId) await this._withSaveLock(seq.id, async () => {
            const rev = seq.revision;
            try {
                const tracks = typeof seq.serializeTracks === "function" ? seq.serializeTracks() : seq.tracks;
                const resp = await CapIAuAPI.saveTimeline(
                    STATE.currentProjectId,
                    seq.name,
                    "Sequência criada no editor",
                    [],
                    tracks,
                    seq.fps,
                    seq.width,
                    seq.height,
                    {
                        kind: "sequence",
                        is_open: true,
                        tab_order: tabOrder,
                        is_active: Boolean(activate),
                        ui_state_json: JSON.stringify(seq.buildUiStatePayload()),
                    }
                );
                const newDbId = resp && (resp.timeline_id || resp.id);
                if (newDbId) {
                    seq.dbUpdatedAt = resp?.timeline?.updated_at || resp?.timeline?.created_at || null;
                    seq.markSaved(newDbId, { upToRevision: rev });
                    this.scheduleSyncTabsStateToDb();
                }
            } catch (err) {
                console.warn("[SequenceTabs] Falha ao persistir nova sequência no banco (mantida localmente):", err);
            }
        });

        performAutosave();
        this.renderTabs();
        this.syncActiveTitleDisplay();
        this._scrollActiveTabIntoView();

        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            window.showToast(`Nova sequência "${seq.name}" aberta em aba.`, "success");
        }
        return seq;
    }

    /**
     * Duplica uma sequência (como nova sequência editável ou como clone isolado `ai_clone`).
     */
    async duplicateSequence(sourceId = null, { asClone = false, name = null, activate = true, persist = true } = {}) {
        const source = SEQUENCE_MANAGER.getSequence(sourceId) || SEQUENCE_MANAGER.getActiveSequence();
        if (!source) return null;

        const defaultSuffix = asClone ? " (Clone)" : " (Cópia)";
        const targetName = (name && String(name).trim()) || `${source.name}${defaultSuffix}`;
        const targetKind = asClone ? "ai_clone" : "edit";
        const tabOrder = SEQUENCE_MANAGER.listSequences().length;

        const cloned = SEQUENCE_MANAGER.cloneSequence(source.id, {
            name: targetName,
            kind: targetKind,
            parentTimelineDbId: asClone ? source.dbId : null,
            tabOrder,
            author: asClone ? "ai" : "user",
            activate: Boolean(activate),
        });
        if (!cloned) return null;

        if (persist && STATE.currentProjectId) await this._withSaveLock(cloned.id, async () => {
            const rev = cloned.revision;
            try {
                let newDbId = null;
                if (source.dbId && !source.isDirty) {
                    const resp = await CapIAuAPI.duplicateTimeline(source.dbId, {
                        name: cloned.name,
                        kind: asClone ? "ai_clone" : "sequence",
                        parent_timeline_id: asClone ? source.dbId : null,
                        is_open: true,
                        tab_order: tabOrder,
                        is_active: Boolean(activate),
                    });
                    newDbId = resp && (resp.timeline_id || resp.id);
                } else {
                    const fps = cloned.fps || 24;
                    const cuts = cortesParaSalvar(cloned.cuts, fps);
                    const tracks = typeof cloned.serializeTracks === "function" ? cloned.serializeTracks() : cloned.tracks;
                    const resp = await CapIAuAPI.saveTimeline(
                        STATE.currentProjectId,
                        cloned.name,
                        asClone ? `Clone isolado de ${source.name}` : `Cópia de ${source.name}`,
                        cuts,
                        tracks,
                        fps,
                        cloned.width || 1920,
                        cloned.height || 1080,
                        {
                            kind: asClone ? "ai_clone" : "sequence",
                            parent_timeline_id: asClone ? source.dbId : null,
                            is_open: true,
                            tab_order: tabOrder,
                            is_active: Boolean(activate),
                            ui_state_json: JSON.stringify(cloned.buildUiStatePayload()),
                        }
                    );
                    newDbId = resp && (resp.timeline_id || resp.id);
                }
                if (newDbId) {
                    cloned.markSaved(newDbId, { upToRevision: rev });
                    this.scheduleSyncTabsStateToDb();
                }
            } catch (err) {
                console.warn("[SequenceTabs] Falha ao persistir duplicação no banco:", err);
            }
        });

        performAutosave();
        this.renderTabs();
        this.syncActiveTitleDisplay();
        this._scrollActiveTabIntoView();

        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            window.showToast(
                asClone
                    ? `Clone isolado "${cloned.name}" criado.`
                    : `Sequência "${cloned.name}" duplicada.`,
                "success"
            );
        }
        return cloned;
    }

    /**
     * Abre uma timeline já salva no banco em uma nova aba (ou foca a aba se já estiver aberta).
     */
    async openSavedTimeline(timelineId) {
        const dbId = Number(timelineId);
        if (!Number.isFinite(dbId)) return null;

        const alreadyOpen = SEQUENCE_MANAGER.findByDbId(dbId);
        if (alreadyOpen) {
            SEQUENCE_MANAGER.setActiveSequence(alreadyOpen.id);
            this._scrollActiveTabIntoView();
            return alreadyOpen;
        }

        const detail = await CapIAuAPI.fetchTimelineDetail(dbId);
        if (!detail) return null;

        const seqData = detail.sequence || {};
        const fps = Number(seqData.fps) || 24;
        const width = Number(seqData.width) || 1920;
        const height = Number(seqData.height) || 1080;
        const clientKind = detail.kind === "ai_clone" ? "ai_clone" : "edit";
        const seqId = SEQUENCE_MANAGER.hasSequence(`db_${dbId}`) ? `db_${dbId}_${Date.now().toString(36)}` : `db_${dbId}`;

        // Se existe apenas uma aba vazia e nunca salva no projeto, reutiliza-a para não deixar aba fantasma vazia
        const currentList = SEQUENCE_MANAGER.listSequences();
        const onlyEmptyScratch = currentList.length === 1
            && currentList[0].dbId === null
            && !currentList[0].isDirty
            && (currentList[0].cuts || []).length === 0;

        let seq;
        if (onlyEmptyScratch) {
            seq = SEQUENCE_MANAGER.resetToSingleSequence({
                id: seqId,
                name: detail.name || `Sequência ${dbId}`,
                kind: clientKind,
                dbId,
            });
        } else {
            seq = SEQUENCE_MANAGER.createSequence({
                id: seqId,
                name: detail.name || `Sequência ${dbId}`,
                kind: clientKind,
                dbId,
                tabOrder: currentList.length,
                activate: false,
            });
        }

        seq.parentTimelineDbId = detail.parent_timeline_id ?? null;
        seq.description = detail.description || "";
        seq.fps = fps;
        seq.width = width;
        seq.height = height;
        if (Array.isArray(seqData.tracks) && seqData.tracks.length > 0) {
            seq.setTracks(seqData.tracks);
        }
        seq.applyUiStatePayload(detail.ui_state_json, { silent: true });
        const cuts = cortesDoBanco(seqData.clips || [], fps);
        seq.setCuts(seq.migrateCutsToAV(cuts), { silent: true, preserveRevision: true });
        seq.dbUpdatedAt = detail.updated_at || detail.created_at || null;
        seq.markSaved(dbId, { silent: true });

        if (SEQUENCE_MANAGER.getActiveSequenceId() !== seq.id) {
            SEQUENCE_MANAGER.setActiveSequence(seq.id);
        } else {
            SEQUENCE_MANAGER._emitActiveSequenceSwitchEvents(seq, null);
        }

        this.scheduleSyncTabsStateToDb();
        performAutosave();
        this.renderTabs();
        this.syncActiveTitleDisplay();
        this._scrollActiveTabIntoView();

        return seq;
    }

    /**
     * Salva uma sequência no SQLite (PATCH in-place quando já possui `dbId`, ou POST quando nova).
     */
    async saveSequenceToDb(sequenceId = null, opts = {}) {
        const seq = SEQUENCE_MANAGER.getSequence(sequenceId) || SEQUENCE_MANAGER.getActiveSequence();
        if (!seq) return null;
        const { promptName = false, forceNew = false } = opts || {};
        // Trava por sequência: save concorrente aguarda o anterior e, se a aba ainda
        // estiver suja, faz PATCH (a aba já tem dbId) em vez de um segundo POST.
        let waited = false;
        while (this._saveLocks.has(seq.id)) {
            waited = true;
            try { await this._saveLocks.get(seq.id); } catch (_) { /* erro tratado pelo dono do save */ }
        }
        if (waited && !forceNew && !promptName && seq.dbId && !seq.isDirty) return seq.dbId;
        const p = this._saveSequenceToDbImpl(seq, opts || {});
        this._saveLocks.set(seq.id, p);
        try {
            return await p;
        } finally {
            if (this._saveLocks.get(seq.id) === p) this._saveLocks.delete(seq.id);
        }
    }

    /** Executa `fn` segurando a trava de save da sequência (evita POST duplicado). */
    async _withSaveLock(seqId, fn) {
        while (this._saveLocks.has(seqId)) {
            try { await this._saveLocks.get(seqId); } catch (_) { /* ignora */ }
        }
        const p = Promise.resolve().then(fn);
        this._saveLocks.set(seqId, p);
        try {
            return await p;
        } finally {
            if (this._saveLocks.get(seqId) === p) this._saveLocks.delete(seqId);
        }
    }

    async _saveSequenceToDbImpl(seq, { promptName = false, forceNew = false, anchorEl = null } = {}) {
        const target = anchorEl || getActiveElement("btn-save-timeline") || null;

        let targetName = (seq.name || "Sequência Principal").trim();
        if (promptName || (!seq.dbId && forceNew)) {
            const answer = await (window.showPromptDialog || showPromptDialog)({
                targetEl: target,
                title: forceNew ? "Salvar Nova Versão da Sequência" : "Salvar Sequência",
                message: "Digite um nome para esta sequência:",
                defaultValue: targetName,
                confirmText: "Salvar"
            });
            if (!answer || !answer.trim()) return null;
            targetName = answer.trim();
            SEQUENCE_MANAGER.renameSequence(seq.id, targetName, { markDirty: false });
        }

        // Revisão capturada junto com a serialização, ANTES do request.
        const rev = seq.revision;
        const fps = Number(seq.fps) || 24;
        const cuts = cortesParaSalvar(seq.cuts || [], fps);
        const tracks = typeof seq.serializeTracks === "function" ? seq.serializeTracks() : seq.tracks;
        const width = Number(seq.width) || 1920;
        const height = Number(seq.height) || 1080;
        const uiStateJson = JSON.stringify(seq.buildUiStatePayload());

        try {
            let savedDbId = seq.dbId;
            let savedResp = null;
            if (savedDbId && !forceNew) {
                savedResp = await CapIAuAPI.updateTimeline(savedDbId, {
                    name: targetName,
                    description: seq.description || "Corte criado no editor",
                    cuts,
                    tracks,
                    fps,
                    width,
                    height,
                    kind: seq.getDbKind(),
                    parent_timeline_id: seq.parentTimelineDbId,
                    is_open: true,
                    tab_order: seq.tabOrder || 0,
                    is_active: seq.id === SEQUENCE_MANAGER.getActiveSequenceId(),
                    ui_state_json: uiStateJson,
                });
            } else {
                savedResp = await CapIAuAPI.saveTimeline(
                    STATE.currentProjectId,
                    targetName,
                    seq.description || "Corte criado no editor",
                    cuts,
                    tracks,
                    fps,
                    width,
                    height,
                    {
                        kind: seq.getDbKind(),
                        parent_timeline_id: seq.parentTimelineDbId,
                        is_open: true,
                        tab_order: seq.tabOrder || 0,
                        is_active: seq.id === SEQUENCE_MANAGER.getActiveSequenceId(),
                        ui_state_json: uiStateJson,
                    }
                );
                savedDbId = savedResp && (savedResp.timeline_id || savedResp.id);
            }

            if (savedDbId) {
                seq.dbUpdatedAt = savedResp?.timeline?.updated_at || savedResp?.timeline?.created_at || seq.dbUpdatedAt;
                seq.markSaved(savedDbId, { upToRevision: rev });
                this.scheduleSyncTabsStateToDb();
            }
            performAutosave();
            this.renderTabs();
            this.syncActiveTitleDisplay();

            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast(`Sequência "${targetName}" salva no projeto!`, "success", target);
            }
            return savedDbId;
        } catch (err) {
            console.error("[SequenceTabs] Erro ao salvar sequência:", err);
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Erro ao salvar sequência: " + (err?.message || ""), "warning", target);
            }
            return null;
        }
    }

    /**
     * Relê do banco uma sequência já aberta (ex.: depois de religar clipes offline).
     * Não toca em aba com alteração pendente: devolve false.
     */
    async recarregarDoBanco(timelineId) {
        const seq = SEQUENCE_MANAGER.findByDbId(Number(timelineId));
        if (!seq || seq.isDirty) return false;
        const detail = await CapIAuAPI.fetchTimelineDetail(seq.dbId);
        const dados = detail?.sequence;
        if (!dados) return false;
        if (Array.isArray(dados.tracks) && dados.tracks.length > 0) seq.setTracks(dados.tracks);
        seq.setCuts(seq.migrateCutsToAV(cortesDoBanco(dados.clips || [], seq.fps || 24)), { silent: true, preserveRevision: true });
        seq.dbUpdatedAt = detail.updated_at || detail.created_at || null;
        seq.markSaved(seq.dbId, { silent: true });
        if (SEQUENCE_MANAGER.getActiveSequenceId() === seq.id) SEQUENCE_MANAGER._emitActiveSequenceSwitchEvents(seq, null);
        performAutosave();
        this.renderTabs();
        return true;
    }

    /**
     * Renomeia uma sequência (em memória + PATCH no SQLite se já estiver salva).
     */
    async renameSequence(sequenceId, newName) {
        const seq = SEQUENCE_MANAGER.getSequence(sequenceId) || SEQUENCE_MANAGER.getActiveSequence();
        const clean = String(newName || "").trim();
        if (!seq || !clean || seq.name === clean) return seq;

        SEQUENCE_MANAGER.renameSequence(seq.id, clean, { markDirty: !seq.dbId });
        if (seq.dbId) {
            try {
                await CapIAuAPI.updateTimeline(seq.dbId, { name: clean });
            } catch (err) {
                console.warn("[SequenceTabs] Falha ao renomear sequência no banco:", err);
                seq.isDirty = true;
            }
        }
        performAutosave();
        this.renderTabs();
        this.syncActiveTitleDisplay();
        return seq;
    }

    /**
     * Fecha uma aba (mantendo a sequência salva no banco para reabrir depois).
     */
    async closeTab(sequenceId, { skipConfirm = false, anchorEl = null } = {}) {
        const seq = SEQUENCE_MANAGER.getSequence(sequenceId);
        if (!seq) return false;

        const nonGhostCount = SEQUENCE_MANAGER.listSequences().filter(s => !s.isGhostClone()).length;
        if (!seq.isGhostClone() && nonGhostCount <= 1) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("É necessário manter ao menos uma sequência aberta.", "info", anchorEl);
            }
            return false;
        }

        if (!skipConfirm && seq.isDirty && (seq.cuts || []).length > 0) {
            const ok = await (window.showConfirmModal || showConfirmModal)({
                target: anchorEl,
                title: "Fechar aba com alterações não salvas",
                message: `A sequência "${seq.name}" tem alterações ainda não salvas no banco.\n\nDeseja fechar a aba mesmo assim? (O rascunho não salvo será descartado.)`,
                confirmText: "Descartar e fechar",
                cancelText: "Cancelar",
                danger: true,
            });
            if (!ok) return false;
        }

        if (seq.dbId && !seq.isDirty) {
            this._persistUiStateForSequence(seq);
        }

        const removed = SEQUENCE_MANAGER.removeSequence(seq.id);
        if (!removed) return false;

        this.scheduleSyncTabsStateToDb();
        performAutosave();
        this.renderTabs();
        this.syncActiveTitleDisplay();
        return true;
    }

    async closeOtherTabs(keepSequenceId) {
        const keep = SEQUENCE_MANAGER.getSequence(keepSequenceId);
        if (!keep) return;
        const others = SEQUENCE_MANAGER.listSequences().filter(s => s.id !== keep.id);
        for (const other of others) {
            if (other.isDirty && (other.cuts || []).length > 0) {
                const ok = await this.closeTab(other.id, { skipConfirm: false });
                if (!ok) continue;
            } else {
                SEQUENCE_MANAGER.removeSequence(other.id);
            }
        }
        SEQUENCE_MANAGER.setActiveSequence(keep.id);
        this.scheduleSyncTabsStateToDb();
        performAutosave();
        this.renderTabs();
        this.syncActiveTitleDisplay();
    }

    async deleteSequenceFromDb(sequenceId, anchorEl = null) {
        const seq = SEQUENCE_MANAGER.getSequence(sequenceId);
        if (!seq || !seq.dbId) return false;

        const ok = await (window.showConfirmModal || showConfirmModal)({
            target: anchorEl,
            title: "Excluir sequência definitivamente",
            message: `Excluir "${seq.name}" permanentemente do banco de dados do projeto?\n\nEsta ação não pode ser desfeita.`,
            confirmText: "Excluir definitivamente",
            cancelText: "Cancelar",
            danger: true,
        });
        if (!ok) return false;

        const dbId = seq.dbId;
        try {
            await CapIAuAPI.deleteTimeline(dbId);
        } catch (err) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Erro ao excluir sequência: " + (err?.message || ""), "error", anchorEl);
            }
            return false;
        }

        const nonGhostCount = SEQUENCE_MANAGER.listSequences().filter(s => !s.isGhostClone()).length;
        if (!seq.isGhostClone() && nonGhostCount <= 1) {
            SEQUENCE_MANAGER.resetToSingleSequence({
                id: "seq_default",
                name: "Sequência Principal",
                kind: "edit",
                dbId: null,
            });
        } else {
            SEQUENCE_MANAGER.removeSequence(seq.id);
        }

        this.scheduleSyncTabsStateToDb();
        performAutosave();
        this.renderTabs();
        this.syncActiveTitleDisplay();

        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            window.showToast(`Sequência "${seq.name}" excluída do projeto.`, "info", anchorEl);
        }
        return true;
    }

    scheduleSyncTabsStateToDb() {
        if (this._syncTabsTimer) clearTimeout(this._syncTabsTimer);
        this._syncTabsTimer = setTimeout(() => {
            this._syncTabsTimer = null;
            this.syncTabsStateToDb();
        }, 220);
    }

    async syncTabsStateToDb() {
        const projectId = STATE.currentProjectId;
        if (!projectId) return;
        const list = SEQUENCE_MANAGER.listSequences();
        const openDbIds = list
            .map(s => s.dbId)
            .filter(id => id !== null && id !== undefined && Number.isFinite(Number(id)));
        const activeSeq = SEQUENCE_MANAGER.getActiveSequence();
        const activeDbId = (activeSeq && activeSeq.dbId) ? activeSeq.dbId : null;
        // Nunca sincroniza durante a hidratação nem antes dela terminar para este projeto:
        // uma lista vazia prematura fecharia todas as abas do projeto no banco.
        if (this._hydrating || this._hydratedProjectId !== Number(projectId)) return;
        // Lista vazia é legítima (última aba salva fechada): o backend fecha todas do projeto.
        // Exceção: se o fetch da hidratação falhou, não sabemos o estado real do banco.
        if (openDbIds.length === 0 && this._hydrateFetchFailed) return;
        try {
            await CapIAuAPI.syncTimelineTabsState(projectId, openDbIds, activeDbId);
        } catch (err) {
            // Não interrompe a edição offline
            console.debug("[SequenceTabs] syncTabsStateToDb ignorado:", err?.message || err);
        }
    }

    _persistUiStateForSequence(seq) {
        if (!seq || !seq.dbId) return;
        const dbId = seq.dbId;
        const payload = JSON.stringify(seq.buildUiStatePayload());
        CapIAuAPI.updateTimeline(dbId, { ui_state_json: payload })
            .then((resp) => {
                if (resp?.timeline?.updated_at) {
                    seq.dbUpdatedAt = resp.timeline.updated_at;
                }
            })
            .catch(() => {});
    }

    _scrollActiveTabIntoView() {
        const listEl = getActiveElement("sequence-tabs-list");
        if (!listEl) return;
        const activeEl = listEl.querySelector(".seq-tab-item.active");
        if (activeEl && typeof activeEl.scrollIntoView === "function") {
            try {
                activeEl.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
            } catch (_) {
                activeEl.scrollIntoView();
            }
        }
    }

    /**
     * Renderiza todas as abas abertas em `#sequence-tabs-list`.
     */
    renderTabs() {
        const listEl = getActiveElement("sequence-tabs-list");
        if (!listEl) return;
        const doc = listEl.ownerDocument || document;

        const sequences = SEQUENCE_MANAGER.listSequences();
        const activeId = SEQUENCE_MANAGER.getActiveSequenceId();
        const editableCount = sequences.filter(s => !s.isGhostClone()).length;

        listEl.innerHTML = "";

        sequences.forEach((seq) => {
            const isActive = seq.id === activeId;
            const isClone = seq.isGhostClone();
            const canClose = isClone || editableCount > 1;

            const tab = doc.createElement("div");
            tab.className = "seq-tab-item"
                + (isActive ? " active" : "")
                + (isClone ? " is-clone" : "")
                + (seq.isDirty ? " is-dirty" : "");
            tab.setAttribute("role", "tab");
            tab.setAttribute("aria-selected", isActive ? "true" : "false");
            tab.setAttribute("draggable", "true");
            tab.dataset.sequenceId = seq.id;
            if (seq.dbId !== null) tab.dataset.dbId = String(seq.dbId);
            tab.dataset.kind = isClone ? "ai_clone" : "sequence";

            const clipCount = Array.isArray(seq.cuts) ? seq.cuts.length : 0;
            const fpsLabel = seq.fps ? `${seq.fps}fps` : "24fps";
            const dirtyText = seq.isDirty ? " · Alterações não salvas" : "";
            const kindText = isClone ? " [Clone IA]" : "";
            tab.setAttribute(
                "data-tooltip",
                `${seq.name}${kindText} (${clipCount} clipe${clipCount === 1 ? "" : "s"} · ${fpsLabel}${dirtyText}) — Duplo clique para renomear`
            );

            // Dot / indicador semântico
            const dot = doc.createElement("span");
            dot.className = "seq-tab-dot";
            tab.appendChild(dot);

            if (isClone) {
                const badge = doc.createElement("span");
                badge.className = "seq-tab-clone-badge";
                badge.textContent = "IA";
                tab.appendChild(badge);
            }

            // Título (com renomeação inline ao dar duplo clique)
            const titleEl = doc.createElement("span");
            titleEl.className = "seq-tab-title";
            titleEl.textContent = seq.name || "Sequência";
            tab.appendChild(titleEl);

            if (seq.isDirty) {
                const dirtyDot = doc.createElement("span");
                dirtyDot.className = "seq-tab-dirty";
                dirtyDot.setAttribute("aria-label", "Alterações não salvas");
                tab.appendChild(dirtyDot);
            }

            if (canClose) {
                const closeBtn = doc.createElement("button");
                closeBtn.type = "button";
                closeBtn.className = "seq-tab-close";
                closeBtn.setAttribute("aria-label", `Fechar aba ${seq.name}`);
                closeBtn.setAttribute("data-tooltip", "Fechar aba (mantém salva no projeto)");
                closeBtn.innerHTML = '<svg width="8" height="8" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><line x1="2.5" y1="2.5" x2="9.5" y2="9.5"></line><line x1="9.5" y1="2.5" x2="2.5" y2="9.5"></line></svg>';
                closeBtn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    this.closeTab(seq.id, { anchorEl: closeBtn });
                });
                tab.appendChild(closeBtn);
            }

            // Ativar aba no clique
            tab.addEventListener("click", (e) => {
                if (e.target.closest(".seq-tab-close, .seq-tab-rename-input")) return;
                if (SEQUENCE_MANAGER.getActiveSequenceId() !== seq.id) {
                    SEQUENCE_MANAGER.setActiveSequence(seq.id);
                }
            });

            // Clique do meio fecha aba
            tab.addEventListener("auxclick", (e) => {
                if (e.button === 1 && canClose) {
                    e.preventDefault();
                    e.stopPropagation();
                    this.closeTab(seq.id, { anchorEl: tab });
                }
            });

            // Duplo clique abre renomeação inline (SKILL.md §10b)
            titleEl.addEventListener("dblclick", (e) => {
                e.preventDefault();
                e.stopPropagation();
                doc.defaultView?.getSelection?.()?.removeAllRanges();
                this.startInlineRename(seq.id, tab);
            });

            // Menu de contexto
            tab.addEventListener("contextmenu", (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.showTabContextMenu(seq.id, e.clientX, e.clientY, tab);
            });

            // Drag & Drop para reordenar abas
            tab.addEventListener("dragstart", (e) => {
                this._draggingSeqId = seq.id;
                tab.classList.add("dragging");
                try {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", seq.id);
                } catch (_) {}
            });

            tab.addEventListener("dragover", (e) => {
                if (!this._draggingSeqId || this._draggingSeqId === seq.id) return;
                e.preventDefault();
                tab.classList.add("drag-over");
            });

            tab.addEventListener("dragleave", () => {
                tab.classList.remove("drag-over");
            });

            tab.addEventListener("drop", (e) => {
                e.preventDefault();
                tab.classList.remove("drag-over");
                const draggedId = this._draggingSeqId;
                this._draggingSeqId = null;
                if (!draggedId || draggedId === seq.id) return;

                const ids = SEQUENCE_MANAGER.listSequences().map(s => s.id);
                const fromIdx = ids.indexOf(draggedId);
                const toIdx = ids.indexOf(seq.id);
                if (fromIdx < 0 || toIdx < 0) return;
                ids.splice(fromIdx, 1);
                ids.splice(toIdx, 0, draggedId);
                SEQUENCE_MANAGER.reorderSequences(ids);
                this.scheduleSyncTabsStateToDb();
                performAutosave();
            });

            tab.addEventListener("dragend", () => {
                this._draggingSeqId = null;
                tab.classList.remove("dragging");
                listEl.querySelectorAll(".seq-tab-item.drag-over").forEach(el => el.classList.remove("drag-over"));
            });

            listEl.appendChild(tab);
        });
    }

    /**
     * Renomeação inline na própria aba (SKILL.md §10b — sem prompt() intrusivo).
     */
    startInlineRename(sequenceId, tabEl = null) {
        const seq = SEQUENCE_MANAGER.getSequence(sequenceId);
        if (!seq) return;
        const listEl = getActiveElement("sequence-tabs-list");
        const tab = tabEl || (listEl && listEl.querySelector(`.seq-tab-item[data-sequence-id="${CSS.escape ? CSS.escape(seq.id) : seq.id}"]`));
        if (!tab) return;
        const titleEl = tab.querySelector(".seq-tab-title");
        if (!titleEl) return;

        const doc = tab.ownerDocument || document;
        this._renamingSeqId = seq.id;

        const input = doc.createElement("input");
        input.type = "text";
        input.className = "seq-tab-rename-input";
        input.value = seq.name || "";

        titleEl.style.display = "none";
        titleEl.insertAdjacentElement("afterend", input);

        let finished = false;
        const finish = (commit) => {
            if (finished) return;
            finished = true;
            this._renamingSeqId = null;
            const nextVal = input.value.trim();
            input.remove();
            titleEl.style.display = "";
            if (commit && nextVal && nextVal !== seq.name) {
                this.renameSequence(seq.id, nextVal);
            }
        };

        input.addEventListener("keydown", (e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
                e.preventDefault();
                finish(true);
            } else if (e.key === "Escape") {
                e.preventDefault();
                finish(false);
            }
        });
        input.addEventListener("mousedown", (e) => e.stopPropagation());
        input.addEventListener("click", (e) => e.stopPropagation());
        input.addEventListener("blur", () => finish(true));

        (doc.defaultView?.requestAnimationFrame || requestAnimationFrame)(() => {
            input.focus();
            input.select();
        });
    }

    /**
     * Flyout desacoplado do botão ▾ / clique direito no `+` (SKILL.md §14).
     */
    async toggleNewSequenceMenu(triggerBtn) {
        if (this._activeFlyout) {
            this._closeFlyout();
            return;
        }
        this._closeContextMenu();
        const doc = (triggerBtn && triggerBtn.ownerDocument) || this._getDoc();
        if (!doc) return;
        const tip = doc.getElementById("global-tooltip");
        if (tip) tip.classList.remove("visible");

        const flyout = doc.createElement("div");
        flyout.className = "seq-tabs-flyout";
        flyout.id = "seq-tabs-flyout";
        flyout.innerHTML = `
            <button type="button" class="seq-flyout-item" data-action="new">
                <i class="fa-solid fa-plus"></i>
                <span>Nova sequência vazia</span>
                <kbd>Ctrl+Alt+N</kbd>
            </button>
            <button type="button" class="seq-flyout-item" data-action="duplicate">
                <i class="fa-regular fa-clone"></i>
                <span>Duplicar sequência atual</span>
            </button>
            <button type="button" class="seq-flyout-item" data-action="clone">
                <i class="fa-solid fa-code-branch" style="color: var(--color-violet, #a78bfa);"></i>
                <span>Criar clone isolado (IA / revisão)</span>
            </button>
            <div class="seq-flyout-divider"></div>
            <div class="seq-flyout-section-title">Sequências salvas no projeto</div>
            <div class="seq-flyout-saved-list" id="seq-flyout-saved-list">
                <div class="seq-flyout-empty">Carregando…</div>
            </div>
        `;

        flyout.addEventListener("click", (e) => {
            const btn = e.target.closest(".seq-flyout-item");
            if (!btn) return;
            const action = btn.dataset.action;
            this._closeFlyout();
            if (action === "new") {
                this.createNewSequence({ activate: true, persist: true });
            } else if (action === "duplicate") {
                this.duplicateSequence(null, { asClone: false, activate: true, persist: true });
            } else if (action === "clone") {
                this.duplicateSequence(null, { asClone: true, activate: true, persist: true });
            } else if (action === "open-all") {
                abrirPainelTimelines(triggerBtn);
            } else if (action === "open-saved" && btn.dataset.timelineId) {
                this.openSavedTimeline(Number(btn.dataset.timelineId));
            }
        });

        doc.body.appendChild(flyout);
        this._activeFlyout = flyout;
        this._positionFloatingPanel(flyout, triggerBtn);

        // Popula sequências salvas do projeto
        const savedContainer = flyout.querySelector("#seq-flyout-saved-list");
        try {
            const timelines = await CapIAuAPI.fetchTimelines(STATE.currentProjectId);
            if (!this._activeFlyout || !savedContainer) return;
            if (!Array.isArray(timelines) || timelines.length === 0) {
                savedContainer.innerHTML = '<div class="seq-flyout-empty">Nenhuma sequência salva ainda.</div>';
            } else {
                savedContainer.innerHTML = [...timelines]
                    .sort((a, b) => _parseDbTimestampMs(b.updated_at || b.created_at) - _parseDbTimestampMs(a.updated_at || a.created_at))
                    .slice(0, 8).map(t => {
                    const isOpen = Boolean(SEQUENCE_MANAGER.findByDbId(t.id));
                    const isClone = t.kind === "ai_clone";
                    const clips = Number(t.clip_count || 0);
                    return `
                        <button type="button" class="seq-flyout-item seq-flyout-saved-row" data-action="open-saved" data-timeline-id="${Number(t.id)}">
                            <i class="fa-solid ${isClone ? "fa-code-branch" : "fa-film"}" style="color: ${isClone ? "#a78bfa" : "var(--accent, #06b6d4)"};"></i>
                            <span class="seq-flyout-saved-name">${_escapeHtml(t.name || `Sequência ${t.id}`)}</span>
                            <span class="seq-flyout-saved-meta">${clips}c${isOpen ? " · Aberta" : ""}</span>
                        </button>
                    `;
                }).join("") + `
                    <button type="button" class="seq-flyout-item" data-action="open-all">
                        <i class="fa-solid fa-folder-open"></i><span>Abrir timeline (${timelines.length})…</span>
                    </button>`;
                this._positionFloatingPanel(flyout, triggerBtn);
            }
        } catch (_) {
            if (savedContainer) {
                savedContainer.innerHTML = '<div class="seq-flyout-empty">Não foi possível listar sequências.</div>';
            }
        }
    }

    /**
     * Menu de contexto de clique direito em uma aba (desacoplado no body).
     */
    showTabContextMenu(sequenceId, clientX, clientY, anchorEl = null) {
        this.closePopups();
        const seq = SEQUENCE_MANAGER.getSequence(sequenceId);
        if (!seq) return;
        const doc = (anchorEl && anchorEl.ownerDocument) || this._getDoc();
        if (!doc) return;
        const tip = doc.getElementById("global-tooltip");
        if (tip) tip.classList.remove("visible");

        const editableCount = SEQUENCE_MANAGER.listSequences().filter(s => !s.isGhostClone()).length;
        const canClose = seq.isGhostClone() || editableCount > 1;
        const hasOthers = SEQUENCE_MANAGER.listSequences().length > 1;

        const menu = doc.createElement("div");
        menu.className = "seq-tabs-flyout seq-tab-context-menu";
        menu.innerHTML = `
            <button type="button" class="seq-flyout-item" data-action="rename">
                <i class="fa-solid fa-pen"></i><span>Renomear sequência</span>
            </button>
            <button type="button" class="seq-flyout-item" data-action="save">
                <i class="fa-solid fa-floppy-disk"></i><span>Salvar no projeto</span><kbd>Ctrl+S</kbd>
            </button>
            <button type="button" class="seq-flyout-item" data-action="save-as">
                <i class="fa-regular fa-floppy-disk"></i><span>Salvar como nova versão…</span>
            </button>
            <div class="seq-flyout-divider"></div>
            <button type="button" class="seq-flyout-item" data-action="duplicate">
                <i class="fa-regular fa-clone"></i><span>Duplicar sequência</span>
            </button>
            <button type="button" class="seq-flyout-item" data-action="clone">
                <i class="fa-solid fa-code-branch" style="color: #a78bfa;"></i><span>Criar clone isolado (IA)</span>
            </button>
            <div class="seq-flyout-divider"></div>
            <button type="button" class="seq-flyout-item" data-action="close" ${canClose ? "" : "disabled"}>
                <i class="fa-solid fa-xmark"></i><span>Fechar aba</span>
            </button>
            <button type="button" class="seq-flyout-item" data-action="close-others" ${hasOthers ? "" : "disabled"}>
                <i class="fa-regular fa-circle-xmark"></i><span>Fechar outras abas</span>
            </button>
            ${seq.dbId ? `
                <div class="seq-flyout-divider"></div>
                <button type="button" class="seq-flyout-item danger" data-action="delete">
                    <i class="fa-solid fa-trash-can"></i><span>Excluir do banco…</span>
                </button>
            ` : ""}
        `;

        menu.addEventListener("click", (e) => {
            const btn = e.target.closest(".seq-flyout-item");
            if (!btn || btn.disabled) return;
            const action = btn.dataset.action;
            this._closeContextMenu();
            if (action === "rename") {
                this.startInlineRename(seq.id, anchorEl);
            } else if (action === "save") {
                this.saveSequenceToDb(seq.id, { promptName: false, forceNew: false, anchorEl });
            } else if (action === "save-as") {
                this.saveSequenceToDb(seq.id, { promptName: true, forceNew: true, anchorEl });
            } else if (action === "duplicate") {
                this.duplicateSequence(seq.id, { asClone: false, activate: true, persist: true });
            } else if (action === "clone") {
                this.duplicateSequence(seq.id, { asClone: true, activate: true, persist: true });
            } else if (action === "close") {
                this.closeTab(seq.id, { anchorEl });
            } else if (action === "close-others") {
                this.closeOtherTabs(seq.id);
            } else if (action === "delete") {
                this.deleteSequenceFromDb(seq.id, anchorEl);
            }
        });

        doc.body.appendChild(menu);
        this._activeContextMenu = menu;

        const win = doc.defaultView || window;
        const rect = menu.getBoundingClientRect();
        const left = Math.max(8, Math.min((win.innerWidth || 1280) - rect.width - 8, clientX));
        let top = clientY;
        if (top + rect.height > (win.innerHeight || 720) - 8) {
            top = Math.max(8, clientY - rect.height);
        }
        menu.style.left = `${Math.round(left)}px`;
        menu.style.top = `${Math.round(top)}px`;
    }

    _positionFloatingPanel(panel, anchorEl) {
        if (!panel || !anchorEl) return;
        const doc = panel.ownerDocument || document;
        const win = doc.defaultView || window;
        const aRect = anchorEl.getBoundingClientRect();
        const pRect = panel.getBoundingClientRect();
        const vw = win.innerWidth || 1280;
        const vh = win.innerHeight || 720;

        let left = aRect.right - pRect.width;
        left = Math.max(8, Math.min(vw - pRect.width - 8, left));

        let top = aRect.bottom + 4;
        if (top + pRect.height > vh - 8) {
            top = Math.max(8, aRect.top - pRect.height - 4);
        }
        panel.style.left = `${Math.round(left)}px`;
        panel.style.top = `${Math.round(top)}px`;
    }
}

export const SEQUENCE_TABS_MANAGER = new SequenceTabsManager();

export function initSequenceTabs() {
    return SEQUENCE_TABS_MANAGER.init();
}
