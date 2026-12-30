// Abas internas que viram painéis próprios (fase F5 do plano docs/agentes/HANDOFF_JANELAS_DRAG_DOCK.md).
// F5a: abas do Painel Lateral (Falas com o inspetor de falas, Visão, Chat, Busca, Tarefas, Logs).
// F5b: abas da Biblioteca (Temas, Rostos, Títulos, Docs). Mídias fica: é o corpo da Biblioteca
// (busca, filtros e rolagem virtual) — destacá-la é o mesmo que destacar a Biblioteca, que já existe.
//
// Arrastar a aba para fora do editor (ou "Destacar em nova janela" no menu da faixa) leva o conteúdo
// da aba para uma janela destacada; soltar sobre uma janela destacada junta (até 4 painéis, F4).
// A aba destacada é um painel "tabpanel-<aba>": um invólucro com cabeçalho (alça, título, busca
// própria quando a aba usa busca, devolver) que usa toda a máquina existente de janelas, grupos,
// desfazer e restauração ao abrir.
//
// P14: a aba também pode mudar de menu (Temas no Painel Lateral, Falas na Biblioteca...). No outro
// menu ela é uma "convidada": o mesmo invólucro, montado no corpo daquele menu, com um botão próprio
// na faixa. Destacar, juntar e devolver continuam iguais; ao voltar da janela ela volta ao menu
// onde estava. O menu de cada aba entra no layout (desfazer/refazer e workspaces).
//
// F2c parte 2c: a aba também vai para o editor, numa faixa ou como coluna (estado nas faixas e em
// columnOrder do WorkspaceManager, como a timeline). Sai arrastando o botão da aba até o editor (ou
// pelo botão direito); volta pelo botão "devolver" ou soltando a alça sobre um menu.

import { DOCK_PANELS } from "./dockDrag.js";
import { CENTER_STAGE } from "./dockModel.js";
import { isPlaced, panelHome, moveToBand, moveBeside } from "./dockOps.js";
import { bindTabButtonDrag, saveStripOrder } from "./tabsCustomization.js";
import { STATE } from "./state.js";

const STRIPS_KEY = "capiau_tab_strips";
const SIDE_LABEL = { left: "a Biblioteca", right: "o Painel Lateral" };

export const RIGHT_TABS = {
    transcript: { title: "Falas", icon: "fa-microphone", container: "transcript-container" },
    vision: { title: "Visão IA", icon: "fa-eye", container: "vision-container" },
    chat: { title: "Chat IA", icon: "fa-comments", container: "chat-container" },
    search: { title: "Busca", icon: "fa-magnifying-glass", container: "search-container" },
    tasks: { title: "Tarefas", icon: "fa-list-check", container: "tasks-container" },
    logs: { title: "Logs", icon: "fa-terminal", container: "logs-container" },
    index: { title: "Índice", icon: "fa-table-list", container: "sequence-index-container" },
    docreader: { title: "Leitor", icon: "fa-file-lines", container: "doc-reader-container" }
};

// search: a aba destacada ganha campo de busca próprio (a busca da Biblioteca fica com a Mídias).
export const LEFT_TABS = {
    themes: { title: "Temas", icon: "fa-tags", container: "tab-themes", search: "Buscar temas..." },
    faces: { title: "Rostos", icon: "fa-user-friends", container: "tab-faces", search: "Buscar rostos..." },
    titles: { title: "Títulos", icon: "fa-font", container: "tab-titles" },
    docs: { title: "Docs", icon: "fa-file-text", container: "tab-docs", search: "Buscar documentos..." }
};

// Título do cabeçalho do menu com a aba ativa nele (completo e compacto); sem entrada = title da aba.
const MENU_TITLES = {
    transcript: { full: "Transcrição & Falas", short: "Transcrição" },
    vision: { short: "Visão" },
    chat: { short: "Chat" },
    logs: { full: "Logs do Sistema" },
    index: { full: "Índice de Sequência" },
    docreader: { full: "Leitor de Documentos", short: "Leitor" },
    titles: { full: "Títulos & Textos" },
    docs: { full: "Documentos" }
};

// Cabeçalho do menu sem aba própria ativa: a Mídias é o corpo da Biblioteca; o Painel Lateral
// sem nenhuma aba (todas em janelas) volta ao nome genérico.
const MENU_HOME = {
    left: { full: "Biblioteca", short: "Biblioteca", icon: "fa-folder-open" },
    right: { full: "Painel Lateral", short: "Painel", icon: "fa-table-columns" }
};

const TABS = {
    ...Object.fromEntries(Object.entries(RIGHT_TABS).map(([k, v]) => [k, { ...v, side: "right" }])),
    ...Object.fromEntries(Object.entries(LEFT_TABS).map(([k, v]) => [k, { ...v, side: "left" }]))
};

export const tabPanelId = (tab) => `tabpanel-${tab}`;

/** Faixa e corpo de cada menu. */
function stripEl(side) {
    return document.getElementById(side === "right" ? "right-tabs" : "left-tabs");
}
function stripBody(side) {
    return document.querySelector(side === "right" ? "#sidebar-right .sidebar-content" : "#sidebar-left .sidebar-content.scrollable");
}

/** Chave do botão na ordem salva da faixa (a mesma do tabsCustomization). */
const stripKey = (c) => c.getAttribute("data-tab") || c.getAttribute("data-right-tab") || (c.dataset.guestTab ? `guest:${c.dataset.guestTab}` : null);

/** Só as abas que mudaram de menu: { aba: "left" | "right" }. */
export function normalizeTabStrips(strips) {
    const out = {};
    if (!strips || typeof strips !== "object") return out;
    Object.keys(strips).sort().forEach(tab => {
        const side = strips[tab];
        if (TABS[tab] && (side === "left" || side === "right") && side !== TABS[tab].side) out[tab] = side;
    });
    return out;
}
export const TAB_PANEL_IDS = Object.keys(TABS).map(tabPanelId);
const tabOf = (panelId) => (typeof panelId === "string" && panelId.startsWith("tabpanel-") && TABS[panelId.slice(9)] ? panelId.slice(9) : null);

/** Botão da aba na faixa do seu menu. */
function tabButton(tab) {
    const meta = TABS[tab];
    return meta.side === "right"
        ? document.querySelector(`#right-tabs .tab-btn[data-right-tab="${tab}"]`)
        : document.querySelector(`#left-tabs .tab-btn[data-tab="${meta.container}"]`);
}

/** Aba da faixa a partir do valor do botão (data-right-tab ou data-tab). */
export function tabFromButtonValue(value) {
    if (RIGHT_TABS[value]) return value;
    return Object.keys(LEFT_TABS).find(k => LEFT_TABS[k].container === value) || null;
}

export class TabPanels {
    constructor(workspaceManager, dockDrag) {
        this.wm = workspaceManager;
        this.dockDrag = dockDrag;
        this.homes = {}; // tab -> { parent, next } lugar original do contêiner na faixa
        this.searchInputs = {}; // tab -> campo de busca próprio da aba destacada

        this.host = document.createElement("div");
        this.host.id = "dock-tabpanel-host";
        this.host.hidden = true;
        document.body.appendChild(this.host);

        // P14: menu de cada aba que mudou de menu.
        this.strips = {};
        try { this.strips = normalizeTabStrips(JSON.parse(localStorage.getItem(STRIPS_KEY) || "{}")); } catch (e) {}
        // Clicar numa aba nativa esconde a convidada ativa daquele menu (o clique nativo faz o resto).
        ["left", "right"].forEach(side => {
            stripEl(side)?.addEventListener("click", (e) => {
                const btn = e.target.closest(".tab-btn");
                if (btn && !btn.dataset.guestTab) this.deactivateGuests(side);
            }, true);
        });

        // O título do cabeçalho de cada menu acompanha a aba ativa (inclusive a restaurada ao abrir).
        // Lê a faixa depois que os ouvintes nativos marcaram o botão ativo.
        const syncTitles = () => queueMicrotask(() => this.syncPanelTitles());
        STATE.on("rightTabChanged", syncTitles);
        STATE.on("leftTabChanged", syncTitles);

        Object.entries(TABS).forEach(([tab, meta]) => {
            DOCK_PANELS[tabPanelId(tab)] = { title: meta.title, header: `#${tabPanelId(tab)} .tab-panel-header`, kind: "tab" };
        });

        // Busca própria (F5b): Temas, Rostos e Docs leem daqui quando destacados; null = busca da Biblioteca.
        window.dockTabSearchQuery = (containerId) => {
            const tab = Object.keys(LEFT_TABS).find(k => LEFT_TABS[k].container === containerId);
            const input = tab && this.isOut(tab) ? this.searchInputs[tab] : null;
            return input ? input.value.trim() : null;
        };

        // Qualquer caminho que leve o painel da aba para uma janela (simples, grupo, desfazer,
        // restaurar ao abrir) precisa do invólucro montado; ao voltar, o conteúdo volta à faixa.
        const attach = this.wm.attachPanelToPopout.bind(this.wm);
        this.wm.attachPanelToPopout = (panelId, win, ...rest) => {
            const tab = tabOf(panelId);
            if (tab) this.leaveGuestStrip(tab);
            if (tab) this.prepare(tab);
            const result = attach(panelId, win, ...rest);
            if (tab) this.onWindowReady(tab, win);
            if (tab) this.syncGuestButton(tab);
            return result;
        };
        const toggle = this.wm.togglePopout.bind(this.wm);
        this.wm.togglePopout = (panelId, ...rest) => {
            const tab = tabOf(panelId);
            const win = window.popoutWindows?.[panelId];
            const opening = tab && !(win && !win.closed);
            if (opening) this.prepare(tab);
            const result = toggle(panelId, ...rest);
            if (opening) {
                const opened = window.popoutWindows?.[panelId];
                if (!opened || opened.closed) this.returnToStrip(tab); // bloqueado pelo navegador
                else this.syncGuestButton(tab);
            }
            return result;
        };
        const restore = this.wm.restorePanel.bind(this.wm);
        this.wm.restorePanel = (panelId, ...rest) => {
            const result = restore(panelId, ...rest);
            const tab = tabOf(panelId);
            // Aba que mora no editor (faixa ou coluna) volta para a vaga dela, não para o menu.
            if (tab && this.placed(tab)) this.syncPlaced();
            else if (tab) this.returnToStrip(tab);
            return result;
        };
        // Antes de cada arranjo do editor: abas que entram montam o invólucro; as que saem voltam ao menu.
        this.wm.onBeforeArrange = () => this.syncPlaced();
        this.bindEditorDrop();
    }

    /** A aba está no editor (numa faixa ou coluna), segundo o estado do WorkspaceManager? */
    placed(tab) {
        return isPlaced(this.wm.getColumnState(), tabPanelId(tab));
    }

    /**
     * F2c parte 2c: acerta o invólucro de cada aba com o estado. No editor: sai do modo convidada,
     * o conteúdo vai para o invólucro (o arranjo o leva para a vaga) e o "devolver" leva ao menu.
     * Fora do editor e fora de janela, mas com o invólucro no editor: volta ao menu.
     */
    syncPlaced() {
        Object.keys(TABS).forEach(tab => {
            if (this.inWindow(tab)) return;
            const id = tabPanelId(tab);
            if (this.placed(tab)) {
                this.leaveGuestStrip(tab);
                const wrapper = this.prepare(tab);
                if (!wrapper) return;
                wrapper.classList.add("dock-tab-in-editor");
                if (wrapper.parentElement === this.host) document.querySelector(".workspace")?.appendChild(wrapper);
                const btn = wrapper.querySelector(".tab-panel-return");
                if (btn) {
                    btn.setAttribute("data-tooltip", `Devolver ${TABS[tab].title} ao menu`);
                    btn.onclick = (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        this.sendHome(tab);
                    };
                }
                this.syncGuestButton(tab);
                return;
            }
            const wrapper = document.getElementById(id);
            if (!wrapper || !wrapper.classList.contains("dock-tab-in-editor")) return;
            wrapper.classList.remove("dock-tab-in-editor", "dock-band-member", "dock-band-last", "has-band-w", "dock-growing");
            wrapper.style.removeProperty("width");
            wrapper.style.removeProperty("flex");
            wrapper.style.removeProperty("--dock-band-w");
            const btn = wrapper.querySelector(".tab-panel-return");
            if (btn) {
                btn.onclick = null;
                btn.setAttribute("data-tooltip", `Devolver ao ${TABS[tab].side === "right" ? "Painel Lateral" : "menu da Biblioteca"}`);
            }
            this.returnToStrip(tab, { activate: false });
        });
    }

    /** Leva a aba do editor de volta a um menu ("left" | "right"; padrão: o menu em que ela mora). */
    sendHome(tab, side = null) {
        const state = this.wm.getColumnState();
        const next = panelHome(state, tabPanelId(tab));
        if (!next) return false;
        if (side && side !== (this.strips[tab] || TABS[tab].side)) this.moveToStrip(tab, side, null, { commit: false, activate: false });
        this.wm.setColumnLayout(next.order, next.stacks, next.bands || { top: [], bottom: [] }, next.corners || {});
        this.returnToStrip(tab);
        const where = SIDE_LABEL[this.strips[tab] || TABS[tab].side];
        this.dockDrag?.showToast("undo", `${TABS[tab].title} de volta para ${where}`);
        return true;
    }

    /** Botão direito da faixa: leva a aba para o editor, numa faixa embaixo ou como coluna à direita do centro. */
    placeInEditor(tab, where) {
        const state = this.wm.getColumnState();
        const id = tabPanelId(tab);
        const next = where === "column" ? moveBeside(state, id, CENTER_STAGE, "after") : moveToBand(state, id, "bottom");
        if (!next) return false;
        this.wm.setColumnLayout(next.order, next.stacks, next.bands || { top: [], bottom: [] }, next.corners || {});
        this.dockDrag?.showToast("undo", `${TABS[tab].title} ${where === "column" ? "como coluna do editor" : "numa faixa embaixo"}`);
        return true;
    }

    /**
     * Arrastar o botão da aba (HTML5, o mesmo do reordenar) até o editor: fora dos menus, as zonas
     * do editor mostram a sombra e soltar leva a aba para lá. Sobre os menus, fica como antes
     * (reordenar ou mudar de menu, P14).
     */
    bindEditorDrop() {
        const tabOfDragging = () => {
            const btn = document.querySelector(".tab-btn.dragging");
            if (!btn) return null;
            const tab = btn.dataset.guestTab || tabFromButtonValue(btn.getAttribute("data-tab") || btn.getAttribute("data-right-tab"));
            return tab && TABS[tab] ? { btn, tab } : null;
        };
        const clear = () => {
            this.editorTarget = null;
            this.dockDrag?.clearExternalTarget?.();
        };
        window.addEventListener("dragover", (e) => {
            const d = tabOfDragging();
            // Sobre um menu vale o reordenar/mudar de menu, exceto na borda do editor (F2c parte 2c).
            const overMenu = e.target?.closest?.("#sidebar-left, #sidebar-right") && !this.dockDrag?.isEditorEdge?.(e.clientX, e.clientY);
            if (!d || overMenu) { if (this.editorTarget) clear(); return; }
            const target = this.dockDrag?.resolveTarget(tabPanelId(d.tab), e.clientX, e.clientY);
            if (!target || target.type !== "columns") { if (this.editorTarget) clear(); return; }
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            this.editorTarget = target;
            this.dockDrag.showExternalTarget(target);
        }, true);
        window.addEventListener("drop", (e) => {
            const d = tabOfDragging();
            const target = this.editorTarget;
            clear();
            if (!d || !target) return;
            e.preventDefault();
            e.stopPropagation();
            // Como na mudança de menu: o fim do arrasto devolve a faixa à ordem de antes.
            d.btn.dataset.stripMoved = "true";
            this.dockDrag.applyTarget(target);
        }, true);
        window.addEventListener("dragend", () => { if (this.editorTarget) clear(); }, true);
    }

    isOut(tab) {
        const meta = TABS[tab];
        return !!document.getElementById(meta?.container)?.dataset.dockOut
            || !!this.wm.poppedElements?.[tabPanelId(tab)]?.querySelector?.(`#${meta.container}`);
    }

    /** O invólucro está numa janela destacada (simples ou com vários painéis). */
    inWindow(tab) {
        const id = tabPanelId(tab);
        const wrapper = document.getElementById(id) || this.wm.poppedElements?.[id];
        return !!wrapper && wrapper.ownerDocument !== document;
    }

    /** Monta as abas que estavam no outro menu (sessão anterior). Chamado quando a página assenta. */
    mountSavedStrips() {
        Object.keys(this.strips).forEach(tab => { if (!this.placed(tab)) this.mountGuest(tab, null); });
        // Abas que ficaram no editor (F2c parte 2c): o primeiro arranjo foi antes de o TabPanels existir.
        if (Object.keys(TABS).some(tab => this.placed(tab))) this.wm.reinitSplitters();
        // A aba ativa salva pode ter mudado de menu: cada faixa sem aba ativa ativa a primeira.
        ["left", "right"].forEach(side => {
            const strip = stripEl(side);
            if (strip && !strip.querySelector(".tab-btn.active, .tab-btn.dock-guest-active")) this.activateFirst(strip);
        });
        this.syncPanelTitles();
    }

    /**
     * P14: leva a aba para o menu "side" (antes do botão "before" na faixa, ou no fim).
     * Voltar ao menu de origem desfaz a convidada. Retorna true se mudou algo.
     */
    moveToStrip(tab, side, before = null, { commit = true, activate = true } = {}) {
        const meta = TABS[tab];
        if (!meta || (side !== "left" && side !== "right")) return false;
        const current = this.strips[tab] || meta.side;
        if (current === side) return false;
        if (side === meta.side) {
            delete this.strips[tab];
            this.saveStrips();
            this.removeGuestButton(tab);
            if (!this.inWindow(tab) && !this.placed(tab)) {
                this.returnToStrip(tab, { activate });
                const btn = tabButton(tab);
                if (btn && before && before.parentElement === btn.parentElement) btn.parentElement.insertBefore(btn, before);
            }
        } else {
            this.strips[tab] = side;
            this.saveStrips();
            if (!this.placed(tab)) this.mountGuest(tab, before);
            if (activate && !this.inWindow(tab) && !this.placed(tab)) this.activateGuest(tab);
        }
        this.revealSidebar(tab, side);
        this.syncSidebarVisibility();
        saveStripOrder(stripEl("left"));
        saveStripOrder(stripEl("right"));
        if (commit) {
            this.wm.scheduleLayoutCommit?.();
            this.dockDrag?.showToast("undo", `${meta.title} movida para ${SIDE_LABEL[side]}`);
        }
        return true;
    }

    getStrips() {
        return { ...this.strips };
    }

    /** Aplica o menu de cada aba (desfazer/refazer, workspaces). */
    applyStrips(target) {
        const want = normalizeTabStrips(target);
        Object.keys(TABS).forEach(tab => {
            const side = want[tab] || TABS[tab].side;
            if ((this.strips[tab] || TABS[tab].side) !== side) this.moveToStrip(tab, side, null, { commit: false, activate: false });
        });
    }

    saveStrips() {
        try { localStorage.setItem(STRIPS_KEY, JSON.stringify(this.strips)); } catch (e) {}
    }

    /** Recolhido na mão, o Painel Lateral abre quando recebe uma aba. */
    revealSidebar(tab, side) {
        if (side !== "right") return;
        const sidebar = document.getElementById("sidebar-right");
        const btn = this.strips[tab] ? this.guestButton(tab) : tabButton(tab);
        if (sidebar && window.workspaceManager?.isPanelCollapsed("sidebar-right") && btn && btn.style.display !== "none") {
            this.autoCollapsed = false;
            window.workspaceManager.setPanelCollapsed("sidebar-right", false);
        }
    }

    /** Monta a aba como convidada no outro menu: invólucro no corpo do menu + botão na faixa. */
    mountGuest(tab, before) {
        const side = this.strips[tab];
        const strip = stripEl(side);
        const body = stripBody(side);
        if (!side || !strip || !body) return;
        let btn = this.guestButton(tab);
        if (!btn || btn.parentElement !== strip) {
            btn?.remove();
            btn = this.createGuestButton(tab, side);
        }
        const remembered = this.lastNext?.[tab] ? [...strip.children].find(c => stripKey(c) === this.lastNext[tab]) : null;
        if (before && before.parentElement === strip && before !== btn) strip.insertBefore(btn, before);
        else if (!btn.parentElement && remembered) strip.insertBefore(btn, remembered);
        else if (!btn.parentElement) this.insertBySavedOrder(btn, strip);
        const wrapper = this.prepare(tab);
        if (wrapper && wrapper.ownerDocument === document) {
            wrapper.classList.add("dock-strip-guest");
            wrapper.classList.toggle("dock-strip-guest-nosearch", !this.searchInputs[tab]);
            body.appendChild(wrapper);
        }
        this.syncGuestButton(tab);
    }

    createGuestButton(tab, side) {
        const meta = TABS[tab];
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tab-btn dock-guest-tab-btn";
        btn.dataset.guestTab = tab;
        btn.title = meta.title;
        btn.innerHTML = `<i class="fa-solid ${meta.icon}"></i> <span class="tab-text"></span>`;
        btn.querySelector(".tab-text").textContent = tabButton(tab)?.querySelector(".tab-text")?.textContent || meta.title;
        if (side === "right") btn.style.flex = "1";
        btn.addEventListener("click", () => this.activateGuest(tab));
        bindTabButtonDrag(btn);
        return btn;
    }

    /** Posição salva da convidada na faixa ("guest:<aba>" na ordem do tabsCustomization). */
    insertBySavedOrder(btn, strip) {
        let order = [];
        try { order = JSON.parse(localStorage.getItem(strip.id === "right-tabs" ? "right-tabs-order" : "left-tabs-order") || "[]"); } catch (e) {}
        const idx = order.indexOf(`guest:${btn.dataset.guestTab}`);
        if (idx !== -1) {
            for (const key of order.slice(idx + 1)) {
                const next = [...strip.children].find(c => stripKey(c) === key);
                if (next) { strip.insertBefore(btn, next); return; }
            }
        }
        strip.appendChild(btn);
    }

    guestButton(tab) {
        return document.querySelector(`.tab-btn[data-guest-tab="${tab}"]`);
    }

    removeGuestButton(tab) {
        const btn = this.guestButton(tab);
        if (!btn) return;
        const strip = btn.parentElement;
        const wasActive = btn.classList.contains("dock-guest-active");
        // Lembra o vizinho: refazer põe a aba de volta no mesmo lugar da faixa.
        this.lastNext = this.lastNext || {};
        this.lastNext[tab] = btn.nextElementSibling ? stripKey(btn.nextElementSibling) : null;
        btn.remove();
        if (wasActive) this.activateFirst(strip);
        this.syncSidebarVisibility();
    }

    /** Botão da convidada só aparece enquanto ela está no menu (numa janela, some). */
    syncGuestButton(tab) {
        const btn = this.guestButton(tab);
        if (!btn) return;
        const away = !this.strips[tab] || this.inWindow(tab) || this.placed(tab);
        btn.style.display = away ? "none" : "";
        if (away && btn.classList.contains("dock-guest-active")) {
            btn.classList.remove("dock-guest-active");
            this.activateFirst(btn.parentElement);
        }
        this.syncSidebarVisibility();
    }

    /** O invólucro vai para uma janela: sai do modo convidada (a classe o esconderia lá). */
    leaveGuestStrip(tab) {
        const wrapper = document.getElementById(tabPanelId(tab));
        if (!wrapper || !wrapper.classList.contains("dock-strip-guest")) return;
        wrapper.classList.remove("dock-strip-guest", "dock-guest-active", "dock-strip-guest-nosearch");
    }

    /** Ativa a primeira aba visível da faixa (quando a ativa sai). */
    activateFirst(strip) {
        if (!strip) return;
        const next = [...strip.querySelectorAll(".tab-btn")].find(b => b.style.display !== "none" && !b.dataset.dockOut);
        next?.click();
    }

    /** Mostra a convidada no seu menu, escondendo o conteúdo da aba nativa ativa. */
    activateGuest(tab) {
        const side = this.strips[tab];
        const btn = this.guestButton(tab);
        const wrapper = document.getElementById(tabPanelId(tab));
        if (!side || !btn || !wrapper || !wrapper.classList.contains("dock-strip-guest")) return;
        const strip = stripEl(side);
        strip.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active", "dock-guest-active"));
        this.deactivateGuests(side);
        if (side === "left") {
            document.querySelectorAll(".sidebar-left .tab-content").forEach(c => { if (!c.dataset.dockOut) c.classList.remove("active"); });
            const filterBar = document.getElementById("library-filter-bar");
            if (filterBar) filterBar.style.display = "none";
            document.getElementById("sidebar-left")?.setAttribute("data-active-tab", tabPanelId(tab));
        } else {
            Object.values(RIGHT_TABS).forEach(m => {
                const c = document.getElementById(m.container);
                if (c && !c.dataset.dockOut) c.style.display = "none";
            });
        }
        btn.classList.add("dock-guest-active");
        wrapper.classList.add("dock-guest-active");
        const body = stripBody(side);
        if (body) body.scrollTop = 0;
        if (TABS[tab].side === "left" || tab === "index" || tab === "docreader") this.render(tab);
        this.syncPanelTitles();
        window.dispatchEvent(new Event("resize"));
    }

    deactivateGuests(side) {
        stripEl(side)?.querySelectorAll(".dock-guest-tab-btn.dock-guest-active").forEach(b => b.classList.remove("dock-guest-active"));
        stripBody(side)?.querySelectorAll(":scope > .dock-strip-guest.dock-guest-active").forEach(w => w.classList.remove("dock-guest-active"));
    }

    /** Monta o invólucro da aba (no contêiner escondido) e move o conteúdo da aba para dentro. */
    prepare(tab) {
        const meta = TABS[tab];
        const id = tabPanelId(tab);
        let wrapper = document.getElementById(id) || this.wm.poppedElements?.[id];
        if (wrapper && wrapper.ownerDocument !== document) return wrapper; // já está numa janela
        // Fora da página, o togglePopout acharia que o painel já está destacado e o "reacoplaria".
        if (wrapper && !wrapper.isConnected) this.host.appendChild(wrapper);
        const content = document.getElementById(meta.container);
        if (!content) return null;
        if (!wrapper) {
            wrapper = document.createElement("section");
            wrapper.id = id;
            wrapper.className = "tab-panel glassmorphism";
            wrapper.innerHTML = `
                <div class="tab-panel-header">
                    <h2><i class="fa-solid ${meta.icon}"></i> <span class="header-title-text"></span></h2>
                    <button type="button" class="btn-icon tab-panel-return" id="btn-popout-${id}" data-tooltip="Devolver ao ${meta.side === "right" ? "Painel Lateral" : "menu da Biblioteca"}"><i class="fa-solid fa-down-left-and-up-right-to-center"></i></button>
                </div>
                <div class="tab-panel-body"></div>`;
            wrapper.querySelector(".header-title-text").textContent = meta.title;
            if (meta.search) {
                const input = document.createElement("input");
                input.type = "search";
                input.className = "tab-panel-search";
                input.placeholder = meta.search;
                input.setAttribute("aria-label", meta.search);
                input.addEventListener("input", () => {
                    clearTimeout(this._searchTimer);
                    this._searchTimer = setTimeout(() => this.render(tab), 180);
                });
                wrapper.querySelector(".tab-panel-header").insertBefore(input, wrapper.querySelector(".tab-panel-return"));
                this.searchInputs[tab] = input;
            }
            this.host.appendChild(wrapper);
            this.dockDrag?.addHandle(id, wrapper.querySelector(".tab-panel-header"));
        }
        if (!content.dataset.dockOut) {
            this.homes[tab] = { parent: content.parentNode, next: content.nextSibling };
            content.dataset.dockOut = "true";
            this.setButtonHidden(tab, true);
            wrapper.querySelector(".tab-panel-body").appendChild(content);
            if (meta.side === "right") content.style.display = "flex";
            else content.classList.add("dock-tab-out");
            this.render(tab);
        }
        return wrapper;
    }

    /** Conteúdo das abas da Biblioteca só renderiza quando a aba fica ativa: renderiza ao destacar. */
    render(tab) {
        try {
            if (tab === "themes") {
                const pm = window.panelsManager;
                if (pm?.allThemes) pm.renderThemesList(); else pm?.loadThemes?.();
            } else if (tab === "faces") {
                const fm = window.FaceManager;
                if (fm?.allClusters) fm.renderFaceClusters(); else fm?.loadFaceClusters?.();
            } else if (tab === "titles") {
                window.TITLES_TAB?.render?.();
            } else if (tab === "docs") {
                const lib = window.libraryInstance;
                if (lib?.allDocuments) lib.renderDocuments(lib.allDocuments);
            } else if (tab === "index") {
                window.SEQUENCE_INDEX?.render?.({ force: true });
            } else if (tab === "docreader") {
                window.DOC_READER?.render?.();
            }
        } catch (err) {
            console.warn(`[TabPanels] Falha ao renderizar ${tab}:`, err);
        }
    }

    /** Ganchos dos módulos quando a aba chega numa janela (modais e atalhos dos Rostos, contêineres). */
    onWindowReady(tab, win) {
        if (!win || win.closed) return;
        try {
            if (tab === "faces") window.FaceManager?.onPopoutReady?.(win);
            else if (tab === "titles") window.TITLES_TAB?.onPopoutReady?.(win);
            else if (tab === "themes") window.panelsManager?.onLibraryPopoutReady?.(win);
            else if (tab === "index") window.SEQUENCE_INDEX?.onPopoutReady?.(win);
            else if (tab === "docreader") window.DOC_READER?.onPopoutReady?.(win);
        } catch (err) {
            console.warn(`[TabPanels] Gancho de janela de ${tab} falhou:`, err);
        }
    }

    /** Devolve o conteúdo da aba à faixa do seu menu e ativa a aba. */
    returnToStrip(tab, { activate = true } = {}) {
        const meta = TABS[tab];
        const content = document.getElementById(meta.container)
            || this.wm.poppedElements?.[tabPanelId(tab)]?.querySelector(`#${meta.container}`);
        if (!content) return;
        if (this.strips[tab]) {
            // P14: a aba mora no outro menu: volta para lá como convidada.
            const wrapper = this.wm.poppedElements?.[tabPanelId(tab)] || document.getElementById(tabPanelId(tab));
            if (wrapper && wrapper.ownerDocument !== document) document.adoptNode(wrapper);
            if (meta.side === "left") this.restoredHooks(tab);
            this.mountGuest(tab, null);
            if (activate) this.activateGuest(tab);
            return;
        }
        if (content.ownerDocument !== document) {
            // Ainda na janela destacada (ex.: restauração interrompida): traz de volta primeiro.
            document.adoptNode(content);
        }
        const home = this.homes[tab];
        if (home && home.parent) {
            if (home.next && home.next.parentNode === home.parent) home.parent.insertBefore(content, home.next);
            else home.parent.appendChild(content);
        }
        const wasOut = !!content.dataset.dockOut;
        delete content.dataset.dockOut;
        if (meta.side === "right") content.style.display = "none";
        else content.classList.remove("dock-tab-out");
        this.setButtonHidden(tab, false);
        // O invólucro fica guardado no contêiner escondido (reaproveitado ao destacar de novo).
        const wrapper = document.getElementById(tabPanelId(tab)) || this.wm.poppedElements?.[tabPanelId(tab)];
        if (wrapper && wrapper.ownerDocument === document) {
            wrapper.classList.remove("dock-strip-guest", "dock-guest-active", "dock-strip-guest-nosearch");
            this.host.appendChild(wrapper);
        }
        const input = this.searchInputs[tab];
        if (input) input.value = "";
        if (wasOut && meta.side === "left") this.restoredHooks(tab);
        if (activate) tabButton(tab)?.click();
    }

    restoredHooks(tab) {
        try {
            if (tab === "faces") window.FaceManager?.onPopoutRestored?.();
            else if (tab === "titles") window.TITLES_TAB?.onPopoutRestored?.();
            else if (tab === "themes") window.panelsManager?.onLibraryPopoutRestored?.();
        } catch (err) {}
    }

    setButtonHidden(tab, hidden) {
        const btn = tabButton(tab);
        if (!btn) return;
        const strip = btn.parentElement;
        if (hidden) {
            btn.dataset.dockOut = "true";
            btn.style.display = "none";
            // Se era a aba ativa, ativa a próxima que continua na faixa.
            if (btn.classList.contains("active")) {
                const next = [...strip.querySelectorAll(".tab-btn")].find(b => b !== btn && b.style.display !== "none");
                next?.click();
            }
        } else {
            delete btn.dataset.dockOut;
            btn.style.display = "";
        }
        if (TABS[tab].side === "right") this.syncSidebarVisibility();
    }

    /** Título do cabeçalho dos dois menus (Biblioteca e Painel Lateral) conforme a aba ativa. */
    syncPanelTitles() {
        this.syncMenuTitle("left");
        this.syncMenuTitle("right");
    }

    /** Aba ativa e visível na faixa do menu (nativa ou convidada); null = Mídias ou nenhuma. */
    activeMenuTab(strip) {
        const btn = strip && [...strip.querySelectorAll(".tab-btn.active, .tab-btn.dock-guest-active")]
            .find(b => !b.dataset.dockOut && b.style.display !== "none");
        if (!btn) return null;
        if (btn.dataset.guestTab) return TABS[btn.dataset.guestTab] ? btn.dataset.guestTab : null;
        return tabFromButtonValue(btn.getAttribute("data-right-tab") || btn.getAttribute("data-tab"));
    }

    syncMenuTitle(side) {
        const panelId = side === "right" ? "sidebar-right" : "sidebar-left";
        const sidebar = document.getElementById(panelId) || this.wm?.findPanelElement?.(panelId);
        if (!sidebar) return;
        const tab = this.activeMenuTab(sidebar.querySelector(side === "right" ? "#right-tabs" : "#left-tabs"));
        const meta = tab ? TABS[tab] : null;
        const head = meta
            ? { full: MENU_TITLES[tab]?.full || meta.title, short: MENU_TITLES[tab]?.short || meta.title, icon: meta.icon }
            : MENU_HOME[side];
        // Na Biblioteca o cabeçalho é o #library-sidebar-header (o Painel de Mídia tem o seu, com o nome da mídia).
        const h2 = sidebar.querySelector(side === "right" ? ".sidebar-header h2" : "#library-sidebar-header h2");
        const titleSpan = h2?.querySelector(".header-title-text");
        if (titleSpan) {
            const fullEl = titleSpan.querySelector(".text-full");
            const shortEl = titleSpan.querySelector(".text-short");
            if (fullEl) fullEl.textContent = head.full;
            if (shortEl) shortEl.textContent = head.short;
            if (!fullEl && !shortEl) titleSpan.textContent = head.full;
        }
        // Troca só o glifo (fa-xxx); mantém fa-solid e classes próprias (ex.: header-folder-icon).
        const icon = h2?.querySelector(":scope > i");
        if (icon && !icon.classList.contains(head.icon)) {
            [...icon.classList].filter(c => c.startsWith("fa-") && c !== "fa-solid").forEach(c => icon.classList.remove(c));
            icon.classList.add(head.icon);
        }
        if (side === "right") {
            document.getElementById("reopen-right")?.setAttribute("data-tooltip", `Expandir ${head.full}`);
        }
    }

    /**
     * Decisão do plano: o Painel Lateral some quando todas as abas saem para janelas e volta
     * quando uma aba volta. Usa o recolher que já existe (divisores e linhas restauradoras cuidam do resto).
     * (A Biblioteca nunca fica vazia: a Mídias não sai.)
     */
    syncSidebarVisibility() {
        this.syncRightSidebarTitle();
        const sidebar = document.getElementById("sidebar-right");
        if (!sidebar || sidebar.ownerDocument !== document) return;
        const anyLeft = [...document.querySelectorAll("#right-tabs .tab-btn")].some(b => !b.dataset.dockOut && b.style.display !== "none");
        const wm = window.workspaceManager;
        if (!wm) return;
        const collapsed = wm.isPanelCollapsed("sidebar-right");
        if (!anyLeft && !collapsed) {
            // auto: recolhido pelo editor, não vai para o estado salvo.
            this.autoCollapsed = true;
            wm.setPanelCollapsed("sidebar-right", true, { auto: true });
        } else if (anyLeft && collapsed && this.autoCollapsed) {
            this.autoCollapsed = false;
            wm.setPanelCollapsed("sidebar-right", false);
        }
    }

    /** Destaca a aba numa janela nova (menu da faixa ou arrasto). Precisa do gesto do usuário. */
    tearOff(tab, screenX, screenY) {
        const id = tabPanelId(tab);
        this.wm.togglePopout(id);
        const win = window.popoutWindows?.[id];
        if (win && !win.closed) {
            if (Number.isFinite(screenX) && Number.isFinite(screenY) && (screenX || screenY)) {
                try { win.moveTo(Math.round(screenX - 60), Math.round(screenY - 16)); } catch (e) {}
            }
            this.dockDrag?.showToast("undo", `${TABS[tab].title} destacada em nova janela`);
            return true;
        }
        this.dockDrag?.showActionToast(`O navegador bloqueou a janela de ${TABS[tab].title}.`, "Abrir em janela", () => this.tearOff(tab));
        return false;
    }

    /**
     * Fim do arrasto de uma aba da faixa (HTML5, o mesmo do reordenar): solta fora do editor =
     * destacar; sobre uma janela destacada = juntar. Dentro do editor: só reordena (como antes).
     */
    onTabDragEnd(tab, e) {
        if (!TABS[tab]) return false;
        const sx = e.screenX, sy = e.screenY;
        if (!sx && !sy) return false;
        const insideMain = sx >= window.screenX && sx <= window.screenX + window.outerWidth
            && sy >= window.screenY && sy <= window.screenY + window.outerHeight;
        const id = tabPanelId(tab);
        const join = this.dockDrag?.findJoinTarget(id, sx, sy);
        if (join) {
            this.prepare(tab);
            const ok = this.wm.joinIntoWindow(join.win, id, join.position, join.arrangement);
            if (ok) this.dockDrag.showToast("undo", `Janela destacada: ${join.label}`);
            else this.returnToStrip(tab);
            return ok;
        }
        if (insideMain) return false;
        return this.tearOff(tab, sx, sy);
    }

    /** Aba pedida pela faixa (ex.: busca muda para "search") mas ela está numa janela: foca a janela. */
    focus(tab) {
        if (this.strips[tab] && !this.inWindow(tab)) {
            this.activateGuest(tab); // P14: aba no outro menu: mostra ela lá
            return;
        }
        try { window.popoutWindows?.[tabPanelId(tab)]?.focus(); } catch (e) {}
    }
}
