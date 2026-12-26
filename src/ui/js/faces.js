import { STATE } from "./state.js";
import { CapIAuAPI } from "./api.js";
import { parseQuery, evaluateAST } from "./searchParser.js";
import { getActiveElement } from "./workspaceManager.js";
import { showPromptDialog, showConfirmModal } from "./dialogs.js";

// Este código roda na janela principal mesmo quando a aba de Rostos está destacada.
// prompt/alert/confirm globais abririam no editor (atrás) — abre na janela que tem o foco.
function dialogWin() {
    for (const name in window.popoutWindows) {
        const win = window.popoutWindows[name];
        try {
            if (win && !win.closed && win.document.hasFocus()) return win;
        } catch (err) {}
    }
    return window;
}
const prompt = async (message, defaultValue = "", target = null) => {
    return (window.showPromptDialog || showPromptDialog)({
        title: "Identificação / Rótulo",
        message: message,
        defaultValue: defaultValue,
        targetEl: target
    });
};
const alert = (msg) => {
    if (typeof window !== "undefined" && typeof window.showToast === "function") {
        window.showToast(msg, "info");
    } else {
        dialogWin().alert(msg);
    }
};
const confirm = async (message, target = null) => {
    return (window.showConfirmModal || showConfirmModal)({
        title: "Confirmação de Rostos & Nomes",
        message: message,
        confirmText: "Confirmar",
        cancelText: "Cancelar",
        danger: true,
        target: target
    });
};

// Modais que acompanham a aba de Rostos quando ela é destacada.
const FACE_MODAL_IDS = [
    "face-group-manager-modal",
    "fullscreen-faces-disambiguation",
    "face-disambiguation-modal",
    "names-manager-modal",
    "entities-manager-modal",
    "face-inspector-overlay"
];

export class FaceManager {
    static bindToolbarEvents(rootDoc = null) {
        const doc = rootDoc || (getActiveElement("sidebar-left")?.ownerDocument) || document;

        const btnCluster = doc.getElementById("btn-cluster-faces") || getActiveElement("btn-cluster-faces");
        if (btnCluster && !btnCluster._hasFaceClusterListener) {
            btnCluster._hasFaceClusterListener = true;
            btnCluster.addEventListener("click", () => this.triggerClustering());
        }

        const toggle = doc.getElementById("clustering-settings-toggle") || getActiveElement("clustering-settings-toggle");
        const panel = doc.getElementById("clustering-settings-panel") || getActiveElement("clustering-settings-panel");
        if (toggle && panel && !toggle._hasFaceToggleListener) {
            toggle._hasFaceToggleListener = true;
            toggle.addEventListener("click", () => {
                const curPanel = doc.getElementById("clustering-settings-panel") || getActiveElement("clustering-settings-panel");
                if (!curPanel) return;
                const isOpen = curPanel.style.display === "flex";
                curPanel.style.display = isOpen ? "none" : "flex";
                const icon = toggle.querySelector(".toggle-icon");
                if (icon) {
                    icon.style.transform = isOpen ? "rotate(0deg)" : "rotate(180deg)";
                }
            });
        }

        const epsInput = doc.getElementById("input-clustering-eps") || getActiveElement("input-clustering-eps");
        const epsVal = doc.getElementById("val-clustering-eps") || getActiveElement("val-clustering-eps");
        if (epsInput && epsVal && !epsInput._hasFaceEpsListener) {
            epsInput._hasFaceEpsListener = true;
            epsInput.addEventListener("input", () => {
                const curVal = doc.getElementById("val-clustering-eps") || getActiveElement("val-clustering-eps");
                if (curVal) curVal.textContent = epsInput.value;
            });
            epsInput.addEventListener("dblclick", () => {
                epsInput.value = 0.38;
                const curVal = doc.getElementById("val-clustering-eps") || getActiveElement("val-clustering-eps");
                if (curVal) curVal.textContent = "0.38";
            });
        }

        const btnSyncEnrich = doc.getElementById("btn-sync-enrich") || getActiveElement("btn-sync-enrich");
        if (btnSyncEnrich && !btnSyncEnrich._hasFaceSyncListener) {
            btnSyncEnrich._hasFaceSyncListener = true;
            btnSyncEnrich.addEventListener("click", () => this.triggerManualEnrichment());
        }

        const btnFullscreen = doc.getElementById("btn-fullscreen-faces") || getActiveElement("btn-fullscreen-faces");
        if (btnFullscreen && !btnFullscreen._hasFaceFsListener) {
            btnFullscreen._hasFaceFsListener = true;
            btnFullscreen.addEventListener("click", () => this.openFullscreenDisambiguation());
        }

        const btnManageNames = doc.getElementById("btn-manage-names") || getActiveElement("btn-manage-names");
        if (btnManageNames && !btnManageNames._hasFaceManageListener) {
            btnManageNames._hasFaceManageListener = true;
            btnManageNames.addEventListener("click", () => this.openNamesManagerModal());
        }
    }

    static getActiveDoc() {
        const leftSidebar = getActiveElement("sidebar-left");
        if (leftSidebar && leftSidebar.ownerDocument) {
            return leftSidebar.ownerDocument;
        }
        return document;
    }

    static getActiveWin() {
        const doc = this.getActiveDoc();
        return doc.defaultView || window;
    }

    /**
     * Acha o modal onde quer que ele esteja. Guarda a referência: quando a janela destacada
     * fecha, ela já saiu de window.popoutWindows e só a referência alcança o modal.
     */
    static findModal(id, extraDoc = null) {
        if (!this._modalEls) this._modalEls = {};
        const el = getActiveElement(id) || extraDoc?.getElementById(id) || this._modalEls[id];
        if (el) this._modalEls[id] = el;
        return el;
    }

    static adoptModals(targetDoc) {
        if (!targetDoc || targetDoc === document) return;
        FACE_MODAL_IDS.forEach(id => {
            const el = this.findModal(id, targetDoc);
            if (el && el.ownerDocument !== targetDoc) {
                try {
                    targetDoc.adoptNode(el);
                    targetDoc.body.appendChild(el);
                } catch (err) {
                    console.warn("[FaceManager] Erro ao adotar modal no popout:", id, err);
                }
            }
        });
    }

    static restoreModals(mainDoc = document) {
        // Os modais vão para onde a aba de Rostos está agora. Se ela continua destacada em outra
        // janela (ex.: devolveu só a Biblioteca), ficam lá; senão voltam ao editor principal.
        const facesDoc = getActiveElement("tab-faces")?.ownerDocument;
        const targetDoc = facesDoc && facesDoc.defaultView && !facesDoc.defaultView.closed ? facesDoc : mainDoc;
        FACE_MODAL_IDS.forEach(id => {
            const el = this.findModal(id);
            if (el && el.ownerDocument !== targetDoc) {
                try {
                    targetDoc.adoptNode(el);
                    targetDoc.body.appendChild(el);
                } catch (err) {
                    console.warn("[FaceManager] Erro ao restaurar modal para o doc principal:", id, err);
                }
            }
        });
    }

    static bindKeyboardEvents(win) {
        if (!win || win._hasFaceKeyboardListener) return;
        win._hasFaceKeyboardListener = true;
        win.addEventListener("keydown", (e) => {
            this.handleKeyboard(e, win);
        }, { capture: true });
        win.addEventListener("keyup", (e) => {
            if (e.code === "Space" || e.key === " ") {
                if (this.fiSpace) {
                    this.fiSpace = false;
                    this.fiPanning = false;
                    this._inspectorEl?.querySelector(".fi-media")?.classList.remove("space-mode", "is-panning");
                }
            }
        }, { capture: true });
    }

    static handleKeyboard(e, targetWin = window) {
        const doc = targetWin?.document || document;

        // Com o Inspetor aberto, ele captura a navegação — mesmo com foco num
        // input e independente do estado dos modais atrás dele.
        if (this.inspectorCard) {
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.closeInspector(); return true; }
            if (e.key === "a" || e.key === "A") { e.preventDefault(); e.stopPropagation(); this.advanceInspector(); return true; }
            if (e.key === "s" || e.key === "S") { e.preventDefault(); e.stopPropagation(); this.regressInspector(); return true; }
            
            // Na Fase 3 (Dinâmica Temporal)
            if (this.inspectorState === 3 && this._temporalData) {
                if (this._temporalData.type === "photo") {
                    if (e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
                        e.preventDefault(); e.stopPropagation();
                        this.stepInspector(e.key === "ArrowLeft" ? -1 : 1);
                        return true;
                    }
                    if (e.key === "ArrowLeft") { e.preventDefault(); e.stopPropagation(); this.stepFilmstrip(-1); return true; }
                    if (e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); this.stepFilmstrip(1); return true; }
                } else if (this._temporalData.type === "video") {
                    if (e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
                        e.preventDefault(); e.stopPropagation();
                        this.stepInspector(e.key === "ArrowLeft" ? -1 : 1);
                        return true;
                    }
                    if (e.key === "ArrowLeft") { e.preventDefault(); e.stopPropagation(); this.scrubVideoDelta(-0.1); return true; }
                    if (e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); this.scrubVideoDelta(0.1); return true; }
                    if (e.code === "Space" || e.key === " ") {
                        e.preventDefault(); e.stopPropagation();
                        this.toggleVideoLoop();
                        return true;
                    }
                }
            }

            if (e.key === "ArrowLeft")  { e.preventDefault(); e.stopPropagation(); this.stepInspector(-1); return true; }
            if (e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); this.stepInspector(1);  return true; }
            if (e.code === "Space" || e.key === " ") {
                // Segurar espaço = modo mover (arraste). keyup limpa o modo.
                e.preventDefault(); e.stopPropagation();
                if (!this.fiSpace) {
                    this.fiSpace = true;
                    this._inspectorEl?.querySelector(".fi-media")?.classList.add("space-mode");
                }
                return true;
            }
            return true; // enquanto inspeciona, o Inspetor consome as demais teclas
        }

        const fsModal = getActiveElement("fullscreen-faces-disambiguation");
        const diagModal = getActiveElement("face-disambiguation-modal");
        const groupModal = getActiveElement("face-group-manager-modal");
        const namesModal = getActiveElement("names-manager-modal");
        const entitiesModal = getActiveElement("entities-manager-modal");
        const isFsOpen = fsModal && fsModal.style.display !== "none";
        const isDiagOpen = diagModal && diagModal.style.display !== "none";
        const isGroupOpen = groupModal && groupModal.style.display !== "none";
        const isNamesOpen = namesModal && namesModal.style.display !== "none";
        const isEntitiesOpen = entitiesModal && entitiesModal.style.display !== "none";

        // Se o usuário pressionar Escape em algum dos modais de rostos / entidades:
        if (e.key === "Escape") {
            if (isGroupOpen) { e.preventDefault(); e.stopPropagation(); this.closeGroupManagerModal(); return true; }
            if (isNamesOpen) { e.preventDefault(); e.stopPropagation(); this.closeNamesManagerModal(); return true; }
            if (isEntitiesOpen) { e.preventDefault(); e.stopPropagation(); if (window.EntityManager) window.EntityManager.closeEntitiesModal(); return true; }
            if (isFsOpen) { e.preventDefault(); e.stopPropagation(); this.closeFullscreenDisambiguation(); return true; }
            if (isDiagOpen) { e.preventDefault(); e.stopPropagation(); this.closeDisambiguationModal(); return true; }
        }

        const isFacesTabActive = !!(
            doc.querySelector("#sidebar-left #tab-faces.active") ||
            getActiveElement("sidebar-left")?.querySelector("#tab-faces.active")
        );

        if (!isFsOpen && !isDiagOpen && !isGroupOpen && !isNamesOpen && !isEntitiesOpen && !isFacesTabActive) {
            return false;
        }

        // Ignore if typing in an input/textarea/select
        const activeEl = doc.activeElement || document.activeElement;
        const activeTag = activeEl?.tagName;
        if (activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT" || activeEl?.isContentEditable) {
            return false;
        }

        // Ctrl+A / Cmd+A no gerenciador de grupo de rostos: seleciona / desseleciona todos
        if (isGroupOpen && (e.ctrlKey || e.metaKey) && (e.key === "a" || e.key === "A")) {
            e.preventDefault(); e.stopPropagation();
            const grid = groupModal?.querySelector("#group-manager-faces-grid");
            const cards = Array.from(grid?.querySelectorAll(".group-manager-face-card") || []);
            if (cards.length > 0) {
                const allSelected = cards.every(c => c.classList.contains("selected"));
                const targetState = !allSelected;
                cards.forEach(c => {
                    c.classList.toggle("selected", targetState);
                    const badge = c.querySelector(".group-manager-face-select-badge i");
                    if (badge) badge.style.display = targetState ? "block" : "none";
                });
                this.updateGroupManagerBulkBar();
            }
            return true;
        }

        // Card alvo: o que está sob o mouse (hoveredCard) ou selecionado
        let targetCard = this.hoveredCard;
        if (!targetCard) {
            const docList = [doc];
            if (!docList.includes(document)) docList.push(document);
            for (const name in window.popoutWindows) {
                const pWin = window.popoutWindows[name];
                if (pWin && !pWin.closed && pWin.document && !docList.includes(pWin.document)) {
                    docList.push(pWin.document);
                }
            }
            const selector = ".fullscreen-face-card:hover, .disambiguation-item:hover, .group-manager-face-card:hover, .face-cluster-card:hover, .fullscreen-face-card.selected, .disambiguation-item.selected, .group-manager-face-card.selected, .face-cluster-card.selected";
            for (const d of docList) {
                try {
                    const found = d.querySelector(selector);
                    if (found) { targetCard = found; break; }
                } catch (_) {}
            }
        }

        // Atalho 'a' / 'A': abre o Inspetor de Rosto no card alvo (apenas sem modificadores)
        if ((e.key === "a" || e.key === "A") && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if (targetCard) {
                e.preventDefault(); e.stopPropagation();
                this.openInspector(targetCard);
                return true;
            }
        }

        const selected = doc.querySelectorAll(".fullscreen-face-card.selected");
        if (selected.length > 0 && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== "a" && e.key !== "A") {
            const bulkInput = getActiveElement("bulk-face-input");
            if (bulkInput) {
                bulkInput.focus();
                bulkInput.value = e.key;
                e.preventDefault(); e.stopPropagation();
                bulkInput.dispatchEvent(new Event('input', { bubbles: true }));
                return true;
            }
        }

        return false;
    }

    static onPopoutReady(win) {
        if (!win || !win.document) return;
        this.adoptModals(win.document);
        this.bindToolbarEvents(win.document);
        this.bindKeyboardEvents(win);
        this.updateSpeakersDatalist(this.allSpeakers || []);
        const activeTab = win.document.querySelector("#sidebar-left .tab-content.active")?.id;
        if (activeTab === "tab-faces" || !this.allClusters) {
            this.loadFaceClusters();
        } else {
            this.renderFaceClusters();
        }
    }

    static onPopoutRestored() {
        this.restoreModals(document);
        this.bindToolbarEvents(document);
        this.updateSpeakersDatalist(this.allSpeakers || []);
        const activeTab = document.querySelector("#sidebar-left .tab-content.active")?.id;
        if (activeTab === "tab-faces" || !this.allClusters) {
            this.loadFaceClusters();
        } else {
            this.renderFaceClusters();
        }
    }

    static init() {
        this.bindToolbarEvents(document);
        this.bindKeyboardEvents(window);

        const btnCloseFullscreen = getActiveElement("btn-close-fullscreen-faces");
        if (btnCloseFullscreen) {
            btnCloseFullscreen.addEventListener("click", () => this.closeFullscreenDisambiguation());
        }

        // Close disambiguation modal event
        const btnCloseDisambiguation = getActiveElement("btn-close-disambiguation");
        if (btnCloseDisambiguation) {
            btnCloseDisambiguation.addEventListener("click", () => this.closeDisambiguationModal());
        }

        // --- Group Manager Modal Bindings ---
        const btnCloseGroupManager = getActiveElement("btn-close-group-manager");
        if (btnCloseGroupManager) {
            btnCloseGroupManager.addEventListener("click", () => this.closeGroupManagerModal());
        }

        const btnGroupDissolveAll = getActiveElement("btn-group-dissolve-all");
        if (btnGroupDissolveAll) {
            btnGroupDissolveAll.addEventListener("click", () => this.dissolveGroup(this.activeGroupCluster));
        }

        const btnGroupConfirmAll = getActiveElement("btn-group-confirm-all");
        if (btnGroupConfirmAll) {
            btnGroupConfirmAll.addEventListener("click", () => this.confirmGroup(this.activeGroupCluster));
        }

        const btnGroupBulkDissociate = getActiveElement("btn-group-bulk-dissociate");
        if (btnGroupBulkDissociate) {
            btnGroupBulkDissociate.addEventListener("click", () => this.dissociateSelectedFaces(this.activeGroupCluster));
        }

        const btnGroupBulkReassign = getActiveElement("btn-group-bulk-reassign");
        if (btnGroupBulkReassign) {
            btnGroupBulkReassign.addEventListener("click", () => this.reassignSelectedFaces(this.activeGroupCluster));
        }

        const btnGroupBulkReject = getActiveElement("btn-group-bulk-reject");
        if (btnGroupBulkReject) {
            btnGroupBulkReject.addEventListener("click", () => this.rejectSelectedFaces(this.activeGroupCluster));
        }

        // --- Reassign Modal Bindings ---
        const btnCloseReassign = getActiveElement("btn-close-reassign");
        if (btnCloseReassign) {
            btnCloseReassign.addEventListener("click", () => this.closeReassignModal());
        }
        const btnReassignCancel = getActiveElement("btn-reassign-cancel");
        if (btnReassignCancel) {
            btnReassignCancel.addEventListener("click", () => this.closeReassignModal());
        }
        const selectReassign = getActiveElement("reassign-name-select");
        const inputReassign = getActiveElement("reassign-name-input");
        if (selectReassign && inputReassign) {
            selectReassign.addEventListener("change", () => {
                if (selectReassign.value) {
                    inputReassign.value = selectReassign.value;
                }
            });
        }
        const btnReassignConfirm = getActiveElement("btn-reassign-confirm");
        if (btnReassignConfirm) {
            btnReassignConfirm.addEventListener("click", () => this.confirmReassignFaces());
        }

        // --- Names Manager Bindings ---
        const btnCloseNamesManager = getActiveElement("btn-close-names-manager");
        if (btnCloseNamesManager) {
            btnCloseNamesManager.addEventListener("click", () => this.closeNamesManagerModal());
        }

        const searchNamesManager = getActiveElement("names-manager-search");
        if (searchNamesManager) {
            searchNamesManager.addEventListener("input", () => this.loadNamesManagerList());
        }

        const chkSelectAll = getActiveElement("chk-names-select-all");
        if (chkSelectAll) {
            chkSelectAll.addEventListener("change", () => {
                const modal = getActiveElement("names-manager-modal");
                const checkboxes = modal ? modal.querySelectorAll(".name-select-checkbox") : [];
                checkboxes.forEach(cb => cb.checked = chkSelectAll.checked);
                this.updateNamesBulkActionsBar();
            });
        }

        const btnBulkDelete = getActiveElement("btn-names-bulk-delete");
        if (btnBulkDelete) {
            btnBulkDelete.addEventListener("click", () => this.handleNamesBulkDelete());
        }

        const btnBulkMerge = getActiveElement("btn-names-bulk-merge");
        if (btnBulkMerge) {
            btnBulkMerge.addEventListener("click", () => this.handleNamesBulkMerge());
        }

        // Listen for project change to load face clusters
        STATE.on("elencoAtualizado", () => this.loadFaceClusters()); // quem veio dos créditos já aparece ao nomear
        STATE.on("projectChanged", () => {
            this.allClusters = null;
            this.loadFaceClusters();
            this.closeFullscreenDisambiguation();
            this.closeGroupManagerModal();
        });

        // Listen for tab switch to tab-faces to ensure data is loaded and rendered
        STATE.on("leftTabChanged", (tabId) => {
            if (tabId === "tab-faces") {
                if (!this.allClusters) {
                    this.loadFaceClusters();
                } else {
                    this.renderFaceClusters();
                }
            }
        });
        
        // Initial load
        this.loadFaceClusters();
    }


    static async triggerClustering() {
        const btnCluster = getActiveElement("btn-cluster-faces");
        if (!btnCluster) return;

        const epsInput = getActiveElement("input-clustering-eps");
        const minSamplesInput = getActiveElement("input-clustering-min-samples");
        const lockChk = getActiveElement("chk-clustering-lock-labeled");

        const eps = epsInput ? parseFloat(epsInput.value) : 0.38;
        const minSamples = minSamplesInput ? parseInt(minSamplesInput.value) : 3;
        const lockLabeled = lockChk ? lockChk.checked : true;

        const originalText = btnCluster.innerHTML;
        btnCluster.disabled = true;
        btnCluster.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span class="btn-text">Agrupando...</span>';

        try {
            const res = await CapIAuAPI.clusterFaces(STATE.currentProjectId, eps, minSamples, lockLabeled);
            console.log("[FaceManager] Clustering result:", res);
            alert(`Clustering concluído com sucesso!\nFaces total: ${res.total_faces}\nAgrupadas: ${res.clustered_faces}\nNovos grupos: ${res.clusters_created}\nRuídos: ${res.noise_faces}`);
            await this.loadFaceClusters();
        } catch (e) {
            console.error("[FaceManager] Error clustering faces:", e);
            alert("Erro ao executar o clustering de rostos.");
        } finally {
            btnCluster.disabled = false;
            btnCluster.innerHTML = originalText;
        }
    }

    static async triggerManualEnrichment() {
        const btnSync = getActiveElement("btn-sync-enrich");
        if (!btnSync) return;

        const projectId = STATE.currentProjectId;
        if (!projectId) {
            alert("Selecione um projeto ativo primeiro.");
            return;
        }

        const isSyncActive = btnSync.getAttribute("data-sync-active") === "true";
        if (isSyncActive) {
            if (await confirm("Deseja cancelar a sincronização de descrições em andamento?")) {
                try {
                    btnSync.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Cancelando...';
                    await CapIAuAPI.cancelEnrichment(projectId);
                    if (window.showToast) window.showToast("Solicitado cancelamento da sincronização.", "info");
                } catch (e) {
                    console.error("[FaceManager] Erro ao cancelar sincronização:", e);
                    alert("Erro ao cancelar sincronização.");
                }
            }
            return;
        }

        try {
            const res = await CapIAuAPI.enrichProject(projectId);
            console.log("[FaceManager] Manual enrichment triggered:", res);
            if (window.showToast) {
                window.showToast("Sincronização iniciada! Acompanhe o progresso na aba 'Tarefas'.", "success");
            } else {
                alert("Sincronização iniciada com sucesso! Você pode acompanhar o progresso das descrições na aba 'Tarefas'.");
            }
        } catch (e) {
            console.error("[FaceManager] Error triggering manual enrichment:", e);
            alert("Erro ao disparar a sincronização.");
        }
    }

    static async loadFaceClusters() {
        const container = getActiveElement("face-clusters-list");
        if (container) {
            container.innerHTML = '<div class="empty-state-text"><i class="fa-solid fa-spinner fa-spin"></i> Carregando grupos de rostos...</div>';
        }

        try {
            const projectId = STATE.currentProjectId;
            if (!projectId) {
                if (container) container.innerHTML = '<div class="empty-state-text">Selecione um projeto ativo.</div>';
                return;
            }

            const [clusters, speakers, elenco] = await Promise.all([
                CapIAuAPI.fetchFaceClusters(projectId),
                CapIAuAPI.fetchProjectSpeakers(projectId).catch(() => []),
                CapIAuAPI.fetchEntities(projectId).catch(() => null)
            ]);
            this.setElenco(elenco?.entities || []);

            this.allClusters = clusters;
            this.allSpeakers = speakers;

            // Update global datalist for speakers autocompletion
            this.updateSpeakersDatalist(speakers);

            this.renderFaceClusters();
        } catch (e) {
            console.error("[FaceManager] Error loading face clusters:", e);
            const currentContainer = getActiveElement("face-clusters-list");
            if (currentContainer) {
                currentContainer.innerHTML = '<div class="empty-state-text">Erro ao carregar os grupos de rostos.</div>';
            }
        }
    }

    static renderFaceClusters() {
        const container = getActiveElement("face-clusters-list");
        if (!container) return;

        const clusters = this.allClusters || [];
        container.innerHTML = "";
        
        if (clusters.length === 0) {
            container.innerHTML = '<div class="empty-state-text">Nenhum rosto agrupado ainda. Clique em "Agrupar Rostos" acima.</div>';
            return;
        }

        const searchInput = getActiveElement("library-search-input");
        // Aba destacada numa janela (F5b) usa a busca própria dela.
        const query = window.dockTabSearchQuery?.("tab-faces") ?? (searchInput ? searchInput.value.trim() : "");
        
        let filtered = clusters;
        if (query) {
            const ast = parseQuery(query);
            if (ast) {
                filtered = clusters.filter(cluster => evaluateAST(ast, cluster, "tab-faces"));
            }
        }

        if (filtered.length === 0) {
            container.innerHTML = '<div class="empty-state-text">Nenhum grupo de rosto encontrado.</div>';
            return;
        }

        const doc = container.ownerDocument || document;

        filtered.forEach(cluster => {
            const card = doc.createElement("div");
            card.className = "face-cluster-card";
            card.dataset.clusterId = cluster.cluster_id;
            card.dataset.faceId = cluster.rep_face_id;

            card.addEventListener("mouseenter", () => { FaceManager.hoveredCard = card; });
            card.addEventListener("mouseleave", () => { if (FaceManager.hoveredCard === card) FaceManager.hoveredCard = null; });

            const thumbUrl = `/api/faces/face/${cluster.rep_face_id}/thumbnail`;
            const occurrencesText = cluster.occurrences === 1 ? "1 aparição" : `${cluster.occurrences} aparições`;

            // If name is the placeholder (e.g. Pessoa Desconhecida...), show empty input value or placeholder
            const isPlaceholder = cluster.name && cluster.name.startsWith("Pessoa Desconhecida");
            const inputValue = isPlaceholder ? "" : (cluster.name || "");
            const inputPlaceholder = isPlaceholder ? cluster.name : "Quem é esta pessoa?";

            card.innerHTML = `
                <img class="face-cluster-thumb" loading="lazy" src="${thumbUrl}" alt="Crop do rosto" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2248%22 height=%2248%22><rect width=%2248%22 height=%2248%22 fill=%22%23222%22/><text x=%2250%%22 y=%2250%%22 font-size=%2216%22 text-anchor=%22middle%22 dy=%22.3em%22 fill=%22%23666%22>?</text></svg>'">
                <div class="face-cluster-info">
                    <div class="face-cluster-meta">
                        <span class="face-cluster-id">Grupo ${cluster.cluster_id + 1}</span>
                        <span class="face-cluster-count">${occurrencesText}</span>
                    </div>
                    <input class="face-cluster-input" type="text" list="speakers-datalist" value="${inputValue}" placeholder="${inputPlaceholder}">
                </div>
            `;

            const inputEl = card.querySelector(".face-cluster-input");
            
            // Handle naming change
            let isChanging = false;
            const saveName = async () => {
                if (isChanging) return;
                const newName = inputEl.value.trim();
                const oldName = cluster.name;
                
                // Don't save if empty or same
                if (newName === (isPlaceholder ? "" : oldName)) return;

                isChanging = true;
                try {
                    const res = await CapIAuAPI.labelFace(cluster.rep_face_id, newName);
                    if (res && res.status === "conflict") {
                        // Revert input value before modal
                        inputEl.value = isPlaceholder ? "" : oldName;
                        
                        // Open Conflict / Disambiguation Modal
                        this.openDisambiguationModal({
                            faceId: cluster.rep_face_id,
                            currentClusterId: res.current_cluster_id,
                            existingClusterId: res.existing_cluster_id,
                            targetName: res.target_name
                        });
                    } else {
                        // Success, reload
                        await this.loadFaceClusters();
                    }
                } catch (e) {
                    console.error("[FaceManager] Error labeling face:", e);
                    alert("Erro ao salvar o nome.");
                } finally {
                    isChanging = false;
                }
            };

            inputEl.addEventListener("keydown", (e) => {
                if (e.key === "Enter") {
                    inputEl.blur();
                }
            });
            inputEl.addEventListener("blur", saveName);

            // Click card (outside input) to manage/edit group
            card.addEventListener("click", (e) => {
                if (e.target.closest(".face-cluster-input")) return;
                this.openGroupManagerModal(cluster);
            });

            container.appendChild(card);
        });
    }

    /** Quem é cada nome da lista de sugestões: "Elenco · faz Karin". Rejeitado em Entidades não é sugerido. */
    static setElenco(entidades) {
        const papel = {};
        for (const e of entidades) if (e.linked_entity_name) papel[e.linked_entity_name] = e.name;
        this.elenco = new Map(entidades.map(e => [e.name, {
            rejeitado: e.status === "rejected",
            rotulo: e.realm === "story" && e.entity_type === "person"
                ? `personagem${e.linked_entity_name ? ` de ${e.linked_entity_name}` : ""}`
                : [e.role, papel[e.name] && `faz ${papel[e.name]}`].filter(Boolean).join(" · ")
        }]));
    }

    static updateSpeakersDatalist(speakers) {
        if (speakers) this.allSpeakers = speakers;
        const targetSpeakers = this.allSpeakers || [];

        const docs = [document];
        for (const name in window.popoutWindows) {
            const win = window.popoutWindows[name];
            if (win && !win.closed && win.document && !docs.includes(win.document)) {
                docs.push(win.document);
            }
        }

        docs.forEach(doc => {
            try {
                let datalist = doc.getElementById("speakers-datalist");
                if (!datalist) {
                    datalist = doc.createElement("datalist");
                    datalist.id = "speakers-datalist";
                    doc.body.appendChild(datalist);
                }
                datalist.innerHTML = "";
                
                const cleanSpeakers = Array.from(new Set(targetSpeakers))
                    .filter(s => s && !s.startsWith("Pessoa Desconhecida") && !s.startsWith("SPEAKER_") && !this.elenco?.get(s)?.rejeitado);

                cleanSpeakers.forEach(speaker => {
                    const option = doc.createElement("option");
                    option.value = speaker;
                    const rotulo = this.elenco?.get(speaker)?.rotulo;
                    if (rotulo) option.label = rotulo;
                    datalist.appendChild(option);
                });
            } catch (err) {
                console.warn("[FaceManager] Erro ao sincronizar speakers-datalist:", err);
            }
        });
    }

    // Modal de Desambiguação
    static async openDisambiguationModal({ faceId, currentClusterId, existingClusterId, targetName }) {
        const doc = this.getActiveDoc();
        this.adoptModals(doc);
        const modal = doc.getElementById("face-disambiguation-modal") || getActiveElement("face-disambiguation-modal");
        const grid = doc.getElementById("disambiguation-faces-grid") || getActiveElement("disambiguation-faces-grid");
        const infoText = doc.getElementById("disambiguation-info-text") || getActiveElement("disambiguation-info-text");
        
        if (!modal || !grid || !infoText) return;

        try { (doc.defaultView || window).focus(); } catch (e) {}

        infoText.textContent = `O nome "${targetName}" já está associado a outro grupo de rostos (Grupo ${existingClusterId + 1}). Escolha os rostos do Grupo ${currentClusterId + 1} abaixo que pertencem a "${targetName}" para fazer a reassociação, ou clique em "Fusão Total" para unir os grupos por completo.`;
        grid.innerHTML = '<div style="grid-column: 1/-1; text-align: center; padding: var(--sp-20); color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin"></i> Carregando rostos...</div>';
        
        modal.style.display = "flex";

        try {
            const faces = await CapIAuAPI.fetchClusterFaces(STATE.currentProjectId, currentClusterId);
            grid.innerHTML = "";

            if (!faces || faces.length === 0) {
                grid.innerHTML = '<div style="grid-column: 1/-1; text-align: center; padding: var(--sp-20); color: var(--text-muted);">Nenhum rosto encontrado no cluster.</div>';
                return;
            }

            const itemDoc = grid.ownerDocument || doc;
            faces.forEach(face => {
                const item = itemDoc.createElement("div");
                item.className = "disambiguation-item selected"; // selected by default
                item.dataset.faceId = face.id;

                const thumbUrl = `/api/faces/face/${face.id}/thumbnail`;
                
                // Meta description context (video filename or photo name + timestamp)
                let metaText = "";
                if (face.photo_id !== null) {
                    metaText = `Foto ID ${face.photo_id}`;
                } else if (face.video_id !== null) {
                    metaText = `Frame ${face.timestamp}s`;
                }

                item.innerHTML = `
                    <img src="${thumbUrl}" alt="Face Crop" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2290%22 height=%2290%22><rect width=%2290%22 height=%2290%22 fill=%22%23222%22/><text x=%2250%%22 y=%2250%%22 font-size=%2224%22 text-anchor=%22middle%22 dy=%22.3em%22 fill=%22%23666%22>?</text></svg>'">
                    <div class="disambiguation-checkbox"><i class="fa-solid fa-check"></i></div>
                    <div class="disambiguation-item-meta">${metaText}</div>
                `;

                item.addEventListener("click", () => {
                    item.classList.toggle("selected");
                });

                item.addEventListener("mouseenter", () => { FaceManager.hoveredCard = item; });
                item.addEventListener("mouseleave", () => { if (FaceManager.hoveredCard === item) FaceManager.hoveredCard = null; });

                grid.appendChild(item);
            });


            // Bind action buttons
            const btnFuseAll = modal.querySelector("#btn-disambiguation-fuse-all") || getActiveElement("btn-disambiguation-fuse-all");
            const btnApproveSelected = modal.querySelector("#btn-disambiguation-approve") || getActiveElement("btn-disambiguation-approve");

            if (btnFuseAll && btnApproveSelected) {
                // Remove existing listeners by replacing buttons
                const newBtnFuseAll = btnFuseAll.cloneNode(true);
                const newBtnApproveSelected = btnApproveSelected.cloneNode(true);

                btnFuseAll.parentNode.replaceChild(newBtnFuseAll, btnFuseAll);
                btnApproveSelected.parentNode.replaceChild(newBtnApproveSelected, btnApproveSelected);

                newBtnFuseAll.addEventListener("click", async () => {
                    if (await confirm(`Deseja realmente fundir TODOS os rostos do Grupo ${currentClusterId + 1} com o Grupo ${existingClusterId + 1} sob o nome "${targetName}"?`)) {
                        try {
                            await CapIAuAPI.mergeClusters(STATE.currentProjectId, currentClusterId, existingClusterId, targetName);
                            this.closeDisambiguationModal();
                            await this.loadFaceClusters();
                        } catch (e) {
                            console.error("[FaceManager] Error merging clusters:", e);
                            alert("Erro ao realizar fusão dos clusters.");
                        }
                    }
                });

                newBtnApproveSelected.addEventListener("click", async () => {
                    const selectedItems = grid.querySelectorAll(".disambiguation-item.selected");
                    const faceIds = Array.from(selectedItems).map(item => parseInt(item.dataset.faceId));

                    if (faceIds.length === 0) {
                        alert("Selecione pelo menos um rosto para reassociar, ou feche a tela.");
                        return;
                    }

                    try {
                        await CapIAuAPI.reassignFaces(STATE.currentProjectId, faceIds, existingClusterId, targetName);
                        this.closeDisambiguationModal();
                        await this.loadFaceClusters();
                    } catch (e) {
                        console.error("[FaceManager] Error reassigning faces:", e);
                        alert("Erro ao reatribuir rostos selecionados.");
                    }
                });
            }

        } catch (e) {
            console.error("[FaceManager] Error loading cluster faces for disambiguation:", e);
            grid.innerHTML = '<div style="grid-column: 1/-1; text-align: center; padding: var(--sp-20); color: var(--color-red);">Erro ao carregar faces do grupo.</div>';
        }
    }

    static closeDisambiguationModal() {
        const modal = getActiveElement("face-disambiguation-modal") || document.getElementById("face-disambiguation-modal");
        if (modal) modal.style.display = "none";
    }

    // Intercept responses from external files (like library.js)
    static async handleLabelResponse(res, faceId, successCallback) {
        if (res && res.status === "conflict") {
            this.openDisambiguationModal({
                faceId: faceId,
                currentClusterId: res.current_cluster_id,
                existingClusterId: res.existing_cluster_id,
                targetName: res.target_name
            });
            // We register a temporary event or callback when modal is closed/resolved
            const checkClose = setInterval(() => {
                const modal = getActiveElement("face-disambiguation-modal") || document.getElementById("face-disambiguation-modal");
                if (modal && modal.style.display === "none") {
                    clearInterval(checkClose);
                    if (successCallback) successCallback();
                }
            }, 500);
        } else {
            if (successCallback) successCallback();
        }
    }

    static async openFullscreenDisambiguation() {
        const doc = this.getActiveDoc();
        this.adoptModals(doc);
        const modal = doc.getElementById("fullscreen-faces-disambiguation") || getActiveElement("fullscreen-faces-disambiguation");
        const grid = doc.getElementById("fullscreen-faces-grid") || getActiveElement("fullscreen-faces-grid");
        if (!modal || !grid) return;
        
        try { (doc.defaultView || window).focus(); } catch (e) {}

        modal.style.display = "flex";
        grid.innerHTML = '<div style="grid-column: 1/-1; text-align: center; padding: var(--sp-40); color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin fa-2x"></i><p style="margin-top:var(--sp-10);">Carregando rostos do projeto...</p></div>';
        
        // Oculta a barra de ações em massa inicialmente
        const bulkBar = modal.querySelector("#fullscreen-bulk-actions-bar") || getActiveElement("fullscreen-bulk-actions-bar");
        if (bulkBar) bulkBar.style.display = "none";
        
        const btnBulkApply = modal.querySelector("#btn-bulk-apply") || getActiveElement("btn-bulk-apply");
        if (btnBulkApply && !btnBulkApply._hasBulkApplyListener) {
            btnBulkApply._hasBulkApplyListener = true;
            btnBulkApply.addEventListener("click", () => this.applyBulkLabel());
        }
        const btnBulkReject = modal.querySelector("#btn-bulk-reject") || getActiveElement("btn-bulk-reject");
        if (btnBulkReject && !btnBulkReject._hasBulkRejectListener) {
            btnBulkReject._hasBulkRejectListener = true;
            btnBulkReject.addEventListener("click", () => this.applyBulkReject());
        }
        // Suporte para Enter no campo bulk
        const bulkInput = modal.querySelector("#bulk-face-input") || getActiveElement("bulk-face-input");
        if (bulkInput && !bulkInput._hasBulkInputListener) {
            bulkInput._hasBulkInputListener = true;
            bulkInput.addEventListener("keydown", (e) => {
                if (e.key === "Enter") {
                    this.applyBulkLabel();
                }
            });
        }
        
        try {
            const projectId = STATE.currentProjectId;
            const faces = await CapIAuAPI.fetchUnlabeledFaces(projectId);
            this.renderFullscreenFaces(faces);
        } catch (e) {
            console.error("[FaceManager] Error fetching unlabeled faces:", e);
            grid.innerHTML = '<div style="grid-column: 1/-1; text-align: center; padding: var(--sp-40); color: var(--color-red);"><i class="fa-solid fa-triangle-exclamation fa-2x"></i><p style="margin-top:var(--sp-10);">Erro ao carregar os rostos para desambiguação.</p></div>';
        }
    }

    static renderFullscreenFaces(faces) {
        const grid = getActiveElement("fullscreen-faces-grid") || document.getElementById("fullscreen-faces-grid");
        if (!grid) return;

        // Remove old load-more container if present
        const oldLoadMore = grid.parentElement?.querySelector("#fullscreen-load-more-container") || getActiveElement("fullscreen-load-more-container");
        if (oldLoadMore) oldLoadMore.remove();

        this.unlabeledFaces = faces || [];
        this.currentPage = 0;
        this.pageSize = 60;
        this.lastClickedFaceId = null; // Track for Shift+Click selection

        grid.innerHTML = "";
        this.renderNextPage();
    }

    static renderNextPage() {
        const grid = getActiveElement("fullscreen-faces-grid") || document.getElementById("fullscreen-faces-grid");
        if (!grid) return;

        // Remove old load-more button if it exists
        const oldLoadMore = grid.parentElement?.querySelector("#fullscreen-load-more-container") || getActiveElement("fullscreen-load-more-container");
        if (oldLoadMore) oldLoadMore.remove();

        const startIdx = this.currentPage * this.pageSize;
        const endIdx = startIdx + this.pageSize;
        const pageFaces = this.unlabeledFaces.slice(startIdx, endIdx);

        if (pageFaces.length === 0 && this.currentPage === 0) {
            grid.innerHTML = `
                <div style="grid-column: 1/-1; text-align: center; padding: var(--sp-56); color: var(--text-muted);">
                    <i class="fa-solid fa-circle-check fa-4x" style="color: var(--color-emerald); margin-bottom: var(--sp-20);"></i>
                    <h3 style="font-size: var(--fs-18); color: var(--text-primary); margin: 0 0 var(--sp-8) 0;">Tudo limpo!</h3>
                    <p style="margin: 0; font-size: var(--fs-13);">Todos os rostos detectados no projeto já foram identificados.</p>
                </div>
            `;
            return;
        }

        const doc = grid.ownerDocument || document;
        pageFaces.forEach(face => {
            const card = doc.createElement("div");
            card.className = "fullscreen-face-card";
            card.dataset.faceId = face.id;
            card.dataset.clusterId = face.cluster_id;

            const thumbUrl = `/api/faces/face/${face.id}/thumbnail`;
            
            let metaText = "Desconhecido";
            if (face.photo_id !== null) {
                metaText = `Foto ID ${face.photo_id}`;
            } else if (face.video_id !== null) {
                metaText = `Depoimento/B-Roll | Frame ${face.timestamp}s`;
            }

            const isPlaceholder = face.name && face.name.startsWith("Pessoa Desconhecida");
            const inputValue = isPlaceholder ? "" : (face.name || "");
            const inputPlaceholder = isPlaceholder ? face.name : "Quem é esta pessoa?";

            card.innerHTML = `
                <div class="fullscreen-face-select-badge">
                    <i class="fa-solid fa-check" style="color: #000; font-size: var(--fs-10); display: none;"></i>
                </div>
                <div class="fullscreen-face-thumb-container">
                    <img class="fullscreen-face-thumb" src="${thumbUrl}" alt="Rosto" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%22120%22 height=%22120%22><rect width=%22120%22 height=%22120%22 fill=%22%23222%22/><text x=%2250%%22 y=%2250%%22 font-size=%2224%22 text-anchor=%22middle%22 dy=%22.3em%22 fill=%22%23666%22>?</text></svg>'">
                </div>
                <div class="fullscreen-face-meta" title="${metaText}">${metaText}</div>
                <div class="fullscreen-face-input-wrapper" style="display:flex; gap:var(--sp-6); margin-top:var(--sp-4); width:100%;">
                    <input class="fullscreen-face-input" type="text" list="speakers-datalist" value="${inputValue}" placeholder="${inputPlaceholder}" style="flex:1;">
                    <button class="btn-reject-face" title="Não relevante / Não é rosto" style="background:var(--t-tint-3, rgba(239, 68, 68, 0.15)); border:1px solid var(--t-line-strong, rgba(239, 68, 68, 0.4)); color:#ef4444; border-radius:6px; width:34px; height:32px; display:flex; align-items:center; justify-content:center; cursor:pointer; transition:all 0.2s;">
                        <i class="fa-solid fa-ban"></i>
                    </button>
                </div>
            `;

            card.addEventListener("mouseenter", () => {
                FaceManager.hoveredCard = card;
                const selectEl = doc.getElementById("select-hover-delay") || getActiveElement("select-hover-delay");
                const hoverDelay = selectEl ? parseInt(selectEl.value) : 2000;
                
                if (hoverDelay >= 999999) return; // Desativado
                // Não mostrar popover de hover enquanto o Inspetor ('a') estiver aberto
                if (FaceManager.inspectorCard) return;

                hoverTimeout = setTimeout(() => {
                    if (FaceManager.inspectorCard) return;
                    FaceManager.showContextPreview(face, card);
                }, hoverDelay);
            });
            card.addEventListener("mouseleave", () => {
                if (FaceManager.hoveredCard === card) FaceManager.hoveredCard = null;
                clearTimeout(hoverTimeout);
                FaceManager.hideContextPreview();
            });

            const inputEl = card.querySelector(".fullscreen-face-input");

            const btnReject = card.querySelector(".btn-reject-face");
            
            let isChanging = false;

            btnReject.addEventListener("click", async (e) => {
                e.stopPropagation();
                if (isChanging) return;
                
                const objectName = await prompt("Esta detecção não é um rosto. Se for um objeto relevante (ex: Abajur, Cadeira, Microfone), digite o nome do objeto. Caso contrário, deixe em branco para marcar apenas como Não Relevante:\n(Clique em Cancelar para desistir)");
                if (objectName === null) return;
                
                isChanging = true;
                try {
                    const res = await CapIAuAPI.rejectFace(face.id, objectName.trim());
                    if (res && res.status === "success") {
                        card.classList.add("fade-out");
                        setTimeout(() => {
                            card.remove();
                            if (grid.querySelectorAll(".fullscreen-face-card").length === 0) {
                                if (this.currentPage * this.pageSize < this.unlabeledFaces.length) {
                                    this.renderNextPage();
                                } else {
                                    this.renderFullscreenFaces([]);
                                }
                            }
                        }, 300);
                        this.loadFaceClusters();
                        if (STATE.activeVideo) {
                            STATE.emit("videoFacesUpdated", STATE.activeVideo.id);
                        }
                    }
                } catch (err) {
                    console.error("Erro ao rejeitar rosto:", err);
                    alert("Erro ao descartar detecção.");
                } finally {
                    isChanging = false;
                }
            });

            const saveName = async () => {
                if (isChanging) return;
                const newName = inputEl.value.trim();
                const oldName = face.name;

                if (newName === (isPlaceholder ? "" : oldName)) return;

                isChanging = true;
                try {
                    const res = await CapIAuAPI.labelFace(face.id, newName);
                    if (res && res.status === "conflict") {
                        inputEl.value = isPlaceholder ? "" : oldName;
                        
                        this.openDisambiguationModal({
                            faceId: face.id,
                            currentClusterId: res.current_cluster_id,
                            existingClusterId: res.existing_cluster_id,
                            targetName: res.target_name
                        });
                        
                        // Listen for modal resolution to potentially remove card
                        const checkClose = setInterval(() => {
                            const modal = getActiveElement("face-disambiguation-modal") || document.getElementById("face-disambiguation-modal");
                            if (modal && modal.style.display === "none") {
                                clearInterval(checkClose);
                                if (face.cluster_id !== null && face.cluster_id !== undefined && face.cluster_id >= 0) {
                                    FaceManager.removeCardsByClusterId(face.cluster_id);
                                } else {
                                    card.classList.add("fade-out");
                                    setTimeout(() => {
                                        card.remove();
                                        if (grid.querySelectorAll(".fullscreen-face-card").length === 0) {
                                            if (this.currentPage * this.pageSize < this.unlabeledFaces.length) {
                                                this.renderNextPage();
                                            } else {
                                                this.renderFullscreenFaces([]);
                                            }
                                        }
                                    }, 300);
                                }
                            }
                        }, 500);
                    } else {
                        // Success animation
                        if (face.cluster_id !== null && face.cluster_id !== undefined && face.cluster_id >= 0) {
                            FaceManager.removeCardsByClusterId(face.cluster_id);
                        } else {
                            card.classList.add("fade-out");
                            setTimeout(() => {
                                card.remove();
                                if (grid.querySelectorAll(".fullscreen-face-card").length === 0) {
                                    if (this.currentPage * this.pageSize < this.unlabeledFaces.length) {
                                        this.renderNextPage();
                                    } else {
                                        this.renderFullscreenFaces([]);
                                    }
                                }
                            }, 300);
                        }
                    }
                } catch (e) {
                    console.error("[FaceManager] Error labeling face in fullscreen:", e);
                    alert("Erro ao salvar o nome.");
                } finally {
                    isChanging = false;
                }
            };

            inputEl.addEventListener("keydown", (e) => {
                if (e.key === "Enter") {
                    inputEl.blur();
                }
            });
            inputEl.addEventListener("blur", saveName);

            // Toggle seleção ao clicar no card (fora do input e do botão de banir)
            card.addEventListener("click", (e) => {
                if (e.target.closest(".fullscreen-face-input-wrapper")) return;

                const cards = Array.from(grid.querySelectorAll(".fullscreen-face-card"));
                const currentIdx = cards.indexOf(card);
                
                if (e.shiftKey && this.lastClickedFaceId !== null) {
                    const lastCard = cards.find(c => c.dataset.faceId == this.lastClickedFaceId);
                    const lastIdx = cards.indexOf(lastCard);
                    if (lastIdx !== -1 && currentIdx !== -1) {
                        const start = Math.min(lastIdx, currentIdx);
                        const end = Math.max(lastIdx, currentIdx);
                        const targetState = !card.classList.contains("selected");
                        
                        for (let i = start; i <= end; i++) {
                            const c = cards[i];
                            c.classList.toggle("selected", targetState);
                            const badge = c.querySelector(".fullscreen-face-select-badge");
                            const icon = badge.querySelector("i");
                            if (targetState) {
                                badge.style.background = "var(--accent)";
                                badge.style.borderColor = "var(--accent)";
                                icon.style.display = "block";
                                c.style.outline = "2px solid var(--accent)";
                            } else {
                                badge.style.background = "rgba(0,0,0,0.6)";
                                badge.style.borderColor = "rgba(255,255,255,0.3)";
                                icon.style.display = "none";
                                c.style.outline = "none";
                            }
                        }
                    }
                } else {
                    card.classList.toggle("selected");
                    const selectBadge = card.querySelector(".fullscreen-face-select-badge");
                    const checkIcon = selectBadge.querySelector("i");
                    if (card.classList.contains("selected")) {
                        selectBadge.style.background = "var(--accent)";
                        selectBadge.style.borderColor = "var(--accent)";
                        checkIcon.style.display = "block";
                        card.style.outline = "2px solid var(--accent)";
                    } else {
                        selectBadge.style.background = "rgba(0,0,0,0.6)";
                        selectBadge.style.borderColor = "rgba(255,255,255,0.3)";
                        checkIcon.style.display = "none";
                        card.style.outline = "none";
                    }
                }

                this.lastClickedFaceId = face.id;
                this.updateBulkActionsBar();
            });

            // Hover para exibir contexto (imagem cheia ou clip de vídeo)
            let hoverTimeout;

            grid.appendChild(card);
        });

        this.currentPage++;

        // Add the "Load More" button if there are more faces
        if (endIdx < this.unlabeledFaces.length) {
            const doc = grid.ownerDocument || document;
            const container = doc.createElement("div");
            container.id = "fullscreen-load-more-container";
            container.style.cssText = "grid-column: 1/-1; display: flex; justify-content: center; padding: 20px 0; margin-top: 10px;";
            
            const btn = doc.createElement("button");
            btn.className = "btn-secondary";
            btn.style.cssText = "padding: 10px 24px; font-size: var(--fs-13); font-weight: 600; cursor: pointer; border-color: var(--t-line-strong, rgba(6, 182, 212, 0.3)); color: var(--accent);";
            btn.innerHTML = `<i class="fa-solid fa-angles-down"></i> Carregar Mais Rostos (${this.unlabeledFaces.length - endIdx} restantes)`;
            
            btn.addEventListener("click", () => this.renderNextPage());
            container.appendChild(btn);
            
            grid.appendChild(container);
        }
    }

    static removeCardsByClusterId(clusterId) {
        if (clusterId === null || clusterId === undefined || clusterId === "" || clusterId < 0) return;
        const grid = getActiveElement("fullscreen-faces-grid") || document.getElementById("fullscreen-faces-grid");
        if (!grid) return;
        const cards = Array.from(grid.querySelectorAll(".fullscreen-face-card"));
        const cardsToRemove = cards.filter(c => c.dataset.clusterId == clusterId);
        
        if (cardsToRemove.length === 0) return;
        
        cardsToRemove.forEach(c => c.classList.add("fade-out"));
        setTimeout(() => {
            cardsToRemove.forEach(c => c.remove());
            if (grid.querySelectorAll(".fullscreen-face-card").length === 0) {
                if (FaceManager.currentPage * FaceManager.pageSize < FaceManager.unlabeledFaces.length) {
                    FaceManager.renderNextPage();
                } else {
                    FaceManager.renderFullscreenFaces([]);
                }
            }
        }, 300);
    }

    static updateBulkActionsBar() {
        const modal = getActiveElement("fullscreen-faces-disambiguation") || document.getElementById("fullscreen-faces-disambiguation");
        const selectedCards = modal ? modal.querySelectorAll(".fullscreen-face-card.selected") : document.querySelectorAll(".fullscreen-face-card.selected");
        const count = selectedCards.length;
        const bar = modal?.querySelector("#fullscreen-bulk-actions-bar") || getActiveElement("fullscreen-bulk-actions-bar");
        const countEl = modal?.querySelector("#bulk-select-count") || getActiveElement("bulk-select-count");
        
        if (!bar || !countEl) return;

        if (count > 0) {
            bar.style.display = "flex";
            countEl.textContent = `${count} ${count === 1 ? 'item selecionado' : 'itens selecionados'}`;
        } else {
            bar.style.display = "none";
        }
    }

    static async applyBulkLabel() {
        const modal = getActiveElement("fullscreen-faces-disambiguation") || document.getElementById("fullscreen-faces-disambiguation");
        const inputEl = modal?.querySelector("#bulk-face-input") || getActiveElement("bulk-face-input");
        const newName = inputEl ? inputEl.value.trim() : "";
        if (!newName) {
            alert("Por favor, digite o nome da pessoa/objeto.");
            return;
        }

        const selectedCards = Array.from(modal ? modal.querySelectorAll(".fullscreen-face-card.selected") : document.querySelectorAll(".fullscreen-face-card.selected"));
        if (selectedCards.length === 0) return;

        const btnApply = modal?.querySelector("#btn-bulk-apply") || getActiveElement("btn-bulk-apply");
        if (btnApply) {
            btnApply.disabled = true;
            btnApply.textContent = "Aplicando...";
        }

        const projectId = STATE.currentProjectId;
        let successCount = 0;
        let errorCount = 0;

        const processedClusters = new Set();
        for (const card of selectedCards) {
            const faceId = parseInt(card.dataset.faceId);
            const clusterId = parseInt(card.dataset.clusterId);
            try {
                const res = await CapIAuAPI.labelFace(faceId, newName);
                if (res && res.status === "conflict") {
                    // Se houver conflito, faz a mesclagem automática do cluster de origem com o destino
                    const srcCluster = res.current_cluster_id;
                    const destCluster = res.existing_cluster_id;
                    if (srcCluster !== null && destCluster !== null && srcCluster !== destCluster) {
                        await CapIAuAPI.mergeClusters(projectId, srcCluster, destCluster, newName);
                    }
                    if (srcCluster !== null && srcCluster !== undefined && srcCluster >= 0) {
                        processedClusters.add(srcCluster);
                    }
                } else {
                    if (clusterId !== null && clusterId !== undefined && clusterId >= 0) {
                        processedClusters.add(clusterId);
                    }
                }
                successCount++;
                card.classList.add("fade-out");
                setTimeout(() => card.remove(), 300);
            } catch (err) {
                console.error("Erro ao aplicar nome no rosto:", faceId, err);
                errorCount++;
            }
        }

        // Remove any other cards on the screen that belong to the processed clusters
        for (const cid of processedClusters) {
            FaceManager.removeCardsByClusterId(cid);
        }

        if (btnApply) {
            btnApply.disabled = false;
            btnApply.textContent = "Aplicar";
        }
        if (inputEl) inputEl.value = "";

        // Oculta a barra de ações em massa
        const bulkBar = modal?.querySelector("#fullscreen-bulk-actions-bar") || getActiveElement("fullscreen-bulk-actions-bar");
        if (bulkBar) bulkBar.style.display = "none";

        // Se sobrar nenhum card, exibe o empty state
        setTimeout(() => {
            const grid = modal?.querySelector("#fullscreen-faces-grid") || getActiveElement("fullscreen-faces-grid");
            if (grid && grid.children.length === 0) {
                this.renderFullscreenFaces([]);
            }
        }, 350);

        // Recarregar os clusters no fundo para manter em sincronia
        this.loadFaceClusters();
        
        // Dispara evento global para que o player e visão também atualizem se estiverem exibindo este vídeo
        if (STATE.activeVideo) {
            STATE.emit("videoFacesUpdated", STATE.activeVideo.id);
        }
    }

    static async applyBulkReject() {
        const modal = getActiveElement("fullscreen-faces-disambiguation") || document.getElementById("fullscreen-faces-disambiguation");
        const selectedCards = Array.from(modal ? modal.querySelectorAll(".fullscreen-face-card.selected") : document.querySelectorAll(".fullscreen-face-card.selected"));
        if (selectedCards.length === 0) return;

        const objectName = await prompt(`As ${selectedCards.length} detecções selecionadas não são rostos. Se forem o mesmo objeto relevante (ex: Abajur, Cadeira, Microfone), digite o nome do objeto. Caso contrário, deixe em branco para marcar todas como Não Relevante:\n(Clique em Cancelar para desistir)`);
        if (objectName === null) return;

        const btnReject = modal?.querySelector("#btn-bulk-reject") || getActiveElement("btn-bulk-reject");
        if (btnReject) {
            btnReject.disabled = true;
            btnReject.textContent = "Descartando...";
        }

        let successCount = 0;
        let errorCount = 0;

        for (const card of selectedCards) {
            const faceId = parseInt(card.dataset.faceId);
            try {
                const res = await CapIAuAPI.rejectFace(faceId, objectName.trim());
                if (res && res.status === "success") {
                    successCount++;
                    card.classList.add("fade-out");
                    setTimeout(() => card.remove(), 300);
                }
            } catch (err) {
                console.error("Erro ao rejeitar rosto em lote:", faceId, err);
                errorCount++;
            }
        }

        if (btnReject) {
            btnReject.disabled = false;
            btnReject.textContent = "Descartar";
        }

        // Oculta a barra de ações em massa
        const bulkBar = modal?.querySelector("#fullscreen-bulk-actions-bar") || getActiveElement("fullscreen-bulk-actions-bar");
        if (bulkBar) bulkBar.style.display = "none";

        // Se sobrar nenhum card, exibe o empty state
        setTimeout(() => {
            const grid = modal?.querySelector("#fullscreen-faces-grid") || getActiveElement("fullscreen-faces-grid");
            if (grid && grid.children.length === 0) {
                this.renderFullscreenFaces([]);
            }
        }, 350);

        this.loadFaceClusters();
        
        if (STATE.activeVideo) {
            STATE.emit("videoFacesUpdated", STATE.activeVideo.id);
        }
    }

    static showContextPreview(face, card) {
        const doc = card?.ownerDocument || this.getActiveDoc() || document;
        const win = doc.defaultView || window;
        let popover = doc.getElementById("fullscreen-face-context-popover") || getActiveElement("fullscreen-face-context-popover");
        if (!popover) {
            popover = doc.createElement("div");
            popover.id = "fullscreen-face-context-popover";
            popover.style.position = "fixed";
            popover.style.zIndex = "25000";
            popover.style.background = "var(--t-surface-1, rgba(10, 8, 14, 0.95))";
            popover.style.border = "1px solid rgba(6, 182, 212, 0.5)";
            popover.style.borderRadius = "12px";
            popover.style.boxShadow = "0 10px 40px rgba(0,0,0,0.8)";
            popover.style.padding = "10px";
            popover.style.width = "320px";
            popover.style.display = "flex";
            popover.style.flexDirection = "column";
            popover.style.gap = "8px";
            popover.style.pointerEvents = "none"; // Evita interferir no mouseleave
            doc.body.appendChild(popover);
        } else if (popover.ownerDocument !== doc) {
            try {
                doc.adoptNode(popover);
                doc.body.appendChild(popover);
            } catch (e) {}
        }

        const cardRect = card.getBoundingClientRect();
        let left = cardRect.right + 15;
        if (left + 340 > win.innerWidth) {
            left = cardRect.left - 340; 
        }
        let top = cardRect.top + (cardRect.height - 240) / 2;
        if (top < 10) top = 10;
        if (top + 240 > win.innerHeight) top = win.innerHeight - 250;

        popover.style.left = `${left}px`;
        popover.style.top = `${top}px`;
        popover.style.display = "flex";

        popover.innerHTML = `
            <div style="font-size:var(--fs-10); color:var(--text-secondary); text-transform:uppercase; font-weight:600; display:flex; align-items:center; gap:var(--sp-4);">
                <i class="fa-solid fa-eye" style="color:var(--accent);"></i> Visualização do Contexto
            </div>
            <div id="popover-media-container" style="width:100%; height:180px; border-radius:6px; overflow:hidden; background:#000; position:relative; display:flex; align-items:center; justify-content:center;">
                <div class="loading-state-text" style="font-size:var(--fs-11);">Carregando mídia...</div>
            </div>
            <div style="font-size:var(--fs-10); color:var(--text-muted); text-align:center; font-style:italic;">
                ${face.photo_id ? 'Foto original completa' : `Vídeo no frame ${face.timestamp}s`}
            </div>
        `;

        const mediaContainer = popover.querySelector("#popover-media-container");

        if (face.photo_id) {
            let src = face.photo_proxy_path || face.photo_filepath;
            if (!src || (!src.startsWith("http") && !src.startsWith("/"))) {
                src = `/originals/${face.photo_filename}`;
            }
            mediaContainer.innerHTML = `
                <img src="${src}" style="width:100%; height:100%; object-fit:contain;">
            `;
        } else if (face.video_id) {
            let src = face.video_filepath;
            if (face.video_proxy_path) {
                src = face.video_proxy_path;
            } else {
                const isRemote = src && (src.startsWith("http") || src.startsWith("/proxies/") || src.startsWith("/"));
                if (!isRemote) {
                    src = `/originals/${face.video_filename}`;
                }
            }
            
            const videoEl = doc.createElement("video");
            videoEl.src = src;
            videoEl.style.width = "100%";
            videoEl.style.height = "100%";
            videoEl.style.objectFit = "contain";
            videoEl.muted = true;
            videoEl.playsInline = true;
            
            const ts = parseFloat(face.timestamp) || 0.0;
            const startTime = Math.max(0.0, ts - 2.0);
            
            videoEl.addEventListener("loadedmetadata", () => {
                videoEl.currentTime = startTime;
                videoEl.play().catch(e => console.warn("Erro ao reproduzir preview:", e));
            });

            videoEl.addEventListener("timeupdate", () => {
                if (videoEl.currentTime >= ts + 3.0) {
                    videoEl.currentTime = startTime;
                }
            });

            mediaContainer.innerHTML = "";
            mediaContainer.appendChild(videoEl);
        }
    }

    static hideContextPreview() {
        const popover = getActiveElement("fullscreen-face-context-popover") || document.getElementById("fullscreen-face-context-popover");
        if (popover) {
            popover.style.display = "none";
            popover.innerHTML = "";
        }
    }

    static closeFullscreenDisambiguation() {
        const modal = getActiveElement("fullscreen-faces-disambiguation") || document.getElementById("fullscreen-faces-disambiguation");
        if (modal) modal.style.display = "none";
        this.loadFaceClusters();
    }

    // --- GERENCIADOR DE GRUPO DE ROSTOS ---
    static async openGroupManagerModal(cluster) {
        const doc = this.getActiveDoc();
        this.adoptModals(doc);
        const modal = doc.getElementById("face-group-manager-modal") || getActiveElement("face-group-manager-modal");
        const grid = doc.getElementById("group-manager-faces-grid") || getActiveElement("group-manager-faces-grid");
        const title = modal?.querySelector("#group-manager-title") || getActiveElement("group-manager-title");
        const countVal = modal?.querySelector("#group-manager-count-val") || getActiveElement("group-manager-count-val");
        const bulkBar = modal?.querySelector("#group-manager-bulk-bar") || getActiveElement("group-manager-bulk-bar");
        
        if (!modal || !grid) return;
        
        try { (doc.defaultView || window).focus(); } catch (e) {}

        modal.style.display = "flex";
        if (bulkBar) bulkBar.style.display = "none";
        
        this.lastClickedGroupFaceId = null; // Reset for Shift+Click selection
        
        const clusterNameDisplay = (cluster.name && !cluster.name.startsWith("Pessoa Desconhecida")) ? cluster.name : `Grupo ${cluster.cluster_id + 1}`;
        if (title) title.textContent = `Gerenciar Rostos: ${clusterNameDisplay}`;
        if (countVal) countVal.textContent = cluster.occurrences;
        
        grid.innerHTML = '<div style="grid-column: 1/-1; text-align: center; padding: var(--sp-40); color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin fa-2x"></i><p style="margin-top:var(--sp-10);">Carregando rostos do grupo...</p></div>';
        
        this.activeGroupCluster = cluster;
        
        try {
            const faces = await CapIAuAPI.fetchClusterFaces(STATE.currentProjectId, cluster.cluster_id, cluster.name || "");
            this.renderGroupManagerFaces(faces, cluster);
        } catch (e) {
            console.error("Erro ao carregar faces do grupo:", e);
            grid.innerHTML = '<div style="grid-column: 1/-1; text-align: center; padding: var(--sp-20); color: var(--color-red);">Erro ao carregar faces do grupo.</div>';
        }
    }

    static closeGroupManagerModal() {
        const modal = getActiveElement("face-group-manager-modal") || document.getElementById("face-group-manager-modal");
        if (modal) modal.style.display = "none";
        this.activeGroupCluster = null;
        this.closeReassignModal();
    }

    static renderGroupManagerFaces(faces, cluster) {
        const grid = getActiveElement("group-manager-faces-grid") || document.getElementById("group-manager-faces-grid");
        if (!grid) return;
        
        grid.innerHTML = "";
        
        if (!faces || faces.length === 0) {
            grid.innerHTML = '<div style="grid-column: 1/-1; text-align: center; padding: var(--sp-40); color: var(--text-muted);">Nenhum rosto neste grupo.</div>';
            return;
        }
        
        const doc = grid.ownerDocument || document;
        faces.forEach(face => {
            const card = doc.createElement("div");
            card.className = "group-manager-face-card";
            card.dataset.faceId = face.id;
            
            const thumbUrl = `/api/faces/face/${face.id}/thumbnail`;
            
            let metaText = "Desconhecido";
            if (face.photo_id !== null) {
                metaText = `Foto ID ${face.photo_id}`;
            } else if (face.video_id !== null) {
                metaText = `Frame ${face.timestamp}s`;
            }
            
            card.innerHTML = `
                <div class="group-manager-face-select-badge">
                    <i class="fa-solid fa-check" style="display: none;"></i>
                </div>
                <div class="group-manager-face-thumb-container">
                    <img class="group-manager-face-thumb" src="${thumbUrl}" alt="Rosto" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2280%22 height=%2280%22><rect width=%2280%22 height=%2280%22 fill=%22%23222%22/><text x=%2250%%22 y=%2250%%22 font-size=%2216%22 text-anchor=%22middle%22 dy=%22.3em%22 fill=%22%23666%22>?</text></svg>'">
                </div>
                <div class="group-manager-face-meta" title="${metaText}">${metaText}</div>
            `;
            
            card.addEventListener("click", (e) => {
                const cards = Array.from(grid.querySelectorAll(".group-manager-face-card"));
                const currentIdx = cards.indexOf(card);
                
                if (e.shiftKey && this.lastClickedGroupFaceId !== null) {
                    const lastCard = cards.find(c => c.dataset.faceId == this.lastClickedGroupFaceId);
                    const lastIdx = cards.indexOf(lastCard);
                    if (lastIdx !== -1 && currentIdx !== -1) {
                        const start = Math.min(lastIdx, currentIdx);
                        const end = Math.max(lastIdx, currentIdx);
                        const targetState = !card.classList.contains("selected");
                        
                        for (let i = start; i <= end; i++) {
                            const c = cards[i];
                            c.classList.toggle("selected", targetState);
                            const badge = c.querySelector(".group-manager-face-select-badge");
                            const icon = badge.querySelector("i");
                            if (targetState) {
                                icon.style.display = "block";
                            } else {
                                icon.style.display = "none";
                            }
                        }
                    }
                } else {
                    card.classList.toggle("selected");
                    const badge = card.querySelector(".group-manager-face-select-badge");
                    const icon = badge.querySelector("i");
                    if (card.classList.contains("selected")) {
                        icon.style.display = "block";
                    } else {
                        icon.style.display = "none";
                    }
                }
                
                this.lastClickedGroupFaceId = face.id;
                this.updateGroupManagerBulkBar();
            });
            
            let hoverTimeout;
            card.addEventListener("mouseenter", () => {
                FaceManager.hoveredCard = card;
                if (FaceManager.inspectorCard) return;
                hoverTimeout = setTimeout(() => {
                    if (FaceManager.inspectorCard) return;
                    FaceManager.showContextPreview(face, card);
                }, 400);
            });
            card.addEventListener("mouseleave", () => {
                if (FaceManager.hoveredCard === card) FaceManager.hoveredCard = null;
                clearTimeout(hoverTimeout);
                FaceManager.hideContextPreview();
            });
            
            grid.appendChild(card);
        });
    }

    static updateGroupManagerBulkBar() {
        const modal = getActiveElement("face-group-manager-modal") || document.getElementById("face-group-manager-modal");
        const selected = modal ? modal.querySelectorAll(".group-manager-face-card.selected") : document.querySelectorAll(".group-manager-face-card.selected");
        const count = selected.length;
        const bar = modal?.querySelector("#group-manager-bulk-bar") || getActiveElement("group-manager-bulk-bar");
        const countText = modal?.querySelector("#group-manager-bulk-count") || getActiveElement("group-manager-bulk-count");
        
        if (!bar) return;
        
        if (count > 0) {
            bar.style.display = "flex";
            if (countText) {
                countText.textContent = `${count} ${count === 1 ? 'item selecionado' : 'itens selecionados'}`;
            }
        } else {
            bar.style.display = "none";
            const panel = modal?.querySelector("#group-manager-reassign-panel") || getActiveElement("group-manager-reassign-panel");
            if (panel) panel.style.display = "none";
        }
    }

    static async dissolveGroup(cluster) {
        if (!cluster) return;
        const msg = `Deseja realmente dissolver o grupo "${(cluster.name && !cluster.name.startsWith('Pessoa Desconhecida')) ? cluster.name : 'Grupo ' + (cluster.cluster_id + 1)}"? Todas as ${cluster.occurrences} aparições voltarão a ser consideradas "Pessoas Desconhecidas" na tela de desambiguação rápida.`;
        if (!await confirm(msg)) return;
        
        try {
            const faces = await CapIAuAPI.fetchClusterFaces(STATE.currentProjectId, cluster.cluster_id, cluster.name || "");
            const faceIds = faces.map(f => f.id);
            
            if (faceIds.length === 0) {
                alert("Nenhum rosto encontrado neste grupo.");
                return;
            }
            
            await CapIAuAPI.dissociateFaces(STATE.currentProjectId, faceIds);
            this.closeGroupManagerModal();
            await this.loadFaceClusters();
            if (STATE.activeVideo) {
                STATE.emit("videoFacesUpdated", STATE.activeVideo.id);
            }
            alert("Grupo dissolvido com sucesso!");
        } catch (e) {
            console.error("Erro ao dissolver grupo:", e);
            alert("Erro ao dissolver o grupo de rostos.");
        }
    }

    static async confirmGroup(cluster) {
        if (!cluster) return;
        const clusterName = (cluster.name && !cluster.name.startsWith("Pessoa Desconhecida")) ? cluster.name : "";
        let targetName = clusterName;
        if (!targetName) {
            targetName = await prompt(`Digite o nome para validar todas as ${cluster.occurrences} fotos/rostos deste grupo:`);
            if (!targetName || !targetName.trim()) return;
            targetName = targetName.trim();
        }

        if (!await confirm(`Deseja confirmar e validar TODOS os ${cluster.occurrences} rostos do grupo "${targetName}"? Todos passarão a ser reconhecimentos confirmados manualmente.`)) return;

        try {
            const res = await CapIAuAPI.confirmCluster(STATE.currentProjectId, cluster.cluster_id, targetName);
            if (res && res.status === "success") {
                alert(`Sucesso! ${res.confirmed_count} aparições de "${res.name}" foram confirmadas manualmente.`);
                this.closeGroupManagerModal();
                await this.loadFaceClusters();
                if (STATE.activeVideo) {
                    STATE.emit("videoFacesUpdated", STATE.activeVideo.id);
                }
            } else {
                alert(res.message || "Erro ao confirmar grupo.");
            }
        } catch (e) {
            console.error("Erro ao confirmar grupo inteiro:", e);
            alert("Erro ao processar a confirmação do grupo inteiro.");
        }
    }

    static async dissociateSelectedFaces(cluster) {
        if (!cluster) return;
        const modal = getActiveElement("face-group-manager-modal") || document.getElementById("face-group-manager-modal");
        const selected = modal ? modal.querySelectorAll(".group-manager-face-card.selected") : document.querySelectorAll(".group-manager-face-card.selected");
        const faceIds = Array.from(selected).map(card => parseInt(card.dataset.faceId));
        if (faceIds.length === 0) return;
        
        if (!await confirm(`Deseja desassociar as ${faceIds.length} faces selecionadas do nome atual? Elas voltarão para a desambiguação rápida.`)) return;
        
        try {
            await CapIAuAPI.dissociateFaces(STATE.currentProjectId, faceIds);
            
            // Recarregar os rostos no modal
            const faces = await CapIAuAPI.fetchClusterFaces(STATE.currentProjectId, cluster.cluster_id, cluster.name || "");
            this.renderGroupManagerFaces(faces, cluster);
            this.updateGroupManagerBulkBar();
            
            // Recarregar a barra lateral de grupos
            await this.loadFaceClusters();
            
            // Atualizar contagem no modal
            const countVal = modal?.querySelector("#group-manager-count-val") || getActiveElement("group-manager-count-val");
            if (countVal) countVal.textContent = faces.length;
            
            if (faces.length === 0) {
                this.closeGroupManagerModal();
            }
            
            if (STATE.activeVideo) {
                STATE.emit("videoFacesUpdated", STATE.activeVideo.id);
            }
            alert("Rostos desassociados com sucesso!");
        } catch (e) {
            console.error("Erro ao desassociar faces:", e);
            alert("Erro ao desassociar faces selecionadas.");
        }
    }

    static async reassignSelectedFaces(cluster) {
        if (!cluster) return;
        const modal = getActiveElement("face-group-manager-modal") || document.getElementById("face-group-manager-modal");
        const selected = modal ? modal.querySelectorAll(".group-manager-face-card.selected") : document.querySelectorAll(".group-manager-face-card.selected");
        const faceIds = Array.from(selected).map(card => parseInt(card.dataset.faceId));
        if (faceIds.length === 0) return;

        this.reassignCluster = cluster;
        this.reassignFaceIds = faceIds;

        const panel = modal?.querySelector("#group-manager-reassign-panel") || getActiveElement("group-manager-reassign-panel");
        const selectEl = modal?.querySelector("#reassign-name-select") || getActiveElement("reassign-name-select");
        const inputEl = modal?.querySelector("#reassign-name-input") || getActiveElement("reassign-name-input");

        if (!panel) return;

        // Fetch existing speakers to populate the select dropdown
        try {
            const speakers = await CapIAuAPI.fetchProjectSpeakers(STATE.currentProjectId).catch(() => []);
            const cleanSpeakers = Array.from(new Set(speakers))
                .filter(s => s && !s.startsWith("Pessoa Desconhecida") && !s.startsWith("SPEAKER_"))
                .sort();

            const doc = panel.ownerDocument || document;
            selectEl.innerHTML = '<option value="" style="background: #111; color: var(--text-secondary);">Selecione existente...</option>';
            cleanSpeakers.forEach(sp => {
                const opt = doc.createElement("option");
                opt.value = sp;
                opt.textContent = sp;
                opt.style.background = "#111";
                opt.style.color = "var(--text-primary)";
                selectEl.appendChild(opt);
            });
        } catch (e) {
            console.error("Erro ao carregar speakers para reatribuição:", e);
        }

        inputEl.value = "";
        panel.style.display = "flex";
    }

    static closeReassignModal() {
        const modal = getActiveElement("face-group-manager-modal") || document.getElementById("face-group-manager-modal");
        const panel = modal?.querySelector("#group-manager-reassign-panel") || getActiveElement("group-manager-reassign-panel");
        if (panel) panel.style.display = "none";
        const selectEl = modal?.querySelector("#reassign-name-select") || getActiveElement("reassign-name-select");
        const inputEl = modal?.querySelector("#reassign-name-input") || getActiveElement("reassign-name-input");
        if (selectEl) selectEl.value = "";
        if (inputEl) inputEl.value = "";
        this.reassignCluster = null;
        this.reassignFaceIds = null;
    }

    static async confirmReassignFaces() {
        const cluster = this.reassignCluster;
        const faceIds = this.reassignFaceIds;
        if (!cluster || !faceIds || faceIds.length === 0) return;

        const modal = getActiveElement("face-group-manager-modal") || document.getElementById("face-group-manager-modal");
        const inputEl = modal?.querySelector("#reassign-name-input") || getActiveElement("reassign-name-input");
        if (!inputEl) return;
        const newName = inputEl.value.trim();
        if (!newName) {
            alert("Nome inválido.");
            return;
        }

        try {
            await CapIAuAPI.reassignFaces(STATE.currentProjectId, faceIds, -1, newName);

            this.closeReassignModal();

            // Recarregar os rostos no modal
            const faces = await CapIAuAPI.fetchClusterFaces(STATE.currentProjectId, cluster.cluster_id, cluster.name || "");
            this.renderGroupManagerFaces(faces, cluster);
            this.updateGroupManagerBulkBar();

            // Recarregar a barra lateral de grupos
            await this.loadFaceClusters();

            const countVal = modal?.querySelector("#group-manager-count-val") || getActiveElement("group-manager-count-val");
            if (countVal) countVal.textContent = faces.length;

            if (faces.length === 0) {
                this.closeGroupManagerModal();
            }

            if (STATE.activeVideo) {
                STATE.emit("videoFacesUpdated", STATE.activeVideo.id);
            }
            alert("Rostos reatribuídos com sucesso!");
        } catch (e) {
            console.error("Erro ao reatribuir faces:", e);
            alert("Erro ao reatribuir faces selecionadas.");
        }
    }

    static async rejectSelectedFaces(cluster) {
        if (!cluster) return;
        const modal = getActiveElement("face-group-manager-modal") || document.getElementById("face-group-manager-modal");
        const selected = modal ? modal.querySelectorAll(".group-manager-face-card.selected") : document.querySelectorAll(".group-manager-face-card.selected");
        const faceIds = Array.from(selected).map(card => parseInt(card.dataset.faceId));
        if (faceIds.length === 0) return;
        
        const objectName = await prompt(`As ${faceIds.length} detecções selecionadas não são rostos. Se forem o mesmo objeto relevante (ex: Abajur, Cadeira, Microfone), digite o nome do objeto. Caso contrário, deixe em branco para marcar todas como Não Relevante:\n(Clique em Cancelar para desistir)`);
        if (objectName === null) return;
        
        try {
            for (const fid of faceIds) {
                await CapIAuAPI.rejectFace(fid, objectName.trim());
            }
            
            // Recarregar os rostos no modal
            const faces = await CapIAuAPI.fetchClusterFaces(STATE.currentProjectId, cluster.cluster_id, cluster.name || "");
            this.renderGroupManagerFaces(faces, cluster);
            this.updateGroupManagerBulkBar();
            
            // Recarregar a barra lateral de grupos
            await this.loadFaceClusters();
            
            const countVal = modal?.querySelector("#group-manager-count-val") || getActiveElement("group-manager-count-val");
            if (countVal) countVal.textContent = faces.length;
            
            if (faces.length === 0) {
                this.closeGroupManagerModal();
            }
            
            if (STATE.activeVideo) {
                STATE.emit("videoFacesUpdated", STATE.activeVideo.id);
            }
            alert("Faces descartadas com sucesso!");
        } catch (e) {
            console.error("Erro ao rejeitar faces:", e);
            alert("Erro ao descartar faces selecionadas.");
        }
    }

    static async openNamesManagerModal() {
        const doc = this.getActiveDoc();
        this.adoptModals(doc);
        const modal = doc.getElementById("names-manager-modal") || getActiveElement("names-manager-modal");
        if (modal) {
            try { (doc.defaultView || window).focus(); } catch (e) {}
            modal.style.display = "flex";
            const searchInput = modal.querySelector("#names-manager-search") || getActiveElement("names-manager-search");
            if (searchInput) searchInput.value = "";
            await this.loadNamesManagerList();
        }
    }

    static closeNamesManagerModal() {
        const modal = getActiveElement("names-manager-modal") || document.getElementById("names-manager-modal");
        if (modal) {
            modal.style.display = "none";
        }
    }

    static async loadNamesManagerList() {
        const modal = getActiveElement("names-manager-modal") || document.getElementById("names-manager-modal");
        const tbody = modal?.querySelector("#names-manager-tbody") || getActiveElement("names-manager-tbody");
        if (!tbody) return;

        // Reset check all and bulk actions bar
        const chkSelectAll = modal?.querySelector("#chk-names-select-all") || getActiveElement("chk-names-select-all");
        if (chkSelectAll) chkSelectAll.checked = false;
        this.updateNamesBulkActionsBar();

        tbody.innerHTML = '<tr><td colspan="3" style="text-align:center; padding:var(--sp-20); color:var(--text-muted);"><i class="fa-solid fa-spinner fa-spin"></i> Carregando nomes...</td></tr>';

        try {
            const projectId = STATE.currentProjectId;
            if (!projectId) return;

            const speakers = await CapIAuAPI.fetchProjectSpeakers(projectId).catch(() => []);
            
            // Remove duplicates, empty values and default placeholders
            const cleanSpeakers = Array.from(new Set(speakers))
                .filter(s => s && !s.startsWith("Pessoa Desconhecida") && !s.startsWith("SPEAKER_"))
                .sort();

            const searchInput = modal?.querySelector("#names-manager-search") || getActiveElement("names-manager-search");
            const filterText = searchInput ? searchInput.value.toLowerCase().trim() : "";
            
            const filteredSpeakers = cleanSpeakers.filter(sp => sp.toLowerCase().includes(filterText));

            if (filteredSpeakers.length === 0) {
                tbody.innerHTML = '<tr><td colspan="3" style="text-align:center; padding:var(--sp-20); color:var(--text-muted);">Nenhum nome encontrado.</td></tr>';
                return;
            }

            const doc = tbody.ownerDocument || document;
            tbody.innerHTML = "";
            filteredSpeakers.forEach(sp => {
                const tr = doc.createElement("tr");
                tr.style.borderBottom = "1px solid var(--t-line-weak, rgba(255,255,255,0.04))";
                
                tr.innerHTML = `
                    <td style="padding: var(--sp-10) var(--sp-12); width: 40px; text-align: center;">
                        <input type="checkbox" class="name-select-checkbox" data-name="${sp}" style="cursor: pointer;">
                    </td>
                    <td style="padding: var(--sp-10) var(--sp-12); font-weight: 500; color: #fff; font-size: var(--fs-13);">${sp}</td>
                    <td class="names-actions-cell" style="padding: var(--sp-10) var(--sp-12); text-align: right; display: flex; gap: var(--sp-8); justify-content: flex-end; align-items: center; width: 280px;">
                        <button class="btn-flat-action cyan btn-rename" title="Renomear" style="background: transparent; border: none; padding: var(--sp-4) var(--sp-8); font-size: var(--fs-11); cursor: pointer;">
                            <i class="fa-solid fa-user-pen"></i> Renomear
                        </button>
                        <button class="btn-flat-action violet btn-merge" title="Mesclar" style="background: transparent; border: none; padding: var(--sp-4) var(--sp-8); font-size: var(--fs-11); cursor: pointer;">
                            <i class="fa-solid fa-code-merge"></i> Mesclar
                        </button>
                        <button class="btn-flat-action rose btn-delete" title="Deletar" style="background: transparent; border: none; padding: var(--sp-4) var(--sp-8); font-size: var(--fs-11); cursor: pointer;">
                            <i class="fa-solid fa-trash"></i> Deletar
                        </button>
                    </td>
                `;

                // Checkbox binding
                tr.querySelector(".name-select-checkbox").addEventListener("change", () => this.updateNamesBulkActionsBar());

                // Individual bindings
                tr.querySelector(".btn-rename").addEventListener("click", () => this.handleNameRename(sp));
                tr.querySelector(".btn-delete").addEventListener("click", () => this.handleNameDelete(sp));
                
                // Inline Merge dropdown trigger
                tr.querySelector(".btn-merge").addEventListener("click", () => {
                    const actionsCell = tr.querySelector(".names-actions-cell");
                    actionsCell.innerHTML = `
                        <div style="display: flex; gap: var(--sp-6); align-items: center; justify-content: flex-end; width: 100%;">
                            <span style="font-size: var(--fs-11); color: var(--text-secondary);">Mesclar em:</span>
                            <input type="text" list="speakers-datalist" class="merge-target-input" placeholder="Digite/Selecione..." style="padding: var(--sp-4) var(--sp-8); border-radius: 4px; border: 1px solid var(--border-glass); background: rgba(0,0,0,0.3); color: #fff; font-size: var(--fs-11); width: 130px; outline: none;">
                            <button class="btn-flat-action cyan btn-confirm-merge-inline" style="font-size: var(--fs-11); padding: var(--sp-4) var(--sp-6);" title="Confirmar"><i class="fa-solid fa-check"></i></button>
                            <button class="btn-flat-action rose btn-cancel-merge-inline" style="font-size: var(--fs-11); padding: var(--sp-4) var(--sp-6);" title="Cancelar"><i class="fa-solid fa-xmark"></i></button>
                        </div>
                    `;

                    // Focus input
                    const mergeInput = actionsCell.querySelector(".merge-target-input");
                    mergeInput.focus();

                    // Confirm merge
                    actionsCell.querySelector(".btn-confirm-merge-inline").addEventListener("click", async () => {
                        const targetName = mergeInput.value.trim();
                        if (!targetName) {
                            alert("Nome de destino inválido.");
                            return;
                        }
                        if (targetName === sp) {
                            alert("Não é possível mesclar um nome nele mesmo.");
                            return;
                        }
                        if (!await confirm(`Deseja realmente mesclar "${sp}" em "${targetName}"? Isso atualizará faces, falas e entidades.`)) {
                            return;
                        }
                        try {
                            const res = await CapIAuAPI.mergeProjectNames(projectId, sp, targetName);
                            if (res && res.status === "success") {
                                alert(`Fusão de "${sp}" para "${targetName}" realizada com sucesso!`);
                                await this.loadNamesManagerList();
                                await this.loadFaceClusters();
                                if (STATE.activeVideo) {
                                    STATE.emit("videoFacesUpdated", STATE.activeVideo.id);
                                }
                            } else {
                                alert(res ? res.message : "Erro ao mesclar nomes.");
                            }
                        } catch (e) {
                            console.error("Erro ao mesclar:", e);
                            alert("Erro de comunicação ao mesclar.");
                        }
                    });

                    // Cancel merge
                    actionsCell.querySelector(".btn-cancel-merge-inline").addEventListener("click", () => {
                        this.loadNamesManagerList();
                    });
                });

                tbody.appendChild(tr);
            });
        } catch (e) {
            console.error("[NamesManager] Error loading speakers:", e);
            tbody.innerHTML = '<tr><td colspan="3" style="text-align:center; padding:var(--sp-20); color:#ef4444;">Erro ao carregar nomes.</td></tr>';
        }
    }

    static updateNamesBulkActionsBar() {
        const modal = getActiveElement("names-manager-modal") || document.getElementById("names-manager-modal");
        const bar = modal?.querySelector("#names-bulk-actions-bar") || getActiveElement("names-bulk-actions-bar");
        const countSpan = modal?.querySelector("#names-bulk-select-count") || getActiveElement("names-bulk-select-count");
        const chkSelectAll = modal?.querySelector("#chk-names-select-all") || getActiveElement("chk-names-select-all");
        
        if (!bar || !countSpan) return;

        const checked = modal ? modal.querySelectorAll(".name-select-checkbox:checked") : document.querySelectorAll(".name-select-checkbox:checked");
        const allCheckbox = modal ? modal.querySelectorAll(".name-select-checkbox") : document.querySelectorAll(".name-select-checkbox");

        countSpan.textContent = checked.length;
        bar.style.display = checked.length > 0 ? "flex" : "none";

        if (chkSelectAll && allCheckbox.length > 0) {
            chkSelectAll.checked = checked.length === allCheckbox.length;
        }
    }

    static async handleNamesBulkDelete() {
        const modal = getActiveElement("names-manager-modal") || document.getElementById("names-manager-modal");
        const checked = modal ? modal.querySelectorAll(".name-select-checkbox:checked") : document.querySelectorAll(".name-select-checkbox:checked");
        if (checked.length === 0) return;

        const names = Array.from(checked).map(cb => cb.dataset.name);
        if (!await confirm(`Deseja realmente remover os ${names.length} nomes selecionados globalmente?\n\nOs rostos associados serão desassociados e as falas na transcrição voltarão a ser "Desconhecido".`)) {
            return;
        }

        try {
            const projectId = STATE.currentProjectId;
            let successCount = 0;
            for (const name of names) {
                const res = await CapIAuAPI.deleteProjectName(projectId, name).catch(() => null);
                if (res && res.status === "success") {
                    successCount++;
                }
            }
            alert(`Remoção concluída: ${successCount} de ${names.length} nomes removidos com sucesso!`);
            await this.loadNamesManagerList();
            await this.loadFaceClusters();
            if (STATE.activeVideo) {
                STATE.emit("videoFacesUpdated", STATE.activeVideo.id);
            }
        } catch (e) {
            console.error("Erro na exclusão em lote:", e);
            alert("Erro ao executar a exclusão em lote.");
        }
    }

    static async handleNamesBulkMerge() {
        const modal = getActiveElement("names-manager-modal") || document.getElementById("names-manager-modal");
        const checked = modal ? modal.querySelectorAll(".name-select-checkbox:checked") : document.querySelectorAll(".name-select-checkbox:checked");
        if (checked.length === 0) return;

        const names = Array.from(checked).map(cb => cb.dataset.name);
        const targetInput = modal?.querySelector("#names-bulk-merge-target") || getActiveElement("names-bulk-merge-target");
        const targetName = targetInput ? targetInput.value.trim() : "";

        if (!targetName) {
            alert("Por favor, digite ou selecione um nome de destino válido.");
            return;
        }

        if (names.includes(targetName)) {
            alert("O nome de destino não pode estar entre os nomes selecionados para serem mesclados.");
            return;
        }

        if (!await confirm(`Deseja realmente mesclar os ${names.length} nomes selecionados no nome de destino "${targetName}"?\nEsta ação não poderá ser desfeita.`)) {
            return;
        }

        try {
            const projectId = STATE.currentProjectId;
            let successCount = 0;
            for (const name of names) {
                const res = await CapIAuAPI.mergeProjectNames(projectId, name, targetName).catch(() => null);
                if (res && res.status === "success") {
                    successCount++;
                }
            }
            alert(`Fusão concluída: ${successCount} de ${names.length} nomes mesclados em "${targetName}"!`);
            if (targetInput) targetInput.value = "";
            await this.loadNamesManagerList();
            await this.loadFaceClusters();
            if (STATE.activeVideo) {
                STATE.emit("videoFacesUpdated", STATE.activeVideo.id);
            }
        } catch (e) {
            console.error("Erro na fusão em lote:", e);
            alert("Erro ao executar a fusão em lote.");
        }
    }

    static async handleNameRename(oldName) {
        const newName = await prompt(`Digite o novo nome para substituir "${oldName}" globalmente:`, oldName);
        if (newName === null) return; // Cancelled
        const trimmed = newName.trim();
        if (!trimmed) {
            alert("O nome não pode ser vazio.");
            return;
        }
        if (trimmed === oldName) return;

        try {
            const projectId = STATE.currentProjectId;
            const res = await CapIAuAPI.renameProjectName(projectId, oldName, trimmed);
            if (res && res.status === "success") {
                alert(`Nome renomeado de "${oldName}" para "${trimmed}" com sucesso!`);
                await this.loadNamesManagerList();
                await this.loadFaceClusters();
                // Refresh active video transcript panel if any
                if (STATE.activeVideo) {
                    STATE.emit("videoFacesUpdated", STATE.activeVideo.id);
                }
            } else {
                alert(res ? res.message : "Erro ao renomear nome.");
            }
        } catch (e) {
            console.error("Erro ao renomear nome:", e);
            alert("Erro de comunicação ao renomear nome.");
        }
    }

    static async handleNameDelete(name) {
        if (!await confirm(`Deseja realmente remover o nome "${name}" globalmente?\n\nOs rostos associados serão desassociados e as falas na transcrição voltarão a ser "Desconhecido".`)) {
            return;
        }

        try {
            const projectId = STATE.currentProjectId;
            const res = await CapIAuAPI.deleteProjectName(projectId, name);
            if (res && res.status === "success") {
                alert(`Associação do nome "${name}" removida com sucesso!`);
                await this.loadNamesManagerList();
                await this.loadFaceClusters();
                if (STATE.activeVideo) {
                    STATE.emit("videoFacesUpdated", STATE.activeVideo.id);
                }
            } else {
                alert(res ? res.message : "Erro ao excluir nome.");
            }
        } catch (e) {
            console.error("Erro ao excluir nome:", e);
            alert("Erro de comunicação ao excluir nome.");
        }
    }

    // ======================================================================
    //  INSPETOR DE ROSTO — atalho 'a'
    //  Revela a face em 3 níveis: 1/3 Contexto · 2/3 Zoom · 3/3 Restauração HD.
    //  Navegação igual ao visualizador da Biblioteca:
    //    scroll = zoom no cursor · espaço+arraste = mover · minimapa
    //    ← → = rosto anterior/próximo · a = avançar · Esc/clique-fora = fechar
    // ======================================================================

    static ensureInspector(targetDoc = null) {
        const doc = targetDoc || this.getActiveDoc() || document;
        let overlay = getActiveElement("face-inspector-overlay") || doc.getElementById("face-inspector-overlay") || document.getElementById("face-inspector-overlay");
        if (overlay) {
            if (overlay.ownerDocument !== doc) {
                try {
                    doc.adoptNode(overlay);
                    doc.body.appendChild(overlay);
                } catch (e) {
                    console.warn("[FaceManager] Erro ao adotar inspector overlay:", e);
                }
            }
            this._inspectorEl = overlay;
            return overlay;
        }

        overlay = doc.createElement("div");
        overlay.id = "face-inspector-overlay";
        overlay.innerHTML = `
            <div class="fi-stage">
                <div class="fi-media"><div class="fi-wrap"></div></div>
                <div class="fi-split-view" style="display: none;">
                    <div class="fi-split-panel fi-split-left">
                        <div class="fi-split-title"><span>Âncora (Atual)</span></div>
                        <div class="fi-split-media fi-split-media-left"></div>
                    </div>
                    <div class="fi-split-panel fi-split-right">
                        <div class="fi-split-title"><span class="fi-split-right-title">Disparo Vizinho</span></div>
                        <div class="fi-split-media fi-split-media-right"></div>
                    </div>
                </div>
                <div class="fi-minimap"><img class="fi-minimap-img" alt=""><div class="fi-minimap-rect"></div></div>
                <div class="fi-caption"></div>
                <div class="fi-badge"><span class="fi-dot"></span><span class="fi-badge-text"></span></div>
                <button class="fi-close" title="Fechar (Esc)"><i class="fa-solid fa-xmark"></i></button>
                <div class="fi-actions">
                    <button class="fi-edit-toggle" title="Ajustes de imagem (exposição, contraste, saturação)"><i class="fa-solid fa-sliders"></i></button>
                    <button class="fi-raw" title="Ver o RAW em resolução total, sem tratamento"><i class="fa-solid fa-camera"></i> RAW</button>
                </div>
                <div class="fi-edit">
                    <label>Exposição<input type="range" class="fi-ed" data-k="b" min="0.4" max="2.2" step="0.02" value="1"></label>
                    <label>Contraste<input type="range" class="fi-ed" data-k="c" min="0.5" max="1.8" step="0.02" value="1"></label>
                    <label>Saturação<input type="range" class="fi-ed" data-k="s" min="0" max="2" step="0.02" value="1"></label>
                    <button class="fi-ed-reset" title="Restaurar ajustes">Reset</button>
                </div>
                <div class="fi-loading"><div class="fi-spin"></div><span>Carregando…</span></div>

                <!-- Barra de Contexto Temporal (Passo 3): Filmstrip (Fotos) OU Scrubber (Vídeos) -->
                <div class="fi-temporal-bar" style="display: none;">
                    <!-- Para Fotos: Filmstrip de disparos do mesmo momento -->
                    <div class="fi-filmstrip-wrap" style="display: none;">
                        <div class="fi-filmstrip-label"><i class="fa-solid fa-camera-retro"></i> Disparos do mesmo momento:</div>
                        <div class="fi-filmstrip-items"></div>
                    </div>
                    
                    <!-- Para Vídeos: Jog-Scrubber de movimento com controle manual de janela -->
                    <div class="fi-scrubber-wrap" style="display: none;">
                        <div class="fi-scrubber-top">
                            <div class="fi-scrubber-info">
                                <button class="fi-btn-play-loop" title="Play/Pause no trecho (Espaço)"><i class="fa-solid fa-play"></i></button>
                                <span class="fi-scrub-time-label">0.0s</span>
                            </div>
                            <div class="fi-scrubber-window-ctrl">
                                <span class="fi-window-label">Janela:</span>
                                <div class="fi-window-pills">
                                    <button class="fi-win-btn" data-win="1.0">±1s</button>
                                    <button class="fi-win-btn active" data-win="2.5">±2.5s</button>
                                    <button class="fi-win-btn" data-win="5.0">±5s</button>
                                    <button class="fi-win-btn" data-win="10.0">±10s</button>
                                </div>
                            </div>
                        </div>
                        <div class="fi-scrubber-track-container">
                            <div class="fi-scrub-track">
                                <div class="fi-scrub-detect-marker" title="Momento da detecção"></div>
                                <div class="fi-scrub-playhead"></div>
                            </div>
                            <div class="fi-scrub-ticks"></div>
                        </div>
                    </div>
                </div>

                <div class="fi-controls">
                    <div class="fi-steps">
                        <span class="fi-step" data-step="1" title="1/3 · Contexto Geral"></span>
                        <span class="fi-step" data-step="2" title="2/3 · Foco no Rosto"></span>
                        <span class="fi-step" data-step="3" title="3/3 · Dinâmica Temporal"></span>
                    </div>
                    <div class="fi-hints">
                        <span><kbd>A</kbd>avançar</span>
                        <span><kbd>S</kbd>voltar</span>
                        <span class="fi-hint-step3-photo" style="display: none;"><kbd>←</kbd><kbd>→</kbd>foto vizinha</span>
                        <span class="fi-hint-step3-video" style="display: none;"><kbd>scroll</kbd>/<kbd>←</kbd><kbd>→</kbd>scrub</span>
                        <span class="fi-hint-step3-video-play" style="display: none;"><kbd>espaço</kbd>play/pause</span>
                        <span class="fi-hint-general"><kbd>scroll</kbd>zoom</span>
                        <span class="fi-hint-pan"><kbd>espaço</kbd>+arraste</span>
                        <span class="fi-hint-step-card"><kbd>Shift</kbd>+<kbd>←</kbd><kbd>→</kbd>trocar rosto</span>
                        <span><kbd>Esc</kbd>fechar</span>
                    </div>
                </div>
            </div>`;
        doc.body.appendChild(overlay);
        this._inspectorEl = overlay;
        const media = overlay.querySelector(".fi-media");

        // Clique nas pílulas de progresso para pular de estado
        overlay.querySelectorAll(".fi-step").forEach(stepEl => {
            stepEl.addEventListener("click", (e) => {
                e.stopPropagation();
                const targetStep = parseInt(stepEl.dataset.step);
                if (targetStep && targetStep !== this.inspectorState) {
                    this.goToInspectorStep(targetStep);
                }
            });
        });

        // Fechar
        overlay.addEventListener("click", (e) => { if (!e.target.closest(".fi-stage") && !e.target.closest(".fi-minimap")) this.closeInspector(); });
        overlay.querySelector(".fi-close").addEventListener("click", (e) => { e.stopPropagation(); this.closeInspector(); });
        
        // RAW
        overlay.querySelector(".fi-raw").addEventListener("click", (e) => {
            e.stopPropagation();
            const on = !this._rawPref();
            localStorage.setItem("fi_raw_full", on ? "1" : "0");
            overlay.querySelector(".fi-raw").classList.toggle("on", on);
            if (this.inspectorState === 2) this._reapplyZoomSource();
        });

        // Ajustes de imagem (Exposição/Contraste/Saturação) — filtros CSS ao vivo
        overlay.querySelector(".fi-edit-toggle").addEventListener("click", (e) => {
            e.stopPropagation();
            const panel = overlay.querySelector(".fi-edit");
            const show = panel.style.display !== "flex";
            panel.style.display = show ? "flex" : "none";
            overlay.querySelector(".fi-edit-toggle").classList.toggle("on", show);
            if (show) this._fiSyncEditSliders();
        });
        overlay.querySelectorAll(".fi-ed").forEach(sl => {
            sl.addEventListener("input", (e) => {
                e.stopPropagation();
                this._fiEdits = this._fiEdits || this._fiLoadEdits();
                this._fiEdits[sl.dataset.k] = parseFloat(sl.value);
                this._fiSaveEdits();
                this._fiApplyEdits();
            });
            sl.addEventListener("mousedown", (e) => e.stopPropagation());
        });
        overlay.querySelector(".fi-ed-reset").addEventListener("click", (e) => {
            e.stopPropagation();
            this._fiEdits = { b: 1, c: 1, s: 1 };
            this._fiSaveEdits();
            this._fiSyncEditSliders();
            this._fiApplyEdits();
        });

        // Controle de janela temporal de vídeo (Pills ±1s, ±2.5s, ±5s, ±10s)
        overlay.querySelectorAll(".fi-win-btn").forEach(btn => {
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                this.setScrubWindow(btn.dataset.win);
            });
        });

        // Botão Play/Pause de loop no trecho de vídeo
        const btnPlayLoop = overlay.querySelector(".fi-btn-play-loop");
        if (btnPlayLoop) {
            btnPlayLoop.addEventListener("click", (e) => {
                e.stopPropagation();
                this.toggleVideoLoop();
            });
        }

        // Clique/arraste na régua de scrubbing
        const scrubTrackContainer = overlay.querySelector(".fi-scrubber-track-container");
        if (scrubTrackContainer) {
            const handleTrackScrub = (e) => {
                if (!this._temporalData || this._temporalData.type !== "video") return;
                const r = scrubTrackContainer.getBoundingClientRect();
                const pct = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
                const res = this._temporalData;
                const targetTs = res.window_start + pct * (res.window_end - res.window_start);
                const video = this._fiMediaEl();
                if (video && video.tagName === "VIDEO") {
                    video.currentTime = targetTs;
                }
                const playhead = overlay.querySelector(".fi-scrub-playhead");
                const timeLabel = overlay.querySelector(".fi-scrub-time-label");
                if (playhead) playhead.style.left = `${pct * 100}%`;
                if (timeLabel) {
                    const diff = targetTs - res.current_timestamp;
                    const diffStr = diff >= 0 ? `+${diff.toFixed(2)}s` : `${diff.toFixed(2)}s`;
                    timeLabel.textContent = `${targetTs.toFixed(2)}s (${diffStr})`;
                }
            };

            let isScrubbing = false;
            const onScrubMove = (e) => {
                if (isScrubbing) handleTrackScrub(e);
            };
            const onScrubUp = (e) => {
                isScrubbing = false;
                const currentWin = e.view || overlay.ownerDocument?.defaultView || window;
                currentWin.removeEventListener("mousemove", onScrubMove);
                currentWin.removeEventListener("mouseup", onScrubUp);
            };

            scrubTrackContainer.addEventListener("mousedown", (e) => {
                e.stopPropagation();
                e.preventDefault();
                isScrubbing = true;
                handleTrackScrub(e);
                const currentWin = e.view || overlay.ownerDocument?.defaultView || window;
                currentWin.addEventListener("mousemove", onScrubMove);
                currentWin.addEventListener("mouseup", onScrubUp);
            });
        }

        // Zoom com a roda do mouse (Fases 1 e 2) ou Scrubbing em vídeo (Fase 3)
        media.addEventListener("wheel", (e) => {
            if (!this.inspectorCard) return;
            e.preventDefault();
            if (this.inspectorState === 3 && this._temporalData && this._temporalData.type === "video") {
                const delta = e.deltaY > 0 ? 0.08 : -0.08;
                this.scrubVideoDelta(delta);
                return;
            }
            const factor = -e.deltaY > 0 ? 1.25 : 0.8;
            const target = Math.min(10, Math.max(1, (this.fiScale || 1) * factor));
            if (target <= 1.01) this._fiResetView(true);
            else this._fiZoomAtPoint(target, e.clientX, e.clientY, false);
        }, { passive: false });

        // Pan com arraste (espaço pressionado, botão do meio, ou já ampliado)
        const onMouseMove = (e) => {
            if (!this.fiPanning) return;
            this.fiPanX = this._panIX + (e.clientX - this._panSX);
            this.fiPanY = this._panIY + (e.clientY - this._panSY);
            this._fiUpdateTransform(false);
        };
        const onMouseUp = (e) => {
            if (this.fiPanning) {
                this.fiPanning = false;
                media.classList.remove("is-panning");
            }
            const currentWin = e.view || overlay.ownerDocument?.defaultView || window;
            currentWin.removeEventListener("mousemove", onMouseMove);
            currentWin.removeEventListener("mouseup", onMouseUp);
        };
        media.addEventListener("mousedown", (e) => {
            if (!this.inspectorCard || e.target.closest(".fi-minimap") || this.inspectorState === 3) return;
            const left = e.button === 0, mid = e.button === 1;
            if (this.fiSpace || mid || ((this.fiScale || 1) > 1.05 && left)) {
                this.fiPanning = true;
                this._panSX = e.clientX; this._panSY = e.clientY;
                this._panIX = this.fiPanX || 0; this._panIY = this.fiPanY || 0;
                media.classList.add("is-panning");
                e.preventDefault();
                const currentWin = e.view || overlay.ownerDocument?.defaultView || window;
                currentWin.addEventListener("mousemove", onMouseMove);
                currentWin.addEventListener("mouseup", onMouseUp);
            }
        });

        // Minimapa: clicar/arrastar para navegar
        const mm = overlay.querySelector(".fi-minimap");
        const navMinimap = (e) => {
            const el = this._fiMediaEl();
            if (!el) return;
            const r = mm.getBoundingClientRect();
            const nx = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
            const ny = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
            this.fiPanX = -((nx - 0.5) * el.offsetWidth) * (this.fiScale || 1);
            this.fiPanY = -((ny - 0.5) * el.offsetHeight) * (this.fiScale || 1);
            this._fiUpdateTransform(false);
        };
        let mmDrag = false;
        const onMmMove = (e) => { if (mmDrag) navMinimap(e); };
        const onMmUp = (e) => {
            mmDrag = false;
            const currentWin = e.view || overlay.ownerDocument?.defaultView || window;
            currentWin.removeEventListener("mousemove", onMmMove);
            currentWin.removeEventListener("mouseup", onMmUp);
        };
        mm.addEventListener("mousedown", (e) => {
            e.stopPropagation();
            e.preventDefault();
            mmDrag = true;
            navMinimap(e);
            const currentWin = e.view || overlay.ownerDocument?.defaultView || window;
            currentWin.addEventListener("mousemove", onMmMove);
            currentWin.addEventListener("mouseup", onMmUp);
        });

        return overlay;
    }

    static async openInspector(card) {
        if (!card) return;
        const faceId = card.dataset.faceId;
        if (!faceId) return;

        this.hideContextPreview();
        const targetDoc = card.ownerDocument || this.getActiveDoc() || document;
        this.ensureInspector(targetDoc);

        this.inspectorCard = card;
        this.inspectorFaceId = faceId;
        this.inspectorDetail = null;
        this.inspectorState = 0;
        this._temporalData = null;
        this._fiResetView(false);

        this._growStageFromCard(card);
        this._inspectorEl.classList.add("visible");
        await this.advanceInspector(); // Estado 1
    }

    // Anima o palco crescendo a partir do card (shared-element)
    static _growStageFromCard(card) {
        const stage = this._inspectorEl.querySelector(".fi-stage");
        stage.style.transition = "none";
        stage.style.transform = "none";
        const sr = stage.getBoundingClientRect();
        const cr = card.getBoundingClientRect();
        if (sr.width && cr.width) {
            const scale = Math.max(0.12, Math.min(0.6, cr.width / sr.width));
            const dx = (cr.left + cr.width / 2) - (sr.left + sr.width / 2);
            const dy = (cr.top + cr.height / 2) - (sr.top + sr.height / 2);
            stage.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
            void stage.offsetWidth;
            requestAnimationFrame(() => { stage.style.transition = ""; stage.style.transform = "none"; });
        } else {
            stage.style.transition = "";
        }
    }

    static async goToInspectorStep(step) {
        if (!this.inspectorCard) return;
        if (step < 1 || step > 3) return;
        
        const prev = this.inspectorState;
        this.inspectorState = step;
        this._syncInspectorChrome();

        const overlay = this._inspectorEl;
        const splitView = overlay.querySelector(".fi-split-view");
        const mediaView = overlay.querySelector(".fi-media");
        const tempBar = overlay.querySelector(".fi-temporal-bar");

        if (step === 1) {
            splitView.style.display = "none";
            tempBar.style.display = "none";
            mediaView.style.display = "block";
            return this._renderContext();
        } else if (step === 2) {
            splitView.style.display = "none";
            tempBar.style.display = "none";
            mediaView.style.display = "block";
            if (prev === 3) {
                await this._renderContext();
            }
            return this._renderZoom();
        } else if (step === 3) {
            overlay.querySelector(".fi-minimap").style.display = "none";
            return this._renderTemporalContext();
        }
    }

    static async advanceInspector() {
        if (!this.inspectorCard) return;
        const next = (this.inspectorState || 0) + 1;
        if (next > 3) { this.closeInspector(); return; }
        return this.goToInspectorStep(next);
    }

    static async regressInspector() {
        if (!this.inspectorCard) return;
        const prev = (this.inspectorState || 1) - 1;
        if (prev < 1) { this.closeInspector(); return; }
        return this.goToInspectorStep(prev);
    }

    static _syncInspectorChrome() {
        const overlay = this._inspectorEl;
        if (!overlay) return;
        const s = this.inspectorState;
        overlay.querySelectorAll(".fi-step").forEach(el => el.classList.toggle("on", parseInt(el.dataset.step) <= s));
        
        const isPhoto = !this.inspectorDetail || !this.inspectorDetail.video_id;
        const labels = {
            1: "1/3 · Contexto Geral",
            2: "2/3 · Foco no Rosto",
            3: isPhoto ? "3/3 · Disparos da Cena" : "3/3 · Movimento do Rosto"
        };
        overlay.querySelector(".fi-badge-text").textContent = labels[s] || "";
        overlay.querySelector(".fi-badge").classList.toggle("is-hd", s === 3);

        // Ações: aparecem nos Estados 2 e 3
        const zoomed = (s === 2 || s === 3);
        overlay.querySelector(".fi-actions").style.display = zoomed ? "flex" : "none";
        overlay.querySelector(".fi-edit-toggle").style.display = zoomed ? "inline-flex" : "none";
        
        // RAW: apenas fotos RAW
        const rawBtn = overlay.querySelector(".fi-raw");
        const showRaw = zoomed && this._isRawPhoto();
        rawBtn.style.display = showRaw ? "inline-flex" : "none";
        if (showRaw) rawBtn.classList.toggle("on", this._rawPref());

        // Painel de ajustes some fora dos estados 2/3
        if (!zoomed) {
            overlay.querySelector(".fi-edit").style.display = "none";
            overlay.querySelector(".fi-edit-toggle").classList.remove("on");
        }

        // Hints
        const hintPhoto = overlay.querySelector(".fi-hint-step3-photo");
        const hintVideo = overlay.querySelector(".fi-hint-step3-video");
        const hintVideoPlay = overlay.querySelector(".fi-hint-step3-video-play");
        const hintGeneral = overlay.querySelector(".fi-hint-general");
        const hintPan = overlay.querySelector(".fi-hint-pan");

        if (s === 3) {
            if (isPhoto) {
                if (hintPhoto) hintPhoto.style.display = "inline-flex";
                if (hintVideo) hintVideo.style.display = "none";
                if (hintVideoPlay) hintVideoPlay.style.display = "none";
            } else {
                if (hintPhoto) hintPhoto.style.display = "none";
                if (hintVideo) hintVideo.style.display = "inline-flex";
                if (hintVideoPlay) hintVideoPlay.style.display = "inline-flex";
            }
            if (hintGeneral) hintGeneral.style.display = "none";
            if (hintPan) hintPan.style.display = "none";
        } else {
            if (hintPhoto) hintPhoto.style.display = "none";
            if (hintVideo) hintVideo.style.display = "none";
            if (hintVideoPlay) hintVideoPlay.style.display = "none";
            if (hintGeneral) hintGeneral.style.display = "inline-flex";
            if (hintPan) hintPan.style.display = "inline-flex";
        }
    }

    static _isRawPhoto() {
        const d = this.inspectorDetail;
        return !!(d && d.photo_id && d.photo_filename &&
            /\.(arw|cr2|cr3|nef|dng|pef|raf|orf|rw2|raw)$/i.test(d.photo_filename));
    }

    static _rawPref() {
        try { return localStorage.getItem("fi_raw_full") === "1"; } catch (e) { return false; }
    }

    // ---- Ajustes de imagem (filtros CSS ao vivo) -------------------------

    static _fiLoadEdits() {
        let e = { b: 1, c: 1, s: 1 };
        try { const j = JSON.parse(localStorage.getItem("fi_edits") || "null"); if (j) e = { ...e, ...j }; } catch (_) {}
        this._fiEdits = e;
        return e;
    }

    static _fiSaveEdits() {
        try { localStorage.setItem("fi_edits", JSON.stringify(this._fiEdits)); } catch (_) {}
    }

    static _fiApplyEdits() {
        const el = this._fiMediaEl();
        if (!el) return;
        const e = this._fiEdits || this._fiLoadEdits();
        el.style.filter = `brightness(${e.b}) contrast(${e.c}) saturate(${e.s})`;
    }

    static _fiSyncEditSliders() {
        const e = this._fiEdits || this._fiLoadEdits();
        this._inspectorEl.querySelectorAll(".fi-ed").forEach(sl => { sl.value = e[sl.dataset.k]; });
    }

    // Troca a fonte do zoom (Estado 2) entre proxy e RAW nativo em resolução total
    static _reapplyZoomSource() {
        const detail = this.inspectorDetail;
        const el = this._fiMediaEl();
        if (!detail || !detail.photo_id || !el || el.tagName !== "IMG") return;
        if (this._rawPref() && this._isRawPhoto()) {
            this._loadRawNative();
        } else {
            el.src = `/api/photo/${detail.photo_id}/file`;
            el.dataset.raw = "0";
        }
    }

    // Carrega o RAW nativo (resolução total, sem tratamento) mantendo o zoom atual
    static _loadRawNative() {
        const detail = this.inspectorDetail;
        const el = this._fiMediaEl();
        if (!detail || !detail.photo_id || !el || el.tagName !== "IMG") return;
        if (el.dataset.raw === "1") return;
        const badge = this._inspectorEl.querySelector(".fi-badge-text");
        const prev = badge.textContent;
        badge.textContent = "2/3 · Carregando RAW…";
        const faceId = this.inspectorFaceId;
        const rawUrl = `/api/photo/${detail.photo_id}/file?raw=true`;
        const probe = new Image();  // pré-carrega p/ trocar sem piscar
        probe.onload = () => {
            if (this.inspectorFaceId !== faceId || this.inspectorState !== 2) return;
            const cur = this._fiMediaEl();
            if (cur && cur.tagName === "IMG") { cur.src = rawUrl; cur.dataset.raw = "1"; }
            badge.textContent = "2/3 · Foco no Rosto (RAW)";
        };
        probe.onerror = () => { if (this.inspectorState === 2) badge.textContent = prev; };
        probe.src = rawUrl;
    }

    // ---- Modelo de zoom/pan (igual ao visualizador da Biblioteca) --------

    static _fiMediaEl() {
        const w = this._inspectorEl && this._inspectorEl.querySelector(".fi-wrap");
        return w ? w.querySelector("img, video") : null;
    }

    static _fiSetMedia(el, src) {
        const wrap = this._inspectorEl.querySelector(".fi-wrap");
        wrap.innerHTML = "";
        wrap.appendChild(el);
        // Minimapa reflete a mídia atual: imagem direta; vídeo via snapshot (lazy).
        const mmImg = this._inspectorEl.querySelector(".fi-minimap-img");
        if (el.tagName === "IMG") {
            if (mmImg) mmImg.src = src || el.src;
            this._fiMmReady = true;
        } else {
            if (mmImg) mmImg.removeAttribute("src");
            this._fiMmReady = false; // captura sob demanda ao ampliar
        }
        this._fiApplyEdits(); // reaplica exposição/contraste/saturação na nova mídia
    }

    // Garante uma fonte para o minimapa (imagem direta, ou snapshot do frame do vídeo)
    static _fiSyncMinimapSource() {
        const el = this._fiMediaEl();
        const mmImg = this._inspectorEl.querySelector(".fi-minimap-img");
        if (!el || !mmImg) return;
        if (el.tagName === "IMG") {
            if (mmImg.getAttribute("src") !== el.src) mmImg.src = el.src;
            this._fiMmReady = true;
            return;
        }
        if (el.tagName === "VIDEO" && el.videoWidth) {
            try {
                const c = document.createElement("canvas");
                c.width = el.videoWidth; c.height = el.videoHeight;
                c.getContext("2d").drawImage(el, 0, 0);
                mmImg.src = c.toDataURL("image/jpeg", 0.72);
                this._fiMmReady = true;
            } catch (e) { /* frame ainda indisponível */ }
        }
    }

    static _fiResetView(animate) {
        this.fiScale = 1; this.fiPanX = 0; this.fiPanY = 0;
        this._fiUpdateTransform(animate);
    }

    static _fiUpdateTransform(animate, dur) {
        const overlay = this._inspectorEl;
        const wrap = overlay && overlay.querySelector(".fi-wrap");
        if (!wrap) return;
        wrap.style.transition = animate ? `transform ${dur || 0.22}s cubic-bezier(0.22, 1, 0.36, 1)` : "none";
        wrap.style.transform = `translate3d(${this.fiPanX || 0}px, ${this.fiPanY || 0}px, 0) scale(${this.fiScale || 1})`;
        const zoomed = (this.fiScale || 1) > 1.05;
        overlay.querySelector(".fi-media").classList.toggle("zoomed", zoomed);
        const mm = overlay.querySelector(".fi-minimap");
        if (mm) {
            if (zoomed) {
                if (!this._fiMmReady) this._fiSyncMinimapSource();
                const hasSrc = !!overlay.querySelector(".fi-minimap-img").getAttribute("src");
                mm.style.display = hasSrc ? "block" : "none";
                if (hasSrc) this._fiUpdateMinimap();
            } else {
                mm.style.display = "none";
            }
        }
    }

    static _fiZoomAtPoint(target, clientX, clientY, animate) {
        const media = this._inspectorEl.querySelector(".fi-media");
        const scale = Math.min(10, Math.max(1, target));
        const r = media.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const mx = (clientX == null ? cx : clientX) - cx;
        const my = (clientY == null ? cy : clientY) - cy;
        const pX = (mx - (this.fiPanX || 0)) / (this.fiScale || 1);
        const pY = (my - (this.fiPanY || 0)) / (this.fiScale || 1);
        let nx = mx - pX * scale, ny = my - pY * scale;
        if (scale <= 1.01) { nx = 0; ny = 0; }
        this.fiScale = scale; this.fiPanX = nx; this.fiPanY = ny;
        this._fiUpdateTransform(animate);
    }

    // Enquadra o rosto (box normalizado) com um punch-in mais lento p/ ver o caminho
    static _fiFocusBox(box, tries) {
        const el = this._fiMediaEl();
        const media = this._inspectorEl.querySelector(".fi-media");
        if (!el || !media) return;
        const dispW = el.offsetWidth, dispH = el.offsetHeight;
        if (!dispW || !dispH) {
            if ((tries || 0) < 20) requestAnimationFrame(() => this._fiFocusBox(box, (tries || 0) + 1));
            return;
        }
        const [bx, by, bw, bh] = box.map(Number);
        const cx = bx + bw / 2, cy = by + bh / 2;
        const Wv = media.clientWidth, Hv = media.clientHeight;
        const zH = 0.55 * Hv / Math.max(bh * dispH, 1);
        const zW = 0.80 * Wv / Math.max(bw * dispW, 1);
        const scale = Math.max(1.6, Math.min(9, Math.min(zH, zW)));
        this.fiScale = scale;
        this.fiPanX = -((cx - 0.5) * dispW) * scale;
        this.fiPanY = -((cy - 0.5) * dispH) * scale;
        this._fiUpdateTransform(true, 0.7);
    }

    // Enquadra um elemento de imagem dentro de um contêiner arbitrário (Split-Screen)
    static _fiFocusElementBox(container, img, box, tries) {
        if (!container || !img) return;
        const dispW = img.offsetWidth, dispH = img.offsetHeight;
        if (!dispW || !dispH) {
            if ((tries || 0) < 20) requestAnimationFrame(() => this._fiFocusElementBox(container, img, box, (tries || 0) + 1));
            return;
        }
        if (!box || !Array.isArray(box) || box.length < 4) {
            img.style.transform = "scale(1)";
            return;
        }
        const [bx, by, bw, bh] = box.map(Number);
        const cx = bx + bw / 2, cy = by + bh / 2;
        const Wv = container.clientWidth, Hv = container.clientHeight;
        const zH = 0.65 * Hv / Math.max(bh * dispH, 1);
        const zW = 0.85 * Wv / Math.max(bw * dispW, 1);
        const scale = Math.max(1.3, Math.min(8, Math.min(zH, zW)));
        const panX = -((cx - 0.5) * dispW) * scale;
        const panY = -((cy - 0.5) * dispH) * scale;
        img.style.transformOrigin = "center center";
        img.style.transition = "transform 0.4s cubic-bezier(0.22, 1, 0.36, 1)";
        img.style.transform = `translate3d(${panX}px, ${panY}px, 0) scale(${scale})`;
    }

    static _fiUpdateMinimap() {
        const overlay = this._inspectorEl;
        const mm = overlay.querySelector(".fi-minimap");
        const rect = overlay.querySelector(".fi-minimap-rect");
        const el = this._fiMediaEl();
        const media = overlay.querySelector(".fi-media");
        if (!mm || !rect || !el || !media) return;
        const iw = el.offsetWidth, ih = el.offsetHeight;
        if (!iw || !ih) return;
        const vp = media.getBoundingClientRect();
        const mmR = mm.getBoundingClientRect();
        const scaledW = iw * this.fiScale, scaledH = ih * this.fiScale;
        const visFracW = Math.min(scaledW, vp.width) / scaledW;
        const visFracH = Math.min(scaledH, vp.height) / scaledH;
        const imgAspect = iw / ih, mmAspect = mmR.width / mmR.height;
        let mw, mh, mx, my;
        if (imgAspect > mmAspect) { mw = mmR.width; mh = mmR.width / imgAspect; mx = 0; my = (mmR.height - mh) / 2; }
        else { mh = mmR.height; mw = mmR.height * imgAspect; mx = (mmR.width - mw) / 2; my = 0; }
        const rectW = Math.max(8, Math.min(mw, visFracW * mw));
        const rectH = Math.max(8, Math.min(mh, visFracH * mh));
        const cxFrac = 0.5 + (-this.fiPanX / this.fiScale) / iw;
        const cyFrac = 0.5 + (-this.fiPanY / this.fiScale) / ih;
        rect.style.width = rectW + "px";
        rect.style.height = rectH + "px";
        rect.style.left = Math.max(mx, Math.min(mx + mw - rectW, mx + cxFrac * mw - rectW / 2)) + "px";
        rect.style.top = Math.max(my, Math.min(my + mh - rectH, my + cyFrac * mh - rectH / 2)) + "px";
    }

    // ---- Estados ---------------------------------------------------------

    // ESTADO 1 — foto/vídeo completo, centralizado (contexto da cena)
    static async _renderContext() {
        const overlay = this._inspectorEl;
        const caption = overlay.querySelector(".fi-caption");
        const faceId = this.inspectorFaceId;

        let detail = this.inspectorDetail;
        if (!detail) {
            try { detail = await CapIAuAPI.request(`/api/faces/face/${faceId}`); }
            catch (e) { console.error("[Inspector] erro ao buscar detalhe:", e); return; }
            if (this.inspectorFaceId !== faceId || !this.inspectorCard) return;
            this.inspectorDetail = detail;
        }

        this._fiResetView(false);

        if (detail.video_id) {
            const video = document.createElement("video");
            video.src = `/api/video/${detail.video_id}/stream`;
            video.muted = true; video.playsInline = true; video.preload = "auto";
            video.addEventListener("click", () => { if (video.paused) video.play().catch(() => {}); else video.pause(); });
            this._fiSetMedia(video);
            const ts = parseFloat(detail.timestamp) || 0;
            video.addEventListener("loadedmetadata", () => { try { video.currentTime = ts; } catch (e) {} }, { once: true });
            caption.textContent = `${detail.video_filename || "Vídeo"} · ${ts.toFixed(1)}s`;
        } else if (detail.photo_id) {
            const img = document.createElement("img");
            img.src = `/api/photo/${detail.photo_id}/file`;
            this._fiSetMedia(img, img.src);
            caption.textContent = detail.photo_filename || "Foto";
        } else {
            caption.textContent = "Mídia de origem indisponível";
        }
    }

    // ESTADO 2 — aproxima no rosto (punch-in lento) e libera zoom/pan livres
    static async _renderZoom() {
        const detail = this.inspectorDetail;
        const el = this._fiMediaEl();
        if (!el || !detail) return;
        let box = detail.bounding_box;
        if (typeof box === "string") { try { box = JSON.parse(box); } catch (e) {} }
        if (!Array.isArray(box) || box.length < 4) return;
        this._fiFocusBox(box, 0);
        if (this._isRawPhoto() && this._rawPref()) this._loadRawNative();
    }

    // ESTADO 3 — Dinâmica Temporal: Split Comparativo (Fotos) ou Jog-Scrubber (Vídeos)
    static async _renderTemporalContext() {
        const overlay = this._inspectorEl;
        const caption = overlay.querySelector(".fi-caption");
        const loading = overlay.querySelector(".fi-loading");
        const badge = overlay.querySelector(".fi-badge-text");
        const faceId = this.inspectorFaceId;

        const winSec = this._scrubWinSec || parseFloat(localStorage.getItem("fi_scrub_win") || "2.5");
        this._scrubWinSec = winSec;

        loading.classList.add("active");
        loading.querySelector("span").textContent = "Buscando contexto temporal…";
        badge.textContent = "3/3 · Carregando…";

        let res = null;
        try {
            res = await CapIAuAPI.fetchFaceContextMedia(faceId, winSec);
        } catch (e) {
            console.error("[Inspector] Erro ao buscar contexto temporal:", e);
        }
        loading.classList.remove("active");

        if (this.inspectorFaceId !== faceId || this.inspectorState !== 3 || !this.inspectorCard) return;

        if (!res || res.status !== "ok") {
            badge.textContent = "3/3 · Contexto indisponível";
            caption.textContent = res ? res.message : "Erro ao carregar contexto temporal.";
            return;
        }

        this._temporalData = res;

        const splitView = overlay.querySelector(".fi-split-view");
        const mediaView = overlay.querySelector(".fi-media");
        const tempBar = overlay.querySelector(".fi-temporal-bar");
        const filmstripWrap = overlay.querySelector(".fi-filmstrip-wrap");
        const scrubberWrap = overlay.querySelector(".fi-scrubber-wrap");

        tempBar.style.display = "flex";

        if (res.type === "photo") {
            mediaView.style.display = "none";
            splitView.style.display = "flex";
            filmstripWrap.style.display = "flex";
            scrubberWrap.style.display = "none";

            this._syncInspectorChrome();
            badge.textContent = `3/3 · Disparos da Cena (${res.photos.length} fotos)`;

            // 1) Renderiza Âncora à esquerda
            const leftWrap = overlay.querySelector(".fi-split-media-left");
            leftWrap.innerHTML = "";
            const curPhoto = res.photos.find(p => p.is_current) || res.photos[0];
            if (curPhoto) {
                const anchorImg = document.createElement("img");
                anchorImg.src = curPhoto.file_url || curPhoto.proxy_url;
                anchorImg.onload = () => {
                    this._fiFocusElementBox(leftWrap, anchorImg, res.current_box);
                };
                leftWrap.appendChild(anchorImg);
            }

            // 2) Renderiza Filmstrip na base
            const itemsContainer = overlay.querySelector(".fi-filmstrip-items");
            itemsContainer.innerHTML = "";
            
            let initialNeighborId = null;
            res.photos.forEach((p) => {
                const item = document.createElement("div");
                item.className = `fi-filmstrip-item ${p.is_current ? 'is-anchor' : ''}`;
                item.dataset.photoId = p.id;
                
                const deltaLabel = p.is_current ? "★ Atual" : p.delta_seconds == null ? "sem hora" : (p.delta_seconds > 0 ? `+${p.delta_seconds}s` : `${p.delta_seconds}s`);
                item.innerHTML = `
                    <img src="${p.proxy_url}" alt="${p.filename}" loading="lazy">
                    <span class="fi-filmstrip-badge">${deltaLabel}</span>
                `;
                item.addEventListener("click", () => {
                    this._selectSplitNeighbor(p.id);
                });
                itemsContainer.appendChild(item);

                if (!p.is_current && initialNeighborId === null) {
                    initialNeighborId = p.id;
                }
            });

            if (initialNeighborId === null && res.photos.length > 0) {
                initialNeighborId = res.photos[0].id;
            }

            if (initialNeighborId !== null) {
                this._selectSplitNeighbor(initialNeighborId);
            }

        } else if (res.type === "video") {
            mediaView.style.display = "block";
            splitView.style.display = "none";
            filmstripWrap.style.display = "none";
            scrubberWrap.style.display = "flex";

            this._syncInspectorChrome();
            badge.textContent = `3/3 · Movimento do Rosto (±${res.window_seconds}s)`;

            let video = mediaView.querySelector("video");
            if (!video) {
                video = document.createElement("video");
                video.src = res.stream_url;
                video.muted = true; video.playsInline = true; video.preload = "auto";
                this._fiSetMedia(video);
            }
            
            video.currentTime = res.current_timestamp;
            caption.textContent = `${res.filename} · ${res.current_timestamp.toFixed(2)}s`;

            this._setupVideoScrubber(res, video);
        }
    }

    static _selectSplitNeighbor(photoId) {
        if (!this._temporalData || !this._temporalData.photos) return;
        const overlay = this._inspectorEl;
        const photo = this._temporalData.photos.find(p => p.id === photoId);
        if (!photo) return;

        this._selectedNeighborId = photoId;

        overlay.querySelectorAll(".fi-filmstrip-item").forEach(el => {
            el.classList.toggle("active", parseInt(el.dataset.photoId) === photoId);
        });

        const deltaLabel = photo.is_current ? "Disparo Atual" : photo.delta_seconds == null ? "Hora desconhecida" : (photo.delta_seconds >= 0 ? `Disparo +${photo.delta_seconds}s` : `Disparo ${photo.delta_seconds}s`);
        const titleEl = overlay.querySelector(".fi-split-right-title");
        if (titleEl) titleEl.textContent = `${deltaLabel} (${photo.filename})`;

        const curPhoto = this._temporalData.photos.find(p => p.is_current);
        overlay.querySelector(".fi-caption").textContent = `${curPhoto ? curPhoto.filename : ''}  ⟷  ${photo.filename}`;

        const rightWrap = overlay.querySelector(".fi-split-media-right");
        rightWrap.innerHTML = "";

        const img = document.createElement("img");
        img.src = photo.file_url || photo.proxy_url;

        let targetBox = null;
        if (photo.faces && photo.faces.length > 0) {
            const matching = photo.faces.find(f => f.is_matching_cluster);
            targetBox = matching ? matching.bounding_box : photo.faces[0].bounding_box;
        }

        img.onload = () => {
            this._fiFocusElementBox(rightWrap, img, targetBox);
        };
        rightWrap.appendChild(img);
    }

    static stepFilmstrip(dir) {
        if (!this._temporalData || !this._temporalData.photos || this._temporalData.photos.length <= 1) return;
        const photos = this._temporalData.photos;
        const curIdx = photos.findIndex(p => p.id === this._selectedNeighborId);
        let nextIdx = (curIdx === -1 ? 0 : curIdx) + dir;
        if (nextIdx < 0) nextIdx = photos.length - 1;
        if (nextIdx >= photos.length) nextIdx = 0;
        this._selectSplitNeighbor(photos[nextIdx].id);

        const activeItem = this._inspectorEl.querySelector(`.fi-filmstrip-item[data-photo-id="${photos[nextIdx].id}"]`);
        if (activeItem) {
            try { activeItem.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" }); } catch (e) {}
        }
    }

    static _setupVideoScrubber(res, video) {
        const overlay = this._inspectorEl;
        const playhead = overlay.querySelector(".fi-scrub-playhead");
        const detectMarker = overlay.querySelector(".fi-scrub-detect-marker");
        const timeLabel = overlay.querySelector(".fi-scrub-time-label");
        const ticksContainer = overlay.querySelector(".fi-scrub-ticks");

        overlay.querySelectorAll(".fi-win-btn").forEach(btn => {
            btn.classList.toggle("active", parseFloat(btn.dataset.win) === res.window_seconds);
        });

        const wStart = res.window_start;
        const wEnd = res.window_end;
        const curTs = res.current_timestamp;
        const wSec = res.window_seconds;

        const detectPct = ((curTs - wStart) / Math.max(0.1, wEnd - wStart)) * 100;
        detectMarker.style.left = `${Math.max(0, Math.min(100, detectPct))}%`;

        ticksContainer.innerHTML = `
            <span>-${wSec.toFixed(1)}s (${wStart.toFixed(1)}s)</span>
            <span style="color: #f59e0b; font-weight:600;">★ Detecção (${curTs.toFixed(1)}s)</span>
            <span>+${wSec.toFixed(1)}s (${wEnd.toFixed(1)}s)</span>
        `;

        const updatePlayhead = (ts) => {
            const pct = ((ts - wStart) / Math.max(0.1, wEnd - wStart)) * 100;
            playhead.style.left = `${Math.max(0, Math.min(100, pct))}%`;
            const delta = ts - curTs;
            const deltaStr = delta >= 0 ? `+${delta.toFixed(2)}s` : `${delta.toFixed(2)}s`;
            timeLabel.textContent = `${ts.toFixed(2)}s (${deltaStr})`;
        };

        updatePlayhead(video.currentTime || curTs);

        if (this._videoTimeUpdateHandler) {
            video.removeEventListener("timeupdate", this._videoTimeUpdateHandler);
        }
        this._videoTimeUpdateHandler = () => {
            if (this.inspectorState === 3 && this._temporalData && this._temporalData.type === "video") {
                if (video.currentTime >= wEnd) {
                    video.currentTime = wStart;
                } else if (video.currentTime < wStart) {
                    video.currentTime = wStart;
                }
                updatePlayhead(video.currentTime);
            }
        };
        video.addEventListener("timeupdate", this._videoTimeUpdateHandler);
    }

    static scrubVideoDelta(delta) {
        if (!this._temporalData || this._temporalData.type !== "video") return;
        const video = this._fiMediaEl();
        if (!video || video.tagName !== "VIDEO") return;
        const res = this._temporalData;
        const nextTime = Math.max(res.window_start, Math.min(res.window_end, (video.currentTime || res.current_timestamp) + delta));
        video.currentTime = nextTime;
        const timeLabel = this._inspectorEl.querySelector(".fi-scrub-time-label");
        const playhead = this._inspectorEl.querySelector(".fi-scrub-playhead");
        if (playhead) {
            const pct = ((nextTime - res.window_start) / Math.max(0.1, res.window_end - res.window_start)) * 100;
            playhead.style.left = `${Math.max(0, Math.min(100, pct))}%`;
        }
        if (timeLabel) {
            const diff = nextTime - res.current_timestamp;
            const diffStr = diff >= 0 ? `+${diff.toFixed(2)}s` : `${diff.toFixed(2)}s`;
            timeLabel.textContent = `${nextTime.toFixed(2)}s (${diffStr})`;
        }
        this._inspectorEl.querySelector(".fi-caption").textContent = `${res.filename} · ${nextTime.toFixed(2)}s`;
    }

    static toggleVideoLoop() {
        if (!this._temporalData || this._temporalData.type !== "video") return;
        const video = this._fiMediaEl();
        if (!video || video.tagName !== "VIDEO") return;
        const playBtn = this._inspectorEl.querySelector(".fi-btn-play-loop");
        if (video.paused) {
            if (video.currentTime >= this._temporalData.window_end || video.currentTime < this._temporalData.window_start) {
                video.currentTime = this._temporalData.window_start;
            }
            video.play().catch(() => {});
            if (playBtn) playBtn.innerHTML = '<i class="fa-solid fa-pause"></i>';
        } else {
            video.pause();
            if (playBtn) playBtn.innerHTML = '<i class="fa-solid fa-play"></i>';
        }
    }

    static setScrubWindow(winSec) {
        this._scrubWinSec = parseFloat(winSec);
        try { localStorage.setItem("fi_scrub_win", String(this._scrubWinSec)); } catch (e) {}
        if (this.inspectorState === 3 && this._temporalData && this._temporalData.type === "video") {
            this._renderTemporalContext();
        }
    }

    // Setas ← → : troca o inspetor para o rosto anterior/próximo do grid
    static stepInspector(dir) {
        const card = this.inspectorCard;
        if (!card) return;
        const container = card.parentElement;
        if (!container) return;
        const cards = Array.from(container.querySelectorAll(".fullscreen-face-card, .disambiguation-item, .group-manager-face-card, .face-cluster-card"));
        const idx = cards.indexOf(card);
        if (idx === -1) return;
        let n = idx + dir;
        if (n < 0) n = cards.length - 1;
        if (n >= cards.length) n = 0;
        const nextCard = cards[n];
        if (!nextCard || nextCard === card) return;

        try { nextCard.scrollIntoView({ block: "nearest", behavior: "smooth" }); } catch (e) {}

        this.inspectorCard = nextCard;
        this.inspectorFaceId = nextCard.dataset.faceId;
        this.inspectorDetail = null;
        this.inspectorState = 0;
        this._temporalData = null;
        this._fiResetView(false);
        this._syncInspectorChrome();
        this.advanceInspector();
    }

    static closeInspector() {
        const overlay = this._inspectorEl;
        const card = this.inspectorCard;
        this.inspectorCard = null;
        this.inspectorFaceId = null;
        this.inspectorDetail = null;
        this.inspectorState = 0;
        this._temporalData = null;
        this.fiSpace = false; this.fiPanning = false;
        if (!overlay) return;

        const stage = overlay.querySelector(".fi-stage");
        const media = overlay.querySelector(".fi-media");
        const video = overlay.querySelector(".fi-wrap video");
        if (video) {
            video.pause();
            if (this._videoTimeUpdateHandler) {
                video.removeEventListener("timeupdate", this._videoTimeUpdateHandler);
            }
        }
        media.classList.remove("is-panning", "space-mode");
        overlay.querySelector(".fi-loading").classList.remove("active");

        const splitView = overlay.querySelector(".fi-split-view");
        const tempBar = overlay.querySelector(".fi-temporal-bar");
        if (splitView) splitView.style.display = "none";
        if (tempBar) tempBar.style.display = "none";
        if (media) media.style.display = "block";

        const playBtn = overlay.querySelector(".fi-btn-play-loop");
        if (playBtn) playBtn.innerHTML = '<i class="fa-solid fa-play"></i>';

        // Encolhe o palco de volta ao card de origem
        if (card && stage) {
            const sr = stage.getBoundingClientRect();
            const cr = card.getBoundingClientRect();
            if (sr.width && cr.width) {
                const scale = Math.max(0.12, Math.min(0.6, cr.width / sr.width));
                const dx = (cr.left + cr.width / 2) - (sr.left + sr.width / 2);
                const dy = (cr.top + cr.height / 2) - (sr.top + sr.height / 2);
                stage.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
            }
        }
        overlay.classList.remove("visible");

        // Limpa a mídia após o fade (só se ninguém reabriu nesse meio-tempo)
        setTimeout(() => {
            if (this.inspectorCard) return;
            const wrap = overlay.querySelector(".fi-wrap");
            if (wrap) wrap.innerHTML = "";
            this._fiResetView(false);
            overlay.querySelector(".fi-minimap").style.display = "none";
            stage.style.transition = "none";
            stage.style.transform = "none";
            void stage.offsetWidth;
            stage.style.transition = "";
            overlay.querySelector(".fi-badge-text").textContent = "";
            overlay.querySelector(".fi-caption").textContent = "";
        }, 300);
    }
}


