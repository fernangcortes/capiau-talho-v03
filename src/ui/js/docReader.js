// Leitor de Documentos (Bloco 5J)
// Exibe roteiros, créditos, escaletas e notas do projeto com destaque de trecho,
// índice lateral de cenas, busca interna (case/acento-insensível) e cópia rápida.

import { STATE } from "./state.js";
import { CapIAuAPI } from "./api.js";

const DOC_TYPE_META = {
    script: { label: "Roteiro", icon: "fa-scroll" },
    credits: { label: "Créditos", icon: "fa-file-lines" },
    outline: { label: "Escaleta", icon: "fa-list-ol" },
    notes: { label: "Notas", icon: "fa-clipboard" },
    other: { label: "Outro", icon: "fa-file-lines" }
};

export function escapeHtml(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/**
 * Normaliza texto para busca case- e acento-insensível.
 */
export function normalizeForSearch(str) {
    if (!str) return "";
    return String(str)
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
}

/**
 * Constrói fluxo normalizado preservando mapeamento exato de cada caractere
 * para o índice original em `content`.
 */
function buildCharMap(content) {
    const src = String(content ?? "");
    let norm = "";
    const starts = [];
    const ends = [];

    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        // Trata pares substitutos (ex.: emojis) como uma unidade.
        const isHigh = ch.charCodeAt(0) >= 0xd800 && ch.charCodeAt(0) <= 0xdbff;
        const unit = isHigh && i + 1 < src.length ? ch + src[i + 1] : ch;
        const origStart = i;
        const origEnd = origStart + unit.length;
        if (unit.length === 2) i++;

        const cleaned = normalizeForSearch(unit);
        for (let k = 0; k < cleaned.length; k++) {
            norm += cleaned[k];
            starts.push(origStart);
            ends.push(origEnd);
        }
    }
    return { norm, starts, ends };
}

/**
 * Fluxo normalizado com espaços/quebras colapsados em um único espaço,
 * preservando os offsets originais `[starts[k], ends[k])` em `content`.
 */
function buildCompactStream(content) {
    const src = String(content ?? "");
    let norm = "";
    const starts = [];
    const ends = [];
    let inSpace = false;

    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        const isHigh = ch.charCodeAt(0) >= 0xd800 && ch.charCodeAt(0) <= 0xdbff;
        const unit = isHigh && i + 1 < src.length ? ch + src[i + 1] : ch;
        const origStart = i;
        const origEnd = origStart + unit.length;
        if (unit.length === 2) i++;

        if (/\s/.test(unit)) {
            if (!norm.length) continue; // ignora espaços iniciais
            if (inSpace) {
                ends[ends.length - 1] = origEnd;
            } else {
                norm += " ";
                starts.push(origStart);
                ends.push(origEnd);
                inSpace = true;
            }
            continue;
        }

        const cleaned = normalizeForSearch(unit);
        if (!cleaned) continue;
        inSpace = false;
        for (let k = 0; k < cleaned.length; k++) {
            norm += cleaned[k];
            starts.push(origStart);
            ends.push(origEnd);
        }
    }

    while (norm.endsWith(" ")) {
        norm = norm.slice(0, -1);
        starts.pop();
        ends.pop();
    }

    return { norm, starts, ends };
}

function normalizeCompact(str) {
    return normalizeForSearch(str).replace(/\s+/g, " ").trim();
}

/**
 * Quebra o documento em parágrafos por `\n\n` (ou `\r\n\r\n`),
 * preservando `{ paraIdx, text, charStart, charEnd }`.
 */
export function buildDocumentParagraphs(content) {
    const src = String(content ?? "");
    if (!src) return [];

    const paragraphs = [];
    const sepRegex = /\r?\n\r?\n/g;
    let cursor = 0;
    let paraIdx = 0;
    let match;

    while ((match = sepRegex.exec(src)) !== null) {
        const raw = src.slice(cursor, match.index);
        paragraphs.push({
            paraIdx,
            text: raw,
            charStart: cursor,
            charEnd: match.index
        });
        paraIdx++;
        cursor = match.index + match[0].length;
    }

    if (cursor <= src.length) {
        paragraphs.push({
            paraIdx,
            text: src.slice(cursor),
            charStart: cursor,
            charEnd: src.length
        });
    }

    return paragraphs;
}

/**
 * Resolve o intervalo `{ start, end, source }` de um trecho no documento.
 * 1. Usa `char_start`/`char_end` se válidos e consistentes com `text`.
 * 2. Fallback textual (normalizado, ignorando acentos/case e múltiplos espaços/quebras).
 * 3. Fallback por `para_idx`.
 */
export function resolveExcerptRange(content, { char_start, char_end, para_idx, text } = {}) {
    const src = String(content ?? "");
    if (!src) return null;

    const textNorm = typeof text === "string" ? normalizeCompact(text) : "";
    const hasSubstantialText = textNorm.length >= 8;

    // 1. Offset direto com validação de consistência quando há texto substancial
    if (
        Number.isInteger(char_start) &&
        Number.isInteger(char_end) &&
        char_start >= 0 &&
        char_end > char_start &&
        char_end <= src.length
    ) {
        if (!hasSubstantialText) {
            return { start: char_start, end: char_end, source: "offset" };
        }
        const sliceNorm = normalizeCompact(src.slice(char_start, char_end));
        const probe = textNorm.slice(0, Math.min(24, textNorm.length));
        const matches =
            sliceNorm === textNorm ||
            sliceNorm.includes(textNorm) ||
            textNorm.includes(sliceNorm) ||
            (probe.length >= 8 && sliceNorm.includes(probe));
        if (matches) {
            return { start: char_start, end: char_end, source: "offset" };
        }
    }

    // 2. Fallback por texto normalizado (suporta múltiplos espaços e quebras)
    if (textNorm.length > 0) {
        const stream = buildCompactStream(src);
        const candidates = [textNorm];
        if (textNorm.length > 60) {
            candidates.push(textNorm.slice(0, 60).trim());
        }
        if (textNorm.length > 32) {
            candidates.push(textNorm.slice(0, 32).trim());
        }
        const firstLine = normalizeCompact(String(text).split(/\r?\n/)[0] || "");
        if (firstLine.length >= 12 && !candidates.includes(firstLine)) {
            candidates.push(firstLine);
        }

        for (const needle of candidates) {
            if (!needle) continue;
            const idx = stream.norm.indexOf(needle);
            if (idx !== -1) {
                const start = stream.starts[idx];
                const end = stream.ends[idx + needle.length - 1];
                if (Number.isInteger(start) && Number.isInteger(end) && end > start) {
                    return { start, end, source: "text" };
                }
            }
        }
    }

    // 3. Fallback por índice de parágrafo
    if (Number.isInteger(para_idx) && para_idx >= 0) {
        const paras = buildDocumentParagraphs(src);
        const found = paras.find(p => p.paraIdx === para_idx && p.charEnd > p.charStart);
        if (found) {
            return { start: found.charStart, end: found.charEnd, source: "para" };
        }
    }

    return null;
}

/**
 * Busca todas as ocorrências não-sobrepostas de `query` em `content`,
 * ignorando maiúsculas/minúsculas e acentos, retornando `{ start, end }[]`.
 */
export function findMatchesInDocument(content, query) {
    const src = String(content ?? "");
    const needle = normalizeForSearch(query).trim();
    if (!src || !needle) return [];

    const { norm, starts, ends } = buildCharMap(src);
    const matches = [];
    let from = 0;

    while (from <= norm.length - needle.length) {
        const idx = norm.indexOf(needle, from);
        if (idx === -1) break;
        const start = starts[idx];
        const end = ends[idx + needle.length - 1];
        if (Number.isInteger(start) && Number.isInteger(end) && end > start) {
            matches.push({ start, end });
        }
        from = idx + Math.max(1, needle.length);
    }

    return matches;
}

/**
 * Renderiza `content` com HTML escapado e `<mark>` nos intervalos informados,
 * lidando corretamente com sobreposições entre destaque principal e busca interna.
 */
export function renderHighlightedContent(content, primaryRange, searchMatches = [], activeMatchIndex = -1) {
    const src = String(content ?? "");
    if (!src) return "";

    const validPrimary = (primaryRange && Number.isInteger(primaryRange.start) && Number.isInteger(primaryRange.end) && primaryRange.end > primaryRange.start)
        ? {
            start: Math.max(0, Math.min(src.length, primaryRange.start)),
            end: Math.max(0, Math.min(src.length, primaryRange.end))
        }
        : null;

    const validMatches = (Array.isArray(searchMatches) ? searchMatches : [])
        .map((m, idx) => ({
            idx,
            start: Math.max(0, Math.min(src.length, m.start)),
            end: Math.max(0, Math.min(src.length, m.end))
        }))
        .filter(m => m.end > m.start);

    if (!validPrimary && validMatches.length === 0) {
        return escapeHtml(src);
    }

    const cuts = new Set([0, src.length]);
    if (validPrimary) {
        cuts.add(validPrimary.start);
        cuts.add(validPrimary.end);
    }
    for (const m of validMatches) {
        cuts.add(m.start);
        cuts.add(m.end);
    }

    const points = [...cuts].sort((a, b) => a - b);
    let html = "";
    let primaryMarked = false;
    const markedMatches = new Set();

    for (let i = 0; i < points.length - 1; i++) {
        const segStart = points[i];
        const segEnd = points[i + 1];
        if (segEnd <= segStart) continue;

        const textEsc = escapeHtml(src.slice(segStart, segEnd));
        const inPrimary = validPrimary && segStart >= validPrimary.start && segEnd <= validPrimary.end;
        const matchObj = validMatches.find(m => segStart >= m.start && segEnd <= m.end);

        if (!inPrimary && !matchObj) {
            html += textEsc;
            continue;
        }

        const classes = [];
        const attrs = [];
        if (inPrimary) {
            classes.push("doc-reader-hit");
            if (!primaryMarked) {
                attrs.push('data-doc-hit="primary"');
                primaryMarked = true;
            }
        }
        if (matchObj) {
            classes.push("doc-reader-search-hit");
            if (matchObj.idx === activeMatchIndex) classes.push("active");
            if (!markedMatches.has(matchObj.idx)) {
                attrs.push(`data-doc-match-idx="${matchObj.idx}"`);
                markedMatches.add(matchObj.idx);
            }
        }
        html += `<mark class="${classes.join(" ")}"${attrs.length ? " " + attrs.join(" ") : ""}>${textEsc}</mark>`;
    }

    return html;
}

export class DocReader {
    constructor() {
        this.cache = new Map(); // docId -> doc payload
        this.projectDocs = [];
        this.projectDocsProjectId = null;
        this.activeDocId = null;
        this.activeDoc = null;
        this.activeRange = null;
        this.activeSceneId = null;
        this.scenesOpen = true;
        this._userToggledScenes = false;
        this.searchQuery = "";
        this.searchMatches = [];
        this.activeMatchIndex = -1;
        this.loading = false;
        this.error = null;
        this._initialized = false;
        this._searchTimer = null;
        this._boundContainers = new WeakSet();
    }

    init() {
        if (this._initialized || typeof window === "undefined") return;
        this._initialized = true;

        STATE.on?.("projectChanged", (projectId) => {
            if (projectId !== this.projectDocsProjectId) {
                this.invalidateProject();
                this.render();
            }
        });

        this.render();
    }

    invalidateProject() {
        this.cache.clear();
        this.projectDocs = [];
        this.projectDocsProjectId = null;
        this.activeDocId = null;
        this.activeDoc = null;
        this.activeRange = null;
        this.activeSceneId = null;
        this.searchMatches = [];
        this.activeMatchIndex = -1;
        this.error = null;
    }

    invalidateDocument(docId) {
        this.cache.delete(Number(docId));
    }

    _root() {
        if (typeof document === "undefined") return null;
        if (typeof window !== "undefined" && window.popoutWindows) {
            for (const name in window.popoutWindows) {
                const win = window.popoutWindows[name];
                if (win && !win.closed) {
                    try {
                        const el = win.document?.getElementById("doc-reader-container");
                        if (el) return el;
                    } catch {}
                }
            }
        }
        return document.getElementById("doc-reader-container");
    }

    _activateTab() {
        if (typeof document === "undefined") return;
        if (window.expandRightPanel) window.expandRightPanel();

        const tp = window.tabPanels;
        if (tp?.inWindow?.("docreader")) {
            tp.focus("docreader");
            return;
        }
        if (tp?.strips?.docreader && !tp.inWindow?.("docreader")) {
            tp.activateGuest("docreader");
            return;
        }
        const btn = document.getElementById("btn-tab-docreader");
        if (btn && btn.style.display !== "none" && !btn.dataset.dockOut) {
            btn.click();
            return;
        }
        STATE.currentRightTab = "docreader";
        STATE.emit?.("rightTabChanged", "docreader");
    }

    async _ensureProjectDocs(projectId, force = false) {
        const pid = Number(projectId || STATE.currentProjectId || 0);
        if (!pid) return [];
        if (!force && this.projectDocsProjectId === pid && this.projectDocs.length > 0) {
            return this.projectDocs;
        }
        try {
            const docs = await CapIAuAPI.fetchDocuments(pid);
            this.projectDocs = Array.isArray(docs) ? docs : [];
            this.projectDocsProjectId = pid;
        } catch (err) {
            console.warn("[DocReader] Falha ao listar documentos do projeto:", err);
        }
        return this.projectDocs;
    }

    async openDocument(docId, opts = {}) {
        const numericId = Number(docId);
        if (!Number.isFinite(numericId) || numericId <= 0) return null;

        this._activateTab();
        this.activeDocId = numericId;
        this.error = null;
        this.activeSceneId = null;

        const cached = this.cache.get(numericId);
        const shouldFetch =
            !cached ||
            opts.forceReload === true ||
            (opts.content_hash && cached.content_hash && cached.content_hash !== opts.content_hash);

        if (shouldFetch) {
            this.loading = true;
            this.render();
            try {
                const doc = await CapIAuAPI.fetchDocument(numericId);
                if (this.activeDocId !== numericId) return doc;
                this.cache.set(numericId, doc);
                this.activeDoc = doc;
            } catch (err) {
                if (this.activeDocId !== numericId) return null;
                this.loading = false;
                this.activeDoc = null;
                this.error = err?.message || "Não foi possível carregar o documento.";
                this.render();
                return null;
            } finally {
                this.loading = false;
            }
        } else {
            this.activeDoc = cached;
        }

        const doc = this.activeDoc;
        const pid = doc?.project_id || STATE.currentProjectId;
        if (pid) {
            this._ensureProjectDocs(pid).then(() => {
                this._syncDocSelect();
            });
        }

        const content = String(doc?.content ?? "");
        const hasExcerptTarget =
            Number.isInteger(opts.char_start) ||
            Number.isInteger(opts.para_idx) ||
            (typeof opts.text === "string" && opts.text.trim().length > 0);

        this.activeRange = hasExcerptTarget
            ? resolveExcerptRange(content, {
                char_start: opts.char_start,
                char_end: opts.char_end,
                para_idx: opts.para_idx,
                text: opts.text
            })
            : null;

        if (opts.scene_id !== undefined && opts.scene_id !== null) {
            this.activeSceneId = opts.scene_id;
        }

        // Mantém busca interna se o usuário já digitou algo ou se veio query
        if (typeof opts.searchQuery === "string") {
            this.searchQuery = opts.searchQuery;
        }
        this.searchMatches = this.searchQuery ? findMatchesInDocument(content, this.searchQuery) : [];
        this.activeMatchIndex = this.searchMatches.length > 0 ? 0 : -1;

        this.render({ scrollToTarget: true });
        return doc;
    }

    onPopoutReady(_win) {
        this.render({ scrollToTarget: false });
    }

    _syncDocSelect() {
        const root = this._root();
        const select = root?.querySelector(".doc-reader-select");
        if (!select) return;

        const list = [...this.projectDocs];
        if (this.activeDoc && !list.some(d => Number(d.id) === Number(this.activeDoc.id))) {
            list.unshift(this.activeDoc);
        }

        select.innerHTML = list.length
            ? list.map(d => {
                const selected = Number(d.id) === Number(this.activeDocId) ? " selected" : "";
                return `<option value="${Number(d.id)}"${selected}>${escapeHtml(d.filename || `Documento #${d.id}`)}</option>`;
            }).join("")
            : `<option value="">Nenhum documento</option>`;
    }

    _bindContainerShortcuts(root) {
        if (!root || this._boundContainers.has(root)) return;
        this._boundContainers.add(root);

        root.addEventListener("keydown", (e) => {
            if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === "f") {
                e.preventDefault();
                e.stopPropagation();
                const input = root.querySelector(".doc-reader-search-input");
                if (input) {
                    input.focus();
                    input.select();
                }
            }
        });
    }

    _runInternalSearch(query, { focusInput = false } = {}) {
        this.searchQuery = String(query ?? "");
        const content = String(this.activeDoc?.content ?? "");
        this.searchMatches = this.searchQuery.trim()
            ? findMatchesInDocument(content, this.searchQuery)
            : [];
        this.activeMatchIndex = this.searchMatches.length > 0 ? 0 : -1;
        this._renderBodyAndCounter();
        if (this.activeMatchIndex >= 0) {
            this._scrollToActiveMatch();
        }
        if (focusInput) {
            this._root()?.querySelector(".doc-reader-search-input")?.focus();
        }
    }

    _stepMatch(delta) {
        if (!this.searchMatches.length) return;
        const len = this.searchMatches.length;
        this.activeMatchIndex = (this.activeMatchIndex + delta + len) % len;
        this._renderBodyAndCounter();
        this._scrollToActiveMatch();
    }

    _scrollToActiveMatch() {
        const root = this._root();
        const el = root?.querySelector(`[data-doc-match-idx="${this.activeMatchIndex}"]`);
        if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    }

    _scrollToPrimaryHit() {
        const root = this._root();
        const el = root?.querySelector('[data-doc-hit="primary"]');
        if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    }

    _renderBodyAndCounter() {
        const root = this._root();
        if (!root) return;

        const counter = root.querySelector(".doc-reader-match-count");
        if (counter) {
            counter.textContent = this.searchMatches.length > 0
                ? `${this.activeMatchIndex + 1}/${this.searchMatches.length}`
                : "0/0";
        }

        const prevBtn = root.querySelector(".doc-reader-btn-prev");
        const nextBtn = root.querySelector(".doc-reader-btn-next");
        const disabled = this.searchMatches.length === 0;
        if (prevBtn) prevBtn.disabled = disabled;
        if (nextBtn) nextBtn.disabled = disabled;

        const contentEl = root.querySelector(".doc-reader-text");
        if (contentEl && this.activeDoc) {
            contentEl.innerHTML = renderHighlightedContent(
                this.activeDoc.content ?? "",
                this.activeRange,
                this.searchMatches,
                this.activeMatchIndex
            );
        }
    }

    async _copyExcerpt(btn) {
        const root = this._root();
        const doc = this.activeDoc;
        if (!doc) return;

        const win = root?.ownerDocument?.defaultView || window;
        let textToCopy = "";
        const sel = win?.getSelection?.();
        const bodyEl = root?.querySelector(".doc-reader-body");
        if (sel && !sel.isCollapsed && bodyEl && bodyEl.contains(sel.anchorNode)) {
            textToCopy = sel.toString();
        } else if (this.activeRange) {
            textToCopy = String(doc.content ?? "").slice(this.activeRange.start, this.activeRange.end);
        } else if (this.activeMatchIndex >= 0 && this.searchMatches[this.activeMatchIndex]) {
            const m = this.searchMatches[this.activeMatchIndex];
            textToCopy = String(doc.content ?? "").slice(m.start, m.end);
        } else {
            textToCopy = String(doc.content ?? "");
        }

        if (!textToCopy.trim()) {
            window.showToast?.("Nada para copiar.", "info");
            return;
        }

        try {
            if (navigator?.clipboard?.writeText) {
                await navigator.clipboard.writeText(textToCopy);
            } else {
                const ta = root.ownerDocument.createElement("textarea");
                ta.value = textToCopy;
                ta.style.position = "fixed";
                ta.style.opacity = "0";
                root.ownerDocument.body.appendChild(ta);
                ta.select();
                root.ownerDocument.execCommand("copy");
                ta.remove();
            }
            if (btn) {
                const oldHtml = btn.innerHTML;
                btn.innerHTML = '<i class="fa-solid fa-check"></i>';
                btn.classList.add("is-copied");
                setTimeout(() => {
                    btn.innerHTML = oldHtml;
                    btn.classList.remove("is-copied");
                }, 1500);
            }
            window.showToast?.("Trecho copiado para a área de transferência.", "success");
        } catch (err) {
            console.warn("[DocReader] Falha ao copiar trecho:", err);
            window.showToast?.("Não foi possível copiar o trecho.", "error");
        }
    }

    render({ scrollToTarget = false } = {}) {
        const root = this._root();
        if (!root) return;
        this._bindContainerShortcuts(root);

        if (this.loading) {
            root.innerHTML = `
                <div class="doc-reader-empty">
                    <i class="fa-solid fa-circle-notch fa-spin"></i>
                    <span>Carregando documento...</span>
                </div>`;
            return;
        }

        if (this.error) {
            root.innerHTML = `
                <div class="doc-reader-empty doc-reader-error">
                    <i class="fa-solid fa-triangle-exclamation"></i>
                    <span>${escapeHtml(this.error)}</span>
                    ${this.activeDocId ? `<button type="button" class="flat-sub-btn doc-reader-retry-btn"><i class="fa-solid fa-rotate-right"></i> Tentar novamente</button>` : ""}
                </div>`;
            root.querySelector(".doc-reader-retry-btn")?.addEventListener("click", () => {
                this.openDocument(this.activeDocId, { forceReload: true });
            });
            return;
        }

        const doc = this.activeDoc;
        if (!doc) {
            // Tenta carregar lista de docs para permitir escolher direto no leitor
            if (STATE.currentProjectId && this.projectDocsProjectId !== Number(STATE.currentProjectId)) {
                this._ensureProjectDocs(STATE.currentProjectId).then(() => {
                    if (!this.activeDoc && this.projectDocs.length > 0) this.render();
                });
            }
            const optsHtml = this.projectDocs.map(d =>
                `<option value="${Number(d.id)}">${escapeHtml(d.filename || `Documento #${d.id}`)}</option>`
            ).join("");
            root.innerHTML = `
                <div class="doc-reader-toolbar">
                    <select class="nle-select doc-reader-select" aria-label="Selecionar documento" data-tooltip="Trocar documento">
                        <option value="">Selecionar documento…</option>
                        ${optsHtml}
                    </select>
                </div>
                <div class="doc-reader-empty">
                    <i class="fa-solid fa-file-lines"></i>
                    <span>Selecione um documento ou clique em um resultado de busca.</span>
                </div>`;
            root.querySelector(".doc-reader-select")?.addEventListener("change", (e) => {
                const nextId = Number(e.target.value);
                if (nextId > 0) this.openDocument(nextId);
            });
            return;
        }

        const meta = DOC_TYPE_META[doc.doc_type] || DOC_TYPE_META.other;
        const scenes = Array.isArray(doc.scenes) ? doc.scenes : [];
        const hasScenes = scenes.length > 0;
        if (!this._userToggledScenes && root && typeof root.clientWidth === "number" && root.clientWidth > 0) {
            this.scenesOpen = root.clientWidth >= 480;
        }
        const showScenes = hasScenes && this.scenesOpen;
        const counterText = this.searchMatches.length > 0
            ? `${this.activeMatchIndex + 1}/${this.searchMatches.length}`
            : "0/0";

        const scenesHtml = scenes.map(sc => {
            const activeCls = Number(sc.id) === Number(this.activeSceneId) ? " active" : "";
            const numLabel = sc.number !== undefined && sc.number !== null ? `${escapeHtml(sc.number)}. ` : "";
            const heading = escapeHtml(sc.heading || sc.synopsis || `Cena ${sc.id}`);
            const loc = sc.location ? `<span class="doc-reader-scene-loc">${escapeHtml(sc.location)}</span>` : "";
            return `
                <button type="button" class="doc-reader-scene-item${activeCls}" data-scene-id="${escapeHtml(sc.id)}" data-char-start="${Number.isInteger(sc.char_start) ? sc.char_start : ""}" data-char-end="${Number.isInteger(sc.char_end) ? sc.char_end : ""}" data-tooltip="${escapeHtml(sc.synopsis || sc.heading || "")}">
                    <span class="doc-reader-scene-heading">${numLabel}${heading}</span>
                    ${loc}
                </button>`;
        }).join("");

        root.innerHTML = `
            <div class="doc-reader-toolbar">
                <select class="nle-select doc-reader-select" aria-label="Trocar documento" data-tooltip="Trocar documento"></select>
                <span class="doc-reader-type-badge" data-type="${escapeHtml(doc.doc_type || "other")}" data-tooltip="Tipo de documento">
                    <i class="fa-solid ${meta.icon}"></i> <span>${escapeHtml(meta.label)}</span>
                </span>
                <button type="button" class="doc-reader-icon-btn doc-reader-toggle-scenes${showScenes ? " active" : ""}" ${hasScenes ? "" : "disabled"} data-tooltip="${hasScenes ? (showScenes ? "Ocultar índice de cenas" : "Mostrar índice de cenas") : "Sem cenas extraídas"}">
                    <i class="fa-solid fa-list"></i>
                </button>
                <div class="doc-reader-search-group">
                    <i class="fa-solid fa-magnifying-glass doc-reader-search-icon"></i>
                    <input type="text" class="doc-reader-search-input" value="${escapeHtml(this.searchQuery)}" placeholder="Buscar… (Ctrl+F)" aria-label="Buscar no documento">
                    <span class="doc-reader-match-count">${counterText}</span>
                    <button type="button" class="doc-reader-icon-btn doc-reader-btn-prev" ${this.searchMatches.length === 0 ? "disabled" : ""} data-tooltip="Ocorrência anterior (Shift+Enter)">
                        <i class="fa-solid fa-chevron-up"></i>
                    </button>
                    <button type="button" class="doc-reader-icon-btn doc-reader-btn-next" ${this.searchMatches.length === 0 ? "disabled" : ""} data-tooltip="Próxima ocorrência (Enter)">
                        <i class="fa-solid fa-chevron-down"></i>
                    </button>
                </div>
                <button type="button" class="doc-reader-icon-btn doc-reader-btn-copy" data-tooltip="Copiar seleção ou trecho destacado">
                    <i class="fa-solid fa-copy"></i>
                </button>
            </div>
            <div class="doc-reader-main">
                ${showScenes ? `<aside class="doc-reader-scenes scrollable" aria-label="Índice de cenas">${scenesHtml}</aside>` : ""}
                <div class="doc-reader-body scrollable" tabindex="0">
                    <div class="doc-reader-text">${renderHighlightedContent(doc.content ?? "", this.activeRange, this.searchMatches, this.activeMatchIndex)}</div>
                </div>
            </div>`;

        this._syncDocSelect();

        root.querySelector(".doc-reader-select")?.addEventListener("change", (e) => {
            const nextId = Number(e.target.value);
            if (nextId > 0 && nextId !== Number(this.activeDocId)) {
                this.openDocument(nextId);
            }
        });

        root.querySelector(".doc-reader-toggle-scenes")?.addEventListener("click", () => {
            if (!hasScenes) return;
            this._userToggledScenes = true;
            this.scenesOpen = !this.scenesOpen;
            this.render({ scrollToTarget: false });
        });

        const searchInput = root.querySelector(".doc-reader-search-input");
        searchInput?.addEventListener("input", (e) => {
            clearTimeout(this._searchTimer);
            const val = e.target.value;
            this._searchTimer = setTimeout(() => this._runInternalSearch(val), 80);
        });
        searchInput?.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
                e.preventDefault();
                clearTimeout(this._searchTimer);
                if (this.searchQuery !== searchInput.value) {
                    this._runInternalSearch(searchInput.value);
                } else {
                    this._stepMatch(e.shiftKey ? -1 : 1);
                }
            } else if (e.key === "Escape") {
                e.stopPropagation();
                if (searchInput.value) {
                    searchInput.value = "";
                    this._runInternalSearch("");
                }
            }
        });

        root.querySelector(".doc-reader-btn-prev")?.addEventListener("click", () => this._stepMatch(-1));
        root.querySelector(".doc-reader-btn-next")?.addEventListener("click", () => this._stepMatch(1));

        const copyBtn = root.querySelector(".doc-reader-btn-copy");
        copyBtn?.addEventListener("click", () => this._copyExcerpt(copyBtn));

        root.querySelectorAll(".doc-reader-scene-item").forEach(btn => {
            btn.addEventListener("click", () => {
                const startRaw = btn.dataset.charStart;
                const endRaw = btn.dataset.charEnd;
                const sceneId = btn.dataset.sceneId;
                this.activeSceneId = sceneId;

                const charStart = startRaw !== "" ? Number(startRaw) : null;
                const charEnd = endRaw !== "" ? Number(endRaw) : null;
                const content = String(doc.content ?? "");

                if (Number.isInteger(charStart) && charStart >= 0 && charStart < content.length) {
                    const safeEnd = Number.isInteger(charEnd) && charEnd > charStart && charEnd <= content.length
                        ? charEnd
                        : Math.min(content.length, content.indexOf("\n", charStart) > charStart ? content.indexOf("\n", charStart) : charStart + 80);
                    this.activeRange = { start: charStart, end: safeEnd, source: "offset" };
                } else {
                    const sc = scenes.find(x => String(x.id) === String(sceneId));
                    this.activeRange = resolveExcerptRange(content, { text: sc?.heading || sc?.synopsis || "" });
                }

                root.querySelectorAll(".doc-reader-scene-item").forEach(el => {
                    el.classList.toggle("active", el.dataset.sceneId === String(sceneId));
                });
                this._renderBodyAndCounter();
                this._scrollToPrimaryHit();
            });
        });

        if (scrollToTarget) {
            const win = root.ownerDocument?.defaultView || window;
            win.requestAnimationFrame(() => {
                if (this.activeRange) this._scrollToPrimaryHit();
                else if (this.activeMatchIndex >= 0) this._scrollToActiveMatch();
            });
        }
    }
}

export const DOC_READER = new DocReader();

export function initDocReader() {
    if (typeof window !== "undefined") {
        window.DOC_READER = DOC_READER;
    }
    DOC_READER.init();
    return DOC_READER;
}
