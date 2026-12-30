import { STATE } from "./state.js";
import { KEYMAP_SERVICE } from "./keymapService.js";
import { layoutFromLegacy, legacyFromLayout, LayoutHistory, serializeLayout, normalizeBands, hasBands, convertTimelinePosition, BAND_EDGES, CENTER_STAGE, TIMELINE_ID, MONITOR_IDS, CENTER_PANEL_IDS, PLACED_ONLY_IDS } from "./dockModel.js";
import { normalizeStacks, stackGuests, stackOf, removeFromStack, setCorner, bandOf, placeTimeline, toggleTimelineSide, timelineExpanded, timelineIsColumn, monitorsInBlock } from "./dockOps.js";
import { COLLAPSIBLE_PANELS, REOPEN_LINE_IDS, edgeInLine, collapseButtonFor, visibleSplitters, loadCollapsed, saveCollapsed } from "./panelCollapse.js";

window.popoutWindows = {};

export const DEFAULT_POPOUT_TITLES = {
    "sidebar-left": "Destacar Biblioteca",
    "inspector-panel": "Destacar Ajustes & Efeitos",
    "sidebar-right": "Destacar Painel Lateral",
    "timeline-panel": "Destacar em Janela Flutuante",
    "source-player-panel": "Destacar Player",
    "program-player-panel": "Destacar Player"
};

export const DEFAULT_POPOUT_HTML = '<i class="fa-solid fa-up-right-from-square"></i>';

/**
 * Retorna o nome fixo da janela popout para reutilização multi-monitor.
 */
export function getPopoutWindowName(panelId) {
    if (panelId === "dual-sidebar") return "CapIAu_DualSidebar_Window";
    if (panelId === "sidebar-left") return "CapIAu_Library_Window";
    if (panelId === "inspector-panel") return "CapIAu_Inspector_Window";
    if (panelId === "sidebar-right") return "CapIAu_RightSidebar_Window";
    if (panelId === "timeline-panel") return "CapIAu_Timeline_Window";
    if (panelId === "source-player-panel") return "CapIAu_SourcePlayer_Window";
    if (panelId === "program-player-panel") return "CapIAu_ProgramPlayer_Window";
    return `CapIAu_${panelId.replace(/-/g, "_")}_Window`;
}

export function getPanelIdFromWindowName(windowName) {
    if (windowName === "CapIAu_DualSidebar_Window") return "dual-sidebar";
    if (windowName === "CapIAu_Library_Window") return "sidebar-left";
    if (windowName === "CapIAu_Inspector_Window") return "inspector-panel";
    if (windowName === "CapIAu_RightSidebar_Window") return "sidebar-right";
    if (windowName === "CapIAu_Timeline_Window") return "timeline-panel";
    if (windowName === "CapIAu_SourcePlayer_Window") return "source-player-panel";
    if (windowName === "CapIAu_ProgramPlayer_Window") return "program-player-panel";
    return null;
}

/**
 * Procura um elemento pelo ID varrendo a janela principal e qualquer janela popout aberta.
 */
export function getActiveElement(id) {
    for (const name in window.popoutWindows) {
        const win = window.popoutWindows[name];
        if (win && !win.closed) {
            try {
                const el = win.document?.getElementById(id);
                if (el) return el;
            } catch (err) {}
        }
    }
    return document.getElementById(id);
}

/**
 * Procura um elemento usando querySelector varrendo a janela principal e qualquer janela popout aberta.
 */
export function getActiveQuerySelector(selector) {
    for (const name in window.popoutWindows) {
        const win = window.popoutWindows[name];
        if (win && !win.closed) {
            try {
                const el = win.document?.querySelector(selector);
                if (el) return el;
            } catch (err) {}
        }
    }
    return document.querySelector(selector);
}

/**
 * Mudar um <video>/<audio> de documento (adoptNode) faz o navegador reiniciar o elemento:
 * volta a 0 s e pausa (medido no spike F0). Guarda tempo e reprodução antes e reaplica depois,
 * já e de novo quando os metadados recarregam.
 */
export function preserveMediaAcrossDocuments(root) {
    const states = Array.from(root.querySelectorAll("video, audio"))
        .filter(m => m.currentSrc || m.srcObject)
        .map(m => ({ m, time: m.currentTime, paused: m.paused }));
    return () => {
        states.forEach(({ m, time, paused }) => {
            const apply = () => {
                if (!m.srcObject && Number.isFinite(time) && time > 0) m.currentTime = time;
                if (!paused) m.play().catch(() => {});
            };
            const onMeta = () => { m.removeEventListener("loadedmetadata", onMeta); apply(); };
            m.addEventListener("loadedmetadata", onMeta);
            setTimeout(() => m.removeEventListener("loadedmetadata", onMeta), 5000);
            apply();
        });
    };
}

/**
 * Põe os nós (ignorando null) no começo do contêiner, nessa ordem, movendo só o que está fora do
 * lugar. Mover um painel no DOM faz a alça perder a captura do ponteiro no meio de um arrasto.
 */
/** Linha de expandir de cada painel que pode ir para uma faixa (laterais e timeline). */
const BAND_LINE_IDS = { ...REOPEN_LINE_IDS, [TIMELINE_ID]: "reopen-timeline" };
/** Altura do divisor da faixa (5px): a faixa com a timeline sozinha = altura dela + divisor. */
const BAND_RESIZER_H = 5;

/**
 * Altura inicial da timeline (sem valor salvo): uma fração da altura útil (tela menos o cabeçalho),
 * dentro de 240..560 px. Mesmo raciocínio das larguras iniciais das colunas. Pura.
 */
export function initialTimelineHeight(viewportH, headerH = 36, ratio = 0.36) {
    const h = Number.isFinite(viewportH) && viewportH > 0 ? viewportH : 900;
    return Math.round(Math.max(240, Math.min(560, (h - headerH) * ratio)));
}

function placeInOrder(container, nodes) {
    nodes.filter(Boolean).forEach((node, i) => {
        const current = container.children[i];
        if (current !== node) container.insertBefore(node, current || null);
    });
}

export class WorkspaceManager {
    constructor() {
        this.channel = new BroadcastChannel("capiau-workspace-sync");
        this.poppedElements = {};
        this.originalParents = {};
        this.originalNextSiblings = {};
        this.monitorsLayout = localStorage.getItem("capiau_monitors_layout") || "auto";
        this.resolvedMonitorsLayout = "side-by-side";
        this.autoMonitorsObserver = null;
        this._autoMonitorsRaf = null;
        // "center" (embaixo dos monitores), "band" (numa faixa) ou "column" (coluna do editor); sai das
        // faixas e de columnOrder, ver loadTimelinePosition.
        this.timelinePosition = "center";
        this.isZenMode = false;
        this.preZenState = null;
        this.defaultColumnOrder = ["sidebar-left", "inspector-panel", "center-stage", "sidebar-right"];
        this.columnOrder = [...this.defaultColumnOrder];
        const savedOrder = localStorage.getItem("capiau_column_order");
        if (savedOrder) {
            try {
                const parsed = JSON.parse(savedOrder);
                if (Array.isArray(parsed) && parsed.length > 0) {
                    this.columnOrder = parsed;
                }
            } catch (e) {}
        }

        // Laterais empilhadas numa mesma coluna (F2b drag & dock), de cima para baixo.
        this.columnStacks = [];
        try {
            this.columnStacks = normalizeStacks(JSON.parse(localStorage.getItem("capiau_column_stacks") || "[]"));
        } catch (e) {}

        // Faixas inteiras em cima/embaixo do editor (F2c) e quem fica com cada canto.
        this.bands = { top: [], bottom: [] };
        this.bandCorners = {};
        try {
            const saved = JSON.parse(localStorage.getItem("capiau_dock_bands") || "null");
            if (saved) ({ bands: this.bands, corners: this.bandCorners } = normalizeBands(saved.bands, saved.corners));
        } catch (e) {}
        this.loadTimelinePosition();

        // Painéis recolhidos (Biblioteca, Ajustes, Painel Lateral), valem em qualquer lugar e ficam
        // salvos ao reabrir. Os recolhidos sozinhos (Painel Lateral sem abas) não vão para o salvo.
        this.collapsedPanels = loadCollapsed(localStorage);
        this.autoCollapsedPanels = new Set();

        this.pendingColumnOrder = [...this.columnOrder];
        this.pendingTimelinePosition = this.timelineShape();
        this.pendingMonitorsLayout = this.monitorsLayout;

        this.columnMetadata = {
            "sidebar-left": { title: "Biblioteca / Mídia", icon: "fa-folder-open", desc: "Mídias, pastas e bins do projeto" },
            "inspector-panel": { title: "Inspetor / Efeitos", icon: "fa-sliders", desc: "Propriedades, transformações e ajustes" },
            "center-stage": { title: "Monitores & Preview", icon: "fa-desktop", desc: "Source Player, Program Player e Timeline Central" },
            "timeline-panel": { title: "Timeline", icon: "fa-film", desc: "Linha do tempo como coluna do editor" },
            "source-player-panel": { title: "Source", icon: "fa-tv", desc: "Monitor Source fora do bloco, como coluna" },
            "program-player-panel": { title: "Program", icon: "fa-tv", desc: "Monitor Program fora do bloco, como coluna" },
            "sidebar-right": { title: "Ferramentas / Painel Direito", icon: "fa-toolbox", desc: "Ferramentas secundárias, exportação e IA" },
            "tabpanel-transcript": { title: "Falas", icon: "fa-microphone", desc: "Transcrição e inspetor de falas como coluna" },
            "tabpanel-vision": { title: "Visão IA", icon: "fa-eye", desc: "Análise visual dos planos como coluna" },
            "tabpanel-chat": { title: "Chat IA", icon: "fa-comments", desc: "Assistente de montagem CapIAu como coluna" },
            "tabpanel-search": { title: "Busca", icon: "fa-magnifying-glass", desc: "Resultados da busca semântica como coluna" },
            "tabpanel-tasks": { title: "Tarefas", icon: "fa-list-check", desc: "Fila de processamento em segundo plano como coluna" },
            "tabpanel-logs": { title: "Logs", icon: "fa-terminal", desc: "Registro de eventos e terminal como coluna" },
            "tabpanel-index": { title: "Índice", icon: "fa-table-list", desc: "Índice tabular da sequência (clipes, transições e marcadores) como coluna" },
            "tabpanel-docreader": { title: "Leitor", icon: "fa-file-lines", desc: "Leitor de roteiros, créditos e documentos do projeto" },
            "tabpanel-themes": { title: "Temas", icon: "fa-tags", desc: "Organização por temas e tags como coluna" },
            "tabpanel-faces": { title: "Rostos", icon: "fa-user-friends", desc: "Galeria e clusters faciais como coluna" },
            "tabpanel-titles": { title: "Títulos", icon: "fa-font", desc: "Modelos e edição de títulos como coluna" },
            "tabpanel-docs": { title: "Docs", icon: "fa-file-text", desc: "Documentos de contexto e roteiro como coluna" }
        };

        this.workspacePresets = {
            "default": {
                name: "Padrão",
                columns: ["sidebar-left", "inspector-panel", "center-stage", "sidebar-right"],
                timeline: "center",
                monitors: "side-by-side"
            },
            "inspector-right": {
                name: "Inspetor à Direita",
                columns: ["sidebar-left", "center-stage", "inspector-panel", "sidebar-right"],
                timeline: "center",
                monitors: "side-by-side"
            },
            "decupagem": {
                name: "Foco em Decupagem",
                columns: ["sidebar-left", "center-stage", "sidebar-right", "inspector-panel"],
                timeline: "center",
                monitors: "side-by-side"
            },
            "montagem": {
                name: "Foco em Montagem",
                columns: ["sidebar-left", "inspector-panel", "center-stage", "sidebar-right"],
                timeline: "bottom-full",
                monitors: "stacked"
            }
        };

        this._timelineResizeAnimRaf = null;
        this._lastTimelineCustomHeight = null;

        // Histórico de layout (F1 do plano de janelas drag & dock): cada método que muda a
        // disposição dos painéis registra o novo estado, uma entrada por ação do usuário.
        this.layoutHistory = new LayoutHistory();
        // F3: janelas abertas durante um arrasto; o painel só entra nelas quando o mouse é solto.
        this._deferredPopouts = new Map();
        this._layoutHistoryReady = false;
        this._applyingLayout = false;
        this._layoutCommitTimer = null;
        [
            "setTimelinePosition", "setMonitorsLayout", "applyColumnsOrder", "setColumnLayout", "applyWorkspace",
            "attachPanelToPopout", "attachDualPanelsToPopout", "restorePanel", "restoreDualPopout"
        ].forEach((name) => {
            const original = this[name].bind(this);
            this[name] = (...args) => {
                const result = original(...args);
                this.scheduleLayoutCommit();
                return result;
            };
        });

        this.init();
    }

    /** Estado legado atual (colunas, timeline, monitores e janelas destacadas) para o DockModel. */
    getLegacyLayoutState() {
        const isOpen = (w) => !!(w && !w.closed);
        const dualWin = window.popoutWindows?.["dual-sidebar"];
        let dual = null;
        if (isOpen(dualWin)) {
            const panels = (localStorage.getItem("capiau_dual_popout_panels") || "").split(",").filter(Boolean);
            if (panels.length === 2) {
                dual = { panels, layout: localStorage.getItem("capiau_dual_popout_layout") || "side-by-side" };
            }
        }
        const groupWin = window.popoutWindows?.["group"];
        const groupPanels = this.getGroupPanels();
        const group = groupPanels.length >= 2
            ? { panels: groupPanels, arrangement: localStorage.getItem("capiau_group_popout_arrangement") || "row" }
            : null;
        const popped = Object.keys(window.popoutWindows || {}).filter(id =>
            id !== "dual-sidebar" && id !== "group" && isOpen(window.popoutWindows[id])
            && window.popoutWindows[id] !== dualWin && window.popoutWindows[id] !== groupWin
        );
        const legacy = {
            columnOrder: [...this.columnOrder],
            timelinePosition: this.timelinePosition,
            monitorsLayout: this.monitorsLayout,
            columnStacks: this.columnStacks.map(st => [...st]),
            popped,
            dual,
            group,
            tabStrips: window.tabPanels?.getStrips?.() || {}
        };
        if (hasBands(this.bands)) {
            legacy.bands = { top: [...this.bands.top], bottom: [...this.bands.bottom] };
            legacy.bandCorners = { ...this.bandCorners };
        }
        return legacy;
    }

    /** Colunas no formato do dockOps: ordem, pilhas e, se houver, faixas e cantos. */
    getColumnState() {
        const state = { order: [...this.columnOrder], stacks: this.columnStacks.map(st => [...st]) };
        if (hasBands(this.bands)) {
            state.bands = { top: [...this.bands.top], bottom: [...this.bands.bottom] };
            state.corners = { ...this.bandCorners };
        }
        return state;
    }

    /**
     * Aplica ordem das colunas + pilhas de laterais de uma vez (um passo no histórico).
     * bands/corners (F2c): ausentes = faixas continuam como estão; { top: [], bottom: [] } = sem faixas.
     */
    setColumnLayout(order, stacks, bands, corners, skipSplitterReinit = false) {
        this.columnStacks = normalizeStacks(stacks);
        if (bands !== undefined) {
            this.keepTimelineHeight(normalizeBands(bands, corners).bands);
            this.storeBands(bands, corners);
        }
        try {
            localStorage.setItem("capiau_column_stacks", JSON.stringify(this.columnStacks));
        } catch (e) {}
        this.applyColumnsOrder(order, true, skipSplitterReinit);
    }

    /**
     * A timeline muda de lugar com a altura que tinha: faixa nova só com ela fica com essa altura;
     * de volta para baixo dos monitores, volta com a altura salva de lá (ou a atual).
     */
    keepTimelineHeight(nextBands) {
        const edge = bandOf(nextBands, TIMELINE_ID);
        const was = bandOf(this.bands, TIMELINE_ID);
        if (edge === was) return;
        const h = this.currentTimelineHeight();
        if (!h) return;
        try {
            if (edge && !this.bands[edge].length) localStorage.setItem(`capiau_band_h_${edge}`, String(h + BAND_RESIZER_H));
            if (!edge && !(parseFloat(localStorage.getItem("layout-dim-splitter-timeline")) > 50)) {
                localStorage.setItem("layout-dim-splitter-timeline", String(h));
            }
        } catch (e) {}
    }

    /** Guarda faixas e cantos. */
    storeBands(bands, corners) {
        ({ bands: this.bands, corners: this.bandCorners } = normalizeBands(bands, corners));
        try {
            localStorage.setItem("capiau_dock_bands", JSON.stringify({ bands: this.bands, corners: this.bandCorners }));
        } catch (e) {}
        this.deriveTimelinePosition();
    }

    /**
     * Onde está a timeline (F2c parte 2): numa faixa ("band"), como coluna em columnOrder ("column")
     * ou embaixo dos monitores ("center"). Faixas e colunas mandam; timelinePosition só resume.
     */
    deriveTimelinePosition() {
        this.timelinePosition = bandOf(this.bands, TIMELINE_ID) ? "band"
            : this.columnOrder.includes(TIMELINE_ID) ? "column" : "center";
        try { localStorage.setItem("capiau_timeline_position", this.timelinePosition); } catch (e) {}
    }

    /** Lê a posição salva; as antigas (bottom-left/right/full) viram a faixa de baixo com os mesmos cantos. */
    loadTimelinePosition() {
        const saved = localStorage.getItem("capiau_timeline_position");
        const conv = convertTimelinePosition(saved === "bottom" ? "bottom-full" : saved, this.bands, this.bandCorners, this.columnOrder);
        // Faixa vence coluna: a timeline não fica nos dois lugares.
        if (conv.timelinePosition === "band") this.columnOrder = this.columnOrder.filter(id => id !== TIMELINE_ID);
        const edge = bandOf(conv.bands, TIMELINE_ID);
        if (edge && !bandOf(this.bands, TIMELINE_ID) && !this.bands[edge].length && !localStorage.getItem(`capiau_band_h_${edge}`)) {
            // Faixa nova só com a timeline: fica com a altura que a timeline tinha embaixo.
            const h = parseFloat(localStorage.getItem("layout-dim-splitter-studio-timeline")) || parseFloat(localStorage.getItem("layout-dim-splitter-timeline"));
            if (h > 50) { try { localStorage.setItem(`capiau_band_h_${edge}`, String(Math.round(h) + BAND_RESIZER_H)); } catch (e) {} }
        }
        this.storeBands(conv.bands, conv.bandCorners);
    }

    /**
     * Posição da timeline com os nomes de antes, para menus, botões e workspaces: "center",
     * "bottom-full" / "bottom-left" / "bottom-right" (faixa de baixo com esses cantos), "band"
     * (outra combinação: faixa de cima, só sob o centro) ou "column".
     */
    timelineShape() {
        const edge = bandOf(this.bands, TIMELINE_ID);
        if (!edge) return this.timelinePosition === "column" ? "column" : "center";
        if (edge !== "bottom") return "band";
        const state = this.getColumnState();
        const left = timelineExpanded(state, "left");
        const right = timelineExpanded(state, "right");
        return left && right ? "bottom-full" : left ? "bottom-left" : right ? "bottom-right" : "band";
    }

    /** Tira um painel da pilha antes de destacá-lo (ele sai sozinho para a janela nova). */
    detachFromStack(panelId) {
        if (!stackOf(this.columnStacks, panelId)) return;
        const next = removeFromStack(this.getColumnState(), panelId);
        this.setColumnLayout(next.order, next.stacks);
    }

    // ── Faixas inteiras em cima/embaixo do editor (F2c) ──────────────────────
    //
    // O .workspace fica dentro de uma moldura em grade (.dock-frame) de 3 × 3:
    //   linha 1 = faixa de cima, linha 3 = faixa de baixo, coluna 1/3 = coluna da ponta que ficou
    //   com um canto ("column"): ela sai do .workspace e vai até o fim, e a faixa encurta.
    // O renderizador legado continua montando colunas e timeline dentro do .workspace; renderBands
    // roda depois dele e leva os membros de faixa e as colunas da ponta para a moldura.

    ensureDockFrame(workspace) {
        if (workspace.parentElement?.classList.contains("dock-frame")) return workspace.parentElement;
        const frame = document.createElement("div");
        frame.className = "dock-frame";
        workspace.before(frame);
        frame.appendChild(workspace);
        return frame;
    }

    /**
     * Colunas de cada lado do centro na ordem de columnOrder, sem os membros de faixa e sem os
     * convidados de pilha (que vão dentro do anfitrião).
     */
    sideColumns() {
        const members = new Set([...this.bands.top, ...this.bands.bottom]);
        const guests = stackGuests(this.columnStacks);
        const cols = this.columnOrder.filter(id => !members.has(id) && !guests.has(id));
        const ci = cols.indexOf(CENTER_STAGE);
        if (ci === -1) return { left: cols, right: [] };
        return { left: cols.slice(0, ci), right: cols.slice(ci + 1) };
    }

    cornerOwnedByColumn(side, edge) {
        const key = (edge === "top" ? "t" : "b") + (side === "left" ? "l" : "r");
        return this.bands[edge].length > 0 && this.bandCorners[key] === "column";
    }

    renderBands() {
        const workspace = document.querySelector(".workspace");
        if (!workspace) return;
        const frame = this.ensureDockFrame(workspace);
        const isPopped = (id) => !!(window.popoutWindows?.[id] && !window.popoutWindows[id].closed);
        const members = new Set([...this.bands.top, ...this.bands.bottom]);
        const local = (id) => {
            if (!id || id === CENTER_STAGE || isPopped(id)) return null;
            const el = this.findPanelElement(id);
            return el && el.ownerDocument === document ? el : null;
        };

        document.querySelectorAll(".dock-band-member").forEach(el => {
            if (!members.has(el.id)) el.classList.remove("dock-band-member", "dock-band-last");
        });

        // Lado que fica com um canto: todas as colunas daquele lado do centro vão até o fim, juntas.
        const sides = this.sideColumns();
        const pulled = {};
        ["left", "right"].forEach(side => {
            let cell = frame.querySelector(`:scope > .dock-edge[data-side="${side}"]`);
            const els = sides[side].map(local).filter(Boolean);
            const top = this.cornerOwnedByColumn(side, "top");
            const bottom = this.cornerOwnedByColumn(side, "bottom");
            if (!els.length || (!top && !bottom)) {
                if (cell) {
                    // Sobrou algo dentro (painel ou linha)? Volta para o editor; o arranjo seguinte acerta a ordem.
                    const back = [...cell.children].filter(c => !c.classList.contains("dock-edge-resizer") && !c.classList.contains("dock-edge-splitter"));
                    if (side === "left") workspace.prepend(...back); else workspace.append(...back);
                    cell.remove();
                }
                return;
            }
            if (!cell) {
                cell = document.createElement("div");
                cell.className = "dock-edge";
                cell.dataset.side = side;
                const resizer = document.createElement("div");
                resizer.className = "dock-edge-resizer";
                resizer.setAttribute("data-tooltip", "Arraste para redimensionar");
                cell.appendChild(resizer);
                // O divisor que encosta no editor redimensiona a coluna de dentro (a vizinha do centro).
                this.bindEdgeResizer(resizer, side, () => document.getElementById(cell.dataset.panel));
                frame.appendChild(cell);
            }
            const resizer = cell.querySelector(":scope > .dock-edge-resizer");
            const oldSplitters = [...cell.querySelectorAll(":scope > .dock-edge-splitter")];
            const want = [];
            els.forEach((el, i) => {
                if (i > 0) {
                    let splitter = oldSplitters.find(sp => sp.dataset.next === el.id);
                    if (!splitter) {
                        splitter = document.createElement("div");
                        splitter.className = "dock-edge-splitter";
                        splitter.dataset.next = el.id;
                        splitter.setAttribute("data-tooltip", "Arraste para redimensionar");
                        // Entre duas colunas da célula, redimensiona a de fora, como os divisores do editor.
                        this.bindEdgeResizer(splitter, side, () => document.getElementById(side === "left" ? splitter.dataset.prev : splitter.dataset.next));
                    }
                    splitter.dataset.prev = els[i - 1].id;
                    want.push(splitter);
                }
                const line = document.getElementById(BAND_LINE_IDS[el.id]);
                want.push(...(side === "left" ? [line, el] : [el, line]));
            });
            if (side === "left") want.push(resizer); else want.unshift(resizer);
            oldSplitters.forEach(sp => { if (!want.includes(sp)) sp.remove(); });
            [...cell.children].forEach(c => { if (!want.includes(c)) workspace.appendChild(c); });
            placeInOrder(cell, want);
            cell.dataset.panel = (side === "left" ? els[els.length - 1] : els[0]).id;
            cell.style.gridColumn = side === "left" ? "1" : "3";
            cell.style.gridRow = `${top ? 1 : 2} / ${bottom ? 4 : 3}`;
            pulled[side] = { top, bottom };
        });

        BAND_EDGES.forEach(edge => {
            let band = frame.querySelector(`:scope > .dock-band[data-edge="${edge}"]`);
            const ids = this.bands[edge];
            if (!ids.length) {
                if (band) {
                    band.querySelectorAll(".dock-band-row > :not(.dock-band-splitter)").forEach(c => workspace.appendChild(c));
                    band.remove();
                }
                return;
            }
            if (!band) {
                band = document.createElement("div");
                band.className = "dock-band";
                band.dataset.edge = edge;
                band.innerHTML = '<div class="dock-band-resizer" data-tooltip="Arraste para redimensionar"></div><div class="dock-band-row"></div>';
                const resizer = band.firstElementChild;
                if (edge === "top") band.appendChild(resizer);
                this.bindBandResizer(resizer, band, edge);
                frame.appendChild(band);
            }
            const row = band.querySelector(":scope > .dock-band-row");
            const oldSplitters = [...row.querySelectorAll(":scope > .dock-band-splitter")];
            const want = [];
            let present = 0;
            ids.forEach(id => {
                const el = local(id);
                if (!el) return;
                if (present > 0) {
                    let splitter = oldSplitters.find(sp => sp.dataset.next === id);
                    if (!splitter) {
                        splitter = document.createElement("div");
                        splitter.className = "dock-band-splitter";
                        splitter.dataset.next = id;
                        splitter.setAttribute("data-tooltip", "Arraste para redimensionar");
                        this.bindBandSplitter(splitter, row);
                    }
                    want.push(splitter);
                }
                want.push(document.getElementById(BAND_LINE_IDS[id]), el);
                el.classList.remove("dock-stack-host", "dock-stack-guest", "dock-stack-self-collapsed");
                el.style.removeProperty("--dock-guest-h");
                el.classList.add("dock-band-member");
                const w = parseFloat(localStorage.getItem(`capiau_band_w_${id}`));
                el.classList.toggle("has-band-w", !isNaN(w) && w > 120);
                if (!isNaN(w) && w > 120) el.style.setProperty("--dock-band-w", `${w}px`);
                present++;
            });
            oldSplitters.forEach(sp => { if (!want.includes(sp)) sp.remove(); });
            placeInOrder(row, want);
            // Quem saiu desta faixa (ex.: a timeline voltando para o centro) volta para o editor.
            [...row.children].forEach(c => { if (!want.includes(c)) workspace.appendChild(c); });
            band.hidden = present === 0;
            band.classList.toggle("has-timeline", ids.includes(TIMELINE_ID) && !!local(TIMELINE_ID));
            const h = parseFloat(localStorage.getItem(`capiau_band_h_${edge}`));
            band.style.setProperty("--dock-band-h", `${!isNaN(h) && h > 80 ? h : 260}px`);
            band.style.gridRow = edge === "top" ? "1" : "3";
            band.style.gridColumn = `${pulled.left?.[edge] ? 2 : 1} / ${pulled.right?.[edge] ? 3 : 4}`;
        });

        this.renderCornerToggles(sides, local);
    }

    /** Setinha no rodapé (e no topo) da coluna da ponta: alterna quem fica com o canto. */
    renderCornerToggles(sides, local) {
        document.querySelectorAll(".dock-corner-toggle").forEach(b => b.remove());
        ["left", "right"].forEach(side => {
            // Na coluna da ponta; recolhida, na próxima aberta daquele lado.
            const fromEdge = (side === "left" ? sides[side] : [...sides[side]].reverse()).map(local).filter(Boolean);
            const el = fromEdge.find(e => !this.isPanelCollapsed(e.id)) || fromEdge[0];
            if (!el) return;
            BAND_EDGES.forEach(edge => {
                if (!this.bands[edge].length) return;
                const corner = (edge === "top" ? "t" : "b") + (side === "left" ? "l" : "r");
                const grow = !this.cornerOwnedByColumn(side, edge);
                const up = edge === "top" ? grow : !grow;
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = `dock-corner-toggle dock-corner-${edge}`;
                btn.innerHTML = `<i class="fa-solid fa-chevron-${up ? "up" : "down"}"></i>`;
                btn.setAttribute("data-tooltip", grow ? `Estender até ${edge === "top" ? "em cima" : "embaixo"}` : "Deixar a faixa passar");
                btn.addEventListener("pointerdown", (e) => e.stopPropagation());
                btn.addEventListener("click", (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    this.setBandCorner(corner, grow ? "column" : "band");
                });
                el.appendChild(btn);
            });
        });
    }

    setBandCorner(corner, mode) {
        const next = setCorner(this.getColumnState(), corner, mode);
        if (!next) return false;
        this.setColumnLayout(next.order, next.stacks, next.bands || { top: [], bottom: [] }, next.corners || {});
        window.dockDrag?.showToast?.("undo", mode === "column" ? "Layout alterado: coluna até o fim" : "Layout alterado: faixa passa inteira");
        return true;
    }

    /** Arrasto de redimensionar (pointer capture): onMove(dx, dy), onEnd(). */
    bindResizeDrag(handle, onStart, onMove, onEnd) {
        handle.addEventListener("pointerdown", (e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            handle.setPointerCapture(e.pointerId);
            const x0 = e.clientX, y0 = e.clientY;
            if (onStart() === false) return;
            handle.classList.add("active");
            document.body.classList.add("layout-resizing");
            const move = (ev) => onMove(ev.clientX - x0, ev.clientY - y0);
            const up = () => {
                handle.classList.remove("active");
                document.body.classList.remove("layout-resizing");
                handle.removeEventListener("pointermove", move);
                handle.removeEventListener("pointerup", up);
                handle.removeEventListener("pointercancel", up);
                onEnd();
                window.dispatchEvent(new Event("resize"));
            };
            handle.addEventListener("pointermove", move);
            handle.addEventListener("pointerup", up);
            handle.addEventListener("pointercancel", up);
        });
    }

    bindBandResizer(resizer, band, edge) {
        let h0 = 0;
        let raf = null;
        // Faixa com a timeline: o canvas acompanha a cada quadro, sem esticar nem piscar (Seção I.3 da skill).
        const redraw = () => {
            if (raf || !band.classList.contains("has-timeline")) return;
            raf = requestAnimationFrame(() => {
                raf = null;
                window.timelineRenderer?.resize?.();
                window.timelineRenderer?.draw?.();
            });
        };
        this.bindResizeDrag(resizer, () => { h0 = band.getBoundingClientRect().height; }, (dx, dy) => {
            const parent = band.parentElement;
            const otherEdge = edge === "top" ? "bottom" : "top";
            const otherBand = parent?.querySelector(`:scope > .dock-band[data-edge="${otherEdge}"]:not([hidden])`);
            const otherH = otherBand ? otherBand.getBoundingClientRect().height : 0;
            const max = Math.max(120, (parent?.getBoundingClientRect().height || 800) - otherH - 180);
            const h = Math.max(120, Math.min(max, h0 + (edge === "top" ? dy : -dy)));
            band.style.setProperty("--dock-band-h", `${Math.round(h)}px`);
            redraw();
        }, () => {
            const h = parseFloat(band.style.getPropertyValue("--dock-band-h"));
            if (!isNaN(h)) { try { localStorage.setItem(`capiau_band_h_${edge}`, String(h)); } catch (e) {} }
        });
        // Duplo clique, como no divisor de antes: ajusta a altura para caber todas as pistas.
        resizer.addEventListener("dblclick", () => {
            if (band.classList.contains("has-timeline")) this.fitTimelineHeightToTracks(true);
        });
    }

    /** Divisor dentro da faixa: redimensiona o painel visível antes dele. */
    bindBandSplitter(splitter, row) {
        let prev = null, w0 = 0;
        this.bindResizeDrag(splitter, () => {
            prev = splitter.previousElementSibling;
            while (prev && !(prev.classList.contains("dock-band-member") && !prev.classList.contains("collapsed"))) prev = prev.previousElementSibling;
            if (!prev) return false;
            w0 = prev.getBoundingClientRect().width;
        }, (dx) => {
            const w = Math.max(160, Math.min(row.getBoundingClientRect().width - 160, w0 + dx));
            prev.style.setProperty("--dock-band-w", `${Math.round(w)}px`);
            prev.classList.add("has-band-w");
        }, () => {
            const w = parseFloat(prev.style.getPropertyValue("--dock-band-w"));
            if (!isNaN(w)) { try { localStorage.setItem(`capiau_band_w_${prev.id}`, String(w)); } catch (e) {} }
        });
    }

    /**
     * Divisor de coluna na célula da ponta que ficou com o canto (fora do .workspace, sem os
     * divisores legados). getEl diz qual coluna ele redimensiona.
     */
    bindEdgeResizer(handle, side, getEl) {
        const keys = { "sidebar-left": "layout-dim-splitter-sidebar-left", "inspector-panel": "layout-dim-splitter-inspector", "sidebar-right": "layout-dim-splitter-sidebar-right", "timeline-panel": "layout-dim-splitter-timeline-panel",
            "source-player-panel": "layout-dim-splitter-source-player-panel", "program-player-panel": "layout-dim-splitter-program-player-panel" };
        let el = null, w0 = 0;
        this.bindResizeDrag(handle, () => {
            el = getEl();
            if (!el || el.classList.contains("collapsed")) return false;
            w0 = el.getBoundingClientRect().width;
        }, (dx) => {
            const w = Math.round(Math.max(200, Math.min(PLACED_ONLY_IDS.includes(el.id) ? 1600 : 900, w0 + (side === "left" ? dx : -dx))));
            el.style.width = `${w}px`;
            el.style.flex = `0 0 ${w}px`;
        }, () => {
            const w = parseFloat(el.style.width);
            // Abas (F2c parte 2c): a mesma chave do divisor do editor (splitter-<id>).
            const key = keys[el.id] || (PLACED_ONLY_IDS.includes(el.id) ? `layout-dim-splitter-${el.id}` : null);
            if (!isNaN(w) && key) { try { localStorage.setItem(key, String(w)); } catch (e) {} }
        });
    }

    /**
     * Faixa: o recolhido some e os outros ocupam o espaço; a linha de expandir fica em pé no lugar
     * dele. Todos recolhidos: a faixa encolhe e as linhas deitam, uma embaixo da outra.
     */
    applyBandCollapse(row) {
        const band = row.closest(".dock-band");
        if (!band) return;
        const members = this.bands[band.dataset.edge].map(id => row.querySelector(`:scope > #${id}`)).filter(Boolean);
        const states = members.map(m => this.isPanelCollapsed(m.id));
        const all = members.length > 0 && states.every(Boolean);
        band.classList.toggle("dock-band-all-collapsed", all);
        members.forEach((m, i) => {
            m.classList.toggle("collapsed", states[i]);
            m.classList.remove("dock-stack-self-collapsed", "dock-band-last");
            const line = document.getElementById(BAND_LINE_IDS[m.id]);
            if (!line) return;
            if (line.nextElementSibling !== m) row.insertBefore(line, m);
            line.classList.toggle("restore-line-h", all);
            line.style.display = states[i] ? "block" : "none";
        });
        const visible = members.filter((m, i) => !states[i]);
        if (visible.length) visible[visible.length - 1].classList.add("dock-band-last");

        const seq = [!states[0]];
        const splitters = [null];
        members.slice(1).forEach((m, i) => {
            seq.push("splitter", !states[i + 1]);
            splitters.push(row.querySelector(`:scope > .dock-band-splitter[data-next="${m.id}"]`), null);
        });
        visibleSplitters(seq).forEach((show, i) => {
            if (splitters[i]) splitters[i].style.display = show ? "" : "none";
        });
        members.forEach(m => this.refreshCollapseArrow(m.id));
    }

    /** Monta embaixo do anfitrião os painéis empilhados com ele, cada um com seu divisor de altura. */
    mountStackGuests(hostId, hostEl) {
        const stack = this.columnStacks.find(st => st[0] === hostId);
        if (!stack || !hostEl) return;
        hostEl.classList.add("dock-stack-host");
        const side = hostEl.classList.contains("dock-right") ? "right" : "left";
        stack.slice(1).forEach((guestId) => {
            const isPopped = !!(window.popoutWindows?.[guestId] && !window.popoutWindows[guestId].closed);
            const guestEl = hostEl.querySelector(`:scope > #${guestId}`)
                || document.getElementById(guestId)
                || this.poppedElements?.[guestId];
            if (!guestEl || isPopped || guestEl.ownerDocument !== document) return;
            const splitter = document.createElement("div");
            splitter.className = "dock-stack-splitter";
            splitter.dataset.guest = guestId;
            splitter.setAttribute("data-tooltip", "Arraste para redimensionar");
            hostEl.appendChild(splitter);
            hostEl.appendChild(guestEl);
            guestEl.classList.add("dock-stack-guest");
            this.updatePanelDockDirection(guestId, side);
            const saved = parseFloat(localStorage.getItem(`capiau_stack_h_${guestId}`));
            if (!isNaN(saved) && saved > 80) guestEl.style.setProperty("--dock-guest-h", `${saved}px`);
            else guestEl.style.removeProperty("--dock-guest-h");
            this.bindStackSplitter(splitter, guestEl, hostEl);
        });
    }

    bindStackSplitter(splitter, guestEl, hostEl) {
        splitter.addEventListener("pointerdown", (e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            splitter.setPointerCapture(e.pointerId);
            const startY = e.clientY;
            const startH = guestEl.getBoundingClientRect().height;
            const maxH = hostEl.getBoundingClientRect().height - 140;
            splitter.classList.add("active");
            const move = (ev) => {
                const h = Math.max(120, Math.min(maxH, startH - (ev.clientY - startY)));
                guestEl.style.setProperty("--dock-guest-h", `${Math.round(h)}px`);
            };
            const up = () => {
                splitter.classList.remove("active");
                splitter.removeEventListener("pointermove", move);
                splitter.removeEventListener("pointerup", up);
                splitter.removeEventListener("pointercancel", up);
                const h = parseFloat(guestEl.style.getPropertyValue("--dock-guest-h"));
                if (!isNaN(h)) {
                    try { localStorage.setItem(`capiau_stack_h_${guestEl.id}`, String(h)); } catch (err) {}
                }
                window.dispatchEvent(new Event("resize"));
            };
            splitter.addEventListener("pointermove", move);
            splitter.addEventListener("pointerup", up);
            splitter.addEventListener("pointercancel", up);
        });
    }

    // ── Recolher painéis: coluna, pilha e janelas destacadas ─────────────────

    findPanelElement(panelId) {
        return document.getElementById(panelId)
            || this.poppedElements?.[panelId]
            || null;
    }

    /** Onde o painel está: "column", "stack" (com host), ou numa janela: "single", "dual", "group" (com win). */
    panelPlacement(panelId) {
        const el = this.findPanelElement(panelId);
        if (!el) return null;
        if (el.ownerDocument !== document) {
            const win = el.ownerDocument.defaultView;
            if (!win || win.closed) return null;
            const kind = win === window.popoutWindows?.["group"] ? "group"
                : win === window.popoutWindows?.["dual-sidebar"] ? "dual"
                : "single";
            return { kind, el, win };
        }
        if (el.parentElement?.classList.contains("dock-band-row")) return { kind: "band", el, row: el.parentElement };
        if (el.classList.contains("dock-stack-host")) return { kind: "stack", el, host: el };
        if (el.classList.contains("dock-stack-guest") && el.parentElement?.classList.contains("dock-stack-host")) {
            return { kind: "stack", el, host: el.parentElement };
        }
        return { kind: "column", el };
    }

    isPanelCollapsed(panelId) {
        // A timeline recolhe pelo próprio botão (main.js), que só marca a classe no painel.
        if (panelId === TIMELINE_ID) return !!document.getElementById(TIMELINE_ID)?.classList.contains("collapsed");
        return this.collapsedPanels.has(panelId);
    }

    /**
     * Recolhe ou expande um painel onde ele estiver. auto = recolhido pelo próprio editor
     * (ex.: Painel Lateral sem abas): vale agora, mas não vai para o estado salvo.
     */
    setPanelCollapsed(panelId, collapsed, { auto = false } = {}) {
        if (!COLLAPSIBLE_PANELS.includes(panelId)) return;
        if (collapsed) this.collapsedPanels.add(panelId);
        else this.collapsedPanels.delete(panelId);
        if (collapsed && auto) this.autoCollapsedPanels.add(panelId);
        else this.autoCollapsedPanels.delete(panelId);
        saveCollapsed(localStorage, [...this.collapsedPanels].filter(id => !this.autoCollapsedPanels.has(id)));
        if (!collapsed && panelId === "inspector-panel") {
            document.getElementById("reopen-inspector")?.classList.remove("has-updates");
        }
        this.applyPanelCollapse(panelId);
        // Barra fina na hora: com o editor atrás de uma janela destacada o navegador pausa os
        // quadros de animação, e o redesenho pelo "resize" não chegaria à janela.
        try { window.panelRail?.apply?.(panelId); } catch (e) {}
        window.dispatchEvent(new Event("resize"));
    }

    togglePanelCollapsed(panelId) {
        this.setPanelCollapsed(panelId, !this.isPanelCollapsed(panelId));
        return this.isPanelCollapsed(panelId);
    }

    /** Mostra o estado guardado de um painel no lugar onde ele está agora. */
    applyPanelCollapse(panelId) {
        const place = this.panelPlacement(panelId);
        if (!place) return;
        if (place.kind === "stack") {
            this.applyStackCollapse(place.host);
            return;
        }
        if (place.kind === "band") {
            this.applyBandCollapse(place.row);
            return;
        }
        const collapsed = this.isPanelCollapsed(panelId);
        const line = document.getElementById(REOPEN_LINE_IDS[panelId]);
        if (line) line.classList.remove("restore-line-h");
        if (place.kind === "column") {
            // A linha fica ao lado do painel (pode ter ficado dentro de uma pilha desfeita).
            if (line && line.parentElement !== place.el.parentElement) {
                if (place.el.classList.contains("dock-right")) place.el.after(line);
                else place.el.before(line);
            }
            place.el.classList.remove("dock-stack-self-collapsed");
            place.el.classList.toggle("collapsed", collapsed);
            if (line) line.style.display = collapsed ? "block" : "none";
            this.refreshEdgeSplitters();
        } else {
            // Na janela destacada quem desenha o recolher é a própria página (panel.html / panel-group.html).
            place.el.classList.remove("collapsed", "dock-stack-self-collapsed");
            if (line) line.style.display = "none";
            try { place.win.capiauSetPanelCollapsed?.(panelId, collapsed); } catch (e) {}
        }
        this.refreshCollapseArrow(panelId);
    }

    /**
     * Pilha de coluna: o recolhido some e os outros ocupam o espaço; a linha de expandir fica no
     * lugar dele (em cima, se era o de cima). Todos recolhidos: a coluna some e as linhas ficam
     * em pé onde ela estava, como uma coluna recolhida.
     */
    applyStackCollapse(host) {
        if (!host) return;
        const guests = [...host.querySelectorAll(":scope > .dock-stack-guest")];
        const members = [host, ...guests];
        const states = members.map(m => this.isPanelCollapsed(m.id));
        const lines = members.map(m => document.getElementById(REOPEN_LINE_IDS[m.id]));
        const all = states.every(Boolean);

        host.classList.toggle("collapsed", all);
        host.classList.toggle("dock-stack-self-collapsed", states[0] && !all);
        guests.forEach((g, i) => g.classList.toggle("collapsed", states[i + 1]));

        if (all) {
            const isRight = host.classList.contains("dock-right");
            let ref = host;
            lines.forEach(line => {
                if (!line) return;
                line.classList.remove("restore-line-h");
                line.style.display = "block";
                if (isRight) { ref.after(line); ref = line; }
                else host.before(line);
            });
        } else {
            members.forEach((m, i) => {
                const line = lines[i];
                if (!line) return;
                if (!states[i]) {
                    // Escondida fora da coluna, para não sobrar dentro de um painel quando a pilha mudar.
                    line.style.display = "none";
                    line.classList.remove("restore-line-h");
                    if (line.parentElement === host) host.before(line);
                    return;
                }
                line.classList.add("restore-line-h");
                line.style.display = "block";
                if (i === 0) {
                    host.insertBefore(line, host.firstChild);
                } else {
                    const splitter = host.querySelector(`:scope > .dock-stack-splitter[data-guest="${m.id}"]`);
                    host.insertBefore(line, splitter || m);
                }
            });
        }

        // Divisores só entre dois painéis visíveis.
        const seq = [!states[0]];
        const splitters = [null];
        guests.forEach((g, i) => {
            seq.push("splitter", !states[i + 1]);
            splitters.push(host.querySelector(`:scope > .dock-stack-splitter[data-guest="${g.id}"]`), null);
        });
        visibleSplitters(seq).forEach((show, i) => {
            if (splitters[i]) splitters[i].style.display = show ? "" : "none";
        });

        members.forEach(m => this.refreshCollapseArrow(m.id));
    }

    applyAllCollapse() {
        const hosts = new Set();
        // Toda faixa, inclusive a que só tem a timeline.
        const rows = new Set(document.querySelectorAll(".dock-frame > .dock-band > .dock-band-row"));
        COLLAPSIBLE_PANELS.forEach(id => {
            const place = this.panelPlacement(id);
            if (!place) return;
            if (place.kind === "stack") hosts.add(place.host);
            else if (place.kind === "band") rows.add(place.row);
            else this.applyPanelCollapse(id);
        });
        hosts.forEach(host => this.applyStackCollapse(host));
        rows.forEach(row => this.applyBandCollapse(row));
        this.refreshEdgeSplitters();
    }

    /** Divisor entre duas colunas da célula da ponta: só com as duas abertas. */
    refreshEdgeSplitters() {
        const open = (id) => { const el = document.getElementById(id); return !!el && !this.isPanelCollapsed(id) && !(el.classList.contains("rail-mode") && !el.classList.contains("rail-open")); };
        document.querySelectorAll(".dock-edge-splitter").forEach(sp => {
            sp.style.display = open(sp.dataset.prev) && open(sp.dataset.next) ? "" : "none";
        });
    }

    /** Para onde o painel recolhe: esquerda/direita lado a lado, cima/baixo empilhado. */
    collapseEdge(panelId) {
        const place = this.panelPlacement(panelId);
        if (!place) return null;
        if (place.kind === "stack") {
            const members = [place.host, ...place.host.querySelectorAll(":scope > .dock-stack-guest")];
            return edgeInLine("column", members.indexOf(place.el), members.length);
        }
        if (place.kind === "band") {
            // Sozinho na faixa: recolhe para o lado da faixa no editor (cima/baixo).
            const members = [...place.row.querySelectorAll(":scope > .dock-band-member")];
            if (members.length === 1) return place.row.closest(".dock-band")?.dataset.edge === "top" ? "up" : "down";
            return edgeInLine("row", members.indexOf(place.el), members.length);
        }
        if (place.kind === "column") return place.el.classList.contains("dock-right") ? "right" : "left";
        try {
            return place.win.capiauPanelEdge?.(panelId) || null;
        } catch (e) {
            return null;
        }
    }

    refreshCollapseArrow(panelId) {
        const edge = this.collapseEdge(panelId);
        const btn = edge && this.findPanelElement(panelId)?.querySelector(".btn-toggle-sidebar");
        if (!btn) return;
        const { html, tooltip } = collapseButtonFor(edge);
        if (btn.innerHTML !== html) btn.innerHTML = html;
        btn.removeAttribute("title");
        btn.setAttribute("data-tooltip", tooltip);
    }

    refreshCollapseArrows() {
        COLLAPSIBLE_PANELS.forEach(id => this.refreshCollapseArrow(id));
    }

    getDockLayout() {
        return layoutFromLegacy(this.getLegacyLayoutState());
    }

    /** Agrupa as chamadas encadeadas de uma mesma ação num único passo do histórico. */
    scheduleLayoutCommit() {
        // Painel de faixa que foi para uma janela ou voltou dela: a faixa se redesenha (F2c).
        clearTimeout(this._bandsRenderTimer);
        const renderWhenIdle = () => {
            // No meio de um arrasto espera o soltar: redesenhar agora poderia mover o painel da alça.
            if (window.dockDrag?.drag) { this._bandsRenderTimer = setTimeout(renderWhenIdle, 200); return; }
            this.renderBands();
            this.applyAllCollapse();
        };
        this._bandsRenderTimer = setTimeout(renderWhenIdle, 60);
        if (!this._layoutHistoryReady || this._applyingLayout) return;
        clearTimeout(this._layoutCommitTimer);
        this._layoutCommitTimer = setTimeout(() => {
            const layout = this.getDockLayout();
            this.layoutHistory.record(layout);
            try {
                localStorage.setItem("capiau_dock_layout", serializeLayout(layout));
            } catch (e) {}
        }, 80);
    }

    /** Aplica uma árvore de layout usando o renderizador atual. Retorna false se não for representável. */
    applyDockLayout(layout) {
        const legacy = legacyFromLayout(layout);
        if (!legacy) return false;

        this._applyingLayout = true;
        clearTimeout(this._layoutCommitTimer);
        try {
            // As faixas levam a timeline junto (legacy.timelinePosition é "band" ou "center").
            this.setMonitorsLayout(legacy.monitorsLayout, true);
            this.setColumnLayout(legacy.columnOrder, legacy.columnStacks || [], legacy.bands || { top: [], bottom: [] }, legacy.bandCorners || {});
            // P14: menu de cada aba (antes das janelas: ao voltar de uma janela, a aba vai para o menu certo).
            window.tabPanels?.applyStrips?.(legacy.tabStrips || {});

            // Janelas destacadas: primeiro fecha as que sobram, depois abre as que faltam.
            // Abrir precisa do gesto do usuário (o atalho de teclado conta) e o navegador
            // só permite uma janela por gesto.
            const current = this.getLegacyLayoutState();
            const sameDual = (a, b) => !!a && !!b && a.panels.join() === b.panels.join() && a.layout === b.layout;
            if (current.dual && !sameDual(current.dual, legacy.dual)) {
                try { window.popoutWindows["dual-sidebar"]?.close(); } catch (e) {}
                this.restoreDualPopout(current.dual.panels[0], current.dual.panels[1]);
            }
            // Mesmos painéis em outra ordem não reabrem a janela: a troca de lugar é feita nela mesma.
            const sameGroup = (a, b) => !!a && !!b && [...a.panels].sort().join() === [...b.panels].sort().join();
            if (current.group && !sameGroup(current.group, legacy.group)) this.restoreGroupPopout();
            current.popped.filter(id => !legacy.popped.includes(id)).forEach(id => this.togglePopout(id));
            if (legacy.group && !sameGroup(current.group, legacy.group)) {
                this.openGroupPopout(legacy.group.panels, legacy.group.arrangement);
            } else if (legacy.group && current.group) {
                if (legacy.group.panels.join() !== current.group.panels.join()) this.setGroupOrder(legacy.group.panels);
                if (legacy.group.arrangement !== current.group.arrangement) this.setGroupArrangement(legacy.group.arrangement, true);
            }
            if (legacy.dual && !sameDual(current.dual, legacy.dual)) {
                this.openDualPopout(legacy.dual.panels[0], legacy.dual.panels[1], legacy.dual.layout);
            }
            legacy.popped.filter(id => !current.popped.includes(id)).forEach(id => this.togglePopout(id));
        } finally {
            setTimeout(() => { this._applyingLayout = false; }, 150);
        }
        return true;
    }

    undoLayout() {
        const target = this.layoutHistory.undo();
        if (!target) {
            showToast("Nada para desfazer no layout");
            return false;
        }
        this.applyDockLayout(target);
        showToast("Layout desfeito (Ctrl+Alt+Shift+Z refaz)", "success");
        return true;
    }

    redoLayout() {
        const target = this.layoutHistory.redo();
        if (!target) {
            showToast("Nada para refazer no layout");
            return false;
        }
        this.applyDockLayout(target);
        showToast("Layout refeito", "success");
        return true;
    }

    /** "Restaurar padrão": reaplica a versão salva do workspace carregado (ou o Padrão). */
    resetLayoutToWorkspace() {
        const ws = localStorage.getItem("capiau_active_workspace") || "default";
        const known = this.getCustomWorkspaces()[ws] || this.workspacePresets[ws] || ws === "multitela";
        const target = known ? ws : "default";
        this.applyWorkspace(target);
        const name = this.getCustomWorkspaces()[target]?.name || this.workspacePresets[target]?.name || target;
        showToast(`Layout restaurado: ${name} (Ctrl+Alt+Z desfaz)`, "success");
    }

    /** Atalhos do histórico de layout. Usado pela janela principal e pelas destacadas. */
    handleLayoutShortcut(e) {
        let action = null;
        if (KEYMAP_SERVICE.matches(e, "layout.redo")) action = () => this.redoLayout();
        else if (KEYMAP_SERVICE.matches(e, "layout.undo")) action = () => this.undoLayout();
        else if (KEYMAP_SERVICE.matches(e, "layout.reset")) action = () => this.resetLayoutToWorkspace();
        if (!action) return false;
        e.preventDefault();
        e.stopPropagation();
        action();
        return true;
    }

    sendHandshake() {
        try {
            this.channel.postMessage({
                type: "MAIN_HANDSHAKE",
                timestamp: Date.now()
            });
        } catch (e) {}
    }

    init() {
        // Escuta mensagens do BroadcastChannel para sincronia bidirecional
        this.channel.addEventListener("message", (e) => this.handleMessage(e));

        // O layout inicial (restaurado do localStorage, janelas destacadas reabrindo) não entra
        // no histórico: a linha de base é fixada depois que a página assenta.
        const startLayoutHistory = () => setTimeout(() => {
            this.layoutHistory.reset(this.getDockLayout());
            this._layoutHistoryReady = true;
        }, 1500);
        if (document.readyState === "complete") startLayoutHistory();
        else window.addEventListener("load", startLayoutHistory, { once: true });

        const btnResetLayout = document.getElementById("btn-reset-workspace-layout");
        if (btnResetLayout) {
            btnResetLayout.addEventListener("click", (e) => {
                e.stopPropagation();
                this.resetLayoutToWorkspace();
            });
        }

        // Dispara handshake inicial e retries para reconectar janelas já abertas no segundo monitor
        this.sendHandshake();
        setTimeout(() => this.sendHandshake(), 100);
        setTimeout(() => this.sendHandshake(), 350);
        setTimeout(() => this.sendHandshake(), 800);

        // Vincula cliques de pop-out nos cabeçalhos dos painéis
        const popoutButtons = [
            { btnId: "btn-popout-library", panelId: "sidebar-left" },
            { btnId: "btn-popout-inspector", panelId: "inspector-panel" },
            { btnId: "btn-popout-right", panelId: "sidebar-right" },
            { btnId: "btn-popout-timeline", panelId: "timeline-panel" },
            { btnId: "btn-popout-source", panelId: "source-player-panel" },
            { btnId: "btn-popout-program", panelId: "program-player-panel" }
        ];

        popoutButtons.forEach(({ btnId, panelId }) => {
            const btn = document.getElementById(btnId);
            if (btn) {
                btn.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    this.togglePopout(panelId);
                };
            }
        });

        // Inicializa controles e modal de menus duplos destacados (Multi-Monitor)
        this.initDualPopoutModal();

        // Garante que o tooltip global não tenha display: none residual
        const globalTipInit = document.getElementById("global-tooltip");
        if (globalTipInit) {
            globalTipInit.style.display = "";
        }

        // Atalhos de maximização local de players (Source / Program)
        const btnExpandSource = document.getElementById("btn-expand-source");
        const btnSwapToProgram = document.getElementById("btn-swap-to-program");
        const btnSwapToSource = document.getElementById("btn-swap-to-source");

        const updateSwapButtonsVisibility = () => {
            const src = document.getElementById("source-player-panel");
            const prg = document.getElementById("program-player-panel");
            const srcMax = src && src.classList.contains("maximized");
            const prgMax = prg && prg.classList.contains("maximized");
            if (btnSwapToProgram) btnSwapToProgram.style.display = srcMax ? "" : "none";
            if (btnSwapToSource) btnSwapToSource.style.display = prgMax ? "" : "none";
        };

        if (btnExpandSource) {
            btnExpandSource.addEventListener("click", (e) => {
                e.stopPropagation();
                const panel = document.getElementById("source-player-panel");
                panel.classList.toggle("maximized");
                btnExpandSource.innerHTML = panel.classList.contains("maximized") 
                    ? `<i class="fa-solid fa-compress"></i>` 
                    : `<i class="fa-solid fa-expand"></i>`;
                updateSwapButtonsVisibility();
                if (!panel.classList.contains("maximized") && this.monitorsLayout === "auto") {
                    this.evaluateAutoMonitorsLayout();
                }
                this.reinitMonitorsSplitter();
            });
        }

        const btnExpandProgram = document.getElementById("btn-expand-program");
        if (btnExpandProgram) {
            btnExpandProgram.addEventListener("click", (e) => {
                e.stopPropagation();
                const panel = document.getElementById("program-player-panel");
                panel.classList.toggle("maximized");
                btnExpandProgram.innerHTML = panel.classList.contains("maximized") 
                    ? `<i class="fa-solid fa-compress"></i>` 
                    : `<i class="fa-solid fa-expand"></i>`;
                updateSwapButtonsVisibility();
                if (!panel.classList.contains("maximized") && this.monitorsLayout === "auto") {
                    this.evaluateAutoMonitorsLayout();
                }
                this.reinitMonitorsSplitter();
            });
        }

        // Botões de troca de player maximizado (swap)
        const swapToProgram = () => {
            const src = document.getElementById("source-player-panel");
            const prg = document.getElementById("program-player-panel");
            if (src && src.classList.contains("maximized")) {
                if (btnExpandSource) btnExpandSource.click();
                if (btnExpandProgram) btnExpandProgram.click();
                window.activeFocusedPlayer = "program";
            }
        };
        const swapToSource = () => {
            const src = document.getElementById("source-player-panel");
            const prg = document.getElementById("program-player-panel");
            if (prg && prg.classList.contains("maximized")) {
                if (btnExpandProgram) btnExpandProgram.click();
                if (btnExpandSource) btnExpandSource.click();
                window.activeFocusedPlayer = "source";
            }
        };

        if (btnSwapToProgram) btnSwapToProgram.addEventListener("click", (e) => { e.stopPropagation(); swapToProgram(); });
        if (btnSwapToSource) btnSwapToSource.addEventListener("click", (e) => { e.stopPropagation(); swapToSource(); });

        // Clique simples nos players: play/pause | Clique duplo: maximizar/minimizar
        const sourceWrapper = document.getElementById("source-video-wrapper");
        const programWrapper = document.getElementById("program-video-wrapper");

        const setupPlayerClickHandlers = (wrapper, videoId, btnPlayId, btnExpandId) => {
            if (!wrapper) return;
            let clickTimer = null;
            
            wrapper.addEventListener("click", (e) => {
                if (e.ctrlKey || e.metaKey) return;
                if (e.target.closest("#program-player-minimap") || e.target.closest(".program-scrollbar")) return;

                // Ignora se clicou em algum botão ou controle, ou se clicou em face-box (desambiguação).
                // A camada de rostos do Source trata o próprio clique (play/pause ou desenhar caixa):
                // tratar aqui também alternava duas vezes e o clique se anulava.
                if (e.target.closest("button") || e.target.closest(".face-box") || e.target.closest(".player-controls")
                    || e.target.closest("#source-video-face-overlay-container")) return;
                
                // Evita disparar se o usuário acabou de desenhar um retângulo de rosto no overlayContainer
                if (window.player && window.player.isDrawing) return;

                if (clickTimer) { 
                    clearTimeout(clickTimer); 
                    clickTimer = null; 
                    return; 
                }
                
                clickTimer = setTimeout(() => {
                    clickTimer = null;
                    // No documento do player: destacado, ele está na outra janela (não aqui).
                    const doc = wrapper.ownerDocument || document;
                    // Play/Pause. Sem videoId (Program) o clique vai para o botão do painel:
                    // o Program compõe a timeline num pool de buffers <video>, então não há
                    // um elemento fixo para dar play — quem manda é o ProgramPlayer.
                    if (!videoId) {
                        const btnPlay = doc.getElementById(btnPlayId);
                        if (btnPlay) btnPlay.click();
                        return;
                    }
                    const vid = doc.getElementById(videoId);
                    if (vid && vid.src) {
                        if (vid.paused) vid.play(); else vid.pause();
                        const btnPlay = doc.getElementById(btnPlayId);
                        if (btnPlay) {
                            btnPlay.innerHTML = vid.paused
                                ? `<i class="fa-solid fa-play"></i>`
                                : `<i class="fa-solid fa-pause"></i>`;
                        }
                    }
                }, 220);
            });

            wrapper.addEventListener("dblclick", (e) => {
                if (e.target.closest("button") || e.target.closest(".face-box") || e.target.closest(".player-controls")
                    || e.target.closest("#source-video-face-overlay-container")) return;
                const btnExpand = (wrapper.ownerDocument || document).getElementById(btnExpandId);
                if (btnExpand) btnExpand.click();
            });
        };

        setupPlayerClickHandlers(sourceWrapper, "source-video", "btn-source-play", "btn-expand-source");
        setupPlayerClickHandlers(programWrapper, null, "btn-program-play", "btn-expand-program");

        const selectWorkspace = document.getElementById("select-workspace");
        if (selectWorkspace) {
            selectWorkspace.addEventListener("change", (e) => {
                const ws = e.target.value;
                this.applyWorkspace(ws);
            });
        }

        const btnSaveWorkspace = document.getElementById("btn-save-workspace");
        if (btnSaveWorkspace) {
            btnSaveWorkspace.addEventListener("click", (e) => {
                e.stopPropagation();
                this.promptSaveWorkspace();
            });
        }

        const btnSaveCollapsed = document.getElementById("btn-save-workspace-collapsed");
        if (btnSaveCollapsed) {
            btnSaveCollapsed.addEventListener("click", (e) => {
                e.stopPropagation();
                this.promptSaveWorkspace();
            });
        }

        // Atalho de teclado global para abrir a modal de salvamento de workspace de qualquer lugar
        document.addEventListener("keydown", (e) => {
            if (KEYMAP_SERVICE.matches(e, "workspace.save")) {
                e.preventDefault();
                this.promptSaveWorkspace();
            }
        });

        const btnRenameWorkspace = document.getElementById("btn-rename-workspace");
        if (btnRenameWorkspace) {
            btnRenameWorkspace.addEventListener("click", (e) => {
                e.stopPropagation();
                if (selectWorkspace && selectWorkspace.value) {
                    this.renameCustomWorkspace(selectWorkspace.value);
                }
            });
        }

        const btnDeleteWorkspace = document.getElementById("btn-delete-workspace");
        if (btnDeleteWorkspace) {
            btnDeleteWorkspace.addEventListener("click", (e) => {
                e.stopPropagation();
                if (selectWorkspace && selectWorkspace.value) {
                    this.deleteCustomWorkspace(selectWorkspace.value);
                }
            });
        }

        // Vincular controles do Modal de Salvamento / Sobrescrita
        const modalCloseBtn = document.getElementById("btn-close-save-workspace-modal");
        if (modalCloseBtn) {
            modalCloseBtn.addEventListener("click", () => this.closeSaveWorkspaceModal());
        }

        const modalOverlay = document.getElementById("save-workspace-modal");
        if (modalOverlay) {
            modalOverlay.addEventListener("click", (e) => {
                if (e.target === modalOverlay) this.closeSaveWorkspaceModal();
            });
        }

        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && modalOverlay && modalOverlay.style.display === "flex") {
                this.closeSaveWorkspaceModal();
            }
        });

        const btnDoOverwrite = document.getElementById("btn-modal-do-overwrite");
        if (btnDoOverwrite) {
            btnDoOverwrite.addEventListener("click", () => {
                const selectOverwrite = document.getElementById("modal-select-overwrite");
                if (selectOverwrite && selectOverwrite.value) {
                    const customWorkspaces = this.getCustomWorkspaces();
                    const ws = customWorkspaces[selectOverwrite.value];
                    if (ws) {
                        this.saveCustomWorkspace(ws.name, ws.id);
                        const selectSlot = document.getElementById("modal-select-slot");
                        if (selectSlot && selectSlot.value) {
                            this.saveWorkspaceSlot(selectSlot.value, ws.id);
                        }
                        this.closeSaveWorkspaceModal();
                    }
                }
            });
        }

        const btnDoSaveNew = document.getElementById("btn-modal-do-save-new");
        const inputNewName = document.getElementById("modal-input-new-ws-name");
        
        const saveNewAction = () => {
            if (inputNewName && inputNewName.value.trim()) {
                const newId = `custom_${Date.now()}`;
                this.saveCustomWorkspace(inputNewName.value.trim(), newId);
                const selectSlot = document.getElementById("modal-select-slot");
                if (selectSlot && selectSlot.value) {
                    this.saveWorkspaceSlot(selectSlot.value, newId);
                }
                this.closeSaveWorkspaceModal();
            } else {
                alert("Por favor, digite um nome para a nova workspace.");
            }
        };

        if (btnDoSaveNew) {
            btnDoSaveNew.addEventListener("click", saveNewAction);
        }
        if (inputNewName) {
            inputNewName.addEventListener("keypress", (e) => {
                if (e.key === "Enter") saveNewAction();
            });
        }

        // Controles de Layout (Monitores & Timeline)
        const selectMonitorsLayout = document.getElementById("select-monitors-layout");
        if (selectMonitorsLayout) {
            selectMonitorsLayout.addEventListener("change", (e) => {
                this.setMonitorsLayout(e.target.value);
            });
        }

        const btnToggleMonitorsSrc = document.getElementById("btn-toggle-monitors-layout-source");
        const btnToggleMonitorsPrg = document.getElementById("btn-toggle-monitors-layout-program");
        const handleToggleMonitors = (e) => {
            e.stopPropagation();
            this.toggleMonitorsLayout();
        };
        if (btnToggleMonitorsSrc) btnToggleMonitorsSrc.addEventListener("click", handleToggleMonitors);
        if (btnToggleMonitorsPrg) btnToggleMonitorsPrg.addEventListener("click", handleToggleMonitors);

        const btnToggleTimelinePos = document.getElementById("btn-toggle-timeline-position");
        if (btnToggleTimelinePos) {
            btnToggleTimelinePos.addEventListener("click", (e) => {
                e.stopPropagation();
                this.toggleTimelinePosition();
            });
        }

        const chkTimelineBottomFull = document.getElementById("chk-timeline-bottom-full");
        if (chkTimelineBottomFull) {
            chkTimelineBottomFull.addEventListener("change", (e) => {
                this.setTimelinePosition(e.target.checked ? "bottom-full" : "center");
            });
        }

        // Expandir para um lado = o canto daquele lado da faixa da timeline (mesmo efeito do Numpad1/3).
        const chkTimelineExpandLeft = document.getElementById("chk-timeline-expand-left");
        if (chkTimelineExpandLeft) {
            chkTimelineExpandLeft.addEventListener("change", (e) => {
                if (e.target.checked !== this.isTimelineExpanded("left")) this.toggleTimelineExpandLeft();
            });
        }

        const chkTimelineExpandRight = document.getElementById("chk-timeline-expand-right");
        if (chkTimelineExpandRight) {
            chkTimelineExpandRight.addEventListener("change", (e) => {
                if (e.target.checked !== this.isTimelineExpanded("right")) this.toggleTimelineExpandRight();
            });
        }

        const btnTimelineExpandLeft = document.getElementById("btn-timeline-expand-left");
        if (btnTimelineExpandLeft) {
            btnTimelineExpandLeft.addEventListener("click", (e) => {
                e.stopPropagation();
                this.toggleTimelineExpandLeft();
            });
        }

        const btnTimelineExpandRight = document.getElementById("btn-timeline-expand-right");
        if (btnTimelineExpandRight) {
            btnTimelineExpandRight.addEventListener("click", (e) => {
                e.stopPropagation();
                this.toggleTimelineExpandRight();
            });
        }

        // Aplica o layout inicial salvo
        this.setTimelinePosition(this.timelinePosition, true);
        this.setMonitorsLayout(this.monitorsLayout, true);

        // Inicializa observação inteligente dos monitores por espaço disponível
        this.setupAutoMonitorsObserver();
        if (typeof STATE !== "undefined" && STATE.on) {
            STATE.on("activeVideoChanged", () => {
                if (this.monitorsLayout === "auto") {
                    this.evaluateAutoMonitorsLayout();
                }
            });
        }

        // Inicializa os divisores de tela ajustáveis (Splitters)
        this.reinitSplitters();

        // Atualiza a direcionalidade inteligente dos botões das colunas
        this.updateAllPanelsDockDirection();
        // Painéis recolhidos na sessão anterior.
        this.applyAllCollapse();

        this.initMaximizeButtons();
        this.initSidebarObservers();
        this.initNumpadAndWorkspaceShortcuts();
        this.initTimelinePositionDropdown();

        // Vincula controles do Modal de Configuração de Workspace (Drag & Drop e Presets)
        const btnConfigWorkspace = document.getElementById("btn-config-workspace");
        if (btnConfigWorkspace) {
            btnConfigWorkspace.addEventListener("click", (e) => {
                e.stopPropagation();
                this.openConfigWorkspaceModal();
            });
        }

        const btnCloseConfigModal = document.getElementById("btn-close-config-workspace-modal");
        if (btnCloseConfigModal) {
            btnCloseConfigModal.addEventListener("click", () => this.closeConfigWorkspaceModal());
        }

        const configModalOverlay = document.getElementById("workspace-config-modal");
        if (configModalOverlay) {
            configModalOverlay.addEventListener("click", (e) => {
                if (e.target === configModalOverlay) this.closeConfigWorkspaceModal();
            });
        }

        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && configModalOverlay && configModalOverlay.style.display === "flex") {
                this.closeConfigWorkspaceModal();
            }
        });

        // Presets Rápidos dentro da modal
        const presetButtons = document.querySelectorAll(".ws-preset-btn");
        presetButtons.forEach(btn => {
            btn.addEventListener("click", () => {
                const presetKey = btn.getAttribute("data-preset");
                if (presetKey) this.applyConfigPreset(presetKey);
            });
        });

        // Opções de Disposição (Timeline e Monitores) na modal
        const timelineButtons = document.querySelectorAll(".ws-layout-option-btn[data-timeline-pos]");
        timelineButtons.forEach(btn => {
            btn.addEventListener("click", () => {
                const pos = btn.getAttribute("data-timeline-pos");
                if (pos) {
                    this.pendingTimelinePosition = pos;
                    this.updateConfigModalLayoutButtons();
                }
            });
        });

        const monitorsButtons = document.querySelectorAll(".ws-layout-option-btn[data-monitors-layout]");
        monitorsButtons.forEach(btn => {
            btn.addEventListener("click", () => {
                const layout = btn.getAttribute("data-monitors-layout");
                if (layout) {
                    this.pendingMonitorsLayout = layout;
                    this.updateConfigModalLayoutButtons();
                }
            });
        });

        const btnResetConfig = document.getElementById("btn-reset-workspace-config");
        if (btnResetConfig) {
            btnResetConfig.addEventListener("click", () => {
                this.applyConfigPreset("default");
            });
        }

        const btnSaveAsNew = document.getElementById("btn-save-as-new-workspace");
        if (btnSaveAsNew) {
            btnSaveAsNew.addEventListener("click", () => {
                this.applyActiveConfigFromModal(false);
                this.promptSaveWorkspace();
            });
        }

        const btnApplyConfig = document.getElementById("btn-apply-workspace-config");
        if (btnApplyConfig) {
            btnApplyConfig.addEventListener("click", () => {
                this.applyActiveConfigFromModal(true);
            });
        }

        // Expõe helpers globais no objeto window
        window.workspaceManager = this;
        window.setMonitorsLayout = (layout) => this.setMonitorsLayout(layout);
        window.setTimelinePosition = (pos) => this.setTimelinePosition(pos);
        window.toggleMonitorsLayout = () => this.toggleMonitorsLayout();
        window.toggleTimelinePosition = () => this.toggleTimelinePosition();
        window.toggleTimelineExpandLeft = () => this.toggleTimelineExpandLeft();
        window.toggleTimelineExpandRight = () => this.toggleTimelineExpandRight();
        window.toggleZenMode = () => this.toggleZenMode();
        window.adjustTrackHeight = (delta) => this.adjustTrackHeight(delta);
        window.loadWorkspaceSlot = (slot) => this.loadWorkspaceSlot(slot);
        window.saveWorkspaceSlot = (slot, id) => this.saveWorkspaceSlot(slot, id);
        window.applyColumnsOrder = (order, persist) => this.applyColumnsOrder(order, persist);
        window.updatePanelDockDirection = (panelId, side) => this.updatePanelDockDirection(panelId, side);
        window.openConfigWorkspaceModal = () => this.openConfigWorkspaceModal();
        window.closeConfigWorkspaceModal = () => this.closeConfigWorkspaceModal();
        window.openDualPopout = (p1, p2, layout) => this.openDualPopout(p1, p2, layout);
        window.restoreDualPopout = (p1, p2) => this.restoreDualPopout(p1, p2);
        window.openDualPopoutModal = (p1, p2) => this.openDualPopoutModal(p1, p2);
        window.closeDualPopoutModal = () => this.closeDualPopoutModal();

        // Carrega opções e restaura a workspace ativa salva
        this.updateWorkspaceSelectUI();
        const savedActiveWs = localStorage.getItem("capiau_active_workspace");
        if (savedActiveWs && selectWorkspace) {
            const hasOption = Array.from(selectWorkspace.options).some(opt => opt.value === savedActiveWs);
            if (hasOption) {
                selectWorkspace.value = savedActiveWs;
                if (savedActiveWs !== "default") {
                    setTimeout(() => this.applyWorkspace(savedActiveWs), 150);
                }
            }
        }
    }

    /**
     * Atualiza os seletores e botões de interface de acordo com o estado ativo.
     */
    /**
     * Atualiza os seletores e botões de interface de acordo com o estado ativo.
     */
    updateLayoutUI() {
        const isAuto = this.monitorsLayout === "auto";
        const effectiveLayout = isAuto ? (this.resolvedMonitorsLayout || "side-by-side") : this.monitorsLayout;
        const isStacked = effectiveLayout === "stacked";
        const shape = this.timelineShape();
        const isBottomFull = shape === "bottom-full";
        const isBottomLeft = shape === "bottom-left";
        const isBottomRight = shape === "bottom-right";
        const isLeftExpanded = this.isTimelineExpanded("left");
        const isRightExpanded = this.isTimelineExpanded("right");

        const selectMonitorsLayout = document.getElementById("select-monitors-layout");
        if (selectMonitorsLayout) {
            selectMonitorsLayout.value = this.monitorsLayout;
        }
        const iconMonitorsLayout = document.getElementById("icon-monitors-layout");
        if (iconMonitorsLayout) {
            if (isAuto) {
                iconMonitorsLayout.className = "fa-solid fa-wand-magic-sparkles";
                iconMonitorsLayout.style.transform = "none";
                iconMonitorsLayout.style.display = "inline-block";
            } else {
                iconMonitorsLayout.className = isStacked ? "fa-solid fa-table-columns fa-rotate-90" : "fa-solid fa-table-columns";
                iconMonitorsLayout.style.transform = isStacked ? "rotate(90deg)" : "none";
                iconMonitorsLayout.style.display = "inline-block";
            }
        }

        let timelineLabel = "Entre menus";
        if (isBottomFull) {
            timelineLabel = "Faixa de baixo (Total)";
        } else if (isBottomLeft) {
            timelineLabel = "Abaixo da esquerda";
        } else if (isBottomRight) {
            timelineLabel = "Abaixo da direita";
        } else if (shape === "band") {
            timelineLabel = bandOf(this.bands, TIMELINE_ID) === "top" ? "Faixa de cima" : "Faixa de baixo (sob o centro)";
        } else if (shape === "column") {
            timelineLabel = "Coluna";
        }
        const iconTimelinePosition = document.getElementById("icon-timeline-position");
        if (iconTimelinePosition) {
            if (isBottomFull) {
                iconTimelinePosition.className = "fa-solid fa-window-maximize";
            } else if (isBottomLeft) {
                iconTimelinePosition.className = "fa-solid fa-arrow-left";
            } else if (isBottomRight) {
                iconTimelinePosition.className = "fa-solid fa-arrow-right";
            } else if (shape === "band") {
                iconTimelinePosition.className = "fa-solid fa-grip-lines";
            } else if (shape === "column") {
                iconTimelinePosition.className = "fa-solid fa-table-columns";
            } else {
                iconTimelinePosition.className = "fa-solid fa-arrows-left-right-to-line";
            }
        }
        const btnTimelinePosition = document.getElementById("btn-timeline-position");
        if (btnTimelinePosition) {
            btnTimelinePosition.setAttribute("data-tooltip", `Posição da Linha do Tempo: ${timelineLabel}`);
        }

        const chkTimelineBottomFull = document.getElementById("chk-timeline-bottom-full");
        if (chkTimelineBottomFull) {
            chkTimelineBottomFull.checked = isBottomFull;
        }
        const chkTimelineExpandLeft = document.getElementById("chk-timeline-expand-left");
        if (chkTimelineExpandLeft) {
            chkTimelineExpandLeft.checked = isLeftExpanded;
        }
        const chkTimelineExpandRight = document.getElementById("chk-timeline-expand-right");
        if (chkTimelineExpandRight) {
            chkTimelineExpandRight.checked = isRightExpanded;
        }

        const btnTimelineExpandLeft = document.getElementById("btn-timeline-expand-left");
        if (btnTimelineExpandLeft) {
            btnTimelineExpandLeft.classList.toggle("active", isLeftExpanded);
            btnTimelineExpandLeft.innerHTML = isLeftExpanded ? `<i class="fa-solid fa-arrow-right"></i>` : `<i class="fa-solid fa-arrow-left"></i>`;
            const tip = isLeftExpanded ? "Recolher Timeline da Esquerda" : "Expandir Timeline para a Esquerda";
            btnTimelineExpandLeft.removeAttribute("title");
            btnTimelineExpandLeft.setAttribute("data-tooltip", tip);
        }

        const btnTimelineExpandRight = document.getElementById("btn-timeline-expand-right");
        if (btnTimelineExpandRight) {
            btnTimelineExpandRight.classList.toggle("active", isRightExpanded);
            btnTimelineExpandRight.innerHTML = isRightExpanded ? `<i class="fa-solid fa-arrow-left"></i>` : `<i class="fa-solid fa-arrow-right"></i>`;
            const tip = isRightExpanded ? "Recolher Timeline da Direita" : "Expandir Timeline para a Direita";
            btnTimelineExpandRight.removeAttribute("title");
            btnTimelineExpandRight.setAttribute("data-tooltip", tip);
        }

        const btnToggleTimelinePos = document.getElementById("btn-toggle-timeline-position");
        if (btnToggleTimelinePos) {
            const isCenter = this.timelinePosition === "center";
            btnToggleTimelinePos.innerHTML = isCenter ? `<i class="fa-solid fa-window-maximize"></i>` : `<i class="fa-solid fa-arrows-left-right-to-line"></i>`;
            const tip = isCenter ? "Mover Timeline para a Faixa de Baixo (Largura Total)" : "Mover Timeline para entre os Menus";
            btnToggleTimelinePos.removeAttribute("title");
            btnToggleTimelinePos.setAttribute("data-tooltip", tip);
        }

        const btnToggleMonitorsSrc = document.getElementById("btn-toggle-monitors-layout-source");
        const btnToggleMonitorsPrg = document.getElementById("btn-toggle-monitors-layout-program");
        let monitorsIconHtml;
        let monitorsTooltip;

        if (isAuto) {
            monitorsIconHtml = `<i class="fa-solid fa-wand-magic-sparkles" style="color: var(--accent);"></i>`;
            monitorsTooltip = `Disposição dos Monitores: Automático (Ativo: ${isStacked ? 'Empilhados' : 'Lado a Lado'}) - Clique para alternar`;
        } else if (isStacked) {
            monitorsIconHtml = `<i class="fa-solid fa-table-columns"></i>`;
            monitorsTooltip = "Disposição dos Monitores: Empilhados (Manual) - Clique para alternar";
        } else {
            monitorsIconHtml = `<i class="fa-solid fa-table-columns fa-rotate-90" style="transform: rotate(90deg); display: inline-block;"></i>`;
            monitorsTooltip = "Disposição dos Monitores: Lado a Lado (Manual) - Clique para alternar";
        }

        if (btnToggleMonitorsSrc) {
            btnToggleMonitorsSrc.innerHTML = monitorsIconHtml;
            btnToggleMonitorsSrc.removeAttribute("title");
            btnToggleMonitorsSrc.setAttribute("data-tooltip", monitorsTooltip);
        }
        if (btnToggleMonitorsPrg) {
            btnToggleMonitorsPrg.innerHTML = monitorsIconHtml;
            btnToggleMonitorsPrg.removeAttribute("title");
            btnToggleMonitorsPrg.setAttribute("data-tooltip", monitorsTooltip);
        }

        const btnMaxLib = document.getElementById("btn-maximize-library");
        if (btnMaxLib) {
            btnMaxLib.innerHTML = (isBottomFull && isStacked)
                ? `<i class="fa-solid fa-compress"></i>`
                : `<i class="fa-solid fa-expand"></i>`;
            const tip = (isBottomFull && isStacked) ? "Sair do Layout Estúdio" : "Layout Estúdio (biblioteca + players + timeline)";
            btnMaxLib.removeAttribute("title");
            btnMaxLib.setAttribute("data-tooltip", tip);
        }
    }

    /**
     * Verifica se ambos os monitores (Source e Program) estão abertos, presentes no container,
     * não maximizados, não colapsados/ocultos e não destacados em pop-out.
     * @returns {boolean}
     */
    areBothMonitorsOpen() {
        const monitorsContainer = document.querySelector(".monitors-container");
        const sourcePanel = document.getElementById("source-player-panel");
        const programPanel = document.getElementById("program-player-panel");

        if (!monitorsContainer || !sourcePanel || !programPanel) return false;
        if (!monitorsContainer.contains(sourcePanel) || !monitorsContainer.contains(programPanel)) return false;

        // Se algum estiver em pop-out
        if (this.poppedElements?.["source-player-panel"] || this.poppedElements?.["program-player-panel"]) return false;
        if (sourcePanel.classList.contains("popped-out-hidden") || programPanel.classList.contains("popped-out-hidden")) return false;

        // Se algum estiver oculto ou colapsado
        if (sourcePanel.style.display === "none" || programPanel.style.display === "none") return false;
        if (sourcePanel.classList.contains("collapsed") || programPanel.classList.contains("collapsed")) return false;

        // Se algum estiver maximizado preenchendo o espaço todo
        if (sourcePanel.classList.contains("maximized") || programPanel.classList.contains("maximized")) return false;

        return true;
    }

    /**
     * Calcula qual a melhor disposição dos monitores (side-by-side vs stacked)
     * para maximizar a área útil de visualização de vídeo e preservar a ergonomia dos controles.
     * @param {number} containerW - Largura total do .monitors-container
     * @param {number} containerH - Altura total do .monitors-container
     * @param {number} [videoAspect=1.7778] - Aspect ratio do vídeo (largura / altura)
     * @returns {"side-by-side" | "stacked"}
     */
    calculateBestMonitorsLayout(containerW, containerH, videoAspect = 16 / 9) {
        if (!containerW || !containerH || containerW <= 0 || containerH <= 0) {
            return this.resolvedMonitorsLayout || "side-by-side";
        }

        const aspect = (typeof videoAspect === "number" && videoAspect > 0) ? videoAspect : (16 / 9);
        const splitterSize = 4;

        // 1. Candidato Lado a Lado (Horizontal)
        // Cada monitor recebe metade da largura disponível
        const sideWidthPerMonitor = Math.max(0, (containerW - splitterSize) / 2);

        // No modo lado a lado, cabeçalho e controles ocupam espaço vertical fixo no fluxo
        let sideChromeH = 110;
        const sourcePanel = document.getElementById("source-player-panel");
        const programPanel = document.getElementById("program-player-panel");
        const headerEl = (sourcePanel && sourcePanel.querySelector(".player-header"))
            || (programPanel && programPanel.querySelector(".player-header"));
        const controlsEl = (sourcePanel && sourcePanel.querySelector(".player-controls"))
            || (programPanel && programPanel.querySelector(".player-controls"));
        if (headerEl && controlsEl) {
            const hH = headerEl.offsetHeight;
            const cH = controlsEl.offsetHeight;
            if (hH > 0 && cH > 0) {
                sideChromeH = hH + cH;
            }
        }
        const sideHeightForVideo = Math.max(0, containerH - sideChromeH);

        // Ajuste proporcional de vídeo com object-fit: contain
        const sideVidW = Math.min(sideWidthPerMonitor, sideHeightForVideo * aspect);
        const sideVidH = aspect > 0 ? sideVidW / aspect : 0;
        let sideScore = sideVidW * sideVidH;

        // 2. Candidato Empilhados (Vertical)
        // Cada monitor recebe largura total e metade da altura disponível
        const stackedWidthPerMonitor = Math.max(0, containerW);
        const stackedHeightPerMonitor = Math.max(0, (containerH - splitterSize) / 2);

        // No modo empilhado (layout flat/estúdio), cabeçalho e controles são overlays absolutos em hover (0px no fluxo normal)
        const stackedVidW = Math.min(stackedWidthPerMonitor, stackedHeightPerMonitor * aspect);
        const stackedVidH = aspect > 0 ? stackedVidW / aspect : 0;
        let stackedScore = stackedVidW * stackedVidH;

        // 3. Fatores ergonômicos:
        // - Penalidade se a largura em side-by-side for menor que 280px (botões e timecode espremidos)
        if (sideWidthPerMonitor < 280) {
            sideScore *= 0.65;
        } else if (sideWidthPerMonitor < 320) {
            sideScore *= 0.85;
        }

        // - Penalidade se a altura em stacked for menor que 120px (faixa excessivamente estreita)
        if (stackedHeightPerMonitor < 120) {
            stackedScore *= 0.5;
        } else if (stackedHeightPerMonitor < 150) {
            stackedScore *= 0.8;
        }

        // 4. Histerese Anti-Flicker:
        // Para alternar o layout ativo atual, o concorrente precisa superar a pontuação atual em pelo menos 8%
        const currentActive = this.resolvedMonitorsLayout || "side-by-side";
        const HYSTERESIS = 1.08;

        if (currentActive === "side-by-side") {
            return (stackedScore > sideScore * HYSTERESIS) ? "stacked" : "side-by-side";
        } else {
            return (sideScore > stackedScore * HYSTERESIS) ? "side-by-side" : "stacked";
        }
    }

    /**
     * Avalia e aplica a melhor disposição caso o modo automático esteja ativo.
     * @param {boolean} [skipSplitterReinit=false]
     */
    evaluateAutoMonitorsLayout(skipSplitterReinit = false) {
        if (this.monitorsLayout !== "auto") return;

        // Proteção: não altera durante arraste ativo do divisor interno entre monitores
        if (document.querySelector(".splitter-players.active, .splitter-studio-players.active")) {
            return;
        }

        if (!this.areBothMonitorsOpen()) return;

        const monitorsContainer = document.querySelector(".monitors-container");
        if (!monitorsContainer) return;

        const rect = monitorsContainer.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        // Detecta o aspect ratio do vídeo ativo
        let videoAspect = 16 / 9;
        const prgVideo = document.getElementById("program-video");
        const srcVideo = document.getElementById("source-video");
        if (prgVideo && prgVideo.videoWidth > 0 && prgVideo.videoHeight > 0) {
            videoAspect = prgVideo.videoWidth / prgVideo.videoHeight;
        } else if (srcVideo && srcVideo.videoWidth > 0 && srcVideo.videoHeight > 0) {
            videoAspect = srcVideo.videoWidth / srcVideo.videoHeight;
        }

        const bestLayout = this.calculateBestMonitorsLayout(rect.width, rect.height, videoAspect);
        if (bestLayout !== this.resolvedMonitorsLayout) {
            this.resolvedMonitorsLayout = bestLayout;
            this.applyMonitorsDOM(bestLayout, skipSplitterReinit);
        }
    }

    /**
     * Configura o ResizeObserver no .monitors-container para detecção contínua
     * de mudanças de dimensão provocadas por redimensionamento de abas, timeline, etc.
     */
    setupAutoMonitorsObserver() {
        if (this.autoMonitorsObserver) {
            this.autoMonitorsObserver.disconnect();
            this.autoMonitorsObserver = null;
        }

        const monitorsContainer = document.querySelector(".monitors-container");
        if (!monitorsContainer || typeof ResizeObserver === "undefined") return;

        this.autoMonitorsObserver = new ResizeObserver(() => {
            if (this._autoMonitorsRaf) cancelAnimationFrame(this._autoMonitorsRaf);
            this._autoMonitorsRaf = requestAnimationFrame(() => {
                if (this.monitorsLayout === "auto") {
                    this.evaluateAutoMonitorsLayout();
                }
            });
        });

        this.autoMonitorsObserver.observe(monitorsContainer);

        window.addEventListener("resize", () => {
            if (this.monitorsLayout === "auto") {
                if (this._autoMonitorsRaf) cancelAnimationFrame(this._autoMonitorsRaf);
                this._autoMonitorsRaf = requestAnimationFrame(() => {
                    this.evaluateAutoMonitorsLayout();
                });
            }
        });
    }

    /**
     * Reinicializa exclusivamente o divisor (splitter) entre os monitores Source e Program,
     * sem remover ou interferir nos divisores das sidebars e timeline.
     */
    reinitMonitorsSplitter() {
        const monitorsContainer = document.querySelector(".monitors-container");
        if (!monitorsContainer) return;

        // Remove divisores anteriores de monitores
        const oldSplitterH = monitorsContainer.querySelector(".splitter-players");
        if (oldSplitterH) oldSplitterH.remove();
        const oldSplitterV = monitorsContainer.querySelector(".splitter-studio-players");
        if (oldSplitterV) oldSplitterV.remove();

        const sourcePanel = document.getElementById("source-player-panel");
        const programPanel = document.getElementById("program-player-panel");
        if (!sourcePanel || !programPanel) return;

        if (!this.areBothMonitorsOpen()) return;

        const effectiveLayout = this.monitorsLayout === "auto"
            ? (this.resolvedMonitorsLayout || "side-by-side")
            : this.monitorsLayout;

        if (effectiveLayout === "stacked") {
            SplitterHelper.initSplitter(monitorsContainer, "#source-player-panel", "#program-player-panel", {
                direction: "vertical",
                resizeTarget: "left",
                unit: "%",
                minVal: 20,
                maxVal: 80,
                defaultVal: 50,
                className: "splitter-studio-players"
            });
        } else {
            SplitterHelper.initSplitter(monitorsContainer, "#source-player-panel", "#program-player-panel", {
                direction: "horizontal",
                resizeTarget: "left",
                unit: "%",
                minVal: 20,
                maxVal: 80,
                defaultVal: 50,
                className: "splitter-players"
            });
        }
    }

    /**
     * Aplica no DOM as classes, dimensões e splitters para a disposição efetiva fornecida.
     * @param {"side-by-side" | "stacked"} effectiveLayout 
     * @param {boolean} [skipSplitterReinit=false] 
     */
    applyMonitorsDOM(effectiveLayout, skipSplitterReinit = false) {
        const monitorsContainer = document.querySelector(".monitors-container");
        const sourcePanel = document.getElementById("source-player-panel");
        const programPanel = document.getElementById("program-player-panel");

        if (effectiveLayout === "stacked") {
            document.body.classList.add("layout-monitors-stacked");
            document.body.classList.remove("layout-monitors-side-by-side");
            if (monitorsContainer) {
                monitorsContainer.classList.add("stacked");
                monitorsContainer.classList.remove("side-by-side");
            }
            if (sourcePanel) {
                sourcePanel.style.width = "100%";
                sourcePanel.style.height = "";
            }
            if (programPanel) {
                programPanel.style.width = "100%";
                programPanel.style.height = "";
            }
        } else {
            document.body.classList.remove("layout-monitors-stacked");
            document.body.classList.add("layout-monitors-side-by-side");
            if (monitorsContainer) {
                monitorsContainer.classList.remove("stacked");
                monitorsContainer.classList.add("side-by-side");
            }
            document.body.classList.remove("studio");
            if (sourcePanel) {
                sourcePanel.style.height = "100%";
                sourcePanel.style.width = "";
            }
            if (programPanel) {
                programPanel.style.height = "100%";
                programPanel.style.width = "";
            }
        }

        this.updateLayoutUI();

        if (!skipSplitterReinit) {
            this.reinitMonitorsSplitter();
        }
        setTimeout(() => window.dispatchEvent(new Event("resize")), 30);
    }

    /**
     * Altera a disposição dos monitores (Source e Program).
     * @param {"auto" | "side-by-side" | "stacked"} layout 
     * @param {boolean} [skipSplitterReinit=false]
     */
    setMonitorsLayout(layout, skipSplitterReinit = false) {
        if (layout !== "auto" && layout !== "side-by-side" && layout !== "stacked") return;
        this.monitorsLayout = layout;
        localStorage.setItem("capiau_monitors_layout", layout);

        if (layout === "auto") {
            this.evaluateAutoMonitorsLayout(skipSplitterReinit);
            this.updateLayoutUI();
        } else {
            this.resolvedMonitorsLayout = layout;
            this.applyMonitorsDOM(layout, skipSplitterReinit);
        }
    }

    /**
     * Atualiza a direcionalidade inteligente do botão de recolher e das classes do painel.
     * @param {string} panelId 
     * @param {"left" | "right"} side 
     */
    updatePanelDockDirection(panelId, side) {
        if (!panelId || panelId === "center-stage") return;
        const panel = document.getElementById(panelId) || this.poppedElements?.[panelId] || getActiveElement(panelId);
        if (!panel) return;
        // Em janela destacada a página decide o lado (Janela Dupla empilhada = cima/baixo).
        if (panel.ownerDocument !== document) {
            this.refreshCollapseArrow(panelId);
            return;
        }

        const isLeft = side === "left";
        panel.classList.toggle("dock-left", isLeft);
        panel.classList.toggle("dock-right", !isLeft);

        const toggleBtn = panel.querySelector(".btn-toggle-sidebar");
        if (toggleBtn) {
            const header = panel.querySelector(".sidebar-header");
            if (header && toggleBtn.parentElement !== header) {
                header.insertBefore(toggleBtn, header.firstChild);
            }
        }
        // Seta: esquerda/direita na coluna, cima/baixo na pilha.
        this.refreshCollapseArrow(panelId);
    }

    /**
     * Atualiza a direcionalidade de todos os painéis com base na ordem ativa das colunas.
     */
    updateAllPanelsDockDirection() {
        const centerIndex = this.columnOrder.indexOf("center-stage");
        if (centerIndex === -1) return;

        this.columnOrder.forEach((colId, idx) => {
            if (colId === "center-stage") return;
            const side = idx < centerIndex ? "left" : "right";
            this.updatePanelDockDirection(colId, side);
        });
    }

    /**
     * Aplica uma nova ordem de colunas superiores, atualizando DOM, divisores e persistência.
     * @param {string[]} newOrder
     * @param {boolean} [persist=true]
     */
    applyColumnsOrder(newOrder, persist = true, skipSplitterReinit = false) {
        if (!Array.isArray(newOrder) || newOrder.length === 0) return;
        this.columnOrder = [...newOrder];
        if (persist) {
            try {
                localStorage.setItem("capiau_column_order", JSON.stringify(this.columnOrder));
            } catch (e) {}
        }

        this.deriveTimelinePosition();
        const moved = this.renderTimelinePlacement();
        this.updateAllPanelsDockDirection();
        if (!skipSplitterReinit) this.reinitSplitters();
        if (moved) this.refreshTimelineCanvas();
        setTimeout(() => window.dispatchEvent(new Event("resize")), 30);
    }

    /**
     * Abre o modal interativo de configuração de workspace e posições das colunas.
     */
    openConfigWorkspaceModal() {
        const modal = document.getElementById("workspace-config-modal");
        if (!modal) return;

        // Clona o estado atual para modificações pendentes (exclui painéis que estão em faixa)
        this.pendingColumnOrder = this.columnOrder.filter(id => !bandOf(this.bands, id));
        this.pendingTimelinePosition = this.timelineShape();
        this.pendingMonitorsLayout = this.monitorsLayout;

        this.renderConfigCardsTrack();
        this.updateConfigModalLayoutButtons();

        modal.style.display = "flex";
    }

    /**
     * Fecha o modal de configuração de workspace.
     */
    closeConfigWorkspaceModal() {
        const modal = document.getElementById("workspace-config-modal");
        if (modal) modal.style.display = "none";
    }

    /**
     * Inicializa os ouvintes do modal e botões de Menus Duplos Destacados (Multi-Monitor).
     */
    initDualPopoutModal() {
        const btnDualPopout = document.getElementById("btn-dual-sidebar-popout");
        const modal = document.getElementById("modal-dual-sidebar-popout");
        const btnClose = document.getElementById("btn-close-dual-popout-modal");
        const btnCancel = document.getElementById("btn-cancel-dual-popout");
        const btnConfirm = document.getElementById("btn-confirm-dual-popout");
        const select1 = document.getElementById("select-dual-panel-1");
        const select2 = document.getElementById("select-dual-panel-2");
        const btnSide = document.getElementById("btn-choice-side-by-side");
        const btnStacked = document.getElementById("btn-choice-stacked");

        const btnDualLib = document.getElementById("btn-dual-popout-library");
        const btnDualInsp = document.getElementById("btn-dual-popout-inspector");
        const btnDualRight = document.getElementById("btn-dual-popout-right");

        const presetInspRight = document.getElementById("btn-dual-preset-inspector-right");
        const presetLibInsp = document.getElementById("btn-dual-preset-library-inspector");
        const presetLibRight = document.getElementById("btn-dual-preset-library-right");

        this.pendingDualLayout = localStorage.getItem("capiau_dual_layout") || "side-by-side";

        const updateLayoutChoiceUI = () => {
            if (this.pendingDualLayout === "stacked") {
                btnStacked?.classList.add("active");
                btnSide?.classList.remove("active");
            } else {
                btnSide?.classList.add("active");
                btnStacked?.classList.remove("active");
            }
        };

        const updatePresetActiveUI = () => {
            const v1 = select1?.value;
            const v2 = select2?.value;
            const isInspRight = (v1 === "inspector-panel" && v2 === "sidebar-right") || (v1 === "sidebar-right" && v2 === "inspector-panel");
            const isLibInsp = (v1 === "sidebar-left" && v2 === "inspector-panel") || (v1 === "inspector-panel" && v2 === "sidebar-left");
            const isLibRight = (v1 === "sidebar-left" && v2 === "sidebar-right") || (v1 === "sidebar-right" && v2 === "sidebar-left");

            presetInspRight?.classList.toggle("active", isInspRight);
            presetLibInsp?.classList.toggle("active", isLibInsp);
            presetLibRight?.classList.toggle("active", isLibRight);
        };

        btnSide?.addEventListener("click", () => {
            this.pendingDualLayout = "side-by-side";
            updateLayoutChoiceUI();
        });
        btnStacked?.addEventListener("click", () => {
            this.pendingDualLayout = "stacked";
            updateLayoutChoiceUI();
        });

        presetInspRight?.addEventListener("click", () => {
            if (select1) select1.value = "inspector-panel";
            if (select2) select2.value = "sidebar-right";
            updatePresetActiveUI();
        });
        presetLibInsp?.addEventListener("click", () => {
            if (select1) select1.value = "sidebar-left";
            if (select2) select2.value = "inspector-panel";
            updatePresetActiveUI();
        });
        presetLibRight?.addEventListener("click", () => {
            if (select1) select1.value = "sidebar-left";
            if (select2) select2.value = "sidebar-right";
            updatePresetActiveUI();
        });

        select1?.addEventListener("change", updatePresetActiveUI);
        select2?.addEventListener("change", updatePresetActiveUI);

        btnDualPopout?.addEventListener("click", (e) => {
            e.stopPropagation();
            this.openDualPopoutModal("inspector-panel", "sidebar-right");
        });

        btnDualLib?.addEventListener("click", (e) => {
            e.stopPropagation();
            this.openDualPopoutModal("sidebar-left", "inspector-panel");
        });

        btnDualInsp?.addEventListener("click", (e) => {
            e.stopPropagation();
            this.openDualPopoutModal("inspector-panel", "sidebar-right");
        });

        btnDualRight?.addEventListener("click", (e) => {
            e.stopPropagation();
            this.openDualPopoutModal("inspector-panel", "sidebar-right");
        });

        btnClose?.addEventListener("click", () => this.closeDualPopoutModal());
        btnCancel?.addEventListener("click", () => this.closeDualPopoutModal());

        modal?.addEventListener("click", (e) => {
            if (e.target === modal) this.closeDualPopoutModal();
        });

        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && modal && modal.style.display === "flex") {
                this.closeDualPopoutModal();
            }
        });

        btnConfirm?.addEventListener("click", () => {
            const p1 = select1?.value;
            const p2 = select2?.value;
            if (!p1 || !p2 || p1 === p2) {
                alert("Por favor, selecione dois menus laterais diferentes para destacar juntos.");
                return;
            }
            const layout = this.pendingDualLayout || "side-by-side";
            this.closeDualPopoutModal();
            this.openDualPopout(p1, p2, layout);
        });
    }

    openDualPopoutModal(p1 = "inspector-panel", p2 = "sidebar-right") {
        const modal = document.getElementById("modal-dual-sidebar-popout");
        const select1 = document.getElementById("select-dual-panel-1");
        const select2 = document.getElementById("select-dual-panel-2");
        const btnSide = document.getElementById("btn-choice-side-by-side");
        const btnStacked = document.getElementById("btn-choice-stacked");
        const presetInspRight = document.getElementById("btn-dual-preset-inspector-right");
        const presetLibInsp = document.getElementById("btn-dual-preset-library-inspector");
        const presetLibRight = document.getElementById("btn-dual-preset-library-right");

        if (!modal) return;
        if (select1) select1.value = p1;
        if (select2) select2.value = p2;

        this.pendingDualLayout = localStorage.getItem("capiau_dual_layout") || "side-by-side";
        if (this.pendingDualLayout === "stacked") {
            btnStacked?.classList.add("active");
            btnSide?.classList.remove("active");
        } else {
            btnSide?.classList.add("active");
            btnStacked?.classList.remove("active");
        }

        const v1 = select1?.value;
        const v2 = select2?.value;
        const isInspRight = (v1 === "inspector-panel" && v2 === "sidebar-right") || (v1 === "sidebar-right" && v2 === "inspector-panel");
        const isLibInsp = (v1 === "sidebar-left" && v2 === "inspector-panel") || (v1 === "inspector-panel" && v2 === "sidebar-left");
        const isLibRight = (v1 === "sidebar-left" && v2 === "sidebar-right") || (v1 === "sidebar-right" && v2 === "sidebar-left");

        presetInspRight?.classList.toggle("active", isInspRight);
        presetLibInsp?.classList.toggle("active", isLibInsp);
        presetLibRight?.classList.toggle("active", isLibRight);

        modal.style.display = "flex";
    }

    closeDualPopoutModal() {
        const modal = document.getElementById("modal-dual-sidebar-popout");
        if (modal) modal.style.display = "none";
    }

    /**
     * Inicializa o seletor de posicionamento da timeline flat line-icon com menu flutuante customizado (Dark Glassmorphism).
     */
    initTimelinePositionDropdown() {
        const btnTimelinePosition = document.getElementById("btn-timeline-position");
        if (!btnTimelinePosition) return;

        const options = [
            {
                value: "center",
                label: "Timeline: Entre menus",
                desc: "Centralizada entre as colunas laterais",
                icon: "fa-solid fa-arrows-left-right-to-line"
            },
            {
                value: "bottom-left",
                label: "Timeline: Abaixo da esquerda",
                desc: "Estendida sob a biblioteca e o painel esquerdo",
                icon: "fa-solid fa-arrow-left"
            },
            {
                value: "bottom-right",
                label: "Timeline: Abaixo da direita",
                desc: "Estendida sob o inspetor e o painel direito",
                icon: "fa-solid fa-arrow-right"
            },
            {
                value: "bottom-full",
                label: "Timeline: Faixa de baixo (Total)",
                desc: "Largura total ocupando toda a base da tela",
                icon: "fa-solid fa-window-maximize"
            },
            {
                value: "column",
                label: "Timeline: Coluna",
                desc: "Coluna de altura inteira ao lado dos monitores (arraste a alça para mudar de lugar)",
                icon: "fa-solid fa-table-columns"
            }
        ];

        const closeMenu = () => {
            const existing = document.getElementById("custom-timeline-position-menu");
            if (existing) {
                existing.remove();
            }
            btnTimelinePosition.classList.remove("active");
            document.removeEventListener("pointerdown", handleOutsideClick, true);
            document.removeEventListener("keydown", handleKeydown);
        };

        const handleOutsideClick = (e) => {
            const menu = document.getElementById("custom-timeline-position-menu");
            if (menu && !menu.contains(e.target) && !btnTimelinePosition.contains(e.target)) {
                closeMenu();
            }
        };

        const handleKeydown = (e) => {
            if (e.key === "Escape") {
                closeMenu();
            }
        };

        btnTimelinePosition.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();

            const existing = document.getElementById("custom-timeline-position-menu");
            if (existing) {
                closeMenu();
                return;
            }

            // Fecha outros menus de contexto abertos no documento
            document.querySelectorAll(".custom-context-menu").forEach(m => m.remove());

            // Esconde tooltip global para não sobrepor o menu
            const globalTooltip = document.getElementById("global-tooltip");
            if (globalTooltip) {
                globalTooltip.classList.remove("visible");
                globalTooltip.style.display = "none";
            }

            const menu = document.createElement("div");
            menu.id = "custom-timeline-position-menu";
            menu.className = "custom-context-menu timeline-position-menu";

            // Header do menu
            const header = document.createElement("div");
            header.className = "menu-header";
            header.innerHTML = `<i class="fa-solid fa-arrows-left-right-to-line"></i><span>Posição da Timeline</span>`;
            menu.appendChild(header);

            // Itens
            const shape = this.timelineShape();
            options.forEach(opt => {
                const isActive = shape === opt.value;
                const item = document.createElement("div");
                item.className = `menu-item ${isActive ? "active" : ""}`;
                item.setAttribute("data-value", opt.value);

                item.innerHTML = `
                    <i class="${opt.icon} item-icon"></i>
                    <div class="item-details">
                        <span class="item-title">${opt.label}</span>
                        <span class="item-desc">${opt.desc}</span>
                    </div>
                    ${isActive ? '<i class="fa-solid fa-check item-check"></i>' : ''}
                `;

                item.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    closeMenu();
                    if (shape !== opt.value) {
                        this.setTimelinePosition(opt.value);
                        if (window.showToast) {
                            window.showToast(`Posição da Timeline: ${opt.label.replace("Timeline: ", "")}`, "info");
                        }
                    }
                });

                menu.appendChild(item);
            });

            document.body.appendChild(menu);
            btnTimelinePosition.classList.add("active");

            // Posiciona logo abaixo do botão
            const btnRect = btnTimelinePosition.getBoundingClientRect();
            let top = btnRect.bottom + 6;
            let left = btnRect.left;

            // Evita que extrapole as bordas da viewport
            const menuRect = menu.getBoundingClientRect();
            if (left + menuRect.width > window.innerWidth - 10) {
                left = window.innerWidth - menuRect.width - 10;
            }
            if (top + menuRect.height > window.innerHeight - 10) {
                top = btnRect.top - menuRect.height - 6;
            }

            menu.style.top = `${Math.max(8, top)}px`;
            menu.style.left = `${Math.max(8, left)}px`;

            setTimeout(() => {
                document.addEventListener("pointerdown", handleOutsideClick, true);
                document.addEventListener("keydown", handleKeydown);
            }, 10);
        });

        window.addEventListener("resize", () => {
            if (document.getElementById("custom-timeline-position-menu")) {
                closeMenu();
            }
        });
    }

    /**
     * Retorna a chave do preset ativo se o estado pendente coincidir com algum preset pré-definido.
     */
    getActivePresetKey() {
        for (const [key, preset] of Object.entries(this.workspacePresets)) {
            const sameCols = preset.columns.length === this.pendingColumnOrder.length &&
                preset.columns.every((col, i) => col === this.pendingColumnOrder[i]);
            const sameTimeline = preset.timeline === this.pendingTimelinePosition;
            const sameMonitors = preset.monitors === this.pendingMonitorsLayout;
            if (sameCols && sameTimeline && sameMonitors) {
                return key;
            }
        }
        return null;
    }

    /**
     * Atualiza os botões de presets e de opções de layout dentro da modal.
     */
    updateConfigModalLayoutButtons() {
        const activePreset = this.getActivePresetKey();
        const presetButtons = document.querySelectorAll(".ws-preset-btn");
        presetButtons.forEach(btn => {
            btn.classList.toggle("active", btn.getAttribute("data-preset") === activePreset);
        });

        const timelineButtons = document.querySelectorAll(".ws-layout-option-btn[data-timeline-pos]");
        timelineButtons.forEach(btn => {
            btn.classList.toggle("active", btn.getAttribute("data-timeline-pos") === this.pendingTimelinePosition);
        });

        const monitorsButtons = document.querySelectorAll(".ws-layout-option-btn[data-monitors-layout]");
        monitorsButtons.forEach(btn => {
            btn.classList.toggle("active", btn.getAttribute("data-monitors-layout") === this.pendingMonitorsLayout);
        });
    }

    /**
     * Aplica um preset rápido na modal (sem fechar imediatamente).
     * @param {string} presetKey 
     */
    applyConfigPreset(presetKey) {
        const preset = this.workspacePresets[presetKey];
        if (!preset) return;
        this.pendingColumnOrder = [...preset.columns];
        this.pendingTimelinePosition = preset.timeline;
        this.pendingMonitorsLayout = preset.monitors;
        this.renderConfigCardsTrack();
    }

    /**
     * Renderiza os cards das colunas no trilho horizontal (#workspace-cards-track)
     * com base em this.pendingColumnOrder, exibindo os badges de dock e botões de nudge.
     */
    renderConfigCardsTrack() {
        const track = document.getElementById("workspace-cards-track");
        if (!track) return;

        track.innerHTML = "";
        const centerIndex = this.pendingColumnOrder.indexOf("center-stage");

        this.pendingColumnOrder.forEach((colId, idx) => {
            const meta = this.columnMetadata[colId] || { title: colId, icon: "fa-columns", desc: "" };
            let badgeClass = "";
            let badgeIcon = "";
            let badgeText = "";

            if (colId === "center-stage") {
                badgeClass = "badge-center";
                badgeIcon = "fa-anchor";
                badgeText = "Centro (Âncora)";
            } else if (centerIndex !== -1 && idx < centerIndex) {
                badgeClass = "badge-dock-left";
                badgeIcon = "fa-arrow-left";
                badgeText = "Dock: Esquerda ◀";
            } else {
                badgeClass = "badge-dock-right";
                badgeIcon = "fa-arrow-right";
                badgeText = "Dock: Direita ▶";
            }

            const card = document.createElement("div");
            card.className = "ws-card";
            card.setAttribute("draggable", "true");
            card.setAttribute("data-id", colId);
            card.setAttribute("data-index", String(idx));

            card.innerHTML = `
                <div class="ws-card-header">
                    <span class="ws-card-title">
                        <i class="fa-solid ${meta.icon}"></i> ${meta.title}
                    </span>
                    <i class="fa-solid fa-grip-lines ws-card-drag-handle" title="Arraste para mover"></i>
                </div>
                <div class="ws-badge ${badgeClass}">
                    <i class="fa-solid ${badgeIcon}"></i> <span>${badgeText}</span>
                </div>
                <div style="font-size: var(--fs-10); color: var(--text-muted); line-height: 1.3; min-height: 26px;">
                    ${meta.desc}
                </div>
                <div class="ws-card-footer">
                    <button type="button" class="btn-card-nudge" data-dir="left" data-index="${idx}" ${idx === 0 ? "disabled" : ""} title="Mover para a esquerda">
                        <i class="fa-solid fa-chevron-left"></i>
                    </button>
                    <span style="font-size: var(--fs-10); color: var(--text-muted); font-weight: 500;">Posição ${idx + 1}</span>
                    <button type="button" class="btn-card-nudge" data-dir="right" data-index="${idx}" ${idx === this.pendingColumnOrder.length - 1 ? "disabled" : ""} title="Mover para a direita">
                        <i class="fa-solid fa-chevron-right"></i>
                    </button>
                </div>
            `;

            track.appendChild(card);
        });

        this.bindConfigCardsEvents();
        this.updateConfigModalLayoutButtons();
    }

    /**
     * Vincula eventos de Drag and Drop HTML5 e botões de nudge nos cards da modal.
     */
    bindConfigCardsEvents() {
        const track = document.getElementById("workspace-cards-track");
        if (!track) return;

        let draggedIdx = null;

        const cards = track.querySelectorAll(".ws-card");
        cards.forEach(card => {
            card.addEventListener("dragstart", (e) => {
                draggedIdx = Number(card.getAttribute("data-index"));
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", String(draggedIdx));
                card.classList.add("dragging");
            });

            card.addEventListener("dragover", (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const targetIdx = Number(card.getAttribute("data-index"));
                if (draggedIdx === null || draggedIdx === targetIdx) return;

                const rect = card.getBoundingClientRect();
                const midpoint = rect.left + rect.width / 2;
                if (e.clientX < midpoint) {
                    card.classList.add("drop-target-left");
                    card.classList.remove("drop-target-right");
                } else {
                    card.classList.add("drop-target-right");
                    card.classList.remove("drop-target-left");
                }
            });

            card.addEventListener("dragleave", () => {
                card.classList.remove("drop-target-left", "drop-target-right");
            });

            card.addEventListener("drop", (e) => {
                e.preventDefault();
                card.classList.remove("drop-target-left", "drop-target-right");
                const targetIdx = Number(card.getAttribute("data-index"));
                if (draggedIdx === null || draggedIdx === targetIdx) return;

                const rect = card.getBoundingClientRect();
                const insertAfter = e.clientX >= (rect.left + rect.width / 2);

                const item = this.pendingColumnOrder.splice(draggedIdx, 1)[0];
                let newPos = targetIdx;
                if (draggedIdx < targetIdx) {
                    newPos = insertAfter ? targetIdx : targetIdx - 1;
                } else {
                    newPos = insertAfter ? targetIdx + 1 : targetIdx;
                }
                newPos = Math.max(0, Math.min(this.pendingColumnOrder.length, newPos));
                this.pendingColumnOrder.splice(newPos, 0, item);

                draggedIdx = null;
                this.renderConfigCardsTrack();
            });

            card.addEventListener("dragend", () => {
                draggedIdx = null;
                track.querySelectorAll(".ws-card").forEach(c => {
                    c.classList.remove("dragging", "drop-target-left", "drop-target-right");
                });
            });
        });

        // Botões Nudge ◀ e ▶
        track.querySelectorAll(".btn-card-nudge").forEach(btn => {
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                const idx = Number(btn.getAttribute("data-index"));
                const dir = btn.getAttribute("data-dir");
                const newIdx = dir === "left" ? idx - 1 : idx + 1;
                if (newIdx >= 0 && newIdx < this.pendingColumnOrder.length) {
                    const temp = this.pendingColumnOrder[idx];
                    this.pendingColumnOrder[idx] = this.pendingColumnOrder[newIdx];
                    this.pendingColumnOrder[newIdx] = temp;
                    this.renderConfigCardsTrack();
                }
            });
        });
    }

    /**
     * Aplica as alterações configuradas na modal no workspace ativo atual.
     * @param {boolean} [showToast=true] 
     */
    applyActiveConfigFromModal(showToast = true) {
        if (this.pendingTimelinePosition !== this.timelineShape()) {
            this.setTimelinePosition(this.pendingTimelinePosition, true);
        }
        this.setMonitorsLayout(this.pendingMonitorsLayout, true);
        const bandTrailing = this.columnOrder.filter(id => bandOf(this.bands, id) && !this.pendingColumnOrder.includes(id));
        const finalOrder = [...this.pendingColumnOrder, ...bandTrailing];
        this.applyColumnsOrder(finalOrder, true);
        this.closeConfigWorkspaceModal();
        if (showToast && window.showToast) {
            window.showToast("Layout do Workspace atualizado com sucesso!", "success");
        }
    }

    /**
     * Helper para organizar uma lista arbitrária de colunas dentro do contêiner alvo,
     * respeitando a direcionalidade inteligente e linhas restauradoras.
     * @param {HTMLElement} targetContainer 
     * @param {string[]} colIds 
     */
    arrangeColumnsIntoContainer(targetContainer, colIds) {
        if (!targetContainer || !Array.isArray(colIds) || colIds.length === 0) return;
        // Abas (F2c parte 2c): as que entram no editor montam o invólucro antes; as que saem voltam ao menu.
        this.onBeforeArrange?.();

        const reopenMap = {
            "sidebar-left": "reopen-left",
            "inspector-panel": "reopen-inspector",
            "sidebar-right": "reopen-right",
            "timeline-panel": "reopen-timeline"
        };

        const workspace = document.querySelector(".workspace");
        const fullOrder = Array.isArray(this.columnOrder) && this.columnOrder.length > 0
            ? this.columnOrder
            : ["sidebar-left", "inspector-panel", "center-stage", "sidebar-right"];
        const centerIndex = fullOrder.indexOf("center-stage");

        const findColumnElement = (id) => {
            if (id === "center-stage") {
                return (targetContainer && targetContainer.querySelector(".center-stage"))
                    || (workspace && workspace.querySelector(".center-stage"))
                    || document.querySelector(".center-stage");
            }
            return (targetContainer && targetContainer.querySelector(`#${id}`))
                || (workspace && workspace.querySelector(`#${id}`))
                || document.getElementById(id)
                || this.poppedElements?.[id];
        };

        // Pilhas (F2b): convidados ficam dentro do anfitrião; limpa montagens antigas das colunas deste lote.
        const guests = stackGuests(this.columnStacks);
        // Membros de faixa (F2c) não ocupam coluna: renderBands os leva para a faixa.
        const inBand = new Set([...this.bands.top, ...this.bands.bottom]);
        colIds.forEach((colId) => {
            if (colId === "center-stage" || inBand.has(colId)) return;
            const el = findColumnElement(colId);
            if (!el) return;
            el.querySelectorAll(":scope > .dock-stack-splitter").forEach(sp => sp.remove());
            el.classList.remove("dock-stack-host", "dock-stack-self-collapsed");
            if (!guests.has(colId)) {
                el.classList.remove("dock-stack-guest");
                el.style.removeProperty("--dock-guest-h");
            }
        });

        colIds.forEach((colId) => {
            if (inBand.has(colId)) return;
            if (guests.has(colId)) {
                const reopenGuest = reopenMap[colId] ? findColumnElement(reopenMap[colId]) : null;
                if (reopenGuest) reopenGuest.style.display = "none";
                return;
            }
            if (colId === "center-stage") {
                const centerEl = findColumnElement("center-stage");
                if (centerEl) {
                    targetContainer.appendChild(centerEl);
                }
                return;
            }

            const isPopped = !!(window.popoutWindows?.[colId] && !window.popoutWindows[colId].closed);
            const colEl = findColumnElement(colId);
            const reopenId = reopenMap[colId];
            const reopenEl = reopenId ? findColumnElement(reopenId) : null;

            const globalIndex = fullOrder.indexOf(colId);
            const isLeft = centerIndex !== -1 ? (globalIndex !== -1 ? globalIndex < centerIndex : true) : true;
            this.updatePanelDockDirection(colId, isLeft ? "left" : "right");

            if (isLeft) {
                // Linha restauradora posicionada à esquerda do painel
                if (reopenEl) {
                    targetContainer.appendChild(reopenEl);
                }
                if (colEl && !isPopped) {
                    targetContainer.appendChild(colEl);
                }
            } else {
                // Linha restauradora posicionada à direita do painel
                if (colEl && !isPopped) {
                    targetContainer.appendChild(colEl);
                }
                if (reopenEl) {
                    targetContainer.appendChild(reopenEl);
                }
            }
            if (colEl && !isPopped) this.mountStackGuests(colId, colEl);
        });

        // Monitores no bloco ou fora dele (F2c parte 2b), faixas e colunas da ponta com canto (F2c),
        // depois os recolhidos no lugar novo (linha e seta).
        this.renderMonitorPlacement();
        this.renderBands();
        this.applyAllCollapse();
    }

    /**
     * Organiza as colunas superiores dentro do contêiner especificado (o workspace),
     * respeitando rigorosamente this.columnOrder e posicionando as linhas restauradoras
     * de acordo com a direcionalidade (à esquerda se dock-left, à direita se dock-right).
     * @param {HTMLElement} targetContainer
     */
    arrangeTopColumns(targetContainer) {
        if (!targetContainer) return;

        const defaultOrder = ["sidebar-left", "inspector-panel", "center-stage", "sidebar-right"];
        const order = Array.isArray(this.columnOrder) && this.columnOrder.length > 0
            ? this.columnOrder
            : defaultOrder;

        this.arrangeColumnsIntoContainer(targetContainer, order);
    }

    /**
     * Posição da Timeline (F2c parte 2): embaixo dos monitores ("center") ou numa faixa. Aceita os
     * nomes de antes, que viram a faixa de baixo com os cantos do mesmo desenho: "bottom-full"
     * (largura total), "bottom-left" (sob a esquerda e o centro; o lado direito vai até o fim) e
     * "bottom-right"; "band" = fica na faixa em que está (ou largura total, se não estiver).
     * @param {"center" | "band" | "bottom-left" | "bottom-right" | "bottom-full"} position
     * @param {boolean} [skipSplitterReinit=false]
     */
    setTimelinePosition(position, skipSplitterReinit = false) {
        const next = placeTimeline(this.getColumnState(), position === "bottom" ? "bottom-full" : position);
        if (!next) return;
        this.applyTimelineState(next, skipSplitterReinit);
    }

    /** Aplica um estado de colunas/faixas que mexe na timeline. */
    applyTimelineState(next, skipSplitterReinit = false) {
        this.setColumnLayout(next.order, next.stacks, next.bands || { top: [], bottom: [] }, next.corners || {}, skipSplitterReinit);
    }

    /** Altura atual da timeline no editor (px), ou a salva; null se não houver. */
    currentTimelineHeight() {
        const panel = document.getElementById(TIMELINE_ID);
        // No centro sem monitores ela ocupa a altura toda: aí vale a altura salva (F2c parte 2b).
        const parent = panel?.parentElement;
        const lying = (parent?.classList.contains("center-stage") && !parent.classList.contains("center-no-monitors"))
            || parent?.classList.contains("dock-band-row");
        if (panel && lying && panel.ownerDocument === document && !panel.classList.contains("collapsed")) {
            const h = panel.getBoundingClientRect().height;
            if (h > 50) return Math.round(h);
        }
        const saved = parseFloat(localStorage.getItem("layout-dim-splitter-timeline"))
            || parseFloat(localStorage.getItem("layout-dim-splitter-studio-timeline"));
        return saved > 50 ? Math.round(saved) : null;
    }

    /**
     * Monitores (F2c parte 2b): os que estão no bloco ficam no .monitors-container (Source antes de
     * Program); os de faixa ou coluna saem dele (quem os leva é o renderBands ou o arranjo das
     * colunas). O centro mostra o que sobrou: monitores, só a timeline (ela ocupa a altura toda) ou
     * nada (some, e o vizinho mais perto cresce no lugar: reinitSplitters).
     */
    renderMonitorPlacement() {
        const container = document.querySelector(".monitors-container");
        const centerStage = document.querySelector(".center-stage");
        if (!container || !centerStage) return;
        const inBlock = monitorsInBlock(this.getColumnState());
        MONITOR_IDS.forEach(id => {
            const el = document.getElementById(id);
            if (!el || el.ownerDocument !== document) return; // destacado: volta pelo restorePanel
            const out = !inBlock.includes(id);
            el.classList.toggle("dock-monitor-out", out);
            if (out) {
                // Maximizar é dentro do bloco; fora dele não há o que esconder.
                if (el.classList.contains("maximized")) document.getElementById(id === MONITOR_IDS[0] ? "btn-expand-source" : "btn-expand-program")?.click();
                return;
            }
            el.style.removeProperty("--dock-band-w");
            el.classList.remove("dock-band-member", "dock-band-last", "has-band-w");
            if (el.parentElement === container) return;
            // Volta ao bloco: sem a largura de quando era coluna; a orientação do bloco reaplica o resto.
            el.style.width = "";
            el.style.flex = "1";
            if (id === MONITOR_IDS[0]) container.prepend(el);
            else container.appendChild(el);
        });
        const inside = MONITOR_IDS.filter(id => document.getElementById(id)?.parentElement === container);
        // Sozinho no bloco: ocupa tudo (sem a porcentagem do divisor entre os dois).
        if (inside.length === 1) {
            const el = document.getElementById(inside[0]);
            el.style.flex = "1 1 0%";
            el.style.width = "";
        }
        document.body.classList.toggle("layout-monitors-split", inBlock.length < MONITOR_IDS.length);
        this.refreshCenterContent();
        window.dockDrag?.placeBlockHandle?.();
    }

    /** Classes do centro pelo que está nele: sem monitores (a timeline cresce) ou vazio (some). */
    refreshCenterContent() {
        const container = document.querySelector(".monitors-container");
        const centerStage = document.querySelector(".center-stage");
        if (!container || !centerStage) return;
        const monitors = MONITOR_IDS.some(id => document.getElementById(id)?.parentElement === container);
        const timeline = document.getElementById(TIMELINE_ID)?.parentElement === centerStage && this.timelinePosition === "center";
        centerStage.classList.toggle("center-no-monitors", !monitors);
        centerStage.classList.toggle("center-empty", !monitors && !timeline);
    }

    /**
     * Põe a timeline onde o estado diz e acerta as classes do body. Como coluna, quem a leva é o
     * arranjo das colunas; na faixa, o renderBands (chamado pelo arranjo); no centro, vai para baixo
     * dos monitores.
     * Devolve true se ela mudou de lugar.
     */
    renderTimelinePlacement() {
        const workspace = document.querySelector(".workspace");
        if (!workspace) return false;
        const timelinePanel = document.getElementById(TIMELINE_ID);
        const before = timelinePanel?.parentElement || null;
        this.arrangeTopColumns(workspace);

        const inBand = this.timelinePosition === "band";
        const isPopped = !!(window.popoutWindows?.[TIMELINE_ID] && !window.popoutWindows[TIMELINE_ID].closed);
        const local = timelinePanel && !isPopped && timelinePanel.ownerDocument === document;
        if (this.timelinePosition === "center") {
            const centerStage = workspace.querySelector(".center-stage") || document.querySelector(".center-stage");
            const reopenTimeline = document.getElementById("reopen-timeline");
            if (centerStage) {
                if (local && timelinePanel.parentElement !== centerStage) centerStage.appendChild(timelinePanel);
                if (reopenTimeline) {
                    reopenTimeline.classList.remove("restore-line-h");
                    if (reopenTimeline.parentElement !== centerStage || reopenTimeline.previousElementSibling !== timelinePanel) {
                        centerStage.appendChild(reopenTimeline);
                    }
                }
            }
            const h = parseFloat(localStorage.getItem("layout-dim-splitter-timeline"));
            if (local) timelinePanel.style.removeProperty("width"); // largura de quando era coluna
            if (local && h > 50 && !timelinePanel.classList.contains("collapsed")) {
                timelinePanel.style.height = `${Math.round(h)}px`;
                timelinePanel.style.flex = `0 0 ${Math.round(h)}px`;
            }
        }

        this.refreshCenterContent();
        const inColumn = this.timelinePosition === "column";
        document.body.classList.remove("layout-timeline-bottom", "layout-timeline-bottom-left", "layout-timeline-bottom-right", "studio");
        document.body.classList.toggle("layout-timeline-expanded", inBand || inColumn);
        document.body.classList.toggle("layout-timeline-band", inBand);
        document.body.classList.toggle("layout-timeline-column", inColumn);
        this.updateLayoutUI();
        return !!local && timelinePanel.parentElement !== before;
    }

    /** Canvas da timeline e cabeçalhos das pistas depois de ela mudar de lugar. */
    refreshTimelineCanvas() {
        if (window.timelineRenderer) {
            window.timelineRenderer.resize();
            window.timelineRenderer.requestRedraw();
        }
        if (window.panelsManager) {
            window.panelsManager.renderTrackHeaders(true);
        }
        if (this.monitorsLayout === "auto") {
            this.evaluateAutoMonitorsLayout();
        }
        setTimeout(() => window.dispatchEvent(new Event("resize")), 30);
    }

    /** A timeline passa inteira por baixo daquele lado ("left" | "right")? */
    isTimelineExpanded(side) {
        return timelineExpanded(this.getColumnState(), side);
    }

    /** Alterna ciclicamente a disposição dos monitores: Auto -> Lado a Lado -> Empilhados -> Auto */
    toggleMonitorsLayout() {
        let next;
        let toastMsg;
        if (this.monitorsLayout === "auto") {
            next = "side-by-side";
            toastMsg = "Monitores: Lado a Lado (Manual)";
        } else if (this.monitorsLayout === "side-by-side") {
            next = "stacked";
            toastMsg = "Monitores: Empilhados (Manual)";
        } else {
            next = "auto";
            const activeDesc = this.resolvedMonitorsLayout === "stacked" ? "Empilhados" : "Lado a Lado";
            toastMsg = `Monitores: Automático (Ajuste inteligente ativo: ${activeDesc})`;
        }
        this.setMonitorsLayout(next);
        if (window.showToast) {
            window.showToast(toastMsg, "info");
        }
    }

    /** Numpad2: centro ↔ faixa de baixo com largura total. */
    toggleTimelinePosition() {
        const next = this.timelinePosition === "center" ? "bottom-full" : "center";
        this.setTimelinePosition(next);
        if (window.showToast) {
            window.showToast(next === "bottom-full" ? "Timeline: Na faixa de baixo (Largura total)" : "Timeline: Entre os menus laterais", "info");
        }
    }

    /** Numpad1: alterna o canto esquerdo da faixa da timeline (no centro, vai para a faixa expandida à esquerda). */
    toggleTimelineExpandLeft() {
        this.toggleTimelineSide("left");
    }

    /** Numpad3: o espelho do Numpad1, para a direita. */
    toggleTimelineExpandRight() {
        this.toggleTimelineSide("right");
    }

    toggleTimelineSide(side) {
        const next = toggleTimelineSide(this.getColumnState(), side);
        if (!next) return;
        this.applyTimelineState(next);
        if (window.showToast) {
            const name = side === "left" ? "esquerda" : "direita";
            window.showToast(this.isTimelineExpanded(side) ? `Timeline: Expandida para a ${name}` : `Timeline: Recolhida da ${name}`, "info");
        }
    }

    /**
     * Centro vazio (F2c parte 2b): a coluna vizinha dele que cresce no lugar. Entre as duas vizinhas,
     * a de conteúdo (monitor ou timeline); empate, a da esquerda. present = colunas no editor, com o centro.
     */
    growingColumn(present) {
        const ci = present.indexOf(CENTER_STAGE);
        if (ci === -1) return present[0] || CENTER_STAGE;
        const left = present[ci - 1];
        const right = present[ci + 1];
        if (!left || !right) return left || right || CENTER_STAGE;
        return !CENTER_PANEL_IDS.includes(left) && CENTER_PANEL_IDS.includes(right) ? right : left;
    }

    /** Remove todos os divisores da árvore do workspace. */
    removeAllSplitters() {
        document
            .querySelectorAll(".workspace .panel-splitter, .workspace .panel-splitter-v, .timeline-canvas-wrapper .panel-splitter")
            .forEach(s => s.remove());
    }

    /**
     * (Re)inicializa todos os divisores de tela: entre as colunas do editor e, com a timeline
     * embaixo dos monitores, entre eles e ela. Faixas e colunas da ponta têm divisores próprios
     * (renderBands); a timeline numa faixa usa o divisor de altura da faixa.
     */
    reinitSplitters() {
        this.removeAllSplitters();

        const workspace = document.querySelector(".workspace");
        const centerStage = document.querySelector(".center-stage");
        const monitorsContainer = document.querySelector(".monitors-container");
        const timelineWrapper = document.querySelector(".timeline-canvas-wrapper");
        // Com a timeline passando sob um lado, as larguras daquele lado são as do modo "timeline embaixo"
        // (chaves studio-*), como antes da F2c parte 2.
        const expandedLeft = this.isTimelineExpanded("left");
        const expandedRight = this.isTimelineExpanded("right");

        if (centerStage) {
            centerStage.style.removeProperty("width");
            centerStage.style.flex = "1 1 0%";
        }
        if (monitorsContainer) {
            monitorsContainer.style.removeProperty("width");
            monitorsContainer.style.removeProperty("height");
        }

        // Largura inicial (sem valor salvo) proporcional à tela, dentro do mínimo/máximo do divisor.
        const viewportW = window.innerWidth || 1600;
        const initialWidth = (ratio, min, max) => Math.round(Math.max(min, Math.min(max, viewportW * ratio)));

        const getColSplitterConfig = (targetCol) => {
            let minVal = 200;
            let maxVal = 800;
            let defaultVal = 340;
            let className = `splitter-${targetCol}`;

            if (targetCol === "sidebar-left") {
                minVal = 200;
                maxVal = 900;
                defaultVal = initialWidth(0.2, minVal, 420);
                className = expandedLeft ? "splitter-studio-lib splitter-sidebar-left" : "splitter-sidebar-left";
            } else if (targetCol === "inspector-panel") {
                minVal = 240;
                maxVal = 800;
                defaultVal = initialWidth(0.18, minVal, 380);
                className = "splitter-inspector";
            } else if (targetCol === "sidebar-right") {
                minVal = 220;
                maxVal = 800;
                defaultVal = initialWidth(0.18, minVal, 380);
                className = expandedRight ? "splitter-studio-right splitter-sidebar-right" : "splitter-sidebar-right";
            } else if (targetCol === TIMELINE_ID) {
                // Timeline como coluna (F2c parte 2): chave própria, larga por padrão.
                minVal = 260;
                maxVal = 1600;
                defaultVal = 420;
                className = "splitter-timeline-panel";
            } else if (MONITOR_IDS.includes(targetCol)) {
                // Monitor como coluna (F2c parte 2b): chave própria por monitor.
                minVal = 240;
                maxVal = 1600;
                defaultVal = 480;
            }
            return { minVal, maxVal, defaultVal, className };
        };

        if (workspace) {
            // Garante que a ordem visual e de DOM das colunas superiores esteja correta
            this.arrangeTopColumns(workspace);

            // Colunas presentes no editor (não destacadas nem levadas para a ponta ou para uma faixa;
            // o centro vazio também não conta, F2c parte 2b)
            const present = this.columnOrder.filter(colId => {
                const el = colId === "center-stage"
                    ? workspace.querySelector(".center-stage")
                    : workspace.querySelector(`#${colId}`);
                const isPopped = !!(window.popoutWindows?.[colId] && !window.popoutWindows[colId].closed);
                return el && !isPopped && el.parentNode === workspace && el.style.display !== "none" && !el.hidden;
            });
            const centerEmpty = !!centerStage?.classList.contains("center-empty");
            const activeCols = centerEmpty ? present.filter(id => id !== CENTER_STAGE) : present;
            const pivot = centerEmpty ? this.growingColumn(present) : CENTER_STAGE;
            this.growing = pivot === CENTER_STAGE ? null : pivot;
            document.querySelectorAll(".dock-growing").forEach(el => {
                if (el.id === pivot) return;
                el.classList.remove("dock-growing");
                el.style.flex = ""; // o divisor dele (se tiver) põe a largura de volta
            });
            if (this.growing) {
                // Ocupa o lugar do centro: cresce com o editor, sem a largura de quando tinha divisor.
                const el = document.getElementById(this.growing);
                el.classList.add("dock-growing");
                el.style.removeProperty("width");
                el.style.flex = "1 1 0%";
            }

            // As colunas de cada lado redimensionam para fora de quem cresce (o centro ou quem ficou no lugar dele).
            const centerIndex = activeCols.indexOf(pivot);

            // Instancia os divisores dinamicamente entre cada par de colunas adjacentes ativas
            for (let i = 0; i < activeCols.length - 1; i++) {
                const colA = activeCols[i];
                const colB = activeCols[i + 1];
                const leftSelector = colA === "center-stage" ? ".center-stage" : `#${colA}`;
                const rightSelector = colB === "center-stage" ? ".center-stage" : `#${colB}`;

                let resizeTarget = "left";
                let targetCol = colA;

                if (centerIndex !== -1) {
                    if (i + 1 <= centerIndex) {
                        resizeTarget = "left";
                        targetCol = colA;
                    } else if (i >= centerIndex) {
                        resizeTarget = "right";
                        targetCol = colB;
                    } else if (colB === pivot) {
                        resizeTarget = "left";
                        targetCol = colA;
                    } else if (colA === pivot) {
                        resizeTarget = "right";
                        targetCol = colB;
                    }
                }

                const cfg = getColSplitterConfig(targetCol);

                SplitterHelper.initSplitter(workspace, leftSelector, rightSelector, {
                    direction: "horizontal",
                    resizeTarget: resizeTarget,
                    unit: "px",
                    minVal: cfg.minVal,
                    maxVal: cfg.maxVal,
                    defaultVal: cfg.defaultVal,
                    className: cfg.className
                });
            }
        }

        if (this.timelinePosition === "center" && centerStage && !centerStage.classList.contains("center-no-monitors")) {
            // Monitors Container <-> Timeline Panel no center-stage
            SplitterHelper.initSplitter(centerStage, ".monitors-container", "#timeline-panel", {
                direction: "vertical",
                resizeTarget: "right",
                unit: "px",
                minVal: 150,
                maxVal: 700,
                defaultVal: initialTimelineHeight(window.innerHeight),
                className: "splitter-timeline",
                tooltip: "Arraste para redimensionar (duplo clique para ajustar a todas as pistas)",
                onDoubleClick: () => this.fitTimelineHeightToTracks(true)
            });
        }

        this.reinitMonitorsSplitter();

        if (timelineWrapper) {
            // Cabeçalho de Trilhas <-> Canvas da Timeline
            SplitterHelper.initSplitter(timelineWrapper, "#timeline-headers-sidebar", ".timeline-canvas-container", {
                direction: "horizontal",
                resizeTarget: "left",
                unit: "px",
                minVal: 150,
                maxVal: 380,
                defaultVal: 180,
                className: "splitter-timeline-headers"
            });
        }

        if (this.monitorsLayout === "auto") {
            this.evaluateAutoMonitorsLayout(true);
        }
    }

    /**
     * Ajusta automaticamente a altura vertical da timeline para caber exatamente todas as pistas abertas,
     * garantindo que a última pista não fique escondida no rodapé do monitor.
     * Suporta animação suave com duração proporcional ao delta de altura e alternância (toggle).
     * @param {boolean} [smooth=true] Se true, redimensiona com animação suave e redesenho síncrono.
     */
    fitTimelineHeightToTracks(smooth = true) {
        const timelinePanel = document.getElementById("timeline-panel") || getActiveElement("timeline-panel");
        if (!timelinePanel) return;
        // Como coluna a timeline ocupa a altura inteira: não há altura para ajustar.
        if (timelinePanel.ownerDocument === document && this.timelinePosition === "column") return;

        const doc = timelinePanel.ownerDocument || document;
        const win = doc.defaultView || window;

        // Se o painel da timeline estiver colapsado, expande primeiro
        if (timelinePanel.classList.contains("collapsed")) {
            const reopenTimeline = doc.getElementById("reopen-timeline");
            if (reopenTimeline) reopenTimeline.click();
            else timelinePanel.classList.remove("collapsed");
        }

        // 1. Altura da barra de abas de sequências + cabeçalho da timeline
        const seqTabsBar = timelinePanel.querySelector("#sequence-tabs-bar");
        const headerBar = timelinePanel.querySelector("#timeline-header-bar");
        const reopenHeader = timelinePanel.querySelector("#reopen-timeline-header");
        const reopenSeqTabs = timelinePanel.querySelector("#reopen-sequence-tabs");
        let headerH = 0;
        if (seqTabsBar && seqTabsBar.style.display !== "none" && !seqTabsBar.classList.contains("collapsed")) {
            headerH += seqTabsBar.getBoundingClientRect().height || seqTabsBar.offsetHeight || 26;
        } else if (reopenSeqTabs && reopenSeqTabs.style.display !== "none") {
            headerH += reopenSeqTabs.getBoundingClientRect().height || reopenSeqTabs.offsetHeight || 4;
        }
        if (headerBar && !headerBar.classList.contains("collapsed")) {
            headerH += headerBar.getBoundingClientRect().height || headerBar.offsetHeight || 32;
        } else if (reopenHeader && reopenHeader.style.display !== "none") {
            headerH += reopenHeader.getBoundingClientRect().height || reopenHeader.offsetHeight || 4;
        }

        // 2. Altura da régua (ruler)
        const rulerH = (win.timelineRenderer && win.timelineRenderer.rulerHeight) || 30;

        // 3. Altura de todas as pistas
        const tlState = win.TIMELINE_STATE || (typeof STATE !== "undefined" && window.TIMELINE_STATE) || null;
        let tracksH = 240;
        if (tlState && typeof tlState.totalTracksHeight === "function") {
            tracksH = tlState.totalTracksHeight();
        }

        // 4. Paddings e bordas do timelinePanel
        const cs = win.getComputedStyle ? win.getComputedStyle(timelinePanel) : {};
        const padBorderV = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
                         + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);

        // 5. Total necessário (+ 2px de segurança contra subpixel rounding para a última pista)
        const neededH = Math.ceil(headerH + rulerH + tracksH + padBorderV + 2);

        // 6. Limites do contêiner pai. Na faixa (F2c), a altura é a da faixa inteira, dentro da moldura.
        const band = timelinePanel.closest(".dock-band");
        const container = band ? band.parentElement : timelinePanel.parentElement;
        const containerH = container ? (container.clientHeight || container.getBoundingClientRect().height) : (win.innerHeight - 60);
        // Preserva pelo menos 180px para os monitores + 4px de divisor
        const maxAllowedH = Math.max(180, Math.floor(containerH - 184));
        // Aplica a altura: no centro, no painel; na faixa, na faixa (+ o divisor dela).
        const setH = (h) => {
            if (band) {
                band.style.setProperty("--dock-band-h", `${h + BAND_RESIZER_H}px`);
            } else {
                timelinePanel.style.height = `${h}px`;
                timelinePanel.style.flex = `0 0 ${h}px`;
            }
        };
        const saveH = (h) => {
            try {
                if (band) {
                    localStorage.setItem(`capiau_band_h_${band.dataset.edge}`, String(h + BAND_RESIZER_H));
                } else {
                    localStorage.setItem("layout-dim-splitter-timeline", h);
                    localStorage.setItem("layout-dim-splitter-studio-timeline", h);
                }
            } catch (e) {}
        };
        const minAllowedH = 150;

        const fitTargetH = Math.max(minAllowedH, Math.min(maxAllowedH, neededH));

        // 7. Altura atual e verificação de toggle
        const defaultVal = initialTimelineHeight(window.innerHeight);
        const currentH = Math.round(timelinePanel.getBoundingClientRect().height || timelinePanel.offsetHeight || defaultVal);

        let targetH = fitTargetH;
        // Se a timeline já estiver ajustada na altura de encaixe (diferença <= 3px), alterna para a altura anterior/padrão
        if (Math.abs(currentH - fitTargetH) <= 3) {
            targetH = this._lastTimelineCustomHeight ? this._lastTimelineCustomHeight : defaultVal;
            targetH = Math.max(minAllowedH, Math.min(maxAllowedH, targetH));
            if (Math.abs(targetH - fitTargetH) <= 3) {
                targetH = defaultVal;
            }
        } else {
            // Guarda a altura atual para que o usuário possa reverter com outro clique-duplo
            this._lastTimelineCustomHeight = currentH;
        }

        const deltaH = targetH - currentH;
        if (Math.abs(deltaH) === 0) return;

        // Cancela qualquer animação de redimensionamento anterior
        if (this._timelineResizeAnimRaf) {
            cancelAnimationFrame(this._timelineResizeAnimRaf);
            this._timelineResizeAnimRaf = null;
        }

        if (!smooth) {
            setH(targetH);
            saveH(targetH);
            if (tlState) {
                if (targetH === fitTargetH) tlState.scrollTop = 0;
                tlState.clampScrollTop();
                if (typeof STATE !== "undefined") STATE.emit("timelineVScrollChanged", tlState.scrollTop);
            }
            if (win.timelineRenderer) {
                win.timelineRenderer.resize();
                win.timelineRenderer.draw();
            }
            container?.dispatchEvent(new Event("resize"));
            win.dispatchEvent(new Event("resize"));
            if (this.monitorsLayout === "auto") {
                this.evaluateAutoMonitorsLayout(true);
            }
            return;
        }

        // Animação suave com duração proporcional ao delta de altura:
        // Pequenos ajustes (~30px) -> ~160ms; Grandes ajustes (~300px) -> ~360ms.
        const duration = Math.min(420, Math.max(160, Math.round(Math.abs(deltaH) * 0.8 + 120)));
        const startTime = performance.now();
        const startH = currentH;
        const startScroll = (tlState && typeof tlState.scrollTop === "number") ? tlState.scrollTop : 0;
        const shouldZeroScroll = (targetH === fitTargetH);

        const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

        const step = (now) => {
            const elapsed = now - startTime;
            const progress = Math.min(1, elapsed / duration);
            const eased = easeOutCubic(progress);

            const newH = Math.round(startH + deltaH * eased);
            setH(newH);

            if (tlState && shouldZeroScroll && startScroll > 0) {
                tlState.scrollTop = Math.round(startScroll * (1 - eased));
                tlState.clampScrollTop();
                if (typeof STATE !== "undefined") STATE.emit("timelineVScrollChanged", tlState.scrollTop);
            }

            // Redesenho síncrono imediato para evitar stretch e frames pretos
            if (win.timelineRenderer) {
                win.timelineRenderer.resize();
                win.timelineRenderer.draw();
            }

            if (progress < 1) {
                this._timelineResizeAnimRaf = requestAnimationFrame(step);
            } else {
                this._timelineResizeAnimRaf = null;
                // Finalização com os valores exatos
                setH(targetH);
                saveH(targetH);
                if (tlState) {
                    if (shouldZeroScroll) tlState.scrollTop = 0;
                    tlState.clampScrollTop();
                    if (typeof STATE !== "undefined") STATE.emit("timelineVScrollChanged", tlState.scrollTop);
                }
                if (win.timelineRenderer) {
                    win.timelineRenderer.resize();
                    win.timelineRenderer.draw();
                }
                container?.dispatchEvent(new Event("resize"));
                win.dispatchEvent(new Event("resize"));
                if (this.monitorsLayout === "auto") {
                    this.evaluateAutoMonitorsLayout(true);
                }
            }
        };

        this._timelineResizeAnimRaf = requestAnimationFrame(step);
    }

    /** Legado para compatibilidade */
    initDefaultSplitters() {
        this.reinitSplitters();
    }

    /** Legado para compatibilidade */
    initStudioSplitters() {
        this.reinitSplitters();
    }

    /**
     * Alterna o layout ESTÚDIO legado (combinação de timeline na faixa de baixo + monitores empilhados).
     */
    applyStudio(on) {
        this.setTimelinePosition(on ? "bottom-full" : "center", true);
        this.setMonitorsLayout(on ? "stacked" : "side-by-side", true);
        this.reinitSplitters();
        setTimeout(() => window.dispatchEvent(new Event("resize")), 30);
    }

    getCustomWorkspaces() {
        try {
            const data = localStorage.getItem("capiau_custom_workspaces");
            return data ? JSON.parse(data) : {};
        } catch (err) {
            console.error("[WorkspaceManager] Erro ao ler capiau_custom_workspaces:", err);
            return {};
        }
    }

    saveCustomWorkspacesDict(dict) {
        try {
            localStorage.setItem("capiau_custom_workspaces", JSON.stringify(dict));
        } catch (err) {
            console.error("[WorkspaceManager] Erro ao gravar capiau_custom_workspaces:", err);
        }
    }

    getWorkspaceSlots() {
        try {
            const data = localStorage.getItem("capiau_workspace_slots");
            if (data) return JSON.parse(data);
        } catch (err) {
            console.error("[WorkspaceManager] Erro ao ler capiau_workspace_slots:", err);
        }
        return {
            "1": "default",
            "2": "decupagem",
            "3": "montagem",
            "4": "multitela"
        };
    }

    saveWorkspaceSlotsDict(dict) {
        try {
            localStorage.setItem("capiau_workspace_slots", JSON.stringify(dict));
        } catch (err) {
            console.error("[WorkspaceManager] Erro ao gravar capiau_workspace_slots:", err);
        }
    }

    saveWorkspaceSlot(slotNum, wsId = null) {
        const slotKey = String(slotNum);
        const slots = this.getWorkspaceSlots();

        if (!wsId) {
            const activeWs = localStorage.getItem("capiau_active_workspace") || "default";
            const customWorkspaces = this.getCustomWorkspaces();
            let targetId = `custom_slot_${slotKey}`;
            let name = `Slot ${slotKey}`;
            if (activeWs && customWorkspaces[activeWs]) {
                targetId = activeWs;
                name = customWorkspaces[activeWs].name;
                this.saveCustomWorkspace(name, targetId);
            } else {
                this.saveCustomWorkspace(name, targetId);
            }
            wsId = targetId;
        }

        slots[slotKey] = wsId;
        this.saveWorkspaceSlotsDict(slots);
        this.updateWorkspaceSelectUI();

        const customWorkspaces = this.getCustomWorkspaces();
        const wsName = customWorkspaces[wsId]?.name || this.workspacePresets[wsId]?.name || wsId;
        if (window.showToast) {
            window.showToast(`Layout salvo no Slot ${slotKey} (${wsName})!`, "success");
        }
        return true;
    }

    loadWorkspaceSlot(slotNum) {
        const slotKey = String(slotNum);
        const slots = this.getWorkspaceSlots();
        const wsId = slots[slotKey];

        if (!wsId) {
            if (window.showToast) {
                window.showToast(`Slot ${slotKey}: Nenhuma workspace vinculada`, "info");
            }
            return false;
        }

        this.applyWorkspace(wsId);
        const selectWorkspace = document.getElementById("select-workspace");
        if (selectWorkspace) {
            selectWorkspace.value = wsId;
        }
        const customWorkspaces = this.getCustomWorkspaces();
        const wsName = customWorkspaces[wsId]?.name || this.workspacePresets[wsId]?.name || wsId;
        if (window.showToast) {
            window.showToast(`Slot ${slotKey} carregado: ${wsName}`, "success");
        }
        return true;
    }

    updateWorkspaceSelectUI() {
        const selectWorkspace = document.getElementById("select-workspace");
        const optgroupCustom = document.getElementById("optgroup-custom-workspaces");
        if (!selectWorkspace) return;

        const customWorkspaces = this.getCustomWorkspaces();
        const slots = this.getWorkspaceSlots();
        const idToSlot = {};
        for (const s in slots) {
            idToSlot[slots[s]] = s;
        }

        // Atualiza textos dos presets padrão com indicador [1], [2], etc.
        const presetOptions = selectWorkspace.querySelectorAll("optgroup:not(#optgroup-custom-workspaces) option");
        presetOptions.forEach(opt => {
            const baseName = opt.value === "default" ? "Padrão"
                : opt.value === "decupagem" ? "Decupagem"
                : opt.value === "montagem" ? "Estúdio"
                : opt.value === "multitela" ? "Multi-Tela" : opt.value;
            const s = idToSlot[opt.value];
            opt.textContent = s ? `[${s}] Workspace: ${baseName}` : `Workspace: ${baseName}`;
        });

        if (optgroupCustom) {
            optgroupCustom.innerHTML = "";
            const keys = Object.keys(customWorkspaces);
            if (keys.length === 0) {
                optgroupCustom.style.display = "none";
            } else {
                optgroupCustom.style.display = "";
                keys.forEach(id => {
                    const ws = customWorkspaces[id];
                    const opt = document.createElement("option");
                    opt.value = id;
                    const s = idToSlot[id];
                    opt.textContent = s ? `[${s}] Workspace: ${ws.name}` : `Workspace: ${ws.name}`;
                    optgroupCustom.appendChild(opt);
                });
            }
        }

        const currentVal = selectWorkspace.value;
        const btnRename = document.getElementById("btn-rename-workspace");
        const btnDelete = document.getElementById("btn-delete-workspace");

        if (currentVal && customWorkspaces[currentVal]) {
            if (btnRename) btnRename.style.display = "inline-flex";
            if (btnDelete) btnDelete.style.display = "inline-flex";
        } else {
            if (btnRename) btnRename.style.display = "none";
            if (btnDelete) btnDelete.style.display = "none";
        }
    }

    captureCurrentState() {
        const isStudio = document.body.classList.contains("studio");
        const monitorsLayout = this.monitorsLayout || (isStudio ? "stacked" : "side-by-side");
        // "center" ou "band"; a faixa (com a timeline e os cantos) vai em bands/bandCorners.
        const timelinePosition = this.timelinePosition || "center";

        const sidebarLeft = getActiveElement("sidebar-left") || this.poppedElements?.["sidebar-left"] || document.getElementById("sidebar-left");
        const inspectorPanel = getActiveElement("inspector-panel") || this.poppedElements?.["inspector-panel"] || document.getElementById("inspector-panel");
        const sidebarRight = getActiveElement("sidebar-right") || this.poppedElements?.["sidebar-right"] || document.getElementById("sidebar-right");
        const timelinePanel = getActiveElement("timeline-panel") || this.poppedElements?.["timeline-panel"] || document.getElementById("timeline-panel");
        const sourcePanel = getActiveElement("source-player-panel") || this.poppedElements?.["source-player-panel"] || document.getElementById("source-player-panel");
        const programPanel = getActiveElement("program-player-panel") || this.poppedElements?.["program-player-panel"] || document.getElementById("program-player-panel");
        const appContainer = document.querySelector(".app-container");
        const timelineActions = document.getElementById("timeline-actions-sidebar");
        const timelineHeaders = document.getElementById("timeline-headers-sidebar");

        const getDim = (key) => localStorage.getItem(key) || null;

        // Capturar dados da timeline e pistas
        let timelineData = null;
        if (window.TIMELINE_STATE) {
            const ts = window.TIMELINE_STATE;
            timelineData = {
                zoom: ts.zoom,
                trackHeightScale: ts.trackHeightScale,
                previewZoom: ts.previewZoom,
                previewPanX: ts.previewPanX,
                previewPanY: ts.previewPanY,
                hoverPreviewEnabled: ts.hoverPreviewEnabled,
                followPlayhead: ts.followPlayhead,
                followPlayheadMode: ts.followPlayheadMode,
                selectionFollowsPlayhead: ts.selectionFollowsPlayhead,
                autoTransformOverlay: ts.autoTransformOverlay,
                smoothScrollAnchor: ts.smoothScrollAnchor,
                thumbnailMode: ts.thumbnailMode || (ts.globalThumbnailsInterval === 0 ? "none" : "continuous"),
                globalThumbnailsInterval: ts.globalThumbnailsInterval,
                muteHiddenTracksPlayback: ts.muteHiddenTracksPlayback,
                toolbarIsTop: localStorage.getItem("capiau_timeline_toolbar_top") === "true",
                toolbarCols: timelineActions ? (timelineActions.classList.contains("cols-2") ? "cols-2" : "cols-1") : "cols-1",
                tracks: (ts.tracks || []).map(t => ({
                    id: t.id,
                    heightPx: t.heightPx != null ? Number(t.heightPx) : null,
                    hidden: !!t.hidden
                }))
            };
        }

        // Capturar ordenação e visibilidade customizada de abas das sidebars
        const tabsCustomization = {
            leftOrder: localStorage.getItem("left-tabs-order"),
            leftVisibility: localStorage.getItem("left-tabs-visibility"),
            rightOrder: localStorage.getItem("right-tabs-order"),
            rightVisibility: localStorage.getItem("right-tabs-visibility"),
            tabStrips: window.tabPanels?.getStrips?.() || {}
        };

        return {
            isStudio: isStudio,
            monitorsLayout: monitorsLayout,
            timelinePosition: timelinePosition,
            columnOrder: [...this.columnOrder],
            columnStacks: this.columnStacks.map(st => [...st]),
            bands: { top: [...this.bands.top], bottom: [...this.bands.bottom] },
            bandCorners: { ...this.bandCorners },
            popouts: Object.keys(window.popoutWindows || {}).filter(k => window.popoutWindows[k] && !window.popoutWindows[k].closed),
            splitters: {
                "layout-dim-splitter-sidebar-left": getDim("layout-dim-splitter-sidebar-left"),
                "layout-dim-splitter-inspector": getDim("layout-dim-splitter-inspector"),
                "layout-dim-splitter-sidebar-right": getDim("layout-dim-splitter-sidebar-right"),
                "layout-dim-splitter-timeline": getDim("layout-dim-splitter-timeline"),
                "layout-dim-splitter-players": getDim("layout-dim-splitter-players"),
                "layout-dim-splitter-studio-lib": getDim("layout-dim-splitter-studio-lib"),
                "layout-dim-splitter-studio-right": getDim("layout-dim-splitter-studio-right"),
                "layout-dim-splitter-studio-timeline": getDim("layout-dim-splitter-studio-timeline"),
                "layout-dim-splitter-studio-players": getDim("layout-dim-splitter-studio-players"),
                "layout-dim-splitter-timeline-headers": getDim("layout-dim-splitter-timeline-headers"),
                "capiau_band_h_top": getDim("capiau_band_h_top"),
                "capiau_band_h_bottom": getDim("capiau_band_h_bottom")
            },
            collapsed: {
                sidebarLeft: this.isPanelCollapsed("sidebar-left"),
                inspectorPanel: this.isPanelCollapsed("inspector-panel"),
                sidebarRight: this.isPanelCollapsed("sidebar-right"),
                timelinePanel: timelinePanel ? timelinePanel.classList.contains("collapsed") : false,
                header: appContainer ? appContainer.classList.contains("header-collapsed") : false,
                timelineToolbar: timelineActions ? timelineActions.classList.contains("collapsed") : false,
                timelineHeaders: timelineHeaders ? timelineHeaders.classList.contains("collapsed") : false,
                libraryFilters: sidebarLeft ? sidebarLeft.classList.contains("filters-collapsed") : false,
                libraryHeader: sidebarLeft ? sidebarLeft.classList.contains("library-header-collapsed") : false
            },
            maximized: {
                sourcePlayer: sourcePanel ? sourcePanel.classList.contains("maximized") : false,
                programPlayer: programPanel ? programPanel.classList.contains("maximized") : false,
                inspectorPanel: inspectorPanel ? inspectorPanel.classList.contains("sidebar-maximized") : false,
                sidebarRight: sidebarRight ? sidebarRight.classList.contains("sidebar-maximized") : false
            },
            tabs: {
                activeLeftTab: sidebarLeft ? (sidebarLeft.getAttribute("data-active-tab") || localStorage.getItem("active-left-tab")) : null,
                activeRightTab: (typeof STATE !== "undefined" && STATE.currentRightTab) ? STATE.currentRightTab : localStorage.getItem("active-right-tab")
            },
            timelineData: timelineData,
            tabsCustomization: tabsCustomization
        };
    }

    openSaveWorkspaceModal() {
        const modal = document.getElementById("save-workspace-modal");
        const selectOverwrite = document.getElementById("modal-select-overwrite");
        const overwriteContainer = document.getElementById("modal-overwrite-container");
        const overwriteDivider = document.getElementById("modal-overwrite-divider");
        const inputNewName = document.getElementById("modal-input-new-ws-name");

        if (!modal) return;

        const customWorkspaces = this.getCustomWorkspaces();
        const keys = Object.keys(customWorkspaces);

        if (selectOverwrite) {
            selectOverwrite.innerHTML = "";
            if (keys.length > 0) {
                if (overwriteContainer) overwriteContainer.style.display = "flex";
                if (overwriteDivider) overwriteDivider.style.display = "flex";

                const currentVal = document.getElementById("select-workspace")?.value;
                keys.forEach(id => {
                    const ws = customWorkspaces[id];
                    const opt = document.createElement("option");
                    opt.value = id;
                    opt.textContent = `Workspace: ${ws.name}`;
                    if (id === currentVal) opt.selected = true;
                    selectOverwrite.appendChild(opt);
                });
            } else {
                if (overwriteContainer) overwriteContainer.style.display = "none";
                if (overwriteDivider) overwriteDivider.style.display = "none";
            }
        }

        if (inputNewName) inputNewName.value = "";
        modal.style.display = "flex";
        if (inputNewName) inputNewName.focus();
    }

    closeSaveWorkspaceModal() {
        const modal = document.getElementById("save-workspace-modal");
        if (modal) modal.style.display = "none";
    }

    promptSaveWorkspace() {
        this.openSaveWorkspaceModal();
    }

    saveCustomWorkspace(name, wsId) {
        if (!name || !wsId) return;
        const customWorkspaces = this.getCustomWorkspaces();
        const capturedState = this.captureCurrentState();

        customWorkspaces[wsId] = {
            id: wsId,
            name: name,
            created: customWorkspaces[wsId]?.created || Date.now(),
            updated: Date.now(),
            ...capturedState
        };

        this.saveCustomWorkspacesDict(customWorkspaces);
        this.updateWorkspaceSelectUI();

        const selectWorkspace = document.getElementById("select-workspace");
        if (selectWorkspace) {
            selectWorkspace.value = wsId;
        }
        localStorage.setItem("capiau_active_workspace", wsId);
        this.updateWorkspaceSelectUI();

        if (window.showToast) {
            window.showToast(`Workspace "${name}" salva com sucesso!`, "success");
        } else {
            alert(`Workspace "${name}" salva com sucesso!`);
        }
    }

    async renameCustomWorkspace(wsId, anchorEl = null) {
        const customWorkspaces = this.getCustomWorkspaces();
        if (!customWorkspaces[wsId]) return;

        const oldName = customWorkspaces[wsId].name;
        const newName = await (window.showPromptDialog || showPromptDialog)({
            targetEl: anchorEl || document.getElementById("select-workspace"),
            title: "Renomear Workspace",
            message: "Digite o novo nome para esta workspace customizada:",
            defaultValue: oldName,
            confirmText: "Renomear"
        });
        if (newName && newName.trim() && newName.trim() !== oldName) {
            customWorkspaces[wsId].name = newName.trim();
            customWorkspaces[wsId].updated = Date.now();
            this.saveCustomWorkspacesDict(customWorkspaces);
            this.updateWorkspaceSelectUI();

            const selectWorkspace = document.getElementById("select-workspace");
            if (selectWorkspace) {
                selectWorkspace.value = wsId;
            }
            if (window.showToast) {
                window.showToast(`Workspace renomeada para "${newName.trim()}"!`, "success", anchorEl);
            }
        }
    }

    async deleteCustomWorkspace(wsId, anchorEl = null) {
        const customWorkspaces = this.getCustomWorkspaces();
        if (!customWorkspaces[wsId]) return;

        const name = customWorkspaces[wsId].name;
        const ok = await (window.showConfirmModal || showConfirmModal)({
            target: anchorEl || document.getElementById("select-workspace"),
            title: "Excluir Workspace",
            message: `Deseja realmente excluir a workspace customizada "${name}"?`,
            confirmText: "Excluir Workspace",
            danger: true
        });
        if (ok) {
            delete customWorkspaces[wsId];
            this.saveCustomWorkspacesDict(customWorkspaces);
            this.applyWorkspace("default");

            if (window.showToast) {
                window.showToast(`Workspace "${name}" excluída.`, "success", anchorEl);
            }
        }
    }

    applyWorkspace(ws) {
        console.log(`[WorkspaceManager] Aplicando Workspace Preset: ${ws}`);

        const customWorkspaces = this.getCustomWorkspaces();
        const customConfig = customWorkspaces[ws];

        if (customConfig) {
            // Preset Customizado
            const wantMonitorsLayout = customConfig.monitorsLayout || (customConfig.isStudio ? "stacked" : "side-by-side");
            const wantTimelinePosition = customConfig.timelinePosition || (customConfig.isStudio ? "bottom-full" : "center");
            this.setMonitorsLayout(wantMonitorsLayout, true);

            // Workspace salvo antes da F2c parte 2 (timeline "bottom-*" sem faixa) vira a faixa de baixo.
            const saved = convertTimelinePosition(wantTimelinePosition, customConfig.bands, customConfig.bandCorners);
            const stacks = Array.isArray(customConfig.columnStacks) ? customConfig.columnStacks : [];
            if (customConfig.columnOrder && Array.isArray(customConfig.columnOrder) && customConfig.columnOrder.length > 0) {
                this.setColumnLayout(customConfig.columnOrder, stacks, saved.bands, saved.bandCorners);
            } else {
                this.setColumnLayout(this.columnOrder, stacks, saved.bands, saved.bandCorners);
            }

            // Restaura dimensões gravadas nos Splitters
            if (customConfig.splitters) {
                for (const key in customConfig.splitters) {
                    const val = customConfig.splitters[key];
                    if (val !== null && val !== undefined) {
                        localStorage.setItem(key, val);
                    }
                }
            }

            // Aplica dimensões inline e flex
            const sidebarLeft = document.getElementById("sidebar-left");
            const sidebarRight = document.getElementById("sidebar-right");
            const timelinePanel = document.getElementById("timeline-panel");
            const sourcePanel = document.getElementById("source-player-panel");

            if (sidebarLeft && customConfig.splitters["layout-dim-splitter-sidebar-left"]) {
                const val = customConfig.splitters["layout-dim-splitter-sidebar-left"];
                const valStr = typeof val === "number" ? `${val}px` : String(val);
                sidebarLeft.style.width = valStr;
                sidebarLeft.style.flex = `0 0 ${valStr}`;
            }
            if (sidebarRight && customConfig.splitters["layout-dim-splitter-sidebar-right"]) {
                const val = customConfig.splitters["layout-dim-splitter-sidebar-right"];
                const valStr = typeof val === "number" ? `${val}px` : String(val);
                sidebarRight.style.width = valStr;
                sidebarRight.style.flex = `0 0 ${valStr}`;
            }
            const customTimelineH = customConfig.splitters && (customConfig.splitters["layout-dim-splitter-timeline"] || customConfig.splitters["layout-dim-splitter-studio-timeline"]);
            if (timelinePanel && customTimelineH) {
                const valStr = typeof customTimelineH === "number" ? `${customTimelineH}px` : String(customTimelineH);
                timelinePanel.style.height = valStr;
                timelinePanel.style.flex = `0 0 ${valStr}`;
                const parsedVal = parseInt(customTimelineH);
                if (!isNaN(parsedVal)) {
                    try {
                        localStorage.setItem("layout-dim-splitter-timeline", parsedVal);
                        localStorage.setItem("layout-dim-splitter-studio-timeline", parsedVal);
                    } catch (e) {}
                }
            }
            if (sourcePanel && customConfig.splitters["layout-dim-splitter-players"]) {
                const val = customConfig.splitters["layout-dim-splitter-players"];
                const valStr = typeof val === "number" ? `${val}%` : String(val);
                sourcePanel.style.flex = `0 0 ${valStr}`;
            }
            const timelineHeadersSidebar = document.getElementById("timeline-headers-sidebar");
            if (timelineHeadersSidebar && customConfig.splitters["layout-dim-splitter-timeline-headers"]) {
                const val = customConfig.splitters["layout-dim-splitter-timeline-headers"];
                const valStr = typeof val === "number" ? `${val}px` : String(val);
                timelineHeadersSidebar.style.width = valStr;
                timelineHeadersSidebar.style.flex = `0 0 ${valStr}`;
            }

            // Re-inicializa divisores para escutar os tamanhos atualizados
            this.reinitSplitters();

            // Restaura colapso/expansão de painéis
            if (customConfig.collapsed) {
                const c = customConfig.collapsed;

                const toggleLeft = document.getElementById("toggle-left");
                const reopenLeft = document.getElementById("reopen-left");
                if (sidebarLeft && reopenLeft) {
                    const isCollapsed = this.isPanelCollapsed("sidebar-left");
                    if (c.sidebarLeft && !isCollapsed) {
                        if (toggleLeft) toggleLeft.click(); else sidebarLeft.classList.add("collapsed");
                    } else if (!c.sidebarLeft && isCollapsed) {
                        if (reopenLeft) reopenLeft.click(); else sidebarLeft.classList.remove("collapsed");
                    }
                }

                const inspectorPanel = document.getElementById("inspector-panel");
                const toggleInspector = document.getElementById("toggle-inspector");
                const reopenInspector = document.getElementById("reopen-inspector");
                if (inspectorPanel && reopenInspector) {
                    const isCollapsed = this.isPanelCollapsed("inspector-panel");
                    if (c.inspectorPanel && !isCollapsed) {
                        if (toggleInspector) toggleInspector.click(); else inspectorPanel.classList.add("collapsed");
                    } else if (!c.inspectorPanel && isCollapsed) {
                        if (reopenInspector) reopenInspector.click(); else inspectorPanel.classList.remove("collapsed");
                    }
                }

                const toggleRight = document.getElementById("toggle-right");
                const reopenRight = document.getElementById("reopen-right");
                if (sidebarRight && reopenRight) {
                    const isCollapsed = this.isPanelCollapsed("sidebar-right");
                    if (c.sidebarRight && !isCollapsed) {
                        if (toggleRight) toggleRight.click(); else sidebarRight.classList.add("collapsed");
                    } else if (!c.sidebarRight && isCollapsed) {
                        if (reopenRight) reopenRight.click(); else sidebarRight.classList.remove("collapsed");
                    }
                }

                const toggleTimeline = document.getElementById("toggle-timeline");
                const reopenTimeline = document.getElementById("reopen-timeline");
                if (timelinePanel && reopenTimeline) {
                    const isCollapsed = timelinePanel.classList.contains("collapsed");
                    if (c.timelinePanel && !isCollapsed) {
                        if (toggleTimeline) toggleTimeline.click(); else timelinePanel.classList.add("collapsed");
                    } else if (!c.timelinePanel && isCollapsed) {
                        if (reopenTimeline) reopenTimeline.click(); else timelinePanel.classList.remove("collapsed");
                    }
                }

                const appContainer = document.querySelector(".app-container");
                const btnCollapseHeader = document.getElementById("btn-collapse-header");
                const headerRestoreTrigger = document.getElementById("header-restore-trigger");
                if (appContainer && headerRestoreTrigger) {
                    const isCollapsed = appContainer.classList.contains("header-collapsed");
                    if (c.header && !isCollapsed) {
                        if (btnCollapseHeader) btnCollapseHeader.click(); else appContainer.classList.add("header-collapsed");
                    } else if (!c.header && isCollapsed) {
                        if (headerRestoreTrigger) headerRestoreTrigger.click(); else appContainer.classList.remove("header-collapsed");
                    }
                }

                const timelineActions = document.getElementById("timeline-actions-sidebar");
                const btnToggleToolbar = document.getElementById("btn-toggle-toolbar");
                const reopenToolbar = document.getElementById("reopen-toolbar");
                if (timelineActions && reopenToolbar) {
                    const isCollapsed = timelineActions.classList.contains("collapsed");
                    if (c.timelineToolbar && !isCollapsed) {
                        if (btnToggleToolbar) btnToggleToolbar.click(); else timelineActions.classList.add("collapsed");
                    } else if (!c.timelineToolbar && isCollapsed) {
                        if (reopenToolbar) reopenToolbar.click(); else timelineActions.classList.remove("collapsed");
                    }
                }

                const timelineHeaders = document.getElementById("timeline-headers-sidebar");
                const btnToggleHeaders = document.getElementById("btn-toggle-headers");
                const reopenHeaders = document.getElementById("reopen-headers");
                if (timelineHeaders && reopenHeaders) {
                    const isCollapsed = timelineHeaders.classList.contains("collapsed");
                    if (c.timelineHeaders && !isCollapsed) {
                        if (btnToggleHeaders) btnToggleHeaders.click(); else timelineHeaders.classList.add("collapsed");
                    } else if (!c.timelineHeaders && isCollapsed) {
                        if (reopenHeaders) reopenHeaders.click(); else timelineHeaders.classList.remove("collapsed");
                    }
                }

                if (c.libraryFilters !== undefined) {
                    if (typeof window.setLibraryFiltersCollapsed === "function") {
                        window.setLibraryFiltersCollapsed(c.libraryFilters);
                    }
                }
                if (c.libraryHeader !== undefined) {
                    if (typeof window.toggleLibraryHeader === "function") {
                        window.toggleLibraryHeader(c.libraryHeader);
                    }
                }
            }

            // Restaura maximizações
            if (customConfig.maximized) {
                const m = customConfig.maximized;
                const btnExpandSource = document.getElementById("btn-expand-source");
                if (sourcePanel && btnExpandSource) {
                    const isMax = sourcePanel.classList.contains("maximized");
                    if (m.sourcePlayer !== isMax) btnExpandSource.click();
                }

                const btnExpandProgram = document.getElementById("btn-expand-program");
                const programPanel = document.getElementById("program-player-panel");
                if (programPanel && btnExpandProgram) {
                    const isMax = programPanel.classList.contains("maximized");
                    if (m.programPlayer !== isMax) btnExpandProgram.click();
                }

                const btnMaxRight = document.getElementById("btn-maximize-right");
                if (sidebarRight && btnMaxRight) {
                    const isMax = sidebarRight.classList.contains("sidebar-maximized");
                    if (m.sidebarRight !== isMax) btnMaxRight.click();
                }
            }

            // Restaura abas ativas
            if (customConfig.tabs) {
                if (customConfig.tabs.activeLeftTab) {
                    const btnLeft = document.querySelector(`.sidebar-left .tab-btn[data-tab="${customConfig.tabs.activeLeftTab}"]`);
                    if (btnLeft) btnLeft.click();
                }
                if (customConfig.tabs.activeRightTab) {
                    const btnRight = document.querySelector(`#right-tabs .tab-btn[data-right-tab="${customConfig.tabs.activeRightTab}"]`);
                    if (btnRight) btnRight.click();
                }
            }

            // Restaura estado e alturas das pistas da timeline
            if (customConfig.timelineData && window.TIMELINE_STATE) {
                const td = customConfig.timelineData;
                const ts = window.TIMELINE_STATE;

                if (td.zoom !== undefined) ts.zoom = td.zoom;
                if (td.previewZoom !== undefined) {
                    ts.previewZoom = td.previewZoom;
                    ts.previewPanX = td.previewPanX || 0;
                    ts.previewPanY = td.previewPanY || 0;
                    const pZoomSelect = document.getElementById("program-preview-zoom");
                    if (pZoomSelect) pZoomSelect.value = String(td.previewZoom);
                }
                if (td.trackHeightScale !== undefined) {
                    ts.setTrackHeightScale(td.trackHeightScale);
                }
                if (td.hoverPreviewEnabled !== undefined) {
                    ts.toggleHoverPreview(td.hoverPreviewEnabled);
                    const chkHover = document.getElementById("chk-timeline-hover-preview");
                    if (chkHover) chkHover.checked = !!td.hoverPreviewEnabled;
                }
                if (td.followPlayhead !== undefined) {
                    ts.toggleFollowPlayhead(td.followPlayhead);
                    const chkFollow = document.getElementById("chk-timeline-follow-playhead");
                    if (chkFollow) chkFollow.checked = !!td.followPlayhead;
                    if (window.timelineInteraction && typeof window.timelineInteraction.updateFollowPlayheadButton === "function") {
                        window.timelineInteraction.updateFollowPlayheadButton();
                    }
                }
                if (td.selectionFollowsPlayhead !== undefined) {
                    ts.toggleSelectionFollowsPlayhead(td.selectionFollowsPlayhead);
                    if (window.timelineInteraction && typeof window.timelineInteraction.updateFollowButton === "function") {
                        window.timelineInteraction.updateFollowButton();
                    }
                }
                if (td.autoTransformOverlay !== undefined) {
                    ts.toggleAutoTransformOverlay(td.autoTransformOverlay);
                }
                if (td.followPlayheadMode !== undefined) {
                    ts.setFollowPlayheadMode(td.followPlayheadMode);
                    const selMode = document.getElementById("select-timeline-scroll-mode");
                    if (selMode) selMode.value = td.followPlayheadMode;
                }
                if (td.smoothScrollAnchor !== undefined) {
                    ts.setSmoothScrollAnchor(td.smoothScrollAnchor);
                    const sAnchor = document.getElementById("slider-timeline-smooth-anchor");
                    const lAnchor = document.getElementById("label-smooth-anchor-pct");
                    if (sAnchor) sAnchor.value = Math.round(td.smoothScrollAnchor * 100);
                    if (lAnchor) lAnchor.textContent = `${Math.round(td.smoothScrollAnchor * 100)}%`;
                }
                if (td.thumbnailMode !== undefined) {
                    ts.setGlobalThumbnailMode(td.thumbnailMode);
                    const selDensity = document.getElementById("select-timeline-thumbs-density");
                    if (selDensity) selDensity.value = ts.thumbnailMode;
                } else if (td.globalThumbnailsInterval !== undefined) {
                    ts.setGlobalThumbnailsInterval(td.globalThumbnailsInterval);
                    const selDensity = document.getElementById("select-timeline-thumbs-density");
                    if (selDensity) selDensity.value = ts.thumbnailMode;
                }
                if (td.muteHiddenTracksPlayback !== undefined) {
                    ts.setMuteHiddenTracksPlayback(td.muteHiddenTracksPlayback);
                    const chkMute = document.getElementById("chk-timeline-mute-hidden");
                    if (chkMute) chkMute.checked = !!td.muteHiddenTracksPlayback;
                }
                if (td.toolbarIsTop !== undefined) {
                    localStorage.setItem("capiau_timeline_toolbar_top", String(td.toolbarIsTop));
                    const chkTop = document.getElementById("chk-timeline-toolbar-top");
                    if (chkTop) chkTop.checked = td.toolbarIsTop;
                    if (typeof window.setTimelineToolbarPosition === "function") {
                        window.setTimelineToolbarPosition(td.toolbarIsTop);
                    }
                }
                if (td.toolbarCols !== undefined) {
                    const timelineActions = document.getElementById("timeline-actions-sidebar");
                    if (timelineActions) {
                        timelineActions.classList.remove("cols-1", "cols-2");
                        timelineActions.classList.add(td.toolbarCols);
                    }
                }
                if (Array.isArray(td.tracks) && Array.isArray(ts.tracks)) {
                    td.tracks.forEach(savedTrack => {
                        const track = ts.tracks.find(t => String(t.id) === String(savedTrack.id));
                        if (track) {
                            if (savedTrack.heightPx !== undefined) track.heightPx = savedTrack.heightPx;
                            if (savedTrack.hidden !== undefined) track.hidden = savedTrack.hidden;
                        }
                    });
                    if (typeof STATE !== "undefined") {
                        STATE.emit("timelineTracksChanged", ts.tracks);
                    }
                }
            }

            // Restaura customizações de abas (ordem e visibilidade)
            if (customConfig.tabsCustomization) {
                const tc = customConfig.tabsCustomization;
                if (tc.leftOrder) localStorage.setItem("left-tabs-order", tc.leftOrder);
                if (tc.leftVisibility) localStorage.setItem("left-tabs-visibility", tc.leftVisibility);
                if (tc.rightOrder) localStorage.setItem("right-tabs-order", tc.rightOrder);
                if (tc.rightVisibility) localStorage.setItem("right-tabs-visibility", tc.rightVisibility);
                
                if (typeof window.initTabsCustomization === "function") {
                    window.initTabsCustomization();
                }
            }
        } else {
            // Presets Nativos / Estáticos
            const preset = this.workspacePresets[ws];
            if (preset) {
                this.setMonitorsLayout(preset.monitors, true);
                this.setColumnLayout(preset.columns, [], { top: [], bottom: [] }, {});
                this.setTimelinePosition(preset.timeline);
            }

            if (ws === "montagem") {
                const left = document.getElementById("sidebar-left");
                if (this.isPanelCollapsed("sidebar-left") || (left && left.classList.contains("collapsed"))) {
                    if (typeof window.expandLeftPanel === "function") window.expandLeftPanel();
                    else this.setPanelCollapsed("sidebar-left", false);
                }
                const right = document.getElementById("sidebar-right");
                if (this.isPanelCollapsed("sidebar-right") || (right && right.classList.contains("collapsed"))) {
                    if (typeof window.expandRightPanel === "function") window.expandRightPanel();
                    else this.setPanelCollapsed("sidebar-right", false);
                }
                const timeline = document.getElementById("timeline-panel");
                if (timeline && timeline.classList.contains("collapsed")) {
                    const reopen = document.getElementById("reopen-timeline");
                    if (reopen) reopen.click();
                }
                this.reinitSplitters();
            }
            else if (ws === "default") {
                const left = document.getElementById("sidebar-left");
                const right = document.getElementById("sidebar-right");
                if (this.isPanelCollapsed("sidebar-left") || (left && left.classList.contains("collapsed"))) {
                    if (typeof window.expandLeftPanel === "function") window.expandLeftPanel();
                    else this.setPanelCollapsed("sidebar-left", false);
                }
                if (this.isPanelCollapsed("sidebar-right") || (right && right.classList.contains("collapsed"))) {
                    if (typeof window.expandRightPanel === "function") window.expandRightPanel();
                    else this.setPanelCollapsed("sidebar-right", false);
                }
                
                const sourcePanel = document.getElementById("source-player-panel");
                if (sourcePanel && sourcePanel.classList.contains("maximized")) {
                    document.getElementById("btn-expand-source")?.click();
                }
                const programPanel = document.getElementById("program-player-panel");
                if (programPanel && programPanel.classList.contains("maximized")) {
                    document.getElementById("btn-expand-program")?.click();
                }
                this.reinitSplitters();
            } 
            else if (ws === "inspector-right") {
                const left = document.getElementById("sidebar-left");
                const right = document.getElementById("sidebar-right");
                if (this.isPanelCollapsed("sidebar-left") || (left && left.classList.contains("collapsed"))) {
                    if (typeof window.expandLeftPanel === "function") window.expandLeftPanel();
                    else this.setPanelCollapsed("sidebar-left", false);
                }
                if (this.isPanelCollapsed("sidebar-right") || (right && right.classList.contains("collapsed"))) {
                    if (typeof window.expandRightPanel === "function") window.expandRightPanel();
                    else this.setPanelCollapsed("sidebar-right", false);
                }
                this.reinitSplitters();
            }
            else if (ws === "decupagem") {
                const sourcePanel = document.getElementById("source-player-panel");
                if (sourcePanel && !sourcePanel.classList.contains("maximized")) {
                    document.getElementById("btn-expand-source")?.click();
                }
                const left = document.getElementById("sidebar-left");
                if (this.isPanelCollapsed("sidebar-left") || (left && left.classList.contains("collapsed"))) {
                    if (typeof window.expandLeftPanel === "function") window.expandLeftPanel();
                    else this.setPanelCollapsed("sidebar-left", false);
                }
                const right = document.getElementById("sidebar-right");
                if (this.isPanelCollapsed("sidebar-right") || (right && right.classList.contains("collapsed"))) {
                    if (typeof window.expandRightPanel === "function") window.expandRightPanel();
                    else this.setPanelCollapsed("sidebar-right", false);
                }
                this.reinitSplitters();
            }
            else if (ws === "multitela") {
                alert("Workspace Multi-Tela: O sistema irá destacar a Linha do Tempo e o Player de Programa. Por favor, confirme a abertura das novas janelas e arraste-as para o segundo monitor físico.");
                setTimeout(() => this.togglePopout("timeline-panel"), 100);
                setTimeout(() => this.togglePopout("program-player-panel"), 500);
            }
        }

        // P14: menu de cada aba vem do workspace (os prontos: todas no menu de origem). Na abertura
        // da página (antes do histórico começar) fica o que o usuário deixou, não o do workspace.
        if (this._layoutHistoryReady) {
            window.tabPanels?.applyStrips?.(customConfig?.tabsCustomization?.tabStrips || {});
        }

        // Armazena a workspace ativa e atualiza a UI
        localStorage.setItem("capiau_active_workspace", ws);
        this.updateWorkspaceSelectUI();

        // Notifica todas as janelas destacadas sobre a mudança de workspace
        try {
            this.channel.postMessage({
                type: "WORKSPACE_CHANGED",
                workspace: ws,
                columnOrder: [...this.columnOrder],
                timelinePosition: this.timelinePosition,
                monitorsLayout: this.monitorsLayout,
                isStudio: document.body.classList.contains("studio"),
                timestamp: Date.now()
            });
        } catch (e) {}

        setTimeout(() => window.dispatchEvent(new Event("resize")), 30);
    }

    togglePopout(panelId, options = {}) {
        // Painel numa janela com vários painéis: sai só ele; a janela continua com os outros.
        if (this.getGroupPanels().includes(panelId)) {
            this.removeFromGroup(panelId);
            return;
        }
        const win = window.popoutWindows[panelId];
        const isPoppedWindowOpen = win && !win.closed;
        const localPanel = this.poppedElements[panelId] || document.getElementById(panelId);
        const isDetached = localPanel && (localPanel.ownerDocument !== document || !document.body.contains(localPanel));

        if (isPoppedWindowOpen || isDetached) {
            // Se já está aberto ou destacado externamente, fecha o popout e restaura no editor principal
            if (win) {
                try {
                    win.close();
                } catch (e) {}
            }
            this.restorePanel(panelId);
            return;
        }

        // Painel empilhado sai da pilha antes de ir para a janela nova.
        this.detachFromStack(panelId);
        // Destacar é gesto do usuário: a janela nova abre o painel (barra fina), mesmo que ele estivesse na barra ou na linha.
        (this._openOnAttach ||= new Set()).add(panelId);

        const winName = getPopoutWindowName(panelId);
        // window.open pelo nome pode navegar uma janela ainda aberta (editor recarregado): o aviso
        // de "fechei" da página antiga não pode desfazer esta abertura.
        this.suppressCloseMessages([panelId]);
        
        // Lê dimensões e coordenadas salvas no localStorage
        let width = panelId.includes("player") ? 640 : 800;
        let height = panelId.includes("player") ? 480 : 600;
        let left = null;
        let top = null;
        
        try {
            const rawBounds = localStorage.getItem(`capiau_popout_bounds_${panelId}`);
            if (rawBounds) {
                const b = JSON.parse(rawBounds);
                if (b && typeof b === "object") {
                    const w = b.outerWidth || b.width;
                    const h = b.outerHeight || b.height;
                    if (w > 150 && h > 150) {
                        width = w;
                        height = h;
                    }
                    const x = b.screenX !== undefined ? b.screenX : b.left;
                    const y = b.screenY !== undefined ? b.screenY : b.top;
                    if (x !== undefined && y !== undefined && !isNaN(x) && !isNaN(y)) {
                        left = x;
                        top = y;
                    }
                }
            }
        } catch (e) {
            console.warn("[WorkspaceManager] Erro ao ler bounds salvos:", e);
        }
        
        let features = `width=${width},height=${height},menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes`;
        if (left !== null && top !== null) {
            features += `,left=${left},top=${top},screenX=${left},screenY=${top}`;
        }
        
        const popup = window.open(
            `panel.html?panel=${panelId}`,
            winName,
            features
        );
        
        if (popup) {
            window.popoutWindows[panelId] = popup;
            localStorage.setItem(`capiau_popout_active_${panelId}`, "true");

            // Monitoramento de segurança caso o popout seja fechado sem disparo de eventos
            const checkClosedTimer = setInterval(() => {
                if (popup.closed) {
                    clearInterval(checkClosedTimer);
                    if (window.popoutWindows[panelId]) {
                        this.restorePanel(panelId);
                    }
                }
            }, 500);
        } else {
            // quiet: a restauração ao iniciar (sem clique) trata o bloqueio com o aviso "Restaurar janelas".
            if (!options.quiet) alert("Bloqueador de popups detectado! Por favor, autorize popups para este site para poder destacar painéis em outros monitores.");
        }
    }

    /** Tamanho salvo da janela destacada do painel (ou o padrão). */
    readPopoutSize(panelId) {
        let width = panelId.includes("player") ? 640 : 800;
        let height = panelId.includes("player") ? 480 : 600;
        try {
            const b = JSON.parse(localStorage.getItem(`capiau_popout_bounds_${panelId}`) || "null");
            const w = b && (b.outerWidth || b.width);
            const h = b && (b.outerHeight || b.height);
            if (w > 150 && h > 150) { width = w; height = h; }
        } catch (e) {}
        return { width, height };
    }

    /**
     * F3: abre a janela destacada durante o arrasto, na posição do cursor e ainda sem o painel.
     * Precisa ser chamada enquanto o gesto do usuário vale (~5 s após pressionar o mouse).
     * Retorna a janela ou null se o navegador bloquear.
     */
    openLivePopout(panelId, left, top) {
        const { width, height } = this.readPopoutSize(panelId);
        const features = `popup=yes,width=${width},height=${height},left=${Math.round(left)},top=${Math.round(top)},menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes`;
        this._deferredPopouts.set(panelId, true);
        const popup = window.open(`panel.html?panel=${panelId}&dock=live`, getPopoutWindowName(panelId), features);
        if (!popup) {
            this._deferredPopouts.delete(panelId);
            return null;
        }
        window.popoutWindows[panelId] = popup;
        return popup;
    }

    /** F3: o mouse foi solto fora do editor — o painel entra na janela que acompanhou o cursor. */
    commitLivePopout(panelId, popup) {
        this.detachFromStack(panelId);
        (this._openOnAttach ||= new Set()).add(panelId);
        localStorage.setItem(`capiau_popout_active_${panelId}`, "true");
        const pending = this._deferredPopouts.get(panelId);
        this._deferredPopouts.delete(panelId);
        // Se a janela já carregou, anexa agora; senão os retries do panel.html anexam ao carregar.
        if (pending && pending !== true && !pending.closed) this.attachPanelToPopout(panelId, pending);
        const timer = setInterval(() => {
            if (!popup.closed) return;
            clearInterval(timer);
            if (window.popoutWindows[panelId] === popup) this.restorePanel(panelId);
        }, 500);
    }

    /** F3: o cursor voltou para dentro do editor antes de soltar — fecha a janela prévia. */
    cancelLivePopout(panelId, popup) {
        this._deferredPopouts.delete(panelId);
        if (window.popoutWindows[panelId] === popup) delete window.popoutWindows[panelId];
        try { popup.close(); } catch (e) {}
    }

    /**
     * F4: uma janela destacada troca de modo navegando para outro panel.html (simples ↔ dupla).
     * O beforeunload dela avisa "fechou"; durante a troca esse aviso não pode restaurar nada.
     */
    suppressCloseMessages(panels) {
        const prev = this._suppressedClose && Date.now() < this._suppressedClose.until ? this._suppressedClose.panels : [];
        this._suppressedClose = { panels: new Set([...prev, ...panels]), until: Date.now() + 4000 };
    }

    isCloseMessageSuppressed(panels) {
        const s = this._suppressedClose;
        return !!s && Date.now() < s.until && panels.filter(Boolean).every(id => s.panels.has(id));
    }

    /**
     * Aviso de "fechei" atrasado: os painéis já vivem numa janela aberta com outro nome
     * (ex.: a janela simples fechou durante a troca para um grupo). Nada a restaurar.
     */
    isStaleCloseMessage(panels, windowName) {
        if (!windowName) return false;
        return panels.filter(Boolean).every(id => {
            const w = window.popoutWindows[id];
            try { return !!w && !w.closed && w.name !== windowName; } catch (e) { return false; }
        });
    }

    watchWindowClosed(win, onClosed) {
        const timer = setInterval(() => {
            if (!win.closed) return;
            clearInterval(timer);
            onClosed();
        }, 500);
    }

    /**
     * F4: junta panelId à janela destacada de targetPanel, que vira a Janela Dupla sem abrir janela
     * nova (sem depender do gesto do usuário). side: "left" | "right" | "top" | "bottom".
     * Retorna false se não for possível (já existe Janela Dupla, janela fechada, painel inválido).
     */
    joinIntoPopout(targetPanel, panelId, side) {
        const win = window.popoutWindows[targetPanel];
        const dual = window.popoutWindows["dual-sidebar"];
        if (!win || win.closed || (dual && !dual.closed) || targetPanel === panelId) return false;

        // O painel arrastado sai de onde estiver (outra janela destacada ou pilha).
        const own = window.popoutWindows[panelId];
        if (own && !own.closed) this.togglePopout(panelId);
        this.detachFromStack(panelId);

        // Traz o painel da janela de volta antes de ela recarregar (o documento antigo será descartado).
        this.suppressCloseMessages([targetPanel]);
        delete window.popoutWindows[targetPanel];
        this.restorePanel(targetPanel);

        const order = side === "left" || side === "top" ? [panelId, targetPanel] : [targetPanel, panelId];
        const layout = side === "top" || side === "bottom" ? "stacked" : "side-by-side";
        order.forEach(id => {
            window.popoutWindows[id] = win;
            localStorage.setItem(`capiau_popout_active_${id}`, "true");
        });
        window.popoutWindows["dual-sidebar"] = win;
        localStorage.setItem("capiau_dual_popout_active", "true");
        localStorage.setItem("capiau_dual_popout_panels", order.join(","));
        localStorage.setItem("capiau_dual_popout_layout", layout);
        try {
            if (layout === "side-by-side") win.resizeTo(Math.min(screen.availWidth, Math.max(win.outerWidth, 1000)), win.outerHeight);
            else win.resizeTo(win.outerWidth, Math.min(screen.availHeight, Math.max(win.outerHeight, 880)));
        } catch (e) {}
        win.location.href = `panel.html?panels=${order.join(",")}&layout=${layout}&dock=keep`;
        this.watchWindowClosed(win, () => {
            if (window.popoutWindows["dual-sidebar"] === win) this.restoreDualPopout(order[0], order[1]);
        });
        return true;
    }

    /**
     * F4: tira panelId da Janela Dupla. Ele volta ao editor; o outro painel continua sozinho
     * na mesma janela (que recarrega no modo simples).
     */
    splitFromDual(panelId) {
        const win = window.popoutWindows["dual-sidebar"];
        const panels = (localStorage.getItem("capiau_dual_popout_panels") || "").split(",").filter(Boolean);
        if (!win || win.closed || !panels.includes(panelId)) return false;
        const other = panels.find(id => id !== panelId);

        this.suppressCloseMessages(panels);
        delete window.popoutWindows["dual-sidebar"];
        localStorage.removeItem("capiau_dual_popout_active");
        localStorage.removeItem("capiau_dual_popout_panels");
        panels.forEach(id => {
            delete window.popoutWindows[id];
            this.restorePanel(id);
        });
        this.rebindMainSidebarToggles();
        this.updateAllPanelsDockDirection();
        this.reinitSplitters();

        window.popoutWindows[other] = win;
        localStorage.setItem(`capiau_popout_active_${other}`, "true");
        win.location.href = `panel.html?panel=${other}&dock=keep`;
        this.watchWindowClosed(win, () => {
            if (window.popoutWindows[other] === win) this.restorePanel(other);
        });
        setTimeout(() => window.dispatchEvent(new Event("resize")), 40);
        return true;
    }

    // ── F4b: janela com 2 a 4 painéis (panel-group.html) ────────────────────

    /** Painéis na janela de grupo aberta (vazio se não houver). */
    getGroupPanels() {
        const win = window.popoutWindows?.["group"];
        if (!win || win.closed) return [];
        return (localStorage.getItem("capiau_group_popout_panels") || "").split(",").filter(Boolean);
    }

    setGroupState(win, panels, arrangement) {
        window.popoutWindows["group"] = win;
        panels.forEach(id => {
            window.popoutWindows[id] = win;
            localStorage.setItem(`capiau_popout_active_${id}`, "true");
        });
        localStorage.setItem("capiau_group_popout_active", "true");
        localStorage.setItem("capiau_group_popout_panels", panels.join(","));
        localStorage.setItem("capiau_group_popout_arrangement", arrangement);
        this.watchWindowClosed(win, () => {
            if (window.popoutWindows["group"] === win) this.restoreGroupPopout();
        });
    }

    clearGroupState(panels) {
        delete window.popoutWindows["group"];
        localStorage.removeItem("capiau_group_popout_active");
        localStorage.removeItem("capiau_group_popout_panels");
        panels.forEach(id => delete window.popoutWindows[id]);
    }

    /** Chamado pelo panel-group.html ao carregar: move cada painel para o seu espaço. */
    registerGroupPopout(panels, win, arrangement) {
        if (!win || win.closed || window.popoutWindows["group"] !== win) return;
        panels.forEach(id => {
            const slot = win.document.querySelector(`[data-group-slot="${id}"]`);
            const el = this.poppedElements[id] || document.getElementById(id);
            if (!slot || (el && el.parentNode === slot)) return;
            this.attachPanelToPopout(id, win, slot);
        });
        if (arrangement) localStorage.setItem("capiau_group_popout_arrangement", arrangement);
    }

    /** Disposição escolhida na barra da janela de grupo (entra no histórico de layout). */
    setGroupArrangement(arrangement, apply = false) {
        localStorage.setItem("capiau_group_popout_arrangement", arrangement);
        const win = window.popoutWindows["group"];
        if (apply && win && !win.closed) {
            try { win.document.querySelector(`.group-btn[data-arrangement="${arrangement}"]`)?.click(); } catch (e) {}
        }
        this.scheduleLayoutCommit();
    }

    /** Nova ordem dos painéis na janela de grupo (mesmos painéis), sem recarregar a janela. */
    setGroupOrder(order) {
        const win = window.popoutWindows["group"];
        const panels = this.getGroupPanels();
        if (!win || win.closed || [...order].sort().join() !== [...panels].sort().join()) return false;
        localStorage.setItem("capiau_group_popout_panels", order.join(","));
        try { win.capiauSetGroupOrder?.(order); } catch (e) {}
        this.refreshCollapseArrows();
        this.scheduleLayoutCommit();
        return true;
    }

    /** Troca dois painéis de lugar dentro da janela de grupo (arrastar um sobre o outro). */
    swapGroupPanels(a, b) {
        const order = this.getGroupPanels();
        const i = order.indexOf(a), j = order.indexOf(b);
        if (i < 0 || j < 0 || i === j) return false;
        [order[i], order[j]] = [order[j], order[i]];
        return this.setGroupOrder(order);
    }

    /** Abre uma janela de grupo nova (desfazer, restaurar sessão). Precisa do gesto do usuário. */
    openGroupPopout(panels, arrangement = "row", options = {}) {
        panels.forEach(id => {
            const own = window.popoutWindows[id];
            if (own && !own.closed) this.togglePopout(id);
            this.detachFromStack(id);
        });
        let width = 1200, height = 800, left = null, top = null;
        try {
            const b = JSON.parse(localStorage.getItem("capiau_popout_bounds_group") || "null");
            if (b && b.outerWidth > 200) ({ outerWidth: width, outerHeight: height, screenX: left, screenY: top } = b);
        } catch (e) {}
        let features = `popup=yes,width=${width},height=${height},resizable=yes,scrollbars=yes`;
        if (left !== null && top !== null) features += `,left=${left},top=${top}`;
        // O nome pode achar uma janela de grupo ainda aberta (ex.: editor recarregado): ela é
        // navegada, e o aviso de "fechei" da página antiga não pode desfazer a restauração.
        this.suppressCloseMessages(panels);
        const win = window.open(`panel-group.html?group=${panels.join(",")}&arrangement=${arrangement}`, "CapIAu_Group_Window", features);
        if (!win) {
            if (!options.quiet) alert("Bloqueador de popups detectado! Por favor, autorize popups para este site para poder destacar painéis em outros monitores.");
            return null;
        }
        this.setGroupState(win, panels, arrangement);
        return win;
    }

    /**
     * Troca o conteúdo de uma janela destacada já aberta (simples, dupla ou grupo) para um grupo
     * com panels, navegando a própria janela: não abre outra nem depende do gesto do usuário.
     */
    convertWindowToGroup(win, panels, arrangement) {
        const inside = Object.keys(window.popoutWindows).filter(id => window.popoutWindows[id] === win && id !== "group" && id !== "dual-sidebar");
        this.suppressCloseMessages([...new Set([...inside, ...panels])]);
        if (window.popoutWindows["dual-sidebar"] === win) {
            delete window.popoutWindows["dual-sidebar"];
            localStorage.removeItem("capiau_dual_popout_active");
            localStorage.removeItem("capiau_dual_popout_panels");
        }
        if (window.popoutWindows["group"] === win) this.clearGroupState(inside);
        // Os painéis voltam ao editor antes de a janela recarregar (o documento antigo é descartado).
        inside.forEach(id => {
            delete window.popoutWindows[id];
            this.restorePanel(id);
        });
        panels.forEach(id => this.detachFromStack(id));
        this.setGroupState(win, panels, arrangement);
        win.location.href = `panel-group.html?group=${panels.join(",")}&arrangement=${arrangement}&dock=keep`;
    }

    /** Tira um painel da janela de grupo; com 1 restante ela vira janela simples. */
    removeFromGroup(panelId) {
        const win = window.popoutWindows["group"];
        const panels = this.getGroupPanels();
        if (!win || !panels.includes(panelId)) return false;
        const rest = panels.filter(id => id !== panelId);
        const arrangement = localStorage.getItem("capiau_group_popout_arrangement") || "row";
        if (rest.length >= 2) {
            this.convertWindowToGroup(win, rest, arrangement);
            return true;
        }
        this.suppressCloseMessages(panels);
        this.clearGroupState(panels);
        panels.forEach(id => this.restorePanel(id));
        const other = rest[0];
        window.popoutWindows[other] = win;
        localStorage.setItem(`capiau_popout_active_${other}`, "true");
        win.location.href = `panel.html?panel=${other}&dock=keep`;
        this.watchWindowClosed(win, () => {
            if (window.popoutWindows[other] === win) this.restorePanel(other);
        });
        return true;
    }

    /** Reacopla todos os painéis da janela de grupo e a fecha. */
    restoreGroupPopout() {
        const win = window.popoutWindows["group"];
        const panels = (localStorage.getItem("capiau_group_popout_panels") || "").split(",").filter(Boolean);
        this.suppressCloseMessages(panels);
        this.clearGroupState(panels);
        if (win && !win.closed) {
            try { win.close(); } catch (e) {}
        }
        panels.forEach(id => this.restorePanel(id));
        this.rebindMainSidebarToggles();
        this.updateAllPanelsDockDirection();
        this.reinitSplitters();
        setTimeout(() => window.dispatchEvent(new Event("resize")), 40);
    }

    /**
     * F4b: junta panelId à janela destacada win (simples, dupla ou grupo), no começo ("start") ou
     * no fim ("end"), com a disposição dada. Duas laterais sozinhas viram a Janela Dupla (F4a).
     */
    joinIntoWindow(win, panelId, position, arrangement) {
        if (!win || win.closed) return false;
        const inside = Object.keys(window.popoutWindows).filter(id => window.popoutWindows[id] === win && id !== "group" && id !== "dual-sidebar");
        const ordered = window.popoutWindows["group"] === win ? this.getGroupPanels()
            : window.popoutWindows["dual-sidebar"] === win ? (localStorage.getItem("capiau_dual_popout_panels") || "").split(",").filter(Boolean)
            : inside;
        if (ordered.includes(panelId) || ordered.length >= 4) return false;
        const group = window.popoutWindows["group"];
        if (group && !group.closed && group !== win) return false; // uma janela de grupo por vez

        // O painel arrastado sai de onde estiver.
        const own = window.popoutWindows[panelId];
        if (own && !own.closed && own !== win) {
            if (own === group) this.removeFromGroup(panelId);
            else if (own === window.popoutWindows["dual-sidebar"]) this.splitFromDual(panelId);
            else this.togglePopout(panelId);
        }
        this.detachFromStack(panelId);
        const panels = position === "start" ? [panelId, ...ordered] : [...ordered, panelId];
        this.convertWindowToGroup(win, panels, arrangement);
        return true;
    }

    registerPopout(panelId, win) {
        if (!win || win.closed) return;
        window.popoutWindows[panelId] = win;
        this.attachPanelToPopout(panelId, win);
    }

    openDualPopout(panelId1, panelId2, layout = "side-by-side", options = {}) {
        if (!panelId1 || !panelId2 || panelId1 === panelId2) {
            alert("Selecione dois menus laterais diferentes para destacar juntos.");
            return;
        }

        const dualWin = window.popoutWindows["dual-sidebar"];
        if (dualWin && !dualWin.closed) {
            dualWin.focus();
            return;
        }

        this.detachFromStack(panelId1);
        this.detachFromStack(panelId2);

        // Se algum dos painéis já estiver destacado individualmente, fecha e restaura antes
        if (window.popoutWindows[panelId1] && !window.popoutWindows[panelId1].closed && window.popoutWindows[panelId1] !== dualWin) {
            try { window.popoutWindows[panelId1].close(); } catch (e) {}
            this.restorePanel(panelId1);
        }
        if (window.popoutWindows[panelId2] && !window.popoutWindows[panelId2].closed && window.popoutWindows[panelId2] !== dualWin) {
            try { window.popoutWindows[panelId2].close(); } catch (e) {}
            this.restorePanel(panelId2);
        }

        // Lê bounds salvos no localStorage para janela dupla
        let width = layout === "stacked" ? 640 : 1020;
        let height = layout === "stacked" ? 920 : 760;
        let left = null;
        let top = null;

        try {
            const rawBounds = localStorage.getItem("capiau_popout_bounds_dual");
            if (rawBounds) {
                const b = JSON.parse(rawBounds);
                if (b && typeof b === "object") {
                    const w = b.outerWidth || b.width;
                    const h = b.outerHeight || b.height;
                    if (w > 200 && h > 200) {
                        width = w;
                        height = h;
                    }
                    const x = b.screenX !== undefined ? b.screenX : b.left;
                    const y = b.screenY !== undefined ? b.screenY : b.top;
                    if (x !== undefined && y !== undefined && !isNaN(x) && !isNaN(y)) {
                        left = x;
                        top = y;
                    }
                }
            }
        } catch (e) {
            console.warn("[WorkspaceManager] Erro ao ler bounds salvos para dual:", e);
        }

        let features = `width=${width},height=${height},menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes`;
        if (left !== null && top !== null) {
            features += `,left=${left},top=${top},screenX=${left},screenY=${top}`;
        }

        this.suppressCloseMessages([panelId1, panelId2]);
        const popup = window.open(
            `panel.html?panels=${panelId1},${panelId2}&layout=${layout}`,
            "CapIAu_DualSidebar_Window",
            features
        );

        if (popup) {
            window.popoutWindows[panelId1] = popup;
            window.popoutWindows[panelId2] = popup;
            window.popoutWindows["dual-sidebar"] = popup;
            localStorage.setItem(`capiau_popout_active_${panelId1}`, "true");
            localStorage.setItem(`capiau_popout_active_${panelId2}`, "true");
            localStorage.setItem("capiau_dual_popout_active", "true");
            localStorage.setItem("capiau_dual_popout_panels", `${panelId1},${panelId2}`);
            localStorage.setItem("capiau_dual_popout_layout", layout);

            // Monitoramento de segurança caso a janela seja fechada diretamente
            const checkClosedTimer = setInterval(() => {
                if (popup.closed) {
                    clearInterval(checkClosedTimer);
                    if (window.popoutWindows["dual-sidebar"] === popup) {
                        this.restoreDualPopout(panelId1, panelId2);
                    }
                }
            }, 500);
        } else {
            // quiet: a restauração ao iniciar (sem clique) trata o bloqueio com o aviso "Restaurar janelas".
            if (!options.quiet) alert("Bloqueador de popups detectado! Por favor, autorize popups para este site para poder destacar painéis em outros monitores.");
        }
    }

    registerDualPopout(panels, win, layout) {
        if (!win || win.closed || !Array.isArray(panels) || panels.length < 2) return;
        window.popoutWindows[panels[0]] = win;
        window.popoutWindows[panels[1]] = win;
        window.popoutWindows["dual-sidebar"] = win;
        this.attachDualPanelsToPopout(panels[0], panels[1], win, layout);
    }

    attachDualPanelsToPopout(panelId1, panelId2, win, layout) {
        if (!win || win.closed || !win.document) return;

        const p1 = document.getElementById(panelId1) || this.poppedElements[panelId1];
        const p2 = document.getElementById(panelId2) || this.poppedElements[panelId2];
        if (!p1 || !p2) {
            console.warn(`[WorkspaceManager] Painéis duplos '${panelId1}' e/ou '${panelId2}' não encontrados.`);
            return;
        }

        // Salva nós de origem no DOM principal
        if (p1.ownerDocument === document) {
            this.poppedElements[panelId1] = p1;
            this.originalParents[panelId1] = p1.parentNode;
            this.originalNextSiblings[panelId1] = p1.nextSibling;
        }
        if (p2.ownerDocument === document) {
            this.poppedElements[panelId2] = p2;
            this.originalParents[panelId2] = p2.parentNode;
            this.originalNextSiblings[panelId2] = p2.nextSibling;
        }

        const slot1 = win.document.getElementById("dual-slot-1");
        const slot2 = win.document.getElementById("dual-slot-2");
        if (slot1 && slot2) {
            slot1.innerHTML = "";
            p1.classList.remove("collapsed");
            p1.classList.remove("popped-out-hidden");
            const restoreMedia1 = preserveMediaAcrossDocuments(p1);
            win.document.adoptNode(p1);
            slot1.appendChild(p1);
            restoreMedia1();

            slot2.innerHTML = "";
            p2.classList.remove("collapsed");
            p2.classList.remove("popped-out-hidden");
            const restoreMedia2 = preserveMediaAcrossDocuments(p2);
            win.document.adoptNode(p2);
            slot2.appendChild(p2);
            restoreMedia2();

            // Esconde linhas restauradoras do editor principal para evitar falso estado recolhido
            const r1 = document.getElementById("reopen-left");
            const r2 = document.getElementById("reopen-inspector");
            const r3 = document.getElementById("reopen-right");
            [panelId1, panelId2].forEach(pid => {
                if (pid === "sidebar-left" && r1) r1.style.display = "none";
                if (pid === "inspector-panel" && r2) r2.style.display = "none";
                if (pid === "sidebar-right" && r3) r3.style.display = "none";
            });

            // Configura botões de popout e toggle nos cabeçalhos dos dois painéis
            [p1, p2].forEach((panelEl, idx) => {
                const currentId = idx === 0 ? panelId1 : panelId2;
                const popBtn = panelEl.querySelector('[id*="popout"]');
                if (popBtn) {
                    popBtn.setAttribute("data-orig-tooltip", popBtn.getAttribute("data-tooltip") || popBtn.title || DEFAULT_POPOUT_TITLES[currentId] || "Destacar");
                    popBtn.setAttribute("data-orig-html", popBtn.innerHTML);
                    popBtn.removeAttribute("title");
                    popBtn.setAttribute("data-tooltip", "Reanexar ao Editor Principal");
                    popBtn.innerHTML = '<i class="fa-solid fa-down-left-and-up-right-to-center"></i>';
                    popBtn.onclick = (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        this.restoreDualPopout(panelId1, panelId2);
                    };
                }

                // Clona o botão de recolher para desacoplar listeners do documento principal
                const oldToggleBtn = panelEl.querySelector('.btn-toggle-sidebar') || panelEl.querySelector('[id*="toggle-"]');
                if (oldToggleBtn) {
                    const toggleBtn = oldToggleBtn.cloneNode(true);
                    oldToggleBtn.parentNode.replaceChild(toggleBtn, oldToggleBtn);

                    if (idx === 0) {
                        panelEl.classList.remove("dock-right");
                        panelEl.classList.add("dock-left");
                        const isStacked = layout === "stacked";
                        toggleBtn.innerHTML = isStacked ? '<i class="fa-solid fa-chevron-up"></i>' : '<i class="fa-solid fa-chevron-left"></i>';
                        const tip = isStacked ? "Recolher Painel (Cima)" : "Recolher Painel (Esquerda)";
                        toggleBtn.removeAttribute("title");
                        toggleBtn.setAttribute("data-tooltip", tip);
                    } else {
                        panelEl.classList.remove("dock-left");
                        panelEl.classList.add("dock-right");
                        const isStacked = layout === "stacked";
                        toggleBtn.innerHTML = isStacked ? '<i class="fa-solid fa-chevron-down"></i>' : '<i class="fa-solid fa-chevron-right"></i>';
                        const tip = isStacked ? "Recolher Painel (Baixo)" : "Recolher Painel (Direita)";
                        toggleBtn.removeAttribute("title");
                        toggleBtn.setAttribute("data-tooltip", tip);
                    }

                    toggleBtn.addEventListener("click", (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        e.stopImmediatePropagation();
                        this.setPanelCollapsed(currentId, true);
                    });

                    // Duplo clique no espaço vazio do cabeçalho da sidebar na janela destacada recolhe o slot correspondente
                    const header = panelEl.querySelector(".sidebar-header");
                    if (header) {
                        header.addEventListener("dblclick", (e) => {
                            if (e.target.closest("button, input, select, option, label, a, .tab-btn, .media-tabs, .btn-icon, .btn-toggle-sidebar, #s3-status-indicator")) return;
                            e.preventDefault();
                            try {
                                const sel = win.getSelection ? win.getSelection() : window.getSelection();
                                sel?.removeAllRanges();
                            } catch (err) {}
                            if ((panelEl.id === "sidebar-left" || panelEl.querySelector("#library-main-view")) && (e.ctrlKey || e.metaKey)) {
                                e.stopPropagation();
                                if (typeof window.toggleLibraryHeader === "function") {
                                    window.toggleLibraryHeader(true);
                                }
                                return;
                            }
                            toggleBtn.click();
                        });
                    }
                }
            });
        }

        localStorage.setItem(`capiau_popout_active_${panelId1}`, "true");
        localStorage.setItem(`capiau_popout_active_${panelId2}`, "true");
        localStorage.setItem("capiau_dual_popout_active", "true");

        // Recolhido continua recolhido na janela (e a seta aponta para cima/baixo se empilhados).
        this.applyPanelCollapse(panelId1);
        this.applyPanelCollapse(panelId2);

        // Reorganiza os divisores e atualiza o layout do editor principal imediatamente
        this.reinitSplitters();
        setTimeout(() => window.dispatchEvent(new Event("resize")), 40);

        // Inicializa motor global de tooltips na janela destacada
        if (typeof window.initGlobalTooltips === "function") {
            window.initGlobalTooltips(win.document, win);
        }

        // Hooks específicos de cada painel
        [panelId1, panelId2].forEach(panelId => {
            if (panelId === "sidebar-left") {
                if (window.libraryScrollIndex) {
                    window.libraryScrollIndex.attachToWindow(win);
                } else if (window.libraryManager?.scrollIndexTracker) {
                    window.libraryManager.scrollIndexTracker.attachToWindow(win);
                }
                if (window.libraryInstance) {
                    window.libraryInstance.attachScrollListener(win.document.querySelector("#sidebar-left .sidebar-content.scrollable"));
                    const activeTab = win.document.querySelector("#sidebar-left .tab-content.active")?.id || "tab-media";
                    window.libraryInstance.restoreTabScrollPosition(activeTab, win.document.querySelector("#sidebar-left .sidebar-content.scrollable"));
                    if (typeof window.libraryInstance.onPopoutReady === "function") {
                        window.libraryInstance.onPopoutReady(win);
                    }
                }
                if (window.FaceManager && typeof window.FaceManager.onPopoutReady === "function") {
                    window.FaceManager.onPopoutReady(win);
                }
                if (window.panelsManager && typeof window.panelsManager.onLibraryPopoutReady === "function") {
                    window.panelsManager.onLibraryPopoutReady(win);
                }
                if (window.TITLES_TAB && typeof window.TITLES_TAB.onPopoutReady === "function") {
                    window.TITLES_TAB.onPopoutReady(win);
                }
            } else if (panelId === "inspector-panel") {
                if (window.timelineInteraction && typeof window.timelineInteraction.onInspectorPopoutReady === "function") {
                    window.timelineInteraction.onInspectorPopoutReady(win);
                }
            }
        });

        // Escuta atalhos de teclado no popout e redireciona para o player principal
        if (!win._hasWorkspaceKeyHandler) {
            win._hasWorkspaceKeyHandler = true;
            if (!window._galleryController && window.GalleryInteractionController) {
                window._galleryController = new window.GalleryInteractionController();
            }
            if (window._galleryController && typeof window._galleryController.attachToWindow === "function") {
                window._galleryController.attachToWindow(win);
            }
            win.addEventListener("keydown", (e) => {
                const activeTag = win.document.activeElement?.tagName?.toLowerCase();
                if (activeTag === "input" || activeTag === "textarea") return;
                
                if (window.isAnyModalOpen && window.isAnyModalOpen(win.document)) return;
                if (this.handleLayoutShortcut(e)) return;
                // Numpad (recolher/destacar painéis) vale também com o foco na janela destacada.
                if (this.handleWorkspaceShortcut(e)) return;
                if (window.FaceManager && window.FaceManager.inspectorCard) return;

                // Intercepta atalho de rotação de mídia sob o cursor (R / Shift+R) no popout
                if (window._galleryController && window._galleryController.activeItem && !e.ctrlKey && !e.metaKey &&
                    (e.code === "KeyR" || e.key === "r" || e.key === "R" || (window.KEYMAP_SERVICE?.matches(e, "tools.rotate_media")))) {
                    e.preventDefault();
                    e.stopPropagation();
                    const step = e.shiftKey ? -90 : 90;
                    window._galleryController.rotateActiveItem(step);
                    return;
                }

                if (window.player && typeof window.player.handleGlobalKeyboard === "function") {
                    window.player.handleGlobalKeyboard(e);
                }
            });
            win.addEventListener("keyup", (e) => {
                if (window.player && typeof window.player.handleGlobalKeyUp === "function") {
                    window.player.handleGlobalKeyUp(e);
                } else if (e.code === "KeyK" && window.player) {
                    window.player.isKeyKDown = false;
                }
            });
        }

        try {
            this.channel.postMessage({
                type: "DUAL_POPOUT_ACK",
                panels: [panelId1, panelId2]
            });
        } catch (e) {}
    }

    restoreDualPopout(panelId1, panelId2) {
        console.log(`[WorkspaceManager] Restaurando painéis duplos: ${panelId1} + ${panelId2}`);
        if (window._galleryController && typeof window._galleryController.hideShiftHud === "function") {
            window._galleryController.hideShiftHud();
        }
        const win = window.popoutWindows["dual-sidebar"] || window.popoutWindows[panelId1] || window.popoutWindows[panelId2];
        if (win && !win.closed) {
            try { win.close(); } catch (e) {}
        }
        delete window.popoutWindows["dual-sidebar"];
        localStorage.removeItem("capiau_dual_popout_active");
        localStorage.removeItem("capiau_dual_popout_panels");

        if (panelId1) {
            delete window.popoutWindows[panelId1];
            this.restorePanel(panelId1);
        }
        if (panelId2) {
            delete window.popoutWindows[panelId2];
            this.restorePanel(panelId2);
        }

        this.rebindMainSidebarToggles();
        this.updateAllPanelsDockDirection();
        this.reinitSplitters();
        setTimeout(() => window.dispatchEvent(new Event("resize")), 40);
        if (window.showToast) window.showToast("Menus laterais reanexados ao editor principal", "info");
    }

    /**
     * Seta de recolher dos painéis laterais depois de uma janela destacada: um botão limpo com um
     * comando só, a barra fina (aberta → barra → linha). Antes ficava o recolher antigo junto
     * (ou no lugar) e a seta pulava a barra direto para a linha.
     */
    rebindMainSidebarToggles() {
        const toggles = { "toggle-left": ["sidebar-left", "left"], "toggle-inspector": ["inspector-panel", "inspector"], "toggle-right": ["sidebar-right", "right"] };
        for (const [btnId, [panelId, side]] of Object.entries(toggles)) {
            const old = document.getElementById(btnId);
            if (!old) continue;
            const btn = old.cloneNode(true);   // sem os listeners acumulados
            old.replaceWith(btn);
            btn.onclick = (e) => {
                e.preventDefault();
                if (window.panelRail) window.panelRail.stepDown(panelId);
                else if (window.collapseSidebar) window.collapseSidebar(side);
            };
        }
    }

    handleMessage(e) {
        const data = e.data;
        if (!data || !data.type) return;
        
        if (data.type === "POPOUT_READY") {
            const panelId = data.panel;
            console.log(`[WorkspaceManager] Pop-out sinalizado: ${panelId}`);
            
            const win = window.popoutWindows[panelId];
            if (win && !win.closed) {
                this.attachPanelToPopout(panelId, win);
            }
        }
        else if (data.type === "DUAL_POPOUT_READY") {
            const panels = data.panels || [];
            console.log(`[WorkspaceManager] Pop-out duplo sinalizado: ${panels.join(" + ")}`);
            const win = window.popoutWindows["dual-sidebar"] || window.popoutWindows[panels[0]] || window.popoutWindows[panels[1]];
            if (win && !win.closed) {
                this.attachDualPanelsToPopout(panels[0], panels[1], win, data.layout);
            }
        }
        else if (data.type === "POPOUT_CLOSED") {
            if (this.isCloseMessageSuppressed([data.panel]) || this.isStaleCloseMessage([data.panel], data.windowName)) return;
            this.restorePanel(data.panel);
        }
        else if (data.type === "GROUP_POPOUT_READY") {
            const win = window.popoutWindows["group"];
            if (win && !win.closed) this.registerGroupPopout(data.panels || [], win, data.arrangement);
        }
        else if (data.type === "GROUP_POPOUT_CLOSED") {
            const panels = data.panels || [];
            const groupWin = window.popoutWindows["group"];
            // Já reacoplado por nós (grupo não está mais aberto) ou painéis já em outra janela: nada a fazer.
            if (!groupWin || this.isCloseMessageSuppressed(panels) || this.isStaleCloseMessage(panels, data.windowName)) return;
            this.restoreGroupPopout();
        }
        else if (data.type === "DUAL_POPOUT_CLOSED") {
            const panels = data.panels || [];
            if (this.isCloseMessageSuppressed(panels) || this.isStaleCloseMessage(panels, data.windowName)) return;
            this.restoreDualPopout(panels[0], panels[1]);
        }
    }

    attachPanelToPopout(panelId, win, slot = null) {
        if (!win || win.closed || !win.document) return;
        // Ordem de empilhamento aproximada (F5): a janela focada por último está por cima.
        if (!win.__dockZBound) {
            win.__dockZBound = true;
            win.__dockZ = Date.now();
            win.addEventListener("focus", () => { win.__dockZ = Date.now(); });
        }
        // Janela aberta no meio de um arrasto (F3): segura até soltar, senão a alça sai de baixo do cursor.
        if (this._deferredPopouts.has(panelId)) {
            this._deferredPopouts.set(panelId, win);
            return;
        }
        
        const localPanel = document.getElementById(panelId) || this.poppedElements[panelId];
        if (!localPanel) {
            console.warn(`[WorkspaceManager] Painel '${panelId}' não encontrado para anexação.`);
            return;
        }

        // Se o elemento ainda está no DOM do documento principal, armazena seus nós pais de origem
        if (localPanel.ownerDocument === document) {
            this.poppedElements[panelId] = localPanel;
            this.originalParents[panelId] = localPanel.parentNode;
            this.originalNextSiblings[panelId] = localPanel.nextSibling;
        }

        // F4b: numa janela com vários painéis, cada um vai para o seu espaço (slot).
        const container = slot || win.document.getElementById("panel-container");
        if (container) {
            // Limpa loader da janela popout e injeta o elemento
            container.innerHTML = "";
            const restoreMedia = preserveMediaAcrossDocuments(localPanel);
            win.document.adoptNode(localPanel);
            container.appendChild(localPanel);
            restoreMedia();
            localPanel.classList.remove("popped-out-hidden");
            
            // Transforma o botão de pop-out em botão de reanexação na janela destacada
            const popBtn = localPanel.querySelector('[id*="popout"]');
            if (popBtn) {
                const currentTooltip = popBtn.getAttribute("data-orig-tooltip") || popBtn.getAttribute("data-tooltip") || popBtn.title || DEFAULT_POPOUT_TITLES[panelId] || "Destacar Painel";
                const currentHtml = popBtn.getAttribute("data-orig-html") || (popBtn.innerHTML.includes("fa-up-right-from-square") ? popBtn.innerHTML : DEFAULT_POPOUT_HTML);

                popBtn.setAttribute("data-orig-tooltip", currentTooltip);
                popBtn.setAttribute("data-orig-html", currentHtml);
                popBtn.removeAttribute("title");
                popBtn.setAttribute("data-tooltip", "Reanexar ao Editor Principal");
                popBtn.innerHTML = '<i class="fa-solid fa-down-left-and-up-right-to-center"></i>';
                popBtn.style.display = "";
                popBtn.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (this.getGroupPanels().includes(panelId)) this.removeFromGroup(panelId);
                    else this.togglePopout(panelId);
                };
            }
        }

        localStorage.setItem(`capiau_popout_active_${panelId}`, "true");

        // Recolhido continua recolhido na janela; a seta segue a posição dentro dela.
        localPanel.classList.remove("collapsed");
        if (COLLAPSIBLE_PANELS.includes(panelId)) this.applyPanelCollapse(panelId);

        // Reorganiza os divisores e atualiza o layout do editor principal imediatamente após a remoção do painel
        this.reinitSplitters();
        setTimeout(() => window.dispatchEvent(new Event("resize")), 30);

        // Inicializa motor global de tooltips na janela destacada
        if (typeof window.initGlobalTooltips === "function") {
            window.initGlobalTooltips(win.document, win);
        }

        // Anexa controlador de atalhos da galeria à janela destacada
        if (!window._galleryController && window.GalleryInteractionController) {
            window._galleryController = new window.GalleryInteractionController();
        }
        if (window._galleryController && typeof window._galleryController.attachToWindow === "function") {
            window._galleryController.attachToWindow(win);
        }

        // Se for a biblioteca de mídias, anexa o tracker do índice de rolagem (Scroll Index) à janela destacada
        if (panelId === "sidebar-left") {
            if (window.libraryScrollIndex) {
                window.libraryScrollIndex.attachToWindow(win);
            } else if (window.libraryManager?.scrollIndexTracker) {
                window.libraryManager.scrollIndexTracker.attachToWindow(win);
            }
            if (window.libraryInstance) {
                window.libraryInstance.attachScrollListener(win.document.querySelector("#sidebar-left .sidebar-content.scrollable"));
                const activeTab = win.document.querySelector("#sidebar-left .tab-content.active")?.id || "tab-media";
                window.libraryInstance.restoreTabScrollPosition(activeTab, win.document.querySelector("#sidebar-left .sidebar-content.scrollable"));
                if (typeof window.libraryInstance.onPopoutReady === "function") {
                    window.libraryInstance.onPopoutReady(win);
                }
            } else {
                // Caso a instância da biblioteca ainda esteja inicializando (ex: no carregamento do app)
                setTimeout(() => {
                    if (window.libraryInstance) {
                        window.libraryInstance.attachScrollListener(win.document.querySelector("#sidebar-left .sidebar-content.scrollable"));
                        if (typeof window.libraryInstance.onPopoutReady === "function") {
                            window.libraryInstance.onPopoutReady(win);
                        }
                    }
                }, 100);
            }
            if (window.FaceManager && typeof window.FaceManager.onPopoutReady === "function") {
                window.FaceManager.onPopoutReady(win);
            }
            if (window.panelsManager && typeof window.panelsManager.onLibraryPopoutReady === "function") {
                window.panelsManager.onLibraryPopoutReady(win);
            }
            if (window.TITLES_TAB && typeof window.TITLES_TAB.onPopoutReady === "function") {
                window.TITLES_TAB.onPopoutReady(win);
            }
            setTimeout(() => {
                if (window.FaceManager && typeof window.FaceManager.onPopoutReady === "function") {
                    window.FaceManager.onPopoutReady(win);
                }
                if (window.panelsManager && typeof window.panelsManager.onLibraryPopoutReady === "function") {
                    window.panelsManager.onLibraryPopoutReady(win);
                }
                if (window.TITLES_TAB && typeof window.TITLES_TAB.onPopoutReady === "function") {
                    window.TITLES_TAB.onPopoutReady(win);
                }
            }, 100);
        } else if (panelId === "inspector-panel") {
            if (window.timelineInteraction && typeof window.timelineInteraction.onInspectorPopoutReady === "function") {
                window.timelineInteraction.onInspectorPopoutReady(win);
            } else {
                setTimeout(() => {
                    if (window.timelineInteraction && typeof window.timelineInteraction.onInspectorPopoutReady === "function") {
                        window.timelineInteraction.onInspectorPopoutReady(win);
                    }
                }, 100);
            }
        }

        // Escuta atalhos de teclado no popout e redireciona para o player principal
        if (!win._hasWorkspaceKeyHandler) {
            win._hasWorkspaceKeyHandler = true;
            if (!window._galleryController && window.GalleryInteractionController) {
                window._galleryController = new window.GalleryInteractionController();
            }
            if (window._galleryController && typeof window._galleryController.attachToWindow === "function") {
                window._galleryController.attachToWindow(win);
            }
            win.addEventListener("keydown", (e) => {
                const activeTag = win.document.activeElement?.tagName?.toLowerCase();
                if (activeTag === "input" || activeTag === "textarea") return;
                
                if (window.isAnyModalOpen && window.isAnyModalOpen(win.document)) return;
                if (this.handleLayoutShortcut(e)) return;
                // Numpad (recolher/destacar painéis) vale também com o foco na janela destacada.
                if (this.handleWorkspaceShortcut(e)) return;
                if (window.FaceManager && window.FaceManager.inspectorCard) return;

                // Intercepta atalho de rotação de mídia sob o cursor (R / Shift+R) no popout
                if (window._galleryController && window._galleryController.activeItem && !e.ctrlKey && !e.metaKey &&
                    (e.code === "KeyR" || e.key === "r" || e.key === "R" || (window.KEYMAP_SERVICE?.matches(e, "tools.rotate_media")))) {
                    e.preventDefault();
                    e.stopPropagation();
                    const step = e.shiftKey ? -90 : 90;
                    window._galleryController.rotateActiveItem(step);
                    return;
                }

                if (window.player && typeof window.player.handleGlobalKeyboard === "function") {
                    window.player.handleGlobalKeyboard(e);
                }
            });
            win.addEventListener("keyup", (e) => {
                if (window.player && typeof window.player.handleGlobalKeyUp === "function") {
                    window.player.handleGlobalKeyUp(e);
                } else if (e.code === "KeyK" && window.player) {
                    window.player.isKeyKDown = false;
                }
            });
        }

        if (panelId === "timeline-panel") {
            this.syncTimelineCanvasToPopout();
        }

        // Barra fina: destacar abre o painel na janela nova. Reconectar uma janela que já existia
        // (editor recarregado) mantém o estado dela; em qualquer caso a janela desenha o estado atual.
        try {
            const rail = window.panelRail;
            if (this._openOnAttach?.delete(panelId) && rail && rail.stateOf(panelId) !== "aberta") rail.setState(panelId, "aberta");
            else rail?.apply?.(panelId);
        } catch (e) {}

        try {
            this.channel.postMessage({
                type: "POPOUT_ACK",
                panel: panelId
            });
        } catch (e) {}
    }

    restorePanel(panelId) {
        console.log(`[WorkspaceManager] Restaurando painel localmente: ${panelId}`);
        if (window._galleryController && typeof window._galleryController.hideShiftHud === "function") {
            window._galleryController.hideShiftHud();
        }
        if (window.popoutWindows[panelId]) {
            delete window.popoutWindows[panelId];
        }
        localStorage.removeItem(`capiau_popout_active_${panelId}`);

        const localPanel = this.poppedElements[panelId] || document.getElementById(panelId);
        if (!localPanel) return;

        // Se o painel já está no documento principal e conectado, apenas garante limpeza visual e de tooltips
        const isAlreadyRestored = localPanel.ownerDocument === document && document.body.contains(localPanel);

        if (!isAlreadyRestored) {
            // Pausa e descarrega qualquer player de vídeo dentro do painel para evitar áudio fantasma
            try {
                const videos = localPanel.querySelectorAll("video");
                videos.forEach(v => {
                    v.pause();
                    v.src = "";
                    v.removeAttribute("src");
                    v.load();
                });
            } catch (err) {
                console.warn("[WorkspaceManager] Erro ao descarregar vídeos no restorePanel:", err);
            }

            document.adoptNode(localPanel);

            const workspace = document.querySelector(".workspace");

            if (this.columnOrder.includes(panelId)) {
                if (workspace) {
                    workspace.appendChild(localPanel);
                    this.arrangeTopColumns(workspace);
                }
                if (panelId === "inspector-panel" && window.timelineInteraction && typeof window.timelineInteraction.onInspectorPopoutRestored === "function") {
                    window.timelineInteraction.onInspectorPopoutRestored();
                }
            } else if (bandOf(this.bands, panelId) && workspace) {
                // Volta para a vaga dele na faixa (laterais, timeline e monitores).
                workspace.appendChild(localPanel);
                this.renderBands();
            } else if (panelId === "timeline-panel") {
                const centerStage = document.querySelector(".center-stage");
                if (this.timelinePosition === "band" && workspace) {
                    // Volta para a vaga dela na faixa.
                    workspace.appendChild(localPanel);
                    this.renderBands();
                } else if (centerStage) {
                    const reopen = document.getElementById("reopen-timeline");
                    if (reopen && reopen.parentElement === centerStage) centerStage.insertBefore(localPanel, reopen);
                    else centerStage.appendChild(localPanel);
                }
            } else if (panelId === "source-player-panel") {
                const monitors = document.querySelector(".monitors-container");
                const program = document.getElementById("program-player-panel");
                if (monitors && program) {
                    monitors.insertBefore(localPanel, program);
                } else if (monitors) {
                    monitors.prepend(localPanel);
                }
            } else if (panelId === "program-player-panel") {
                const monitors = document.querySelector(".monitors-container");
                if (monitors) monitors.appendChild(localPanel);
            } else if (this.originalParents[panelId]) {
                const parent = this.originalParents[panelId];
                const sibling = this.originalNextSiblings[panelId];
                if (sibling && sibling.parentNode === parent) {
                    parent.insertBefore(localPanel, sibling);
                } else {
                    parent.appendChild(localPanel);
                }
            }
        }

        localPanel.classList.remove("popped-out-hidden");
        
        // Restaura a exibição e comportamento original do botão de pop-out
        const popBtn = localPanel.querySelector('[id*="popout"]');
        if (popBtn) {
            const origTooltip = popBtn.getAttribute("data-orig-tooltip") || DEFAULT_POPOUT_TITLES[panelId] || "Destacar Painel";
            const origHtml = popBtn.getAttribute("data-orig-html") || DEFAULT_POPOUT_HTML;

            popBtn.removeAttribute("title");
            popBtn.setAttribute("data-tooltip", origTooltip);
            popBtn.innerHTML = origHtml;
            popBtn.removeAttribute("data-orig-tooltip");
            popBtn.removeAttribute("data-orig-html");
            popBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.togglePopout(panelId);
            };
            popBtn.style.display = "";
        }

        // Esconde tooltip ativa de forma segura (sem display: none inline)
        const globalTip = document.getElementById("global-tooltip");
        if (globalTip) {
            globalTip.classList.remove("visible");
            globalTip.classList.remove("media-desc-tooltip");
            globalTip.style.display = "";
        }

        if (!isAlreadyRestored) {
            // Se for a biblioteca de mídias, restaura o tracker do índice de rolagem para a janela principal
            if (panelId === "sidebar-left") {
                if (window.libraryScrollIndex) {
                    window.libraryScrollIndex.attachToWindow(window);
                } else if (window.libraryManager?.scrollIndexTracker) {
                    window.libraryManager.scrollIndexTracker.attachToWindow(window);
                }
                if (window.libraryInstance) {
                    window.libraryInstance.attachScrollListener(document.querySelector("#sidebar-left .sidebar-content.scrollable"));
                    const activeTab = document.querySelector("#sidebar-left .tab-content.active")?.id || "tab-media";
                    window.libraryInstance.restoreTabScrollPosition(activeTab, document.querySelector("#sidebar-left .sidebar-content.scrollable"));
                    if (typeof window.libraryInstance.onPopoutRestored === "function") {
                        window.libraryInstance.onPopoutRestored();
                    }
                }
                if (window.FaceManager && typeof window.FaceManager.onPopoutRestored === "function") {
                    window.FaceManager.onPopoutRestored();
                }
                if (window.panelsManager && typeof window.panelsManager.onLibraryPopoutRestored === "function") {
                    window.panelsManager.onLibraryPopoutRestored();
                }
                if (window.TITLES_TAB && typeof window.TITLES_TAB.onPopoutRestored === "function") {
                    window.TITLES_TAB.onPopoutRestored();
                }
            }

            // Se for a timeline, restaura o canvas de volta para a janela principal
            if (panelId === "timeline-panel") {
                this.restoreTimelineCanvasLocal();
            }

            // Reconstrói os splitters para conectar o painel restaurado
            this.reinitSplitters();
            setTimeout(() => window.dispatchEvent(new Event("resize")), 30);
        }
        // De volta ao editor: recolhido fica recolhido, com a linha e a seta do lugar novo.
        if (COLLAPSIBLE_PANELS.includes(panelId) || panelId === TIMELINE_ID) this.applyAllCollapse();
    }

    syncTimelineCanvasToPopout(retries = 0) {
        const win = window.popoutWindows["timeline-panel"];
        if (!win || win.closed) return;
        
        const poppedCanvas = win.document.getElementById("timeline-canvas");
        if (poppedCanvas && window.timelineRenderer && window.timelineInteraction) {
            console.log("[WorkspaceManager] Canvas do popup encontrado, sincronizando renderer...");
            window.timelineRenderer.setCanvas(poppedCanvas);
            window.timelineInteraction.setCanvas(poppedCanvas);
        } else if (retries < 10) {
            // Retry em caso de DOM ainda não pronto
            setTimeout(() => this.syncTimelineCanvasToPopout(retries + 1), 150);
        } else {
            console.warn("[WorkspaceManager] Não foi possível encontrar timeline-canvas no popup após 10 tentativas.");
        }
    }

    restoreTimelineCanvasLocal() {
        const localCanvas = document.getElementById("timeline-canvas");
        if (localCanvas && window.timelineRenderer && window.timelineInteraction) {
            window.timelineRenderer.setCanvas(localCanvas);
            window.timelineInteraction.setCanvas(localCanvas);
        }
        if (window.panelsManager) {
            window.panelsManager.renderTrackHeaders(true);
        }
    }

    initMaximizeButtons() {
        const btnMaxLib = document.getElementById("btn-maximize-library");
        const sidebarLeft = document.getElementById("sidebar-left");
        if (btnMaxLib && sidebarLeft) {
            btnMaxLib.addEventListener("click", (e) => {
                e.stopPropagation();
                // Alterna o layout Estúdio (biblioteca + players empilhados + timeline full-width)
                const effectiveMonitors = this.monitorsLayout === "auto" ? (this.resolvedMonitorsLayout || "side-by-side") : this.monitorsLayout;
                const isStudio = this.timelineShape() === "bottom-full" && effectiveMonitors === "stacked";
                this.applyStudio(!isStudio);
            });
        }

        const btnMaxInspector = document.getElementById("btn-maximize-inspector");
        const inspectorPanel = document.getElementById("inspector-panel");
        if (btnMaxInspector && inspectorPanel) {
            btnMaxInspector.addEventListener("click", (e) => {
                e.stopPropagation();
                const isMax = inspectorPanel.classList.toggle("sidebar-maximized");
                btnMaxInspector.innerHTML = isMax 
                    ? `<i class="fa-solid fa-compress"></i>` 
                    : `<i class="fa-solid fa-expand"></i>`;
                btnMaxInspector.removeAttribute("title");
                btnMaxInspector.setAttribute("data-tooltip", isMax ? "Restaurar Painel" : "Maximizar Painel");
                
                window.dispatchEvent(new Event("resize"));
            });
        }

        const btnMaxRight = document.getElementById("btn-maximize-right");
        const sidebarRight = document.getElementById("sidebar-right");
        if (btnMaxRight && sidebarRight) {
            btnMaxRight.addEventListener("click", (e) => {
                e.stopPropagation();
                const isMax = sidebarRight.classList.toggle("sidebar-maximized");
                btnMaxRight.innerHTML = isMax 
                    ? `<i class="fa-solid fa-compress"></i>` 
                    : `<i class="fa-solid fa-expand"></i>`;
                btnMaxRight.removeAttribute("title");
                btnMaxRight.setAttribute("data-tooltip", isMax ? "Restaurar Painel" : "Maximizar Painel");
                
                window.dispatchEvent(new Event("resize"));
            });
        }
    }

    initSidebarObservers() {
        const sidebars = [
            document.getElementById("sidebar-left"),
            document.getElementById("inspector-panel"),
            document.getElementById("sidebar-right")
        ].filter(Boolean);
        const observer = new ResizeObserver(entries => {
            for (let entry of entries) {
                const el = entry.target;
                if (!el) continue;
                const width = entry.contentRect.width;
                
                // Manter compatibilidade com classes legadas
                if (width >= 550) {
                    el.classList.add("wide-layout");
                    el.classList.remove("narrow-layout");
                } else {
                    el.classList.add("narrow-layout");
                    el.classList.remove("wide-layout");
                }

                // Layout adaptativo de 3 níveis
                if (width >= 320) {
                    el.classList.add("sidebar-normal");
                    el.classList.remove("sidebar-compact", "sidebar-minimal");
                } else if (width >= 240) {
                    el.classList.add("sidebar-compact");
                    el.classList.remove("sidebar-normal", "sidebar-minimal");
                } else {
                    el.classList.add("sidebar-minimal");
                    el.classList.remove("sidebar-normal", "sidebar-compact");
                }

                // Sub-estágios granulares para cabeçalhos anti-truncamento
                el.classList.toggle("sidebar-tools-collapsed", width < 520);
                el.classList.toggle("sidebar-title-collapsed", width < 440);
                el.classList.toggle("sidebar-search-collapsed", width < 370);
                el.classList.toggle("sidebar-chips-collapsed", width < 290);
            }
        });
        sidebars.forEach(s => {
            if (s) observer.observe(s);
        });
    }

    /**
     * Alterna o Cabeçalho Global do aplicativo
     */
    toggleHeader() {
        const app = document.querySelector(".app-container");
        const reopen = document.getElementById("header-restore-trigger");
        const collapseBtn = document.getElementById("btn-collapse-header");
        if (app && app.classList.contains("header-collapsed")) {
            if (reopen) reopen.click(); else app.classList.remove("header-collapsed");
            if (window.showToast) window.showToast("Cabeçalho: Visível", "info");
        } else if (app) {
            if (collapseBtn) collapseBtn.click(); else app.classList.add("header-collapsed");
            if (window.showToast) window.showToast("Cabeçalho: Oculto", "info");
        }
    }

    /**
     * Alterna a Biblioteca (Sidebar Esquerda)
     */
    toggleLibrary() {
        if (!this.panelPlacement("sidebar-left")) return;
        if (this.isPanelCollapsed("sidebar-left")) {
            window.expandSidebar ? window.expandSidebar("left") : this.setPanelCollapsed("sidebar-left", false);
            if (window.showToast) window.showToast("Biblioteca: Visível", "info");
        } else {
            window.collapseSidebar ? window.collapseSidebar("left") : this.setPanelCollapsed("sidebar-left", true);
            if (window.showToast) window.showToast("Biblioteca: Oculta", "info");
        }
    }

    /**
     * Alterna a Biblioteca em Modo Estúdio Maximizado
     */
    maximizeLibraryStudio() {
        const btn = document.getElementById("btn-maximize-library");
        if (btn) {
            btn.click();
        } else {
            const effectiveMonitors = this.monitorsLayout === "auto" ? (this.resolvedMonitorsLayout || "side-by-side") : this.monitorsLayout;
            const isStudio = this.timelineShape() === "bottom-full" && effectiveMonitors === "stacked";
            this.applyStudio(!isStudio);
        }
    }

    /**
     * Alterna o Inspetor de Propriedades e Efeitos
     */
    toggleInspector() {
        if (!this.panelPlacement("inspector-panel")) return;
        const collapsed = this.togglePanelCollapsed("inspector-panel");
        if (window.showToast) window.showToast(collapsed ? "Inspetor: Oculto" : "Inspetor: Visível", "info");
    }

    /**
     * Maximiza ou restaura o Inspetor de Propriedades
     */
    maximizeInspector() {
        const btn = document.getElementById("btn-maximize-inspector");
        if (btn) {
            btn.click();
        } else {
            const insp = document.getElementById("inspector-panel");
            if (insp) {
                const isMax = insp.classList.toggle("sidebar-maximized");
                window.dispatchEvent(new Event("resize"));
                if (window.showToast) window.showToast(isMax ? "Inspetor: Maximizado" : "Inspetor: Restaurado", "info");
            }
        }
    }

    /**
     * Alterna o Painel Lateral Direito (Ferramentas, IA, Exportação)
     */
    toggleRightSidebar() {
        if (!this.panelPlacement("sidebar-right")) return;
        const collapsed = this.togglePanelCollapsed("sidebar-right");
        if (window.showToast) window.showToast(collapsed ? "Painel Direito: Oculto" : "Painel Direito: Visível", "info");
    }

    /**
     * Maximiza ou restaura o Painel Lateral Direito
     */
    maximizeRightSidebar() {
        const btn = document.getElementById("btn-maximize-right");
        if (btn) {
            btn.click();
        } else {
            const r = document.getElementById("sidebar-right");
            if (r) {
                const isMax = r.classList.toggle("sidebar-maximized");
                window.dispatchEvent(new Event("resize"));
                if (window.showToast) window.showToast(isMax ? "Painel Direito: Maximizado" : "Painel Direito: Restaurado", "info");
            }
        }
    }

    /**
     * Alterna a visibilidade do Source Player
     */
    toggleSourcePlayer() {
        const panel = document.getElementById("source-player-panel");
        if (!panel) return;
        const isHidden = panel.style.display === "none";
        panel.style.display = isHidden ? "" : "none";
        this.reinitSplitters();
        window.dispatchEvent(new Event("resize"));
        if (window.showToast) {
            window.showToast(isHidden ? "Source Player: Visível" : "Source Player: Oculto", "info");
        }
    }

    /**
     * Maximiza ou restaura o Source Player
     */
    maximizeSourcePlayer() {
        const btn = document.getElementById("btn-expand-source");
        if (btn) btn.click();
    }

    /**
     * Alterna a visibilidade do Program Player
     */
    toggleProgramPlayer() {
        const panel = document.getElementById("program-player-panel");
        if (!panel) return;
        const isHidden = panel.style.display === "none";
        panel.style.display = isHidden ? "" : "none";
        this.reinitSplitters();
        window.dispatchEvent(new Event("resize"));
        if (window.showToast) {
            window.showToast(isHidden ? "Program Player: Visível" : "Program Player: Oculto", "info");
        }
    }

    /**
     * Maximiza ou restaura o Program Player
     */
    maximizeProgramPlayer() {
        const btn = document.getElementById("btn-expand-program");
        if (btn) btn.click();
    }

    /**
     * Alterna o foco ativo ou faz swap entre os players Source e Program
     */
    swapMonitorsFocus() {
        const src = document.getElementById("source-player-panel");
        const prg = document.getElementById("program-player-panel");
        const btnExpandSource = document.getElementById("btn-expand-source");
        const btnExpandProgram = document.getElementById("btn-expand-program");

        if (src && src.classList.contains("maximized")) {
            if (btnExpandSource) btnExpandSource.click();
            if (btnExpandProgram) btnExpandProgram.click();
            window.activeFocusedPlayer = "program";
            if (window.showToast) window.showToast("Foco: Program Player", "info");
            return;
        }
        if (prg && prg.classList.contains("maximized")) {
            if (btnExpandProgram) btnExpandProgram.click();
            if (btnExpandSource) btnExpandSource.click();
            window.activeFocusedPlayer = "source";
            if (window.showToast) window.showToast("Foco: Source Player", "info");
            return;
        }

        window.activeFocusedPlayer = (window.activeFocusedPlayer === "source" ? "program" : "source");
        const targetWrapper = document.getElementById(window.activeFocusedPlayer === "source" ? "source-video-wrapper" : "program-video-wrapper");
        if (targetWrapper && typeof targetWrapper.focus === "function") {
            targetWrapper.focus();
        }
        if (window.showToast) {
            window.showToast(`Foco: ${window.activeFocusedPlayer === "source" ? "Source Player" : "Program Player"}`, "info");
        }
    }

    /**
     * Alterna o Cabeçalho de Pistas da Timeline (Track Headers)
     */
    toggleTrackHeaders() {
        const sidebar = document.getElementById("timeline-headers-sidebar");
        const reopen = document.getElementById("reopen-headers");
        const toggleBtn = document.getElementById("btn-toggle-headers");
        if (sidebar && sidebar.classList.contains("collapsed")) {
            if (reopen) reopen.click(); else sidebar.classList.remove("collapsed");
            if (window.showToast) window.showToast("Cabeçalhos de Pista: Visíveis", "info");
        } else if (sidebar) {
            if (toggleBtn) toggleBtn.click(); else sidebar.classList.add("collapsed");
            if (window.showToast) window.showToast("Cabeçalhos de Pista: Ocultos", "info");
        }
    }

    /**
     * Alterna a visibilidade vertical do painel inteiro da Timeline
     */
    toggleTimelinePanelVertical() {
        const timeline = document.getElementById("timeline-panel");
        const reopen = document.getElementById("reopen-timeline");
        const toggleBtn = document.getElementById("toggle-timeline");
        if (timeline && timeline.classList.contains("collapsed")) {
            if (reopen) reopen.click(); else timeline.classList.remove("collapsed");
            if (window.showToast) window.showToast("Painel da Timeline: Visível", "info");
        } else if (timeline) {
            if (toggleBtn) toggleBtn.click(); else timeline.classList.add("collapsed");
            if (window.showToast) window.showToast("Painel da Timeline: Oculto", "info");
        }
    }

    /**
     * Alterna a Barra de Ferramentas da Timeline (Toolbar)
     */
    toggleTimelineToolbar() {
        const toolbar = document.getElementById("timeline-actions-sidebar");
        const reopen = document.getElementById("reopen-toolbar");
        const toggleBtn = document.getElementById("btn-toggle-toolbar");
        if (toolbar && toolbar.classList.contains("collapsed")) {
            if (reopen) reopen.click(); else toolbar.classList.remove("collapsed");
            if (window.showToast) window.showToast("Barra de Ferramentas: Visível", "info");
        } else if (toolbar) {
            if (toggleBtn) toggleBtn.click(); else toolbar.classList.add("collapsed");
            if (window.showToast) window.showToast("Barra de Ferramentas: Oculta", "info");
        }
    }

    /**
     * Alterna o Cabeçalho Superior da Timeline (Barra de ferramentas de zoom, timecode, etc.)
     */
    toggleTimelineHeader() {
        const headerBar = document.getElementById("timeline-header-bar");
        const reopen = document.getElementById("reopen-timeline-header");
        const toggleBtn = document.getElementById("btn-toggle-timeline-header");
        if (headerBar && headerBar.classList.contains("collapsed")) {
            if (reopen) reopen.click(); else headerBar.classList.remove("collapsed");
            if (window.showToast) window.showToast("Cabeçalho da Timeline: Visível", "info");
        } else if (headerBar) {
            if (toggleBtn) toggleBtn.click(); else headerBar.classList.add("collapsed");
            if (window.showToast) window.showToast("Cabeçalho da Timeline: Oculto", "info");
        }
    }

    /**
     * Ajusta a altura das pistas da timeline incrementando ou decrementando delta px
     */
    adjustTrackHeight(delta) {
        const slider = getActiveElement("track-height-slider");
        if (!slider) return;
        const current = parseInt(slider.value, 10) || 100;
        const min = parseInt(slider.min, 10) || 50;
        const max = parseInt(slider.max, 10) || 170;
        const newVal = Math.max(min, Math.min(max, current + delta));
        if (newVal !== current) {
            slider.value = String(newVal);
            slider.dispatchEvent(new Event("input", { bubbles: true }));
            slider.dispatchEvent(new Event("change", { bubbles: true }));
            if (window.showToast) {
                window.showToast(`Altura das Pistas: ${newVal}%`, "info");
            }
        }
    }

    /**
     * Alterna o Modo Zen / Cinema:
     * Oculta Header e todas as sidebars laterais para máxima imersão;
     * No segundo toque, restaura fielmente o estado anterior de cada elemento.
     */
    toggleZenMode() {
        const app = document.querySelector(".app-container");
        const lib = document.getElementById("sidebar-left");
        const insp = document.getElementById("inspector-panel");
        const right = document.getElementById("sidebar-right");

        if (this.isZenMode) {
            // Restaurar estado anterior
            if (this.preZenState) {
                if (app && !this.preZenState.header && app.classList.contains("header-collapsed")) {
                    const r = document.getElementById("header-restore-trigger");
                    if (r) r.click(); else app.classList.remove("header-collapsed");
                }
                if (lib && !this.preZenState.sidebarLeft && lib.classList.contains("collapsed")) {
                    const r = document.getElementById("reopen-left");
                    if (r) r.click(); else lib.classList.remove("collapsed");
                }
                if (insp && !this.preZenState.inspector && insp.classList.contains("collapsed")) {
                    const r = document.getElementById("reopen-inspector");
                    if (r) r.click(); else insp.classList.remove("collapsed");
                }
                if (right && !this.preZenState.sidebarRight && right.classList.contains("collapsed")) {
                    const r = document.getElementById("reopen-right");
                    if (r) r.click(); else right.classList.remove("collapsed");
                }
            }
            this.isZenMode = false;
            this.preZenState = null;
            if (window.showToast) window.showToast("Modo Zen: Desativado", "info");
        } else {
            // Ativar Zen: memoriza visibilidade atual e fecha tudo
            this.preZenState = {
                header: app ? app.classList.contains("header-collapsed") : false,
                sidebarLeft: lib ? lib.classList.contains("collapsed") : false,
                inspector: insp ? insp.classList.contains("collapsed") : false,
                sidebarRight: right ? right.classList.contains("collapsed") : false
            };
            if (app && !app.classList.contains("header-collapsed")) {
                const b = document.getElementById("btn-collapse-header");
                if (b) b.click(); else app.classList.add("header-collapsed");
            }
            if (lib && !lib.classList.contains("collapsed")) {
                const b = document.getElementById("toggle-left");
                if (b) b.click(); else lib.classList.add("collapsed");
            }
            if (insp && !insp.classList.contains("collapsed")) {
                const b = document.getElementById("toggle-inspector");
                if (b) b.click(); else insp.classList.add("collapsed");
            }
            if (right && !right.classList.contains("collapsed")) {
                const b = document.getElementById("toggle-right");
                if (b) b.click(); else right.classList.add("collapsed");
            }
            this.isZenMode = true;
            if (window.showToast) window.showToast("Modo Zen: Ativado (Foco Total)", "info");
        }
        this.reinitSplitters();
        window.dispatchEvent(new Event("resize"));
    }

    /**
     * Maximiza o painel sob o cursor do mouse ou com foco ativo
     */
    maximizeFocusedOrHovered() {
        let target = null;
        try {
            target = document.querySelector("#source-player-panel:hover, #program-player-panel:hover, #timeline-panel:hover, #inspector-panel:hover, #sidebar-left:hover, #sidebar-right:hover");
        } catch (e) {}

        if (!target && document.activeElement) {
            target = document.activeElement.closest("#source-player-panel, #program-player-panel, #timeline-panel, #inspector-panel, #sidebar-left, #sidebar-right");
        }

        if (target) {
            if (target.id === "source-player-panel") {
                this.maximizeSourcePlayer();
                return;
            }
            if (target.id === "program-player-panel") {
                this.maximizeProgramPlayer();
                return;
            }
            if (target.id === "inspector-panel") {
                this.maximizeInspector();
                return;
            }
            if (target.id === "sidebar-left") {
                this.maximizeLibraryStudio();
                return;
            }
            if (target.id === "sidebar-right") {
                this.maximizeRightSidebar();
                return;
            }
            if (target.id === "timeline-panel") {
                this.toggleTimelinePosition();
                return;
            }
        }
        // Fallback: maximiza o program player
        this.maximizeProgramPlayer();
    }

    /**
     * Inicializa os ouvintes de teclado para atalhos Numpad e Slots de Workspace
     */
    initNumpadAndWorkspaceShortcuts() {
        window.addEventListener("keydown", (e) => {
            // Ignora atalhos se o foco estiver em campos de digitação
            const target = e.target;
            if (target) {
                const tag = target.tagName;
                if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) {
                    return;
                }
            }

            // 0. Histórico de layout (Ctrl + Alt + Z / Ctrl + Alt + Shift + Z)
            if (this.handleLayoutShortcut(e)) return;

            this.handleWorkspaceShortcut(e);
        });
    }

    /**
     * Atalhos do Numpad e slots de workspace. Também chamado pelas janelas destacadas, para o
     * Numpad valer com o foco dentro delas. Devolve true se tratou a tecla.
     */
    handleWorkspaceShortcut(e) {
        // 1. Slots de Workspace: Salvar (Ctrl + Alt + Shift + [1-9])
        if (e.ctrlKey && e.altKey && e.shiftKey) {
            for (let i = 1; i <= 9; i++) {
                if (e.code === `Digit${i}` || e.code === `Numpad${i}` || KEYMAP_SERVICE.matches(e, `workspace.save_slot_${i}`)) {
                    e.preventDefault();
                    e.stopPropagation();
                    this.saveWorkspaceSlot(i);
                    return true;
                }
            }
        }

        // 2. Slots de Workspace: Carregar (Ctrl + Alt + [1-9])
        if (e.ctrlKey && e.altKey && !e.shiftKey) {
            for (let i = 1; i <= 9; i++) {
                if (e.code === `Digit${i}` || e.code === `Numpad${i}` || KEYMAP_SERVICE.matches(e, `workspace.load_slot_${i}`)) {
                    e.preventDefault();
                    e.stopPropagation();
                    this.loadWorkspaceSlot(i);
                    return true;
                }
            }
        }

        // 3. Alt + Numpad
        if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
            if (e.code === "Numpad1" || KEYMAP_SERVICE.matches(e, "workspace.alt_numpad_1")) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleTrackHeaders();
                return true;
            }
            if (e.code === "Numpad2" || KEYMAP_SERVICE.matches(e, "workspace.alt_numpad_2")) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleTimelinePanelVertical();
                return true;
            }
            if (e.code === "Numpad3" || KEYMAP_SERVICE.matches(e, "workspace.alt_numpad_3")) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleTimelineToolbar();
                return true;
            }
            if (e.code === "Numpad4" || KEYMAP_SERVICE.matches(e, "workspace.alt_numpad_4")) {
                e.preventDefault();
                e.stopPropagation();
                this.maximizeLibraryStudio();
                return true;
            }
            if (e.code === "Numpad5" || KEYMAP_SERVICE.matches(e, "workspace.alt_numpad_5")) {
                e.preventDefault();
                e.stopPropagation();
                this.maximizeInspector();
                return true;
            }
            if (e.code === "Numpad6" || KEYMAP_SERVICE.matches(e, "workspace.alt_numpad_6")) {
                e.preventDefault();
                e.stopPropagation();
                this.maximizeRightSidebar();
                return true;
            }
            if (e.code === "Numpad7" || KEYMAP_SERVICE.matches(e, "workspace.alt_numpad_7")) {
                e.preventDefault();
                e.stopPropagation();
                this.maximizeSourcePlayer();
                return true;
            }
            if (e.code === "Numpad9" || KEYMAP_SERVICE.matches(e, "workspace.alt_numpad_9")) {
                e.preventDefault();
                e.stopPropagation();
                this.maximizeProgramPlayer();
                return true;
            }
        }

        // 4. Ctrl + Numpad (Destacar / Popout)
        if (e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
            if (e.code === "Numpad2" || KEYMAP_SERVICE.matches(e, "workspace.ctrl_numpad_2")) {
                e.preventDefault();
                e.stopPropagation();
                this.togglePopout("timeline-panel");
                return true;
            }
            if (e.code === "Numpad4" || KEYMAP_SERVICE.matches(e, "workspace.ctrl_numpad_4")) {
                e.preventDefault();
                e.stopPropagation();
                this.togglePopout("sidebar-left");
                return true;
            }
            if (e.code === "Numpad5" || KEYMAP_SERVICE.matches(e, "workspace.ctrl_numpad_5")) {
                e.preventDefault();
                e.stopPropagation();
                this.togglePopout("inspector-panel");
                return true;
            }
            if (e.code === "Numpad6" || KEYMAP_SERVICE.matches(e, "workspace.ctrl_numpad_6")) {
                e.preventDefault();
                e.stopPropagation();
                this.togglePopout("sidebar-right");
                return true;
            }
            if (e.code === "Numpad7" || KEYMAP_SERVICE.matches(e, "workspace.ctrl_numpad_7")) {
                e.preventDefault();
                e.stopPropagation();
                this.togglePopout("source-player-panel");
                return true;
            }
            if (e.code === "Numpad9" || KEYMAP_SERVICE.matches(e, "workspace.ctrl_numpad_9")) {
                e.preventDefault();
                e.stopPropagation();
                this.togglePopout("program-player-panel");
                return true;
            }
        }

        // 5. Teclas Simples do Numpad (sem modificadores)
        if (!e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
            if (e.code === "Numpad1" || KEYMAP_SERVICE.matches(e, "workspace.numpad_1")) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleTimelineExpandLeft();
                return true;
            }
            if (e.code === "Numpad2" || KEYMAP_SERVICE.matches(e, "workspace.numpad_2")) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleTimelinePosition();
                return true;
            }
            if (e.code === "Numpad3" || KEYMAP_SERVICE.matches(e, "workspace.numpad_3")) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleTimelineExpandRight();
                return true;
            }
            if (e.code === "Numpad4" || KEYMAP_SERVICE.matches(e, "workspace.numpad_4")) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleLibrary();
                return true;
            }
            if (e.code === "Numpad5" || KEYMAP_SERVICE.matches(e, "workspace.numpad_5")) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleInspector();
                return true;
            }
            if (e.code === "Numpad6" || KEYMAP_SERVICE.matches(e, "workspace.numpad_6")) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleRightSidebar();
                return true;
            }
            if (e.code === "Numpad7" || KEYMAP_SERVICE.matches(e, "workspace.numpad_7")) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleSourcePlayer();
                return true;
            }
            if (e.code === "Numpad8" || KEYMAP_SERVICE.matches(e, "workspace.numpad_8")) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleHeader();
                return true;
            }
            if (e.code === "Numpad9" || KEYMAP_SERVICE.matches(e, "workspace.numpad_9")) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleProgramPlayer();
                return true;
            }
            if (e.code === "Numpad0" || KEYMAP_SERVICE.matches(e, "workspace.numpad_0")) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleZenMode();
                return true;
            }
            if (e.code === "NumpadDecimal" || KEYMAP_SERVICE.matches(e, "workspace.numpad_decimal")) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleTimelineHeader();
                return true;
            }
            if (e.code === "NumpadAdd" || KEYMAP_SERVICE.matches(e, "workspace.numpad_add")) {
                e.preventDefault();
                e.stopPropagation();
                this.adjustTrackHeight(10);
                return true;
            }
            if (e.code === "NumpadSubtract" || KEYMAP_SERVICE.matches(e, "workspace.numpad_subtract")) {
                e.preventDefault();
                e.stopPropagation();
                this.adjustTrackHeight(-10);
                return true;
            }
            if (e.code === "NumpadDivide" || KEYMAP_SERVICE.matches(e, "workspace.numpad_divide")) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleMonitorsLayout();
                return true;
            }
            if (e.code === "NumpadMultiply" || KEYMAP_SERVICE.matches(e, "workspace.numpad_multiply")) {
                e.preventDefault();
                e.stopPropagation();
                this.swapMonitorsFocus();
                return true;
            }
            if (e.code === "NumpadEnter" || KEYMAP_SERVICE.matches(e, "workspace.numpad_enter")) {
                e.preventDefault();
                e.stopPropagation();
                this.maximizeFocusedOrHovered();
                return true;
            }
        }
        return false;
    }
}

/**
 * Utilitário para gerenciar divisores de tela arrastáveis em duas colunas.
 */
export class SplitterHelper {
    static initSplitter(container, leftSelector, rightSelector, options = {}) {
        const direction = options.direction || "horizontal"; // "horizontal" or "vertical"
        const resizeTarget = options.resizeTarget || "left"; // "left" (first) or "right" (second)
        const unit = options.unit || "%"; // "%" or "px"
        const minVal = options.minVal || (unit === "%" ? (options.minPct || 20) : 150);
        const maxVal = options.maxVal || (unit === "%" ? (options.maxPct || 80) : 800);
        let defaultVal = options.defaultVal || (unit === "%" ? (options.defaultPct || 50) : 350);
        const className = options.className || "";
        const isTimelineSplitter = direction === "vertical" && (className.includes("splitter-timeline") || className.includes("splitter-studio-timeline"));

        // Tenta recuperar do localStorage se aplicável
        const storageKey = className ? `layout-dim-${className.split(" ")[0]}` : null;
        if (storageKey) {
            let savedVal = localStorage.getItem(storageKey);
            if (savedVal === null && isTimelineSplitter) {
                const fallbackKey = storageKey === "layout-dim-splitter-timeline"
                    ? "layout-dim-splitter-studio-timeline"
                    : "layout-dim-splitter-timeline";
                savedVal = localStorage.getItem(fallbackKey);
            }
            if (savedVal !== null) {
                const parsed = parseFloat(savedVal);
                if (!isNaN(parsed)) {
                    defaultVal = parsed;
                }
            }
        }

        const leftEl = container.querySelector(leftSelector);
        const rightEl = container.querySelector(rightSelector);
        if (!leftEl || !rightEl) return;

        // Remove divisor com a mesma classe se já existir
        const existingClass = className ? `.${className.split(" ")[0]}` : ".panel-splitter";
        const existing = container.querySelector(existingClass);
        if (existing) existing.remove();

        // Cria o elemento divisor
        const splitter = container.ownerDocument.createElement("div");
        splitter.className = direction === "horizontal" ? "panel-splitter" : "panel-splitter-v";
        if (className) {
            splitter.classList.add(...className.split(" "));
        }

        if (options.tooltip) {
            splitter.setAttribute("data-tooltip", options.tooltip);
        } else if (className && (className.includes("splitter-timeline") || className.includes("splitter-studio-timeline"))) {
            splitter.setAttribute("data-tooltip", "Arraste para redimensionar (duplo clique para ajustar a todas as pistas)");
        }

        // Insere o divisor entre as duas colunas/linhas
        leftEl.after(splitter);

        // Define tamanho inicial baseado na unidade e no alvo
        if (unit === "px") {
            const targetEl = resizeTarget === "left" ? leftEl : rightEl;
            if (targetEl && !targetEl.classList.contains("center-stage") && !targetEl.classList.contains("compound-stage")) {
                if (isTimelineSplitter) {
                    const existingH = parseFloat(targetEl.style.height);
                    if (!isNaN(existingH) && existingH > 50 && !targetEl.classList.contains("collapsed")) {
                        defaultVal = Math.round(existingH);
                    }
                    if (!targetEl.classList.contains("collapsed")) {
                        try {
                            localStorage.setItem("layout-dim-splitter-timeline", defaultVal);
                            localStorage.setItem("layout-dim-splitter-studio-timeline", defaultVal);
                        } catch (e) {}
                    }
                }
                targetEl.style.flex = `0 0 ${defaultVal}px`;
                if (direction === "horizontal") {
                    targetEl.style.width = `${defaultVal}px`;
                } else {
                    targetEl.style.height = `${defaultVal}px`;
                }
            }
        } else {
            // Percentual
            leftEl.style.flex = `0 0 ${defaultVal}%`;
            rightEl.style.flex = `1 1 0%`;
        }

        const onDoubleClick = options.onDoubleClick || (
            (className && (className.includes("splitter-timeline") || className.includes("splitter-studio-timeline")))
                ? () => {
                    const win = container.ownerDocument.defaultView || window;
                    if (win.workspaceManager && typeof win.workspaceManager.fitTimelineHeightToTracks === "function") {
                        win.workspaceManager.fitTimelineHeightToTracks(true);
                    }
                }
                : null
        );

        let lastHandledDblClick = -99999;
        const triggerDoubleClick = (e) => {
            const now = performance.now();
            if (now - lastHandledDblClick < 300) return;
            lastHandledDblClick = now;

            if (e) {
                e.preventDefault();
                const win = container.ownerDocument.defaultView || window;
                win.getSelection?.()?.removeAllRanges();
            }
            if (typeof onDoubleClick === "function") {
                onDoubleClick(e);
            }
        };

        splitter.addEventListener("dblclick", (e) => {
            triggerDoubleClick(e);
        });

        let isMouseDown = false;
        let isDragging = false;
        let overlay = null;
        let startX = 0;
        let startY = 0;
        let lastMouseDownTime = -99999;
        let lastMouseDownX = 0;
        let lastMouseDownY = 0;

        splitter.addEventListener("mousedown", (e) => {
            if (e.button !== 0) return;
            if (typeof window !== "undefined" && window.libraryScrollIndex && typeof window.libraryScrollIndex.hide === "function") {
                window.libraryScrollIndex.hide();
            }

            // Cancela qualquer animação ativa de resize de timeline se o usuário interagir manualmente
            const win = container.ownerDocument.defaultView || window;
            if (win.workspaceManager?._timelineResizeAnimRaf) {
                cancelAnimationFrame(win.workspaceManager._timelineResizeAnimRaf);
                win.workspaceManager._timelineResizeAnimRaf = null;
            }

            const now = performance.now();
            const isQuickSecondClick = (e.detail === 2) || (lastMouseDownTime > 0 && (now - lastMouseDownTime < 350) && Math.hypot(e.clientX - lastMouseDownX, e.clientY - lastMouseDownY) < 6);
            lastMouseDownTime = now;
            lastMouseDownX = e.clientX;
            lastMouseDownY = e.clientY;

            if (isQuickSecondClick && typeof onDoubleClick === "function") {
                e.preventDefault();
                win.getSelection?.()?.removeAllRanges();
                triggerDoubleClick(e);
                return;
            }

            e.preventDefault();
            isMouseDown = true;
            isDragging = false;
            startX = e.clientX;
            startY = e.clientY;

            // Grava coordenadas exatas dos painéis no momento do clique
            const startLeftRect = leftEl.getBoundingClientRect();
            const startRightRect = rightEl.getBoundingClientRect();
            const startContainerRect = container.getBoundingClientRect();

            let moveRaf = null;
            let pendingMoveEvent = null;

            const ensureOverlay = () => {
                if (!overlay) {
                    overlay = container.ownerDocument.createElement("div");
                    overlay.className = "splitter-drag-overlay";
                    overlay.style.position = "fixed";
                    overlay.style.top = "0";
                    overlay.style.left = "0";
                    overlay.style.width = "100vw";
                    overlay.style.height = "100vh";
                    overlay.style.zIndex = "9999";
                    overlay.style.cursor = direction === "horizontal" ? "col-resize" : "row-resize";
                    container.ownerDocument.body.appendChild(overlay);
                    container.ownerDocument.body.classList.add("layout-resizing");
                    splitter.classList.add("active");
                }
            };

            const applyMove = (moveEvent) => {
                if (!isMouseDown) return;

                // Threshold: só entra no modo arraste se mover mais de 3px
                if (!isDragging) {
                    if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) >= 3) {
                        isDragging = true;
                        ensureOverlay();
                    } else {
                        return;
                    }
                }

                if (unit === "px") {
                    let val;
                    if (direction === "horizontal") {
                        if (resizeTarget === "left") {
                            val = moveEvent.clientX - startLeftRect.left;
                        } else {
                            val = startRightRect.right - moveEvent.clientX;
                        }
                        if (val < minVal) val = minVal;
                        if (val > maxVal) val = maxVal;
                        
                        const targetEl = resizeTarget === "left" ? leftEl : rightEl;
                        if (targetEl && !targetEl.classList.contains("center-stage") && !targetEl.classList.contains("compound-stage")) {
                            targetEl.style.width = `${val}px`;
                            targetEl.style.flex = `0 0 ${val}px`;
                        }
                    } else {
                        // vertical px
                        if (resizeTarget === "left") {
                            val = moveEvent.clientY - startLeftRect.top;
                        } else {
                            val = startRightRect.bottom - moveEvent.clientY;
                        }
                        if (val < minVal) val = minVal;
                        if (val > maxVal) val = maxVal;

                        const targetEl = resizeTarget === "left" ? leftEl : rightEl;
                        targetEl.style.height = `${val}px`;
                        targetEl.style.flex = `0 0 ${val}px`;
                    }
                } else {
                    // percentual
                    if (direction === "horizontal") {
                        const offsetX = moveEvent.clientX - startContainerRect.left;
                        let pct = (offsetX / startContainerRect.width) * 100;
                        if (pct < minVal) pct = minVal;
                        if (pct > maxVal) pct = maxVal;

                        leftEl.style.flex = `0 0 ${pct}%`;
                    } else {
                        const offsetY = moveEvent.clientY - startContainerRect.top;
                        let pct = (offsetY / startContainerRect.height) * 100;
                        if (pct < minVal) pct = minVal;
                        if (pct > maxVal) pct = maxVal;

                        leftEl.style.flex = `0 0 ${pct}%`;
                    }
                }
                
                // Força disparo de evento resize no window e container
                container.dispatchEvent(new Event("resize"));
                window.dispatchEvent(new Event("resize"));
            };

            const handleMouseMove = (moveEvent) => {
                if (!isMouseDown) return;
                pendingMoveEvent = moveEvent;
                if (!moveRaf) {
                    moveRaf = requestAnimationFrame(() => {
                        moveRaf = null;
                        if (isMouseDown && pendingMoveEvent) {
                            applyMove(pendingMoveEvent);
                        }
                    });
                }
            };

            const handleMouseUp = () => {
                if (moveRaf) {
                    cancelAnimationFrame(moveRaf);
                    moveRaf = null;
                }
                if (isDragging && pendingMoveEvent) {
                    applyMove(pendingMoveEvent);
                    pendingMoveEvent = null;
                }
                isMouseDown = false;
                const wasDragging = isDragging;
                isDragging = false;
                
                if (overlay) {
                    overlay.remove();
                    overlay = null;
                }
                splitter.classList.remove("active");
                container.ownerDocument.body.classList.remove("layout-resizing");
                container.ownerDocument.removeEventListener("mousemove", handleMouseMove);
                container.ownerDocument.removeEventListener("mouseup", handleMouseUp);
                
                // Salva o novo valor no localStorage apenas se houve arraste
                if (wasDragging && storageKey) {
                    const targetEl = resizeTarget === "left" ? leftEl : rightEl;
                    let storedValue;
                    if (unit === "px") {
                        storedValue = (direction === "horizontal") ? parseInt(targetEl.style.width) : parseInt(targetEl.style.height);
                    } else {
                        const flexVal = leftEl.style.flex;
                        const match = flexVal.match(/(\d+\.?\d*)%/);
                        storedValue = match ? parseFloat(match[1]) : flexVal;
                    }
                    
                    let key = storageKey;
                    if (storageKey === "layout-dim-splitter-sidebar-left") {
                        const inspector = container.ownerDocument.getElementById("library-inspector-view");
                        if (inspector && inspector.style.display === "flex") {
                            key = "layout-dim-splitter-sidebar-left-inspector";
                        }
                    }
                    localStorage.setItem(key, storedValue);
                    if (key === "layout-dim-splitter-timeline" || key === "layout-dim-splitter-studio-timeline") {
                        try {
                            localStorage.setItem("layout-dim-splitter-timeline", storedValue);
                            localStorage.setItem("layout-dim-splitter-studio-timeline", storedValue);
                        } catch (e) {}
                    }
                }

                if (wasDragging) {
                    // Dispara resize final para garantir sincronia
                    window.dispatchEvent(new Event("resize"));
                }
            };

            container.ownerDocument.addEventListener("mousemove", handleMouseMove);
            container.ownerDocument.addEventListener("mouseup", handleMouseUp);
        });
    }
}

export function showToast(msg, type = "info", target = null) {
    let targetDoc = null;
    if (target && target.ownerDocument) {
        targetDoc = target.ownerDocument;
    } else if (typeof window !== "undefined" && typeof window.resolveTargetContext === "function") {
        targetDoc = window.resolveTargetContext(target).doc;
    }
    if (!targetDoc) targetDoc = document;

    let toast = targetDoc.getElementById("global-nle-toast");
    if (!toast && typeof targetDoc.createElement === "function") {
        toast = targetDoc.createElement("div");
        if (toast) {
            toast.id = "global-nle-toast";
            toast.className = "nle-toast";
            if (targetDoc.body) targetDoc.body.appendChild(toast);
        }
    }
    if (!toast) return;
    toast.textContent = msg;
    if (toast.style) {
        toast.style.display = "block";
        toast.style.borderColor = type === "success" 
            ? "rgba(16, 185, 129, 0.7)" 
            : (type === "warning" ? "rgba(244, 63, 94, 0.7)" : "rgba(6, 182, 212, 0.7)");
    }
    if (toast.classList) {
        toast.classList.add("visible");
    }
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
        if (toast.classList) toast.classList.remove("visible");
        setTimeout(() => { if (toast.style) toast.style.display = "none"; }, 300);
    }, 2500);
}
if (!window.showToast) {
    window.showToast = showToast;
}

