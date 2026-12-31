// Renderizador de Alta Performance via Canvas (CapIAu-Talho)
// v2: Multipista dinâmica com pista de IA, scroll vertical e cores por pista.
import { STATE } from "./state.js";
import { TIMELINE_STATE, framesToTimecode, framesToSeconds, formatRulerTimecode, evaluateFadeCurve, getClipSyncStatus, CLIP_COLOR_LABELS, resolveClipColorLabel } from "./timelineState.js";
import { WaveformManager } from "./waveformManager.js";
import { getAllKeyframeTimelineFrames } from "./keyframeEngine.js";
import { themeColor, THEME_CHANGED_EVENT } from "./themeTokens.js";
import { applyTrackMode } from "./trackColors.js";
import { RENDER_CACHE_MANAGER } from "./renderCache.js";
import { amostrarClipVolume } from "./automacaoFaixa.js";
import { nivelVolumeClipe } from "./audioCadeia.js";
import { formatarNivelDb } from "./volumeClipe.js";
import { FRESTA_PX } from "./arrasteTimeline.js";
import { desenharFaixaVolume, desenharPilulaFaixaVolume } from "./timelineFaixa.js";

// Paleta de cores para pistas de vídeo (V1 roxo/íris clássico NLE, V2 ciano B-roll, etc.)
const TRACK_PALETTE = [
    { bg: "rgba(139, 92, 246, 0.12)", clipBg: "rgba(139, 92, 246, 0.25)", border: "rgba(139, 92, 246, 0.7)", wave: "rgba(139, 92, 246, 0.4)" }, // roxo (V1)
    { bg: "rgba(6, 182, 212, 0.12)", clipBg: "rgba(6, 182, 212, 0.25)", border: "rgba(6, 182, 212, 0.7)", wave: "rgba(6, 182, 212, 0.4)" },   // ciano (V2)
    { bg: "rgba(236, 72, 153, 0.12)", clipBg: "rgba(236, 72, 153, 0.22)", border: "rgba(236, 72, 153, 0.65)", wave: "rgba(236, 72, 153, 0.4)" }, // rosa
    { bg: "rgba(245, 158, 11, 0.10)", clipBg: "rgba(245, 158, 11, 0.20)", border: "rgba(245, 158, 11, 0.6)", wave: "rgba(245, 158, 11, 0.4)" },  // âmbar
    { bg: "rgba(59, 130, 246, 0.10)", clipBg: "rgba(59, 130, 246, 0.20)", border: "rgba(59, 130, 246, 0.6)", wave: "rgba(59, 130, 246, 0.4)" }   // azul
];

const AI_TRACK_STYLE = {
    bg: "rgba(34, 197, 94, 0.06)",
    clipBg: "rgba(34, 197, 94, 0.12)",
    border: "rgba(34, 197, 94, 0.6)"
};

// Pistas de texto e títulos (âmbar / dourado sutil com badge)
const TEXT_TRACK_STYLE = {
    bg: "rgba(245, 158, 11, 0.07)",
    clipBg: "rgba(245, 158, 11, 0.22)",
    border: "rgba(245, 158, 11, 0.75)",
    wave: null
};

// Pistas de áudio (verde-esmeralda, como nos NLEs)
const AUDIO_TRACK_STYLE = {
    bg: "rgba(16, 185, 129, 0.07)",
    clipBg: "rgba(16, 185, 129, 0.18)",
    border: "rgba(16, 185, 129, 0.6)",
    wave: "rgba(110, 231, 183, 0.55)"
};

// Cache estático para estilos de Color Labels (Task 22) mantendo identidade de referência em applyTrackMode
const COLOR_LABEL_STYLE_CACHE = new Map();
function getColorLabelStyle(colorObj, baseStyle, kind) {
    if (!colorObj) return baseStyle;
    const key = `${colorObj.id}|${kind}`;
    let base = COLOR_LABEL_STYLE_CACHE.get(key);
    if (!base) {
        base = {
            bg: baseStyle.bg,
            clipBg: `rgba(${colorObj.rgb}, 0.28)`,
            border: `rgba(${colorObj.rgb}, 0.85)`,
            wave: kind === "audio" ? `rgba(${colorObj.rgb}, 0.65)` : baseStyle.wave
        };
        COLOR_LABEL_STYLE_CACHE.set(key, base);
    }
    return applyTrackMode(base, themeColor("track-mode", "coloridas"), kind);
}

// ── Diagnóstico de áudio (faixa fina na base do clipe) ──────────────────────
// Rampa de cor do envelope: abaixo deste piso em dBFS o balde fica transparente
// e esquenta até vermelho pleno em 0 dBFS. O teto_dbtp padrão é -1.5, então a
// zona "quase/estouro" (> -1.5) já aparece bem quente na tira.
const AUDIO_DIAG_PISO_DB = -12.0;
const AUDIO_DIAG_ALPHA_MAX = 0.7;
// Clipe mais estreito que isto na tela não ganha tira (não faria sentido ler).
const AUDIO_DIAG_LARGURA_MIN_PX = 24;

/**
 * Fração [0..1] de um instante t (segundos ABSOLUTOS da fonte) dentro do trecho
 * [inS, outS] exibido pelo clipe. Retorna null quando t está fora do trecho ou o
 * trecho é inválido — nesses casos nada é desenhado.
 */
export function fracaoNoTrecho(t, inS, outS) {
    const span = outS - inS;
    if (!Number.isFinite(t) || !Number.isFinite(inS) || !Number.isFinite(outS) || span <= 0) return null;
    if (t < inS || t > outS) return null;
    return (t - inS) / span;
}

/**
 * Janela horizontal de um balde [t0, t1] como frações do clipe, com clamp nas
 * bordas (baldes que transpõem in/out entram parcialmente). Baldes totalmente
 * fora do trecho voltam null — descarte cedo sem tocar no canvas.
 */
export function janelaBalde(t0, t1, inS, outS) {
    const span = outS - inS;
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || !Number.isFinite(inS) || !Number.isFinite(outS) || span <= 0) return null;
    const u0 = (t0 - inS) / span;
    const u1 = (t1 - inS) / span;
    if (u1 <= 0 || u0 >= 1) return null; // inteiramente antes/depois do trecho
    return {
        u0: Math.min(Math.max(u0, 0), 1),
        u1: Math.min(Math.max(u1, 0), 1)
    };
}

export class CapiauTimelineRenderer {
    constructor() {
        this.canvas = document.getElementById("timeline-canvas");
        if (!this.canvas) {
            console.error("Elemento timeline-canvas não encontrado!");
            return;
        }
        this.ctx = this.canvas.getContext("2d");

        // Configurações visuais
        this.rulerHeight = 30;

        // Cores do tema (Sintonizado com CSS Glassmorphism)
        this.colors = {
            bg: "#111827",            // Fundo escuro base (gray-900)
            rulerBg: "#0f172a",       // Fundo da régua (slate-900)
            rulerTicks: "#475569",    // Linhas de escala (slate-600)
            rulerText: "#94a3b8",     // Texto do timecode (slate-400)
            textPrimary: "#f8fafc",
            textSecondary: "#cbd5e1",
            playhead: "#ef4444",      // Vermelho vibrante
            borderGlass: "rgba(255, 255, 255, 0.08)",
            selection: "rgba(255, 255, 255, 0.85)",
            lockedOverlay: "rgba(0, 0, 0, 0.25)",
            ghostGreenBg: "rgba(34, 197, 94, 0.12)", // Sugestões de inserção
            ghostGreenBorder: "rgba(34, 197, 94, 0.6)",
            ghostAmberBg: "rgba(245, 158, 11, 0.12)", // Sugestões de substituição
            ghostAmberBorder: "rgba(245, 158, 11, 0.6)",
            ghostRedHachure: "rgba(239, 68, 68, 0.25)", // Sugestões de remoção
            ghostRedBorder: "rgba(239, 68, 68, 0.6)"
        };

        this.isDirty = true; // Flag para solicitar redesenho reativo
        this.audioDiagCount = -1; // Contagem de análises publicadas em STATE.audioDiag (-1 força 1º redraw)
        this.photoThumbCache = {}; // Cache de miniaturas (Image) de fotos por id
        this.videoThumbCache = {}; // Cache de miniaturas de vídeo: key "video_id_time" -> { img: Image, loaded: boolean, timestamp: float }
        this.marqueeBox = null; // Caixa translúcida de seleção por retângulo: { x, y, width, height }
        this.highlightedMatchClipIds = new Set(); // IDs de clipes em destaque temporário de Match Frame
        this._matchFlashTimer = null;
        this.syncBadgeRects = new Map(); // Mapa de retângulos dos badges de sincronia A/V (clipId -> rect)
        if (typeof window !== "undefined" && window.addEventListener) window.addEventListener(THEME_CHANGED_EVENT, () => { this.isDirty = true; });
        this.init();
    }

    // ── GEOMETRIA DAS PISTAS ────────────────────────────────────────────

    /**
     * Retorna a lista de lanes visíveis: [{track, top, height}] já com scroll vertical aplicado.
     */
    getTrackLanes() {
        const viewportH = Math.max(0, (this.height || 200) - (this.rulerHeight || 30));
        TIMELINE_STATE.clampScrollTop(viewportH);
        const lanes = [];
        let y = this.rulerHeight - TIMELINE_STATE.scrollTop;
        for (const track of TIMELINE_STATE.tracks) {
            const h = TIMELINE_STATE.trackHeight(track);
            lanes.push({ track, top: y, height: h });
            y += h;
        }
        return lanes;
    }

    /** Retorna a lane de uma pista pelo id ou nome da pista (ou null). */
    getLane(trackId) {
        if (!trackId) return null;
        const lanes = this.getTrackLanes();
        const target = String(trackId).trim().toLowerCase();

        let lane = lanes.find(l => String(l.track.id).toLowerCase() === target);
        if (lane) return lane;

        lane = lanes.find(l => l.track.name && String(l.track.name).toLowerCase() === target);
        if (lane) return lane;

        if (target.includes("broll") || target.includes("b-roll")) {
            lane = lanes.find(l => String(l.track.id).toLowerCase() === "v2" || (l.track.name && l.track.name.toLowerCase().includes("b-roll")));
            if (lane) return lane;
        }
        if (target.includes("fala") || target.includes("main")) {
            lane = lanes.find(l => String(l.track.id).toLowerCase() === "v1" || (l.track.name && l.track.name.toLowerCase().includes("fala")));
            if (lane) return lane;
        }

        return lanes.find(l => l.track.kind === "video") || lanes[0] || null;
    }

    /** Retorna a pista sob a coordenada Y do canvas (ou null se fora). */
    getTrackAtY(y) {
        if (y < this.rulerHeight) return null;
        for (const lane of this.getTrackLanes()) {
            if (y >= lane.top && y < lane.top + lane.height) return lane.track;
        }
        return null;
    }

    /** Estilo da pista já no modo de cor escolhido na Aparência (coloridas / dessaturadas / mono). */
    getTrackStyle(track) {
        const kind = ["ai", "text", "audio"].includes(track.kind) ? track.kind : "video";
        return applyTrackMode(this.getBaseTrackStyle(track), themeColor("track-mode", "coloridas"), kind);
    }

    /** Estilo visual de uma pista de vídeo pelo identificador ou índice entre as pistas de vídeo. */
    getBaseTrackStyle(track) {
        if (track.kind === "ai") return AI_TRACK_STYLE;
        if (track.kind === "text") return TEXT_TRACK_STYLE;
        if (track.kind === "audio") return AUDIO_TRACK_STYLE;
        if (track.id === "V1") return TRACK_PALETTE[0]; // roxo clássico NLE para pista principal
        if (track.id === "V2") return TRACK_PALETTE[1]; // ciano para B-Roll
        const otherVideoTracks = TIMELINE_STATE.getVideoTracks().filter(t => t.id !== "V1" && t.id !== "V2");
        const idx = otherVideoTracks.findIndex(t => t.id === track.id);
        const paletteIdx = idx >= 0 ? 2 + (idx % (TRACK_PALETTE.length - 2)) : 0;
        return TRACK_PALETTE[paletteIdx];
    }

    // ── CICLO DE VIDA ───────────────────────────────────────────────────

    setCanvas(canvas) {
        if (!canvas) return;

        // Remove listener de resize e para de observar
        if (this.canvas) {
            const oldWin = this.canvas.ownerDocument.defaultView || window;
            oldWin.removeEventListener("resize", this.boundResize);
            if (this.resizeObserver && this.canvas.parentNode) {
                this.resizeObserver.unobserve(this.canvas.parentNode);
            }
        }

        this.canvas = canvas;
        this.ctx = canvas.getContext("2d");

        // Adiciona o listener na nova janela do canvas
        const newWin = canvas.ownerDocument.defaultView || window;
        newWin.addEventListener("resize", this.boundResize);

        if (this.resizeObserver && this.canvas.parentNode) {
            this.resizeObserver.observe(this.canvas.parentNode);
        }

        this.resize();
        this.requestRedraw();
    }

    init() {
        this.boundResize = () => {
            this.resize();
        };

        const win = this.canvas ? (this.canvas.ownerDocument.defaultView || window) : window;
        win.addEventListener("resize", this.boundResize);

        // ResizeObserver para detectar mudanças de tamanho do contêiner da timeline
        this.resizeObserver = new ResizeObserver(() => {
            this.resize();
        });
        if (this.canvas && this.canvas.parentNode) {
            this.resizeObserver.observe(this.canvas.parentNode);
        }

        // Ajustar tamanho do Canvas e High-DPI inicial
        this.resize();

        STATE.on("leftTabChanged", () => {
            requestAnimationFrame(() => this.resize());
        });
        STATE.on("rightTabChanged", () => {
            requestAnimationFrame(() => this.resize());
        });

        // Ouvintes de evento do estado para redesenho reativo
        STATE.on("timelineCutsUpdated", (cuts) => {
            WaveformManager.preloadForClips(cuts || TIMELINE_STATE.cuts);
            this.requestRedraw();
        });
        STATE.on("timelineGhostUpdated", () => this.requestRedraw());
        STATE.on("timelineTracksChanged", () => this.requestRedraw());
        STATE.on("timelineFpsChanged", () => this.requestRedraw());
        STATE.on("timelineZoomChanged", () => this.requestRedraw());
        STATE.on("timelineScrollChanged", () => this.requestRedraw());
        STATE.on("timelineVScrollChanged", () => this.requestRedraw());
        STATE.on("timelinePlayheadChanged", () => this.requestRedraw());
        STATE.on("timelineMarkersChanged", () => this.requestRedraw());
        STATE.on("timelineGapSelected", () => this.requestRedraw());
        STATE.on("timelineSnappingChanged", () => this.requestRedraw());
        STATE.on("activeVideoChanged", () => this.requestRedraw());
        STATE.on("waveformLoaded", () => this.requestRedraw());
        STATE.on("timelineInOutChanged", () => this.requestRedraw());
        STATE.on("timelineShowInOutRulerBadgeChanged", () => this.requestRedraw());
        STATE.on("timelineLoopChanged", () => this.requestRedraw());
        WaveformManager.addListener(() => this.requestRedraw());
        STATE.on("timelineRenderCacheChanged", () => this.requestRedraw());
        if (typeof window !== "undefined") window.TIMELINE_RENDERER = this;

        // Guias de interação e drop
        this.activeSnapFrame = null;
        this.dropIndicator = null;
        this.previa = null; // posição animada do trecho arrastado (ver avancarPrevia)
        this.hoveredGap = null;
        this.bladeGuide = null; // { frame, track, allTracks }
        this.rollingGuide = null; // { frame, track }

        // Inicia o render loop
        this.renderLoop();
    }

    /**
     * Ajusta a resolução lógica do canvas baseado no tamanho real e pixelRatio do dispositivo.
     * Implementa guarda de dimensão e redesenho síncrono para eliminar piscamento e preservar
     * 100% da fidelidade temporal (sem estiramento CSS) durante redimensionamentos verticais e horizontais.
     */
    resize() {
        if (!this.canvas || !this.canvas.parentNode) return;
        const rect = this.canvas.parentNode.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        const dpr = window.devicePixelRatio || 1;
        const targetW = Math.round(rect.width * dpr);
        const targetH = Math.round((rect.height || 200) * dpr);

        this.width = rect.width;
        this.height = rect.height || 200; // Altura padrão do wrapper
        const viewportH = Math.max(0, this.height - this.rulerHeight);
        TIMELINE_STATE.clampScrollTop(viewportH);

        // Guarda de Dimensões Reais: se a resolução física do canvas não mudou, não reseta a GPU
        if (this.canvas.width === targetW && this.canvas.height === targetH) {
            this.requestRedraw();
            return;
        }

        // Atualiza a resolução do canvas e reconstrói a escala DPR
        this.canvas.width = targetW;
        this.canvas.height = targetH;
        this.ctx.scale(dpr, dpr);

        // Redesenho síncrono imediato: garante que o canvas nunca seja entregue vazio/transparente
        this.draw();
        this.isDirty = false;
    }

    /**
     * Sinaliza que um redesenho é necessário no próximo frame.
     */
    requestRedraw() {
        this.isDirty = true;
    }

    /**
     * Render loop reativo baseado em requestAnimationFrame.
     */
    renderLoop() {
        // O diagnóstico é publicado por chave DENTRO do mesmo objeto STATE.audioDiag
        // (contrato D3), sem evento dedicado: comparar só a contagem de entradas é
        // barato e pede um redesenho quando uma análise nova chega.
        const diagCount = STATE.audioDiag ? Object.keys(STATE.audioDiag).length : 0;
        if (diagCount !== this.audioDiagCount) {
            this.audioDiagCount = diagCount;
            this.isDirty = true;
        }
        // Animação contínua sutil enquanto houver extração de waveforms em voo
        if (WaveformManager && typeof WaveformManager.hasInFlight === "function" && WaveformManager.hasInFlight()) {
            this.isDirty = true;
        }
        // Marca temporária de trechos (lista "Para conferir"): anima e some sozinha
        if (this._trechosMarcados) this.isDirty = true;
        if (this.isDirty) {
            this.draw();
            this.isDirty = Boolean(this.previa?.animando); // a prévia do arraste pede o próximo quadro
        }
        requestAnimationFrame(() => this.renderLoop());
    }

    /**
     * Método principal de desenho.
     */
    draw() {
        const ctx = this.ctx;
        if (!ctx) return;

        // Limpa o canvas
        ctx.fillStyle = themeColor("surface-3", this.colors.bg);
        ctx.fillRect(0, 0, this.width, this.height);

        // Fila de overlays provisórios funcionais (pílulas dB, leituras de ferramentas)
        // renderizada ao final para sempre permanecer acima dos títulos e conteúdos da timeline.
        this._transientOverlays = [];

        this.avancarPrevia();

        // Desenha trilhas de fundo
        this.drawTracksBackground();

        // Desenha os gaps (espaços vazios selecionados / hover)
        this.drawGaps();

        // Desenha os clipes salvos
        this.drawClips();

        // Desenha transições de junção (Task 15: Crossfade de Áudio / Task 16: Transições de Vídeo)
        this.drawTransitions();

        // Desenha hachura diagonal sutil neutra translúcida sobre pistas travadas com cadeado (Task 23)
        this.drawLockedTracksOverlay();

        // Desenha as sugestões fantasma da IA (Ghost Clips)
        this.drawGhostClips();

        // Desenha guias de snapping e indicador de inserção/drop
        this.drawDropAndSnapGuides();

        // Pré-computa métricas do badge In/Out para sincronizar régua e caixa anti-colisão
        this._currentInOutBadge = this.getInOutBadgeInfo();

        // Desenha a grade e a régua de tempo (por cima das pistas roladas)
        this.drawRuler();

        // Desenha a região e os colchetes In/Out na régua
        this.drawInOutRegion();

        // Desenha marcadores na timeline
        this.drawMarkers();

        // Desenha a caixa translúcida de seleção por retângulo (Marquee)
        this.drawMarqueeBox();

        // Marca por alguns segundos o trecho escolhido na lista "Para conferir" do Índice
        this.drawTrechosMarcados();

        // Desenha o cursor do Playhead (currentTime)
        this.drawPlayhead();

        // Passagem final sem recorte: overlays funcionais provisórios acima de tudo (Design System Sec. XII)
        this.drawTransientOverlays();
    }

    /**
     * Renderiza pílulas e cards provisórios funcionais acima de títulos de mídia, formas de onda e régua.
     */
    drawTransientOverlays() {
        const ctx = this.ctx;
        const fila = this._transientOverlays;
        if (!ctx || !Array.isArray(fila) || fila.length === 0) return;

        const viewport = {
            width: this.width,
            height: this.height,
            rulerHeight: this.rulerHeight || 0,
        };
        for (const item of fila) {
            if (item && item.tipo === "faixa-volume-db" && typeof desenharPilulaFaixaVolume === "function") {
                desenharPilulaFaixaVolume(ctx, item, viewport);
            }
        }
    }

    /**
     * Desenha uma hachura diagonal neutra translúcida (45°) sobre pistas travadas com cadeado físico,
     * sinalizando proteção absoluta sem distorcer as cores originais dos clipes subjacentes.
     */
    drawLockedTracksOverlay() {
        const ctx = this.ctx;
        if (!ctx) return;

        const lanes = this.getTrackLanes();
        if (!lanes || lanes.length === 0) return;

        const step = 12;

        lanes.forEach(lane => {
            const track = lane.track;
            if (!track || !track.locked || track.kind === "ai" || track.hidden) return;
            if (lane.top + lane.height <= this.rulerHeight || lane.top >= this.height) return;

            const yTop = Math.max(this.rulerHeight, lane.top);
            const yBottom = Math.min(this.height, lane.top + lane.height);
            const drawH = yBottom - yTop;
            if (drawH <= 0 || this.width <= 0) return;

            ctx.save();
            ctx.beginPath();
            ctx.rect(0, yTop, this.width, drawH);
            ctx.clip();

            // Véu neutro sutil para reforçar legibilidade da hachura sem tingir os clipes
            ctx.fillStyle = "rgba(8, 10, 16, 0.24)";
            ctx.fillRect(0, yTop, this.width, drawH);

            // Linhas diagonais a 45° neutras translúcidas (padrão Premiere Pro / DaVinci Resolve)
            ctx.strokeStyle = "rgba(255, 255, 255, 0.11)";
            ctx.lineWidth = 1;
            ctx.beginPath();
            const span = lane.height;
            const y0 = lane.top;
            const y1 = lane.top + span;
            for (let x = -span; x < this.width + span; x += step) {
                ctx.moveTo(x, y1);
                ctx.lineTo(x + span, y0);
            }
            ctx.stroke();
            ctx.restore();
        });
    }

    /**
     * Desenha a seleção e destaque de gaps (espaços vazios entre clipes).
     */
    drawGaps() {
        const ctx = this.ctx;
        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const selectedGap = TIMELINE_STATE.selectedGap;
        const hoveredGap = this.hoveredGap;

        if (!selectedGap && !hoveredGap) return;

        const gapsToDraw = [];
        if (hoveredGap && (!selectedGap || selectedGap.trackId !== hoveredGap.trackId || selectedGap.startFrame !== hoveredGap.startFrame)) {
            gapsToDraw.push({ gap: hoveredGap, isSelected: false });
        }
        if (selectedGap) {
            gapsToDraw.push({ gap: selectedGap, isSelected: true });
        }

        gapsToDraw.forEach(({ gap, isSelected }) => {
            const lane = this.getLane(gap.trackId);
            if (!lane || lane.track.hidden) return;
            if (lane.top + lane.height < this.rulerHeight || lane.top > this.height) return;

            const startX = (gap.startFrame - scrollLeft) * zoom;
            const width = gap.durationFrames * zoom;

            if (startX + width < 0 || startX > this.width) return;

            const clipY = lane.top;
            const clipHeight = lane.height;

            ctx.save();
            if (isSelected) {
                ctx.fillStyle = "rgba(6, 182, 212, 0.15)";
                ctx.fillRect(startX, clipY, width, clipHeight);

                ctx.strokeStyle = "rgba(6, 182, 212, 0.85)";
                ctx.lineWidth = 1.5;
                ctx.setLineDash([4, 4]);
                ctx.strokeRect(startX + 1, clipY + 1, Math.max(1, width - 2), clipHeight - 2);
                ctx.setLineDash([]);
            } else {
                ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
                ctx.fillRect(startX, clipY, width, clipHeight);
                ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
                ctx.lineWidth = 1;
                ctx.setLineDash([2, 4]);
                ctx.strokeRect(startX, clipY, width, clipHeight);
                ctx.setLineDash([]);
            }
            ctx.restore();
        });
    }

    /**
     * Um passo da animação da prévia: o trecho desliza até o lugar e, em "Empurrar", os clipes
     * depois da emenda se afastam. Sem arraste, a fresta se fecha.
     */
    avancarPrevia() {
        const ind = this.dropIndicator?.type === "entrada" ? this.dropIndicator : null;
        const p = this.previa;
        if (!ind && !p) return;
        const zoom = TIMELINE_STATE.zoom;
        const empurra = ind?.modo === "empurrar";
        const chave = ind ? `${ind.pistaVideo}|${ind.pistaAudio}|${ind.novaVideo}|${ind.novaAudio}` : null;
        const alvo = {
            x: ind ? ind.quadro : (p?.x ?? 0),
            w: ind ? (empurra ? Math.min(FRESTA_PX, Math.max(18, ind.duracao * zoom)) : Math.max(3, ind.duracao * zoom)) : (p?.w ?? 0),
            fresta: empurra ? Math.min(FRESTA_PX, Math.max(18, ind.duracao * zoom)) : 0
        };
        const win = this.canvas?.ownerDocument?.defaultView;
        const parado = Boolean(win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
        const nova = { ...alvo, chave, emenda: p?.emenda ?? null, pistas: p?.pistas ?? new Set(), animando: false };
        if (empurra && (!p || p.emenda !== ind.quadro)) {
            nova.emenda = ind.quadro;
            nova.pistas = new Set([...TIMELINE_STATE.getSyncLockedTrackIds(), ind.pistaVideo, ind.pistaAudio]);
        }
        if (!parado) {
            const rumo = (de, ate, folga) => {
                const v = de + (ate - de) * 0.32;
                if (Math.abs(ate - v) <= folga) return ate;
                nova.animando = true;
                return v;
            };
            nova.fresta = rumo(p && p.emenda === nova.emenda ? p.fresta : 0, alvo.fresta, 0.5);
            if (p && ind && p.chave === chave) {
                nova.x = rumo(p.x, alvo.x, 0.5 / zoom);
                nova.w = rumo(p.w, alvo.w, 0.5);
            }
        }
        this.previa = ind || nova.fresta > 0 ? nova : null;
    }

    /** Solto o trecho, os clipes já estão no lugar de verdade: a fresta da prévia some na hora. */
    encerrarPrevia() {
        this.previa = null;
    }

    /** Quanto a prévia de "Empurrar" afasta o que começa neste quadro (px). */
    desvioPrevia(trackId, quadro) {
        const p = this.previa;
        return p && p.fresta && quadro >= p.emenda && p.pistas.has(trackId) ? p.fresta : 0;
    }

    /** Prévia do trecho arrastado da biblioteca, das falas ou da Busca, na pista e do jeito em que vai entrar. */
    drawEntrada(ind) {
        const ctx = this.ctx;
        const p = this.previa;
        if (!p) return;
        const x = (p.x - TIMELINE_STATE.scrollLeftFrame) * TIMELINE_STATE.zoom;
        const w = ind.modo === "empurrar" ? p.fresta : p.w;
        const cor = {
            empurrar: themeColor("drop-push", "#8b5cf6"),
            sobrescrever: themeColor("drop-over", "#f59e0b"),
            encaixar: themeColor("accent", "#06b6d4")
        }[ind.modo];
        const lanes = this.getTrackLanes();
        const nova = 16; // altura da tira que anuncia uma pista nova
        const lugar = (id, criar, tipo) => {
            if (id) return lanes.find(l => l.track.id === id) || null;
            if (!criar) return null;
            const doTipo = lanes.filter(l => l.track.kind === tipo);
            if (!doTipo.length) return null;
            const ultima = doTipo[doTipo.length - 1];
            return tipo === "video"
                ? { top: Math.max(this.rulerHeight, doTipo[0].top - nova), height: nova }
                : { top: Math.min(this.height - nova, ultima.top + ultima.height), height: nova };
        };
        const imagem = lugar(ind.pistaVideo, ind.novaVideo, "video");
        const som = lugar(ind.pistaAudio, ind.novaAudio, "audio");
        const principal = imagem || som;
        if (!principal) return;

        ctx.save();
        for (const id of ind.somCoberto) {
            const lane = lugar(id);
            if (!lane) continue;
            ctx.globalAlpha = 0.18;
            ctx.fillStyle = cor;
            ctx.fillRect(x, lane.top, w, lane.height);
        }
        for (const lane of [imagem, som]) {
            if (!lane) continue;
            ctx.globalAlpha = lane === principal ? 0.3 : 0.18;
            ctx.fillStyle = cor;
            ctx.fillRect(x, lane.top, w, lane.height);
            ctx.globalAlpha = lane === principal ? 1 : 0.6;
            ctx.fillRect(x, lane.top, w, 2);
            ctx.fillRect(x, lane.top, 1.5, lane.height);
            if (ind.modo !== "empurrar") ctx.fillRect(x + w - 1.5, lane.top, 1.5, lane.height);
        }

        // Etiqueta: o jeito de entrar e a duração. Fica à vista mesmo que o trecho comece fora da tela.
        const segundos = (ind.duracao / (TIMELINE_STATE.fps || 24)).toFixed(1).replace(".", ",");
        ctx.globalAlpha = 1;
        ctx.font = "600 10px Outfit, sans-serif";
        ctx.textBaseline = "middle";
        const texto = `${ind.rotulo}  ${segundos} s`;
        const largura = ctx.measureText(texto).width + 12;
        const ex = Math.max(4, Math.min(this.width - largura - 4, x + 4));
        const ey = Math.max(this.rulerHeight + 2, principal.height > 30 ? principal.top + 6 : principal.top);
        ctx.fillStyle = cor;
        ctx.fillRect(ex, ey, largura, 16);
        ctx.fillStyle = "#0b0b0f";
        ctx.fillText(texto, ex + 6, ey + 8.5);

        if (ind.title && principal.height > 44 && w > 60) {
            ctx.beginPath();
            ctx.rect(x, principal.top, w - 4, principal.height);
            ctx.clip();
            ctx.font = "500 10px Outfit, sans-serif";
            ctx.fillStyle = "#ffffff";
            ctx.fillText(ind.title, Math.max(4, x) + 6, principal.top + 32);
        }
        ctx.restore();
    }

    /**
     * Desenha guias visuais verticais de Snapping e indicadores de Inserção (Ripple Drop) / Overwrite.
     */
    drawDropAndSnapGuides() {
        const ctx = this.ctx;
        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;

        // 1. Linha vertical de Snapping
        if (this.activeSnapFrame !== null && this.activeSnapFrame !== undefined) {
            const snapX = (this.activeSnapFrame - scrollLeft) * zoom;
            if (snapX >= 0 && snapX <= this.width) {
                ctx.save();
                ctx.strokeStyle = "rgba(6, 182, 212, 0.9)";
                ctx.lineWidth = 1;
                ctx.setLineDash([3, 3]);
                ctx.beginPath();
                ctx.moveTo(snapX, this.rulerHeight);
                ctx.lineTo(snapX, this.height);
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.restore();
            }
        }

        // 2. Indicador de Inserção (Ripple Drop Line) ou Overwrite Ghost
        if (this.dropIndicator) {
            const { type, frame, trackId, durationFrames } = this.dropIndicator;
            const startX = (frame - scrollLeft) * zoom;

            if (type === "insert") {
                // Barra vertical com setas nas extremidades
                const lane = this.getLane(trackId);
                const topY = lane ? lane.top : this.rulerHeight;
                const botY = lane ? lane.top + lane.height : this.height;

                ctx.save();
                ctx.strokeStyle = "#8b5cf6"; // Violeta vibrante
                ctx.fillStyle = "#8b5cf6";
                ctx.lineWidth = 2;

                ctx.beginPath();
                ctx.moveTo(startX, topY);
                ctx.lineTo(startX, botY);
                ctx.stroke();

                // Triângulo superior
                ctx.beginPath();
                ctx.moveTo(startX - 5, topY);
                ctx.lineTo(startX + 5, topY);
                ctx.lineTo(startX, topY + 7);
                ctx.closePath();
                ctx.fill();

                // Triângulo inferior
                ctx.beginPath();
                ctx.moveTo(startX - 5, botY);
                ctx.lineTo(startX + 5, botY);
                ctx.lineTo(startX, botY - 7);
                ctx.closePath();
                ctx.fill();

                // Etiqueta indicativa de Ripple Insert
                if (lane && lane.height > 24) {
                    ctx.font = "bold 9px Outfit, sans-serif";
                    ctx.fillStyle = "#8b5cf6";
                    ctx.textBaseline = "top";
                    ctx.fillText("[RIPPLE INSERT]", startX + 8, topY + 6);
                }

                ctx.restore();
            } else if (type === "overwrite") {
                const lane = this.getLane(trackId);
                if (lane && durationFrames > 0) {
                    const width = durationFrames * zoom;
                    const isPhoto = this.dropIndicator.mediaType === "photo";
                    const bgGrad = isPhoto ? "rgba(6, 182, 212, 0.22)" : "rgba(139, 92, 246, 0.25)";
                    const borderStroke = isPhoto ? "rgba(6, 182, 212, 0.85)" : "rgba(139, 92, 246, 0.9)";

                    ctx.save();
                    // Fundo translúcido do clipe fantasma
                    ctx.fillStyle = bgGrad;
                    ctx.fillRect(startX, lane.top, width, lane.height);

                    // Borda tracejada sutil de preview/ghost
                    ctx.strokeStyle = borderStroke;
                    ctx.lineWidth = 1.5;
                    ctx.setLineDash([4, 2]);
                    ctx.strokeRect(startX, lane.top, width, lane.height);
                    ctx.setLineDash([]);

                    // Renderizar texto e badges no clipe fantasma se houver espaço
                    if (width > 24 && lane.height > 20) {
                        const title = this.dropIndicator.title || (isPhoto ? "Foto" : "Vídeo");
                        const durSec = durationFrames / ((window.TIMELINE_STATE && window.TIMELINE_STATE.fps) ? window.TIMELINE_STATE.fps : 24);
                        const durText = `${durSec.toFixed(1)}s`;

                        ctx.font = "bold 10px Outfit, sans-serif";
                        ctx.textBaseline = "top";

                        // Badge / Tipo
                        const badgeText = isPhoto ? "[FOTO]" : "[VÍDEO]";
                        const badgeWidth = ctx.measureText(badgeText).width;

                        ctx.fillStyle = isPhoto ? "rgba(6, 182, 212, 0.9)" : "rgba(168, 85, 247, 0.9)";
                        ctx.fillText(badgeText, startX + 6, lane.top + 5);

                        // Título
                        if (width > badgeWidth + 50) {
                            ctx.fillStyle = "#e2e8f0";
                            ctx.font = "500 10px Outfit, sans-serif";
                            const maxTitleW = width - badgeWidth - 70;
                            let displayTitle = title;
                            if (ctx.measureText(displayTitle).width > maxTitleW && maxTitleW > 20) {
                                while (displayTitle.length > 3 && ctx.measureText(displayTitle + "…").width > maxTitleW) {
                                    displayTitle = displayTitle.slice(0, -1);
                                }
                                displayTitle += "…";
                            }
                            if (maxTitleW > 20) {
                                ctx.fillText(displayTitle, startX + badgeWidth + 10, lane.top + 5);
                            }
                        }

                        // Duração no canto inferior esquerdo
                        if (width > 60 && lane.height > 32) {
                            ctx.font = "10px monospace";
                            ctx.fillStyle = "rgba(255, 255, 255, 0.75)";
                            ctx.textBaseline = "bottom";
                            ctx.fillText(durText, startX + 6, lane.top + lane.height - 4);
                        }
                    }

                    // Se for vídeo com áudio embutido e houver pista de áudio vinculada correspondente
                    if (!isPhoto && window.TIMELINE_STATE && typeof window.TIMELINE_STATE.pairedAudioTrackId === "function") {
                        const pairedAudioId = window.TIMELINE_STATE.pairedAudioTrackId(trackId);
                        if (pairedAudioId) {
                            const audioLane = this.getLane(pairedAudioId);
                            if (audioLane) {
                                ctx.fillStyle = "rgba(16, 185, 129, 0.18)"; // Verde Esmeralda / Áudio
                                ctx.fillRect(startX, audioLane.top, width, audioLane.height);
                                ctx.strokeStyle = "rgba(16, 185, 129, 0.75)";
                                ctx.lineWidth = 1.5;
                                ctx.setLineDash([4, 2]);
                                ctx.strokeRect(startX, audioLane.top, width, audioLane.height);
                                ctx.setLineDash([]);

                                if (width > 30 && audioLane.height > 18) {
                                    ctx.fillStyle = "rgba(16, 185, 129, 0.9)";
                                    ctx.font = "bold 9px Outfit, sans-serif";
                                    ctx.textBaseline = "top";
                                    ctx.fillText("[ÁUDIO]", startX + 6, audioLane.top + 4);
                                }
                            }
                        }
                    }

                    ctx.restore();
                }
            } else if (type === "entrada") {
                this.drawEntrada(this.dropIndicator);
            } else if (type === "replace") {
                // Replace Edit (Task 9): realce do clipe alvo — a mídia arrastada com Alt
                // substitui o conteúdo preservando duração, efeitos (Ken Burns) e cor.
                const lane = this.getLane(trackId);
                if (lane && durationFrames > 0) {
                    const width = durationFrames * zoom;

                    ctx.save();
                    ctx.fillStyle = "rgba(244, 63, 94, 0.20)"; // Rosa (substituição)
                    ctx.fillRect(startX, lane.top, width, lane.height);

                    ctx.strokeStyle = "rgba(244, 63, 94, 0.95)";
                    ctx.lineWidth = 2;
                    ctx.setLineDash([6, 3]);
                    ctx.strokeRect(startX + 1, lane.top + 1, Math.max(0, width - 2), Math.max(0, lane.height - 2));
                    ctx.setLineDash([]);

                    if (width > 30 && lane.height > 20) {
                        ctx.font = "bold 9px Outfit, sans-serif";
                        ctx.textBaseline = "top";
                        ctx.fillStyle = "rgba(244, 63, 94, 0.95)";
                        ctx.fillText("[REPLACE]", startX + 6, lane.top + 5);

                        if (width > 110 && lane.height > 34) {
                            ctx.font = "500 9px Outfit, sans-serif";
                            ctx.fillStyle = "rgba(255, 255, 255, 0.8)";
                            const replaceSubtitle = this.dropIndicator.subtitle || "Mantém duração + efeitos";
                            ctx.fillText(replaceSubtitle, startX + 6, lane.top + 18);
                        }
                    }
                    ctx.restore();
                }
            }
        }

        // 3. Guia da Ferramenta Lâmina / Gilete (Blade Tool - Linha vertical tracejada âmbar)
        if (this.bladeGuide && this.bladeGuide.frame !== null && this.bladeGuide.frame !== undefined) {
            const bladeX = (this.bladeGuide.frame - scrollLeft) * zoom;
            if (bladeX >= 0 && bladeX <= this.width) {
                ctx.save();
                ctx.strokeStyle = "#f59e0b"; // Âmbar vibrante
                ctx.lineWidth = 1.5;
                ctx.setLineDash([4, 3]);
                ctx.beginPath();

                let topY = this.rulerHeight;
                let botY = this.height;

                if (!this.bladeGuide.allTracks && this.bladeGuide.track) {
                    const lane = this.getLane(this.bladeGuide.track);
                    if (lane) {
                        topY = lane.top;
                        botY = lane.top + lane.height;
                    }
                }

                ctx.moveTo(bladeX, topY);
                ctx.lineTo(bladeX, botY);
                ctx.stroke();
                ctx.setLineDash([]);

                // Marcador indicador na ponta superior do corte
                ctx.fillStyle = "#f59e0b";
                ctx.beginPath();
                ctx.moveTo(bladeX, topY + 1);
                ctx.lineTo(bladeX - 4, topY + 6);
                ctx.lineTo(bladeX + 4, topY + 6);
                ctx.closePath();
                ctx.fill();

                ctx.restore();
            }
        }

        // 4. Guia da Ferramenta Rolling Edit (Linha dupla vertical ciano sobre a emenda)
        if (this.rollingGuide && this.rollingGuide.frame !== null && this.rollingGuide.frame !== undefined) {
            const seamX = (this.rollingGuide.frame - scrollLeft) * zoom;
            if (seamX >= 0 && seamX <= this.width) {
                ctx.save();
                let topY = this.rulerHeight;
                let botY = this.height;

                if (this.rollingGuide.track) {
                    const lane = this.getLane(this.rollingGuide.track);
                    if (lane) {
                        topY = lane.top;
                        botY = lane.top + lane.height;
                    }
                }

                ctx.shadowColor = "rgba(6, 182, 212, 0.6)";
                ctx.shadowBlur = 6;

                // Duas linhas verticais paralelas ciano (#00e5ff)
                ctx.strokeStyle = "#00e5ff";
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.moveTo(seamX - 2, topY);
                ctx.lineTo(seamX - 2, botY);
                ctx.moveTo(seamX + 2, topY);
                ctx.lineTo(seamX + 2, botY);
                ctx.stroke();

                // Colchetes / abas indicativas no topo e base da emenda
                ctx.fillStyle = "#00e5ff";
                ctx.fillRect(seamX - 4, topY, 8, 3);
                ctx.fillRect(seamX - 4, botY - 3, 8, 3);

                ctx.restore();
            }
        }
    }

    /**
     * Desenha as faixas de fundo e linhas horizontais divisórias (dinâmico).
     */
    drawTracksBackground() {
        const ctx = this.ctx;

        for (const lane of this.getTrackLanes()) {
            if (lane.top + lane.height < this.rulerHeight || lane.top > this.height) continue;

            if (lane.track.hidden) {
                ctx.fillStyle = "rgba(6, 182, 212, 0.15)";
                ctx.fillRect(0, lane.top, this.width, lane.height);
                ctx.strokeStyle = "rgba(6, 182, 212, 0.3)";
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(0, lane.top + lane.height);
                ctx.lineTo(this.width, lane.top + lane.height);
                ctx.stroke();
                continue;
            }

            const style = this.getTrackStyle(lane.track);
            ctx.fillStyle = themeColor("tint-1", style.bg);
            ctx.fillRect(0, lane.top, this.width, lane.height);

            // Pista travada: leve escurecimento
            if (lane.track.locked && lane.track.kind !== "ai") {
                ctx.fillStyle = this.colors.lockedOverlay;
                ctx.fillRect(0, lane.top, this.width, lane.height);
            }

            // Divisória inferior
            ctx.strokeStyle = themeColor("line-weak", this.colors.borderGlass);
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(0, lane.top + lane.height);
            ctx.lineTo(this.width, lane.top + lane.height);
            ctx.stroke();

            // Placeholder da pista de IA vazia
            if (lane.track.kind === "ai" && TIMELINE_STATE.ghostTrack.length === 0) {
                ctx.fillStyle = "rgba(34, 197, 94, 0.35)";
                ctx.font = "italic 10px Inter, sans-serif";
                const msg = TIMELINE_STATE.aiAnalysisRunning
                    ? "IA analisando o corte atual..."
                    : "Pista de IA — use ✨ Sugerir (ou o seletor de Persona) para analisar o corte atual";
                ctx.fillText(msg, 12, lane.top + lane.height / 2 + 3);
            }
        }
    }

    /**
     * Desenha a régua de tempo adaptativa com marcas de subdivisão e timecode dinâmico.
     * Suporta zoom de alta precisão até o nível de frames individuais (:00, :01, :02...).
     */
    /**
     * Desenha a régua de tempo da timeline no topo do canvas (padrão DaVinci Studio Pro 3-Tier).
     * Hierarquia rítmica de 3 níveis de ticks (10px / 6px / 3.5px), espaçamento mínimo anti-barcode de 16px,
     * zona superior isolada para timecodes (Y: 4px) e blindagem contra truncamento no bordo direito do canvas.
     * Suporta dinamicamente qualquer taxa de quadros (23.976, 24, 25, 29.97, 30, 50, 60, 120 fps).
     */
    drawRuler() {
        const ctx = this.ctx;
        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const fps = TIMELINE_STATE.fps || 24;
        const fpsVal = Number(fps) > 0 ? Number(fps) : 24;
        const fpsBase = Math.max(1, Math.round(fpsVal));

        // Fundo da régua
        ctx.fillStyle = themeColor("surface-3", this.colors.rulerBg);
        ctx.fillRect(0, 0, this.width, this.rulerHeight);

        // Borda inferior da régua Y: 30
        ctx.strokeStyle = themeColor("line-weak", this.colors.borderGlass);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, this.rulerHeight);
        ctx.lineTo(this.width, this.rulerHeight);
        ctx.stroke();

        const startFrame = Math.max(0, scrollLeft);
        const endFrame = startFrame + Math.ceil(this.width / zoom);
        // Só força prefixo de horas se o início visível já tiver ultrapassado 1 hora (evita poluir 00:00 - 59:59)
        const forceHours = startFrame >= 3600 * fpsVal;

        // 1. Células visuais e destaque de frames sob zoom microscópico (zoom >= 18px/frame)
        if (zoom >= 18) {
            const playheadF = TIMELINE_STATE.playheadFrame;
            for (let f = Math.floor(startFrame); f <= endFrame; f++) {
                const fx = (f - startFrame) * zoom;
                if (fx + zoom < 0 || fx > this.width) continue;

                // Fundo alternado muito sutil para delimitar cada frame individual como um bloco visual
                if (f === playheadF) {
                    ctx.fillStyle = "rgba(239, 68, 68, 0.16)"; // Leve brilho da agulha de reprodução no frame ativo
                    ctx.fillRect(fx, 0, zoom, this.rulerHeight);
                } else if (f % 2 === 1) {
                    ctx.fillStyle = "rgba(255, 255, 255, 0.02)";
                    ctx.fillRect(fx, 0, zoom, this.rulerHeight);
                }

                // Divisória sutil na base da régua marcando a fronteira de cada frame
                ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
                ctx.lineWidth = 1;
                ctx.beginPath();
                const lineX = Math.round(fx) + 0.5;
                ctx.moveTo(lineX, this.rulerHeight - 4);
                ctx.lineTo(lineX, this.rulerHeight);
                ctx.stroke();
            }
        }

        // 2. Candidatos a intervalo de rótulo (dinâmico e agnóstico de FPS)
        // Subdivisões inteiras de frames para qualquer taxa (24, 25, 30, 50, 60 fps, etc.)
        const frameCandidates = [1];
        if (fpsBase >= 4) {
            for (let d = 2; d < fpsBase; d++) {
                if (fpsBase % d === 0) {
                    frameCandidates.push(d);
                }
            }
            frameCandidates.push(Math.max(1, Math.round(fpsBase / 4)));
            frameCandidates.push(Math.max(1, Math.round(fpsBase / 2)));
        }

        // Multiplicadores inteiros em segundos (1s a 10h)
        const secondMultipliers = [
            1, 2, 5, 10, 15, 30,
            60, 120, 300, 600, 900, 1800,
            3600, 7200, 18000, 36000
        ];
        const secondCandidates = secondMultipliers.map(s => Math.round(s * fpsVal));

        const rawCandidates = [...frameCandidates, ...secondCandidates];
        const candidates = [...new Set(rawCandidates.map(Math.round))].filter(c => c >= 1).sort((a, b) => a - b);

        // 3. Determinar textInterval garantindo respiro e legibilidade tabular
        function getRequiredPx(c) {
            if (c === 1) return 42; // Cada frame individual rotulado requer 42px
            if (c === 2) return 50; // Rótulos a cada 2 frames requerem 50px
            if (c <= 5) return 60;
            if (c < fpsBase) return 70; // Frações de segundo
            return forceHours ? 95 : 85; // Timecode completo "MM:SS" ou "HH:MM:SS"
        }

        let textInterval = candidates[candidates.length - 1];
        for (const c of candidates) {
            if (c * zoom >= getRequiredPx(c)) {
                textInterval = c;
                break;
            }
        }

        // 4. Determinar subTickInterval (mínimo rigoroso de 16px para eliminar efeito código de barras)
        let subTickInterval = textInterval;
        if (textInterval > 1) {
            const minTickPx = 16;
            const divisors = [];
            for (let d = 1; d <= textInterval; d++) {
                if (textInterval % d === 0) divisors.push(d);
            }
            for (const d of divisors) {
                if (d * zoom >= minTickPx) {
                    subTickInterval = d;
                    break;
                }
            }
        }

        const showFrames = textInterval < fpsBase;
        const firstTickFrame = Math.floor(startFrame / subTickInterval) * subTickInterval;
        let lastDrawnTextRight = -9999; // Guarda física de colisão contra sobreposição de números
        const ioBadge = this._currentInOutBadge || this.getInOutBadgeInfo();
        const safeRightMargin = 12; // 12px de proteção antes da borda física do canvas
        const halfInterval = Math.max(1, Math.round(textInterval / 2));
        const halfSecond = Math.max(1, Math.round(fpsBase / 2));

        ctx.font = "600 10px 'Outfit', 'Inter', monospace";
        ctx.textAlign = "left";
        ctx.textBaseline = "top";

        for (let f = firstTickFrame; f <= endFrame; f += subTickInterval) {
            const x = (f - startFrame) * zoom;
            if (x < -40 || x > this.width + 40) continue;

            const frameInt = Math.round(f);
            const isSecond = (frameInt % fpsBase === 0);
            const isTextTick = (frameInt % textInterval === 0);
            const isHalfSec = (frameInt % halfSecond === 0);
            const isHalfInt = (frameInt % halfInterval === 0);

            // Hierarquia Rítmica 3-Tier (DaVinci Studio Pro)
            let tickSize = 3.5;
            let strokeColor = "rgba(255, 255, 255, 0.20)";
            let lineWidth = 1;

            if (isTextTick || isSecond) {
                // Nível 1: Major Tick
                tickSize = 10;
                strokeColor = isSecond ? "rgba(255, 255, 255, 0.85)" : "rgba(255, 255, 255, 0.70)";
                lineWidth = 1.25;
            } else if (isHalfSec || isHalfInt) {
                // Nível 2: Medium Tick
                tickSize = 6;
                strokeColor = "rgba(255, 255, 255, 0.45)";
                lineWidth = 1;
            } else {
                // Nível 3: Minor Tick
                tickSize = 3.5;
                strokeColor = "rgba(255, 255, 255, 0.20)";
                lineWidth = 1;
            }

            // Desenha tick na base (suprime se estiver sob o box do In/Out para manter fundo limpo)
            const tickX = Math.round(x) + 0.5;
            if (!(ioBadge && tickX >= ioBadge.left - 1 && tickX <= ioBadge.right + 1)) {
                ctx.strokeStyle = strokeColor;
                ctx.lineWidth = lineWidth;
                ctx.beginPath();
                ctx.moveTo(tickX, this.rulerHeight - tickSize);
                ctx.lineTo(tickX, this.rulerHeight - 1);
                ctx.stroke();
            }

            // Desenha texto do timecode/frame na zona superior isolada
            if (isTextTick) {
                let label;
                if (isSecond) {
                    // No segundo exato, exibe o timecode completo
                    label = formatRulerTimecode(frameInt, fpsVal, showFrames, forceHours);
                } else if (showFrames) {
                    // Tick de frame fracionário (ex: frame 1, 2, 5, 10, 15...):
                    if (textInterval * zoom >= 75) {
                        label = formatRulerTimecode(frameInt, fpsVal, true, forceHours);
                    } else {
                        const frameInSec = ((frameInt % fpsBase) + fpsBase) % fpsBase;
                        label = `:${String(frameInSec).padStart(2, "0")}`;
                    }
                } else {
                    label = formatRulerTimecode(frameInt, fpsVal, false, forceHours);
                }

                ctx.font = isSecond
                    ? "600 10px 'Outfit', 'Inter', monospace"
                    : "10px 'Outfit', 'Inter', monospace";

                const textWidth = ctx.measureText(label).width;
                let textLeft = Math.round(x) + 4;
                let textRight = textLeft + textWidth;

                // Blindagem de borda direita: evita que o texto seja fatiado pelo fim do canvas
                if (textRight > this.width - safeRightMargin) {
                    // Tenta inverter o alinhamento para o lado esquerdo do tick
                    const altTextLeft = Math.round(x) - textWidth - 4;
                    if (altTextLeft >= lastDrawnTextRight + 12 && altTextLeft >= 4) {
                        textLeft = altTextLeft;
                        textRight = textLeft + textWidth;
                    } else {
                        // Sem espaço seguro sem colidir ou truncar: omite o rótulo
                        continue;
                    }
                }

                // Guarda anti-colisão: nenhum rótulo da régua pode colidir ou ficar sob o Box de In/Out
                if (ioBadge && textRight >= ioBadge.left - 6 && textLeft <= ioBadge.right + 6) {
                    lastDrawnTextRight = Math.max(lastDrawnTextRight, ioBadge.right);
                    continue;
                }

                // Proteção contra amontoamento: garante pelo menos 12px de respiro entre rótulos consecutivos
                if (textLeft >= lastDrawnTextRight + 12) {
                    ctx.fillStyle = isSecond ? "#f8fafc" : this.colors.rulerText;
                    // Zona superior dedicada (Y: 4px), mantendo 6px livres até a ponta dos ticks
                    ctx.fillText(label, textLeft, 4);
                    lastDrawnTextRight = textRight;
                }
            }
        }

        // 3. Barra de Render Cache NLE (Vermelho / Amarelo / Verde)
        this.drawRenderBar();
    }

    /**
     * Desenha a Barra de Render Cache NLE na base da régua da timeline.
     * Vermelho: trechos pesados necessitando de renderização (camadas de ajuste, transições, multipistas).
     * Amarelo: trechos em tempo real limítrofes.
     * Verde: trechos pré-computados em cache (alta performance a 60fps).
     */
    drawRenderBar() {
        if (!RENDER_CACHE_MANAGER || typeof RENDER_CACHE_MANAGER.getSegments !== "function") return;
        const ctx = this.ctx;
        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const startFrame = Math.max(0, scrollLeft);
        const endFrame = startFrame + Math.ceil(this.width / zoom);

        const segments = RENDER_CACHE_MANAGER.getSegments(startFrame, endFrame);
        if (!segments || segments.length === 0) return;

        const barHeight = 3;
        const barY = this.rulerHeight - barHeight;

        ctx.save();
        for (const seg of segments) {
            if (!seg.color) continue;
            const x1 = Math.max(0, (seg.startFrame - scrollLeft) * zoom);
            const x2 = Math.min(this.width, (seg.endFrame - scrollLeft) * zoom);
            const w = x2 - x1;
            if (w <= 0) continue;

            ctx.fillStyle = seg.color;
            ctx.fillRect(x1, barY, w, barHeight);
        }
        ctx.restore();
    }

    /**
     * Desenha os colchetes e a região destacada de In/Out na régua da timeline.
     */
    drawInOutRegion() {
        const inF = TIMELINE_STATE.inFrame;
        const outF = TIMELINE_STATE.outFrame;
        if (inF === null && outF === null) return;

        const ctx = this.ctx;
        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const fps = TIMELINE_STATE.fps || 24;

        const inX = (inF !== null) ? (inF - scrollLeft) * zoom : null;
        const outX = (outF !== null) ? (outF - scrollLeft) * zoom : null;

        const startX = (inX !== null) ? inX : 0;
        const endX = (outX !== null) ? outX : this.width;

        // 1. Faixa destacada da área de trabalho na régua
        if (endX > startX) {
            ctx.save();
            ctx.beginPath();
            const rectLeft = Math.max(0, startX);
            const rectRight = Math.min(this.width, endX);
            const rectWidth = Math.max(0, rectRight - rectLeft);

            if (rectWidth > 0) {
                ctx.rect(rectLeft, 0, rectWidth, this.rulerHeight);
                ctx.fillStyle = "rgba(6, 182, 212, 0.16)";
                ctx.fill();

                // Bordas luminosas superior e inferior na régua
                ctx.strokeStyle = "rgba(6, 182, 212, 0.6)";
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.moveTo(rectLeft, 1);
                ctx.lineTo(rectRight, 1);
                ctx.moveTo(rectLeft, this.rulerHeight - 1);
                ctx.lineTo(rectRight, this.rulerHeight - 1);
                ctx.stroke();

                // Box / Badge de resumo adaptativo do intervalo In/Out (Anti-colisão & Anti-truncamento)
                const ioBadge = this._currentInOutBadge || this.getInOutBadgeInfo();
                if (ioBadge) {
                    this.drawInOutBadge(ioBadge);
                }
            }
            ctx.restore();
        }

        // 2. Colchete e puxador do ponto IN
        if (inX !== null && inX >= -20 && inX <= this.width + 20) {
            ctx.save();

            // Guia vertical pontilhada sutil através das pistas
            ctx.strokeStyle = "rgba(6, 182, 212, 0.35)";
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(inX, this.rulerHeight);
            ctx.lineTo(inX, this.height);
            ctx.stroke();
            ctx.setLineDash([]);

            // Colchete de IN na régua (Cor Ciano #06b6d4)
            ctx.strokeStyle = "#06b6d4";
            ctx.fillStyle = "#06b6d4";
            ctx.lineWidth = 2.5;

            // Desenha o colchete "[" na régua
            ctx.beginPath();
            ctx.moveTo(inX + 7, 3);
            ctx.lineTo(inX, 3);
            ctx.lineTo(inX, this.rulerHeight - 3);
            ctx.lineTo(inX + 7, this.rulerHeight - 3);
            ctx.stroke();

            // Puxador / Aba triangular superior do IN
            ctx.beginPath();
            ctx.moveTo(inX, 1);
            ctx.lineTo(inX + 9, 1);
            ctx.lineTo(inX + 9, 8);
            ctx.lineTo(inX, 15);
            ctx.closePath();
            ctx.fill();

            // Badge / Rótulo "IN" em miniatura
            ctx.font = "bold 7px 'Outfit', sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillStyle = "#0a0a0f";
            ctx.fillText("IN", inX + 4, 6);

            ctx.restore();
        }

        // 3. Colchete e puxador do ponto OUT
        if (outX !== null && outX >= -20 && outX <= this.width + 20) {
            ctx.save();

            // Guia vertical pontilhada sutil através das pistas
            ctx.strokeStyle = "rgba(244, 63, 94, 0.35)";
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(outX, this.rulerHeight);
            ctx.lineTo(outX, this.height);
            ctx.stroke();
            ctx.setLineDash([]);

            // Colchete de OUT na régua (Cor Rosa/Rose #f43f5e)
            ctx.strokeStyle = "#f43f5e";
            ctx.fillStyle = "#f43f5e";
            ctx.lineWidth = 2.5;

            // Desenha o colchete "]" na régua
            ctx.beginPath();
            ctx.moveTo(outX - 7, 3);
            ctx.lineTo(outX, 3);
            ctx.lineTo(outX, this.rulerHeight - 3);
            ctx.lineTo(outX - 7, this.rulerHeight - 3);
            ctx.stroke();

            // Puxador / Aba triangular superior do OUT
            ctx.beginPath();
            ctx.moveTo(outX, 1);
            ctx.lineTo(outX - 9, 1);
            ctx.lineTo(outX - 9, 8);
            ctx.lineTo(outX, 15);
            ctx.closePath();
            ctx.fill();

            // Badge / Rótulo "OUT" em miniatura
            ctx.font = "bold 7px 'Outfit', sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillStyle = "#ffffff";
            ctx.fillText("OUT", outX - 4, 6);

            ctx.restore();
        }
    }

    /**
     * Calcula as métricas, posicionamento e conteúdo adaptativo do badge de resumo In/Out na régua.
     * Retorna null se não houver intervalo fechado válido ou espaço mínimo seguro.
     */
    getInOutBadgeInfo() {
        const inF = TIMELINE_STATE.inFrame;
        const outF = TIMELINE_STATE.outFrame;
        if (inF === null || outF === null || outF <= inF) return null;

        // O badge na régua só é exibido se:
        // 1. O usuário ativou a exibição permanente nas Opções de Visualização (showInOutRulerBadge === true)
        // OU
        // 2. O usuário está ativamente ajustando as marcações do IO (puxando para a esquerda/direita ou movendo o intervalo)
        const isAdjusting = !!TIMELINE_STATE.isAdjustingInOut;
        const isAlwaysOn = !!TIMELINE_STATE.showInOutRulerBadge;
        if (!isAdjusting && !isAlwaysOn) return null;

        const zoom = TIMELINE_STATE.zoom || 1;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame || 0;
        const inX = (inF - scrollLeft) * zoom;
        const outX = (outF - scrollLeft) * zoom;

        // Limites seguros do intervalo (afastados dos colchetes e puxadores IN e OUT)
        const safeLeft = inX + 13;
        const safeRight = outX - 13;
        const intervalW = safeRight - safeLeft;
        if (intervalW < 44) return null;

        const canvasWidth = this.width || 1000;
        // Porção visível no viewport da régua
        const visibleLeft = Math.max(0, safeLeft);
        const visibleRight = Math.min(canvasWidth, safeRight);
        const visibleW = visibleRight - visibleLeft;
        if (visibleW < 44) return null;

        const maxAllowedW = Math.min(intervalW, visibleW);

        const fps = Number(TIMELINE_STATE.fps) > 0 ? Number(TIMELINE_STATE.fps) : 24;
        const durFrames = outF - inF;
        const durSec = durFrames / fps;
        const forceHours = (inF >= 3600 * fps || outF >= 3600 * fps);

        const inTcFull = formatRulerTimecode(inF, fps, true, forceHours);
        const outTcFull = formatRulerTimecode(outF, fps, true, forceHours);
        const inTcCompact = formatRulerTimecode(inF, fps, false, forceHours);
        const outTcCompact = formatRulerTimecode(outF, fps, false, forceHours);
        const durTc = formatRulerTimecode(durFrames, fps, true, durFrames >= 3600 * fps);
        const durSecFormatted = durSec >= 60
            ? `${Math.floor(durSec / 60)}m${String(Math.round(durSec % 60)).padStart(2, '0')}s`
            : (durSec < 0.2 ? `${durFrames}f` : `${durSec.toFixed(1)}s`);

        // Candidatos em ordem decrescente de largura (Progressive Collapse Standard)
        const candidates = [
            // Tier 1: Intervalo completo com frames + duração (ex: IN 01:18:00 → OUT 01:24:05 (6.2s))
            {
                tier: 1,
                text: `IN ${inTcFull} → OUT ${outTcFull} (${durSecFormatted})`,
                segments: [
                    { text: "IN ", color: "#38bdf8", font: "bold 8px 'Outfit', 'Inter', sans-serif" },
                    { text: inTcFull, color: "#f8fafc", font: "600 9px 'Outfit', 'Inter', monospace" },
                    { text: " → ", color: "rgba(255, 255, 255, 0.45)", font: "9px 'Outfit', 'Inter', sans-serif" },
                    { text: "OUT ", color: "#fb7185", font: "bold 8px 'Outfit', 'Inter', sans-serif" },
                    { text: outTcFull, color: "#f8fafc", font: "600 9px 'Outfit', 'Inter', monospace" },
                    { text: ` (${durSecFormatted})`, color: "#38bdf8", font: "600 9px 'Outfit', 'Inter', monospace" }
                ]
            },
            // Tier 2: Intervalo compacto (MM:SS) + duração (ex: IN 01:18 → OUT 01:24 (6.2s))
            {
                tier: 2,
                text: `IN ${inTcCompact} → OUT ${outTcCompact} (${durSecFormatted})`,
                segments: [
                    { text: "IN ", color: "#38bdf8", font: "bold 8px 'Outfit', 'Inter', sans-serif" },
                    { text: inTcCompact, color: "#f8fafc", font: "600 9px 'Outfit', 'Inter', monospace" },
                    { text: " → ", color: "rgba(255, 255, 255, 0.45)", font: "9px 'Outfit', 'Inter', sans-serif" },
                    { text: "OUT ", color: "#fb7185", font: "bold 8px 'Outfit', 'Inter', sans-serif" },
                    { text: outTcCompact, color: "#f8fafc", font: "600 9px 'Outfit', 'Inter', monospace" },
                    { text: ` (${durSecFormatted})`, color: "#38bdf8", font: "600 9px 'Outfit', 'Inter', monospace" }
                ]
            },
            // Tier 3: Apenas Duração com Timecode e segundos (ex: DUR 00:06:05 (6.2s))
            {
                tier: 3,
                text: `DUR ${durTc} (${durSecFormatted})`,
                segments: [
                    { text: "DUR ", color: "rgba(255, 255, 255, 0.5)", font: "bold 8px 'Outfit', 'Inter', sans-serif" },
                    { text: durTc, color: "#f8fafc", font: "600 9px 'Outfit', 'Inter', monospace" },
                    { text: ` (${durSecFormatted})`, color: "#38bdf8", font: "600 9px 'Outfit', 'Inter', monospace" }
                ]
            },
            // Tier 3b: Duração Timecode curta
            {
                tier: 3,
                text: `DUR ${durTc}`,
                segments: [
                    { text: "DUR ", color: "rgba(255, 255, 255, 0.5)", font: "bold 8px 'Outfit', 'Inter', sans-serif" },
                    { text: durTc, color: "#f8fafc", font: "600 9px 'Outfit', 'Inter', monospace" }
                ]
            },
            // Tier 4: Micro Duração (ex: 6.2s ou 149f)
            {
                tier: 4,
                text: durSecFormatted,
                segments: [
                    { text: durSecFormatted, color: "#38bdf8", font: "bold 9px 'Outfit', 'Inter', monospace" }
                ]
            }
        ];

        const ctx = this.ctx;
        const paddingX = 14; // 7px de cada lado
        let chosenCandidate = null;
        let chosenWidth = 0;

        if (ctx) {
            ctx.save();
            for (const cand of candidates) {
                let totalSegW = 0;
                for (const seg of cand.segments) {
                    if (ctx.font !== seg.font) ctx.font = seg.font;
                    totalSegW += (ctx.measureText ? (ctx.measureText(seg.text)?.width || seg.text.length * 6) : seg.text.length * 6);
                }
                const candidateBadgeW = Math.round(totalSegW + paddingX);
                if (candidateBadgeW <= maxAllowedW) {
                    chosenCandidate = cand;
                    chosenWidth = candidateBadgeW;
                    break;
                }
            }
            ctx.restore();
        } else {
            // Estimativa para ambientes sem ctx (testes em Node)
            for (const cand of candidates) {
                const totalSegW = cand.text.length * 6.5;
                const candidateBadgeW = Math.round(totalSegW + paddingX);
                if (candidateBadgeW <= maxAllowedW) {
                    chosenCandidate = cand;
                    chosenWidth = candidateBadgeW;
                    break;
                }
            }
        }

        if (!chosenCandidate) return null;

        // Centralização do badge na porção visível do intervalo
        const center = (visibleLeft + visibleRight) / 2;
        let left = Math.round(center - chosenWidth / 2);
        let right = left + chosenWidth;

        // Garante que o badge não ultrapasse nem a margem esquerda nem a direita
        const minLeft = Math.max(safeLeft, visibleLeft);
        if (left < minLeft) {
            left = minLeft;
            right = left + chosenWidth;
        }

        const maxRight = Math.min(safeRight, visibleRight);
        if (right > maxRight) {
            right = maxRight;
            left = right - chosenWidth;
        }

        const badgeH = 18;
        const rulerH = this.rulerHeight || 30;
        const top = Math.round((rulerH - badgeH) / 2);

        return {
            left,
            right,
            top,
            bottom: top + badgeH,
            width: chosenWidth,
            height: badgeH,
            candidate: chosenCandidate,
            text: chosenCandidate.text,
            tier: chosenCandidate.tier,
            inF,
            outF,
            durFrames,
            durSec
        };
    }

    /**
     * Desenha o Box / Badge em estilo Glassmorphism NLE para o intervalo In/Out na régua.
     * Possui fundo escuro com alta opacidade (anti-mistura), borda gradiente ciano-rosa e tipografia proporcional.
     * @param {Object} ioBadge - Dados calculados por getInOutBadgeInfo()
     */
    drawInOutBadge(ioBadge) {
        if (!ioBadge || !ioBadge.candidate || !this.ctx) return;
        const ctx = this.ctx;
        ctx.save();

        const bx = ioBadge.left;
        const by = ioBadge.top;
        const bw = ioBadge.width;
        const bh = ioBadge.height;
        const radius = 4;

        // 1. Sombra suave para destacar da régua
        ctx.shadowColor = "rgba(0, 0, 0, 0.7)";
        ctx.shadowBlur = 6;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 1;

        // 2. Fundo escuro de alta opacidade (elimina mistura com qualquer elemento da régua)
        ctx.fillStyle = "rgba(12, 14, 20, 0.94)";
        if (typeof ctx.roundRect === "function") {
            ctx.beginPath();
            ctx.roundRect(bx, by, bw, bh, radius);
            ctx.fill();
        } else {
            ctx.beginPath();
            ctx.moveTo(bx + radius, by);
            ctx.lineTo(bx + bw - radius, by);
            ctx.quadraticCurveTo(bx + bw, by, bx + bw, by + radius);
            ctx.lineTo(bx + bw, by + bh - radius);
            ctx.quadraticCurveTo(bx + bw, by + bh, bx + bw - radius, by + bh);
            ctx.lineTo(bx + radius, by + bh);
            ctx.quadraticCurveTo(bx, by + bh, bx, by + bh - radius);
            ctx.lineTo(bx, by + radius);
            ctx.quadraticCurveTo(bx, by, bx + radius, by);
            ctx.closePath();
            ctx.fill();
        }

        // Reseta shadow antes da borda e texto para nitidez absoluta
        ctx.shadowColor = "transparent";
        ctx.shadowBlur = 0;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;

        // 3. Borda com gradiente suave Ciano (IN) -> Rosa (OUT)
        let borderStroke = "rgba(6, 182, 212, 0.65)";
        if (typeof ctx.createLinearGradient === "function") {
            const borderGrad = ctx.createLinearGradient(bx, 0, bx + bw, 0);
            borderGrad.addColorStop(0, "rgba(6, 182, 212, 0.75)");
            borderGrad.addColorStop(0.5, "rgba(56, 189, 248, 0.5)");
            borderGrad.addColorStop(1, "rgba(244, 63, 94, 0.75)");
            borderStroke = borderGrad;
        }
        ctx.strokeStyle = borderStroke;
        ctx.lineWidth = 1;
        ctx.stroke();

        // 4. Renderização dos segmentos de texto perfeitamente centralizados
        let totalSegW = 0;
        for (const seg of ioBadge.candidate.segments) {
            ctx.font = seg.font;
            totalSegW += ctx.measureText ? (ctx.measureText(seg.text)?.width || 0) : 0;
        }

        let curX = Math.round(bx + (bw - totalSegW) / 2);
        const textY = Math.round(by + bh / 2);
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";

        for (const seg of ioBadge.candidate.segments) {
            ctx.font = seg.font;
            ctx.fillStyle = seg.color;
            if (typeof ctx.fillText === "function") {
                ctx.fillText(seg.text, curX, textY);
            }
            curX += ctx.measureText ? (ctx.measureText(seg.text)?.width || 0) : 0;
        }

        ctx.restore();
    }

    /**
     * Desenha os marcadores da timeline (linhas guia verticais e bandeiras na régua).
     */
    drawMarkers() {
        const ctx = this.ctx;
        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const markers = TIMELINE_STATE.getMarkersSorted();

        const cuts = STATE.activeTimelineCuts || [];
        const lanes = this.getTrackLanes();
        const laneMap = {};
        lanes.forEach(l => { laneMap[l.track.id] = l; });

        // 1. Separar marcadores de clipe e marcadores de régua
        const clipMarkers = [];
        const rulerMarkers = [];

        markers.forEach(m => {
            if (m.clipId) clipMarkers.push(m);
            else rulerMarkers.push(m);
        });

        // 2. Renderizar Marcadores de Clipe (estritamente recortados na área de pistas, abaixo da régua)
        if (clipMarkers.length > 0) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, this.rulerHeight, this.width, Math.max(0, this.height - this.rulerHeight));
            ctx.clip(); // Impede 100% qualquer vazamento para a régua da timeline!

            clipMarkers.forEach(marker => {
                let cut = cuts.find(c => String(c.id) === String(marker.clipId));
                if (!cut) {
                    // Fallback se o ID do clipe foi re-gerado: localiza o clipe por intersecção de frame
                    cut = cuts.find(c => marker.frame >= c.timelineStartFrame && marker.frame <= c.timelineStartFrame + (c.outFrame - c.inFrame));
                    if (cut) {
                        marker.clipId = cut.id;
                        marker.offsetFrame = Math.max(0, Math.round(marker.frame - cut.timelineStartFrame));
                    }
                }
                if (!cut) return;

                const lane = this.getLane(cut.track);
                if (!lane || lane.track.hidden) return;
                if (lane.top + lane.height < this.rulerHeight || lane.top > this.height) return;

                const x = (marker.frame - scrollLeft) * zoom;
                if (x < -20 || x > this.width + 20) return;

                const clipX1 = (cut.timelineStartFrame - scrollLeft) * zoom;
                const clipX2 = (cut.timelineStartFrame + (cut.outFrame - cut.inFrame) - scrollLeft) * zoom;

                if (x >= clipX1 - 2 && x <= clipX2 + 2) {
                    const color = marker.color || "#06b6d4";
                    const isSelected = TIMELINE_STATE.selectedMarkerIds.has(marker.id);
                    const topY = Math.max(lane.top + 2, this.rulerHeight + 2);

                    ctx.save();

                    // Insígnia / Pin compacto no topo do clipe (Sem stem)
                    ctx.fillStyle = color;
                    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(0, 0, 0, 0.7)";
                    ctx.lineWidth = isSelected ? 1.5 : 1;

                    const pinWidth = 8;
                    const pinHeight = 9;
                    const pinY = topY + 1;

                    ctx.beginPath();
                    ctx.moveTo(x - pinWidth / 2, pinY);
                    ctx.lineTo(x + pinWidth / 2, pinY);
                    ctx.lineTo(x + pinWidth / 2, pinY + 5);
                    ctx.lineTo(x, pinY + pinHeight);
                    ctx.lineTo(x - pinWidth / 2, pinY + 5);
                    ctx.closePath();

                    ctx.fill();
                    ctx.stroke();

                    ctx.restore();
                }
            });

            ctx.restore(); // Restaura região de clipping do canvas
        }

        // 3. Renderizar Marcadores de Régua (na régua da timeline)
        if (rulerMarkers.length > 0) {
            rulerMarkers.forEach(marker => {
                const x = (marker.frame - scrollLeft) * zoom;
                if (x < -20 || x > this.width + 20) return;

                const color = marker.color || "#06b6d4";
                const isSelected = TIMELINE_STATE.selectedMarkerIds.has(marker.id);

                ctx.save();
                ctx.fillStyle = color;
                ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(0, 0, 0, 0.6)";
                ctx.lineWidth = isSelected ? 1.5 : 1;

                const flagWidth = 8;
                const flagHeight = 10;
                const topY = 2;
                const bottomY = topY + flagHeight;

                ctx.beginPath();
                ctx.moveTo(x - flagWidth / 2, topY);
                ctx.lineTo(x + flagWidth / 2, topY);
                ctx.lineTo(x + flagWidth / 2, topY + 6);
                ctx.lineTo(x, bottomY);
                ctx.lineTo(x - flagWidth / 2, topY + 6);
                ctx.closePath();

                ctx.fill();
                ctx.stroke();

                ctx.restore();
            });
        }
    }

    /**
     * Desenha a caixa de seleção retangular translúcida ciano (Marquee Box Selection).
     */
    drawMarqueeBox() {
        if (!this.marqueeBox) return;
        const ctx = this.ctx;
        const { x, y, width, height } = this.marqueeBox;
        if (width <= 0 || height <= 0) return;

        ctx.save();
        ctx.beginPath();
        // Recorta estritamente na área de pistas (abaixo da régua) para não poluir os números de timecode
        ctx.rect(0, this.rulerHeight, this.width, Math.max(0, this.height - this.rulerHeight));
        ctx.clip();

        // Fundo translúcido ciano suave
        ctx.fillStyle = "rgba(6, 182, 212, 0.14)";
        ctx.fillRect(x, y, width, height);

        // Borda pontilhada / tracejada ciano vibrante
        ctx.strokeStyle = "rgba(6, 182, 212, 0.95)";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(x, y, width, height);
        ctx.setLineDash([]);
        ctx.restore();
    }

    /**
     * Renderiza os blocos dos cortes de vídeo/áudio ativos em suas pistas.
     */
    drawClips() {
        const ctx = this.ctx;
        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const cuts = STATE.activeTimelineCuts;
        const lanes = this.getTrackLanes();
        const laneMap = {};
        lanes.forEach(l => { laneMap[l.track.id] = l; });
        const fallbackLane = lanes.find(l => l.track.kind === "video");

        // Limpa retângulos de badges da renderização anterior
        if (this.syncBadgeRects) this.syncBadgeRects.clear();

        // Par A/V do clipe selecionado (recebe destaque tracejado)
        const selectedCut = cuts.find(c => c.id === TIMELINE_STATE.selectedClipId);
        const selectedLink = selectedCut ? selectedCut.link_id : null;

        cuts.forEach((cut) => {
            const lane = laneMap[cut.track] || fallbackLane;
            if (!lane) return;
            if (lane.top + lane.height < this.rulerHeight || lane.top > this.height) return;
            if (lane.track.hidden) return;

            const duration = cut.outFrame - cut.inFrame;
            const startX = (cut.timelineStartFrame - scrollLeft) * zoom + this.desvioPrevia(cut.track, cut.timelineStartFrame);
            const width = duration * zoom;

            // Ignora se estiver fora do viewport visível
            if (startX + width < 0 || startX > this.width) return;

            const baseStyle = this.getTrackStyle(lane.track);
            const laneKind = lane.track.kind || "video";
            const colorLabelObj = resolveClipColorLabel(cut.colorLabel);
            const style = colorLabelObj ? getColorLabelStyle(colorLabelObj, baseStyle, laneKind) : baseStyle;
            const isText = cut.type === "text" || laneKind === "text";
            const isPhoto = cut.type === "photo";
            const isAdjustment = cut.kind === "adjustment";
            const isColorMatte = cut.kind === "color_matte";
            const video = (isPhoto || isText || isAdjustment || isColorMatte) ? null : (STATE.allVideos.find(v => String(v.id) === String(cut.video_id)) || (cut.parent_video_id ? STATE.allVideos.find(v => String(v.id) === String(cut.parent_video_id)) : null));
            const photo = isPhoto ? STATE.allPhotos.find(p => p.id === cut.photo_id) : null;

            // Espaçamento interno vertical do clipe
            const clipY = lane.top;
            const clipHeight = lane.height;

            // Desenhar bloco do clipe
            ctx.fillStyle = style.clipBg;
            ctx.fillRect(startX, clipY, width, clipHeight);

            // Clipe offline: mídia que ainda não chegou ao projeto (importação de timeline)
            if (cut.offline) {
                ctx.save();
                ctx.beginPath();
                ctx.rect(startX, clipY, width, clipHeight);
                ctx.clip();
                ctx.fillStyle = "rgba(40, 14, 26, 0.92)";
                ctx.fillRect(startX, clipY, width, clipHeight);
                ctx.strokeStyle = "rgba(244, 114, 182, 0.28)";
                ctx.lineWidth = 2;
                ctx.beginPath();
                const x0 = Math.max(startX, 0) - ((Math.max(startX, 0) - startX) % 12);
                for (let x = x0 - clipHeight; x < Math.min(startX + width, this.width); x += 12) {
                    ctx.moveTo(x, clipY + clipHeight);
                    ctx.lineTo(x + clipHeight, clipY);
                }
                ctx.stroke();
                ctx.restore();
            }

            // Estilização interna de clipe de texto
            if (isText) {
                ctx.save();
                ctx.fillStyle = "rgba(245, 158, 11, 0.12)";
                ctx.fillRect(startX, clipY, width, clipHeight);
                // Faixa colorida sutil no topo do clipe de texto
                ctx.fillStyle = "rgba(245, 158, 11, 0.8)";
                ctx.fillRect(startX, clipY, width, 3);
                ctx.restore();
            } else if (isAdjustment) {
                ctx.save();
                // Tom violeta translúcido para camada de ajuste
                ctx.fillStyle = "rgba(139, 92, 246, 0.35)";
                ctx.fillRect(startX, clipY, width, clipHeight);
                // Faixa colorida violeta vibrante no topo
                ctx.fillStyle = "#8b5cf6";
                ctx.fillRect(startX, clipY, width, 3);
                ctx.restore();
            } else if (isColorMatte) {
                ctx.save();
                // Preenchimento com a cor do próprio color matte
                ctx.fillStyle = cut.color || "#000000";
                ctx.fillRect(startX, clipY, width, clipHeight);
                // Faixa colorida clara no topo para contraste
                ctx.fillStyle = "rgba(255, 255, 255, 0.6)";
                ctx.fillRect(startX, clipY, width, 2);
                ctx.restore();
            }

            // Estilização interna de quadro congelado (Freeze Frame)
            if (cut.is_freeze) {
                ctx.save();
                ctx.fillStyle = "rgba(56, 189, 248, 0.12)";
                ctx.fillRect(startX, clipY, width, clipHeight);
                // Faixa colorida azul glacial no topo do clipe congelado
                ctx.fillStyle = "rgba(56, 189, 248, 0.85)";
                ctx.fillRect(startX, clipY, width, 3);
                ctx.restore();
            } else if (cut.reverse) {
                // Estilização interna de clipe em sentido reverso (Reverse Clip)
                ctx.save();
                ctx.fillStyle = "rgba(244, 63, 94, 0.12)";
                ctx.fillRect(startX, clipY, width, clipHeight);
                // Faixa colorida rosa no topo do clipe reverso
                ctx.fillStyle = "rgba(244, 63, 94, 0.85)";
                ctx.fillRect(startX, clipY, width, 3);
                ctx.restore();
            }

            // Miniaturas para pista de vídeo (se habilitadas na pista e globalmente)
            const thumbsGloballyEnabled = (TIMELINE_STATE.thumbnailMode !== "none") && (TIMELINE_STATE.globalThumbnailsInterval > 0);
            const trackThumbsEnabled = lane.track && lane.track.thumbnailsEnabled !== false;

            if (laneKind === "video" && !isPhoto && !isText && trackThumbsEnabled && thumbsGloballyEnabled && video) {
                ctx.save();
                ctx.beginPath();
                ctx.rect(startX, clipY, width, clipHeight);
                ctx.clip(); // Corta para caber no bloco do clipe

                const videoRot = cut.rotation !== undefined ? cut.rotation : (video.rotation || 0);

                // Calcula a proporção real do vídeo para manter fidelidade geométrica sem fatiamentos artificiais
                const aspect = this.getVideoAspectRatio(video, videoRot);
                const thumbWidth = Math.max(16, Math.round(clipHeight * aspect));
                const isHeadOnly = TIMELINE_STATE.thumbnailMode === "head";

                const clipSpeed = (typeof cut.speed === "number" && cut.speed > 0) ? cut.speed : 1.0;
                const isClipReverse = Boolean(cut.reverse);

                if (isHeadOnly || clipHeight < 26) {
                    // Modo 2: Apenas Início (Head Only / Primeiro Quadro) ou pista muito comprimida (< 26px)
                    let targetTime;
                    if (cut.is_freeze) {
                        targetTime = (cut.freeze_time !== undefined ? cut.freeze_time : (cut.in || 0));
                    } else if (isClipReverse) {
                        targetTime = (typeof cut.out === "number" && !isNaN(cut.out)) ? cut.out : (cut.in || 0);
                    } else {
                        targetTime = (cut.in || 0);
                    }
                    let img = this.getVideoThumb(video.id, targetTime);
                    if (!img) {
                        img = this.getClosestLoadedVideoThumb(video.id, targetTime);
                    }
                    if (img) {
                        this.drawImageCover(img, startX, clipY, thumbWidth, clipHeight, videoRot);
                    }
                } else {
                    // Modo 1: Contínuo (Filmstrip / Rolo de Filme na proporção exata)
                    const durationSecs = duration / (TIMELINE_STATE?.fps || 24);
                    const numThumbs = Math.max(1, Math.ceil(width / thumbWidth));
                    const startIdx = Math.max(0, Math.floor((-startX) / thumbWidth));
                    const endIdx = Math.min(numThumbs - 1, Math.ceil((this.width - startX) / thumbWidth));
                    const mediaDurSecs = (typeof cut.out === "number" && typeof cut.in === "number" && cut.out > cut.in)
                        ? (cut.out - cut.in)
                        : (durationSecs * clipSpeed);

                    for (let i = startIdx; i <= endIdx; i++) {
                        const xOffset = i * thumbWidth;
                        const ratio = (xOffset + thumbWidth / 2) / width;
                        let targetTime;
                        if (cut.is_freeze) {
                            targetTime = (cut.freeze_time !== undefined ? cut.freeze_time : (cut.in || 0));
                        } else if (isClipReverse) {
                            const outSec = (typeof cut.out === "number" && !isNaN(cut.out)) ? cut.out : ((cut.in || 0) + mediaDurSecs);
                            targetTime = Math.max(cut.in || 0, outSec - (ratio * durationSecs * clipSpeed));
                        } else {
                            targetTime = (cut.in || 0) + (ratio * durationSecs * clipSpeed);
                        }

                        const interval = TIMELINE_STATE.globalThumbnailsInterval || 1.0;
                        const roundedTime = Math.round(targetTime / interval) * interval;

                        let img = this.getVideoThumb(video.id, roundedTime);
                        if (!img) {
                            // Exibição progressiva de fallback (vizinho mais próximo)
                            img = this.getClosestLoadedVideoThumb(video.id, roundedTime);
                        }

                        if (img) {
                            this.drawImageCover(img, startX + xOffset, clipY, thumbWidth, clipHeight, videoRot);
                        }
                    }
                }

                // Véu escuro para legibilidade do texto do rótulo
                ctx.fillStyle = "rgba(0, 0, 0, 0.4)";
                ctx.fillRect(startX, clipY, width, clipHeight);
                ctx.restore();
            }

            // Miniatura da foto como fundo (cover) + véu escuro para legibilidade do rótulo
            if (isPhoto && photo && trackThumbsEnabled && thumbsGloballyEnabled) {
                const thumb = this.getPhotoThumb(photo);
                if (thumb) {
                    const photoRot = cut.rotation !== undefined ? cut.rotation : (photo.rotation || 0);
                    const rotNorm = ((Math.round(photoRot) % 360) + 360) % 360;
                    const isSwapped = (rotNorm === 90 || rotNorm === 270);
                    ctx.save();
                    ctx.beginPath();
                    ctx.rect(startX, clipY, width, clipHeight);
                    ctx.clip();
                    if (TIMELINE_STATE.thumbnailMode === "head") {
                        let pAspect = (thumb.naturalWidth && thumb.naturalHeight) ? (thumb.naturalWidth / thumb.naturalHeight) : 1.0;
                        if (isSwapped && pAspect > 0) pAspect = 1 / pAspect;
                        const pThumbWidth = Math.max(16, Math.round(clipHeight * pAspect));
                        this.drawImageCover(thumb, startX, clipY, pThumbWidth, clipHeight, photoRot);
                    } else {
                        this.drawImageCover(thumb, startX, clipY, width, clipHeight, photoRot);
                    }
                    ctx.fillStyle = "rgba(0,0,0,0.35)";
                    ctx.fillRect(startX, clipY, width, clipHeight);
                    ctx.restore();
                }
            }

            // Faixa superior de Color Label (Task 22) — visível mesmo com miniaturas contínuas
            if (colorLabelObj) {
                ctx.save();
                ctx.fillStyle = colorLabelObj.hex;
                ctx.fillRect(startX, clipY, width, 3);
                ctx.restore();
            }

            const isSelected = (TIMELINE_STATE.selectedClipIds && TIMELINE_STATE.selectedClipIds.has(cut.id)) || TIMELINE_STATE.selectedClipId === cut.id;
            const isPartner = !isSelected && selectedLink && cut.link_id === selectedLink;
            const isMatchHighlight = this.highlightedMatchClipIds && this.highlightedMatchClipIds.has(String(cut.id));

            ctx.strokeStyle = isMatchHighlight ? "rgba(6, 182, 212, 0.95)" : ((isSelected || isPartner) ? themeColor("accent", this.colors.selection) : style.border);
            ctx.lineWidth = isMatchHighlight ? 2.5 : (isSelected ? 2 : 1.5);
            if (isPartner && !isMatchHighlight) ctx.setLineDash([4, 3]); // par A/V do selecionado: tracejado
            if (isMatchHighlight) {
                ctx.save();
                ctx.shadowColor = "rgba(6, 182, 212, 0.85)";
                ctx.shadowBlur = 8;
                ctx.strokeRect(startX, clipY, width, clipHeight);
                ctx.restore();
            } else {
                ctx.strokeRect(startX, clipY, width, clipHeight);
            }
            if (isPartner && !isMatchHighlight) ctx.setLineDash([]);

            // Clipe Desativado / Muted: véu escuro e textura de listras diagonais sutis
            if (cut.disabled === true) {
                ctx.save();
                ctx.fillStyle = "rgba(10, 10, 15, 0.68)";
                ctx.fillRect(startX, clipY, width, clipHeight);
                ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
                ctx.lineWidth = 1;
                const step = 14;
                ctx.beginPath();
                for (let lx = startX - clipHeight; lx < startX + width; lx += step) {
                    ctx.moveTo(lx, clipY + clipHeight);
                    ctx.lineTo(lx + clipHeight, clipY);
                }
                ctx.stroke();
                ctx.restore();
            }

            // Waveform apenas nos clipes das pistas de áudio (fotos/textos não têm áudio)
            if (laneKind === "audio") {
                if (!cut.offline) this.drawWaveform(cut, startX, clipY, width, clipHeight, style.wave, lane.track);
                // Faixa de diagnóstico de áudio: só desenha algo depois que o
                // usuário analisou este clipe (entrada publicada em STATE.audioDiag).
                this.drawAudioDiagStrip(ctx, cut, startX, clipY, width, clipHeight);
            }

            // Rótulo do clipe
            let label;
            if (isText) {
                const cat = cut.textCategory || "text";
                let tag = "🅃";
                if (cat === "lower_third") tag = "🅶🄲";
                else if (cat === "quote") tag = "❝";
                else if (cat === "subtitle") tag = "🄻🄴🄶";
                else if (cat === "chapter" || cat === "title") tag = "🅃🄸🅃";
                const txt = cut.text || "Texto";
                const sub = cut.subtext ? ` • ${cut.subtext}` : "";
                let legPrefix = "";
                if (cut.legenda) {
                    const pos = cut.legenda.posicao === "topo" ? "↑" : "";
                    const cc = cut.legenda.tipo === "som" ? "[CC]" : "";
                    const rev = cut.legenda.revisao?.status === "revisado" ? "✓" : (cut.legenda.revisao?.tag ? "!" : "");
                    legPrefix = `${pos}${cc}${rev} `.replace(/^\s+/, "");
                }
                label = `${tag} ${legPrefix}"${txt}"${sub}`;
            } else if (isPhoto) {
                const name = photo ? (photo.title || photo.filename) : `Foto ${cut.photo_id}`;
                const durS = framesToSeconds(cut.outFrame - cut.inFrame, TIMELINE_STATE.fps);
                label = `▣ ${name} [${durS.toFixed(1)}s]`;
            } else if (isAdjustment) {
                const durS = framesToSeconds(cut.outFrame - cut.inFrame, TIMELINE_STATE.fps);
                label = `fx [Ajuste] ${cut.name || "Camada de Ajuste"} [${durS.toFixed(1)}s]`;
            } else if (isColorMatte) {
                const durS = framesToSeconds(cut.outFrame - cut.inFrame, TIMELINE_STATE.fps);
                label = `■ [Cor] ${cut.name || cut.color_name || "Cor Sólida"} [${durS.toFixed(1)}s]`;
            } else if (cut.is_freeze) {
                const fps = TIMELINE_STATE.fps || 24;
                const durS = framesToSeconds(cut.outFrame - cut.inFrame, fps);
                const rawName = cut.name || (video ? (video.title || video.filename) : "Vídeo");
                const cleanName = rawName.replace(/^(❄|\[Freeze[^\]]*\]|Freeze:|\s)+/gi, "").trim();
                const displayName = cleanName || (video ? (video.title || video.filename) : "Vídeo");
                label = `❄ [Freeze ${durS.toFixed(1)}s] ${displayName}`;
            } else {
                const subPrefix = cut.is_subclip ? "✂ " : "";
                const effSubPrefix = subPrefix || (String(cut.video_id).startsWith("subclip_") || cut.subclip_id ? "✂ " : "");
                let fallbackSubName = null;
                if (!cut.name && (cut.is_subclip || String(cut.video_id).startsWith("subclip_") || cut.subclip_id)) {
                    const subId = cut.subclip_id || (String(cut.video_id).startsWith("subclip_") ? cut.video_id : null);
                    if (subId && typeof window.getProjectSubclips === "function") {
                        const sub = window.getProjectSubclips().find(s => String(s.id) === String(subId));
                        if (sub) fallbackSubName = sub.name || sub.title;
                    }
                }
                const name = cut.name || fallbackSubName || (video ? (video.title || video.filename) : `Vídeo ${cut.video_id}`);
                const prefix = laneKind === "audio" ? (cut.link_id ? "♪⇅" : "♪") : "#";
                const fps = TIMELINE_STATE.fps || 24;
                const maxFrame = Math.max(cut.inFrame || 0, cut.outFrame || 0);
                const forceHours = maxFrame >= 3600 * fps;
                const inTc = formatRulerTimecode(cut.inFrame || 0, fps, true, forceHours);
                const outTc = formatRulerTimecode(cut.outFrame || 0, fps, true, forceHours);
                label = cut.offline
                    ? `Offline: ${name} [${inTc} → ${outTc}]`
                    : `${prefix} ${effSubPrefix}${name} [${inTc} → ${outTc}]`;
            }

            // Badge de velocidade e sentido reverso (Task 13)
            // Badge de velocidade e sentido reverso em vermelho (Task 13)
            const hasCustomSpeed = cut.speed !== undefined && cut.speed !== null && Number(cut.speed) !== 1.0;
            const isReversed = Boolean(cut.reverse);
            let speedBadgeText = "";
            if (hasCustomSpeed || isReversed) {
                const pct = Math.round((Number(cut.speed) || 1.0) * 100);
                if (hasCustomSpeed && isReversed) {
                    speedBadgeText = `⚡[${pct}% REV]`;
                } else if (hasCustomSpeed) {
                    speedBadgeText = `⚡[${pct}%]`;
                } else if (isReversed) {
                    speedBadgeText = `◀◀[REV]`;
                }
            }

            if (cut.disabled === true) {
                label = `⊘ [DESATIVADO] ${label}`;
            }

            ctx.save();
            ctx.beginPath();
            ctx.rect(startX + 4, clipY, width - 8, clipHeight);
            ctx.clip(); // Limita o desenho do texto ao espaço do clipe

            ctx.font = "bold 10px Inter, sans-serif";
            let currentTextX = startX + 8;

            if (colorLabelObj && width >= 18) {
                const chipSize = 8;
                const chipY = clipY + 6;
                ctx.fillStyle = colorLabelObj.hex;
                ctx.fillRect(currentTextX, chipY, chipSize, chipSize);
                ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
                ctx.lineWidth = 0.8;
                ctx.strokeRect(currentTextX, chipY, chipSize, chipSize);
                currentTextX += chipSize + 5;
            }

            if (speedBadgeText) {
                // Desenha a porcentagem / badge de velocidade em VERMELHO vibrante
                ctx.fillStyle = "#ef4444";
                ctx.fillText(speedBadgeText, currentTextX, clipY + 14);
                currentTextX += ctx.measureText(speedBadgeText + " ").width;
            }

            const nivelVolume = laneKind === "audio" ? nivelVolumeClipe(cut.effects) : 1;
            if (nivelVolume > 1) {
                // Reforço acima de 0 dB: visível sem abrir o inspetor
                const reforcoTexto = `[${formatarNivelDb(nivelVolume)}]`;
                ctx.fillStyle = "#f59e0b";
                ctx.fillText(reforcoTexto, currentTextX, clipY + 14);
                currentTextX += ctx.measureText(reforcoTexto + " ").width;
            }

            ctx.fillStyle = cut.disabled === true ? "rgba(180, 180, 195, 0.65)" : this.colors.textPrimary;
            ctx.fillText(label, currentTextX, clipY + 14);
            ctx.restore();

            // Desenho dos Marcadores de Keyframe (losangos ◆) se houver canais de animação
            if (cut.keyframes && Object.keys(cut.keyframes).length > 0) {
                const fps = TIMELINE_STATE.fps || 24;
                const cutParaLosangos = laneKind === "audio"
                    ? {
                        ...cut,
                        keyframes: Object.fromEntries(
                            Object.entries(cut.keyframes).filter(([ch]) => ch !== "volume" && ch !== "volume_nivelador")
                        ),
                    }
                    : cut;
                const kfFrames = getAllKeyframeTimelineFrames(cutParaLosangos, fps);
                if (kfFrames.length > 0) {
                    const kfY = clipY + clipHeight - 7;
                    ctx.save();
                    kfFrames.forEach(f => {
                        const kfX = (f - scrollLeft) * zoom;
                        if (kfX >= startX - 2 && kfX <= startX + width + 2) {
                            ctx.fillStyle = "rgba(6, 182, 212, 0.95)";
                            ctx.strokeStyle = "#ffffff";
                            ctx.lineWidth = 1;
                            ctx.beginPath();
                            ctx.moveTo(kfX, kfY - 4);
                            ctx.lineTo(kfX + 4, kfY);
                            ctx.lineTo(kfX, kfY + 4);
                            ctx.lineTo(kfX - 4, kfY);
                            ctx.closePath();
                            ctx.fill();
                            ctx.stroke();
                        }
                    });
                    ctx.restore();
                }
            }

            // Desenho dos Fades In / Out, curvas e manipuladores
            this.drawClipFades(cut, startX, clipY, width, clipHeight, laneKind);

            // Indicador sutil de fora de sincronia (+1, -1 quadros) estilo NLE
            this.drawClipSyncBadge(ctx, cut, startX, clipY, width, clipHeight, laneKind);
        });
    }

    /**
     * Miniatura (Image) de uma foto, carregada sob demanda e cacheada por id.
     * Retorna null enquanto carrega (dispara redesenho ao concluir).
     */
    getPhotoThumb(photo) {
        if (!photo || !photo.proxy_path) return null;
        if (!this.photoThumbCache) this.photoThumbCache = {};
        const key = photo.id;
        const cached = this.photoThumbCache[key];
        if (cached) return cached.loaded ? cached.img : null;
        const img = new Image();
        const entry = { img, loaded: false };
        this.photoThumbCache[key] = entry;
        img.onload = () => { entry.loaded = true; this.requestRedraw(); };
        img.onerror = () => { entry.loaded = false; };
        img.src = String(photo.proxy_path).replace(/\\/g, "/");
        return null;
    }

    getVideoThumb(videoId, timestamp) {
        if (!videoId) return null;
        if (!this.videoThumbCache) this.videoThumbCache = {};
        const key = `${videoId}_${timestamp.toFixed(1)}`;
        const cached = this.videoThumbCache[key];
        if (cached) return cached.loaded ? cached.img : null;

        const img = new Image();
        const entry = { img, loaded: false, timestamp, tentativas: 0 };
        this.videoThumbCache[key] = entry;

        // O servidor responde 404 enquanto a fila de fundo ainda não gerou este segundo
        // (ele deixou de extrair o frame dentro da requisição, que era o que enchia o
        // threadpool do FastAPI e travava rotas sem relação — a exportação entre elas).
        // Sem reagendar, a entrada ficaria em cache como "falhou" para sempre e o clipe
        // nunca ganharia suas miniaturas até um F5.
        // Espera crescente até um teto: as miniaturas do FIM de um vídeo longo só ficam
        // prontas minutos depois, então uma janela curta desistiria cedo demais. Assim
        // são ~2 min de tentativas, com poucos pedidos.
        const MAX_TENTATIVAS = 14;
        const espera = (n) => Math.min(1000 * Math.pow(1.5, n - 1), 15000);

        const pedir = () => {
            entry.tentativas += 1;
            // O sufixo evita que o navegador reaproveite o 404 anterior do cache dele
            img.src = `/api/video/${videoId}/thumbnail-at?time=${timestamp.toFixed(1)}&tentativa=${entry.tentativas}`;
        };

        img.onload = () => {
            entry.loaded = true;
            this.requestRedraw();
        };
        img.onerror = () => {
            entry.loaded = false;
            if (entry.tentativas < MAX_TENTATIVAS) {
                setTimeout(pedir, espera(entry.tentativas));
            } else {
                // Desiste e mantém no cache como falha temporária para evitar loops infinitos de rede no canvas
                entry.failed = true;
            }
        };

        pedir();
        return null;
    }

    getClosestLoadedVideoThumb(videoId, timestamp) {
        let bestImg = null;
        let minDiff = Infinity;
        for (const key in this.videoThumbCache) {
            if (key.startsWith(`${videoId}_`)) {
                const entry = this.videoThumbCache[key];
                if (entry.loaded) {
                    const diff = Math.abs(entry.timestamp - timestamp);
                    if (diff < minDiff) {
                        minDiff = diff;
                        bestImg = entry.img;
                    }
                }
            }
        }
        return bestImg;
    }

    /**
     * Retorna a proporção de aspecto (aspect ratio = width / height) do vídeo.
     * Prioridades:
     * 1. Miniatura já carregada em cache (img.naturalWidth / img.naturalHeight)
     * 2. Metadado de resolução do vídeo (ex: "1920x1080" ou "1080x1920")
     * 3. Dimensões ativas da timeline
     * 4. Padrão 16/9
     */
    getVideoAspectRatio(video, rotation = 0) {
        if (!video) return 16 / 9;

        let aspect = 16 / 9;
        if (this.videoThumbCache) {
            for (const key in this.videoThumbCache) {
                if (key.startsWith(`${video.id}_`)) {
                    const entry = this.videoThumbCache[key];
                    if (entry && entry.loaded && entry.img && entry.img.naturalWidth && entry.img.naturalHeight) {
                        aspect = entry.img.naturalWidth / entry.img.naturalHeight;
                        break;
                    }
                }
            }
        } else if (video.resolution && typeof video.resolution === "string" && video.resolution.includes("x")) {
            const parts = video.resolution.split("x").map(Number);
            if (parts.length === 2 && parts[0] > 0 && parts[1] > 0) {
                aspect = parts[0] / parts[1];
            }
        } else if (TIMELINE_STATE?.width && TIMELINE_STATE?.height && TIMELINE_STATE.height > 0) {
            aspect = TIMELINE_STATE.width / TIMELINE_STATE.height;
        }

        const effRot = (rotation !== undefined && rotation !== 0) ? rotation : (video.rotation || 0);
        const rotNorm = ((Math.round(effRot) % 360) + 360) % 360;
        if (rotNorm === 90 || rotNorm === 270) {
            return aspect > 0 ? (1 / aspect) : aspect;
        }

        return aspect;
    }

    /** Desenha uma imagem cobrindo (cover) o retângulo dado, preservando proporção, rotação e delimitando com precisão. */
    drawImageCover(img, x, y, w, h, rotation = 0) {
        const iw = img.naturalWidth || img.width;
        const ih = img.naturalHeight || img.height;
        if (!iw || !ih) return;

        const rotNorm = ((Math.round(rotation) % 360) + 360) % 360;
        const isSwapped = (rotNorm === 90 || rotNorm === 270);
        const scale = isSwapped ? Math.max(w / ih, h / iw) : Math.max(w / iw, h / ih);
        const dw = iw * scale, dh = ih * scale;

        this.ctx.save();
        this.ctx.beginPath();
        this.ctx.rect(x, y, w, h);
        this.ctx.clip();

        if (rotNorm !== 0) {
            this.ctx.translate(x + w / 2, y + h / 2);
            this.ctx.rotate(rotNorm * Math.PI / 180);
            this.ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
        } else {
            const dx = x + (w - dw) / 2, dy = y + (h - dh) / 2;
            this.ctx.drawImage(img, dx, dy, dw, dh);
        }
        this.ctx.restore();
    }

    /**
     * Calcula o fator de ganho efetivo para o desenho da waveform do clipe de áudio.
     * Considera:
     * 1. Volume e mute da trilha (lane.track ou TIMELINE_STATE.getTrack)
     * 2. Volume do clipe ({ type: "volume", level, disabled })
     * 3. Ganho de maquiagem da dinâmica ({ type: "audio_dynamics", makeup_db, disabled })
     * 4. Tratamento de áudio ({ type: "audio_render", status: "ready", analysis_before, analysis_after, disabled }) quando em modo tratado
     */
    getClipEffectiveAudioGain(cut, track) {
        // 0. Clipe desativado por completo (mute / bypass)
        if (cut && cut.disabled === true) {
            return 0;
        }

        if (!track && typeof TIMELINE_STATE !== "undefined" && typeof TIMELINE_STATE.getTrack === "function") {
            track = TIMELINE_STATE.getTrack(cut.track);
        }

        // 1. Mute ou volume da trilha
        if (track) {
            if (track.muted === true) {
                return 0;
            }
            if (track.hidden === true && typeof TIMELINE_STATE !== "undefined" && TIMELINE_STATE.muteHiddenTracksPlayback) {
                return 0;
            }
        }
        const trackVol = (track && typeof track.volume === "number" && !isNaN(track.volume)) ? track.volume : 1.0;

        // 2. Volume do clipe
        const effects = Array.isArray(cut.effects) ? cut.effects : [];
        const clipVol = nivelVolumeClipe(effects);

        // 3. Ganho da dinâmica (makeup_db)
        const dynEff = effects.find(e => e && e.type === "audio_dynamics");
        let dynGain = 1.0;
        if (dynEff && dynEff.disabled !== true && typeof dynEff.makeup_db === "number" && !isNaN(dynEff.makeup_db) && dynEff.makeup_db !== 0) {
            dynGain = Math.pow(10, dynEff.makeup_db / 20);
        }

        // 4. Tratamento de áudio (audio_render) se estiver ativo e conectado como tratado
        let renderGain = 1.0;
        const renderEff = effects.find(e => e && e.type === "audio_render");
        if (renderEff && renderEff.status === "ready" && renderEff.disabled !== true) {
            const pp = (typeof window !== "undefined" && window.player && window.player.programPlayer) ? window.player.programPlayer : null;
            const usandoTratado = pp && typeof pp.fonteAudioTratadaAtual === "function" ? !!pp.fonteAudioTratadaAtual(cut.id) : true;
            if (usandoTratado && renderEff.analysis_before && renderEff.analysis_after) {
                const lufsBefore = Number(renderEff.analysis_before.lufs);
                const lufsAfter = Number(renderEff.analysis_after.lufs);
                if (Number.isFinite(lufsBefore) && Number.isFinite(lufsAfter)) {
                    const deltaLufs = lufsAfter - lufsBefore;
                    const clampedDelta = Math.max(-30, Math.min(30, deltaLufs));
                    renderGain = Math.pow(10, clampedDelta / 20);
                }
            }
        }

        const totalGain = trackVol * clipVol * dynGain * renderGain;
        return (typeof totalGain === "number" && !isNaN(totalGain)) ? Math.max(0, totalGain) : 1.0;
    }

    /**
     * Desenha waveforms de áudio fidedignas e reais dentro dos clipes da timeline,
     * adaptando a amplitude ao volume efetivo, respeitando fades e indicando saturação/clipping sutilmente.
     */
    drawWaveform(cut, startX, clipY, width, clipHeight, waveColor, track) {
        const ctx = this.ctx;
        const totalGain = this.getClipEffectiveAudioGain(cut, track);

        const centerY = clipY + clipHeight / 2;
        const maxAmplitude = (clipHeight - 16) / 2; // Margem para respeitar bordas do clipe e rótulos
        if (maxAmplitude <= 2) return;

        const fps = TIMELINE_STATE.fps || 24;

        // Se o volume estiver mutado / zerado (silêncio total configurado)
        if (totalGain <= 0.001) {
            ctx.save();
            ctx.beginPath();
            ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
            ctx.lineWidth = 1;
            ctx.moveTo(startX + 2, centerY);
            ctx.lineTo(startX + width - 2, centerY);
            ctx.stroke();
            ctx.restore();
            if (typeof desenharFaixaVolume === "function") {
                desenharFaixaVolume(ctx, cut, startX, clipY, width, clipHeight, fps, this.faixaInteracaoEstado || null, this._transientOverlays);
            }
            return;
        }

        // Fades de áudio configurados no clipe
        const durFrames = cut.outFrame - cut.inFrame;
        const clipDurS = durFrames / fps;
        const inSec = (cut.inFrame || 0) / fps;
        const outSec = (cut.outFrame || 0) / fps;
        const effects = cut.effects || [];
        const fadeInEff = effects.find(e => e.type === "crossfade" && e.side === "in" && !e.disabled && !e.transitionId);
        const fadeOutEff = effects.find(e => e.type === "crossfade" && e.side === "out" && !e.disabled && !e.transitionId);
        const fadeInDur = fadeInEff ? Math.min(clipDurS, Math.max(0, fadeInEff.duration_s || 0)) : 0;
        const fadeOutDur = fadeOutEff ? Math.min(clipDurS - fadeInDur, Math.max(0, fadeOutEff.duration_s || 0)) : 0;

        // 1 ponto a cada 2 pixels para desenho suave e detalhado (limitado ao viewport a 2500 pontos)
        const numPoints = Math.min(2500, Math.max(10, Math.floor(width / 2)));

        // Busca picos reais no WaveformManager
        const sampled = WaveformManager.getSampledEnvelope(cut.video_id, inSec, outSec, numPoints);

        const clippingPoints = [];

        ctx.save();
        ctx.beginPath();
        ctx.strokeStyle = waveColor || "rgba(110, 231, 183, 0.65)";
        ctx.lineWidth = 1.3;

        if (sampled && sampled.hasData && sampled.peaks.length > 0) {
            const peaks = sampled.peaks;
            const count = peaks.length;

            for (let i = 0; i < count; i++) {
                const px = startX + (i / count) * width;
                const tSample = (i / count) * clipDurS;
                let fadeGain = 1.0;
                if (fadeInDur > 0 && tSample < fadeInDur) {
                    const p = tSample / fadeInDur;
                    fadeGain = Math.min(fadeGain, evaluateFadeCurve(p, fadeInEff.curve || "linear", fadeInEff.tension || 0));
                }
                if (fadeOutDur > 0 && (clipDurS - tSample) < fadeOutDur) {
                    const p = (clipDurS - tSample) / fadeOutDur;
                    fadeGain = Math.min(fadeGain, evaluateFadeCurve(p, fadeOutEff.curve || "linear", fadeOutEff.tension || 0));
                }

                const autoGain = typeof amostrarClipVolume === "function" ? amostrarClipVolume(cut, tSample) : 1.0;
                const sampleGain = totalGain * fadeGain * autoGain;
                const pMin = peaks[i].min; // amplitude mínima real (negativa, ex: -0.6)
                const pMax = peaks[i].max; // amplitude máxima real (positiva, ex: +0.7)

                const rawAmpPos = Math.abs(pMax) * maxAmplitude * sampleGain;
                const rawAmpNeg = Math.abs(pMin) * maxAmplitude * sampleGain;

                const isClipped = rawAmpPos >= maxAmplitude || rawAmpNeg >= maxAmplitude;
                const ampTop = Math.min(rawAmpPos, maxAmplitude);
                const ampBottom = Math.min(rawAmpNeg, maxAmplitude);

                if (ampTop <= 0.5 && ampBottom <= 0.5) {
                    // Silêncio real: linha reta fina no centro
                    ctx.moveTo(px, centerY - 0.5);
                    ctx.lineTo(px, centerY + 0.5);
                } else {
                    // Onda real bipolar espelhada
                    ctx.moveTo(px, centerY - ampTop);
                    ctx.lineTo(px, centerY + ampBottom);
                }

                if (isClipped) {
                    clippingPoints.push({ px, yTop: centerY - maxAmplitude, yBottom: centerY + maxAmplitude });
                }
            }
            ctx.stroke();
        } else {
            const isLoading = WaveformManager && typeof WaveformManager.isLoading === "function" && WaveformManager.isLoading(cut.video_id);
            if (isLoading) {
                // Animação sutil e elegante de onda pulsante / extração de áudio em tempo real
                const time = performance.now() / 350;
                const waveHeight = Math.min(5, Math.max(2, maxAmplitude * 0.35));

                ctx.save();
                // Linha de base suave
                ctx.beginPath();
                ctx.strokeStyle = "rgba(110, 231, 183, 0.2)";
                ctx.lineWidth = 1.0;
                ctx.moveTo(startX + 2, centerY);
                ctx.lineTo(startX + width - 2, centerY);
                ctx.stroke();

                // Onda senoidal sutil pontilhada em movimento (shimmer)
                ctx.beginPath();
                ctx.strokeStyle = "rgba(110, 231, 183, 0.6)";
                ctx.lineWidth = 1.3;
                ctx.setLineDash([4, 4]);
                ctx.lineDashOffset = -time * 8;

                const step = 4;
                ctx.moveTo(startX + 2, centerY);
                for (let x = startX + 2; x <= startX + width - 2; x += step) {
                    const phase = ((x - startX) / 16) + time;
                    const y = centerY + Math.sin(phase) * waveHeight;
                    ctx.lineTo(x, y);
                }
                ctx.stroke();
                ctx.setLineDash([]);

                // Rótulo discreto de status se houver espaço no clipe
                if (width >= 80 && clipHeight >= 28) {
                    ctx.fillStyle = "rgba(110, 231, 183, 0.75)";
                    ctx.font = "italic 9px Inter, sans-serif";
                    ctx.fillText("∿ gerando onda...", startX + 8, centerY + 14);
                }
                ctx.restore();
            } else {
                // Enquanto o arquivo de picos não existe ou está em repouso, exibe linha de base sutil
                ctx.strokeStyle = "rgba(255, 255, 255, 0.2)";
                ctx.lineWidth = 1.0;
                ctx.moveTo(startX + 2, centerY);
                ctx.lineTo(startX + width - 2, centerY);
                ctx.stroke();
            }
        }

        // Destaque sutil de saturação (clipping) nos pontos onde estourou
        if (clippingPoints.length > 0) {
            ctx.beginPath();
            ctx.strokeStyle = "rgba(244, 63, 94, 0.9)";
            ctx.lineWidth = 1.6;
            for (const pt of clippingPoints) {
                // Pequenos traços horizontais no topo e base marcando o teto saturado
                ctx.moveTo(pt.px - 1.2, pt.yTop);
                ctx.lineTo(pt.px + 1.2, pt.yTop);
                ctx.moveTo(pt.px - 1.2, pt.yBottom);
                ctx.lineTo(pt.px + 1.2, pt.yBottom);
            }
            ctx.stroke();
        }
        ctx.restore();
        if (typeof desenharFaixaVolume === "function") {
            desenharFaixaVolume(ctx, cut, startX, clipY, width, clipHeight, fps, this.faixaInteracaoEstado || null, this._transientOverlays);
        }
    }

    /**
     * Desenha a representação gráfica de Fade In e Fade Out (rampas de sombreamento para vídeo/foto,
     * linhas de ganho/curva para áudio, puxadores nos cantos superiores e pontos de tensão central).
     */
    drawClipFades(cut, startX, clipY, width, clipHeight, laneKind) {
        const ctx = this.ctx;
        const fps = TIMELINE_STATE.fps || 24;
        const zoom = TIMELINE_STATE.zoom;
        const durFrames = cut.outFrame - cut.inFrame;
        const clipDurS = durFrames / fps;
        if (clipDurS <= 0 || width <= 4) return;

        const effects = cut.effects || [];
        const fadeInEff = effects.find(e => e.type === "crossfade" && e.side === "in" && !e.disabled && !e.transitionId);
        const fadeOutEff = effects.find(e => e.type === "crossfade" && e.side === "out" && !e.disabled && !e.transitionId);

        const fadeInDur = fadeInEff ? Math.min(clipDurS, Math.max(0, fadeInEff.duration_s || 0)) : 0;
        const fadeOutDur = fadeOutEff ? Math.min(clipDurS - fadeInDur, Math.max(0, fadeOutEff.duration_s || 0)) : 0;

        const wIn = Math.min(width, fadeInDur * fps * zoom);
        const wOut = Math.min(width - wIn, fadeOutDur * fps * zoom);

        const hoveredHandle = TIMELINE_STATE.hoveredFadeHandle;
        const isClipHovered = hoveredHandle && String(hoveredHandle.clipId) === String(cut.id);

        const isAudio = laneKind === "audio";
        const isEqualPower = (fadeInEff && fadeInEff.curve === "equal_power") || (fadeOutEff && fadeOutEff.curve === "equal_power");
        const accentColor = isEqualPower 
            ? "rgba(6, 182, 212, 0.95)" 
            : (isAudio ? "rgba(16, 185, 129, 0.9)" : "rgba(6, 182, 212, 0.9)");
        const lineColor = isEqualPower
            ? "rgba(110, 231, 183, 0.95)"
            : (isAudio ? "rgba(110, 231, 183, 0.85)" : "rgba(255, 255, 255, 0.8)");

        // ── 1. FADE IN ──
        if (fadeInDur > 0 && wIn > 1) {
            const curveType = fadeInEff.curve || "linear";
            const tension = fadeInEff.tension || 0;

            // Para vídeo/foto: sombreamento de opacidade
            if (!isAudio) {
                ctx.save();
                ctx.beginPath();
                ctx.moveTo(startX, clipY);
                const steps = Math.max(8, Math.min(60, Math.floor(wIn / 2)));
                for (let i = 0; i <= steps; i++) {
                    const progress = i / steps;
                    const factor = evaluateFadeCurve(progress, curveType, tension);
                    const px = startX + progress * wIn;
                    const py = clipY + (1 - factor) * clipHeight;
                    ctx.lineTo(px, py);
                }
                ctx.lineTo(startX, clipY + clipHeight);
                ctx.closePath();
                ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
                ctx.fill();
                ctx.restore();
            }

            // Linha da curva
            ctx.save();
            ctx.beginPath();
            ctx.strokeStyle = lineColor;
            ctx.lineWidth = 1.5;
            const steps = Math.max(8, Math.min(60, Math.floor(wIn / 2)));
            for (let i = 0; i <= steps; i++) {
                const progress = i / steps;
                const factor = evaluateFadeCurve(progress, curveType, tension);
                const px = startX + progress * wIn;
                const py = clipY + (1 - factor) * (clipHeight - 4) + 2;
                if (i === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            }
            ctx.stroke();
            ctx.restore();

            // Ponto de tensão central (se houver largura suficiente para manipular)
            if (wIn >= 16) {
                const factorMid = evaluateFadeCurve(0.5, curveType, tension);
                const pxMid = startX + 0.5 * wIn;
                const pyMid = clipY + (1 - factorMid) * (clipHeight - 4) + 2;
                const isCurveHovered = isClipHovered && hoveredHandle.side === "in" && hoveredHandle.type === "curve";

                ctx.save();
                ctx.beginPath();
                ctx.arc(pxMid, pyMid, isCurveHovered ? 4 : 2.5, 0, Math.PI * 2);
                ctx.fillStyle = isCurveHovered ? "#ffffff" : accentColor;
                ctx.fill();
                ctx.strokeStyle = "rgba(0, 0, 0, 0.8)";
                ctx.lineWidth = 1;
                ctx.stroke();
                ctx.restore();
            }

            // Puxador de duração do Fade In (no topo final da rampa)
            const isDurHovered = isClipHovered && hoveredHandle.side === "in" && hoveredHandle.type === "duration";
            ctx.save();
            ctx.beginPath();
            ctx.fillStyle = isDurHovered ? "#ffffff" : accentColor;
            ctx.strokeStyle = "rgba(0, 0, 0, 0.8)";
            ctx.lineWidth = 1;
            const hx = startX + wIn;
            const hy = clipY;
            ctx.moveTo(hx, hy);
            ctx.lineTo(hx - 5, hy);
            ctx.lineTo(hx, hy + 7);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            ctx.restore();
        } else {
            // Affordance sutil no canto superior esquerdo (quando não há fade in)
            const isCornerHovered = isClipHovered && hoveredHandle.side === "in" && hoveredHandle.type === "duration";
            ctx.save();
            ctx.beginPath();
            ctx.fillStyle = isCornerHovered ? "rgba(255, 255, 255, 0.8)" : "rgba(255, 255, 255, 0.22)";
            ctx.moveTo(startX, clipY);
            ctx.lineTo(startX + 6, clipY);
            ctx.lineTo(startX, clipY + 6);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
        }

        // ── 2. FADE OUT ──
        if (fadeOutDur > 0 && wOut > 1) {
            const curveType = fadeOutEff.curve || "linear";
            const tension = fadeOutEff.tension || 0;
            const startOutX = startX + width - wOut;

            // Para vídeo/foto: sombreamento de opacidade
            if (!isAudio) {
                ctx.save();
                ctx.beginPath();
                ctx.moveTo(startOutX, clipY);
                const steps = Math.max(8, Math.min(60, Math.floor(wOut / 2)));
                for (let i = 0; i <= steps; i++) {
                    const progress = i / steps; // 0 no início do fade-out, 1 no fim do clipe
                    const factor = evaluateFadeCurve(1 - progress, curveType, tension);
                    const px = startOutX + progress * wOut;
                    const py = clipY + (1 - factor) * clipHeight;
                    ctx.lineTo(px, py);
                }
                ctx.lineTo(startX + width, clipY);
                ctx.closePath();
                ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
                ctx.fill();
                ctx.restore();
            }

            // Linha da curva
            ctx.save();
            ctx.beginPath();
            ctx.strokeStyle = lineColor;
            ctx.lineWidth = 1.5;
            const steps = Math.max(8, Math.min(60, Math.floor(wOut / 2)));
            for (let i = 0; i <= steps; i++) {
                const progress = i / steps;
                const factor = evaluateFadeCurve(1 - progress, curveType, tension);
                const px = startOutX + progress * wOut;
                const py = clipY + (1 - factor) * (clipHeight - 4) + 2;
                if (i === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            }
            ctx.stroke();
            ctx.restore();

            // Ponto de tensão central
            if (wOut >= 16) {
                const factorMid = evaluateFadeCurve(0.5, curveType, tension);
                const pxMid = startOutX + 0.5 * wOut;
                const pyMid = clipY + (1 - factorMid) * (clipHeight - 4) + 2;
                const isCurveHovered = isClipHovered && hoveredHandle.side === "out" && hoveredHandle.type === "curve";

                ctx.save();
                ctx.beginPath();
                ctx.arc(pxMid, pyMid, isCurveHovered ? 4 : 2.5, 0, Math.PI * 2);
                ctx.fillStyle = isCurveHovered ? "#ffffff" : accentColor;
                ctx.fill();
                ctx.strokeStyle = "rgba(0, 0, 0, 0.8)";
                ctx.lineWidth = 1;
                ctx.stroke();
                ctx.restore();
            }

            // Puxador de duração do Fade Out (no topo de início da rampa)
            const isDurHovered = isClipHovered && hoveredHandle.side === "out" && hoveredHandle.type === "duration";
            ctx.save();
            ctx.beginPath();
            ctx.fillStyle = isDurHovered ? "#ffffff" : accentColor;
            ctx.strokeStyle = "rgba(0, 0, 0, 0.8)";
            ctx.lineWidth = 1;
            const hx = startOutX;
            const hy = clipY;
            ctx.moveTo(hx, hy);
            ctx.lineTo(hx + 5, hy);
            ctx.lineTo(hx, hy + 7);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            ctx.restore();
        } else {
            // Affordance sutil no canto superior direito (quando não há fade out)
            const isCornerHovered = isClipHovered && hoveredHandle.side === "out" && hoveredHandle.type === "duration";
            ctx.save();
            ctx.beginPath();
            ctx.fillStyle = isCornerHovered ? "rgba(255, 255, 255, 0.8)" : "rgba(255, 255, 255, 0.22)";
            ctx.moveTo(startX + width, clipY);
            ctx.lineTo(startX + width - 6, clipY);
            ctx.lineTo(startX + width, clipY + 6);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
        }
    }

    /**
     * Desenha as transições de corte (ex: Crossfade de Áudio — Task 15).
     */
    drawTransitions() {
        if (TIMELINE_STATE && typeof TIMELINE_STATE.validateTransitions === "function") {
            TIMELINE_STATE.validateTransitions();
        }
        const transitions = (TIMELINE_STATE && TIMELINE_STATE.transitions) || [];
        if (transitions.length === 0) return;

        const ctx = this.ctx;
        const zoom = TIMELINE_STATE.zoom || 0.5;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame || 0;
        const lanes = this.getTrackLanes ? this.getTrackLanes() : [];
        const laneMap = {};
        lanes.forEach(l => { if (l && l.track) laneMap[l.track.id] = l; });

        transitions.forEach(tr => {
            const lane = laneMap[tr.track];
            if (!lane || (lane.track && lane.track.hidden)) return;
            if (lane.top + lane.height < this.rulerHeight || lane.top > this.height) return;

            const halfA = tr.halfAFrames !== undefined ? tr.halfAFrames : (tr.durationFrames / 2);
            const halfB = tr.halfBFrames !== undefined ? tr.halfBFrames : (tr.durationFrames / 2);
            const cutX = (tr.cutFrame - scrollLeft) * zoom + this.desvioPrevia(tr.track, tr.cutFrame);
            const startX = cutX - halfA * zoom;
            const width = (halfA + halfB) * zoom;

            if (startX + width < 0 || startX > this.width) return;

            const isSelected = TIMELINE_STATE.selectedTransitionId === tr.id;
            const isHovered = TIMELINE_STATE.hoveredTransitionId === tr.id || (TIMELINE_STATE.hoveredTransition && TIMELINE_STATE.hoveredTransition.id === tr.id);
            const top = lane.top + 2;
            const height = lane.height - 4;
            const isVideo = tr.kind === "video" || (tr.type && tr.type.startsWith("video_"));

            ctx.save();

            // Fundo da caixa de transição (estilo NLE clássico de transição)
            if (isVideo) {
                ctx.fillStyle = isSelected 
                    ? "rgba(245, 158, 11, 0.42)" 
                    : (isHovered ? "rgba(245, 158, 11, 0.30)" : "rgba(245, 158, 11, 0.18)");
                ctx.strokeStyle = isSelected 
                    ? "rgba(251, 191, 36, 0.95)" 
                    : (isHovered ? "rgba(245, 158, 11, 0.9)" : "rgba(217, 119, 6, 0.7)");
            } else {
                ctx.fillStyle = isSelected 
                    ? "rgba(6, 182, 212, 0.38)" 
                    : (isHovered ? "rgba(16, 185, 129, 0.30)" : "rgba(16, 185, 129, 0.18)");
                ctx.strokeStyle = isSelected 
                    ? "rgba(6, 182, 212, 0.95)" 
                    : (isHovered ? "rgba(110, 231, 183, 0.9)" : "rgba(16, 185, 129, 0.65)");
            }
            ctx.fillRect(startX, top, width, height);

            // Borda da transição
            ctx.lineWidth = isSelected ? 1.5 : 1.0;
            ctx.strokeRect(startX, top, width, height);

            // Alças táteis de borda para redimensionamento por arrasto (Bracket Handles NLE)
            if (width >= 12 && height >= 12) {
                ctx.save();
                const gripColor = isVideo 
                    ? (isSelected ? "#f59e0b" : (isHovered ? "#fbbf24" : "rgba(245, 158, 11, 0.85)"))
                    : (isSelected ? "#06b6d4" : (isHovered ? "#34d399" : "rgba(16, 185, 129, 0.85)"));
                ctx.fillStyle = gripColor;
                const gripH = Math.min(18, height - 4);
                const gripY = top + (height - gripH) / 2;
                
                // Alça Esquerda
                ctx.beginPath();
                if (ctx.roundRect) ctx.roundRect(startX, gripY, 3, gripH, [2, 0, 0, 2]);
                else ctx.rect(startX, gripY, 3, gripH);
                ctx.fill();

                // Alça Direita
                ctx.beginPath();
                if (ctx.roundRect) ctx.roundRect(startX + width - 3, gripY, 3, gripH, [0, 2, 2, 0]);
                else ctx.rect(startX + width - 3, gripY, 3, gripH);
                ctx.fill();

                // Linha de limite atingido (feedback tátil visual)
                if (tr.hitLimitA) {
                    ctx.fillStyle = "#f59e0b";
                    ctx.fillRect(startX, top, 2, height);
                }
                if (tr.hitLimitB) {
                    ctx.fillStyle = "#f59e0b";
                    ctx.fillRect(startX + width - 2, top, 2, height);
                }
                ctx.restore();
            }

            // Linha central de emenda (cutFrame)
            ctx.save();
            ctx.setLineDash([2, 2]);
            ctx.strokeStyle = "rgba(255, 255, 255, 0.4)";
            ctx.beginPath();
            ctx.moveTo(cutX, top);
            ctx.lineTo(cutX, top + height);
            ctx.stroke();
            ctx.restore();

            // Desenha as curvas cruzadas no bloco da transição
            if (width >= 8) {
                const steps = Math.max(10, Math.min(60, Math.floor(width / 2)));
                
                // Curva Out (descendente: 1 -> 0)
                ctx.save();
                ctx.beginPath();
                ctx.strokeStyle = isVideo ? "rgba(245, 158, 11, 0.9)" : "rgba(6, 182, 212, 0.9)";
                ctx.lineWidth = 1.6;
                for (let i = 0; i <= steps; i++) {
                    const p = i / steps;
                    let factor;
                    if (tr.type === "video_dip_black") {
                        factor = p <= 0.5 ? (1.0 - 2.0 * p) : 0.0;
                    } else if (tr.type === "video_dip_white") {
                        factor = 1.0 - p;
                    } else {
                        factor = evaluateFadeCurve(1 - p, tr.curve || (isVideo ? "linear" : "equal_power"), tr.tension || 0);
                    }
                    const px = startX + p * width;
                    const py = top + (1 - factor) * (height - 2) + 1;
                    if (i === 0) ctx.moveTo(px, py);
                    else ctx.lineTo(px, py);
                }
                ctx.stroke();
                ctx.restore();

                // Curva In (ascendente: 0 -> 1)
                ctx.save();
                ctx.beginPath();
                ctx.strokeStyle = isVideo ? "rgba(251, 191, 36, 0.9)" : "rgba(110, 231, 183, 0.9)";
                ctx.lineWidth = 1.6;
                for (let i = 0; i <= steps; i++) {
                    const p = i / steps;
                    let factor;
                    if (tr.type === "video_dip_black") {
                        factor = p >= 0.5 ? 2.0 * (p - 0.5) : 0.0;
                    } else if (tr.type === "video_dip_white") {
                        factor = p;
                    } else {
                        factor = evaluateFadeCurve(p, tr.curve || (isVideo ? "linear" : "equal_power"), tr.tension || 0);
                    }
                    const px = startX + p * width;
                    const py = top + (1 - factor) * (height - 2) + 1;
                    if (i === 0) ctx.moveTo(px, py);
                    else ctx.lineTo(px, py);
                }
                ctx.stroke();
                ctx.restore();
            }

            // Rótulo com pill translúcida para máxima legibilidade
            if (width >= 18 && height >= 14) {
                let label;
                if (isVideo) {
                    if (tr.type === "video_dip_black") {
                        label = width >= 90 ? "Dip to Black" : (width >= 42 ? "Dip Black" : "DB");
                    } else if (tr.type === "video_dip_white") {
                        label = width >= 90 ? "Dip to White" : (width >= 42 ? "Dip White" : "DW");
                    } else {
                        label = width >= 90 ? "Cross Dissolve" : (width >= 42 ? "Dissolve" : "CD");
                    }
                } else {
                    label = width >= 90 ? "Potência Constante" : (width >= 42 ? "Crossfade" : "CF");
                }
                ctx.font = "bold 8.5px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
                const textMetrics = ctx.measureText(label);
                const pillW = Math.min(width - 6, textMetrics.width + 8);
                const pillH = 12;
                const pillX = cutX - pillW / 2;
                const pillY = top + Math.max(2, (height - pillH) / 2);

                if (pillW >= 12) {
                    ctx.save();
                    ctx.fillStyle = isSelected 
                        ? (isVideo ? "rgba(40, 25, 10, 0.88)" : "rgba(10, 25, 47, 0.85)") 
                        : "rgba(15, 23, 42, 0.75)";
                    ctx.strokeStyle = isSelected 
                        ? (isVideo ? "rgba(245, 158, 11, 0.7)" : "rgba(6, 182, 212, 0.6)") 
                        : "rgba(255, 255, 255, 0.15)";
                    ctx.lineWidth = 1;
                    if (ctx.roundRect) {
                        ctx.beginPath();
                        ctx.roundRect(pillX, pillY, pillW, pillH, 3);
                        ctx.fill();
                        ctx.stroke();
                    } else {
                        ctx.fillRect(pillX, pillY, pillW, pillH);
                        ctx.strokeRect(pillX, pillY, pillW, pillH);
                    }

                    ctx.fillStyle = isSelected ? "#ffffff" : "rgba(255, 255, 255, 0.9)";
                    ctx.textAlign = "center";
                    ctx.textBaseline = "middle";
                    ctx.fillText(label, cutX, pillY + pillH / 2);
                    ctx.restore();
                }
            }

            ctx.restore();
        });
    }

    /**
     * Diagnóstico publicado pelo painel de Ajustes para o trecho deste clipe
     * (chave "video_id|in|out" com 3 casas), ou null se ainda não analisado.
     */
    getAudioDiag(cut) {
        const store = STATE.audioDiag;
        if (!store) return null;
        const diag = store[`${cut.video_id}|${Number(cut.in).toFixed(3)}|${Number(cut.out).toFixed(3)}`];
        if (!diag || !Array.isArray(diag.envelope)) return null;
        return diag;
    }

    /**
     * Faixa fina de diagnóstico na base do clipe de áudio: intensidade por balde
     * (ftpk_max) do transparente ao vermelho + marcas verticais nos momentos
     * problemáticos ("estouro" nítida, "quase" discreta). Os tempos vêm em segundos
     * absolutos da fonte e o trecho exibido vai de cut.in a cut.out esticado na
     * largura do retângulo — logo, x é proporcional a (t - in) / (out - in).
     * A waveform ocupa o centro do clipe (±(altura-20)/2), então a margem inferior
     * fica livre e a tira não compete com ela. Sem diagnóstico: não desenha nada.
     */
    drawAudioDiagStrip(ctx, cut, startX, clipY, width, clipHeight) {
        if (!(width >= AUDIO_DIAG_LARGURA_MIN_PX)) return; // estreito demais na tela
        const diag = this.getAudioDiag(cut);
        if (!diag) return; // usuário ainda não analisou este clipe
        const momentos = Array.isArray(diag.momentos) ? diag.momentos : [];
        if (!Array.isArray(diag.envelope) || (diag.envelope.length === 0 && momentos.length === 0)) {
            return; // análise sem quadros/problemáticos: nada a pintar, nem save/clip
        }
        const inS = Number(cut.in);
        const outS = Number(cut.out);

        const stripH = Math.max(3, Math.min(6, Math.floor(clipHeight * 0.14)));
        const stripY = clipY + clipHeight - stripH - 2;

        ctx.save();
        ctx.beginPath();
        ctx.rect(startX, clipY, width, clipHeight);
        ctx.clip(); // nada vaza para fora do bloco do clipe

        // 1) Envelope por balde (<=600 baldes; baldes fora do trecho/viewport são descartados cedo)
        for (const b of diag.envelope) {
            const pk = Number(b && b.ftpk_max);
            if (!Number.isFinite(pk)) continue;
            const janela = janelaBalde(b.t0, b.t1, inS, outS);
            if (!janela) continue;
            const px0 = startX + janela.u0 * width;
            const px1 = startX + janela.u1 * width;
            if (px1 < 0 || px0 > this.width) continue; // fora da área visível (zoom/scroll)
            const intensidade = Math.min(1, Math.max(0, (pk - AUDIO_DIAG_PISO_DB) / -AUDIO_DIAG_PISO_DB));
            if (intensidade <= 0) continue; // silencioso: permanece transparente
            ctx.fillStyle = `rgba(239, 68, 68, ${(intensidade * AUDIO_DIAG_ALPHA_MAX).toFixed(3)})`;
            ctx.fillRect(px0, stripY, Math.max(px1 - px0, 1), stripH);
        }

        // 2) Marcas verticais dos momentos: "estouro" (grave) nítida em vermelho,
        // subindo um pouco acima da tira; "quase" (atenção) discreta em âmbar.
        for (const m of momentos) {
            const frac = fracaoNoTrecho(m && m.inicio, inS, outS);
            if (frac === null) continue; // momento fora do trecho do clipe
            const x = Math.round(startX + frac * width);
            if (x < 0 || x > this.width) continue; // fora do viewport
            const grave = m.tipo === "estouro";
            const wMarca = grave ? 2 : 1;
            ctx.fillStyle = grave ? "#ef4444" : "rgba(245, 158, 11, 0.55)";
            ctx.fillRect(x - Math.floor(wMarca / 2), grave ? stripY - 4 : stripY, wMarca, grave ? stripH + 4 : stripH);
        }

        ctx.restore();
    }

    /**
     * Retorna o retângulo de renderização de um ghost clip: {x, y, w, h}.
     * INSERT/REPLACE são desenhados diretamente sobre a pista alvo (V1, V2, A1, A2) ou pista de IA;
     * DELETE é desenhado sobre o clipe alvo na pista original (hachurado translúcido).
     */
    getGhostRect(ghost) {
        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const duration = ghost.outFrame - ghost.inFrame;

        let lane = null;
        if (ghost.action === "DELETE") {
            if (ghost.targetClipId) {
                const target = STATE.activeTimelineCuts.find(c => c.id === ghost.targetClipId);
                if (target) lane = this.getLane(target.track);
            }
            if (!lane && ghost.track) {
                lane = this.getLane(ghost.track);
            }
        } else if (ghost.action === "REPLACE") {
            if (ghost.targetClipId) {
                const target = STATE.activeTimelineCuts.find(c => c.id === ghost.targetClipId);
                if (target) lane = this.getLane(target.track);
            }
            if (!lane && ghost.track) {
                lane = this.getLane(ghost.track);
            }
        } else {
            // INSERT: projeta sobre a pista de destino (V1/V2/A1/A2) ou fallback para AI
            if (ghost.track && !ghost.renderOnAiTrack) {
                lane = this.getLane(ghost.track);
            }
        }

        if (!lane) {
            const aiTrack = TIMELINE_STATE.getAiTrack();
            lane = aiTrack ? this.getLane(aiTrack.id) : null;
        }
        if (!lane) return null;

        return {
            x: (ghost.timelineStartFrame - scrollLeft) * zoom,
            y: lane.top,
            w: Math.max(duration * zoom, 20),
            h: lane.height
        };
    }

    /**
     * Desenha o indicador sutil de quadros fora de sincronia A/V (+1, -1, etc.)
     * conforme padrão visual de NLEs profissionais (Premiere Pro, DaVinci Resolve).
     */
    drawClipSyncBadge(ctx, cut, startX, clipY, width, clipHeight, laneKind) {
        if (cut && cut._syncBadgeRect !== undefined) delete cut._syncBadgeRect;
        if (!cut || !cut.link_id || width < 18 || clipHeight < 18) {
            if (this.syncBadgeRects && cut) this.syncBadgeRects.delete(cut.id);
            return;
        }

        const sync = getClipSyncStatus(cut, STATE.activeTimelineCuts);
        if (!sync) {
            if (this.syncBadgeRects && cut) this.syncBadgeRects.delete(cut.id);
            return;
        }

        ctx.save();

        const badgeText = sync.text; // ex: "+1", "-1", "+12", "-12"
        ctx.font = "bold 9px 'Outfit', 'Inter', monospace";
        const textMetrics = ctx.measureText(badgeText);
        const textW = textMetrics.width;

        const showIcon = width >= 52 && clipHeight >= 26;
        const iconStr = "⇄ ";
        const iconW = showIcon ? ctx.measureText(iconStr).width : 0;
        const fullContentW = iconW + textW;

        const padX = 4;
        const badgeH = 13;
        const badgeW = Math.min(width - 4, fullContentW + padX * 2);

        // Posicionamento inteligente (Anti-Scroll Clipping):
        // Se o clipe estiver parcialmente fora da tela à esquerda (startX < 0),
        // o badge fica ancorado na margem visível do viewport para nunca sumir
        const visLeft = Math.max(0, startX);
        let badgeX = visLeft + 5;
        if (badgeX + badgeW > startX + width - 4) {
            badgeX = Math.max(startX + 2, startX + width - badgeW - 4);
        }

        // Posição vertical:
        // Se a pista tiver altura suficiente (>= 32px), fica no canto inferior esquerdo
        // Se houver tira de diagnóstico de áudio, sobe para não sobrepor
        let badgeY;
        const hasAudioDiag = laneKind === "audio" && this.getAudioDiag && !!this.getAudioDiag(cut);
        if (clipHeight >= 32) {
            badgeY = clipY + clipHeight - badgeH - (hasAudioDiag ? 7 : 3);
        } else {
            // Em pistas compactas (< 32px), posiciona no canto superior direito para não colidir com o título
            badgeY = clipY + 2;
            badgeX = Math.max(startX + 2, startX + width - badgeW - 4);
        }

        // Guarda retângulo no mapa do renderer para hit-test de mouse/tooltip e menu de contexto
        // (NUNCA armazena no modelo de dados 'cut' para evitar referências circulares no JSON.stringify)
        if (this.syncBadgeRects) {
            this.syncBadgeRects.set(cut.id, {
                x: badgeX,
                y: badgeY,
                w: badgeW,
                h: badgeH,
                status: {
                    offset: sync.offset,
                    text: sync.text,
                    partnerKind: sync.partnerKind,
                    clipKind: sync.clipKind,
                    diff: sync.diff
                }
            });
        }

        // 1. Fundo do badge: tom carmim/rose escuro translúcido com leve brilho sutil
        ctx.fillStyle = "rgba(190, 18, 60, 0.88)"; // Rose/Crimson escuro
        ctx.shadowColor = "rgba(244, 63, 94, 0.45)";
        ctx.shadowBlur = 4;

        if (typeof ctx.roundRect === "function") {
            ctx.beginPath();
            ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 3);
            ctx.fill();
        } else {
            ctx.fillRect(badgeX, badgeY, badgeW, badgeH);
        }

        ctx.shadowBlur = 0;

        // 2. Borda sutil de 1px em tom rose luminoso
        ctx.strokeStyle = "rgba(251, 113, 133, 0.85)";
        ctx.lineWidth = 1;
        if (typeof ctx.roundRect === "function") {
            ctx.stroke();
        } else {
            ctx.strokeRect(badgeX, badgeY, badgeW, badgeH);
        }

        // 3. Texto do badge: branco puro de alto contraste
        ctx.fillStyle = "#ffffff";
        ctx.textBaseline = "middle";
        const contentStartX = badgeX + padX;
        const textCenterY = badgeY + badgeH / 2;

        if (showIcon && badgeW >= fullContentW + padX) {
            ctx.fillStyle = "rgba(255, 255, 255, 0.75)";
            ctx.fillText(iconStr, contentStartX, textCenterY);
            ctx.fillStyle = "#ffffff";
            ctx.fillText(badgeText, contentStartX + iconW, textCenterY);
        } else {
            ctx.fillText(badgeText, contentStartX, textCenterY);
        }

        ctx.restore();
    }

    /**
     * Retorna as coordenadas e status do badge de sincronia de um clipe, se houver.
     */
    getSyncBadgeRect(clipId) {
        if (!this.syncBadgeRects || !clipId) return null;
        return this.syncBadgeRects.get(clipId) || null;
    }

    /**
     * Desenha as sugestões de IA (Ghost Clips) na pista de IA (e hachuras de DELETE nas pistas alvo).
     */
    drawGhostClips() {
        const ctx = this.ctx;
        const ghosts = TIMELINE_STATE.ghostTrack;

        ghosts.forEach((ghost) => {
            const rect = this.getGhostRect(ghost);
            if (!rect) return;
            if (rect.x + rect.w < 0 || rect.x > this.width) return;
            if (rect.y + rect.h < this.rulerHeight || rect.y > this.height) return;

            const isSelected = TIMELINE_STATE.selectedGhostClipId === ghost.id;

            if (ghost.action === "DELETE") {
                // Hachurado vermelho sobre o trecho a remover
                ctx.fillStyle = this.colors.ghostRedHachure;
                ctx.fillRect(rect.x, rect.y, rect.w, rect.h);

                ctx.strokeStyle = isSelected ? this.colors.selection : this.colors.ghostRedBorder;
                ctx.lineWidth = 1.5;
                ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);

                ctx.strokeStyle = "rgba(239, 68, 68, 0.4)";
                ctx.lineWidth = 1;
                ctx.save();
                ctx.beginPath();
                ctx.rect(rect.x, rect.y, rect.w, rect.h);
                ctx.clip();

                for (let offset = -rect.h; offset < rect.w; offset += 10) {
                    ctx.beginPath();
                    ctx.moveTo(rect.x + offset, rect.y);
                    ctx.lineTo(rect.x + offset + rect.h, rect.y + rect.h);
                    ctx.stroke();
                }
                ctx.restore();

                ctx.fillStyle = "#ef4444";
                ctx.font = "bold 9px Inter, sans-serif";
                ctx.fillText("[IA: SUGERE CORTE]", rect.x + 6, rect.y + 12);
            } else {
                // INSERT (verde) / REPLACE (âmbar) na pista de IA
                const isReplace = ghost.action === "REPLACE";
                ctx.fillStyle = isReplace ? this.colors.ghostAmberBg : this.colors.ghostGreenBg;
                ctx.fillRect(rect.x, rect.y, rect.w, rect.h);

                ctx.strokeStyle = isSelected ? this.colors.selection : (isReplace ? this.colors.ghostAmberBorder : this.colors.ghostGreenBorder);
                ctx.lineWidth = 1.5;
                ctx.setLineDash([4, 4]); // Borda pontilhada
                ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
                ctx.setLineDash([]); // Restaura borda sólida

                // Rótulo: destino + duração (resolve mídia por vídeo ou foto)
                const isPhotoGhost = ghost.type === "photo";
                const media = isPhotoGhost
                    ? STATE.allPhotos.find(p => p.id === ghost.photo_id)
                    : STATE.allVideos.find(v => v.id === ghost.video_id);
                const mediaName = media ? (media.title || media.filename) : (isPhotoGhost ? "foto" : "clipe");
                const targetTrack = TIMELINE_STATE.getTrack(ghost.track);
                const trackName = targetTrack ? (targetTrack.name || targetTrack.id) : ghost.track;
                const durS = framesToSeconds(ghost.outFrame - ghost.inFrame, TIMELINE_STATE.fps);
                const label = isReplace
                    ? `[IA: SUBSTITUIR → ${trackName}]`
                    : `[IA: ${isPhotoGhost ? "▣" : "+"} ${mediaName.substring(0, 18)} → ${trackName} | ${durS.toFixed(1)}s]`;

                ctx.save();
                ctx.beginPath();
                ctx.rect(rect.x + 2, rect.y, Math.max(rect.w - 4, 16), rect.h);
                ctx.clip();
                ctx.fillStyle = isReplace ? "#f59e0b" : "#22c55e";
                ctx.font = "bold 9px Inter, sans-serif";
                ctx.fillText(label, rect.x + 6, rect.y + rect.h / 2 + 3);
                ctx.restore();
            }
        });
    }

    /**
     * Desenha a linha de Playhead vertical vermelha.
     */
    drawPlayhead() {
        const ctx = this.ctx;
        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const playhead = TIMELINE_STATE.playheadFrame;

        const x = (playhead - scrollLeft) * zoom;

        // Se estiver visível no canvas, desenha
        if (x >= -10 && x <= this.width + 10) {
            ctx.save();
            ctx.strokeStyle = themeColor("accent", this.colors.playhead || "#ef4444");
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, this.height);
            ctx.stroke();

            // Verifica se está muito próximo de uma marcação IN ou OUT (<= 10px)
            const inF = TIMELINE_STATE.inFrame;
            const outF = TIMELINE_STATE.outFrame;
            const inX = inF !== null ? (inF - scrollLeft) * zoom : null;
            const outX = outF !== null ? (outF - scrollLeft) * zoom : null;

            const isNearIn = inX !== null && Math.abs(x - inX) <= 10;
            const isNearOut = outX !== null && Math.abs(x - outX) <= 10;
            const isNearInOut = isNearIn || isNearOut;

            // Desenha a cabeça triangular/pentagonal no topo da régua
            ctx.fillStyle = themeColor("accent", this.colors.playhead || "#ef4444");
            ctx.beginPath();
            if (isNearInOut) {
                // Cabeça pentagonal com topo reto para destacar da aba do colchete
                ctx.moveTo(x - 5, 0);
                ctx.lineTo(x + 5, 0);
                ctx.lineTo(x + 5, 3);
                ctx.lineTo(x, 9);
                ctx.lineTo(x - 5, 3);
            } else {
                // Cabeça triangular padrão limpa
                ctx.moveTo(x - 5, 0);
                ctx.lineTo(x + 5, 0);
                ctx.lineTo(x, 8);
            }
            ctx.closePath();
            ctx.fill();

            // Contorno extremamente sutil que surge APENAS quando muito próximo de uma marcação IN ou OUT
            if (isNearInOut) {
                ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
                ctx.lineWidth = 1;
                ctx.stroke();
            }

            ctx.restore();
        }
    }

    /**
     * Aplica destaque luminoso temporário nos clipes da timeline que contêm
     * ocorrências do quadro localizado no Match Frame / Reverse Match Frame.
     */
    flashMatchOccurrences(clipIds, durationMs = 1800) {
        if (!clipIds || !Array.isArray(clipIds) || clipIds.length === 0) return;
        this.highlightedMatchClipIds = new Set(clipIds.map(String));
        this.requestRedraw();

        if (this._matchFlashTimer) clearTimeout(this._matchFlashTimer);
        this._matchFlashTimer = setTimeout(() => {
            this.highlightedMatchClipIds.clear();
            this.requestRedraw();
        }, durationMs);
    }

    /**
     * Marca trechos da timeline por alguns segundos: listras e contorno âmbar, com etiqueta curta.
     * Pulsa duas vezes, devagar; com "reduzir movimento" ligado no sistema, fica parada pelo mesmo tempo.
     * @param {Array<{pista: string, de: number, ate: number, rotulo?: string, parede?: boolean}>} trechos -
     *        `parede` (o plano que segurou) ganha só o contorno tracejado.
     */
    marcarTrechos(trechos, durationMs = 3000) {
        if (!Array.isArray(trechos) || trechos.length === 0) {
            this._trechosMarcados = null;
            this.requestRedraw();
            return;
        }
        const win = this.canvas?.ownerDocument?.defaultView || (typeof window !== "undefined" ? window : null);
        const parado = Boolean(win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
        this._trechosMarcados = { trechos, desde: performance.now(), duracao: durationMs, parado };
        this.requestRedraw();
    }

    /** Rola as pistas, se preciso, para mostrar a primeira da lista e, se couber, as outras. */
    mostrarPistas(trackIds) {
        const topoVisivel = this.rulerHeight;
        const viewportH = Math.max(0, this.height - topoVisivel);
        const lanes = (trackIds || []).map(id => this.getTrackLanes().find(l => l.track.id === id)).filter(Boolean);
        if (lanes.length === 0 || viewportH <= 0) return;
        const margem = 16; // espaço da etiqueta acima da pista
        let topo = lanes[0].top - margem;
        let base = lanes[0].top + lanes[0].height;
        lanes.slice(1).forEach(l => {
            const t = Math.min(topo, l.top - margem);
            const b = Math.max(base, l.top + l.height);
            if (b - t <= viewportH) { topo = t; base = b; }
        });
        let desvio = 0;
        if (topo < topoVisivel) desvio = topo - topoVisivel;
        else if (base > this.height) desvio = Math.min(base - this.height, topo - topoVisivel);
        if (desvio !== 0) TIMELINE_STATE.setScrollTop(TIMELINE_STATE.scrollTop + desvio, viewportH);
    }

    drawTrechosMarcados() {
        const marca = this._trechosMarcados;
        if (!marca) return;
        const passou = performance.now() - marca.desde;
        if (passou >= marca.duracao) {
            this._trechosMarcados = null;
            return;
        }
        const ctx = this.ctx;
        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const saida = marca.parado ? 1 : Math.min(1, (marca.duracao - passou) / 250);
        const forca = marca.parado ? 1 : (0.675 + 0.325 * Math.cos((4 * Math.PI * passou) / marca.duracao)) * saida;

        ctx.save();
        ctx.beginPath();
        ctx.rect(0, this.rulerHeight, this.width, Math.max(0, this.height - this.rulerHeight));
        ctx.clip();
        for (const t of marca.trechos) {
            ctx.globalAlpha = forca;
            const lane = this.getTrackLanes().find(l => l.track.id === t.pista);
            if (!lane) continue;
            const x = (t.de - scrollLeft) * zoom;
            const w = Math.max(3, (t.ate - t.de) * zoom);
            if (x + w < 0 || x > this.width) continue;
            const y = lane.top + 1;
            const h = lane.height - 2;
            if (!t.parede) {
                ctx.save();
                ctx.beginPath();
                ctx.rect(x, y, w, h);
                ctx.clip();
                ctx.fillStyle = "rgba(251, 191, 36, 0.16)";
                ctx.fillRect(x, y, w, h);
                ctx.strokeStyle = "rgba(251, 191, 36, 0.5)";
                ctx.lineWidth = 4;
                ctx.beginPath();
                const de = Math.max(x, 0) - h - ((Math.max(x, 0) - x) % 12);
                for (let lx = de; lx < Math.min(x + w, this.width); lx += 12) {
                    ctx.moveTo(lx, y + h);
                    ctx.lineTo(lx + h, y);
                }
                ctx.stroke();
                ctx.restore();
            }
            ctx.strokeStyle = "#fbbf24";
            ctx.lineWidth = 2;
            ctx.setLineDash(t.parede ? [6, 4] : []);
            ctx.strokeRect(x, y, w, h);
            ctx.setLineDash([]);
            if (t.rotulo) {
                ctx.globalAlpha = saida; // a etiqueta não pulsa: tem de dar para ler
                ctx.font = "600 10px Inter, sans-serif";
                ctx.textAlign = "left";
                ctx.textBaseline = "alphabetic";
                const largura = ctx.measureText(t.rotulo).width + 10;
                const rx = Math.max(0, Math.min(x - 1, this.width - largura));
                const ry = Math.max(this.rulerHeight, y - 14);
                ctx.fillStyle = "#fbbf24";
                ctx.fillRect(rx, ry, largura, 14);
                ctx.fillStyle = "#18181b";
                ctx.fillText(t.rotulo, rx + 5, ry + 10.5);
            }
        }
        ctx.restore();
    }
}
