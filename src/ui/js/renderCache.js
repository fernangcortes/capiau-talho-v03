// src/ui/js/renderCache.js
// Sistema de Render Cache NLE (Linha Vermelha / Amarela / Verde e Pré-renderização de Frames)
// Padrão clássico NLE (Adobe Premiere Pro, DaVinci Resolve, Final Cut Pro)
// Pré-computa trechos pesados (camadas de ajuste com filtros CSS cumulativos, transformações
// e composições multipista) para garantir playback a 60fps sem engasgos ou perda de quadros.

import { STATE } from "./state.js";
import { TIMELINE_STATE, TIMELINE_HISTORY, SEQUENCE_MANAGER, registerRenderCacheProvider } from "./timelineState.js";

function _createEmptyBucket() {
    return {
        frames: new Map(),     // frame -> ImageBitmap | HTMLCanvasElement | Object
        snapshots: new Map(),  // token -> Map<frame, ImageBitmap>
        currentToken: null,
        dirty: false,
    };
}

export class RenderCacheManager {
    constructor() {
        this._buckets = new Map(); // sequenceId -> { frames, snapshots, currentToken, dirty }
        this._activeSequenceId = (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER && typeof SEQUENCE_MANAGER.getActiveSequenceId === "function")
            ? (SEQUENCE_MANAGER.getActiveSequenceId() || "seq_default")
            : "seq_default";
        this._tokenSeq = 0;
        this._isRendering = false;
        this._cancelRequested = false;
        this._renderGen = 0;          // geração do render em curso; qualquer cancelamento incrementa
        this._renderPromise = null;   // promise do loop mais recente (canvas compartilhado: nunca dois loops juntos)
        this._renderTargetId = null;  // sequência alvo do render em curso
        this._lastProjectId = (typeof STATE !== "undefined" && STATE) ? STATE.currentProjectId : null;
        this._renderProgress = null;
        this._listenersAttached = false;
        this._canvas = null; // Canvas offscreen reutilizável
        this._getBucket(this._activeSequenceId);

        if (typeof registerRenderCacheProvider === "function") {
            registerRenderCacheProvider(this);
        }
        if (typeof globalThis !== "undefined") {
            globalThis.RENDER_CACHE_MANAGER = this;
        }

        this.initAutoInvalidation();
    }

    _resolveSequenceId(sequenceId = null) {
        if (sequenceId !== undefined && sequenceId !== null && String(sequenceId) !== "") {
            return String(sequenceId);
        }
        if (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER && typeof SEQUENCE_MANAGER.getActiveSequenceId === "function") {
            const liveId = SEQUENCE_MANAGER.getActiveSequenceId();
            if (liveId) {
                this._activeSequenceId = String(liveId);
                return this._activeSequenceId;
            }
        }
        return this._activeSequenceId || "seq_default";
    }

    _getBucket(sequenceId = null) {
        const sid = this._resolveSequenceId(sequenceId);
        let bucket = this._buckets.get(sid);
        if (!bucket) {
            bucket = _createEmptyBucket();
            this._buckets.set(sid, bucket);
        }
        return bucket;
    }

    get _frames() {
        return this._getBucket().frames;
    }
    set _frames(val) {
        this._getBucket().frames = val instanceof Map ? val : new Map();
    }

    get _snapshots() {
        return this._getBucket().snapshots;
    }
    set _snapshots(val) {
        this._getBucket().snapshots = val instanceof Map ? val : new Map();
    }

    get _currentToken() {
        return this._getBucket().currentToken;
    }
    set _currentToken(val) {
        this._getBucket().currentToken = val;
    }

    get _dirty() {
        return this._getBucket().dirty;
    }
    set _dirty(val) {
        this._getBucket().dirty = Boolean(val);
    }

    getActiveSequenceId() {
        return this._resolveSequenceId();
    }

    getBucketCount() {
        return this._buckets.size;
    }

    setActiveSequence(sequenceId) {
        const nextId = this._resolveSequenceId(sequenceId);
        if (this._isRendering && nextId !== this._activeSequenceId) {
            this._abortRender();
        }
        this._activeSequenceId = nextId;
        this._getBucket(nextId);
        this._notifyChanged();
    }

    /**
     * Cancela o render em curso. O loop antigo percebe a mudança de geração, descarta (close) o
     * quadro em voo e sai sem tocar nas flags do render seguinte.
     */
    _abortRender() {
        this._renderGen += 1;
        this._cancelRequested = true;
        this._isRendering = false;
    }

    _collectLiveBitmapsExcluding(excludedSequenceId = null) {
        const inUse = new Set();
        for (const [sid, bucket] of this._buckets.entries()) {
            if (excludedSequenceId !== null && sid === excludedSequenceId) continue;
            for (const item of bucket.frames.values()) {
                if (item) inUse.add(item);
            }
            for (const snapMap of bucket.snapshots.values()) {
                for (const item of snapMap.values()) {
                    if (item) inUse.add(item);
                }
            }
        }
        return inUse;
    }

    _closeUniqueBitmaps(candidates, stillInUse = new Set()) {
        const closed = new Set();
        for (const item of candidates) {
            if (!item || closed.has(item) || stillInUse.has(item)) continue;
            if (typeof item.close === "function") {
                try { item.close(); } catch (_) {}
                closed.add(item);
            }
        }
    }

    /**
     * Libera atomicamente (via bitmap.close()) todas as texturas VRAM e snapshots de uma sequência fechada/removida.
     */
    disposeSequence(sequenceId) {
        if (!sequenceId) return;
        const sid = String(sequenceId);
        const bucket = this._buckets.get(sid);
        if (!bucket) return;

        if (this._isRendering && (sid === this._activeSequenceId || sid === this._renderTargetId)) {
            this._abortRender();
        }

        const stillInUse = this._collectLiveBitmapsExcluding(sid);
        const candidates = [];
        for (const item of bucket.frames.values()) candidates.push(item);
        for (const snapMap of bucket.snapshots.values()) {
            for (const item of snapMap.values()) candidates.push(item);
        }
        this._closeUniqueBitmaps(candidates, stillInUse);
        bucket.frames.clear();
        bucket.snapshots.clear();
        bucket.currentToken = null;
        bucket.dirty = false;
        this._buckets.delete(sid);
        this._notifyChanged();
    }

    initAutoInvalidation() {
        if (this._listenersAttached) return;
        this._listenersAttached = true;

        if (typeof STATE !== "undefined" && typeof STATE.on === "function") {
            STATE.on("timelineCutsChanged", () => this._onTimelineChanged());
            STATE.on("timelineTransitionsChanged", () => this._onTimelineChanged());
            STATE.on("timelineTracksChanged", () => this._onTimelineChanged());
            STATE.on("activeSequenceChanged", (info) => {
                if (info && info.sequenceId) {
                    this.setActiveSequence(info.sequenceId);
                }
            });
            STATE.on("sequenceRemoved", (info) => {
                if (info && info.sequenceId) {
                    this.disposeSequence(info.sequenceId);
                }
            });
            STATE.on("sequencesReset", (info) => {
                const removed = Array.isArray(info?.removedIds) ? info.removedIds : [];
                for (const sid of removed) {
                    this.disposeSequence(sid);
                }
            });
            STATE.on("projectChanged", (projectId) => {
                // Várias telas emitem "projectChanged" sem id (cancelar conversão, apagar proxy/documento,
                // import). Só uma troca real de projeto (id válido e diferente) invalida as abas todas.
                if (projectId === undefined || projectId === null || Number.isNaN(Number(projectId))) return;
                const pid = Number(projectId);
                if (pid === this._lastProjectId) return;
                this._lastProjectId = pid;
                this.invalidateAll({ allSequences: true });
            });
        }
    }

    _onTimelineChanged() {
        // Durante troca de aba ou Undo/Redo, o cache de cada sequência é preservado ou restaurado via snapshot
        if (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER && SEQUENCE_MANAGER.isSwitchingSequence) {
            return;
        }
        if (typeof TIMELINE_HISTORY !== "undefined" && TIMELINE_HISTORY && TIMELINE_HISTORY.isRestoring) {
            return;
        }
        const bucket = this._getBucket();
        // Fecha frames descartados que não estejam protegidos em nenhum snapshot
        const referencedInSnapshots = new Set();
        for (const snapMap of bucket.snapshots.values()) {
            for (const item of snapMap.values()) {
                if (item) referencedInSnapshots.add(item);
            }
        }
        this._closeUniqueBitmaps(bucket.frames.values(), referencedInSnapshots);
        bucket.frames.clear();
        bucket.currentToken = null;
        bucket.dirty = false;
        this._notifyChanged();
    }

    _saveSnapshot() {
        if (this._frames.size === 0) {
            this._currentToken = null;
            this._dirty = false;
            return null;
        }
        this._tokenSeq = (this._tokenSeq || 0) + 1;
        this._currentToken = `rc_${this._tokenSeq}_${Date.now()}`;
        this._snapshots.set(this._currentToken, new Map(this._frames));
        this._dirty = false;
        return this._currentToken;
    }

    getCurrentToken() {
        if (this._dirty) {
            this._saveSnapshot();
        }
        return this._currentToken;
    }

    restoreSnapshot(token) {
        if (!token || !this._snapshots.has(token)) {
            this._frames.clear();
            this._currentToken = null;
            this._dirty = false;
        } else {
            const snap = this._snapshots.get(token);
            this._frames = new Map(snap);
            this._currentToken = token;
            this._dirty = false;
        }
        this._notifyChanged();
    }

    pruneSnapshots(activeTokens) {
        if (!activeTokens || !(activeTokens instanceof Set)) return;

        const toDelete = [];
        for (const token of this._snapshots.keys()) {
            if (!activeTokens.has(token) && token !== this._currentToken) {
                toDelete.push(token);
            }
        }
        if (toDelete.length === 0) return;

        const inUse = new Set();
        for (const [token, map] of this._snapshots.entries()) {
            if (!toDelete.includes(token)) {
                for (const item of map.values()) {
                    if (item) inUse.add(item);
                }
            }
        }
        for (const item of this._frames.values()) {
            if (item) inUse.add(item);
        }

        for (const token of toDelete) {
            const map = this._snapshots.get(token);
            if (map) {
                for (const item of map.values()) {
                    if (item && !inUse.has(item) && typeof item.close === "function") {
                        try { item.close(); } catch (_) {}
                    }
                }
            }
            this._snapshots.delete(token);
        }
    }

    
    isFrameHeavy(frame) {
        const cuts = (STATE && STATE.activeTimelineCuts) || [];
        const fps = (TIMELINE_STATE && TIMELINE_STATE.fps) || 24;

        // 1. Camadas de ajuste ativas acima de pistas
        const hasAdjustment = cuts.some(c => {
            if (!c || c.kind !== "adjustment" || c.disabled) return false;
            const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
            const dur = (c.outFrame !== undefined ? c.outFrame : 0) - (c.inFrame !== undefined ? c.inFrame : 0);
            return frame >= start && frame < start + dur;
        });
        if (hasAdjustment) return true;

        // 2. Transições de vídeo ativas na junção de clipes
        const transitions = (TIMELINE_STATE && TIMELINE_STATE.transitions) || [];
        const hasTransition = transitions.some(t => {
            if (!t || t.disabled) return false;
            const isVideo = t.kind === "video" || (t.type && (t.type.startsWith("video_") || t.type === "cross_dissolve"));
            if (!isVideo) return false;
            const halfA = t.halfAFrames !== undefined ? t.halfAFrames : Math.floor((t.durationFrames || 24) / 2);
            const halfB = t.halfBFrames !== undefined ? t.halfBFrames : Math.ceil((t.durationFrames || 24) / 2);
            return frame >= (t.cutFrame - halfA) && frame < (t.cutFrame + halfB);
        });
        if (hasTransition) return true;

        // 3. Clipes de vídeo/foto/matte cobrindo o frame
        const activeCuts = cuts.filter(c => {
            if (!c || c.disabled || c.kind === "adjustment") return false;
            const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
            const dur = (c.outFrame !== undefined ? c.outFrame : 0) - (c.inFrame !== undefined ? c.inFrame : 0);
            return frame >= start && frame < start + dur;
        });

        // Mais de uma camada de vídeo ativa ao mesmo tempo (composição multipista)
        if (activeCuts.length > 1) return true;

        // 4. Clipes individuais com efeitos pesados (blur, transform, crop, grading)
        return activeCuts.some(c => this._isHeavyCut(c));
    }

    /**
     * Diz se um clipe, sozinho, carrega efeito pesado (blur, transform, crop, grading).
     * Não depende do frame: efeitos aqui são estáticos por clipe.
     *
     * @param {Object} c - Corte da timeline
     * @returns {boolean}
     */
    _isHeavyCut(c) {
        const effects = Array.isArray(c.effects) ? c.effects : [];
        for (const eff of effects) {
            if (!eff || eff.disabled) continue;
            if (eff.type === "color") {
                if ((eff.blur && eff.blur > 0) ||
                    (eff.brightness !== undefined && eff.brightness !== 0) ||
                    (eff.contrast !== undefined && eff.contrast !== 0) ||
                    (eff.saturation !== undefined && eff.saturation !== 100) ||
                    (eff.hue && eff.hue !== 0) ||
                    (eff.sepia && eff.sepia > 0) ||
                    (eff.grayscale && eff.grayscale > 0)) {
                    return true;
                }
            } else if (eff.type === "crop") {
                if ((eff.top && eff.top > 0) || (eff.bottom && eff.bottom > 0) ||
                    (eff.left && eff.left > 0) || (eff.right && eff.right > 0)) {
                    return true;
                }
            } else if (eff.type === "transform") {
                if ((eff.rotation && eff.rotation !== 0) ||
                    (eff.scale !== undefined && eff.scale !== 1.0) ||
                    (eff.opacity !== undefined && eff.opacity < 1.0) ||
                    (eff.x && eff.x !== 0) || (eff.y && eff.y !== 0)) {
                    return true;
                }
            }
        }

        // Transform direto no clipe (propriedades de motion)
        return !!(c.rotation || (c.scale !== undefined && c.scale !== 1) || (c.opacity !== undefined && c.opacity < 1));
    }

    /**
     * Retorna o status de render de um frame específico:
     * - "cached": verde (renderizado e em cache)
     * - "unrendered": vermelho (efeito pesado necessitando render)
     * - "realtime": amarelo (tempo real simples, sem efeitos pesados)
     * - "empty": transparente / vazio (sem cortes)
     *
     * @param {number} frame - Frame da timeline
     * @returns {"cached"|"unrendered"|"realtime"|"empty"}
     */
    getFrameStatus(frame) {
        if (this._frames.has(frame)) {
            return "cached";
        }

        const cuts = (STATE && STATE.activeTimelineCuts) || [];
        const fps = (TIMELINE_STATE && TIMELINE_STATE.fps) || 24;
        const hasAnyCut = cuts.some(c => {
            if (!c || c.disabled) return false;
            const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
            const dur = (c.outFrame !== undefined ? c.outFrame : 0) - (c.inFrame !== undefined ? c.inFrame : 0);
            return frame >= start && frame < start + dur;
        });

        if (!hasAnyCut) return "empty";

        if (this.isFrameHeavy(frame)) {
            return "unrendered";
        }

        return "realtime";
    }

    /**
     * Devolve a lista de segmentos contíguos de status para a régua da timeline,
     * agrupando frames contínuos para renderização em blocos no canvas de alta velocidade.
     *
     * @param {number} startFrame
     * @param {number} endFrame
     * @returns {Array<{ startFrame: number, endFrame: number, status: string, color: string }>}
     */
    getSegments(startFrame, endFrame) {
        const sF = Math.max(0, Math.floor(startFrame));
        const eF = Math.max(sF, Math.ceil(endFrame));
        if (sF >= eF) return [];

        const statusColors = {
            cached: "#10b981",     // Verde NLE (Renderizado)
            unrendered: "#ef4444", // Vermelho NLE (Precisa renderizar)
            realtime: "#eab308",   // Amarelo NLE (Tempo real limítrofe)
            empty: null
        };

        // Mesmo resultado de chamar getFrameStatus frame a frame, mas varrendo só as bordas
        // onde o status pode mudar (início/fim de corte, transição ou trecho em cache).
        // Frame a frame, o custo era frames visíveis × cortes a cada redesenho da régua:
        // com zoom afastado (até 100 frames por pixel) isso travava a timeline inteira.
        const cuts = (STATE && STATE.activeTimelineCuts) || [];
        const fps = (TIMELINE_STATE && TIMELINE_STATE.fps) || 24;
        const transitions = (TIMELINE_STATE && TIMELINE_STATE.transitions) || [];
        const limit = eF + 1; // o intervalo pedido inclui eF

        const marks = new Map(); // frame -> variação dos contadores naquele ponto
        const mark = (frame, field, delta) => {
            let m = marks.get(frame);
            if (!m) {
                m = { any: 0, media: 0, heavy: 0, adjustment: 0, transition: 0, cached: 0 };
                marks.set(frame, m);
            }
            m[field] += delta;
        };
        // Frames inteiros f com start <= f < end formam [ceil(start), ceil(end))
        const cover = (start, end, fields) => {
            const a = Math.max(sF, Math.ceil(start));
            const b = Math.min(limit, Math.ceil(end));
            if (!(b > a)) return;
            for (const field of fields) {
                mark(a, field, 1);
                mark(b, field, -1);
            }
        };
        mark(sF, "any", 0);
        mark(limit, "any", 0);

        for (const c of cuts) {
            if (!c || c.disabled) continue;
            const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
            const dur = (c.outFrame !== undefined ? c.outFrame : 0) - (c.inFrame !== undefined ? c.inFrame : 0);
            const fields = ["any"];
            if (c.kind === "adjustment") {
                fields.push("adjustment");
            } else {
                fields.push("media");
                if (this._isHeavyCut(c)) fields.push("heavy");
            }
            cover(start, start + dur, fields);
        }

        for (const t of transitions) {
            if (!t || t.disabled) continue;
            const isVideo = t.kind === "video" || (t.type && (t.type.startsWith("video_") || t.type === "cross_dissolve"));
            if (!isVideo) continue;
            const halfA = t.halfAFrames !== undefined ? t.halfAFrames : Math.floor((t.durationFrames || 24) / 2);
            const halfB = t.halfBFrames !== undefined ? t.halfBFrames : Math.ceil((t.durationFrames || 24) / 2);
            cover(t.cutFrame - halfA, t.cutFrame + halfB, ["transition"]);
        }

        const cachedFrames = [];
        for (const f of this._frames.keys()) {
            if (Number.isInteger(f) && f >= sF && f < limit) cachedFrames.push(f);
        }
        cachedFrames.sort((a, b) => a - b);
        for (let i = 0; i < cachedFrames.length;) {
            let j = i;
            while (j + 1 < cachedFrames.length && cachedFrames[j + 1] === cachedFrames[j] + 1) j++;
            cover(cachedFrames[i], cachedFrames[j] + 1, ["cached"]);
            i = j + 1;
        }

        const points = [...marks.keys()].sort((a, b) => a - b);
        const active = { any: 0, media: 0, heavy: 0, adjustment: 0, transition: 0, cached: 0 };
        const segments = [];
        let currentSeg = null;

        for (let i = 0; i < points.length - 1; i++) {
            const m = marks.get(points[i]);
            for (const field in m) active[field] += m[field];

            let status;
            if (active.cached > 0) status = "cached";
            else if (active.any === 0) status = "empty";
            else if (active.adjustment > 0 || active.transition > 0 || active.media > 1 || active.heavy > 0) status = "unrendered";
            else status = "realtime";

            if (currentSeg && currentSeg.status === status) {
                currentSeg.endFrame = points[i + 1];
            } else {
                if (currentSeg) segments.push(currentSeg);
                currentSeg = { startFrame: points[i], endFrame: points[i + 1], status, color: statusColors[status] };
            }
        }

        if (currentSeg) {
            segments.push(currentSeg);
        }

        return segments.filter(s => s.status !== "empty");
    }

    hasFrame(frame) {
        return this._frames.has(frame);
    }

    getFrame(frame) {
        return this._frames.get(frame);
    }

    setFrame(frame, data) {
        const bucket = this._getBucket();
        const existing = bucket.frames.get(frame);
        if (existing && existing !== data) {
            // Retira do mapa antes de checar referências; só fecha se nenhum snapshot/aba ainda usa
            bucket.frames.delete(frame);
            this._closeUniqueBitmaps([existing], this._collectLiveBitmapsExcluding());
        }
        bucket.frames.set(frame, data);
        this._dirty = true;
    }

    invalidateRange(startFrame, endFrame) {
        const s = Math.min(startFrame, endFrame);
        const e = Math.max(startFrame, endFrame);
        const sF = Math.floor(s);
        const eF = Math.ceil(e);
        let removed = false;
        const bucket = this._getBucket();
        const dropped = [];
        for (let f = sF; f <= eF; f++) {
            const item = bucket.frames.get(f);
            if (item) {
                dropped.push(item);
                bucket.frames.delete(f);
                removed = true;
            }
        }
        // Só fecha o que nenhum snapshot (nem outra aba) ainda referencia; senão o undo devolveria bitmap fechado
        if (dropped.length) this._closeUniqueBitmaps(dropped, this._collectLiveBitmapsExcluding());
        if (removed) {
            this._dirty = true;
            this._notifyChanged();
        }
    }

    invalidateAll(options = {}) {
        const allSequences = Boolean(options && options.allSequences);
        if (allSequences) {
            const allItems = [];
            for (const bucket of this._buckets.values()) {
                for (const item of bucket.frames.values()) allItems.push(item);
                for (const snapMap of bucket.snapshots.values()) {
                    for (const item of snapMap.values()) allItems.push(item);
                }
                bucket.frames.clear();
                bucket.snapshots.clear();
                bucket.currentToken = null;
                bucket.dirty = false;
            }
            this._closeUniqueBitmaps(allItems);
            this._buckets.clear();
            this._getBucket(this._activeSequenceId);
            this._notifyChanged();
            return;
        }

        const sid = this._resolveSequenceId(options && options.sequenceId);
        const bucket = this._getBucket(sid);
        const stillInUse = this._collectLiveBitmapsExcluding(sid);
        const candidates = [];
        for (const item of bucket.frames.values()) candidates.push(item);
        for (const snapMap of bucket.snapshots.values()) {
            for (const item of snapMap.values()) candidates.push(item);
        }
        this._closeUniqueBitmaps(candidates, stillInUse);
        bucket.frames.clear();
        bucket.snapshots.clear();
        bucket.currentToken = null;
        bucket.dirty = false;
        this._notifyChanged();
    }

    _notifyChanged() {
        const bucket = this._getBucket();
        if (typeof STATE !== "undefined" && typeof STATE.emit === "function") {
            STATE.emit("timelineRenderCacheChanged", {
                sequenceId: this._resolveSequenceId(),
                count: bucket.frames.size
            });
        }
        if (typeof window !== "undefined" && window.TIMELINE_RENDERER && typeof window.TIMELINE_RENDERER.requestRedraw === "function") {
            window.TIMELINE_RENDERER.requestRedraw();
        }
    }

    cancelRender() {
        this._abortRender();
        if (typeof window.showToast === "function") {
            window.showToast("Renderização de cache cancelada.", "info");
        }
    }

    /**
     * Composita um frame da timeline sobre um canvas offscreen e armazena na memória GPU/RAM.
     *
     * @param {number} frame - Frame da timeline
     * @param {HTMLCanvasElement|Object} offscreenCanvas - Canvas de destino
     * @returns {Promise<ImageBitmap|HTMLCanvasElement>}
     */
    async compositeFrame(frame, offscreenCanvas) {
        const width = (TIMELINE_STATE && TIMELINE_STATE.width) || offscreenCanvas.width || 1920;
        const height = (TIMELINE_STATE && TIMELINE_STATE.height) || offscreenCanvas.height || 1080;
        if (offscreenCanvas.width !== width) offscreenCanvas.width = width;
        if (offscreenCanvas.height !== height) offscreenCanvas.height = height;
        const ctx = offscreenCanvas.getContext ? offscreenCanvas.getContext("2d") : null;

        if (ctx) {
            ctx.save();
            ctx.fillStyle = "#000000";
            ctx.fillRect(0, 0, width, height);

            const cuts = (STATE && STATE.activeTimelineCuts) || [];
            const fps = (TIMELINE_STATE && TIMELINE_STATE.fps) || 24;
            const transitions = (TIMELINE_STATE && TIMELINE_STATE.transitions) || [];

            // Helper para renderizar um corte individual
            const drawCut = async (cut, opacity = 1.0) => {
                if (!cut) return;
                if (cut.kind === "color_matte" || cut.type === "color_matte") {
                    ctx.save();
                    let fadeOp = 1.0;
                    if (TIMELINE_STATE && typeof TIMELINE_STATE.computeClipFadeFactor === "function") {
                        fadeOp = TIMELINE_STATE.computeClipFadeFactor(cut, frame, fps);
                    } else if (typeof computeClipFadeFactor === "function") {
                        fadeOp = computeClipFadeFactor(cut, frame, fps);
                    }
                    const effects = Array.isArray(cut.effects) ? cut.effects : [];
                    const tf = effects.find(e => e && e.type === "transform" && !e.disabled) || {};
                    const tfOp = (typeof tf.opacity === "number")
                        ? Math.max(0, Math.min(1, tf.opacity))
                        : ((typeof cut.opacity === "number") ? Math.max(0, Math.min(1, cut.opacity)) : 1.0);
                    ctx.globalAlpha = Math.max(0, Math.min(1, opacity * fadeOp * tfOp));
                    const blendMode = (cut.blend_mode || cut.blendMode || tf.blend_mode || tf.blendMode || "normal").toLowerCase();
                    if (blendMode && blendMode !== "normal") {
                        ctx.globalCompositeOperation = blendMode;
                    }
                    ctx.fillStyle = cut.color || "#000000";
                    ctx.fillRect(0, 0, width, height);
                    ctx.restore();
                } else if (cut.kind === "photo" || cut.type === "photo") {
                    ctx.save();
                    ctx.globalAlpha = Math.max(0, Math.min(1, opacity));
                    if (window.player && window.player.programPlayer) {
                        const prog = window.player.programPlayer;
                        const photoPool = prog._photoPool
                            ? prog._photoPool()
                            : [
                                prog.el ? prog.el("program-player-photo") : (typeof document !== "undefined" ? document.getElementById("program-player-photo") : null),
                                prog.el ? prog.el("program-player-photo-b") : (typeof document !== "undefined" ? document.getElementById("program-player-photo-b") : null)
                            ].filter(Boolean);
                        const src = cut.src || cut.filepath;
                        const imgEl = photoPool.find(img => img && (img.dataset?.activeClipId === String(cut.id) || (img.src && src && img.src.includes(src)))) || photoPool[0] || null;
                        if (imgEl && (imgEl.naturalWidth > 0 || imgEl.width > 0)) {
                            try { ctx.drawImage(imgEl, 0, 0, width, height); } catch (_) {}
                        }
                    }
                    ctx.restore();
                } else {
                    ctx.save();
                    ctx.globalAlpha = Math.max(0, Math.min(1, opacity));
                    if (window.player && window.player.programPlayer) {
                        const prog = window.player.programPlayer;
                        const pool = prog._videoPool ? prog._videoPool() : [];
                        const vidEl = pool.find(el => el.dataset.activeClipId === String(cut.id) || el.dataset.loadedSrc === (cut.src || cut.filepath));
                        if (vidEl) {
                            const targetSec = prog._targetSecondsFor
                                ? prog._targetSecondsFor(cut, frame)
                                : ((cut.in || 0) + ((frame - (cut.timelineStartFrame || 0)) / fps));
                            if (typeof vidEl.addEventListener === "function" && Math.abs((vidEl.currentTime || 0) - targetSec) > 0.02) {
                                await new Promise(resolve => {
                                    let done = false;
                                    const onSeeked = () => {
                                        if (done) return;
                                        done = true;
                                        vidEl.removeEventListener("seeked", onSeeked);
                                        resolve();
                                    };
                                    vidEl.addEventListener("seeked", onSeeked);
                                    try {
                                        vidEl.currentTime = Math.max(0, targetSec);
                                    } catch (_) {
                                        onSeeked();
                                    }
                                    setTimeout(onSeeked, 60);
                                });
                            }
                            if (vidEl.readyState >= 1 || vidEl.videoWidth > 0 || vidEl.width > 0) {
                                try {
                                    ctx.drawImage(vidEl, 0, 0, width, height);
                                } catch (_) {}
                            }
                        }
                    }
                    ctx.restore();
                }
            };

            // Pistas de baixo para cima
            const videoTracks = (TIMELINE_STATE && typeof TIMELINE_STATE.getVideoTracks === "function")
                ? [...TIMELINE_STATE.getVideoTracks()].reverse().filter(t => !TIMELINE_STATE.muteHiddenTracksPlayback || !t.hidden)
                : [];

            if (videoTracks.length > 0) {
                for (const tr of videoTracks) {
                    const activeTr = transitions.find(t => {
                        if (!t || t.disabled || t.track !== tr.id) return false;
                        const isVideo = t.kind === "video" || (t.type && (t.type.startsWith("video_") || t.type === "cross_dissolve"));
                        if (!isVideo) return false;
                        const halfA = t.halfAFrames !== undefined ? t.halfAFrames : Math.floor((t.durationFrames || 24) / 2);
                        const halfB = t.halfBFrames !== undefined ? t.halfBFrames : Math.ceil((t.durationFrames || 24) / 2);
                        return frame >= (t.cutFrame - halfA) && frame < (t.cutFrame + halfB);
                    });

                    if (activeTr) {
                        const cA = cuts.find(c => c.id === activeTr.clipAId && !c.disabled && c.kind !== "adjustment");
                        const cB = cuts.find(c => c.id === activeTr.clipBId && !c.disabled && c.kind !== "adjustment");
                        if (cA && cB) {
                            const halfA = activeTr.halfAFrames !== undefined ? activeTr.halfAFrames : Math.floor((activeTr.durationFrames || 24) / 2);
                            const halfB = activeTr.halfBFrames !== undefined ? activeTr.halfBFrames : Math.ceil((activeTr.durationFrames || 24) / 2);
                            const tStart = activeTr.cutFrame - halfA;
                            const tEnd = activeTr.cutFrame + halfB;
                            const span = Math.max(1, tEnd - tStart);
                            const progress = Math.max(0.0, Math.min(1.0, (frame - tStart) / span));

                            const trType = activeTr.type || "video_cross_dissolve";
                            if (trType === "video_dip_black") {
                                const opA = progress <= 0.5 ? 1.0 - (2.0 * progress) : 0.0;
                                const opB = progress > 0.5 ? 2.0 * (progress - 0.5) : 0.0;
                                if (opA > 0) await drawCut(cA, opA);
                                if (opB > 0) await drawCut(cB, opB);
                            } else if (trType === "video_dip_white") {
                                const opA = progress <= 0.5 ? 1.0 : 0.0;
                                const opB = progress > 0.5 ? 1.0 : 0.0;
                                if (opA > 0) await drawCut(cA, opA);
                                if (opB > 0) await drawCut(cB, opB);
                                const whiteOp = 1.0 - 2.0 * Math.abs(progress - 0.5);
                                if (whiteOp > 0) {
                                    ctx.save();
                                    ctx.fillStyle = "#ffffff";
                                    ctx.globalAlpha = Math.max(0, Math.min(1, whiteOp));
                                    ctx.fillRect(0, 0, width, height);
                                    ctx.restore();
                                }
                            } else {
                                // video_cross_dissolve / padrão:
                                // Clipe A permanece com opacidade sólida 1.0 por baixo, Clipe B sobe suavemente por cima
                                await drawCut(cA, 1.0);
                                await drawCut(cB, progress);
                            }
                            continue;
                        }
                    }

                    // Sem transição ativa na pista: desenha o corte ativo se houver
                    const cut = cuts.find(c => {
                        if (!c || c.disabled || c.kind === "adjustment" || c.track !== tr.id) return false;
                        const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
                        const dur = (c.outFrame !== undefined ? c.outFrame : 0) - (c.inFrame !== undefined ? c.inFrame : 0);
                        return frame >= start && frame < start + dur;
                    });
                    if (cut) {
                        await drawCut(cut, 1.0);
                    }
                }
            } else {
                // Fallback caso tracks não estejam explicitadas no estado
                const activeCuts = cuts.filter(c => {
                    if (!c || c.disabled || c.kind === "adjustment") return false;
                    const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
                    const dur = (c.outFrame !== undefined ? c.outFrame : 0) - (c.inFrame !== undefined ? c.inFrame : 0);
                    return frame >= start && frame < start + dur;
                });
                for (const cut of activeCuts) {
                    await drawCut(cut, 1.0);
                }
            }

            // Aplica camadas de ajuste cumulativas
            if (TIMELINE_STATE && typeof TIMELINE_STATE.getCumulativeAdjustmentEffects === "function") {
                const adjEffects = TIMELINE_STATE.getCumulativeAdjustmentEffects("V0", frame);
                if (adjEffects && adjEffects.length > 0) {
                    const activeAdj = (cuts || []).find(c => c && c.kind === "adjustment" && !c.disabled);
                    const bm = activeAdj?.blend_mode || activeAdj?.blendMode || "normal";
                    if (bm && bm !== "normal") {
                        ctx.save();
                        ctx.globalCompositeOperation = bm;
                        ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
                        ctx.fillRect(0, 0, width, height);
                        ctx.restore();
                    } else {
                        ctx.fillStyle = "rgba(0, 0, 0, 0.05)";
                        ctx.fillRect(0, 0, width, height);
                    }
                }
            }

            ctx.restore();
        }

        // Se suportado nativamente no navegador, converte para ImageBitmap de GPU ultra-rápido
        if (typeof globalThis.createImageBitmap === "function") {
            try {
                return await globalThis.createImageBitmap(offscreenCanvas);
            } catch (_) {}
        }
        if (typeof document !== "undefined" && typeof document.createElement === "function") {
            const clone = document.createElement("canvas");
            clone.width = width;
            clone.height = height;
            const cCtx = clone.getContext ? clone.getContext("2d") : null;
            if (cCtx && typeof cCtx.drawImage === "function") {
                try { cCtx.drawImage(offscreenCanvas, 0, 0); } catch (_) {}
            }
            return clone;
        }
        return offscreenCanvas;
    }

    /**
     * Executa a pré-renderização de um intervalo de frames da timeline.
     *
     * @param {number} startFrame - Frame inicial
     * @param {number} endFrame - Frame final
     * @param {Object} [options] - Opções de renderização
     * @returns {Promise<{ rendered: number, startFrame: number, endFrame: number, cancelled: boolean }>}
     */
    async renderRange(startFrame, endFrame, options = {}) {
        if (this._isRendering) return { rendered: 0, cancelled: true };
        this._isRendering = true;
        this._cancelRequested = false;
        // Cada execução tem a sua geração: qualquer cancelamento (troca de aba, dispose, cancelRender)
        // incrementa _renderGen e o loop correspondente sai sem mexer no estado do render seguinte.
        const myGen = ++this._renderGen;
        const targetSequenceId = this._resolveSequenceId();
        this._renderTargetId = targetSequenceId;
        const previous = this._renderPromise;

        const run = (async () => {
            // O canvas offscreen é compartilhado: espera o loop anterior terminar de verdade
            if (previous) {
                try { await previous; } catch (_) {}
            }
            return this._renderRangeLoop(startFrame, endFrame, options, myGen, targetSequenceId);
        })();
        this._renderPromise = run;
        try {
            return await run;
        } finally {
            if (this._renderPromise === run) this._renderPromise = null;
        }
    }

    async _renderRangeLoop(startFrame, endFrame, options, myGen, targetSequenceId) {
        const isCurrent = () => myGen === this._renderGen;
        const sF = Math.max(0, Math.floor(startFrame));
        const eF = Math.max(sF, Math.ceil(endFrame));
        const total = Math.max(1, eF - sF + 1);

        if (!isCurrent()) {
            return { rendered: 0, startFrame: sF, endFrame: eF, cancelled: true };
        }

        // Histórico da sequência alvo (TIMELINE_HISTORY é proxy da aba ativa e pode mudar durante o loop)
        let history = null;
        if (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER && typeof SEQUENCE_MANAGER.getSequence === "function") {
            const seq = SEQUENCE_MANAGER.getSequence(targetSequenceId);
            history = (seq && seq.history) || null;
        }
        if (!history && typeof TIMELINE_HISTORY !== "undefined") history = TIMELINE_HISTORY;

        // Registra o início no histórico de Undo/Redo para que a renderização possa ser desfeita e refeita
        let historyBegun = false;
        if (typeof registerRenderCacheProvider === "function") {
            registerRenderCacheProvider(this);
        }
        if (history && typeof history.begin === "function") {
            history.begin();
            historyBegun = true;
        }

        const targetWidth = (TIMELINE_STATE && TIMELINE_STATE.width) || options.width || 1920;
        const targetHeight = (TIMELINE_STATE && TIMELINE_STATE.height) || options.height || 1080;

        if (!this._canvas) {
            if (typeof document !== "undefined" && typeof document.createElement === "function") {
                this._canvas = document.createElement("canvas");
                this._canvas.width = targetWidth;
                this._canvas.height = targetHeight;
            } else {
                this._canvas = { width: targetWidth, height: targetHeight, getContext: () => null };
            }
        } else {
            this._canvas.width = targetWidth;
            this._canvas.height = targetHeight;
        }

        let renderedCount = 0;
        let aborted = false;
        const chunkSize = options.chunkSize || 5;
        const shouldStop = () => !isCurrent() || this._cancelRequested || this._resolveSequenceId() !== targetSequenceId;

        for (let f = sF; f <= eF; f++) {
            if (shouldStop()) {
                aborted = true;
                break;
            }

            const frameData = await this.compositeFrame(f, this._canvas);
            if (shouldStop()) {
                if (frameData && typeof frameData.close === "function") {
                    try { frameData.close(); } catch (_) {}
                }
                aborted = true;
                break;
            }
            this.setFrame(f, frameData);
            renderedCount++;

            // Emite progresso
            const percent = Math.min(100, Math.round(((f - sF + 1) / total) * 100));
            this._renderProgress = { currentFrame: f, startFrame: sF, endFrame: eF, percent };

            if (typeof STATE !== "undefined" && typeof STATE.emit === "function") {
                STATE.emit("renderCacheProgress", this._renderProgress);
            }

            // Cede a CPU periodicamente para manter a UI responsiva e animar a barra verde
            if (renderedCount % chunkSize === 0) {
                if (window.TIMELINE_RENDERER && typeof window.TIMELINE_RENDERER.requestRedraw === "function") {
                    window.TIMELINE_RENDERER.requestRedraw();
                }
                await new Promise(r => setTimeout(r, 0));
            }
        }

        const wasCancelled = aborted || !isCurrent() || this._cancelRequested;
        const stillOwner = isCurrent();
        if (stillOwner) {
            // Só o dono da geração atual mexe nas flags; um loop supersedido encerra sem tocar nelas
            this._isRendering = false;
            this._cancelRequested = false;
            this._renderTargetId = null;
        }

        if (renderedCount > 0 && !wasCancelled) {
            this._saveSnapshot();
        }

        if (historyBegun) {
            if (renderedCount > 0 && !wasCancelled) {
                history.commit();
            } else {
                history.pending = null;
            }
        }

        if (stillOwner) this._notifyChanged();

        if (!wasCancelled && typeof window.showToast === "function") {
            window.showToast(`Pré-renderização concluída! ${renderedCount} quadros em cache.`, "success");
        }

        return {
            rendered: renderedCount,
            startFrame: sF,
            endFrame: eF,
            cancelled: wasCancelled
        };
    }

    /**
     * Renderiza o trecho demarcado entre IN e OUT (ou a sequência inteira se não houver marcadores).
     * Disparado pelo comando clássico NLE ou pelo atalho Enter.
     */
    async renderInOut(options = {}) {
        let startFrame = 0;
        let endFrame = 0;

        if (TIMELINE_STATE) {
            const inF = TIMELINE_STATE.inFrame;
            const outF = TIMELINE_STATE.outFrame;
            if (inF !== null && outF !== null && outF > inF) {
                startFrame = inF;
                endFrame = outF;
            } else if (typeof TIMELINE_STATE.getDurationFrames === "function") {
                endFrame = TIMELINE_STATE.getDurationFrames();
            } else {
                endFrame = 240; // Fallback 10s
            }
        }

        return await this.renderRange(startFrame, endFrame, options);
    }
}

export const RENDER_CACHE_MANAGER = new RenderCacheManager();
if (typeof registerRenderCacheProvider === "function") {
    registerRenderCacheProvider(RENDER_CACHE_MANAGER);
}
if (typeof window !== "undefined") {
    window.RENDER_CACHE_MANAGER = RENDER_CACHE_MANAGER;
}
if (typeof globalThis !== "undefined") {
    globalThis.RENDER_CACHE_MANAGER = RENDER_CACHE_MANAGER;
}
