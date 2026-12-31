// Gerenciador de Estado da Timeline em Frames Absolutos (CapIAu-Talho)
// v2: Multipista dinâmica — o usuário cria quantas pistas quiser + pista de IA dedicada.
import { STATE } from "./state.js";
import { deslocar as deslocarFaixa, dividir as dividirFaixa } from "./automacaoFaixa.js";
import { registrarAcontecimentos } from "./avisosSequencia.js";

export const AUDIO_TRACK_ROLES = ["voice", "music", "sfx"];

export const SPEECH_INSERT_MODES = Object.freeze(["ripple", "overwrite", "end"]);
export const SPEECH_INSERT_STORAGE_KEY = "capiau.speechInsertMode";

export function getSavedSpeechInsertMode() {
    try {
        if (typeof localStorage !== "undefined" && localStorage && typeof localStorage.getItem === "function") {
            const saved = localStorage.getItem(SPEECH_INSERT_STORAGE_KEY);
            if (saved && SPEECH_INSERT_MODES.includes(saved)) {
                return saved;
            }
        }
    } catch (_) {}
    return "ripple";
}

export function setSavedSpeechInsertMode(mode) {
    if (!SPEECH_INSERT_MODES.includes(mode)) {
        return getSavedSpeechInsertMode();
    }
    try {
        if (typeof localStorage !== "undefined" && localStorage && typeof localStorage.setItem === "function") {
            localStorage.setItem(SPEECH_INSERT_STORAGE_KEY, mode);
        }
    } catch (_) {}
    return mode;
}

export function normalizeAudioTrackRole(role) {
    const r = typeof role === "string" ? role.trim().toLowerCase() : "";
    if (r === "voice" || r === "voz" || r === "dialogo" || r === "diálogo" || r === "fala") return "voice";
    if (r === "music" || r === "musica" || r === "música" || r === "trilha") return "music";
    if (r === "sfx" || r === "efeito" || r === "efeitos") return "sfx";
    return null;
}

// --- UTILITÁRIOS DE CONVERSÃO DE TEMPO ---

/**
 * Converte frames para segundos.
 * @param {number} frames - Número de frames.
 * @param {number} fps - Taxa de quadros.
 * @returns {number} Segundos (float).
 */
/** Clipe que não carrega áudio próprio: foto, fundo de cor, camada de ajuste ou texto. */
/** "1 quadro" / "12 quadros": o plural certo nos avisos. */
export function textoQuadros(n) {
    const v = Math.round(Math.abs(Number(n) || 0));
    return `${v} ${v === 1 ? "quadro" : "quadros"}`;
}

export function isSyntheticGeneratorClip(clip) {
    if (!clip) return false;
    const id = String(clip.id || "");
    return clip.type === "photo" ||
        clip.kind === "color_matte" || clip.kind === "adjustment" ||
        clip.type === "color_matte" || clip.type === "adjustment" ||
        clip.type === "text" || clip.kind === "text" ||
        Boolean(clip.color) ||
        id.startsWith("cut_matte_") || id.startsWith("matte_") ||
        id.startsWith("cut_adj_") || id.startsWith("adj_");
}

export function framesToSeconds(frames, fps = 24) {
    return frames / fps;
}

/**
 * Converte segundos para frames (arredondado para inteiro).
 * @param {number} seconds - Segundos.
 * @param {number} fps - Taxa de quadros.
 * @returns {number} Frames (inteiro).
 */
export function secondsToFrames(seconds, fps = 24) {
    return Math.round(seconds * fps);
}

/**
 * Converte frames para Timecode formatado (HH:MM:SS:FF).
 * @param {number} totalFrames - Total de frames.
 * @param {number} fps - Taxa de quadros.
 * @returns {string} Timecode formatado.
 */
export function framesToTimecode(totalFrames, fps = 24) {
    if (isNaN(totalFrames) || totalFrames < 0) return "00:00:00:00";

    const fpsVal = Number(fps) > 0 ? Number(fps) : 24;
    const fpsBase = Math.max(1, Math.round(fpsVal));
    const totalIntFrames = Math.max(0, Math.round(Number(totalFrames) || 0));
    const totalSeconds = Math.floor(totalIntFrames / fpsBase);
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    const f = totalIntFrames % fpsBase;

    const pad = (n) => String(Math.floor(Math.abs(Number(n) || 0))).padStart(2, '0');
    return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(f)}`;
}


/**
 * Converte frames para timecode adaptativo de régua (omite horas zeradas e quadros quando distante).
 * @param {number} totalFrames - Total de frames.
 * @param {number} fps - Taxa de quadros.
 * @param {boolean} showFrames - Se deve incluir o sufixo :FF de quadros.
 * @param {boolean} forceHours - Se deve forçar o prefixo HH: de horas mesmo se 0.
 * @returns {string} Timecode formatado para régua.
 */
export function formatRulerTimecode(totalFrames, fps = 24, showFrames = false, forceHours = false) {
    if (isNaN(totalFrames) || totalFrames < 0) totalFrames = 0;

    const fpsVal = Number(fps) > 0 ? Number(fps) : 24;
    const fpsBase = Math.max(1, Math.round(fpsVal));
    const totalIntFrames = Math.max(0, Math.round(Number(totalFrames) || 0));
    const totalSeconds = Math.floor(totalIntFrames / fpsBase);
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    const f = totalIntFrames % fpsBase;

    const pad = (n) => String(Math.floor(Math.abs(Number(n) || 0))).padStart(2, '0');

    let result = "";
    if (h > 0 || forceHours) {
        result += `${pad(h)}:${pad(m)}:${pad(s)}`;
    } else {
        result += `${pad(m)}:${pad(s)}`;
    }

    if (showFrames) {
        result += `:${pad(f)}`;
    }

    return result;
}

/**
 * Converte um timecode formatado (HH:MM:SS:FF ou MM:SS) para frames.
 * @param {string} tc - String de timecode.
 * @param {number} fps - Taxa de quadros.
 * @returns {number} Frames.
 */
export function timecodeToFrames(tc, fps = 24) {
    if (!tc) return 0;
    const parts = tc.split(':').map(Number);
    if (parts.some(isNaN)) return 0;

    const fpsVal = Number(fps) > 0 ? Number(fps) : 24;
    const fpsBase = Math.max(1, Math.round(fpsVal));

    if (parts.length === 4) {
        // HH:MM:SS:FF
        const [h, m, s, f] = parts;
        return (h * 3600 + m * 60 + s) * fpsBase + f;
    } else if (parts.length === 3) {
        // MM:SS:FF ou HH:MM:SS
        const [m, s, f] = parts;
        return (m * 60 + s) * fpsBase + f;
    } else if (parts.length === 2) {
        // MM:SS
        const [m, s] = parts;
        return (m * 60 + s) * fpsBase;
    }
    return 0;
}

// --- CURVAS DE TRANSIÇÃO (FADES) ---

export const FADE_CURVE_PRESETS = {
    linear: { id: "linear", name: "Linear", label: "Linear" },
    exponential: { id: "exponential", name: "Exponencial (Ease-In)", label: "Exponencial" },
    logarithmic: { id: "logarithmic", name: "Logarítmica (Ease-Out)", label: "Logarítmica" },
    s_curve: { id: "s_curve", name: "Curva em S (Suave)", label: "Curva em S" },
    equal_power: { id: "equal_power", name: "Potência Constante", label: "Potência Constante" }
};

// --- RÓTULOS DE COR DE CLIPE (TASK 22 — COLOR LABELS) ---

export const CLIP_COLOR_LABELS = [
    { id: "violet", name: "Violeta", hex: "#8b5cf6", rgb: "139, 92, 246" },
    { id: "cyan", name: "Ciano", hex: "#06b6d4", rgb: "6, 182, 212" },
    { id: "rose", name: "Rosa", hex: "#f43f5e", rgb: "244, 63, 94" },
    { id: "amber", name: "Âmbar", hex: "#f59e0b", rgb: "245, 158, 11" },
    { id: "emerald", name: "Esmeralda", hex: "#10b981", rgb: "16, 185, 129" },
    { id: "royal_blue", name: "Azul Real", hex: "#3b82f6", rgb: "59, 130, 246" },
    { id: "sun_yellow", name: "Amarelo Sol", hex: "#eab308", rgb: "234, 179, 8" },
    { id: "neutral_gray", name: "Cinza Neutro", hex: "#94a3b8", rgb: "148, 163, 184" }
];

const _CLIP_COLOR_ALIASES = {
    blue: "royal_blue",
    yellow: "sun_yellow",
    gray: "neutral_gray",
    grey: "neutral_gray",
    slate: "neutral_gray"
};

/**
 * Resolve um código, ID, apelido, nome PT-BR ou hexadecimal para o objeto oficial de CLIP_COLOR_LABELS.
 * Retorna null quando vazio ou "none"/"default"/"clear".
 */
export function resolveClipColorLabel(colorCode) {
    if (colorCode === null || colorCode === undefined) return null;
    const raw = String(colorCode).trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();
    if (lower === "none" || lower === "default" || lower === "clear" || lower === "null") return null;
    const norm = lower.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const aliased = _CLIP_COLOR_ALIASES[norm] || norm;
    return CLIP_COLOR_LABELS.find(c =>
        c.id === aliased ||
        c.hex.toLowerCase() === lower ||
        c.name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "") === norm
    ) || null;
}

/**
 * Avalia o valor de atenuação do fade [0.0 a 1.0] dado um progresso p [0.0 a 1.0].
 * 0.0 = silêncio / preto total; 1.0 = ganho / opacidade plena.
 * Suporta presets e ajuste paramétrico contínuo de tensão k [-1.0 a +1.0].
 *
 * @param {number} progress - Progresso normalizado [0..1]
 * @param {string} [curveType="linear"] - Tipo de curva ("linear", "exponential", "logarithmic", "s_curve", "equal_power", "custom")
 * @param {number} [tension=0.0] - Tensão da curva [-1..1] (0 = padrão da curva ou linear)
 * @returns {number} Fator atenuado [0..1]
 */
export function evaluateFadeCurve(progress, curveType = "linear", tension = 0.0) {
    const p = Math.max(0, Math.min(1, Number(progress) || 0));
    const k = Math.max(-1, Math.min(1, Number(tension) || 0));

    if (curveType === "equal_power") {
        // Curva de Potência Constante (Equal-Power Crossfade):
        // Preserva a potência acústica: Gain_out^2 + Gain_in^2 = cos^2(pi*p/2) + sin^2(pi*p/2) = 1.0
        // Para fade-in: p vai de 0 a 1 -> sin(p * PI / 2) vai de 0 a 1
        // Para fade-out: (1-p) vai de 1 a 0 -> sin((1-p) * PI / 2) = cos(p * PI / 2)
        const base = Math.sin(p * Math.PI * 0.5);
        if (Math.abs(k) < 0.01) return base;
        if (k > 0) {
            const exp = 1 / (1 + k * 1.5);
            return Math.pow(base, exp);
        } else {
            const exp = 1 + Math.abs(k) * 1.5;
            return Math.pow(base, exp);
        }
    }

    if (curveType === "s_curve") {
        // Base Hermite Smoothstep: 3p^2 - 2p^3
        const baseS = p * p * (3 - 2 * p);
        if (Math.abs(k) < 0.01) return baseS;
        // Modulação da curva em S pela tensão
        if (k > 0) {
            const exp = 1 + k * 1.5;
            return Math.pow(baseS, 1 / exp);
        } else {
            const exp = 1 + Math.abs(k) * 1.5;
            return Math.pow(baseS, exp);
        }
    }

    if (curveType === "exponential") {
        // Curva côncava (ease-in / subida íngreme no final)
        const exp = 2.0 + Math.abs(k) * 2.0;
        return Math.pow(p, exp);
    }

    if (curveType === "logarithmic") {
        // Curva convexa (ease-out / resposta logarítmica de volume natural)
        const exp = 2.0 + Math.abs(k) * 2.0;
        return 1.0 - Math.pow(1.0 - p, exp);
    }

    // Linear ou custom baseado em tensão contínua
    if (Math.abs(k) < 0.01) {
        return p;
    } else if (k > 0) {
        // Tensão positiva: dobra para cima (convexa / logarítmica)
        const exp = 1.0 / (1.0 + k * 2.5);
        return Math.pow(p, exp);
    } else {
        // Tensão negativa: dobra para baixo (côncava / exponencial)
        const exp = 1.0 + Math.abs(k) * 2.5;
        return Math.pow(p, exp);
    }
}

/**
 * Calcula o fator de atenuação de fade (0.0 a 1.0) para uma Camada de Ajuste ou clipe no frame atual.
 * Modula a intensidade cumulativa dos efeitos de neutro (0.0) a 100% (1.0).
 *
 * @param {Object} cut - O clipe / camada de ajuste
 * @param {number} currentFrame - Frame atual da timeline
 * @param {number} [fps=24] - Taxa de quadros por segundo
 * @returns {number} Fator de fade entre 0.0 e 1.0
 */
export function computeAdjustmentFadeFactor(cut, currentFrame, fps = 24) {
    if (!cut) return 1.0;
    const durFrames = ((cut.outFrame || 0) - (cut.inFrame || 0)) ||
        Math.round(((cut.out || 0) - (cut.in || 0)) * fps) ||
        Math.round(((cut.duration_s !== undefined ? cut.duration_s : (cut.duration || 0))) * fps);
    if (durFrames <= 0) return 1.0;
    const startFrame = cut.timelineStartFrame !== undefined
        ? cut.timelineStartFrame
        : Math.round((cut.timeline_start || 0) * fps);
    const tIn = (currentFrame - startFrame) / fps;
    const tOut = (startFrame + durFrames - currentFrame) / fps;
    let fadeFactor = 1.0;

    const effects = Array.isArray(cut.effects) ? cut.effects : [];
    effects.filter(e => e && e.type === "crossfade").forEach(cf => {
        if (cf.disabled || cf.transitionId) return;
        const durVal = cf.duration_s !== undefined ? cf.duration_s : (cf.duration !== undefined ? cf.duration : 0.5);
        if (typeof durVal === "number" && durVal <= 0) return;
        const d = Math.max(0.001, durVal);
        if (cf.side === "in" && tIn < d) {
            const p = Math.max(0, Math.min(1, tIn / d));
            const factor = evaluateFadeCurve(p, cf.curve || "linear", cf.tension || 0);
            if (typeof factor === "number" && Number.isFinite(factor)) {
                fadeFactor = Math.min(fadeFactor, Math.max(0, Math.min(1, factor)));
            }
        }
        if (cf.side === "out" && tOut < d) {
            const p = Math.max(0, Math.min(1, tOut / d));
            const factor = evaluateFadeCurve(p, cf.curve || "linear", cf.tension || 0);
            if (typeof factor === "number" && Number.isFinite(factor)) {
                fadeFactor = Math.min(fadeFactor, Math.max(0, Math.min(1, factor)));
            }
        }
    });

    const fadeInDur = (typeof cut.fade_in === "number" && cut.fade_in > 0)
        ? cut.fade_in
        : ((typeof cut.fadeIn === "number" && cut.fadeIn > 0) ? cut.fadeIn : 0);
    if (fadeInDur > 0 && tIn < fadeInDur) {
        const p = Math.max(0, Math.min(1, tIn / fadeInDur));
        const factor = evaluateFadeCurve(p, cut.fade_in_curve || cut.fadeInCurve || "linear", cut.fade_in_tension || cut.fadeInTension || 0);
        if (typeof factor === "number" && Number.isFinite(factor)) {
            fadeFactor = Math.min(fadeFactor, Math.max(0, Math.min(1, factor)));
        }
    }

    const fadeOutDur = (typeof cut.fade_out === "number" && cut.fade_out > 0)
        ? cut.fade_out
        : ((typeof cut.fadeOut === "number" && cut.fadeOut > 0) ? cut.fadeOut : 0);
    if (fadeOutDur > 0 && tOut < fadeOutDur) {
        const p = Math.max(0, Math.min(1, tOut / fadeOutDur));
        const factor = evaluateFadeCurve(p, cut.fade_out_curve || cut.fadeOutCurve || "linear", cut.fade_out_tension || cut.fadeOutTension || 0);
        if (typeof factor === "number" && Number.isFinite(factor)) {
            fadeFactor = Math.min(fadeFactor, Math.max(0, Math.min(1, factor)));
        }
    }

    if (cut.crossfade && typeof cut.crossfade === "object") {
        const inDur = typeof cut.crossfade.fadeInDuration === "number" ? cut.crossfade.fadeInDuration : (cut.crossfade.inDuration || 0);
        if (inDur > 0 && tIn < inDur) {
            const p = Math.max(0, Math.min(1, tIn / inDur));
            const factor = evaluateFadeCurve(p, cut.crossfade.curveIn || cut.crossfade.curve || "linear", cut.crossfade.tensionIn || 0);
            if (typeof factor === "number" && Number.isFinite(factor)) {
                fadeFactor = Math.min(fadeFactor, Math.max(0, Math.min(1, factor)));
            }
        }
        const outDur = typeof cut.crossfade.fadeOutDuration === "number" ? cut.crossfade.fadeOutDuration : (cut.crossfade.outDuration || 0);
        if (outDur > 0 && tOut < outDur) {
            const p = Math.max(0, Math.min(1, tOut / outDur));
            const factor = evaluateFadeCurve(p, cut.crossfade.curveOut || cut.crossfade.curve || "linear", cut.crossfade.tensionOut || 0);
            if (typeof factor === "number" && Number.isFinite(factor)) {
                fadeFactor = Math.min(fadeFactor, Math.max(0, Math.min(1, factor)));
            }
        }
    }

    return Math.max(0, Math.min(1, fadeFactor));
}

/**
 * Alias semântico universal para modulação de fade em qualquer clipe da timeline
 * (cor sólida, camada de ajuste, vídeo, foto ou texto).
 */
export const computeClipFadeFactor = computeAdjustmentFadeFactor;

/**
 * Normaliza o tipo do marcador (Onda I / 2A.2): "todo" para checklist de direção,
 * "standard" para qualquer outro valor (inclusive projetos antigos sem a chave).
 */
export function normalizeMarkerKind(kind) {
    return kind === "todo" ? "todo" : "standard";
}

/**
 * Retorna o status de sincronia A/V de um clipe vinculado.
 * Se o clipe possuir par vinculado e estiver fora de sincronia em relação à mídia original,
 * retorna um objeto com { clip, partner, clipKind, partnerKind, offset, text, diff }.
 * Se estiver em sincronia perfeita (0 quadros) ou não possuir par vinculado, retorna null.
 * 
 * @param {Object} clip - O clipe sendo analisado
 * @param {Array} [cuts] - Lista de cortes da timeline (padrão STATE.activeTimelineCuts)
 * @returns {Object|null} Status de sincronia ou null
 */
export function getClipSyncStatus(clip, cuts = null, sequence = null) {
    if (!clip || !clip.link_id) return null;
    const activeSeq = sequence || (typeof SEQUENCE_MANAGER !== "undefined" ? SEQUENCE_MANAGER.getActiveSequence() : null) || (typeof TIMELINE_STATE !== "undefined" ? TIMELINE_STATE : null);
    const allCuts = cuts || (activeSeq && activeSeq.cuts) || ((typeof STATE !== "undefined" && STATE && STATE.activeTimelineCuts) || []);

    // Determina se este clipe é vídeo ou áudio
    const clipTrack = String(clip.track || "");
    let clipKind = "video";
    if (activeSeq && typeof activeSeq.trackKindOf === "function") {
        clipKind = activeSeq.trackKindOf(clipTrack);
    } else {
        clipKind = clipTrack.startsWith("A") ? "audio" : "video";
    }
    if (clipKind !== "video" && clipKind !== "audio") return null;

    const partnerKind = clipKind === "video" ? "audio" : "video";
    const partner = allCuts.find(c => {
        if (!c || c.id === clip.id || c.link_id !== clip.link_id) return false;
        let k = "video";
        if (activeSeq && typeof activeSeq.trackKindOf === "function") {
            k = activeSeq.trackKindOf(c.track);
        } else {
            k = String(c.track || "").startsWith("A") ? "audio" : "video";
        }
        return k === partnerKind;
    });

    if (!partner) return null;

    // Calcula as âncoras na mídia original:
    // Posição temporal equivalente na mídia = timelineStartFrame - inFrame
    const videoCut = clipKind === "video" ? clip : partner;
    const audioCut = clipKind === "audio" ? clip : partner;

    const videoAnchor = (videoCut.timelineStartFrame || 0) - (videoCut.inFrame || 0);
    const audioAnchor = (audioCut.timelineStartFrame || 0) - (audioCut.inFrame || 0);

    // diff = audioAnchor - videoAnchor
    // Se diff > 0: o áudio está atrasado em relação ao vídeo (+diff no áudio, -diff no vídeo)
    // Se diff < 0: o áudio está adiantado em relação ao vídeo (-diff no áudio, +diff no vídeo)
    const diff = Math.round(audioAnchor - videoAnchor);
    if (diff === 0) return null;

    const offset = clipKind === "audio" ? diff : -diff;
    const text = offset > 0 ? `+${offset}` : `${offset}`;

    return {
        clip,
        partner,
        clipKind,
        partnerKind,
        offset, // Número inteiro de quadros (+1, -1, +12, -12...)
        text,   // "+1", "-1", "+12", etc.
        diff    // audioAnchor - videoAnchor
    };
}

// --- MODELO DE PISTAS ---

// Alturas por tipo de pista (px no canvas)
export const TRACK_HEIGHTS = { ai: 44, text: 52, video: 72, audio: 48 };

// Duração padrão (segundos) de uma foto (still) ao ser inserida na timeline.
export const PHOTO_DEFAULT_DURATION = 5;

// --- MARGENS DE SEGURANÇA & OVERLAYS DE ASPECTO (TASK 24) ---

export const SAFE_MARGINS_STORAGE_KEY = "capiau_safe_margins_v1";

export const SAFE_MARGINS_ASPECT_PRESETS = {
    "none": { id: "none", label: "Sem Máscara (Sequência)", shortLabel: "Livre", ratio: null },
    "16:9": { id: "16:9", label: "16:9 Widescreen (HD / 4K)", shortLabel: "16:9", ratio: 16 / 9 },
    "9:16": { id: "9:16", label: "9:16 Vertical (Reels / Shorts / TikTok)", shortLabel: "9:16", ratio: 9 / 16 },
    "1:1": { id: "1:1", label: "1:1 Quadrado (Feed)", shortLabel: "1:1", ratio: 1.0 },
    "2.39:1": { id: "2.39:1", label: "2.39:1 Cinema Scope (Anamórfico)", shortLabel: "2.39:1", ratio: 2.39 },
    "4:5": { id: "4:5", label: "4:5 Retrato Social", shortLabel: "4:5", ratio: 4 / 5 },
    "4:3": { id: "4:3", label: "4:3 Clássico / Broadcast", shortLabel: "4:3", ratio: 4 / 3 }
};

export const SAFE_MARGINS_ASPECT_ORDER = ["none", "16:9", "9:16", "1:1", "2.39:1", "4:5", "4:3"];

export const DEFAULT_SAFE_MARGINS_CONFIG = {
    actionSafe: true,       // Action Safe (90% da área central, 5% de margem por lado)
    titleSafe: true,        // Title Safe (80% da área central, 10% de margem por lado)
    centerCross: true,      // Cruz Central (Center Crosshair)
    ruleOfThirds: false,    // Grade da Regra dos Terços (3x3)
    aspectMask: "none",     // "none" | "16:9" | "9:16" | "1:1" | "2.39:1" | "4:5" | "4:3"
    maskOpacity: 0.65,      // Opacidade das barras matte (letterbox / pillarbox)
    relativeToMask: false   // Se true, projeta Action/Title Safe dentro do quadro da máscara ativa
};

/**
 * Calcula de forma pura e determinística a geometria vetorial das Margens de Segurança
 * (Action Safe 90%, Title Safe 80%, Cruz Central, Grade dos Terços) e das Máscaras de
 * Proporção (16:9, 9:16, 1:1, 2.39:1, 4:5, 4:3) para uma sequência de dimensões (width x height).
 *
 * @param {number} width Largura da sequência / viewport (ex: 1920)
 * @param {number} height Altura da sequência / viewport (ex: 1080)
 * @param {object} [config={}] Configuração de exibição e máscara de proporção
 * @returns {object} Geometria completa em coordenadas absolutas e percentuais
 */
export function computeSafeMarginsGeometry(width = 1920, height = 1080, config = {}) {
    const W = Math.max(1, Number(width) || 1920);
    const H = Math.max(1, Number(height) || 1080);
    const seqRatio = W / H;

    const cfg = { ...DEFAULT_SAFE_MARGINS_CONFIG, ...(config || {}) };
    const maskKey = String(cfg.aspectMask || "none").trim();
    const preset = SAFE_MARGINS_ASPECT_PRESETS[maskKey] || null;

    let targetRatio = preset ? preset.ratio : null;
    if (targetRatio === null && maskKey !== "none" && maskKey.includes(":")) {
        const parts = maskKey.split(":").map(Number);
        if (parts.length === 2 && parts[0] > 0 && parts[1] > 0) {
            targetRatio = parts[0] / parts[1];
        }
    } else if (targetRatio === null && maskKey !== "none") {
        const num = Number(maskKey);
        if (Number.isFinite(num) && num > 0) targetRatio = num;
    }

    let activeX = 0;
    let activeY = 0;
    let activeW = W;
    let activeH = H;
    let maskType = "none";
    let hasMask = false;
    const bars = [];

    if (targetRatio && targetRatio > 0) {
        hasMask = true;
        const ratioDiff = Math.abs(targetRatio - seqRatio);
        if (ratioDiff <= 1e-4) {
            // Proporção idêntica à sequência (ex: 16:9 num canvas 1920x1080)
            maskType = "exact";
        } else if (targetRatio > seqRatio) {
            // Mais largo que a sequência (ex: 2.39:1 num canvas 16:9) -> Letterbox (barras superior e inferior)
            maskType = "letterbox";
            activeW = W;
            activeH = W / targetRatio;
            activeX = 0;
            activeY = (H - activeH) / 2;
            bars.push(
                {
                    side: "top",
                    x: 0,
                    y: 0,
                    width: W,
                    height: activeY,
                    leftPct: 0,
                    topPct: 0,
                    widthPct: 100,
                    heightPct: (activeY / H) * 100
                },
                {
                    side: "bottom",
                    x: 0,
                    y: activeY + activeH,
                    width: W,
                    height: activeY,
                    leftPct: 0,
                    topPct: ((activeY + activeH) / H) * 100,
                    widthPct: 100,
                    heightPct: (activeY / H) * 100
                }
            );
        } else {
            // Mais estreito/vertical que a sequência (ex: 9:16 ou 1:1 num canvas 16:9) -> Pillarbox (barras laterais)
            maskType = "pillarbox";
            activeH = H;
            activeW = H * targetRatio;
            activeY = 0;
            activeX = (W - activeW) / 2;
            bars.push(
                {
                    side: "left",
                    x: 0,
                    y: 0,
                    width: activeX,
                    height: H,
                    leftPct: 0,
                    topPct: 0,
                    widthPct: (activeX / W) * 100,
                    heightPct: 100
                },
                {
                    side: "right",
                    x: activeX + activeW,
                    y: 0,
                    width: activeX,
                    height: H,
                    leftPct: ((activeX + activeW) / W) * 100,
                    topPct: 0,
                    widthPct: (activeX / W) * 100,
                    heightPct: 100
                }
            );
        }
    }

    const buildSafeBox = (baseX, baseY, baseW, baseH, coverage) => {
        const marginFrac = (1 - coverage) / 2;
        const x = baseX + baseW * marginFrac;
        const y = baseY + baseH * marginFrac;
        const w = baseW * coverage;
        const h = baseH * coverage;
        return {
            coverage,
            marginPct: Math.round(marginFrac * 100),
            x,
            y,
            width: w,
            height: h,
            right: x + w,
            bottom: y + h,
            leftPct: (x / W) * 100,
            topPct: (y / H) * 100,
            widthPct: (w / W) * 100,
            heightPct: (h / H) * 100,
            rightPct: ((x + w) / W) * 100,
            bottomPct: ((y + h) / H) * 100
        };
    };

    // Caixas Safe Margins 90% e 80% relativas à sequência inteira
    const sequenceActionSafe = buildSafeBox(0, 0, W, H, 0.90);
    const sequenceTitleSafe = buildSafeBox(0, 0, W, H, 0.80);

    // Caixas Safe Margins 90% e 80% relativas à máscara de aspecto ativa
    const maskActionSafe = buildSafeBox(activeX, activeY, activeW, activeH, 0.90);
    const maskTitleSafe = buildSafeBox(activeX, activeY, activeW, activeH, 0.80);

    const useMaskRelative = Boolean(cfg.relativeToMask && hasMask);
    const actionSafe = useMaskRelative ? maskActionSafe : sequenceActionSafe;
    const titleSafe = useMaskRelative ? maskTitleSafe : sequenceTitleSafe;

    // Cruz Central (Center Crosshair)
    const cx = W / 2;
    const cy = H / 2;
    const armLength = Math.min(W, H) * 0.035;
    const centerCross = {
        cx,
        cy,
        cxPct: 50,
        cyPct: 50,
        armLength,
        radius: Math.min(W, H) * 0.008,
        horizontal: {
            x1: cx - armLength,
            y1: cy,
            x2: cx + armLength,
            y2: cy
        },
        vertical: {
            x1: cx,
            y1: cy - armLength,
            x2: cx,
            y2: cy + armLength
        }
    };

    // Grade da Regra dos Terços (calculada no quadro ativo para auxiliar composição)
    const ruleOfThirds = {
        verticals: [
            { x: activeX + activeW / 3, y1: activeY, y2: activeY + activeH },
            { x: activeX + (2 * activeW) / 3, y1: activeY, y2: activeY + activeH }
        ],
        horizontals: [
            { y: activeY + activeH / 3, x1: activeX, x2: activeX + activeW },
            { y: activeY + (2 * activeH) / 3, x1: activeX, x2: activeX + activeW }
        ]
    };

    const activeRect = {
        x: activeX,
        y: activeY,
        width: activeW,
        height: activeH,
        right: activeX + activeW,
        bottom: activeY + activeH,
        leftPct: (activeX / W) * 100,
        topPct: (activeY / H) * 100,
        widthPct: (activeW / W) * 100,
        heightPct: (activeH / H) * 100,
        aspectRatio: activeW / activeH
    };

    return {
        width: W,
        height: H,
        sequenceRatio: seqRatio,
        config: cfg,
        actionSafe,
        titleSafe,
        sequenceActionSafe,
        sequenceTitleSafe,
        maskActionSafe,
        maskTitleSafe,
        centerCross,
        ruleOfThirds,
        aspectMask: {
            key: preset ? preset.id : (hasMask ? maskKey : "none"),
            label: preset ? preset.label : (hasMask ? maskKey : SAFE_MARGINS_ASPECT_PRESETS.none.label),
            shortLabel: preset ? preset.shortLabel : (hasMask ? maskKey : "Livre"),
            ratio: targetRatio,
            hasMask,
            maskType,
            opacity: Math.max(0.1, Math.min(0.95, Number(cfg.maskOpacity) || 0.65)),
            activeRect,
            bars
        }
    };
}

/**
 * Pistas padrão (ordem do array = ordem visual de cima para baixo).
 * "AI" é a pista de sugestões: somente leitura, recebe os ghost clips.
 * "T1" é a pista de títulos, legendas e GCs (sobreposta ao vídeo).
 * "V1" é magnética (ripple) por padrão; "V2" é livre.
 * "A1"/"A2" são pistas de áudio reais: recebem o áudio vinculado (link_id)
 * dos clipes de vídeo, com trims independentes (L-cuts / J-cuts).
 */
function defaultTracks() {
    return [
        { id: "AI", name: "IA — Sugestões", kind: "ai", volume: 1.0, muted: false, locked: true, syncLocked: false, hidden: false, thumbnailsEnabled: false },
        { id: "T1", name: "Títulos & GCs", kind: "text", volume: 1.0, muted: false, locked: false, syncLocked: true, hidden: false, thumbnailsEnabled: false },
        { id: "V2", name: "B-Roll", kind: "video", volume: 1.0, muted: false, locked: false, syncLocked: true, hidden: false, thumbnailsEnabled: true },
        { id: "V1", name: "Falas", kind: "video", volume: 1.0, muted: false, locked: false, syncLocked: true, hidden: false, thumbnailsEnabled: true },
        { id: "A1", name: "Áudio Falas", kind: "audio", volume: 1.0, muted: false, locked: false, syncLocked: true, hidden: false, thumbnailsEnabled: false },
        { id: "A2", name: "Áudio B-Roll", kind: "audio", volume: 1.0, muted: false, locked: false, syncLocked: true, hidden: false, thumbnailsEnabled: false }
    ];
}

let _seqInstanceCounter = 0;

function deepCloneSequenceValue(val, fallback) {
    try {
        return JSON.parse(JSON.stringify(val));
    } catch (_) {
        return fallback;
    }
}

function cloneSequenceTracks(tracks) {
    if (!Array.isArray(tracks) || tracks.length === 0) return defaultTracks();
    return tracks.map(t => ({ ...t }));
}

// --- CLASSE DE ESTADO DA TIMELINE ---

export class CapiauTimelineState {
    constructor(options = {}) {
        const opts = (options && typeof options === "object") ? options : {};
        _seqInstanceCounter += 1;
        this.id = opts.id ? String(opts.id) : `seq_${_seqInstanceCounter}`;
        this.name = opts.name ? String(opts.name) : "Sequência Principal";
        this.kind = opts.kind ? String(opts.kind) : "edit"; // "edit" | "ghost" | "ai_clone" | "scene" | "selects" | "escaleta" | "master"
        this.dbId = (opts.dbId !== undefined && opts.dbId !== null && Number.isFinite(Number(opts.dbId)))
            ? Number(opts.dbId)
            : null;
        this.parentTimelineDbId = (opts.parentTimelineDbId !== undefined && opts.parentTimelineDbId !== null && Number.isFinite(Number(opts.parentTimelineDbId)))
            ? Number(opts.parentTimelineDbId)
            : null;
        this.description = opts.description ? String(opts.description) : "";
        this.tabOrder = Number.isFinite(Number(opts.tabOrder)) ? Number(opts.tabOrder) : 0;
        this.baseSequenceId = opts.baseSequenceId ?? null;
        this.baseRevision = opts.baseRevision ?? null;
        this.revision = Number.isFinite(Number(opts.revision)) ? Number(opts.revision) : 1;
        this.savedRevision = Number.isFinite(Number(opts.savedRevision)) ? Number(opts.savedRevision) : this.revision;
        this.isDirty = opts.isDirty !== undefined ? Boolean(opts.isDirty) : false;
        this.dbUpdatedAt = opts.dbUpdatedAt || null;
        this.author = opts.author || "user";
        this.brief = opts.brief || null;
        this.createdAt = opts.createdAt || new Date().toISOString();
        this.updatedAt = opts.updatedAt || this.createdAt;

        this.headless = Boolean(opts.headless);
        this.isolated = Boolean(opts.isolated);
        this._mediaCatalog = opts.mediaCatalog || null;
        this._cuts = [];
        this._listeners = {};
        this._suppressGlobalEmit = false;

        this.fps = Number(opts.fps) || 24; // FPS padrão da timeline (conforme padrão do player)
        this.zoom = Number(opts.zoom) > 0 ? Number(opts.zoom) : 0.5; // Pixels por frame (0.5px/frame = 12px/s em 24fps)
        this.minZoom = 0.01; // Zoom mínimo: ~100 frames por pixel (visão panorâmica de longas sequências)
        this.maxZoom = 80.0; // Zoom máximo: 80 pixels por frame (visão microscópica detalhada de frames)
        this.scrollLeftFrame = Number(opts.scrollLeftFrame) || 0; // Posição do scroll horizontal em frames
        this.scrollTop = Number(opts.scrollTop) || 0; // Scroll vertical das pistas em pixels
        this.playheadFrame = Number(opts.playheadFrame) || 0; // Posição atual do cursor de reprodução em frames

        this.selectedClipId = opts.selectedClipId ?? null; // ID do clipe comum selecionado
        this.selectedClipIds = new Set(Array.isArray(opts.selectedClipIds) ? opts.selectedClipIds : []); // IDs de múltiplos clipes selecionados
        this.activeTool = opts.activeTool || "select"; // Ferramenta ativa: "select" (V), "track-forward" (T), "track-backward" (Shift+T)
        this.selectedTrack = opts.selectedTrack !== undefined ? opts.selectedTrack : "V1"; // Track focada ativa
        this.selectedGap = null; // Gap selecionado: { trackId, startFrame, endFrame, durationFrames }
        this.snappingEnabled = opts.snappingEnabled !== undefined ? Boolean(opts.snappingEnabled) : true; // Encaixe magnético global ativo por padrão
        this.selectionFollowsPlayhead = this.loadSelectionFollowsPlayhead(); // Modo 'Seleção Acompanha a Agulha' (Toggle - ativo por padrão)
        this.autoTransformOverlay = this.loadAutoTransformOverlay(); // Modo 'Alças de Transformação Automáticas ao Selecionar' (Toggle - inativo por padrão)
        this.manualTransformClipId = null; // ID do clipe ativo em modo de transformação manual (ativado por Ctrl+clique no preview)

        this.width = Number(opts.width) || 1920; // Largura padrão da sequência (Fase 1)
        this.height = Number(opts.height) || 1080; // Altura padrão da sequência (Fase 1)
        this.previewZoom = opts.previewZoom || "fit"; // Zoom de visualização (Fase 1)
        this.previewPanX = Number(opts.previewPanX) || 0; // Posição horizontal de pan do preview
        this.previewPanY = Number(opts.previewPanY) || 0; // Posição vertical de pan do preview

        this.tracks = Array.isArray(opts.tracks) ? cloneSequenceTracks(opts.tracks) : defaultTracks(); // Lista dinâmica de pistas (ordem visual)
        this.trackHeightScale = Number(opts.trackHeightScale) || 1.0; // Fator de escala vertical das pistas (compacto ↔ alto)

        this.hoverPreviewEnabled = true;
        this.thumbnailMode = "continuous"; // "continuous" | "head" | "none"
        this.globalThumbnailsInterval = 1.0; // 1.0 para alta densidade, 2.0 para média densidade
        this.muteHiddenTracksPlayback = true;

        this.ghostTrack = Array.isArray(opts.ghostTrack) ? deepCloneSequenceValue(opts.ghostTrack, []) : []; // Lista de sugestões da IA (Ghost Clips)
        this.selectedGhostClipId = null; // ID da sugestão de IA ativa
        this.aiAnalysisRunning = false; // Flag de análise de IA em andamento

        this.avisos = Array.isArray(opts.avisos) ? deepCloneSequenceValue(opts.avisos, []) : []; // Acontecimentos da lista "Para conferir" (avisosSequencia.js)
        this.avisosVistos = deepCloneSequenceValue(opts.avisosVistos || {}, {}); // { chave do item: assinatura vista }
        this.markers = Array.isArray(opts.markers) ? deepCloneSequenceValue(opts.markers, []) : []; // Lista de marcadores na timeline [{ id, frame, label, color, comment }]
        this.hoveredMarkerId = null; // ID do marcador sobre o qual o mouse está iterando (para mostrar rótulo no hover)
        this.selectedMarkerIds = new Set(); // Conjunto de IDs de marcadores selecionados na timeline

        // Pontos de Entrada e Saída (IN / OUT / LOOP)
        this.inFrame = opts.inFrame !== undefined ? opts.inFrame : null; // Ponto IN marcado na timeline (em frames)
        this.outFrame = opts.outFrame !== undefined ? opts.outFrame : null; // Ponto OUT marcado na timeline (em frames)
        this.isLooping = Boolean(opts.isLooping); // Modo de reprodução em loop contínuo entre In e Out (ou timeline)
        this.isAdjustingInOut = false; // Flag dinâmica ativa durante arraste/ajuste das alças do IO
        this.showInOutRulerBadge = this.loadShowInOutRulerBadge(); // Opção permanente de visualização (padrão: false)

        // Manipulador de Fade ativo no hover ({ clipId, side: "in"|"out", type: "duration"|"curve" })
        this.hoveredFadeHandle = null;

        // Estado de Enquadramento da Sequência na Tela (Zoom to Fit / Toggle NLE)
        this._isFitted = false;
        this._preFitState = null;

        // Modo de Colisão e Movimentação na Mesma Pista (Task 3.5):
        // "clamp" (Bloqueio Físico rígido - Padrão), "overwrite" (Sobrescrita / Shift), "ripple" (Inserção Magnética / Ctrl)
        this._dragCollisionMode = this.loadDragCollisionMode();

        // Linha do Tempo Segue a Agulha (Playback Auto-Scroll):
        // Ativo por padrão (padrão NLE profissional). Modos: "page" (padrão NLE) ou "smooth" (suave/centralizado com ease)
        this.followPlayhead = this.loadFollowPlayhead();
        this.followPlayheadMode = this.loadFollowPlayheadMode();
        this.smoothScrollAnchor = this.loadSmoothScrollAnchor(); // Âncora de 30% a 70% (padrão 50%)

        // Transições de corte na timeline (Task 15: Áudio / Task 16: Vídeo):
        // [{ id, type, kind, track, cutFrame, clipAId, clipBId, durationFrames, duration_s, alignment, curve, tension }]
        this.transitions = Array.isArray(opts.transitions) ? deepCloneSequenceValue(opts.transitions, []) : [];
        this.selectedTransitionId = null;
        this.hoveredTransition = null;

        // Margens de Segurança & Overlays de Aspecto no Player (Task 24):
        const savedSafeMargins = this.loadSafeMarginsState();
        this.safeMarginsEnabled = opts.safeMarginsEnabled !== undefined ? Boolean(opts.safeMarginsEnabled) : savedSafeMargins.enabled;
        this.safeMarginsConfig = opts.safeMarginsConfig ? { ...DEFAULT_SAFE_MARGINS_CONFIG, ...opts.safeMarginsConfig } : savedSafeMargins.config;

        // Histórico próprio desta instância de sequência
        this.history = new TimelineHistory(this);

        if (this.isolated && Array.isArray(opts.cuts) && opts.cuts.length > 0) {
            this._setCuts(opts.cuts, { silent: true, preserveRevision: true });
        }
    }

    on(event, callback) {
        if (!event || typeof callback !== "function") return;
        if (!this._listeners[event]) this._listeners[event] = [];
        this._listeners[event].push(callback);
    }

    off(event, callback) {
        if (!event || !this._listeners[event]) return;
        this._listeners[event] = this._listeners[event].filter(cb => cb !== callback);
    }

    _isActiveSequence() {
        if (!this.isolated) return true;
        return typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER && SEQUENCE_MANAGER.getActiveSequence() === this;
    }

    _shouldEmitGlobal() {
        if (this.headless || this._suppressGlobalEmit) return false;
        if (!this.isolated) return true;
        return this._isActiveSequence();
    }

    _emit(event, data) {
        if (this._listeners && this._listeners[event]) {
            this._listeners[event].forEach(cb => {
                try {
                    cb(data);
                } catch (err) {
                    console.error(`[TimelineSequence:${this.id}] Erro no ouvinte "${event}":`, err);
                }
            });
        }
        if (this._shouldEmitGlobal() && typeof STATE !== "undefined" && STATE && typeof STATE.emit === "function") {
            STATE.emit(event, data);
        }
    }

    _getMediaCatalog() {
        if (this._mediaCatalog) return this._mediaCatalog;
        if (typeof STATE !== "undefined" && STATE) return STATE;
        return { allVideos: [], allPhotos: [], activeVideo: null, activePhoto: null };
    }

    _getCuts() {
        if (this.isolated) return this._cuts;
        return (typeof STATE !== "undefined" && STATE && STATE.activeTimelineCuts) || [];
    }

    _setCuts(val, options = {}) {
        const raw = Array.isArray(val) ? val : [];
        if (!this.isolated) {
            if (typeof STATE !== "undefined" && STATE) {
                STATE.activeTimelineCuts = raw;
            }
            return this._getCuts();
        }
        const normalized = (typeof STATE !== "undefined" && STATE && typeof STATE.normalizeCuts === "function")
            ? STATE.normalizeCuts(raw, this, this.fps || 24)
            : deepCloneSequenceValue(raw, []);
        this._cuts = normalized;
        if (!options.preserveRevision) {
            this.bumpRevision();
        }
        if (this._isActiveSequence() && typeof STATE !== "undefined" && STATE) {
            STATE._activeTimelineCuts = this._cuts;
        }
        if (!options.skipValidateTransitions && this.transitions && this.transitions.length > 0) {
            this.validateTransitions();
        }
        if (!options.silent) {
            this._emit("timelineCutsUpdated", this._cuts);
        }
        return this._cuts;
    }

    setCuts(val, options = {}) {
        return this._setCuts(val, options);
    }

    isGhostClone() {
        return this.kind === "ghost" || this.kind === "ai_clone";
    }

    getDbKind() {
        return this.isGhostClone() ? "ai_clone" : "sequence";
    }

    bumpRevision() {
        const wasDirty = Boolean(this.isDirty);
        this.revision = (Number(this.revision) || 1) + 1;
        this.updatedAt = new Date().toISOString();
        this.isDirty = true;
        if (!wasDirty) {
            this._emit("sequenceDirtyChanged", {
                sequenceId: this.id,
                dbId: this.dbId,
                isDirty: true,
                revision: this.revision,
            });
        }
        return this.revision;
    }

    /**
     * Marca a sequência como salva no banco.
     * `upToRevision`: revisão capturada ANTES do request assíncrono. Se o usuário editou
     * durante o save (revision > upToRevision), a aba continua suja e nada se perde no reload.
     */
    markSaved(dbId = undefined, { silent = false, upToRevision = null } = {}) {
        if (dbId !== undefined && dbId !== null && Number.isFinite(Number(dbId))) {
            this.dbId = Number(dbId);
        }
        const hasTarget = upToRevision !== null && upToRevision !== undefined && Number.isFinite(Number(upToRevision));
        const target = hasTarget ? Number(upToRevision) : this.revision;
        this.savedRevision = Math.min(target, this.revision);
        this.isDirty = this.revision > this.savedRevision;
        this.updatedAt = new Date().toISOString();
        if (!silent) {
            this._emit("sequenceDirtyChanged", {
                sequenceId: this.id,
                dbId: this.dbId,
                isDirty: this.isDirty,
                revision: this.revision,
            });
            if (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER && !this.headless && typeof STATE !== "undefined" && STATE && typeof STATE.emit === "function") {
                STATE.emit("sequencesListChanged", SEQUENCE_MANAGER.listSequences());
            }
        }
        return this;
    }

    buildUiStatePayload() {
        return {
            playheadFrame: this.playheadFrame || 0,
            zoom: this.zoom || 0.5,
            scrollLeftFrame: this.scrollLeftFrame || 0,
            scrollTop: this.scrollTop || 0,
            trackHeightScale: this.trackHeightScale || 1.0,
            inFrame: this.inFrame ?? null,
            outFrame: this.outFrame ?? null,
            previewZoom: this.previewZoom || "fit",
            previewPanX: this.previewPanX || 0,
            previewPanY: this.previewPanY || 0,
            activeTool: this.activeTool || "select",
            selectedTrack: this.selectedTrack || "V1",
            markers: deepCloneSequenceValue(this.markers, []),
            transitions: deepCloneSequenceValue(this.transitions, []),
            avisos: deepCloneSequenceValue(this.avisos, []),
            avisosVistos: deepCloneSequenceValue(this.avisosVistos, {}),
            ghostTrack: deepCloneSequenceValue(this.ghostTrack, []),
            clientKind: this.kind || "edit",
            author: this.author || "user",
            brief: this.brief ?? null,
        };
    }

    applyUiStatePayload(rawUiState, { silent = true } = {}) {
        if (!rawUiState) return this;
        let data = rawUiState;
        if (typeof rawUiState === "string") {
            try {
                data = JSON.parse(rawUiState);
            } catch (_) {
                return this;
            }
        }
        if (!data || typeof data !== "object") return this;
        const prevSuppress = this._suppressGlobalEmit;
        if (silent) this._suppressGlobalEmit = true;
        try {
            if (data.playheadFrame !== undefined && data.playheadFrame !== null) {
                this.playheadFrame = Math.max(0, Math.round(Number(data.playheadFrame) || 0));
            }
            if (data.zoom !== undefined && Number(data.zoom) > 0) {
                this.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, Number(data.zoom)));
            }
            if (data.scrollLeftFrame !== undefined) this.scrollLeftFrame = Math.max(0, Number(data.scrollLeftFrame) || 0);
            if (data.scrollTop !== undefined) this.scrollTop = Math.max(0, Number(data.scrollTop) || 0);
            if (data.trackHeightScale !== undefined && Number(data.trackHeightScale) > 0) {
                this.trackHeightScale = Number(data.trackHeightScale);
            }
            if (data.inFrame !== undefined) this.inFrame = data.inFrame;
            if (data.outFrame !== undefined) this.outFrame = data.outFrame;
            if (data.previewZoom !== undefined) this.previewZoom = data.previewZoom;
            if (data.previewPanX !== undefined) this.previewPanX = Number(data.previewPanX) || 0;
            if (data.previewPanY !== undefined) this.previewPanY = Number(data.previewPanY) || 0;
            if (data.activeTool) this.activeTool = String(data.activeTool);
            if (data.selectedTrack !== undefined) this.selectedTrack = data.selectedTrack;
            if (Array.isArray(data.markers)) this.markers = deepCloneSequenceValue(data.markers, []);
            if (Array.isArray(data.transitions)) this.transitions = deepCloneSequenceValue(data.transitions, []);
            if (Array.isArray(data.avisos)) this.avisos = deepCloneSequenceValue(data.avisos, []);
            if (data.avisosVistos && typeof data.avisosVistos === "object") this.avisosVistos = deepCloneSequenceValue(data.avisosVistos, {});
            if (Array.isArray(data.ghostTrack)) this.ghostTrack = deepCloneSequenceValue(data.ghostTrack, []);
            if (data.author) this.author = String(data.author);
            if (data.brief !== undefined) this.brief = data.brief;
        } finally {
            this._suppressGlobalEmit = prevSuppress;
        }
        return this;
    }

    copySelectedClips(options = {}) {
        if (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER) {
            return SEQUENCE_MANAGER.copyClips(this.id, options);
        }
        return { count: 0, clips: [] };
    }

    cutSelectedClips(options = {}) {
        if (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER) {
            return SEQUENCE_MANAGER.cutClips(this.id, options);
        }
        return { count: 0, clips: [] };
    }

    pasteClipsAtPlayhead(options = {}) {
        if (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER) {
            return SEQUENCE_MANAGER.pasteClips(this.id, options);
        }
        return [];
    }

    toSnapshot({ includeHistory = true } = {}) {
        const snap = {
            id: this.id,
            name: this.name,
            kind: this.kind,
            dbId: this.dbId,
            parentTimelineDbId: this.parentTimelineDbId,
            description: this.description,
            tabOrder: this.tabOrder,
            baseSequenceId: this.baseSequenceId,
            baseRevision: this.baseRevision,
            revision: this.revision,
            savedRevision: this.savedRevision,
            isDirty: this.isDirty,
            dbUpdatedAt: this.dbUpdatedAt,
            author: this.author,
            brief: this.brief,
            createdAt: this.createdAt,
            updatedAt: this.updatedAt,
            fps: this.fps,
            width: this.width,
            height: this.height,
            tracks: deepCloneSequenceValue(this.tracks, defaultTracks()),
            cuts: deepCloneSequenceValue(this._getCuts(), []),
            transitions: deepCloneSequenceValue(this.transitions, []),
            avisos: deepCloneSequenceValue(this.avisos, []),
            avisosVistos: deepCloneSequenceValue(this.avisosVistos, {}),
            markers: deepCloneSequenceValue(this.markers, []),
            ghostTrack: deepCloneSequenceValue(this.ghostTrack, []),
            inFrame: this.inFrame,
            outFrame: this.outFrame,
            playheadFrame: this.playheadFrame,
            zoom: this.zoom,
            scrollLeftFrame: this.scrollLeftFrame,
            scrollTop: this.scrollTop,
            trackHeightScale: this.trackHeightScale,
            previewZoom: this.previewZoom,
            previewPanX: this.previewPanX,
            previewPanY: this.previewPanY,
            safeMarginsEnabled: this.safeMarginsEnabled,
            safeMarginsConfig: deepCloneSequenceValue(this.safeMarginsConfig, { ...DEFAULT_SAFE_MARGINS_CONFIG }),
            selectedClipId: this.selectedClipId,
            selectedClipIds: Array.from(this.selectedClipIds || []),
            activeTool: this.activeTool,
            selectedTrack: this.selectedTrack
        };
        if (includeHistory && this.history) {
            snap.history = {
                undoStack: deepCloneSequenceValue(this.history.undoStack, []),
                redoStack: deepCloneSequenceValue(this.history.redoStack, [])
            };
        }
        return snap;
    }

    loadSnapshot(snap, { silent = false } = {}) {
        if (!snap || typeof snap !== "object") return this;
        const prevSuppress = this._suppressGlobalEmit;
        if (silent) this._suppressGlobalEmit = true;
        try {
            if (snap.name !== undefined) this.name = String(snap.name);
            if (snap.kind !== undefined) this.kind = String(snap.kind);
            if (snap.dbId !== undefined) this.dbId = snap.dbId !== null ? Number(snap.dbId) : null;
            if (snap.parentTimelineDbId !== undefined) this.parentTimelineDbId = snap.parentTimelineDbId !== null ? Number(snap.parentTimelineDbId) : null;
            if (snap.description !== undefined) this.description = String(snap.description || "");
            if (snap.tabOrder !== undefined && Number.isFinite(Number(snap.tabOrder))) this.tabOrder = Number(snap.tabOrder);
            if (snap.baseSequenceId !== undefined) this.baseSequenceId = snap.baseSequenceId;
            if (snap.baseRevision !== undefined) this.baseRevision = snap.baseRevision;
            if (snap.revision !== undefined) this.revision = Number(snap.revision) || 1;
            if (snap.savedRevision !== undefined) this.savedRevision = Number(snap.savedRevision) || this.revision;
            if (snap.isDirty !== undefined) this.isDirty = Boolean(snap.isDirty);
            if (snap.dbUpdatedAt !== undefined) this.dbUpdatedAt = snap.dbUpdatedAt || null;
            if (snap.author !== undefined) this.author = snap.author;
            if (snap.brief !== undefined) this.brief = snap.brief;
            if (snap.fps !== undefined && snap.fps !== null) this.fps = Number(snap.fps) || 24;
            if (snap.width !== undefined && snap.width !== null) this.width = Number(snap.width) || 1920;
            if (snap.height !== undefined && snap.height !== null) this.height = Number(snap.height) || 1080;
            if (Array.isArray(snap.tracks)) this.tracks = cloneSequenceTracks(snap.tracks);
            this.transitions = Array.isArray(snap.transitions) ? deepCloneSequenceValue(snap.transitions, []) : [];
            this.avisos = Array.isArray(snap.avisos) ? deepCloneSequenceValue(snap.avisos, []) : [];
            this.avisosVistos = deepCloneSequenceValue(snap.avisosVistos || {}, {});
            this.markers = Array.isArray(snap.markers) ? deepCloneSequenceValue(snap.markers, []) : [];
            this.ghostTrack = Array.isArray(snap.ghostTrack) ? deepCloneSequenceValue(snap.ghostTrack, []) : [];
            if (snap.inFrame !== undefined) this.inFrame = snap.inFrame;
            if (snap.outFrame !== undefined) this.outFrame = snap.outFrame;
            if (snap.playheadFrame !== undefined && snap.playheadFrame !== null) this.playheadFrame = Number(snap.playheadFrame) || 0;
            if (snap.zoom !== undefined) this.zoom = Number(snap.zoom) || 0.5;
            if (snap.scrollLeftFrame !== undefined) this.scrollLeftFrame = Number(snap.scrollLeftFrame) || 0;
            if (snap.scrollTop !== undefined) this.scrollTop = Number(snap.scrollTop) || 0;
            if (snap.trackHeightScale !== undefined) this.trackHeightScale = Number(snap.trackHeightScale) || 1.0;
            if (snap.previewZoom !== undefined) this.previewZoom = snap.previewZoom;
            if (snap.previewPanX !== undefined) this.previewPanX = Number(snap.previewPanX) || 0;
            if (snap.previewPanY !== undefined) this.previewPanY = Number(snap.previewPanY) || 0;
            if (snap.safeMarginsEnabled !== undefined) this.safeMarginsEnabled = Boolean(snap.safeMarginsEnabled);
            if (snap.safeMarginsConfig) this.safeMarginsConfig = { ...DEFAULT_SAFE_MARGINS_CONFIG, ...snap.safeMarginsConfig };
            if (snap.selectedClipId !== undefined) this.selectedClipId = snap.selectedClipId;
            if (Array.isArray(snap.selectedClipIds)) this.selectedClipIds = new Set(snap.selectedClipIds);
            if (snap.activeTool) this.activeTool = snap.activeTool;
            if (snap.selectedTrack !== undefined) this.selectedTrack = snap.selectedTrack;

            this._setCuts(Array.isArray(snap.cuts) ? snap.cuts : [], { silent, skipValidateTransitions: true, preserveRevision: true });
            if (snap.history && this.history) {
                this.history.undoStack = deepCloneSequenceValue(snap.history.undoStack || [], []);
                this.history.redoStack = deepCloneSequenceValue(snap.history.redoStack || [], []);
                this.history.pending = null;
                if (!silent) this.history._notify();
            }
        } finally {
            this._suppressGlobalEmit = prevSuppress;
        }
        return this;
    }

    clone(options = {}) {
        const opts = (options && typeof options === "object") ? options : {};
        const snap = this.toSnapshot({ includeHistory: Boolean(opts.cloneHistory) });
        const targetKind = opts.kind || "ghost";
        const isGhostLike = targetKind === "ghost" || targetKind === "ai_clone";
        const cloned = new TimelineSequenceState({
            ...snap,
            id: opts.id || `${this.id}_clone_${++_seqInstanceCounter}`,
            name: opts.name || `${this.name} (Clone)`,
            kind: targetKind,
            dbId: opts.dbId !== undefined ? opts.dbId : null,
            parentTimelineDbId: opts.parentTimelineDbId !== undefined
                ? opts.parentTimelineDbId
                : (isGhostLike ? this.dbId : null),
            baseSequenceId: this.id,
            baseRevision: this.revision,
            revision: 1,
            savedRevision: 1,
            isDirty: opts.isDirty !== undefined ? Boolean(opts.isDirty) : false,
            author: opts.author || (isGhostLike ? "ai" : "user"),
            brief: opts.brief ?? null,
            headless: opts.headless !== undefined ? Boolean(opts.headless) : this.headless,
            isolated: true,
            mediaCatalog: opts.mediaCatalog || this._mediaCatalog
        });
        if (opts.cloneHistory && snap.history) {
            cloned.history.undoStack = deepCloneSequenceValue(snap.history.undoStack, []);
            cloned.history.redoStack = deepCloneSequenceValue(snap.history.redoStack, []);
        }
        return cloned;
    }

    diffAgainst(baseSequenceOrSnapshot) {
        const base = (baseSequenceOrSnapshot && typeof baseSequenceOrSnapshot.toSnapshot === "function")
            ? baseSequenceOrSnapshot.toSnapshot({ includeHistory: false })
            : (baseSequenceOrSnapshot || {});
        const baseCuts = Array.isArray(base.cuts) ? base.cuts : [];
        const curCuts = this._getCuts() || [];
        const baseById = new Map(baseCuts.map(c => [String(c.id), c]));
        const curById = new Map(curCuts.map(c => [String(c.id), c]));

        const added = [];
        const removed = [];
        const modified = [];
        const compareKeys = [
            "track", "timelineStartFrame", "inFrame", "outFrame",
            "speed", "reverse", "disabled", "colorLabel", "text", "subtext", "effects"
        ];

        for (const [id, cur] of curById.entries()) {
            const prev = baseById.get(id);
            if (!prev) {
                added.push(deepCloneSequenceValue(cur, cur));
                continue;
            }
            const changedFields = [];
            for (const k of compareKeys) {
                if (JSON.stringify(prev[k] ?? null) !== JSON.stringify(cur[k] ?? null)) {
                    changedFields.push(k);
                }
            }
            if (changedFields.length > 0) {
                modified.push({
                    id,
                    fields: changedFields,
                    before: deepCloneSequenceValue(prev, prev),
                    after: deepCloneSequenceValue(cur, cur)
                });
            }
        }
        for (const [id, prev] of baseById.entries()) {
            if (!curById.has(id)) {
                removed.push(deepCloneSequenceValue(prev, prev));
            }
        }

        const baseTrackIds = new Set((base.tracks || []).map(t => t.id));
        const curTrackIds = new Set((this.tracks || []).map(t => t.id));
        const tracksAdded = (this.tracks || []).filter(t => !baseTrackIds.has(t.id)).map(t => t.id);
        const tracksRemoved = (base.tracks || []).filter(t => !curTrackIds.has(t.id)).map(t => t.id);
        const transitionsChanged = JSON.stringify(base.transitions || []) !== JSON.stringify(this.transitions || []);
        const markersChanged = JSON.stringify(base.markers || []) !== JSON.stringify(this.markers || []);

        return {
            baseId: base.id || null,
            baseRevision: base.revision ?? null,
            targetId: this.id,
            targetRevision: this.revision,
            added,
            removed,
            modified,
            tracksAdded,
            tracksRemoved,
            transitionsChanged,
            markersChanged,
            summary: {
                added: added.length,
                removed: removed.length,
                modified: modified.length,
                hasChanges: added.length > 0 || removed.length > 0 || modified.length > 0 ||
                    tracksAdded.length > 0 || tracksRemoved.length > 0 || transitionsChanged || markersChanged
            }
        };
    }

    /** Carrega o estado das Margens de Segurança e Máscaras de Proporção do localStorage. */
    loadSafeMarginsState() {
        const fallback = {
            enabled: false,
            config: { ...DEFAULT_SAFE_MARGINS_CONFIG }
        };
        if (this.headless) return fallback;
        try {
            if (typeof localStorage !== "undefined") {
                const raw = localStorage.getItem(SAFE_MARGINS_STORAGE_KEY);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (parsed && typeof parsed === "object") {
                        const enabled = Boolean(parsed.enabled);
                        const cfg = { ...DEFAULT_SAFE_MARGINS_CONFIG, ...(parsed.config || {}) };
                        if (!SAFE_MARGINS_ASPECT_PRESETS[cfg.aspectMask]) {
                            cfg.aspectMask = "none";
                        }
                        return { enabled, config: cfg };
                    }
                }
            }
        } catch (_) {}
        return fallback;
    }

    /** Salva o estado das Margens de Segurança e Máscaras de Proporção no localStorage. */
    _saveSafeMarginsState() {
        if (this.headless) return;
        try {
            if (typeof localStorage !== "undefined") {
                localStorage.setItem(SAFE_MARGINS_STORAGE_KEY, JSON.stringify({
                    enabled: Boolean(this.safeMarginsEnabled),
                    config: { ...this.safeMarginsConfig }
                }));
            }
        } catch (_) {}
    }

    /** Retorna snapshot imutável do estado atual de Safe Margins. */
    getSafeMarginsState() {
        return {
            enabled: Boolean(this.safeMarginsEnabled),
            config: { ...DEFAULT_SAFE_MARGINS_CONFIG, ...(this.safeMarginsConfig || {}) }
        };
    }

    /** Alterna ou define a visibilidade do overlay de Margens de Segurança no Program Player. */
    toggleSafeMargins(forceState = null) {
        this.safeMarginsEnabled = (forceState !== null && forceState !== undefined)
            ? Boolean(forceState)
            : !this.safeMarginsEnabled;
        this._saveSafeMarginsState();
        const payload = this.getSafeMarginsState();
        this._emit("safeMarginsChanged", payload);
        return this.safeMarginsEnabled;
    }

    /** Define a máscara de proporção de aspecto ("none", "16:9", "9:16", "1:1", "2.39:1", "4:5", "4:3"). */
    setSafeMarginsAspectMask(aspectMask, options = {}) {
        const key = SAFE_MARGINS_ASPECT_PRESETS[aspectMask] ? aspectMask : "none";
        this.safeMarginsConfig = {
            ...DEFAULT_SAFE_MARGINS_CONFIG,
            ...(this.safeMarginsConfig || {}),
            aspectMask: key
        };
        if (key !== "none" && !options.keepDisabled && !this.safeMarginsEnabled) {
            this.safeMarginsEnabled = true;
        }
        this._saveSafeMarginsState();
        const payload = this.getSafeMarginsState();
        this._emit("safeMarginsChanged", payload);
        return payload;
    }

    /** Alterna ciclicamente entre as máscaras de proporção de aspecto disponíveis. */
    cycleSafeMarginsAspectMask(direction = 1) {
        const current = (this.safeMarginsConfig && this.safeMarginsConfig.aspectMask) || "none";
        const idx = SAFE_MARGINS_ASPECT_ORDER.indexOf(current);
        const step = direction >= 0 ? 1 : -1;
        const nextIdx = (idx === -1)
            ? 1
            : (idx + step + SAFE_MARGINS_ASPECT_ORDER.length) % SAFE_MARGINS_ASPECT_ORDER.length;
        const nextKey = SAFE_MARGINS_ASPECT_ORDER[nextIdx];
        return this.setSafeMarginsAspectMask(nextKey);
    }

    /** Atualiza parcialmente as configurações de guias (actionSafe, titleSafe, centerCross, ruleOfThirds, aspectMask, maskOpacity, relativeToMask). */
    setSafeMarginsConfig(partial = {}) {
        if (!partial || typeof partial !== "object") return this.getSafeMarginsState();
        const next = {
            ...DEFAULT_SAFE_MARGINS_CONFIG,
            ...(this.safeMarginsConfig || {}),
            ...partial
        };
        if (!SAFE_MARGINS_ASPECT_PRESETS[next.aspectMask]) {
            next.aspectMask = "none";
        }
        next.actionSafe = Boolean(next.actionSafe);
        next.titleSafe = Boolean(next.titleSafe);
        next.centerCross = Boolean(next.centerCross);
        next.ruleOfThirds = Boolean(next.ruleOfThirds);
        next.relativeToMask = Boolean(next.relativeToMask);
        if (next.maskOpacity !== undefined) {
            const op = Number(next.maskOpacity);
            next.maskOpacity = Number.isFinite(op) ? Math.max(0.1, Math.min(0.95, op)) : 0.65;
        }
        this.safeMarginsConfig = next;
        this._saveSafeMarginsState();
        const payload = this.getSafeMarginsState();
        this._emit("safeMarginsChanged", payload);
        return payload;
    }

    /** Calcula a geometria de Safe Margins e Aspect Mask para as dimensões atuais da sequência (ou dimensões fornecidas). */
    getSafeMarginsGeometry(width = this.width, height = this.height, overrideConfig = null) {
        const cfg = overrideConfig
            ? { ...this.safeMarginsConfig, ...overrideConfig }
            : this.safeMarginsConfig;
        return computeSafeMarginsGeometry(width || this.width || 1920, height || this.height || 1080, cfg);
    }

    /** Carrega a preferência de 'Timeline Segue a Agulha' do localStorage (default: true). */
    loadFollowPlayhead() {
        if (this.headless) return true;
        try {
            if (typeof localStorage !== "undefined") {
                const saved = localStorage.getItem("capiau_timeline_follow_playhead");
                if (saved !== null) return saved === "true";
            }
        } catch (_) {}
        return true;
    }

    /** Carrega o modo de rolagem da timeline do localStorage (default: 'page'). */
    loadFollowPlayheadMode() {
        if (this.headless) return "page";
        try {
            if (typeof localStorage !== "undefined") {
                const saved = localStorage.getItem("capiau_timeline_follow_playhead_mode");
                if (saved && ["page", "smooth"].includes(saved)) return saved;
            }
        } catch (_) {}
        return "page";
    }

    /** Carrega o percentual de âncora da agulha para o modo suave (default: 0.5 [50%]). */
    loadSmoothScrollAnchor() {
        if (this.headless) return 0.5;
        try {
            if (typeof localStorage !== "undefined") {
                const saved = localStorage.getItem("capiau_timeline_smooth_anchor");
                if (saved !== null) {
                    const num = parseFloat(saved);
                    if (Number.isFinite(num)) {
                        return Math.max(0.3, Math.min(0.7, num));
                    }
                }
            }
        } catch (_) {}
        return 0.5;
    }

    /** Alterna ou define a rolagem automática acompanhando a agulha. */
    toggleFollowPlayhead(enabled) {
        this.followPlayhead = (enabled !== undefined) ? !!enabled : !this.followPlayhead;
        if (!this.headless) {
            try {
                if (typeof localStorage !== "undefined") {
                    localStorage.setItem("capiau_timeline_follow_playhead", String(this.followPlayhead));
                }
            } catch (_) {}
        }
        this._emit("timelineFollowPlayheadChanged", this.followPlayhead);
        return this.followPlayhead;
    }

    /** Define o modo de rolagem da timeline ('page' ou 'smooth'). */
    setFollowPlayheadMode(mode) {
        if (!["page", "smooth"].includes(mode)) return;
        this.followPlayheadMode = mode;
        if (!this.headless) {
            try {
                if (typeof localStorage !== "undefined") {
                    localStorage.setItem("capiau_timeline_follow_playhead_mode", mode);
                }
            } catch (_) {}
        }
        this._emit("timelineFollowPlayheadModeChanged", mode);
    }

    /** Define a posição de ancoragem (0.3 a 0.7) da agulha no modo suave. */
    setSmoothScrollAnchor(fraction) {
        const num = typeof fraction === "number" ? fraction : parseFloat(fraction);
        if (!Number.isFinite(num)) return;
        this.smoothScrollAnchor = Math.max(0.3, Math.min(0.7, num));
        if (!this.headless) {
            try {
                if (typeof localStorage !== "undefined") {
                    localStorage.setItem("capiau_timeline_smooth_anchor", String(this.smoothScrollAnchor));
                }
            } catch (_) {}
        }
        this._emit("timelineSmoothAnchorChanged", this.smoothScrollAnchor);
    }

    /** Carrega a preferência de modo de colisão do localStorage (default: 'clamp'). */
    loadDragCollisionMode() {
        if (this.headless) return "clamp";
        try {
            if (typeof localStorage !== "undefined") {
                const saved = localStorage.getItem("capiau_collision_mode_v1");
                if (saved && ["clamp", "overwrite", "ripple"].includes(saved)) {
                    return saved;
                }
            }
        } catch (_) {}
        return "clamp";
    }

    /** Modo de colisão ativo. */
    get dragCollisionMode() {
        return this._dragCollisionMode || "clamp";
    }

    /** Define e persiste o modo de colisão de pistas. */
    setDragCollisionMode(mode) {
        if (!["clamp", "overwrite", "ripple"].includes(mode)) return;
        this._dragCollisionMode = mode;
        if (!this.headless) {
            try {
                if (typeof localStorage !== "undefined") {
                    localStorage.setItem("capiau_collision_mode_v1", mode);
                }
            } catch (_) {}
        }
        this._emit("timelineCollisionModeChanged", mode);
    }

    /** Carrega a preferência de 'Alças de Transformação Automáticas ao Selecionar' do localStorage (default: false). */
    loadAutoTransformOverlay() {
        if (this.headless) return false;
        try {
            if (typeof localStorage !== "undefined") {
                const saved = localStorage.getItem("capiau_auto_transform_overlay");
                if (saved !== null) return saved === "true";
            }
        } catch (_) {}
        return false;
    }

    /** Alterna ou define a exibição automática das alças de transformação ao selecionar clipe na timeline. */
    toggleAutoTransformOverlay(enabled) {
        this.autoTransformOverlay = (enabled !== undefined) ? !!enabled : !this.autoTransformOverlay;
        if (!this.headless) {
            try {
                if (typeof localStorage !== "undefined") {
                    localStorage.setItem("capiau_auto_transform_overlay", String(this.autoTransformOverlay));
                }
            } catch (_) {}
        }
        this._emit("timelineAutoTransformOverlayChanged", this.autoTransformOverlay);
        return this.autoTransformOverlay;
    }

    /** Define o ID do clipe ativo em modo de transformação manual no preview. */
    setManualTransformClipId(clipId) {
        this.manualTransformClipId = clipId ? String(clipId) : null;
        this._emit("manualTransformClipIdChanged", this.manualTransformClipId);
    }

    /** Atalho reativo para a lista ativa de cortes desta sequência. */
    get cuts() {
        return this._getCuts();
    }

    set cuts(val) {
        this._setCuts(val);
    }

    // ── PONTOS DE ENTRADA E SAÍDA (IN / OUT / LOOP) ───────────────────────

    /**
     * Define o ponto IN na timeline.
     * @param {number} [frame=this.playheadFrame] Frame absoluto.
     */
    setInPoint(frame = this.playheadFrame) {
        const f = Math.max(0, Math.round(Number(frame) || 0));
        this.inFrame = f;
        if (this.outFrame !== null && this.outFrame <= this.inFrame) {
            this.outFrame = null;
        }
        this._emit("timelineInOutChanged", { inFrame: this.inFrame, outFrame: this.outFrame });
        return this.inFrame;
    }

    /**
     * Define o ponto OUT na timeline.
     * @param {number} [frame=this.playheadFrame] Frame absoluto.
     */
    setOutPoint(frame = this.playheadFrame) {
        const f = Math.max(0, Math.round(Number(frame) || 0));
        this.outFrame = f;
        if (this.inFrame !== null && this.inFrame >= this.outFrame) {
            this.inFrame = null;
        }
        this._emit("timelineInOutChanged", { inFrame: this.inFrame, outFrame: this.outFrame });
        return this.outFrame;
    }

    /** Limpa o ponto IN. */
    clearInPoint() {
        if (this.inFrame !== null) {
            this.inFrame = null;
            this._emit("timelineInOutChanged", { inFrame: this.inFrame, outFrame: this.outFrame });
        }
    }

    /** Limpa o ponto OUT. */
    clearOutPoint() {
        if (this.outFrame !== null) {
            this.outFrame = null;
            this._emit("timelineInOutChanged", { inFrame: this.inFrame, outFrame: this.outFrame });
        }
    }

    /** Limpa ambos os pontos IN e OUT. */
    clearInOut() {
        if (this.inFrame !== null || this.outFrame !== null) {
            this.inFrame = null;
            this.outFrame = null;
            this._emit("timelineInOutChanged", { inFrame: this.inFrame, outFrame: this.outFrame });
        }
    }

    /**
     * Marca pontos IN e OUT em torno do clipe selecionado ou sob o playhead.
     * @param {string} [clipId=null] ID do clipe (opcional).
     */
    markClip(clipId = null) {
        const cuts = this._getCuts() || [];
        let targetCut = null;
        if (clipId) {
            targetCut = cuts.find(c => c.id === clipId);
        } else if (this.selectedClipId) {
            targetCut = cuts.find(c => c.id === this.selectedClipId);
        } else {
            const targetTrack = this.selectedTrack || "V1";
            targetCut = cuts.find(c => c.track === targetTrack && this.playheadFrame >= c.timelineStartFrame && this.playheadFrame <= c.timelineStartFrame + (c.outFrame - c.inFrame));
            if (!targetCut) {
                targetCut = cuts.find(c => this.playheadFrame >= c.timelineStartFrame && this.playheadFrame <= c.timelineStartFrame + (c.outFrame - c.inFrame));
            }
        }

        if (targetCut) {
            const start = targetCut.timelineStartFrame;
            const end = targetCut.timelineStartFrame + (targetCut.outFrame - targetCut.inFrame);
            this.inFrame = start;
            this.outFrame = end;
            this._emit("timelineInOutChanged", { inFrame: this.inFrame, outFrame: this.outFrame });
            return true;
        }
        return false;
    }

    /**
     * Alterna ou define o estado de reprodução em loop.
     * @param {boolean} [forceState=null]
     */
    toggleLoop(forceState = null) {
        this.isLooping = (forceState !== null) ? Boolean(forceState) : !this.isLooping;
        this._emit("timelineLoopChanged", this.isLooping);
        return this.isLooping;
    }

    /** Retorna true se houver ponto IN ou OUT definido. */
    hasInOut() {
        return this.inFrame !== null || this.outFrame !== null;
    }

    /**
     * Retorna os frames efetivos de início e fim da região de trabalho.
     * Se ambos null, retorna [0, maxDuration].
     */
    getEffectiveInOutFrames() {
        const cuts = this._getCuts() || [];
        const maxDuration = cuts.reduce((max, c) => Math.max(max, (c.timelineStartFrame || 0) + ((c.outFrame || 0) - (c.inFrame || 0))), 0);
        const start = (this.inFrame !== null) ? this.inFrame : 0;
        const end = (this.outFrame !== null) ? this.outFrame : maxDuration;
        return { startFrame: start, endFrame: Math.max(start, end), durationFrames: Math.max(0, end - start) };
    }

    /** Move a agulha para o ponto IN (ou 0). */
    seekToIn() {
        const target = (this.inFrame !== null) ? this.inFrame : 0;
        this.setPlayheadFrame(target);
        if (typeof window !== "undefined" && window.timelineInteraction && typeof window.timelineInteraction.ensureFrameVisible === "function") {
            window.timelineInteraction.ensureFrameVisible(target);
        }
        return target;
    }

    /** Move a agulha para o ponto OUT (ou duração máxima). */
    seekToOut() {
        const cuts = this._getCuts() || [];
        const maxDuration = cuts.reduce((max, c) => Math.max(max, (c.timelineStartFrame || 0) + ((c.outFrame || 0) - (c.inFrame || 0))), 0);
        const target = (this.outFrame !== null) ? this.outFrame : maxDuration;
        this.setPlayheadFrame(target);
        if (typeof window !== "undefined" && window.timelineInteraction && typeof window.timelineInteraction.ensureFrameVisible === "function") {
            window.timelineInteraction.ensureFrameVisible(target);
        }
        return target;
    }

    /**
     * Lift Delete no intervalo IN-OUT:
     * Remove o conteúdo das pistas destravadas dentro do intervalo [inFrame, outFrame],
     * deixando o espaço vazio (gap).
     * @param {number} [inF=this.inFrame] Frame inicial do intervalo.
     * @param {number} [outF=this.outFrame] Frame final do intervalo.
     * @returns {boolean} True se a operação foi realizada com sucesso.
     */
    liftRange(inF = this.inFrame, outF = this.outFrame) {
        const range = this.getEffectiveInOutFrames();
        const startF = (inF !== null && inF !== undefined) ? inF : range.startFrame;
        const endF = (outF !== null && outF !== undefined) ? outF : range.endFrame;

        if (startF >= endF) return false;

        const cuts = this._getCuts() || [];
        if (cuts.length === 0) return false;

        const activeTrackIds = this.tracks
            .filter(t => t.kind !== "ai" && !t.locked)
            .map(t => t.id);

        let modified = false;

        this.history.record(() => {
            const newCuts = [];

            for (const cut of cuts) {
                if (!activeTrackIds.includes(cut.track)) {
                    newCuts.push(cut);
                    continue;
                }

                const cStart = cut.timelineStartFrame !== undefined ? cut.timelineStartFrame : Math.round((cut.timeline_start || 0) * this.fps);
                const cIn = cut.inFrame !== undefined ? cut.inFrame : Math.round((cut.in || 0) * this.fps);
                const cOut = cut.outFrame !== undefined ? cut.outFrame : Math.round((cut.out || 0) * this.fps);
                const cDur = cOut - cIn;
                const cEnd = cStart + cDur;

                // 1. Clipe totalmente fora do intervalo: mantém intacto
                if (cEnd <= startF || cStart >= endF) {
                    newCuts.push(cut);
                    continue;
                }

                modified = true;

                // 2. Clipe totalmente contido dentro do intervalo: é removido completamente
                if (cStart >= startF && cEnd <= endF) {
                    continue;
                }

                // 3. Clipe atravessa todo o intervalo (começa antes e termina depois): divide em 2 partes
                if (cStart < startF && cEnd > endF) {
                    const leftDur = startF - cStart;
                    const leftCut = {
                        ...JSON.parse(JSON.stringify(cut)),
                        id: `cut_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
                        timelineStartFrame: cStart,
                        timeline_start: cStart / this.fps,
                        ...this.fatiaDoClipe(cut, 0, leftDur)
                    };
                    newCuts.push(leftCut);

                    const rightOffset = endF - cStart;
                    const rightDur = cEnd - endF;
                    const rightCut = {
                        ...JSON.parse(JSON.stringify(cut)),
                        id: `cut_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
                        timelineStartFrame: endF,
                        timeline_start: endF / this.fps,
                        ...this.fatiaDoClipe(cut, rightOffset, rightDur)
                    };
                    this._deslocarFaixasAudio(rightCut, -(rightOffset / (this.fps || 24)));
                    newCuts.push(rightCut);
                    continue;
                }

                // 4. Clipe começa antes do In e termina dentro do intervalo: apara a cauda
                if (cStart < startF && cEnd <= endF) {
                    const newDur = startF - cStart;
                    const trimmedCut = {
                        ...cut,
                        ...this.fatiaDoClipe(cut, 0, newDur)
                    };
                    newCuts.push(trimmedCut);
                    continue;
                }

                // 5. Clipe começa dentro do intervalo e termina depois do Out: apara a cabeça
                if (cStart >= startF && cEnd > endF) {
                    const cutOffset = endF - cStart;
                    const newDur = cEnd - endF;
                    const trimmedCut = {
                        ...JSON.parse(JSON.stringify(cut)),
                        timelineStartFrame: endF,
                        timeline_start: endF / this.fps,
                        ...this.fatiaDoClipe(cut, cutOffset, newDur)
                    };
                    this._deslocarFaixasAudio(trimmedCut, -(cutOffset / (this.fps || 24)));
                    newCuts.push(trimmedCut);
                    continue;
                }
            }

            if (modified) {
                this.clearClipSelection();
                this._setCuts(newCuts);
            }
        });

        return modified;
    }

    /**
     * Extract (Ripple Delete) no intervalo IN-OUT:
     * Remove o conteúdo das pistas destravadas dentro de [inFrame, outFrame]
     * e fecha o espaço puxando todos os clipes à direita para a esquerda pela duração do intervalo.
     * @param {number} [inF=this.inFrame] Frame inicial do intervalo.
     * @param {number} [outF=this.outFrame] Frame final do intervalo.
     * @returns {boolean} True se a operação foi realizada com sucesso.
     */
    extractRange(inF = this.inFrame, outF = this.outFrame) {
        const range = this.getEffectiveInOutFrames();
        const startF = (inF !== null && inF !== undefined) ? inF : range.startFrame;
        const endF = (outF !== null && outF !== undefined) ? outF : range.endFrame;

        if (startF >= endF) return false;

        const cuts = this._getCuts() || [];
        if (cuts.length === 0) return false;

        const durationFrames = endF - startF;
        const activeTrackIds = this.tracks
            .filter(t => t.kind !== "ai" && !t.locked)
            .map(t => t.id);
        const syncTrackIds = this.getSyncLockedTrackIds();

        let modified = false;

        this.history.record(() => {
            const intermediateCuts = [];
            const pistasMexidas = [];

            for (const cut of cuts) {
                if (!activeTrackIds.includes(cut.track)) {
                    intermediateCuts.push(cut);
                    continue;
                }

                const cStart = cut.timelineStartFrame !== undefined ? cut.timelineStartFrame : Math.round((cut.timeline_start || 0) * this.fps);
                const cIn = cut.inFrame !== undefined ? cut.inFrame : Math.round((cut.in || 0) * this.fps);
                const cOut = cut.outFrame !== undefined ? cut.outFrame : Math.round((cut.out || 0) * this.fps);
                const cDur = cOut - cIn;
                const cEnd = cStart + cDur;

                if (cEnd <= startF || cStart >= endF) {
                    intermediateCuts.push(cut);
                    continue;
                }

                modified = true;
                if (!pistasMexidas.includes(cut.track)) pistasMexidas.push(cut.track);

                if (cStart >= startF && cEnd <= endF) {
                    continue;
                }

                if (cStart < startF && cEnd > endF) {
                    const leftDur = startF - cStart;
                    const leftCut = {
                        ...JSON.parse(JSON.stringify(cut)),
                        id: `cut_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
                        timelineStartFrame: cStart,
                        timeline_start: cStart / this.fps,
                        ...this.fatiaDoClipe(cut, 0, leftDur)
                    };
                    intermediateCuts.push(leftCut);

                    const rightOffset = endF - cStart;
                    const rightDur = cEnd - endF;
                    const rightCut = {
                        ...JSON.parse(JSON.stringify(cut)),
                        id: `cut_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
                        timelineStartFrame: endF,
                        timeline_start: endF / this.fps,
                        ...this.fatiaDoClipe(cut, rightOffset, rightDur)
                    };
                    this._deslocarFaixasAudio(rightCut, -(rightOffset / (this.fps || 24)));
                    intermediateCuts.push(rightCut);
                    continue;
                }

                if (cStart < startF && cEnd <= endF) {
                    const newDur = startF - cStart;
                    const trimmedCut = {
                        ...cut,
                        ...this.fatiaDoClipe(cut, 0, newDur)
                    };
                    intermediateCuts.push(trimmedCut);
                    continue;
                }

                if (cStart >= startF && cEnd > endF) {
                    const cutOffset = endF - cStart;
                    const newDur = cEnd - endF;
                    const trimmedCut = {
                        ...JSON.parse(JSON.stringify(cut)),
                        timelineStartFrame: endF,
                        timeline_start: endF / this.fps,
                        ...this.fatiaDoClipe(cut, cutOffset, newDur)
                    };
                    this._deslocarFaixasAudio(trimmedCut, -(cutOffset / (this.fps || 24)));
                    intermediateCuts.push(trimmedCut);
                    continue;
                }
            }

            this.applyRippleShift(intermediateCuts, syncTrackIds, endF, durationFrames, [], { acao: "extrair", pistasMexidas });
            const finalCuts = intermediateCuts;

            if (this.outFrame !== null) {
                this.outFrame = Math.max(this.inFrame !== null ? this.inFrame : 0, this.outFrame - durationFrames);
            }

            this.clearClipSelection();
            this._setCuts(finalCuts);
            this._emit("timelineInOutChanged", { inFrame: this.inFrame, outFrame: this.outFrame });
        });

        return modified;
    }

    // ── MARCADORES DA TIMELINE ──────────────────────────────────────────

    /**
     * Retorna a lista de marcadores ordenada por frame (atualizando posições de marcadores vinculados a clipes).
     */
    getMarkersSorted() {
        const cuts = this._getCuts() || [];
        const fps = this.fps || 24;
        this.markers.forEach(m => {
            if (m.clipId) {
                let cut = cuts.find(c => String(c.id) === String(m.clipId));
                if (!cut) {
                    // Fallback se o ID do clipe foi re-gerado ao carregar: localiza o clipe por intersecção de frame
                    cut = cuts.find(c => {
                        const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
                        const inF = c.inFrame !== undefined ? c.inFrame : Math.round((c.in || 0) * fps);
                        const outF = c.outFrame !== undefined ? c.outFrame : Math.round((c.out || 0) * fps);
                        const dur = Math.max(1, outF - inF);
                        return m.frame >= start && m.frame <= start + dur;
                    });
                    if (cut) {
                        const start = cut.timelineStartFrame !== undefined ? cut.timelineStartFrame : Math.round((cut.timeline_start || 0) * fps);
                        m.clipId = cut.id;
                        m.offsetFrame = Math.max(0, Math.round(m.frame - start));
                    }
                }
                if (cut) {
                    const start = cut.timelineStartFrame !== undefined ? cut.timelineStartFrame : Math.round((cut.timeline_start || 0) * fps);
                    m.frame = start + (m.offsetFrame || 0);
                }
            }
        });
        return [...this.markers].sort((a, b) => a.frame - b.frame);
    }

    /**
     * Seleciona ou deseleciona marcadores (suporta seleção única e múltipla com Shift).
     */
    selectMarker(id, multi = false) {
        if (!multi) {
            this.selectedMarkerIds.clear();
        }
        if (id) {
            if (multi && this.selectedMarkerIds.has(id)) {
                this.selectedMarkerIds.delete(id);
            } else {
                this.selectedMarkerIds.add(id);
            }
        }
        this._emit("timelineMarkersChanged", this.markers);
    }

    /**
     * Limpa a seleção de marcadores.
     */
    clearSelectedMarkers() {
        if (this.selectedMarkerIds.size > 0) {
            this.selectedMarkerIds.clear();
            this._emit("timelineMarkersChanged", this.markers);
        }
    }

    /**
     * Remove todos os marcadores atualmente selecionados em lote.
     */
    removeSelectedMarkers() {
        if (this.selectedMarkerIds.size === 0) return 0;
        let count = 0;
        this.history.record(() => {
            count = this.selectedMarkerIds.size;
            const idsToRemove = new Set(this.selectedMarkerIds);
            this.markers = this.markers.filter(m => !idsToRemove.has(m.id));
            this.selectedMarkerIds.clear();
            this._emit("timelineMarkersChanged", this.markers);
        });
        return count;
    }

    /**
     * Retorna um marcador existente próximo a um frame específico dentro da tolerância.
     */
    getMarkerAtFrame(frame, toleranceFrames = 3) {
        return this.getMarkersSorted().find(m => Math.abs(m.frame - frame) <= toleranceFrames) || null;
    }

    /**
     * Retorna o marcador por ID.
     */
    getMarker(id) {
        return this.markers.find(m => m.id === id) || null;
    }

    /**
     * Retorna o próximo marcador após o frame informado.
     */
    getNextMarker(currentFrame) {
        const sorted = this.getMarkersSorted();
        return sorted.find(m => m.frame > currentFrame) || null;
    }

    /**
     * Retorna o marcador anterior ao frame informado.
     */
    getPrevMarker(currentFrame) {
        const sorted = this.getMarkersSorted();
        for (let i = sorted.length - 1; i >= 0; i--) {
            if (sorted[i].frame < currentFrame) return sorted[i];
        }
        return null;
    }

    /**
     * Adiciona um novo marcador na timeline (auto-vincula ao clipe sob o frame se houver).
     */
    addMarker({ frame = this.playheadFrame, label = "", color = "#06b6d4", comment = "", clipId = undefined, offsetFrame = null, kind = "standard", completed = false } = {}) {
        const existing = this.getMarkerAtFrame(frame, 2);
        if (existing) {
            this.selectMarker(existing.id, false);
            return existing;
        }

        const id = `marker_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
        const markerCount = this.markers.length + 1;
        const finalLabel = label || `Marcador ${markerCount}`;

        let finalClipId = clipId;
        let finalOffset = offsetFrame;

        // Se clipId não foi explicitamente passado, auto-vincula ao clipe sob o frame se houver
        if (finalClipId === undefined) {
            const cuts = this._getCuts() || [];
            const fps = this.fps || 24;
            const videoCuts = cuts.filter(c => c.type !== "audio" && (!c.track || !String(c.track).toLowerCase().startsWith("a")));
            const searchCuts = videoCuts.length > 0 ? videoCuts : cuts;
            
            const cutUnder = searchCuts.find(c => {
                const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
                const inF = c.inFrame !== undefined ? c.inFrame : Math.round((c.in || 0) * fps);
                const outF = c.outFrame !== undefined ? c.outFrame : Math.round((c.out || 0) * fps);
                const dur = Math.max(1, outF - inF);
                return frame >= start && frame <= start + dur;
            });

            if (cutUnder) {
                const start = cutUnder.timelineStartFrame !== undefined ? cutUnder.timelineStartFrame : Math.round((cutUnder.timeline_start || 0) * fps);
                finalClipId = cutUnder.id;
                finalOffset = Math.max(0, Math.round(frame - start));
            } else {
                finalClipId = null;
                finalOffset = null;
            }
        }

        let marker = null;
        this.history.record(() => {
            marker = {
                id,
                frame: Math.max(0, Math.round(frame)),
                label: finalLabel,
                color: color || "#06b6d4",
                comment: comment || "",
                clipId: finalClipId,
                offsetFrame: finalOffset,
                kind: normalizeMarkerKind(kind),
                completed: Boolean(completed)
            };

            this.markers.push(marker);
            this.selectMarker(id, false);
            this._emit("timelineMarkersChanged", this.markers);
        });
        return marker;
    }

    /**
     * Atualiza dados de um marcador existente.
     */
    updateMarker(id, updates = {}) {
        const marker = this.getMarker(id);
        if (!marker) return null;

        this.history.record(() => {
            if (updates.frame !== undefined) {
                marker.frame = Math.max(0, Math.round(updates.frame));
                if (marker.clipId) {
                    const cuts = this._getCuts() || [];
                    let cut = cuts.find(c => String(c.id) === String(marker.clipId));
                    if (!cut) {
                        cut = cuts.find(c => marker.frame >= c.timelineStartFrame && marker.frame <= c.timelineStartFrame + (c.outFrame - c.inFrame));
                        if (cut) marker.clipId = cut.id;
                    }
                    if (cut) {
                        marker.offsetFrame = Math.max(0, Math.round(marker.frame - cut.timelineStartFrame));
                    }
                }
            }
            if (updates.label !== undefined) marker.label = updates.label;
            if (updates.color !== undefined) marker.color = updates.color;
            if (updates.comment !== undefined) marker.comment = updates.comment;
            if (updates.kind !== undefined) marker.kind = normalizeMarkerKind(updates.kind);
            if (updates.completed !== undefined) marker.completed = Boolean(updates.completed);

            if (updates.clipId !== undefined) {
                marker.clipId = updates.clipId;
                if (updates.clipId) {
                    const cuts = this._getCuts() || [];
                    let cut = cuts.find(c => String(c.id) === String(updates.clipId));
                    if (!cut) {
                        const searchFrame = updates.frame !== undefined ? updates.frame : marker.frame;
                        cut = cuts.find(c => searchFrame >= c.timelineStartFrame && searchFrame <= c.timelineStartFrame + (c.outFrame - c.inFrame));
                        if (cut) marker.clipId = cut.id;
                    }
                    if (cut) {
                        marker.offsetFrame = updates.offsetFrame !== undefined ? updates.offsetFrame : Math.max(0, Math.round((updates.frame !== undefined ? updates.frame : marker.frame) - cut.timelineStartFrame));
                    }
                } else {
                    marker.offsetFrame = null;
                }
            }

            this._emit("timelineMarkersChanged", this.markers);
        });
        return marker;
    }

    /**
     * Remove um marcador pelo ID.
     */
    removeMarker(id) {
        const idx = this.markers.findIndex(m => m.id === id);
        if (idx !== -1) {
            let removed = null;
            this.history.record(() => {
                removed = this.markers.splice(idx, 1)[0];
                this.selectedMarkerIds.delete(id);
                this._emit("timelineMarkersChanged", this.markers);
            });
            return removed;
        }
        return null;
    }

    /**
     * Define todos os marcadores (usado ao restaurar/carregar projeto).
     */
    setMarkers(markers = []) {
        if (!Array.isArray(markers)) {
            this.markers = [];
        } else {
            this.markers = markers.map(m => ({
                id: m.id || `marker_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
                frame: Math.max(0, Math.round(m.frame || 0)),
                label: m.label || "Marcador",
                color: m.color || "#06b6d4",
                comment: m.comment || "",
                clipId: m.clipId || null,
                offsetFrame: m.offsetFrame !== undefined ? m.offsetFrame : null,
                kind: normalizeMarkerKind(m.kind),
                completed: Boolean(m.completed)
            }));
        }
        this._emit("timelineMarkersChanged", this.markers);
    }

    // ── PISTAS ──────────────────────────────────────────────────────────

    getTrack(id) {
        return this.tracks.find(t => t.id === id) || null;
    }

    /** Retorna true se a pista existir e estiver travada com cadeado físico (locked: true). */
    isTrackLocked(trackId) {
        if (!trackId) return false;
        const t = this.getTrack(trackId);
        return !!(t && t.locked);
    }

    /** Pistas de texto em ordem visual (de cima para baixo). */
    getTextTracks() {
        return this.tracks.filter(t => t.kind === "text");
    }

    /** Pistas de vídeo em ordem visual (de cima para baixo). */
    getVideoTracks() {
        return this.tracks.filter(t => t.kind === "video");
    }

    /** Pistas de áudio em ordem visual (de cima para baixo). */
    getAudioTracks() {
        return this.tracks.filter(t => t.kind === "audio");
    }

    getAiTrack() {
        return this.tracks.find(t => t.kind === "ai") || null;
    }

    /** Tipo (kind) da pista pelo id, com fallback "video" para pistas desconhecidas. */
    trackKindOf(trackId) {
        const t = this.getTrack(trackId);
        return t ? (t.kind || "video") : (String(trackId || "").toUpperCase().startsWith("A") ? "audio" : "video");
    }

    /**
     * Pista de áudio pareada de uma pista de vídeo (para onde vai o áudio vinculado):
     * V1→A1 por sufixo numérico; senão por índice (base→topo); senão a primeira de áudio.
     */
    pairedAudioTrackId(videoTrackId) {
        const audioTracks = this.getAudioTracks().filter(t => !t.locked);
        if (!audioTracks.length) return null;
        const num = String(videoTrackId).replace(/\D/g, "");
        if (num) {
            const direct = audioTracks.find(t => t.id === `A${num}`);
            if (direct) return direct.id;
        }
        const videoTracks = this.getVideoTracks();
        const idxFromBottom = [...videoTracks].reverse().findIndex(t => t.id === videoTrackId);
        if (idxFromBottom >= 0 && idxFromBottom < audioTracks.length) return audioTracks[idxFromBottom].id;
        return audioTracks[0].id;
    }

    trackHeight(track) {
        if (track.hidden) {
            return 4; // Restore line height as per design system
        }
        const scale = this.trackHeightScale || 1.0;
        // Override por pista (arraste individual) ajusta a altura base (escala 1.0)
        if (track.heightPx != null && isFinite(track.heightPx)) {
            return Math.min(240, Math.max(22, Math.round(track.heightPx * scale)));
        }
        const base = TRACK_HEIGHTS[track.kind] || TRACK_HEIGHTS.video;
        // Aplica a escala vertical global, com piso para manter as pistas clicáveis/legíveis.
        return Math.max(22, Math.round(base * scale));
    }

    /**
     * Escala vertical GLOBAL das pistas (slider). Aplica escala a todas as pistas (inclusive com override).
     * Clampeia entre 0.5 (compacto) e 1.7 (alto) e re-renderiza pistas + cabeçalhos.
     */
    setTrackHeightScale(scale) {
        const clamped = Math.min(1.7, Math.max(0.5, scale));
        if (clamped === this.trackHeightScale) return;
        this.trackHeightScale = clamped;
        this.clampScrollTop();
        this._emit("timelineTracksChanged", this.tracks);
    }

    /** Define a altura base (px em escala 1.0) de UMA pista específica (arraste individual ou Shift + Roda). */
    setTrackHeight(trackId, px) {
        const track = this.tracks.find(t => t.id === trackId);
        if (!track) return;
        const scale = this.trackHeightScale || 1.0;
        const targetRendered = Math.min(240, Math.max(22, Math.round(px)));
        track.heightPx = Math.round(targetRendered / scale);
        this.clampScrollTop();
        this._emit("timelineTracksChanged", this.tracks);
    }

    /** Restaura a altura padrão de uma pista específica removendo o override heightPx. */
    resetTrackHeight(trackId) {
        const track = this.tracks.find(t => t.id === trackId);
        if (!track) return;
        delete track.heightPx;
        this.clampScrollTop();
        this._emit("timelineTracksChanged", this.tracks);
    }

    /** Altura total ocupada por todas as pistas (px). */
    totalTracksHeight() {
        return this.tracks.reduce((sum, t) => sum + this.trackHeight(t), 0);
    }

    /** Substitui todo o conjunto de pistas (usado ao carregar timeline salva). */
    setTracks(tracks) {
        if (!Array.isArray(tracks) || tracks.length === 0) {
            this.tracks = defaultTracks();
        } else {
            // Normaliza e garante que exista uma pista de IA
            this.tracks = tracks.map(t => ({
                id: String(t.id),
                name: t.name || String(t.id),
                kind: t.kind || "video",
                volume: t.volume !== undefined ? Number(t.volume) : 1.0,
                muted: !!t.muted,
                locked: !!t.locked,
                syncLocked: t.syncLocked !== undefined ? !!t.syncLocked : (t.sync_locked !== undefined ? !!t.sync_locked : (t.kind !== "ai")),
                magnetic: !!t.magnetic,
                heightPx: t.heightPx != null ? Number(t.heightPx) : null,
                hidden: !!t.hidden,
                audioRole: t.kind === "audio" ? normalizeAudioTrackRole(t.audioRole ?? t.audio_role) : null,
                thumbnailsEnabled: t.thumbnailsEnabled !== undefined ? !!t.thumbnailsEnabled : (t.kind === "video" || !t.kind)
            }));
            if (!this.tracks.some(t => t.kind === "ai")) {
                this.tracks.unshift({ id: "AI", name: "IA — Sugestões", kind: "ai", volume: 1.0, muted: false, locked: true, syncLocked: false, hidden: false, thumbnailsEnabled: false });
            }
        }
        this._emit("timelineTracksChanged", this.tracks);
    }

    /** Adiciona uma nova pista de texto/títulos (inserida no grupo de pistas de texto ou abaixo de IA). */
    addTextTrack(name = null) {
        let n = 1;
        while (this.tracks.some(t => t.id === `T${n}`)) n++;
        const track = {
            id: `T${n}`,
            name: name || `T${n} Texto`,
            kind: "text",
            volume: 1.0,
            muted: false,
            locked: false,
            syncLocked: true,
            magnetic: false,
            hidden: false,
            audioRole: null,
            thumbnailsEnabled: false
        };
        this.history.record(() => {
            const textTracks = this.getTextTracks();
            let insertIdx = 0;
            if (textTracks.length > 0) {
                const lastTextTrack = textTracks[textTracks.length - 1];
                insertIdx = this.tracks.findIndex(t => t.id === lastTextTrack.id) + 1;
            } else {
                const aiIdx = this.tracks.findIndex(t => t.kind === "ai");
                insertIdx = aiIdx >= 0 ? aiIdx + 1 : 0;
            }
            this.tracks.splice(insertIdx, 0, track);
            this._emit("timelineTracksChanged", this.tracks);
        });
        return track;
    }

    /** Adiciona uma nova pista de vídeo (logo abaixo da pista de IA/Texto). */
    addVideoTrack(name = null) {
        let n = 1;
        while (this.tracks.some(t => t.id === `V${n}`)) n++;
        const track = {
            id: `V${n}`,
            name: name || `V${n} Extra`,
            kind: "video",
            volume: 1.0,
            muted: false,
            locked: false,
            syncLocked: true,
            magnetic: false,
            hidden: false,
            thumbnailsEnabled: true
        };
        this.history.record(() => {
            // Insere abaixo da pista de IA (índice 1) para ficar no topo das pistas de vídeo
            const aiIdx = this.tracks.findIndex(t => t.kind === "ai");
            this.tracks.splice(aiIdx >= 0 ? aiIdx + 1 : 0, 0, track);
            this._emit("timelineTracksChanged", this.tracks);
        });
        return track;
    }

    /** Adiciona uma nova pista de áudio (sempre na base da timeline). */
    addAudioTrack(name = null) {
        let n = 1;
        while (this.tracks.some(t => t.id === `A${n}`)) n++;
        const track = {
            id: `A${n}`,
            name: name || `Áudio ${n}`,
            kind: "audio",
            volume: 1.0,
            muted: false,
            locked: false,
            syncLocked: true,
            magnetic: false,
            hidden: false,
            audioRole: null,
            thumbnailsEnabled: false
        };
        this.history.record(() => {
            this.tracks.push(track);
            this._emit("timelineTracksChanged", this.tracks);
        });
        return track;
    }

    /** Remove uma pista (os clipes dela vão para a pista destravada mais próxima do mesmo tipo). */
    removeTrack(trackId) {
        const idx = this.tracks.findIndex(t => t.id === trackId);
        if (idx === -1) return false;
        const track = this.tracks[idx];
        if (track.kind === "ai") return false; // pista de IA é permanente
        if (track.locked) return false; // pista travada com cadeado não pode ser removida
        if (track.kind === "video" && this.getVideoTracks().length <= 1) return false; // sempre resta 1 pista de vídeo

        const remainingSameKind = this.tracks.filter((t, i) => i !== idx && t.kind === track.kind);
        const unlockedSameKind = remainingSameKind.filter(t => !t.locked);
        const hasClipsOnTrack = (this._getCuts() || []).some(c => c.track === trackId);
        // Se houver clipes órfãos e todas as outras pistas do mesmo tipo estiverem travadas, aborta para não violar cadeado
        if (hasClipsOnTrack && remainingSameKind.length > 0 && unlockedSameKind.length === 0) {
            return false;
        }

        this.history.record(() => {
            this.tracks.splice(idx, 1);
            const sameKind = this.tracks.filter(t => t.kind === track.kind && !t.locked);
            const fallback = sameKind.length ? sameKind[sameKind.length - 1] : null;

            let cuts = [...this._getCuts()];
            let changed = false;
            if (fallback) {
                // Move os clipes órfãos para outra pista do mesmo tipo
                cuts.forEach(c => {
                    if (c.track === trackId) {
                        c.track = fallback.id;
                        changed = true;
                    }
                });
            } else {
                // Última pista de áudio removida: clipes dela saem e os pares ficam desvinculados
                const removedLinks = new Set(cuts.filter(c => c.track === trackId && c.link_id).map(c => c.link_id));
                const before = cuts.length;
                cuts = cuts.filter(c => c.track !== trackId);
                changed = cuts.length !== before;
                cuts.forEach(c => {
                    if (c.link_id && removedLinks.has(c.link_id)) c.link_id = null;
                });
            }
            this._emit("timelineTracksChanged", this.tracks);
            if (changed) this._setCuts(cuts);
            else this._emit("timelineCutsUpdated", this._getCuts());
        });
        return true;
    }

    renameTrack(trackId, newName) {
        const track = this.getTrack(trackId);
        if (!track || !newName) return false;
        if (track.kind !== "ai" && track.locked) return false;
        this.history.record(() => {
            track.name = newName.trim();
            this._emit("timelineTracksChanged", this.tracks);
        });
        return true;
    }

    setTrackVolume(trackId, volume) {
        const track = this.getTrack(trackId);
        if (!track) return;
        track.volume = Math.max(0, Math.min(1, Number(volume)));
        this._emit("timelineCutsUpdated", this._getCuts());
    }

    toggleTrackMute(trackId) {
        const track = this.getTrack(trackId);
        if (!track) return;
        track.muted = !track.muted;
        this._emit("timelineTracksChanged", this.tracks);
        this._emit("timelineCutsUpdated", this._getCuts());
    }

    /** Define explicitamente o papel de áudio da pista ("voice" | "music" | "sfx" | null). */
    setTrackAudioRole(trackId, role) {
        const track = this.getTrack(trackId);
        if (!track || track.kind !== "audio") return false;
        const nextRole = normalizeAudioTrackRole(role);
        const curRole = normalizeAudioTrackRole(track.audioRole ?? track.audio_role);
        if (curRole === nextRole) return false;
        this.history.record(() => {
            const liveTrack = this.getTrack(trackId);
            if (!liveTrack || liveTrack.kind !== "audio") return;
            liveTrack.audioRole = nextRole;
            this._emit("timelineTracksChanged", this.tracks);
            this._emit("timelineCutsUpdated", this._getCuts());
        });
        return nextRole;
    }

    /** Alterna ciclicamente o papel da pista de áudio: Auto (null) -> Voz -> Música -> SFX -> Auto. */
    cycleTrackAudioRole(trackId) {
        const track = this.getTrack(trackId);
        if (!track || track.kind !== "audio") return false;
        const ordem = [null, "voice", "music", "sfx"];
        const curRole = normalizeAudioTrackRole(track.audioRole ?? track.audio_role);
        const idx = ordem.indexOf(curRole);
        const nextRole = ordem[(idx + 1) % ordem.length];
        return this.setTrackAudioRole(trackId, nextRole);
    }

    /** Retorna os IDs de pistas de áudio ativas (não mutadas) explicitamente marcadas como Voz. */
    getVoiceTrackIds() {
        return (this.tracks || [])
            .filter(t => t && t.kind === "audio" && !t.muted && normalizeAudioTrackRole(t.audioRole ?? t.audio_role) === "voice")
            .map(t => t.id);
    }

    _purgeSelectionOnLockedTrack(trackId) {
        const cuts = this._getCuts() || [];
        let selectionMutated = false;

        if (this.selectedClipIds && this.selectedClipIds.size > 0) {
            for (const cid of Array.from(this.selectedClipIds)) {
                const c = cuts.find(item => item.id === cid);
                if (c && c.track === trackId) {
                    this.selectedClipIds.delete(cid);
                    selectionMutated = true;
                }
            }
        }

        if (this.selectedClipId) {
            const c = cuts.find(item => item.id === this.selectedClipId);
            if (c && c.track === trackId) {
                this.selectedClipId = (this.selectedClipIds && this.selectedClipIds.size > 0)
                    ? Array.from(this.selectedClipIds)[0]
                    : null;
                if (this.manualTransformClipId === c.id) {
                    this.manualTransformClipId = null;
                }
                selectionMutated = true;
            }
        }

        if (this.selectedGap && this.selectedGap.trackId === trackId) {
            this.selectedGap = null;
            this._emit("timelineGapSelected", null);
            selectionMutated = true;
        }

        if (this.selectedTransitionId && Array.isArray(this.transitions)) {
            const tr = this.transitions.find(t => t.id === this.selectedTransitionId);
            if (tr && tr.track === trackId) {
                this.selectedTransitionId = null;
                selectionMutated = true;
            }
        }

        if (this.selectedMarkerIds && this.selectedMarkerIds.size > 0 && Array.isArray(this.markers)) {
            for (const mid of Array.from(this.selectedMarkerIds)) {
                const m = this.markers.find(item => item.id === mid);
                if (m && m.clipId) {
                    const c = cuts.find(item => String(item.id) === String(m.clipId));
                    if (c && c.track === trackId) {
                        this.selectedMarkerIds.delete(mid);
                        selectionMutated = true;
                    }
                }
            }
        }

        if (selectionMutated) {
            this._emit("timelineSelectionChanged", this.selectedClipId);
        }
    }

    toggleTrackLock(trackId) {
        const track = this.getTrack(trackId);
        if (!track || track.kind === "ai") return null;

        this.history.record(() => {
            const liveTrack = this.getTrack(trackId);
            if (!liveTrack || liveTrack.kind === "ai") return;
            liveTrack.locked = !liveTrack.locked;
            if (liveTrack.locked) {
                this._purgeSelectionOnLockedTrack(trackId);
            }
        });

        const updated = this.getTrack(trackId);
        this._emit("timelineTracksChanged", this.tracks);
        this._emit("timelineCutsUpdated", this._getCuts());
        return updated ? !!updated.locked : null;
    }

    /**
     * Alterna o cadeado físico da pista atualmente ativa/selecionada (atalho Shift+L).
     */
    toggleActiveTrackLock() {
        const nonAiTracks = (this.tracks || []).filter(t => t.kind !== "ai");
        if (nonAiTracks.length === 0) return null;

        let target = null;
        if (this.selectedTrack) {
            const candidate = this.getTrack(this.selectedTrack);
            if (candidate && candidate.kind !== "ai") target = candidate;
        }
        if (!target) {
            target = nonAiTracks.find(t => t.id === "V1") || nonAiTracks[0];
        }
        if (!target) return null;

        this.selectedTrack = target.id;
        const locked = this.toggleTrackLock(target.id);
        return { trackId: target.id, locked };
    }

    /**
     * Alterna o cadeado físico em todas as pistas não-IA de uma só vez (Ctrl+Alt+Shift+L).
     * Se alguma estiver destravada, trava todas; se todas já estiverem travadas, destrava todas.
     */
    toggleAllTracksLock() {
        const nonAiTracks = (this.tracks || []).filter(t => t.kind !== "ai");
        if (nonAiTracks.length === 0) return null;

        const shouldLockAll = nonAiTracks.some(t => !t.locked);

        this.history.record(() => {
            (this.tracks || []).forEach(t => {
                if (t.kind === "ai") return;
                t.locked = shouldLockAll;
                if (shouldLockAll) {
                    this._purgeSelectionOnLockedTrack(t.id);
                }
            });
        });

        this._emit("timelineTracksChanged", this.tracks);
        this._emit("timelineCutsUpdated", this._getCuts());
        return { locked: shouldLockAll, count: nonAiTracks.length };
    }

    /**
     * Define ou limpa o rótulo de cor (Color Label — Task 22) de um ou mais clipes.
     * Respeita travas físicas de pista (Track Lock) e grava atomicamente no TIMELINE_HISTORY.
     *
     * @param {string|string[]|Set<string>|null} clipIds ID ou lista de IDs (se omitido, usa seleção atual)
     * @param {string|null} colorCode Código/ID/hex/nome da cor ou null/"none" para remover
     * @returns {{ updated: number, colorLabel: string|null }}
     */
    setClipColorLabel(clipIds, colorCode) {
        let targetIds = [];
        if (clipIds instanceof Set) {
            targetIds = Array.from(clipIds).map(String);
        } else if (Array.isArray(clipIds)) {
            targetIds = clipIds.map(String);
        } else if (clipIds !== null && clipIds !== undefined && String(clipIds).trim() !== "") {
            targetIds = [String(clipIds)];
        } else if (this.selectedClipIds && this.selectedClipIds.size > 0) {
            targetIds = Array.from(this.selectedClipIds).map(String);
        } else if (this.selectedClipId) {
            targetIds = [String(this.selectedClipId)];
        }

        if (targetIds.length === 0) return { updated: 0, colorLabel: null };

        const resolved = resolveClipColorLabel(colorCode);
        if (colorCode !== null && colorCode !== undefined && String(colorCode).trim() !== "" && !resolved) {
            const lower = String(colorCode).trim().toLowerCase();
            if (lower !== "none" && lower !== "default" && lower !== "clear" && lower !== "null") {
                return { updated: 0, colorLabel: null };
            }
        }
        const nextLabel = resolved ? resolved.id : null;
        const idSet = new Set(targetIds);
        let updatedCount = 0;

        this.history.record(() => {
            const cuts = [...(this._getCuts() || [])];
            let changed = false;
            cuts.forEach(cut => {
                if (!cut || !idSet.has(String(cut.id))) return;
                if (this.isTrackLocked(cut.track)) return;
                const current = cut.colorLabel ?? null;
                if (current !== nextLabel) {
                    cut.colorLabel = nextLabel;
                    changed = true;
                }
                updatedCount++;
            });
            if (changed) {
                this._setCuts(cuts);
                this._emit("timelineCutsUpdated", this._getCuts());
            }
        });

        return { updated: updatedCount, colorLabel: nextLabel };
    }

    toggleTrackVisibility(trackId) {
        const track = this.getTrack(trackId);
        if (!track) return;
        track.hidden = !track.hidden;
        this._emit("timelineTracksChanged", this.tracks);
        this._emit("timelineCutsUpdated", this._getCuts());
    }

    toggleTrackThumbnails(trackId) {
        const track = this.getTrack(trackId);
        if (!track || track.kind !== "video") return;
        track.thumbnailsEnabled = !track.thumbnailsEnabled;
        this._emit("timelineTracksChanged", this.tracks);
        this._emit("timelineCutsUpdated", this._getCuts());
    }

    toggleHoverPreview(enabled) {
        this.hoverPreviewEnabled = enabled !== undefined ? !!enabled : !this.hoverPreviewEnabled;
    }

    setGlobalThumbnailMode(mode) {
        if (mode === "none" || mode === "0.0" || mode === "0" || mode === 0) {
            this.thumbnailMode = "none";
            this.globalThumbnailsInterval = 0.0;
        } else if (mode === "head") {
            this.thumbnailMode = "head";
            this.globalThumbnailsInterval = 1.0;
        } else {
            this.thumbnailMode = "continuous";
            const num = parseFloat(mode);
            this.globalThumbnailsInterval = (!isNaN(num) && num > 0) ? num : 1.0;
        }
        const sel = (typeof document !== "undefined") ? document.getElementById("select-timeline-thumbs-density") : null;
        if (sel && sel.value !== this.thumbnailMode) {
            sel.value = this.thumbnailMode;
        }
        this._emit("timelineCutsUpdated", this._getCuts());
    }

    setGlobalThumbnailsInterval(val) {
        this.setGlobalThumbnailMode(val);
    }

    setMuteHiddenTracksPlayback(enabled) {
        this.muteHiddenTracksPlayback = !!enabled;
        this._emit("timelineCutsUpdated", this._getCuts());
    }

    loadShowInOutRulerBadge() {
        if (this.headless) return false;
        try {
            return typeof localStorage !== "undefined" && localStorage.getItem("capiau_timeline_show_in_out_badge") === "1";
        } catch (_) {
            return false;
        }
    }

    toggleShowInOutRulerBadge(enabled) {
        this.showInOutRulerBadge = enabled !== undefined ? !!enabled : !this.showInOutRulerBadge;
        try {
            if (typeof localStorage !== "undefined") {
                if (!this.headless) localStorage.setItem("capiau_timeline_show_in_out_badge", this.showInOutRulerBadge ? "1" : "0");
            }
        } catch (_) {}
        this._emit("timelineShowInOutRulerBadgeChanged", this.showInOutRulerBadge);
        this._emit("timelineStateChanged");
        return this.showInOutRulerBadge;
    }

    toggleTrackSyncLock(trackId) {
        const track = this.getTrack(trackId);
        if (!track || track.kind === "ai") return;
        this.history.record(() => {
            track.syncLocked = track.syncLocked !== undefined ? !track.syncLocked : false;
            this._emit("timelineTracksChanged", this.tracks);
        });
    }

    toggleTrackMagnetic(trackId) {
        // Redireciona para sync lock
        return this.toggleTrackSyncLock(trackId);
    }

    toggleSnapping(enabled) {
        this.snappingEnabled = enabled !== undefined ? !!enabled : !this.snappingEnabled;
        this._emit("timelineSnappingChanged", this.snappingEnabled);
        return this.snappingEnabled;
    }

    /** Serializa as pistas para persistência/API. */
    serializeTracks() {
        return this.tracks.map((t, idx) => ({
            id: t.id,
            name: t.name,
            kind: t.kind,
            order: idx,
            volume: t.volume,
            muted: t.muted,
            locked: t.locked,
            syncLocked: t.syncLocked !== undefined ? !!t.syncLocked : (t.kind !== "ai"),
            sync_locked: t.syncLocked !== undefined ? !!t.syncLocked : (t.kind !== "ai"),
            magnetic: !!t.magnetic,
            hidden: !!t.hidden,
            audioRole: t.kind === "audio" ? normalizeAudioTrackRole(t.audioRole ?? t.audio_role) : null,
            audio_role: t.kind === "audio" ? normalizeAudioTrackRole(t.audioRole ?? t.audio_role) : null,
            thumbnailsEnabled: !!t.thumbnailsEnabled
        }));
    }

    // ── GAPS E CONTROLE DE RIPPLE / SYNC LOCK ────────────────────────────

    /**
     * Retorna a lista ordenada de gaps (espaços vazios) em uma pista.
     * @param {string} trackId - ID da pista.
     * @param {string[]} [ignoredClipIds=[]] - IDs de clipes a ignorar (ex: clipe em arraste).
     * @param {boolean} [includeEndGap=false] - Se true, inclui o gap infinito além do último clipe.
     * @returns {Array<{ trackId: string, startFrame: number, endFrame: number, durationFrames: number }>}
     */
    getTrackGaps(trackId, ignoredClipIds = [], includeEndGap = false) {
        const cuts = (this._getCuts() || [])
            .filter(c => c.track === trackId && !ignoredClipIds.includes(c.id))
            .sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));

        if (!cuts.length) {
            if (includeEndGap) {
                return [{
                    trackId,
                    startFrame: 0,
                    endFrame: Infinity,
                    durationFrames: Infinity
                }];
            }
            return [];
        }
        const gaps = [];

        // Gap inicial (se o primeiro clipe não começa no frame 0)
        const firstStart = cuts[0].timelineStartFrame || 0;
        if (firstStart > 0) {
            gaps.push({
                trackId,
                startFrame: 0,
                endFrame: firstStart,
                durationFrames: firstStart
            });
        }

        // Gaps intermediários entre clipes da pista
        for (let i = 0; i < cuts.length - 1; i++) {
            const current = cuts[i];
            const next = cuts[i + 1];
            const currentEnd = (current.timelineStartFrame || 0) + (current.outFrame - current.inFrame);
            const nextStart = next.timelineStartFrame || 0;

            if (nextStart > currentEnd) {
                gaps.push({
                    trackId,
                    startFrame: currentEnd,
                    endFrame: nextStart,
                    durationFrames: nextStart - currentEnd
                });
            }
        }

        if (includeEndGap) {
            const lastCut = cuts[cuts.length - 1];
            const lastEnd = (lastCut.timelineStartFrame || 0) + (lastCut.outFrame - lastCut.inFrame);
            gaps.push({
                trackId,
                startFrame: lastEnd,
                endFrame: Infinity,
                durationFrames: Infinity
            });
        }

        return gaps;
    }

    /**
     * Retorna o gap sob determinado frame em uma pista (ou null se for ocupado por clipe).
     */
    getGapAt(frame, trackId) {
        if (!trackId || this.isTrackLocked(trackId)) return null;
        const gaps = this.getTrackGaps(trackId);
        return gaps.find(g => frame >= g.startFrame && frame < g.endFrame) || null;
    }

    /**
     * Localiza os vizinhos imediatos de uma coordenada de tempo em uma pista.
     * @param {string} trackId - ID da pista.
     * @param {number} frame - Coordenada temporal de referência.
     * @param {string[]} [ignoredClipIds=[]] - Clipes ignorados no cálculo.
     * @returns {{ prevClip: Object|null, nextClip: Object|null, prevEnd: number, nextStart: number }}
     */
    getTrackClipNeighbors(trackId, frame, ignoredClipIds = []) {
        const cuts = (this._getCuts() || [])
            .filter(c => c.track === trackId && !ignoredClipIds.includes(c.id))
            .sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));

        let prevClip = null;
        let nextClip = null;
        let prevEnd = 0;
        let nextStart = Infinity;

        for (const c of cuts) {
            const cStart = c.timelineStartFrame || 0;
            const cDur = c.outFrame - c.inFrame;
            const cEnd = cStart + cDur;

            if (cEnd <= frame) {
                prevClip = c;
                prevEnd = Math.max(prevEnd, cEnd);
            } else if (cStart < frame && cEnd > frame) {
                prevClip = c;
                prevEnd = Math.max(prevEnd, cEnd);
            } else if (cStart >= frame) {
                if (!nextClip || cStart < nextStart) {
                    nextClip = c;
                    nextStart = cStart;
                }
            }
        }

        return { prevClip, nextClip, prevEnd, nextStart };
    }

    /**
     * Remove ou fatia clipes existentes no intervalo [startFrame, startFrame + durationFrames] da pista especificada.
     * Suporta encadeamento multipistas atômico via sourceCuts e preservação de vínculo A/V via splitLinkMap.
     * @param {string} trackId - ID da pista.
     * @param {number} startFrame - Frame inicial da sobrescrita.
     * @param {number} durationFrames - Duração em frames.
     * @param {string[]} [ignoredClipIds=[]] - IDs de clipes a ignorar.
     * @param {Array<Object>|null} [sourceCuts=null] - Lista base de cortes (se omitida, usa this._getCuts()).
     * @param {Map<string, string>|null} [splitLinkMap=null] - Mapa compartilhado para sincronizar link_id em splits A/V.
     * @returns {Array<Object>} Lista atualizada de cortes.
     */
    overwriteTimeRange(trackId, startFrame, durationFrames, ignoredClipIds = [], sourceCuts = null, splitLinkMap = null) {
        const cuts = sourceCuts || this._getCuts() || [];
        if (this.isTrackLocked(trackId)) return [...cuts];
        const endFrame = startFrame + durationFrames;
        const fps = this.fps || 24;
        const newCuts = [];

        for (const c of cuts) {
            if (c.track !== trackId || ignoredClipIds.includes(c.id)) {
                newCuts.push(c);
                continue;
            }

            const cStart = c.timelineStartFrame || 0;
            const cDur = c.outFrame - c.inFrame;
            const cEnd = cStart + cDur;

            // Se não há interseção, mantém intacto
            if (cEnd <= startFrame || cStart >= endFrame) {
                newCuts.push(c);
                continue;
            }

            // Caso 1: Totalmente encoberto -> removido
            if (cStart >= startFrame && cEnd <= endFrame) {
                continue;
            }

            // Caso 2: Novo clipe cai no meio de c -> fatia em dois (esquerda e direita)
            if (cStart < startFrame && cEnd > endFrame) {
                const leftDur = startFrame - cStart;
                const rightOffset = endFrame - cStart;

                // Parte esquerda
                newCuts.push({
                    ...c,
                    ...this.fatiaDoClipe(c, 0, leftDur)
                });

                // Parte direita: reutiliza stamp compartilhado via splitLinkMap para par A/V
                let stamp = null;
                if (c.link_id && splitLinkMap) {
                    if (splitLinkMap.has(c.link_id)) {
                        stamp = splitLinkMap.get(c.link_id);
                    } else {
                        stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
                        splitLinkMap.set(c.link_id, stamp);
                    }
                } else {
                    stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
                }
                const isAudio = this.trackKindOf(trackId) === "audio";
                newCuts.push({
                    ...c,
                    id: `cut_${stamp}_${isAudio ? "a" : "v"}`,
                    timelineStartFrame: endFrame,
                    timeline_start: endFrame / fps,
                    ...this.fatiaDoClipe(c, rightOffset, (c.outFrame - c.inFrame) - rightOffset),
                    link_id: c.link_id ? `link_${stamp}` : null
                });
                continue;
            }

            // Caso 3: Cobre a cauda de c -> tail trim
            if (cStart < startFrame && cEnd <= endFrame) {
                const leftDur = startFrame - cStart;
                newCuts.push({
                    ...c,
                    ...this.fatiaDoClipe(c, 0, leftDur)
                });
                continue;
            }

            // Caso 4: Cobre a cabeça de c -> head trim
            if (cStart >= startFrame && cEnd > endFrame) {
                const offset = endFrame - cStart;
                newCuts.push({
                    ...c,
                    timelineStartFrame: endFrame,
                    timeline_start: endFrame / fps,
                    ...this.fatiaDoClipe(c, offset, (c.outFrame - c.inFrame) - offset)
                });
                continue;
            }
        }

        return newCuts;
    }

    /**
     * Simula dinamicamente e sem destruir o estado o resultado de uma sobrescrita em tempo real.
     * Retorna os cortes simulados e os dados dos clipes Outgoing e Incoming para o preview 2-Up.
     * @param {string} draggedClipId - ID do clipe sendo arrastado.
     * @param {number} targetStartFrame - Ponto de início simulado na timeline.
     * @param {string} targetTrack - Pista de destino simulada.
     * @param {Array<Object>|null} [sourceCuts=null] - Lista base de cortes intacta antes do arraste.
     * @returns {{ simulatedCuts: Array<Object>, outgoingClip: Object|null, outgoingTime: number, incomingClip: Object|null, incomingTime: number }}
     */
    simulateOverwrite(draggedClipId, targetStartFrame, targetTrack = null, sourceCuts = null, isMovingBackwards = false) {
        const base = (sourceCuts || this._getCuts() || []).map(c => ({ ...c }));
        const clip = base.find(c => c.id === draggedClipId);
        if (!clip || this.isTrackLocked(clip.track)) {
            return { simulatedCuts: base, outgoingClip: null, outgoingTime: 0, incomingClip: null, incomingTime: 0 };
        }

        const fps = this.fps || 24;
        const clipKind = this.trackKindOf(clip.track);
        let finalTrackId = clip.track;
        if (targetTrack && targetTrack !== clip.track) {
            const t = this.getTrack(targetTrack);
            if (t && !t.locked && (t.kind || "video") === clipKind) {
                finalTrackId = targetTrack;
            }
        }

        const rawPartner = clip.link_id
            ? base.find(c => c.id !== clip.id && c.link_id === clip.link_id)
            : null;
        const partner = (rawPartner && !this.isTrackLocked(rawPartner.track)) ? rawPartner : null;

        let partnerTrackId = partner ? partner.track : null;
        if (clipKind === "video" && finalTrackId !== clip.track && partner) {
            const newAudioTrack = this.pairedAudioTrackId(finalTrackId);
            if (newAudioTrack) partnerTrackId = newAudioTrack;
        }

        const duration = clip.outFrame - clip.inFrame;
        const finalStart = Math.max(0, targetStartFrame);
        const endFrame = finalStart + duration;

        clip.timelineStartFrame = finalStart;
        clip.timeline_start = finalStart / fps;
        clip.track = finalTrackId;

        if (partner) {
            partner.timelineStartFrame = finalStart;
            partner.timeline_start = finalStart / fps;
            if (partnerTrackId) partner.track = partnerTrackId;
        }

        const ignored = [clip.id];
        if (partner) ignored.push(partner.id);

        // Identifica o clipe subjacente na pista de vídeo que será cortado para o 2-Up
        const videoTrack = clipKind === "video" ? finalTrackId : (partner ? partner.track : finalTrackId);
        const underlyingVideoCuts = base.filter(c => c.track === videoTrack && !ignored.includes(c.id));

        const draggedVideoClip = clipKind === "video" ? clip : partner;
        const draggedInFrame = (draggedVideoClip && draggedVideoClip.inFrame !== undefined)
            ? draggedVideoClip.inFrame
            : Math.round(((draggedVideoClip && draggedVideoClip.in) || 0) * fps);
        const draggedOutFrame = (draggedVideoClip && draggedVideoClip.outFrame !== undefined)
            ? draggedVideoClip.outFrame
            : (draggedInFrame + duration);

        // Instantes da FONTE (velocidade/reverso inclusos): o 2-Up busca direto neles.
        const draggedHeadTime = draggedVideoClip
            ? this.fonteNaPosicao(draggedVideoClip, 0) : draggedInFrame / fps;
        const draggedTailTime = draggedVideoClip
            ? this.fonteNaPosicao(draggedVideoClip, Math.max(0, draggedOutFrame - draggedInFrame - 1))
            : Math.max(draggedInFrame, draggedOutFrame - 1) / fps;

        // 1. Procura colisão na cabeça (finalStart): clipe anterior cuja cauda é cortada em finalStart
        const cutAtHead = underlyingVideoCuts.find(c => {
            const cStart = c.timelineStartFrame || 0;
            const cEnd = cStart + (c.outFrame - c.inFrame);
            return cStart < finalStart && cEnd > finalStart;
        });

        // 2. Procura colisão na cauda (endFrame): clipe seguinte cuja cabeça é cortada em endFrame
        const cutAtTail = underlyingVideoCuts.find(c => {
            const cStart = c.timelineStartFrame || 0;
            const cEnd = cStart + (c.outFrame - c.inFrame);
            return cStart < endFrame && cEnd > endFrame;
        });

        let outgoingClip = null;
        let outgoingTime = 0;
        let incomingClip = null;
        let incomingTime = 0;

        let isBackwards = false;
        if (cutAtHead && !cutAtTail) {
            isBackwards = true;
        } else if (cutAtTail && !cutAtHead) {
            isBackwards = false;
        } else {
            isBackwards = Boolean(isMovingBackwards);
        }

        if (isBackwards) {
            // Emenda no início do clipe arrastado (finalStart):
            // Lado Esquerdo (Outgoing): clipe anterior aparado na cauda em finalStart
            if (cutAtHead) {
                outgoingClip = cutAtHead;
                const offset = finalStart - (cutAtHead.timelineStartFrame || 0);
                outgoingTime = this.fonteNaPosicao(cutAtHead, Math.max(0, offset - 1));
            } else {
                const prevCut = underlyingVideoCuts.find(c => {
                    const cEnd = (c.timelineStartFrame || 0) + (c.outFrame - c.inFrame);
                    return cEnd === finalStart;
                });
                if (prevCut) {
                    outgoingClip = prevCut;
                    outgoingTime = this.fonteNaPosicao(prevCut, Math.max(0, prevCut.outFrame - prevCut.inFrame - 1));
                }
            }

            // Lado Direito (Incoming): o clipe arrastado começando no seu inFrame (cabeça com corte preservado!)
            incomingClip = draggedVideoClip;
            incomingTime = draggedHeadTime;
        } else {
            // Emenda no final do clipe arrastado (endFrame):
            // Lado Esquerdo (Outgoing): o clipe arrastado terminando na sua cauda
            outgoingClip = draggedVideoClip;
            outgoingTime = draggedTailTime;

            // Lado Direito (Incoming): clipe seguinte começando ou continuando em endFrame
            if (cutAtTail) {
                incomingClip = cutAtTail;
                const offset = endFrame - (cutAtTail.timelineStartFrame || 0);
                incomingTime = this.fonteNaPosicao(cutAtTail, offset);
            } else {
                const nextCut = underlyingVideoCuts.find(c => (c.timelineStartFrame || 0) === endFrame);
                if (nextCut) {
                    incomingClip = nextCut;
                    incomingTime = this.fonteNaPosicao(nextCut, 0);
                }
            }
        }

        // Aplica o corte simulado atômico em todas as pistas
        const splitLinkMap = new Map();
        let cuts = this.overwriteTimeRange(clip.track, finalStart, duration, ignored, base, splitLinkMap);
        if (partner) {
            const pDur = partner.outFrame - partner.inFrame;
            cuts = this.overwriteTimeRange(partner.track, finalStart, pDur, ignored, cuts, splitLinkMap);
        }

        return {
            simulatedCuts: cuts,
            outgoingClip,
            outgoingTime,
            incomingClip,
            incomingTime
        };
    }

    /**
     * Simula dinamicamente a inserção Ripple em tempo real (tecla Ctrl) sem alterar o estado persistente.
     * Suporta Ripple Swap / Rearrange Edit para clipes já existentes na timeline (fechando o espaço na origem
     * sem criar buracos vazios e sem expandir a timeline desnecessariamente).
     * @param {string} draggedClipId - ID do clipe sendo arrastado.
     * @param {number} targetStartFrame - Ponto de inserção magnética.
     * @param {string|null} [targetTrack=null] - Pista destino sob o mouse.
     * @param {Array<Object>|null} [sourceCuts=null] - Lista original de cortes intacta no início do arraste.
     * @param {boolean} [isMovingBackwards=false] - Direção do mouse (true = recuo/esquerda, false = avanço/direita).
     * @returns {{ simulatedCuts: Array<Object>, outgoingClip: Object|null, outgoingTime: number, incomingClip: Object|null, incomingTime: number }}
     */
    simulateRipple(draggedClipId, targetStartFrame, targetTrack = null, sourceCuts = null, isMovingBackwards = false) {
        const rawSource = sourceCuts || this._getCuts() || [];
        const base = rawSource.map(c => ({ ...c }));
        const clip = base.find(c => c.id === draggedClipId);
        if (!clip || this.isTrackLocked(clip.track)) {
            return { simulatedCuts: base, outgoingClip: null, outgoingTime: 0, incomingClip: null, incomingTime: 0 };
        }

        const fps = this.fps || 24;
        const clipKind = this.trackKindOf(clip.track);
        let finalTrackId = clip.track;
        if (targetTrack && targetTrack !== clip.track) {
            const t = this.getTrack(targetTrack);
            if (t && !t.locked && (t.kind || "video") === clipKind) {
                finalTrackId = targetTrack;
            }
        }

        const rawPartner = clip.link_id
            ? base.find(c => c.id !== clip.id && c.link_id === clip.link_id)
            : null;
        const partner = (rawPartner && !this.isTrackLocked(rawPartner.track)) ? rawPartner : null;

        let partnerTrackId = partner ? partner.track : null;
        if (clipKind === "video" && finalTrackId !== clip.track && partner) {
            const newAudioTrack = this.pairedAudioTrackId(finalTrackId);
            if (newAudioTrack) partnerTrackId = newAudioTrack;
        }

        const clipIn = clip.inFrame !== undefined ? clip.inFrame : Math.round(((clip.in || 0) * fps));
        const clipOut = clip.outFrame !== undefined ? clip.outFrame : Math.round(((clip.out || 0) * fps));
        const duration = Math.max(1, clipOut - clipIn);
        const origTrack = clip.track;
        const isFromTimeline = clip.timelineStartFrame !== undefined && clip.timelineStartFrame !== null && Number.isFinite(clip.timelineStartFrame);
        const origStart = isFromTimeline ? clip.timelineStartFrame : 0;
        const origEnd = origStart + duration;

        const partnerIn = partner ? (partner.inFrame !== undefined ? partner.inFrame : Math.round(((partner.in || 0) * fps))) : 0;
        const partnerOut = partner ? (partner.outFrame !== undefined ? partner.outFrame : Math.round(((partner.out || 0) * fps))) : 0;
        const partnerDur = partner ? Math.max(1, partnerOut - partnerIn) : 0;
        const origPartnerTrack = partner ? partner.track : null;
        const isPartnerFromTimeline = partner && partner.timelineStartFrame !== undefined && partner.timelineStartFrame !== null && Number.isFinite(partner.timelineStartFrame);
        const origPartnerStart = isPartnerFromTimeline ? partner.timelineStartFrame : 0;
        const origPartnerEnd = origPartnerStart + partnerDur;

        // FASE 1: RIPPLE EXTRACT NA ORIGEM (se o clipe já pertencia à timeline original)
        // Extrai o clipe e fecha o buraco deixado por ele: clipes posteriores na pista de origem recuam
        const compactedCuts = [];

        for (const c of base) {
            if (c.id === clip.id || (partner && c.id === partner.id)) {
                // Não inclui os clipes arrastados na base compactada da fase 1
                continue;
            }

            let cStart = c.timelineStartFrame ?? 0;

            // Fecha o espaço na pista original do clipe
            if (isFromTimeline && c.track === origTrack && cStart >= origEnd) {
                cStart = Math.max(0, cStart - duration);
                c.timelineStartFrame = cStart;
                c.timeline_start = cStart / fps;
            }

            // Fecha o espaço na pista original do parceiro A/V
            if (isFromTimeline && partner && isPartnerFromTimeline && c.track === origPartnerTrack && cStart >= origPartnerEnd) {
                cStart = Math.max(0, cStart - partnerDur);
                c.timelineStartFrame = cStart;
                c.timeline_start = cStart / fps;
            }

            compactedCuts.push(c);
        }

        // FASE 2: MAPEAMENTO DE COORDENADA DE INSERÇÃO NA TIMELINE COMPACTADA
        let insertFrame = Math.max(0, targetStartFrame);

        if (isFromTimeline && finalTrackId === origTrack) {
            if (targetStartFrame <= origStart) {
                // Arrastando para trás (ou na mesma posição de início original):
                insertFrame = targetStartFrame;
            } else if (targetStartFrame < origEnd) {
                // Dentro da zona original do clipe: volta para a posição original
                insertFrame = origStart;
            } else {
                // Arrastando para a frente além da sua posição original:
                // Como os clipes após origEnd recuaram duration na timeline compactada,
                // compensamos duration para mapear sobre os mesmos clipes sem buracos
                insertFrame = Math.max(origStart, targetStartFrame - duration);
            }
        }

        insertFrame = Math.max(0, insertFrame);
        const endFrame = insertFrame + duration;

        // FASE 3: METADADOS DO MONITOR 2-UP CONTEXTUAL
        const videoTrack = clipKind === "video" ? finalTrackId : (partner ? partner.track : finalTrackId);
        const underlyingVideoCuts = compactedCuts.filter(c => c.track === videoTrack);

        const draggedVideoClip = clipKind === "video" ? clip : partner;
        const draggedInFrame = (draggedVideoClip && draggedVideoClip.inFrame !== undefined)
            ? draggedVideoClip.inFrame
            : Math.round(((draggedVideoClip && draggedVideoClip.in) || 0) * fps);
        const draggedOutFrame = (draggedVideoClip && draggedVideoClip.outFrame !== undefined)
            ? draggedVideoClip.outFrame
            : (draggedInFrame + duration);

        // Instantes da FONTE (velocidade/reverso inclusos): o 2-Up busca direto neles.
        const draggedHeadTime = draggedVideoClip
            ? this.fonteNaPosicao(draggedVideoClip, 0) : draggedInFrame / fps;
        const draggedTailTime = draggedVideoClip
            ? this.fonteNaPosicao(draggedVideoClip, Math.max(0, draggedOutFrame - draggedInFrame - 1))
            : Math.max(draggedInFrame, draggedOutFrame - 1) / fps;

        const cutAtStart = underlyingVideoCuts.find(c => {
            const cStart = c.timelineStartFrame || 0;
            const cEnd = cStart + (c.outFrame - c.inFrame);
            return cStart < insertFrame && cEnd > insertFrame;
        });

        const cutTouchingBefore = underlyingVideoCuts.find(c => {
            const cEnd = (c.timelineStartFrame || 0) + (c.outFrame - c.inFrame);
            return cEnd === insertFrame;
        });

        const cutStartingAtStart = underlyingVideoCuts.find(c => (c.timelineStartFrame || 0) === insertFrame);

        let outgoingClip = null;
        let outgoingTime = 0;
        let incomingClip = null;
        let incomingTime = 0;

        const hasLeftNeighbor = Boolean(cutAtStart || cutTouchingBefore);
        const hasRightNeighbor = Boolean(cutAtStart || cutStartingAtStart);

        let showHead = false;
        if (hasLeftNeighbor && !hasRightNeighbor) {
            showHead = true;
        } else if (hasRightNeighbor && !hasLeftNeighbor) {
            showHead = false;
        } else if (hasLeftNeighbor && hasRightNeighbor) {
            showHead = Boolean(isMovingBackwards);
        } else {
            showHead = Boolean(isMovingBackwards);
        }

        if (showHead) {
            // Emenda Head (insertFrame):
            if (cutAtStart) {
                outgoingClip = cutAtStart;
                const offset = insertFrame - (cutAtStart.timelineStartFrame || 0);
                outgoingTime = this.fonteNaPosicao(cutAtStart, Math.max(0, offset - 1));
            } else if (cutTouchingBefore) {
                outgoingClip = cutTouchingBefore;
                outgoingTime = this.fonteNaPosicao(cutTouchingBefore, Math.max(0, cutTouchingBefore.outFrame - cutTouchingBefore.inFrame - 1));
            }
            incomingClip = draggedVideoClip;
            incomingTime = draggedHeadTime;
        } else {
            // Emenda Tail (endFrame):
            outgoingClip = draggedVideoClip;
            outgoingTime = draggedTailTime;

            if (cutAtStart) {
                incomingClip = cutAtStart;
                const offset = insertFrame - (cutAtStart.timelineStartFrame || 0);
                incomingTime = this.fonteNaPosicao(cutAtStart, offset);
            } else if (cutStartingAtStart) {
                incomingClip = cutStartingAtStart;
                incomingTime = this.fonteNaPosicao(cutStartingAtStart, 0);
            }
        }

        // FASE 4: RIPPLE INSERT NA TIMELINE COMPACTADA
        clip.timelineStartFrame = insertFrame;
        clip.timeline_start = insertFrame / fps;
        clip.track = finalTrackId;

        if (partner) {
            partner.timelineStartFrame = insertFrame;
            partner.timeline_start = insertFrame / fps;
            if (partnerTrackId) partner.track = partnerTrackId;
        }

        compactedCuts.push(clip);
        if (partner) compactedCuts.push(partner);

        const ignored = [clip.id];
        if (partner) ignored.push(partner.id);

        const splitLinkMap = new Map();
        let cuts = this.rippleInsertTimeRange(finalTrackId, insertFrame, duration, ignored, compactedCuts, splitLinkMap);
        if (partner) {
            cuts = this.rippleInsertTimeRange(partnerTrackId || partner.track, insertFrame, partnerDur, ignored, cuts, splitLinkMap);
        }

        return {
            simulatedCuts: cuts,
            outgoingClip,
            outgoingTime,
            incomingClip,
            incomingTime
        };
    }

    /**
     * Abre espaço magnético (Ripple) inserindo durationFrames no ponto startFrame da pista.
     * Clipes subsequentes são empurrados e clipes cortados no meio são divididos.
     * Suporta encadeamento multipistas atômico via sourceCuts e preservação de vínculo A/V via splitLinkMap.
     * @param {string} trackId - ID da pista.
     * @param {number} startFrame - Ponto de inserção.
     * @param {number} durationFrames - Quantidade de frames a abrir.
     * @param {string[]} [ignoredClipIds=[]] - Clipes a ignorar.
     * @param {Array<Object>|null} [sourceCuts=null] - Lista base de cortes.
     * @param {Map<string, string>|null} [splitLinkMap=null] - Mapa compartilhado para sincronizar link_id em splits A/V.
     * @returns {Array<Object>} Lista atualizada de cortes.
     */
    rippleInsertTimeRange(trackId, startFrame, durationFrames, ignoredClipIds = [], sourceCuts = null, splitLinkMap = null) {
        const cuts = sourceCuts || this._getCuts() || [];
        if (this.isTrackLocked(trackId)) return [...cuts];
        const fps = this.fps || 24;
        const newCuts = [];

        for (const c of cuts) {
            if (c.track !== trackId || ignoredClipIds.includes(c.id)) {
                newCuts.push(c);
                continue;
            }

            const cIn = c.inFrame !== undefined ? c.inFrame : Math.round(((c.in || 0) * fps));
            const cOut = c.outFrame !== undefined ? c.outFrame : Math.round(((c.out || 0) * fps));
            const cDur = Math.max(1, cOut - cIn);
            const cStart = c.timelineStartFrame || 0;
            const cEnd = cStart + cDur;

            if (cStart >= startFrame) {
                newCuts.push({
                    ...c,
                    inFrame: cIn,
                    outFrame: cOut,
                    in: c.in !== undefined ? c.in : cIn / fps,
                    out: c.out !== undefined ? c.out : cOut / fps,
                    timelineStartFrame: cStart + durationFrames,
                    timeline_start: (cStart + durationFrames) / fps
                });
            } else if (cStart < startFrame && cEnd > startFrame) {
                const leftDur = startFrame - cStart;
                const base = { ...c, inFrame: cIn, outFrame: cOut, in: c.in !== undefined ? c.in : cIn / fps };
                // Parte esquerda permanece
                newCuts.push({
                    ...c,
                    ...this.fatiaDoClipe(base, 0, leftDur)
                });

                // Parte direita empurrada: reutiliza stamp compartilhado via splitLinkMap
                let stamp = null;
                if (c.link_id && splitLinkMap) {
                    if (splitLinkMap.has(c.link_id)) {
                        stamp = splitLinkMap.get(c.link_id);
                    } else {
                        stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
                        splitLinkMap.set(c.link_id, stamp);
                    }
                } else {
                    stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
                }
                const isAudio = this.trackKindOf(trackId) === "audio";
                newCuts.push({
                    ...c,
                    id: `cut_${stamp}_${isAudio ? "a" : "v"}`,
                    timelineStartFrame: startFrame + durationFrames,
                    timeline_start: (startFrame + durationFrames) / fps,
                    ...this.fatiaDoClipe(base, leftDur, cDur - leftDur),
                    link_id: c.link_id ? `link_${stamp}` : null
                });
            } else {
                newCuts.push(c);
            }
        }

        return newCuts;
    }

    /**
     * Inserção com Ripple em TODAS as pistas que acompanham a edição: as pistas de destino
     * (que recebem o material) mais toda pista destravada com Sync Lock ligado.
     * Pista com Sync Lock desligado ou travada com cadeado fica parada no tempo.
     *
     * Um plano de outra pista que atravessa o ponto de inserção é partido em dois, e a metade
     * da direita é empurrada. É o que a inserção já faz na pista de destino, e o que o Extract
     * (o contrário da inserção) faz ao tirar um trecho de todas as pistas destravadas.
     * Quem não quer que uma pista seja partida desliga o Sync Lock dela.
     *
     * @param {string[]} destinoIds - Pistas que recebem o material novo (sempre empurradas, se destravadas).
     * @returns {Array<Object>} Lista atualizada de cortes.
     */
    rippleInsertEmPistasSincronizadas(destinoIds, startFrame, durationFrames, ignoredClipIds = [], sourceCuts = null, splitLinkMap = null) {
        const alvo = new Set((destinoIds || []).filter(Boolean));
        this.getSyncLockedTrackIds().forEach(id => alvo.add(id));
        let cuts = sourceCuts || this._getCuts() || [];
        alvo.forEach(trackId => {
            if (!this.isTrackLocked(trackId)) {
                cuts = this.rippleInsertTimeRange(trackId, startFrame, durationFrames, ignoredClipIds, cuts, splitLinkMap);
            }
        });
        return cuts;
    }

    // ── FERRAMENTAS DE EDIÇÃO E SELEÇÃO (NLE TOOLS) ───────────────────

    /**
     * Define a ferramenta ativa ("select", "marquee", "blade", "slip", "slide", "rolling", "rate-stretch", "hand", "zoom", "track-forward", "track-backward").
     */
    setTool(tool) {
        const validTools = [
            "select", "marquee", "blade", "slip", "slide", "rolling", "rate-stretch", "hand", "zoom",
            "track-forward", "track-backward"
        ];
        if (!validTools.includes(tool)) return;
        this.activeTool = tool;
        this._emit("timelineToolChanged", this.activeTool);
    }

    /**
     * Seleciona todos os clipes nas pistas ativas a partir de fromFrame para a frente.
     * @param {number} fromFrame Frame inicial de corte.
     * @param {string|null} targetTrackId Se especificado (Shift pressionado), filtra apenas nesta pista.
     */
    selectTracksForward(fromFrame, targetTrackId = null) {
        const cuts = this._getCuts() || [];
        let activeTracks;
        if (targetTrackId) {
            const t = this.getTrack(targetTrackId);
            if (!t || t.locked || t.kind === "ai") {
                this.clearClipSelection();
                return [];
            }
            activeTracks = [targetTrackId];
        } else {
            activeTracks = this.tracks
                .filter(t => t.kind !== "ai" && !t.locked)
                .map(t => t.id);
        }

        const selected = cuts.filter(c => {
            if (!activeTracks.includes(c.track)) return false;
            const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * this.fps);
            const inF = c.inFrame !== undefined ? c.inFrame : Math.round((c.in || 0) * this.fps);
            const outF = c.outFrame !== undefined ? c.outFrame : Math.round((c.out || 0) * this.fps);
            const end = start + Math.max(1, outF - inF);
            return start >= fromFrame || (start <= fromFrame && end > fromFrame);
        });

        const ids = selected.map(c => c.id);
        this.selectClips(ids);
        return selected;
    }

    /**
     * Seleciona todos os clipes nas pistas ativas a partir de fromFrame para trás.
     * @param {number} fromFrame Frame final de corte.
     * @param {string|null} targetTrackId Se especificado (Shift pressionado), filtra apenas nesta pista.
     */
    selectTracksBackward(fromFrame, targetTrackId = null) {
        const cuts = this._getCuts() || [];
        let activeTracks;
        if (targetTrackId) {
            const t = this.getTrack(targetTrackId);
            if (!t || t.locked || t.kind === "ai") {
                this.clearClipSelection();
                return [];
            }
            activeTracks = [targetTrackId];
        } else {
            activeTracks = this.tracks
                .filter(t => t.kind !== "ai" && !t.locked)
                .map(t => t.id);
        }

        const selected = cuts.filter(c => {
            if (!activeTracks.includes(c.track)) return false;
            const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * this.fps);
            const inF = c.inFrame !== undefined ? c.inFrame : Math.round((c.in || 0) * this.fps);
            const outF = c.outFrame !== undefined ? c.outFrame : Math.round((c.out || 0) * this.fps);
            const end = start + Math.max(1, outF - inF);
            return end <= fromFrame || (start <= fromFrame && end > fromFrame);
        });

        const ids = selected.map(c => c.id);
        this.selectClips(ids);
        return selected;
    }

    /**
     * Seleciona um clipe específico, substituindo a seleção ou adicionando em modo multi.
     */
    selectClip(clipId, multi = false) {
        const cuts = this._getCuts() || [];
        if (clipId) {
            const cut = cuts.find(c => c.id === clipId);
            if (cut && this.isTrackLocked(cut.track)) {
                if (!multi) {
                    this.selectedClipIds.clear();
                    this.selectedClipId = null;
                    this.manualTransformClipId = null;
                }
                this.clearSelectedGap();
                this.selectedGhostClipId = null;
                this._emit("timelineSelectionChanged", this.selectedClipId);
                return false;
            }
        }
        if (!multi) {
            this.selectedClipIds.clear();
        }
        if (clipId) {
            this.selectedClipIds.add(clipId);
            this.selectedClipId = clipId;
            const cut = cuts.find(c => c.id === clipId);
            if (cut && cut.track) this.selectedTrack = cut.track;
        } else if (!multi) {
            this.selectedClipId = null;
        }
        this.clearSelectedGap();
        this.selectedGhostClipId = null;
        this._emit("timelineSelectionChanged", this.selectedClipId);
        return true;
    }

    /**
     * Define uma lista de IDs de clipes selecionados (filtrando pistas travadas).
     */
    selectClips(clipIds) {
        const cuts = this._getCuts() || [];
        const safeIds = (Array.isArray(clipIds) ? clipIds : Array.from(clipIds || [])).filter(id => {
            const cut = cuts.find(c => c.id === id);
            return !(cut && this.isTrackLocked(cut.track));
        });
        this.selectedClipIds = new Set(safeIds);
        this.selectedClipId = safeIds.length > 0 ? safeIds[0] : null;
        if (this.selectedClipId) {
            const cut = cuts.find(c => c.id === this.selectedClipId);
            if (cut && cut.track) this.selectedTrack = cut.track;
        }
        this.clearSelectedGap();
        this.selectedGhostClipId = null;
        this._emit("timelineSelectionChanged", this.selectedClipId);
    }

    /**
     * Adiciona múltiplos clipes à seleção atual sem descartar os já selecionados (Shift+D).
     */
    addClipsToSelection(clipIds) {
        if (!this.selectedClipIds) this.selectedClipIds = new Set();
        const cuts = this._getCuts() || [];
        if (Array.isArray(clipIds)) {
            const safeIds = clipIds.filter(id => {
                const cut = cuts.find(c => c.id === id);
                return !(cut && this.isTrackLocked(cut.track));
            });
            safeIds.forEach(id => this.selectedClipIds.add(id));
            if (!this.selectedClipId && safeIds.length > 0) {
                this.selectedClipId = safeIds[0];
            }
        }
        this.clearSelectedGap();
        this.selectedGhostClipId = null;
        this._emit("timelineSelectionChanged", this.selectedClipId);
    }

    /**
     * Limpa a seleção de clipes ativa.
     */
    clearClipSelection() {
        this.selectedClipIds.clear();
        this.selectedClipId = null;
        this.manualTransformClipId = null;
        this._emit("timelineSelectionChanged", null);
    }

    /**
     * Alterna a seleção de um clipe (Shift+Clique), respeitando o bloqueio físico da pista.
     */
    toggleClipSelection(clipId) {
        if (!clipId) return;
        const cuts = this._getCuts() || [];
        const targetCut = cuts.find(c => c.id === clipId);
        if (targetCut && this.isTrackLocked(targetCut.track)) {
            this.selectedClipIds.delete(clipId);
            if (this.selectedClipId === clipId) {
                this.selectedClipId = this.selectedClipIds.size > 0 ? Array.from(this.selectedClipIds)[0] : null;
            }
            this._emit("timelineSelectionChanged", this.selectedClipId);
            return;
        }
        if (this.selectedClipIds.has(clipId)) {
            this.selectedClipIds.delete(clipId);
            this.selectedClipId = this.selectedClipIds.size > 0 ? Array.from(this.selectedClipIds)[0] : null;
        } else {
            this.selectedClipIds.add(clipId);
            this.selectedClipId = clipId;
        }
        if (this.selectedClipId) {
            const cut = cuts.find(c => c.id === this.selectedClipId);
            if (cut && cut.track) this.selectedTrack = cut.track;
        }
        this.clearSelectedGap();
        this.selectedGhostClipId = null;
        this._emit("timelineSelectionChanged", this.selectedClipId);
    }

    /**
     * Aplica resultado de seleção por retângulo / caixa (Marquee Selection) aos conjuntos de seleção ativos.
     * Clipes e marcadores vinculados a clipes em pistas travadas são estritamente ignorados.
     */
    applyMarqueeSelection(clipIds = [], markerIds = [], mode = "replace", initialClipIds = null, initialMarkerIds = null) {
        const cuts = this._getCuts() || [];
        const isAllowedClipId = (cid) => {
            const cut = cuts.find(c => c.id === cid);
            return !(cut && this.isTrackLocked(cut.track));
        };
        const isAllowedMarkerId = (mid) => {
            if (!Array.isArray(this.markers)) return true;
            const m = this.markers.find(item => item.id === mid);
            if (m && m.clipId) {
                const cut = cuts.find(c => String(c.id) === String(m.clipId));
                if (cut && this.isTrackLocked(cut.track)) return false;
            }
            return true;
        };

        const safeClipIds = (Array.isArray(clipIds) ? clipIds : Array.from(clipIds || [])).filter(isAllowedClipId);
        const safeMarkerIds = (Array.isArray(markerIds) ? markerIds : Array.from(markerIds || [])).filter(isAllowedMarkerId);

        const baseClips = new Set(
            (initialClipIds ? Array.from(initialClipIds) : Array.from(this.selectedClipIds || [])).filter(isAllowedClipId)
        );
        if (!initialClipIds && this.selectedClipId && isAllowedClipId(this.selectedClipId)) {
            baseClips.add(this.selectedClipId);
        }

        const baseMarkers = new Set(
            (initialMarkerIds ? Array.from(initialMarkerIds) : Array.from(this.selectedMarkerIds || [])).filter(isAllowedMarkerId)
        );

        let nextClips = new Set();
        let nextMarkers = new Set();

        if (mode === "add") {
            nextClips = new Set([...baseClips, ...safeClipIds]);
            nextMarkers = new Set([...baseMarkers, ...safeMarkerIds]);
        } else if (mode === "subtract") {
            nextClips = new Set(baseClips);
            for (const cid of safeClipIds) nextClips.delete(cid);
            nextMarkers = new Set(baseMarkers);
            for (const mid of safeMarkerIds) nextMarkers.delete(mid);
        } else {
            // "replace"
            nextClips = new Set(safeClipIds);
            nextMarkers = new Set(safeMarkerIds);
        }

        this.selectedClipIds = nextClips;
        this.selectedClipId = nextClips.size > 0 ? Array.from(nextClips)[0] : null;
        if (this.selectedClipId) {
            const cut = (this._getCuts() || []).find(c => c.id === this.selectedClipId);
            if (cut && cut.track) this.selectedTrack = cut.track;
        }
        this.selectedMarkerIds = nextMarkers;
        this.clearSelectedGap();
        this.selectedGhostClipId = null;
        this._emit("timelineSelectionChanged", this.selectedClipId);

        return {
            selectedClipIds: Array.from(nextClips),
            selectedMarkerIds: Array.from(nextMarkers)
        };
    }

    /**
     * Lift Delete de todos os clipes atualmente selecionados.
     */
    liftDeleteSelectedClips() {
        if (!this.selectedClipIds || this.selectedClipIds.size === 0) {
            if (this.selectedClipId) return this.liftDeleteClip(this.selectedClipId);
            return false;
        }
        const checkCuts = this._getCuts() || [];
        const unlockedSelected = Array.from(this.selectedClipIds).filter(id => {
            const c = checkCuts.find(item => item.id === id);
            return c && !this.isTrackLocked(c.track);
        });
        if (unlockedSelected.length === 0) return false;

        this.history.record(() => {
            const cuts = [...this._getCuts()];
            const toDeleteIds = new Set(unlockedSelected);
            const brokenLinks = new Set();

            // Inclui parceiros vinculados apenas se a pista do parceiro não estiver travada
            cuts.forEach(c => {
                if (toDeleteIds.has(c.id) && c.link_id) {
                    cuts.forEach(partner => {
                        if (partner.link_id === c.link_id) {
                            if (this.isTrackLocked(partner.track)) {
                                brokenLinks.add(c.link_id);
                            } else {
                                toDeleteIds.add(partner.id);
                            }
                        }
                    });
                }
            });

            const remaining = cuts.filter(c => !toDeleteIds.has(c.id));
            if (brokenLinks.size > 0) {
                remaining.forEach(c => {
                    if (c.link_id && brokenLinks.has(c.link_id)) c.link_id = null;
                });
            }
            this.clearClipSelection();
            this._setCuts(remaining);
        });
        return true;
    }
    /**
     * Soma os relatórios de vários fechamentos (um por trecho) num só, para o aviso na tela.
     * @param {Array<Object>} relatorios - Relatórios de applyRippleShift.
     * @returns {Object|null} null quando nenhum trecho tinha o que fechar.
     */
    _somarRelatoriosRipple(relatorios) {
        const reais = (relatorios || []).filter(r => r && !r.nothingToMove);
        if (reais.length === 0) return null;
        const actualDelta = reais.reduce((s, r) => s + r.actualDelta, 0);
        const desiredDelta = reais.reduce((s, r) => s + r.desiredDelta, 0);
        const heldTracks = Array.from(new Set(reais.flatMap(r => r.heldTracks || [])));
        const movingTracks = Array.from(new Set(reais.flatMap(r => r.movingTracks || [])));
        const leftovers = reais.flatMap(r => r.leftovers || []);
        const sobras = reais.flatMap(r => r.sobras || []);
        return {
            actualDelta,
            desiredDelta,
            remaining: desiredDelta - actualDelta,
            blocked: actualDelta === 0 && desiredDelta > 0,
            fullyClosed: actualDelta === desiredDelta,
            nothingToMove: false,
            heldTracks,
            movingTracks,
            leftovers,
            sobras
        };
    }

    /**
     * Ripple Delete de todos os clipes selecionados (protegendo pistas travadas).
     * Cada trecho apagado fecha o seu próprio vão, do fim para o começo, para que um plano que
     * ficou no meio não segure os que vêm depois. Um Ctrl+Z desfaz tudo (uma só transação).
     * O resultado fica em lastRippleReport (quanto fechou e qual pista segurou).
     */
    rippleDeleteSelectedClips() {
        this.lastRippleReport = null;
        if (!this.selectedClipIds || this.selectedClipIds.size === 0) {
            if (this.selectedClipId) return this.rippleDeleteClip(this.selectedClipId);
            return false;
        }
        const checkCuts = this._getCuts() || [];
        const unlockedSelected = Array.from(this.selectedClipIds).filter(id => {
            const c = checkCuts.find(item => item.id === id);
            return c && !this.isTrackLocked(c.track);
        });
        if (unlockedSelected.length === 0) return false;

        this.history.record(() => {
            const cuts = [...this._getCuts()];
            const toDeleteIds = new Set(unlockedSelected);
            const brokenLinks = new Set();

            cuts.forEach(c => {
                if (toDeleteIds.has(c.id) && c.link_id) {
                    cuts.forEach(partner => {
                        if (partner.link_id === c.link_id) {
                            if (this.isTrackLocked(partner.track)) {
                                brokenLinks.add(c.link_id);
                            } else {
                                toDeleteIds.add(partner.id);
                            }
                        }
                    });
                }
            });

            const selectedCuts = cuts.filter(c => toDeleteIds.has(c.id));
            if (selectedCuts.length === 0) return;

            // Trechos apagados: planos que se encostam ou se cruzam formam um trecho só.
            const spans = selectedCuts.map(c => {
                const start = c.timelineStartFrame || 0;
                const dur = Math.max(0, c.outFrame - c.inFrame);
                return { start, end: start + dur, dur, track: c.track };
            }).sort((a, b) => a.start - b.start);
            const grupos = [];
            spans.forEach(s => {
                const ultimo = grupos[grupos.length - 1];
                if (ultimo && s.start <= ultimo.end) {
                    ultimo.end = Math.max(ultimo.end, s.end);
                    ultimo.itens.push(s);
                } else {
                    grupos.push({ start: s.start, end: s.end, itens: [s] });
                }
            });

            const syncTracks = this.getRipplePistas(selectedCuts.map(c => c.track));
            const remaining = cuts.filter(c => !toDeleteIds.has(c.id));
            if (brokenLinks.size > 0) {
                remaining.forEach(c => {
                    if (c.link_id && brokenLinks.has(c.link_id)) c.link_id = null;
                });
            }

            // Do fim para o começo: fechar o último trecho não mexe no que vem antes dele.
            const relatorios = [];
            for (let i = grupos.length - 1; i >= 0; i--) {
                const g = grupos[i];
                const gapByTrack = {};
                g.itens.forEach(it => { gapByTrack[it.track] = (gapByTrack[it.track] || 0) + it.dur; });
                relatorios.push(this.applyRippleShift(remaining, syncTracks, g.end, g.end - g.start, [], { gapByTrack, acao: "apagar" }));
            }
            this.lastRippleReport = this._somarRelatoriosRipple(relatorios);

            this.clearClipSelection();
            this._setCuts(remaining);
        });
        return true;
    }

    /**
     * Nudge (deslocamento) de 1 ou N frames para todos os clipes selecionados.
     */
    nudgeSelectedClips(deltaFrames) {
        if (!this.selectedClipIds || this.selectedClipIds.size === 0) {
            if (this.selectedClipId) {
                const cut = this._getCuts().find(c => c.id === this.selectedClipId);
                if (cut && !this.isTrackLocked(cut.track)) {
                    const newStart = Math.max(0, (cut.timelineStartFrame || 0) + deltaFrames);
                    this.history.record(() => {
                        cut.timelineStartFrame = newStart;
                        cut.timeline_start = newStart / this.fps;
                        if (cut.link_id) {
                            const partner = this._getCuts().find(p => p.id !== cut.id && p.link_id === cut.link_id);
                            if (partner) {
                                const v = this.trackKindOf(cut.track) === "video" ? cut : partner;
                                const a = this.trackKindOf(cut.track) === "audio" ? cut : partner;
                                if (v && a) {
                                    a.syncOffset = (a.timelineStartFrame - a.inFrame) - (v.timelineStartFrame - v.inFrame);
                                }
                            }
                        }
                        this._setCuts([...this._getCuts()]);
                    });
                    return true;
                }
            }
            return false;
        }

        const cuts = this._getCuts();
        const selectedCuts = cuts.filter(c => this.selectedClipIds.has(c.id) && !this.isTrackLocked(c.track));
        if (selectedCuts.length === 0) return false;

        const minStart = Math.min(...selectedCuts.map(c => c.timelineStartFrame || 0));
        const effectiveDelta = Math.max(-minStart, deltaFrames);
        if (effectiveDelta === 0 && deltaFrames < 0) return false;

        this.history.record(() => {
            selectedCuts.forEach(c => {
                c.timelineStartFrame = Math.max(0, (c.timelineStartFrame || 0) + effectiveDelta);
                c.timeline_start = c.timelineStartFrame / this.fps;
            });
            selectedCuts.forEach(c => {
                if (c.link_id) {
                    const partner = cuts.find(p => p.id !== c.id && p.link_id === c.link_id);
                    if (partner) {
                        const v = this.trackKindOf(c.track) === "video" ? c : partner;
                        const a = this.trackKindOf(c.track) === "audio" ? c : partner;
                        if (v && a) {
                            a.syncOffset = (a.timelineStartFrame - a.inFrame) - (v.timelineStartFrame - v.inFrame);
                        }
                    }
                }
            });
            this._setCuts([...cuts]);
        });
        return true;
    }

    /**
     * Retorna o status de sincronia A/V de um clipe vinculado.
     * @param {Object} clip - O clipe sendo analisado
     * @returns {Object|null} Status de sincronia ou null
     */
    getClipSyncStatus(clip) {
        return getClipSyncStatus(clip, this._getCuts(), this);
    }

    selectGap(gap) {
        if (gap && gap.trackId && this.isTrackLocked(gap.trackId)) {
            return false;
        }
        this.selectedGap = gap;
        if (gap) {
            this.selectedClipId = null;
            this.selectedClipIds.clear();
            this.selectedGhostClipId = null;
        }
        this._emit("timelineGapSelected", this.selectedGap);
    }

    clearSelectedGap() {
        if (this.selectedGap) {
            this.selectedGap = null;
            this._emit("timelineGapSelected", null);
        }
    }

    /**
     * Pistas que participam de um ripple: as de Sync Lock ligado mais as pistas dos planos editados
     * (e dos pares vinculados deles), desde que destravadas. A pista editada sempre participa,
     * mesmo com o Sync Lock dela desligado; as outras pistas desligadas continuam paradas.
     * @param {Array<string>} [pistasEditadas=[]]
     * @returns {Array<string>}
     */
    getRipplePistas(pistasEditadas = []) {
        return Array.from(new Set([...this.getSyncLockedTrackIds(), ...pistasEditadas]))
            .filter(t => t && !this.isTrackLocked(t));
    }

    /**
     * Retorna os IDs das pistas que estão com Sync Lock ativo e não travadas.
     */
    getSyncLockedTrackIds() {
        return this.tracks
            .filter(t => t.kind !== "ai" && !t.locked && (t.syncLocked !== undefined ? t.syncLocked : true))
            .map(t => t.id);
    }

    /**
     * Aplica deslocamento Ripple (recuo à esquerda) em clipes subsequentes,
     * garantindo paridade atômica e estrita sincronia para pares A/V vinculados (link_id).
     *
     * Regras (as mesmas para R, W, Q, vão clicado e Ctrl + arrastar a borda):
     * - Nenhum plano pode ficar por cima de outro. Cada plano que anda tem uma "parede":
     *   o fim do plano parado mais próximo antes dele, na mesma pista.
     * - O recuo é o mesmo em todas as pistas (assim ninguém sai de sincronia). Se uma pista
     *   não tem espaço, ela segura todas, e o relatório diz quanto fechou e qual pista segurou.
     *
     * @param {Array<Object>} cuts - Array mutável de cortes da timeline.
     * @param {Array<string>} syncTracks - Pistas com Sync Lock ativo participantes.
     * @param {number} boundaryFrame - Coordenada temporal a partir da qual os clipes são considerados a jusante.
     * @param {number} desiredDelta - Quantidade desejada de frames a recuar (valor positivo).
     * @param {Array<string>} [ignoredClipIds=[]] - Clipes que sumiram (apagados): não andam e não seguram ninguém.
     * @param {Object} [options]
     * @param {Array<string>} [options.stayIds] - Clipes que ficam onde estão mas CONTAM como parede
     *        (os aparados por W/Q e o plano cuja borda está sendo arrastada).
     * @param {Object<string, number>} [options.gapByTrack] - Quantos quadros a operação liberou em cada pista.
     *        Serve para medir o vão que sobra por pista.
     * @param {string} [options.acao="borda"] - O que a pessoa fez ("apagar", "aparar", "borda", "fechar_vao",
     *        "extrair"), para a lista "Para conferir" do Índice.
     * @param {Array<string>} [options.pistasMexidas] - Sem `gapByTrack`: pistas em que a operação tirou material.
     * @returns {{ actualDelta: number, desiredDelta: number, remaining: number, blocked: boolean,
     *             fullyClosed: boolean, nothingToMove: boolean, heldTracks: string[],
     *             movingTracks: string[], leftovers: Array<{track: (string|null), frames: number}>,
     *             sobras: Array<Object> }} `sobras` diz, por pista, depois de qual vão (plano `proximo`) sobrou espaço,
     *             quem segurou e qual plano serviu de parede.
     */
    applyRippleShift(cuts, syncTracks, boundaryFrame, desiredDelta, ignoredClipIds = [], options = {}) {
        const vazio = (extra = {}) => ({
            actualDelta: 0, desiredDelta: Math.max(0, desiredDelta || 0), remaining: 0,
            blocked: false, fullyClosed: false, nothingToMove: true,
            heldTracks: [], movingTracks: [], leftovers: [], sobras: [], ...extra
        });
        if (!desiredDelta || desiredDelta <= 0 || !Array.isArray(cuts) || cuts.length === 0) {
            return vazio();
        }

        const ignoredSet = new Set(ignoredClipIds);
        const stayIds = new Set(options.stayIds || []);
        const gapByTrack = options.gapByTrack || null;
        const activeTracks = new Set(syncTracks);
        const fica = (c) => ignoredSet.has(c.id) || stayIds.has(c.id);

        // 1. Identificar todos os clipes a jusante (downstream) em pistas destravadas
        const downstreamIds = new Set();
        cuts.forEach(c => {
            if (!fica(c) && !this.isTrackLocked(c.track) && activeTracks.has(c.track) && (c.timelineStartFrame || 0) >= boundaryFrame - 1) {
                downstreamIds.add(c.id);
            }
        });

        // 2. Expandir para incluir parceiros vinculados (link_id), EXCETO se a pista do parceiro estiver travada com cadeado!
        let addedPartner = true;
        while (addedPartner) {
            addedPartner = false;
            cuts.forEach(c => {
                if (c.link_id && !fica(c) && !downstreamIds.has(c.id) && !this.isTrackLocked(c.track)) {
                    const hasMovingPartner = cuts.some(p => p.link_id === c.link_id && downstreamIds.has(p.id));
                    if (hasMovingPartner) {
                        downstreamIds.add(c.id);
                        addedPartner = true;
                    }
                }
            });
        }

        if (downstreamIds.size === 0) {
            return vazio();
        }

        const fimDe = (c) => (c.timelineStartFrame || 0) + Math.max(0, (c.outFrame || 0) - (c.inFrame || 0));

        // 3. Espaço de cada plano que anda: distância até a parede (fim do plano parado mais próximo antes dele,
        //    na mesma pista). Clipes apagados (ignored) não seguram ninguém; aparados (stay) seguram.
        const fixedByTrack = {};
        cuts.forEach(c => {
            if (!ignoredSet.has(c.id) && !downstreamIds.has(c.id)) {
                (fixedByTrack[c.track] = fixedByTrack[c.track] || []).push(c);
            }
        });

        const spaceByTrack = {};
        const paredeByTrack = {};
        const movingCuts = cuts.filter(c => downstreamIds.has(c.id));
        movingCuts.forEach(m => {
            const mStart = m.timelineStartFrame || 0;
            let parede = 0;
            let paredeId = null;
            (fixedByTrack[m.track] || []).forEach(f => {
                if ((f.timelineStartFrame || 0) <= mStart && fimDe(f) > parede) {
                    parede = fimDe(f);
                    paredeId = f.id;
                }
            });
            const space = Math.max(0, mStart - parede);
            if (space < (spaceByTrack[m.track] ?? Infinity)) paredeByTrack[m.track] = paredeId;
            spaceByTrack[m.track] = Math.min(spaceByTrack[m.track] ?? Infinity, space);
        });
        const movingTracks = Object.keys(spaceByTrack);

        // 4. Quanto se quer fechar: o maior vão liberado nas pistas que têm algo depois dele.
        //    Pista sem nada depois não tem vão a fechar (vão no fim não conta).
        //    Se nenhuma pista que perdeu material tem algo depois, não há vão a fechar: ninguém anda.
        let desired = desiredDelta;
        if (gapByTrack) {
            const gaps = movingTracks.filter(t => gapByTrack[t] > 0).map(t => gapByTrack[t]);
            if (gaps.length === 0) return vazio();
            desired = Math.min(desiredDelta, Math.max(...gaps));
        }

        // 5. Todas andam o mesmo: o menor espaço entre as pistas manda.
        const minSpace = Math.min(...movingTracks.map(t => spaceByTrack[t]));
        const actualDelta = Math.max(0, Math.min(desired, minSpace));
        const heldTracks = actualDelta < desired
            ? movingTracks.filter(t => spaceByTrack[t] === minSpace)
            : [];

        // 6. Aplicar o deslocamento atômico (preservando parceiros em pistas travadas e recalculando syncOffset)
        if (actualDelta > 0) {
            const fps = this.fps || 24;
            cuts.forEach(c => {
                if (downstreamIds.has(c.id)) {
                    c.timelineStartFrame = Math.max(0, (c.timelineStartFrame || 0) - actualDelta);
                    c.timeline_start = c.timelineStartFrame / fps;
                }
            });
            // Se um clipe moveu e seu parceiro vinculado ficou congelado em pista travada, atualiza syncOffset
            cuts.forEach(c => {
                if (downstreamIds.has(c.id) && c.link_id) {
                    const frozenPartner = cuts.find(p => p.id !== c.id && p.link_id === c.link_id && !downstreamIds.has(p.id));
                    if (frozenPartner) {
                        const v = this.trackKindOf(c.track) === "video" ? c : frozenPartner;
                        const a = this.trackKindOf(c.track) === "audio" ? c : frozenPartner;
                        if (v && a) {
                            a.syncOffset = ((a.timelineStartFrame || 0) - (a.inFrame || 0)) - ((v.timelineStartFrame || 0) - (v.inFrame || 0));
                        }
                    }
                }
            });
        }

        // 7. Vão que sobrou, por pista
        const leftovers = [];
        if (actualDelta < desired) {
            if (gapByTrack) {
                movingTracks.forEach(t => {
                    if (gapByTrack[t] > actualDelta) leftovers.push({ track: t, frames: gapByTrack[t] - actualDelta });
                });
            }
            if (leftovers.length === 0) leftovers.push({ track: null, frames: desired - actualDelta });
        }

        // 8. O mesmo vão, ancorado no plano que vem depois dele: é o que a lista "Para conferir" guarda
        const comVao = leftovers.filter(l => l.track).map(l => l.track);
        const sobras = [];
        if (actualDelta < desired) {
            (comVao.length ? comVao : movingTracks.filter(t => (options.pistasMexidas || []).includes(t))).forEach(t => {
                const proximo = movingCuts
                    .filter(c => c.track === t && (c.timelineStartFrame || 0) + actualDelta >= boundaryFrame - 1)
                    .sort((x, y) => (x.timelineStartFrame || 0) - (y.timelineStartFrame || 0))[0];
                if (!proximo) return;
                sobras.push({
                    track: t,
                    frames: leftovers.find(l => l.track === t)?.frames ?? (desired - actualDelta),
                    proximo: proximo.id,
                    acao: options.acao || "borda",
                    seguraram: heldTracks,
                    paredes: heldTracks.filter(h => paredeByTrack[h]).map(h => ({ track: h, clipId: paredeByTrack[h] }))
                });
            });
        }

        const report = {
            actualDelta,
            desiredDelta: desired,
            remaining: desired - actualDelta,
            blocked: actualDelta === 0 && desired > 0,
            fullyClosed: actualDelta === desired,
            nothingToMove: false,
            heldTracks,
            movingTracks,
            leftovers,
            sobras
        };
        this.lastRippleReport = report;
        return report;
    }

    /**
     * Texto do aviso para o resultado de uma operação de ripple (mesmo estilo do aviso ao fechar um vão clicado).
     * @param {Object|null} report - Relatório devolvido por applyRippleShift (ou somado por R com vários planos).
     * @param {string} [rotulo="Ripple"] - Nome da operação, no começo da frase.
     * @returns {{ level: "warning"|"info", text: string }|null} null quando fechou tudo (nada a avisar).
     */
    describeRippleReport(report, rotulo = "Ripple") {
        if (!report || report.nothingToMove || report.fullyClosed) return null;
        const quem = (report.heldTracks && report.heldTracks.length)
            ? ` A pista ${report.heldTracks.join(", ")} segurou: sem espaço para andar sem perder a sincronia.`
            : "";
        const onde = (report.leftovers || []).filter(l => l.track).map(l => `${textoQuadros(l.frames)} na pista ${l.track}`).join("; ");
        const sobra = onde ? ` Sobrou vão de ${onde}.` : ` Sobrou vão de ${textoQuadros(report.remaining)}.`;
        if (report.blocked) {
            return { level: "warning", text: `${rotulo} bloqueado: nada pôde andar.${quem}${sobra}` };
        }
        return { level: "warning", text: `${rotulo}: fechou ${report.actualDelta} de ${textoQuadros(report.desiredDelta)}.${quem}${sobra}` };
    }

    /**
     * Quais clipes andam num ripple que ABRE espaço (empurra para a direita): os que começam no ponto
     * (menos 1 quadro de tolerância) ou depois, em pista destravada com Sync Lock ligado, mais os pares
     * vinculados deles em pista destravada. `stayIds` e `ignoredClipIds` não andam.
     * @returns {Set<string>} IDs dos clipes que andam.
     */
    _clipesQueAndamNoRipple(cuts, syncTracks, boundaryFrame, ignoredClipIds = [], stayIds = []) {
        const ficam = new Set([...ignoredClipIds, ...stayIds]);
        const ativas = new Set(syncTracks);
        const andam = new Set();
        cuts.forEach(c => {
            if (!ficam.has(c.id) && !this.isTrackLocked(c.track) && ativas.has(c.track) && (c.timelineStartFrame || 0) >= boundaryFrame - 1) {
                andam.add(c.id);
            }
        });
        let achou = true;
        while (achou) {
            achou = false;
            cuts.forEach(c => {
                if (c.link_id && !ficam.has(c.id) && !andam.has(c.id) && !this.isTrackLocked(c.track)
                    && cuts.some(p => p.link_id === c.link_id && andam.has(p.id))) {
                    andam.add(c.id);
                    achou = true;
                }
            });
        }
        return andam;
    }

    /**
     * Quanto o ripple consegue EMPURRAR para a direita sem que um plano passe por cima de outro.
     * Só limita quando um plano que anda tem, na mesma pista, um plano parado depois dele
     * (acontece com par vinculado puxado de uma pista sem Sync Lock). Sem limite: Infinity.
     */
    rippleOpenCapacity(cuts, syncTracks, boundaryFrame, ignoredClipIds = [], options = {}) {
        const ignorados = new Set(ignoredClipIds);
        const andam = this._clipesQueAndamNoRipple(cuts, syncTracks, boundaryFrame, ignoredClipIds, options.stayIds || []);
        if (andam.size === 0) return Infinity;
        const fimDe = (c) => (c.timelineStartFrame || 0) + Math.max(0, (c.outFrame || 0) - (c.inFrame || 0));
        let capacidade = Infinity;
        const pistas = new Set(cuts.filter(c => andam.has(c.id)).map(c => c.track));
        pistas.forEach(track => {
            const movendo = cuts.filter(c => c.track === track && andam.has(c.id));
            const primeiro = Math.min(...movendo.map(c => c.timelineStartFrame || 0));
            const ultimoFim = Math.max(...movendo.map(fimDe));
            cuts.forEach(f => {
                if (f.track === track && !andam.has(f.id) && !ignorados.has(f.id) && (f.timelineStartFrame || 0) >= primeiro) {
                    capacidade = Math.min(capacidade, Math.max(0, (f.timelineStartFrame || 0) - ultimoFim));
                }
            });
        });
        return capacidade;
    }

    /**
     * Ripple que ABRE espaço: empurra para a direita, em `delta` quadros, tudo o que vem depois do ponto
     * nas pistas destravadas com Sync Lock ligado (e os pares vinculados deles). É o contrário de
     * applyRippleShift, e serve ao Ctrl + arrastar a borda quando o plano cresce.
     * Quem chama deve limitar `delta` por rippleOpenCapacity antes de esticar o plano.
     * @returns {{ actualDelta: number, desiredDelta: number, nothingToMove: boolean }}
     */
    applyRippleOpen(cuts, syncTracks, boundaryFrame, delta, ignoredClipIds = [], options = {}) {
        if (!delta || delta <= 0) return { actualDelta: 0, desiredDelta: 0, nothingToMove: true };
        const andam = this._clipesQueAndamNoRipple(cuts, syncTracks, boundaryFrame, ignoredClipIds, options.stayIds || []);
        if (andam.size === 0) return { actualDelta: 0, desiredDelta: delta, nothingToMove: true };
        const fps = this.fps || 24;
        cuts.forEach(c => {
            if (andam.has(c.id)) {
                c.timelineStartFrame = Math.max(0, (c.timelineStartFrame || 0) + delta);
                c.timeline_start = c.timelineStartFrame / fps;
            }
        });
        cuts.forEach(c => {
            if (andam.has(c.id) && c.link_id) {
                const parado = cuts.find(p => p.id !== c.id && p.link_id === c.link_id && !andam.has(p.id));
                if (parado) {
                    const v = this.trackKindOf(c.track) === "video" ? c : parado;
                    const a = this.trackKindOf(c.track) === "audio" ? c : parado;
                    if (v && a) a.syncOffset = ((a.timelineStartFrame || 0) - (a.inFrame || 0)) - ((v.timelineStartFrame || 0) - (v.inFrame || 0));
                }
            }
        });
        return { actualDelta: delta, desiredDelta: delta, nothingToMove: false };
    }

    /**
     * Ripple Delete de um Gap: fecha o espaço vazio puxando os clipes posteriores nas pistas sincronizadas,
     * respeitando rigorosamente a sincronia de mídias A/V vinculadas (link_id).
     */
    rippleDeleteGap(trackId, startFrame, durationFrames) {
        if (!durationFrames || durationFrames <= 0) return { actualDelta: 0, blocked: false, fullyClosed: false };
        if (this.isTrackLocked(trackId)) return { actualDelta: 0, blocked: true, fullyClosed: false };
        let result = { actualDelta: 0, blocked: false, fullyClosed: false };
        this.lastRippleReport = null;
        this.history.record(() => {
            const cuts = [...this._getCuts()];
            const syncTracks = this.getSyncLockedTrackIds();
            const targetTracks = Array.from(new Set([...syncTracks, trackId])).filter(tId => !this.isTrackLocked(tId));
            const boundaryFrame = startFrame + durationFrames;

            result = this.applyRippleShift(cuts, targetTracks, boundaryFrame, durationFrames, [], { gapByTrack: { [trackId]: durationFrames }, acao: "fechar_vao" });

            if (result.actualDelta > 0 || !result.blocked) {
                this.clearSelectedGap();
            }
            this._setCuts(cuts);
        });
        return result;
    }

    /**
     * Lift Delete de um clipe: apaga o clipe (e áudio vinculado em pista destravada) deixando o espaço vazio intacto.
     */
    liftDeleteClip(clipId) {
        const cuts = [...this._getCuts()];
        const idx = cuts.findIndex(c => c.id === clipId);
        if (idx === -1) return false;
        if (this.isTrackLocked(cuts[idx].track)) return false;

        this.history.record(() => {
            const clip = cuts[idx];
            const linkId = clip.link_id;
            if (linkId) {
                let lockedSurvivor = false;
                for (let i = cuts.length - 1; i >= 0; i--) {
                    if (cuts[i].link_id === linkId) {
                        if (this.isTrackLocked(cuts[i].track)) {
                            lockedSurvivor = true;
                        } else {
                            cuts.splice(i, 1);
                        }
                    }
                }
                if (lockedSurvivor) {
                    cuts.forEach(c => {
                        if (c.link_id === linkId) c.link_id = null;
                    });
                }
            } else {
                cuts.splice(idx, 1);
            }
            if (this.selectedClipId === clipId) this.selectedClipId = null;
            if (this.selectedClipIds) this.selectedClipIds.delete(clipId);
            this._setCuts(cuts);
        });
        return true;
    }

    /**
     * Ripple Delete de um clipe: apaga o clipe e fecha o buraco em todas as pistas com Sync Lock destravadas,
     * preservando rigorosamente pistas travadas com cadeado e a sincronia A/V.
     */
    rippleDeleteClip(clipId) {
        this.lastRippleReport = null;
        const cuts = [...this._getCuts()];
        const clip = cuts.find(c => c.id === clipId);
        if (!clip || this.isTrackLocked(clip.track)) return false;

        this.history.record(() => {
            const startFrame = clip.timelineStartFrame || 0;
            const durationFrames = clip.outFrame - clip.inFrame;
            const linkId = clip.link_id;
            const deletedIds = [];
            const gapByTrack = {};

            if (linkId) {
                let lockedSurvivor = false;
                for (let i = cuts.length - 1; i >= 0; i--) {
                    if (cuts[i].link_id === linkId) {
                        if (this.isTrackLocked(cuts[i].track)) {
                            lockedSurvivor = true;
                        } else {
                            deletedIds.push(cuts[i].id);
                            gapByTrack[cuts[i].track] = Math.max(gapByTrack[cuts[i].track] || 0, Math.max(0, cuts[i].outFrame - cuts[i].inFrame));
                            cuts.splice(i, 1);
                        }
                    }
                }
                if (lockedSurvivor) {
                    cuts.forEach(c => {
                        if (c.link_id === linkId) c.link_id = null;
                    });
                }
            } else {
                const idx = cuts.findIndex(c => c.id === clipId);
                if (idx !== -1) {
                    deletedIds.push(cuts[idx].id);
                    gapByTrack[cuts[idx].track] = Math.max(0, cuts[idx].outFrame - cuts[idx].inFrame);
                    cuts.splice(idx, 1);
                }
            }

            // Puxa os clipes posteriores nas pistas sincronizadas (e na pista editada, mesmo com Sync Lock
            // desligado), com proteção A/V e pistas travadas
            const syncTracks = this.getRipplePistas(Object.keys(gapByTrack));
            this.applyRippleShift(cuts, syncTracks, startFrame + durationFrames, durationFrames, deletedIds, { gapByTrack, acao: "apagar" });

            if (this.selectedClipId === clipId) this.selectedClipId = null;
            if (this.selectedClipIds) this.selectedClipIds.delete(clipId);
            this._setCuts(cuts);
        });
        return true;
    }

    /**
     * Ripple Trim / Ripple Delete até a posição da agulha (playhead), protegendo pistas travadas.
     */
    rippleTrimToPlayhead(side = "head", targetClipId = null) {
        this.lastRippleReport = null;
        const isHead = side === "head" || side === "left" || side === "prev";
        const playhead = this.playheadFrame;
        const cuts = [...this._getCuts()];
        if (cuts.length === 0) return false;

        if (targetClipId) {
            const explicitClip = cuts.find(item => item.id === targetClipId);
            if (!explicitClip || this.isTrackLocked(explicitClip.track)) return false;
        }

        // 1. Determina clipes candidatos em pistas destravadas
        let candidates = [];
        if (targetClipId) {
            const c = cuts.find(item => item.id === targetClipId);
            if (c && !this.isTrackLocked(c.track)) candidates.push(c);
        } else if (this.selectedClipIds && this.selectedClipIds.size > 0) {
            candidates = cuts.filter(c => this.selectedClipIds.has(c.id) && !this.isTrackLocked(c.track));
        } else if (this.selectedClipId) {
            const c = cuts.find(item => item.id === this.selectedClipId);
            if (c && !this.isTrackLocked(c.track)) candidates.push(c);
        }

        const coversPlayhead = (c) => {
            const start = c.timelineStartFrame || 0;
            const dur = (c.outFrame || 0) - (c.inFrame || 0);
            const end = start + dur;
            return start < playhead && playhead < end;
        };

        let intersecting = candidates.filter(coversPlayhead);

        // Se nenhum clipe selecionado intersecta a agulha, busca na pista ativa destravada ou pistas sincronizadas destravadas
        if (intersecting.length === 0) {
            if (this.selectedTrack && !this.isTrackLocked(this.selectedTrack)) {
                const trackClip = cuts.find(c => c.track === this.selectedTrack && coversPlayhead(c));
                if (trackClip) intersecting.push(trackClip);
            }
            if (intersecting.length === 0) {
                const syncTracks = this.getSyncLockedTrackIds();
                intersecting = cuts.filter(c => syncTracks.includes(c.track) && !this.isTrackLocked(c.track) && coversPlayhead(c));
            }
            if (intersecting.length === 0) {
                intersecting = cuts.filter(c => !this.isTrackLocked(c.track) && coversPlayhead(c));
            }
        }

        if (intersecting.length === 0) {
            // Se a agulha estiver em um gap selecionado de pista destravada e for corte de início
            if (isHead && this.selectedGap && !this.isTrackLocked(this.selectedGap.trackId)) {
                const gap = this.selectedGap;
                this.rippleDeleteGap(gap.trackId, gap.startFrame, gap.durationFrames);
                return true;
            }
            return false;
        }

        // Inclui parceiros vinculados (link_id) apenas se estiverem em pistas destravadas
        const targetIds = new Set(intersecting.map(c => c.id));
        cuts.forEach(c => {
            if (c.link_id && !this.isTrackLocked(c.track) && intersecting.some(t => t.link_id === c.link_id)) {
                targetIds.add(c.id);
            }
        });
        const finalTargets = cuts.filter(c => targetIds.has(c.id));

        this.history.record(() => {
            const fps = this.fps;
            const syncTracks = this.getRipplePistas(finalTargets.map(c => c.track));
            // Quanto cada pista liberou (o aparado fica como parede; só o que vem depois anda)
            const gapByTrack = {};

            if (isHead) {
                // --- RIPPLE TRIM DO INÍCIO ATÉ A AGULHA (Q) ---
                // O trecho [cStart .. playhead] é descartado, mantendo [playhead .. cEnd]
                let maxTrimDuration = 0;
                let minStart = Infinity;
                let maxEnd = -Infinity;

                finalTargets.forEach(c => {
                    const cStart = c.timelineStartFrame || 0;
                    const cDur = (c.outFrame || 0) - (c.inFrame || 0);
                    const cEnd = cStart + cDur;
                    if (cStart < playhead && playhead < cEnd) {
                        const delta = playhead - cStart;
                        if (delta > maxTrimDuration) maxTrimDuration = delta;
                        gapByTrack[c.track] = Math.max(gapByTrack[c.track] || 0, delta);
                        if (cStart < minStart) minStart = cStart;
                        if (cEnd > maxEnd) maxEnd = cEnd;

                        this.aplicarCabeca(c, c.inFrame, c.outFrame, delta);
                        // O clipe resultante recua para cStart (fechando o início descartado)
                        c.timelineStartFrame = cStart;
                        c.timeline_start = cStart / fps;
                    }
                });

                if (maxTrimDuration <= 0) return;

                // Desloca todos os clipes subsequentes nas pistas com Sync Lock ativo com proteção A/V
                this.applyRippleShift(cuts, syncTracks, minStart + maxTrimDuration, maxTrimDuration, [], { stayIds: Array.from(targetIds), gapByTrack, acao: "aparar" });

                this._setCuts(cuts);

                // Posiciona a agulha no início do clipe resultante
                if (minStart !== Infinity) {
                    this.setPlayheadFrame(minStart);
                }
            } else {
                // --- RIPPLE TRIM DA AGULHA ATÉ O FIM (W) ---
                // O trecho [playhead .. cEnd] é descartado, mantendo [cStart .. playhead]
                let maxTrimDuration = 0;
                let minStart = Infinity;
                let maxEnd = -Infinity;

                finalTargets.forEach(c => {
                    const cStart = c.timelineStartFrame || 0;
                    const cDur = (c.outFrame || 0) - (c.inFrame || 0);
                    const cEnd = cStart + cDur;
                    if (cStart < playhead && playhead < cEnd) {
                        const delta = cEnd - playhead;
                        if (delta > maxTrimDuration) maxTrimDuration = delta;
                        gapByTrack[c.track] = Math.max(gapByTrack[c.track] || 0, delta);
                        if (cStart < minStart) minStart = cStart;
                        if (cEnd > maxEnd) maxEnd = cEnd;

                        this.aplicarCauda(c, c.inFrame, c.outFrame, (playhead - cStart) - cDur);
                        c.timelineStartFrame = cStart;
                        c.timeline_start = cStart / fps;
                    }
                });

                if (maxTrimDuration <= 0) return;

                // Desloca todos os clipes subsequentes nas pistas com Sync Lock ativo com proteção A/V
                this.applyRippleShift(cuts, syncTracks, playhead, maxTrimDuration, [], { stayIds: Array.from(targetIds), gapByTrack, acao: "aparar" });

                this._setCuts(cuts);

                // A agulha permanece na posição do playhead
                this.setPlayheadFrame(playhead);
            }
        });

        return true;
    }

    /**
     * Inserção com Ripple: insere um clipe abrindo espaço nas pistas sincronizadas.
     */
    insertClipWithRipple(clipData, targetFrame, targetTrackId) {
        if (this.isTrackLocked(targetTrackId)) return null;
        // Captura se a timeline estava vazia ANTES da inserção (Auto-Zoom Inteligente)
        const wasEmptyTimeline = (this._getCuts() || []).length === 0;
        this.history.record(() => {
            const durationFrames = clipData.outFrame - clipData.inFrame;
            const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
            const audioTrackId = this.pairedAudioTrackId(targetTrackId);
            const linkId = audioTrackId ? `link_${stamp}` : null;

            // 1. Abre espaço: mesma regra da inserção com vírgula (rippleInsertEmPistasSincronizadas).
            //    Empurra as pistas de destino e toda pista destravada com Sync Lock ligado; um plano que
            //    atravessa o ponto é partido (nada fica por cima do plano novo).
            const destinos = [targetTrackId];
            if (audioTrackId && !isSyntheticGeneratorClip(clipData)) destinos.push(audioTrackId);
            const cuts = this.rippleInsertEmPistasSincronizadas(destinos, targetFrame, durationFrames, [], this.conformCuts(this._getCuts()), new Map());

            // 2. Insere clipe de vídeo e áudio vinculado

            const isPhoto = clipData.type === "photo";
            if (!isPhoto && clipData.video_id && String(clipData.video_id).startsWith("subclip_")) {
                const subclips = (typeof window.getProjectSubclips === "function") ? window.getProjectSubclips() : [];
                const foundSub = subclips.find(s => String(s.id) === String(clipData.video_id));
                if (foundSub && foundSub.parent_video_id) {
                    clipData.is_subclip = true;
                    clipData.subclip_id = clipData.video_id;
                    clipData.parent_video_id = foundSub.parent_video_id;
                    clipData.video_id = foundSub.parent_video_id;
                    if (!clipData.name) clipData.name = foundSub.name || foundSub.title;
                    if (clipData.hard_boundaries === undefined) clipData.hard_boundaries = !!foundSub.hard_boundaries;
                }
            }
            let clipRot = clipData.rotation;
            if (clipRot === undefined) {
                const media = isPhoto
                    ? (this._getMediaCatalog().allPhotos || []).find(p => String(p.id) === String(clipData.photo_id))
                    : (this._getMediaCatalog().allVideos || []).find(v => String(v.id) === String(clipData.video_id));
                const activeMedia = isPhoto ? (this._getMediaCatalog().activePhoto || null) : (this._getMediaCatalog().activeVideo || null);
                const mediaId = isPhoto ? clipData.photo_id : clipData.video_id;
                const activeRot = (activeMedia && String(activeMedia.id) === String(mediaId)) ? activeMedia.rotation : 0;
                clipRot = (media && media.rotation) ? media.rotation : (activeRot || 0);
            }
            const rotVal = ((Math.round(Number(clipRot) || 0) % 360) + 360) % 360;
            let clipEffects = clipData.effects ? [...clipData.effects] : (isPhoto ? [{ type: "fit", mode: "fit" }] : []);
            if (rotVal !== 0 && !clipEffects.some(e => e.type === "transform")) {
                clipEffects.push({ type: "transform", rotation: rotVal, scale: 1, x: 0, y: 0 });
            }

            const newClip = {
                ...clipData,
                id: clipData.id || `cut_${stamp}`,
                track: targetTrackId,
                timelineStartFrame: targetFrame,
                timeline_start: targetFrame / this.fps,
                link_id: linkId,
                rotation: rotVal,
                effects: clipEffects
            };
            cuts.push(newClip);

            const isSyntheticGenerator = isSyntheticGeneratorClip(clipData);

            if (audioTrackId && !isSyntheticGenerator) {
                cuts.push({
                    ...clipData,
                    id: `cut_${stamp}_a`,
                    track: audioTrackId,
                    timelineStartFrame: targetFrame,
                    timeline_start: targetFrame / this.fps,
                    link_id: linkId
                });
            }

            this._setCuts(cuts);
        });

        // Auto-Zoom Inteligente: o primeiro clipe de uma timeline vazia nasce legível
        if (wasEmptyTimeline) this.zoomToFit();
    }

    // ── SETTERS REATIVOS BÁSICOS ────────────────────────────────────────

    /**
     * Define o FPS do projeto/timeline.
     */
    setFps(val) {
        this.fps = Number(val) || 24;
        this._emit("timelineFpsChanged", this.fps);
    }

    /**
     * Define o nível de zoom (em pixels por frame).
     * Permite zoom contínuo de visão macro (0.01px/f) até o nível de frames individuais (80px/f).
     */
    setZoom(val) {
        const minZ = this.minZoom || 0.01;
        const maxZ = this.maxZoom || 80.0;
        const targetZoom = Math.max(minZ, Math.min(maxZ, Number(val) || 0.5));
        if (this._isFitted && Math.abs(this.zoom - targetZoom) > 0.005) {
            this._isFitted = false;
        }
        this.zoom = targetZoom;
        this._emit("timelineZoomChanged", this.zoom);
    }

    /**
     * Alterna o zoom da timeline para enquadrar perfeitamente toda a sequência na tela (Zoom to Fit).
     * Se já estiver enquadrado, restaura o nível de zoom e scroll anteriores (Toggle NLE clássico).
     * @param {number} [viewportWidth] Largura útil visível da timeline em pixels (CSS pixels).
     * @returns {boolean} Retorna true se a ação foi executada.
     */
    zoomToFit(viewportWidth) {
        let vw = (typeof viewportWidth === "number" && viewportWidth > 0) ? viewportWidth : 0;
        if (!vw && typeof window !== "undefined") {
            vw = window.timelineRenderer?.width || window.timelineInteraction?.canvas?.clientWidth || 0;
        }
        if (!vw) vw = 1000;

        const totalDuration = this.getDurationFrames();

        // Se a timeline estiver vazia (sem clipes), restaura para o zoom padrão 0.5 e scroll 0
        if (totalDuration <= 0) {
            this.setZoom(0.5);
            this.setScrollLeftFrame(0);
            this._isFitted = false;
            this._preFitState = null;
            return true;
        }

        const minZ = this.minZoom || 0.01;
        const maxZ = this.maxZoom || 80.0;

        // Margem confortável à direita (5% da viewport ou até 60px) para não colar o último corte na borda direita
        const marginPx = Math.min(60, Math.max(20, vw * 0.05));
        const usableWidth = Math.max(20, vw - marginPx);
        const fitZoom = Math.max(minZ, Math.min(maxZ, usableWidth / totalDuration));

        // Mecanismo de Toggle NLE (Premiere Pro "\" / DaVinci Resolve Shift+Z):
        // Se a timeline já estiver ajustada e o scroll no início, restaura o zoom de trabalho anterior
        const isCurrentlyFitted = this._isFitted && Math.abs(this.zoom - fitZoom) < 0.005 && this.scrollLeftFrame === 0;

        if (isCurrentlyFitted && this._preFitState) {
            const prevZoom = this._preFitState.zoom;
            const prevScroll = this._preFitState.scrollLeftFrame;
            this._isFitted = false;
            this.setZoom(prevZoom);
            this.setScrollLeftFrame(prevScroll);
        } else {
            this._preFitState = {
                zoom: this.zoom,
                scrollLeftFrame: this.scrollLeftFrame
            };
            this.setZoom(fitZoom);
            this.setScrollLeftFrame(0);
            this._isFitted = true;
        }

        this._emit("timelineZoomFitted", { isFitted: this._isFitted, zoom: this.zoom });
        return true;
    }

    /**
     * Retorna a largura útil da viewport visível da timeline em pixels (CSS pixels).
     */
    getViewportWidth() {
        let vw = 0;
        if (typeof window !== "undefined") {
            vw = window.timelineRenderer?.width || window.timelineInteraction?.canvas?.clientWidth || this.lastViewportWidth || 0;
        }
        return (typeof vw === "number" && vw > 0) ? vw : 1000;
    }

    /**
     * Define o scroll horizontal em frames (suporta decimais para interpolação suave em 60fps).
     */
    setScrollLeftFrame(val) {
        const target = typeof val === "number" ? Math.max(0, val) : 0;
        if (Math.abs(this.scrollLeftFrame - target) < 0.0001) return;
        this.scrollLeftFrame = target;
        this._emit("timelineScrollChanged", this.scrollLeftFrame);
    }

    /**
     * Verifica e rola a timeline para acompanhar a agulha de reprodução.
     * Suporta 'page' (padrão NLE com margem de 5%) e 'smooth' (interpolação ease na âncora configurável).
     * @param {boolean} [isPlayback=false] Se está sendo chamado dentro do loop ativo de reprodução
     * @returns {boolean} True se a timeline foi rolada
     */
    checkFollowPlayhead(isPlayback = false) {
        if (!this.followPlayhead) return false;

        const vw = this.getViewportWidth();
        const zoom = Math.max(0.0001, this.zoom || 0.5);
        const visibleFrames = vw / zoom;
        const scrollLeft = this.scrollLeftFrame;
        const playhead = this.playheadFrame;
        const totalDuration = this.getDurationFrames();

        // Se a timeline inteira couber perfeitamente na viewport sem scroll, nada a fazer
        if (totalDuration <= visibleFrames && scrollLeft === 0 && playhead <= visibleFrames) {
            return false;
        }

        if (this.followPlayheadMode === "page") {
            const rightEdge = scrollLeft + visibleFrames;
            // Avanço para frente: playhead atingiu ou ultrapassou a margem direita visível
            if (playhead >= rightEdge) {
                // Posiciona a agulha com margem de segurança visual de 5% no início da nova página
                const leadIn = Math.max(0, Math.round(visibleFrames * 0.05));
                const newScroll = Math.max(0, Math.round(playhead - leadIn));
                this.setScrollLeftFrame(newScroll);
                return true;
            }
            // Retrocesso (ex: J-K-L reverso): playhead retrocedeu antes da margem esquerda visível
            if (playhead < scrollLeft) {
                // Posiciona a agulha próxima à margem direita da página anterior (95%)
                const newScroll = Math.max(0, Math.round(playhead - visibleFrames * 0.95));
                this.setScrollLeftFrame(newScroll);
                return true;
            }
        } else if (this.followPlayheadMode === "smooth") {
            const anchor = Math.max(0.3, Math.min(0.7, this.smoothScrollAnchor || 0.5));
            const anchorFrames = visibleFrames * anchor;
            const targetScroll = Math.max(0, playhead - anchorFrames);

            // Se o playhead ainda estiver antes da âncora e o scroll estiver no início, não rola
            if (playhead < anchorFrames && scrollLeft === 0) {
                return false;
            }

            const diff = targetScroll - scrollLeft;
            if (Math.abs(diff) > 0.01) {
                // Interpolação suave com amortecimento exponencial (lerp / ease)
                const easeFactor = isPlayback ? 0.20 : 0.40;
                const nextScroll = scrollLeft + (diff * easeFactor);
                this.setScrollLeftFrame(nextScroll);
                return true;
            }
        }

        return false;
    }

    /**
     * Ajusta interativamente a âncora do modo suave e posiciona a agulha na tela
     * para fornecer feedback visual instantâneo durante o arraste do slider.
     * @param {number} fraction Posição fracionária (0.3 a 0.7)
     */
    previewSmoothScrollAnchor(fraction) {
        const anchor = Math.max(0.3, Math.min(0.7, fraction));
        this.setSmoothScrollAnchor(anchor);

        const vw = this.getViewportWidth();
        const zoom = Math.max(0.0001, this.zoom || 0.5);
        const visibleFrames = vw / zoom;
        const scrollLeft = this.scrollLeftFrame;

        // Posiciona a agulha exatamente na linha da âncora na viewport atual
        const targetFrame = Math.max(0, Math.round(scrollLeft + (visibleFrames * anchor)));
        this.setPlayheadFrame(targetFrame);
    }

    /**
     * Rola imediatamente a visualização da timeline para enquadrar a agulha.
     * @param {"center"|"left"|"right"} [align="center"] Alinhamento desejado na tela
     */
    scrollToPlayhead(align = "center") {
        const vw = this.getViewportWidth();
        const zoom = Math.max(0.0001, this.zoom || 0.5);
        const visibleFrames = vw / zoom;
        let offsetFraction = 0.5;
        if (align === "left") offsetFraction = 0.05;
        else if (align === "right") offsetFraction = 0.95;

        const newScroll = Math.max(0, Math.round(this.playheadFrame - (visibleFrames * offsetFraction)));
        this.setScrollLeftFrame(newScroll);
    }

    /**
     * Re-clampeia o scrollTop baseado na altura total atual das pistas e na viewport.
     */
    clampScrollTop(viewportHeight = this.lastViewportHeight || 0) {
        if (viewportHeight > 0) this.lastViewportHeight = viewportHeight;
        const vh = this.lastViewportHeight || 0;
        const maxScroll = Math.max(0, this.totalTracksHeight() - vh);
        const clamped = Math.max(0, Math.min(maxScroll, this.scrollTop));
        if (clamped !== this.scrollTop) {
            this.scrollTop = clamped;
            this._emit("timelineVScrollChanged", this.scrollTop);
        }
    }

    /**
     * Define o scroll vertical das pistas em pixels.
     */
    setScrollTop(val, viewportHeight = this.lastViewportHeight || 0) {
        if (viewportHeight > 0) this.lastViewportHeight = viewportHeight;
        const vh = this.lastViewportHeight || 0;
        const maxScroll = Math.max(0, this.totalTracksHeight() - vh);
        this.scrollTop = Math.max(0, Math.min(maxScroll, val));
        this._emit("timelineScrollChanged", this.scrollLeftFrame);
        this._emit("timelineVScrollChanged", this.scrollTop);
    }

    /**
     * Define a posição do playhead.
     */
    setPlayheadFrame(val) {
        const newFrame = Math.max(0, val);
        if (this.playheadFrame === newFrame) return;
        this.playheadFrame = newFrame;
        this._emit("timelinePlayheadChanged", this.playheadFrame);
        if (this.selectionFollowsPlayhead) {
            this.syncSelectionToPlayhead();
        }
    }

    /**
     * Localiza o clipe sob o playhead (respeitando pista ativa, V1 ou pistas destravadas).
     */
    getClipAtPlayhead(playhead = this.playheadFrame, preferredTrack = this.selectedTrack) {
        const cuts = this._getCuts() || [];
        const fps = this.fps || 24;
        const coversPlayhead = (c) => {
            const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
            const dur = (c.outFrame !== undefined ? c.outFrame : 0) - (c.inFrame !== undefined ? c.inFrame : 0);
            const end = start + dur;
            return playhead >= start && playhead < end;
        };

        const unlockedTracks = new Set(
            (this.tracks || []).filter(t => !t.locked && t.kind !== "ai").map(t => t.id)
        );

        // a) Pista preferida / focada
        if (preferredTrack && unlockedTracks.has(preferredTrack)) {
            const hit = cuts.find(c => c.track === preferredTrack && coversPlayhead(c));
            if (hit) return hit;
        }

        // b) V1
        if (unlockedTracks.has("V1")) {
            const v1Hit = cuts.find(c => c.track === "V1" && coversPlayhead(c));
            if (v1Hit) return v1Hit;
        }

        // c) Qualquer pista de vídeo destravada
        const videoHit = cuts.find(c => unlockedTracks.has(c.track) && c.track && c.track.startsWith("V") && coversPlayhead(c));
        if (videoHit) return videoHit;

        // d) Qualquer outra pista destravada (jamais retorna pista travada mesmo se todas estiverem travadas)
        const anyHit = cuts.find(c => unlockedTracks.has(c.track) && coversPlayhead(c));
        return anyHit || null;
    }

    /**
     * Localiza todos os clipes sob o playhead em pistas destravadas.
     */
    getAllClipsAtPlayhead(playhead = this.playheadFrame) {
        const cuts = this._getCuts() || [];
        const fps = this.fps || 24;
        const coversPlayhead = (c) => {
            const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
            const dur = (c.outFrame !== undefined ? c.outFrame : 0) - (c.inFrame !== undefined ? c.inFrame : 0);
            const end = start + dur;
            return playhead >= start && playhead < end;
        };

        const unlockedTracks = new Set(
            (this.tracks || []).filter(t => !t.locked && t.kind !== "ai").map(t => t.id)
        );

        return cuts.filter(c => unlockedTracks.has(c.track) && coversPlayhead(c));
    }

    /**
     * Localiza um gap (espaço vazio) sob o playhead na trilha alvo ou em V1.
     */
    getGapAtPlayhead(playhead = this.playheadFrame, preferredTrack = this.selectedTrack) {
        const cuts = this._getCuts() || [];
        let trackId = null;
        if (preferredTrack && this.tracks.some(t => t.id === preferredTrack && !t.locked && t.kind !== "ai")) {
            trackId = preferredTrack;
        } else {
            const v1Open = this.tracks.find(t => t.id === "V1" && !t.locked);
            const anyOpen = this.tracks.find(t => t.kind !== "ai" && !t.locked);
            trackId = v1Open ? v1Open.id : (anyOpen ? anyOpen.id : null);
        }
        if (!trackId) return null;
        const trackCuts = cuts
            .filter(c => c.track === trackId)
            .sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));

        let cursor = 0;
        for (const c of trackCuts) {
            const start = c.timelineStartFrame || 0;
            const dur = (c.outFrame || 0) - (c.inFrame || 0);
            if (playhead >= cursor && playhead < start) {
                return { trackId, startFrame: cursor, endFrame: start, durationFrames: start - cursor };
            }
            cursor = Math.max(cursor, start + dur);
        }
        return null;
    }

    /**
     * Sincroniza a seleção da timeline com o clipe sob a agulha quando selectionFollowsPlayhead está ativo.
     */
    syncSelectionToPlayhead() {
        const clip = this.getClipAtPlayhead();
        if (clip) {
            if (this.selectedClipId !== clip.id) {
                this.selectClip(clip.id);
            }
        } else {
            if (this.selectedClipId) {
                this.clearClipSelection();
            }
        }
    }

    /** Carrega a preferência de 'Seleção Acompanha a Agulha' do localStorage (default: true). */
    loadSelectionFollowsPlayhead() {
        if (this.headless) return true;
        try {
            if (typeof localStorage !== "undefined") {
                const saved = localStorage.getItem("capiau_timeline_selection_follows_playhead");
                if (saved !== null) return saved === "true";
            }
        } catch (_) {}
        return true;
    }

    /**
     * Alterna o modo 'Selection Follows Playhead'.
     * @param {boolean} [enabled] - Força estado específico se fornecido.
     * @returns {boolean} Novo estado.
     */
    toggleSelectionFollowsPlayhead(enabled) {
        this.selectionFollowsPlayhead = (enabled !== undefined) ? !!enabled : !this.selectionFollowsPlayhead;
        try {
            if (typeof localStorage !== "undefined") {
                if (!this.headless) localStorage.setItem("capiau_timeline_selection_follows_playhead", String(this.selectionFollowsPlayhead));
            }
        } catch (_) {}
        if (this.selectionFollowsPlayhead) {
            this.syncSelectionToPlayhead();
        }
        this._emit("timelineSelectionFollowsPlayheadChanged", this.selectionFollowsPlayhead);
        return this.selectionFollowsPlayhead;
    }

    /**
     * Alterna o estado ativo/desativado (disabled / mute / bypass) do clipe selecionado ou sob a agulha.
     */
    toggleClipDisabled(clipId) {
        const cuts = this._getCuts() || [];
        let targetId = clipId || this.selectedClipId;
        if (!targetId && this.selectedClipIds && this.selectedClipIds.size > 0) {
            targetId = Array.from(this.selectedClipIds)[0];
        }
        if (!targetId) {
            const hit = this.getClipAtPlayhead();
            if (hit) targetId = hit.id;
        }
        if (!targetId) return null;

        const clip = cuts.find(c => c.id === targetId);
        if (!clip || this.isTrackLocked(clip.track)) return null;

        const newState = !clip.disabled;
        const targets = [clip];
        if (clip.link_id) {
            const partner = cuts.find(c => c.link_id === clip.link_id && c.id !== clip.id);
            if (partner && !this.isTrackLocked(partner.track)) targets.push(partner);
        }

        const hist = this.history || (typeof TIMELINE_HISTORY !== "undefined" ? TIMELINE_HISTORY : (typeof window !== "undefined" ? window.TIMELINE_HISTORY : null));
        if (hist && typeof hist.record === "function") {
            hist.record(() => {
                targets.forEach(t => { t.disabled = newState; });
                this._setCuts(cuts);
            });
        } else {
            targets.forEach(t => { t.disabled = newState; });
            this._setCuts(cuts);
        }

        this._emit("timelineCutsUpdated", this._getCuts());
        return { clip, newState };
    }

    /**
     * Retorna a duração total da timeline em frames (posição final do último clipe).
     * @returns {number}
     */
    getDurationFrames() {
        const cuts = this._getCuts() || [];
        let maxFrame = 0;
        cuts.forEach(cut => {
            const start = typeof cut.timelineStartFrame === "number" ? cut.timelineStartFrame : Math.round((cut.timeline_start || 0) * this.fps);
            const inF = cut.inFrame !== undefined ? cut.inFrame : Math.round((cut.in || 0) * this.fps);
            const outF = cut.outFrame !== undefined ? cut.outFrame : Math.round((cut.out || 0) * this.fps);
            const dur = Math.max(0, outF - inF);
            const end = start + dur;
            if (end > maxFrame) maxFrame = end;
        });
        return maxFrame;
    }

    /**
     * Retorna todos os pontos de corte da timeline (inícios e fins de cada clipe, além do frame 0),
     * ordenados de forma crescente e sem duplicatas.
     * @returns {number[]}
     */
    getAllEditPointFrames() {
        const cuts = this._getCuts() || [];
        const points = new Set([0]);
        cuts.forEach(cut => {
            const start = typeof cut.timelineStartFrame === "number" ? cut.timelineStartFrame : Math.round((cut.timeline_start || 0) * this.fps);
            const inF = cut.inFrame !== undefined ? cut.inFrame : Math.round((cut.in || 0) * this.fps);
            const outF = cut.outFrame !== undefined ? cut.outFrame : Math.round((cut.out || 0) * this.fps);
            const dur = Math.max(0, outF - inF);
            if (typeof start === "number" && !isNaN(start) && start >= 0) {
                const s = Math.round(start);
                points.add(s);
                points.add(Math.round(s + dur));
            }
        });
        return Array.from(points).sort((a, b) => a - b);
    }

    /**
     * Retorna todos os frames de início dos clipes presentes na timeline.
     * Mantido para compatibilidade.
     * @returns {number[]}
     */
    getAllClipStartFrames() {
        return this.getAllEditPointFrames();
    }

    /**
     * Retorna o ponto de corte anterior (início ou fim de clipe) ao frame informado.
     * Se o playhead já estiver no primeiro ponto ou antes, retorna 0 (início da timeline).
     * @param {number} currentFrame
     * @returns {number}
     */
    getPrevEditPointFrame(currentFrame = this.playheadFrame) {
        const points = this.getAllEditPointFrames();
        const cur = Math.round(currentFrame);
        const prev = points.filter(p => p < cur);
        if (prev.length > 0) {
            return prev[prev.length - 1];
        }
        return 0;
    }

    getPrevClipStartFrame(currentFrame = this.playheadFrame) {
        return this.getPrevEditPointFrame(currentFrame);
    }

    /**
     * Retorna o próximo ponto de corte (início ou fim de clipe) posterior ao frame informado.
     * Se não houver corte seguinte, retorna a duração total da timeline (fim do último clipe).
     * @param {number} currentFrame
     * @returns {number}
     */
    getNextEditPointFrame(currentFrame = this.playheadFrame) {
        const points = this.getAllEditPointFrames();
        const cur = Math.round(currentFrame);
        const next = points.find(p => p > cur);
        if (next !== undefined) {
            return next;
        }
        const totalDur = this.getDurationFrames();
        return cur < totalDur ? totalDur : cur;
    }

    getNextClipStartFrame(currentFrame = this.playheadFrame) {
        return this.getNextEditPointFrame(currentFrame);
    }

    /**
     * Move a agulha (playhead) para o ponto de corte anterior (início/fim de clipe ou início da timeline).
     * @returns {number} O frame para onde a agulha foi movida.
     */
    moveToPrevEditPoint() {
        const targetFrame = this.getPrevEditPointFrame(this.playheadFrame);
        this.setPlayheadFrame(targetFrame);
        return targetFrame;
    }

    moveToPrevClipStart() {
        return this.moveToPrevEditPoint();
    }

    /**
     * Move a agulha (playhead) para o próximo ponto de corte (início/fim de clipe ou fim da timeline).
     * @returns {number} O frame para onde a agulha foi movida.
     */
    moveToNextEditPoint() {
        const targetFrame = this.getNextEditPointFrame(this.playheadFrame);
        this.setPlayheadFrame(targetFrame);
        return targetFrame;
    }

    moveToNextClipStart() {
        return this.moveToNextEditPoint();
    }

    // ── CLIPES ──────────────────────────────────────────────────────────

    /**
     * Retorna a duração máxima em frames da mídia bruta do clipe.
     * Para mídias com fim determinado (vídeo, áudio), retorna o número total de frames.
     * Para fotos e títulos (geradores estáticos), retorna Infinity.
     * @param {Object} clip - Corte da timeline.
     * @returns {number} Duração máxima em frames ou Infinity.
     */
    getMaxMediaFrames(clip) {
        if (!clip) return Infinity;
        if (clip.is_freeze || clip.type === "photo" || clip.photo_id || clip.type === "text" || clip.textCategory) {
            return Infinity;
        }
        const fps = this.fps || 24;
        if (clip.hard_boundaries && clip.is_subclip) {
            if (clip.subclip_out_frame !== undefined && clip.subclip_out_frame !== null && Number.isFinite(clip.subclip_out_frame)) {
                return clip.subclip_out_frame;
            }
            if (clip.subclip_out !== undefined && clip.subclip_out !== null && Number.isFinite(clip.subclip_out)) {
                return Math.round(clip.subclip_out * fps);
            }
        }
        if (clip.mediaDurationFrames !== undefined && clip.mediaDurationFrames !== null && Number.isFinite(clip.mediaDurationFrames)) {
            return clip.mediaDurationFrames;
        }
        if (clip.sourceDuration !== undefined && clip.sourceDuration !== null && Number.isFinite(clip.sourceDuration)) {
            return Math.round(clip.sourceDuration * fps);
        }
        if (clip.media_duration !== undefined && clip.media_duration !== null && Number.isFinite(clip.media_duration)) {
            return Math.round(clip.media_duration * fps);
        }
        if (clip.video_id && Array.isArray(this._getMediaCatalog().allVideos)) {
            const v = this._getMediaCatalog().allVideos.find(vid => String(vid.id) === String(clip.video_id));
            if (v && v.duration && Number.isFinite(v.duration)) {
                return Math.round(v.duration * fps);
            }
        }
        return Infinity;
    }

    // ── TEMPO DE FONTE EM CLIPES COM VELOCIDADE / REVERSO ─────────────────────
    //
    // Invariante (o mesmo que changeClipSpeed cria e que o player toca):
    //   inFrame  = in * fps                      (frame da FONTE onde o trecho começa)
    //   outFrame - inFrame                       = duração na TIMELINE
    //   out      = in + (outFrame - inFrame)/fps * speed   (fim do trecho na fonte)
    // Player: fonte = in + (t - início) * speed; no reverso, fonte = out - (t - início) * speed.
    //
    // Antes, trim/split/rolling/slide aplicavam o delta de TIMELINE direto no inFrame e
    // gravavam in = inFrame/fps e out = outFrame/fps: num clipe a 2x, cortar 10 frames da
    // cabeça andava só 10 frames na fonte (o conteúdo "escorregava") e o out ficava errado
    // (o reverso tocava o trecho errado). Com speed 1 e sem reverso, as funções abaixo dão
    // exatamente o mesmo resultado de antes.

    velocidadeDoClipe(c) {
        const s = Number(c && c.speed);
        return (Number.isFinite(s) && s > 0) ? s : 1;
    }

    clipeTemRetime(c) {
        return !!c && (!!c.reverse || Math.abs(this.velocidadeDoClipe(c) - 1) > 1e-9);
    }

    /** Recalcula `out` (segundos da fonte) a partir de in + duração * speed. */
    sincronizarOutDoClipe(c) {
        if (!c) return;
        const fps = this.fps || 24;
        if (!this.clipeTemRetime(c)) {
            c.out = (c.outFrame || 0) / fps;
            return;
        }
        c.out = (c.in || 0) + (((c.outFrame || 0) - (c.inFrame || 0)) / fps) * this.velocidadeDoClipe(c);
    }

    _clonarValorJson(valor, fallback = undefined) {
        if (valor === undefined || valor === null) return fallback;
        try {
            return JSON.parse(JSON.stringify(valor));
        } catch (_) {
            return fallback;
        }
    }

    _deslocarFaixasAudio(cut, deltaS) {
        if (!cut || !cut.keyframes || !Number.isFinite(deltaS) || Math.abs(deltaS) <= 1e-12) return;
        const kfs = this._clonarValorJson(cut.keyframes, {});
        let mudou = false;
        if (typeof deslocarFaixa !== "function") return;
        for (const canal of ["volume", "volume_nivelador"]) {
            if (Array.isArray(kfs[canal]) && kfs[canal].length > 0) {
                kfs[canal] = deslocarFaixa(kfs[canal], deltaS);
                mudou = true;
            }
        }
        if (mudou) cut.keyframes = kfs;
    }

    _dividirFaixasAudio(leftCut, rightCut, tauS) {
        if (!leftCut || !rightCut) return;
        const rightKfs = rightCut.keyframes ? this._clonarValorJson(rightCut.keyframes, {}) : {};
        if (leftCut.keyframes_meta !== undefined) {
            rightCut.keyframes_meta = this._clonarValorJson(leftCut.keyframes_meta, {});
        }
        if (leftCut.keyframes && typeof dividirFaixa === "function") {
            const leftKfs = this._clonarValorJson(leftCut.keyframes, {});
            for (const canal of ["volume", "volume_nivelador"]) {
                if (Array.isArray(leftKfs[canal]) && leftKfs[canal].length > 0) {
                    const { esquerda, direita } = dividirFaixa(leftKfs[canal], tauS);
                    leftKfs[canal] = esquerda;
                    rightKfs[canal] = direita;
                }
            }
            leftCut.keyframes = leftKfs;
        }
        rightCut.keyframes = rightKfs;
    }

    clonarClipe(cut, overrides = {}) {
        if (!cut) return null;
        const clone = deepCloneSequenceValue(cut, { ...cut });
        if (!clone.keyframes || typeof clone.keyframes !== "object") {
            clone.keyframes = {};
        }
        if (cut.keyframes_meta !== undefined) {
            clone.keyframes_meta = deepCloneSequenceValue(cut.keyframes_meta, {});
        }
        return { ...clone, ...overrides };
    }

    duplicateClip(clipId, options = {}) {
        const cuts = [...this._getCuts()];
        const src = cuts.find(c => c.id === clipId);
        if (!src) return null;
        const trackObj = this.getTrack(src.track);
        if (trackObj && trackObj.locked) return null;
        const fps = this.fps || 24;
        const durFrames = (src.outFrame || 0) - (src.inFrame || 0);
        const srcStart = src.timelineStartFrame !== undefined ? src.timelineStartFrame : Math.round((src.timeline_start || 0) * fps);
        const targetStart = options.timelineStartFrame !== undefined ? options.timelineStartFrame : (srcStart + durFrames);
        const targetTrack = options.track || src.track;
        let created = null;
        this.history.record(() => {
            const nextCuts = [...this._getCuts()];
            created = this.clonarClipe(src, {
                id: options.id || `cut_${Date.now()}_${Math.floor(Math.random() * 900 + 100)}_${src.id.endsWith("_a") ? "a" : "v"}`,
                track: targetTrack,
                timelineStartFrame: targetStart,
                timeline_start: targetStart / fps,
                link_id: options.link_id !== undefined ? options.link_id : null,
            });
            nextCuts.push(created);
            this._setCuts(nextCuts);
        });
        return created;
    }

    /**
     * Corta (d > 0) ou estende (d < 0) a CABEÇA do clipe em `d` frames de timeline,
     * a partir da base (inFrame/outFrame do início da operação). Não mexe na posição.
     */
    aplicarCabeca(c, baseIn, baseOut, d, opcoes = {}) {
        const fps = this.fps || 24;
        if (!this.clipeTemRetime(c)) {
            c.inFrame = baseIn + d;
            c.in = c.inFrame / fps;
        } else {
            const dur = (baseOut - baseIn) - d;
            // Reverso: a cabeça da timeline é o FIM da fonte; o início da fonte não muda.
            const inFrame = c.reverse ? baseIn : baseIn + Math.round(d * this.velocidadeDoClipe(c));
            c.inFrame = inFrame;
            c.outFrame = inFrame + dur;
            c.in = inFrame / fps;
            this.sincronizarOutDoClipe(c);
        }
        if (opcoes.deslocarFaixas !== false && d !== 0) {
            this._deslocarFaixasAudio(c, -(d / fps));
        }
    }

    /** Estende (d > 0) ou corta (d < 0) a CAUDA do clipe em `d` frames de timeline, a partir da base. */
    aplicarCauda(c, baseIn, baseOut, d) {
        const fps = this.fps || 24;
        if (!this.clipeTemRetime(c)) {
            c.outFrame = baseOut + d;
            c.out = c.outFrame / fps;
            return;
        }
        const dur = (baseOut - baseIn) + d;
        // Reverso: a cauda da timeline é o INÍCIO da fonte.
        const inFrame = c.reverse ? baseIn - Math.round(d * this.velocidadeDoClipe(c)) : baseIn;
        c.inFrame = inFrame;
        c.outFrame = inFrame + dur;
        c.in = inFrame / fps;
        this.sincronizarOutDoClipe(c);
    }

    /**
     * inFrame/outFrame/in/out da PEÇA de `c` que começa `offset` frames de timeline
     * depois do início do clipe e dura `dur` frames de timeline. Ponto único para quem
     * fatia clipes montando objetos (lift/extract, sobrescrita, ripple insert, freeze):
     * com velocidade/reverso a fonte anda na escala certa; a 100% dá os valores de sempre.
     */
    fatiaDoClipe(c, offset, dur) {
        const peca = { ...c };
        const baseIn = c.inFrame || 0, baseOut = c.outFrame || 0;
        this.aplicarCabeca(peca, baseIn, baseOut, offset, { deslocarFaixas: false });
        this.aplicarCauda(peca, peca.inFrame, peca.outFrame, dur - ((peca.outFrame || 0) - (peca.inFrame || 0)));
        return { inFrame: peca.inFrame, outFrame: peca.outFrame, in: peca.in, out: peca.out };
    }

    /** Instante da FONTE (s) tocado num frame da timeline — a conta de player._targetSecondsFor. */
    fonteNoFrame(c, frame) {
        const fps = this.fps || 24;
        if (c.is_freeze) {
            return (typeof c.freeze_time === "number" && !isNaN(c.freeze_time)) ? c.freeze_time : (c.in || 0);
        }
        const start = c.timelineStartFrame || 0;
        const off = ((frame - start) / fps) * this.velocidadeDoClipe(c);
        if (c.reverse) {
            const out = (typeof c.out === "number" && !isNaN(c.out)) ? c.out : (c.in || 0);
            return Math.max(c.in || 0, Math.min(out, out - off));
        }
        return (c.in || 0) + off;
    }

    /**
     * Instante da FONTE (s) `offsetFrames` frames de timeline depois do início do clipe,
     * independente de onde ele está na timeline. É o que os monitores 2-Up precisam
     * (cauda de quem sai, cabeça de quem entra). A 100% vale (inFrame + offset) / fps.
     */
    fonteNaPosicao(c, offsetFrames) {
        if (!c) return 0;
        const fps = this.fps || 24;
        const inSec = (typeof c.in === "number" && !isNaN(c.in)) ? c.in : (c.inFrame || 0) / fps;
        return this.fonteNoFrame({ ...c, in: inSec, timelineStartFrame: 0 }, offsetFrames);
    }

    /** Frame da FONTE onde o trecho termina (outFrame em clipe comum). */
    fimFonteFrames(c, baseIn, baseOut) {
        if (!this.clipeTemRetime(c)) return baseOut;
        return baseIn + (baseOut - baseIn) * this.velocidadeDoClipe(c);
    }

    /** Quantos frames de TIMELINE a cauda ainda pode crescer sem passar da mídia. */
    folgaCaudaFrames(c, baseIn, baseOut) {
        const max = this.getMaxMediaFrames(c);
        if (!this.clipeTemRetime(c)) return Number.isFinite(max) ? (max - baseOut) : Infinity;
        const s = this.velocidadeDoClipe(c);
        if (c.reverse) return Math.floor(baseIn / s);          // a fonte recua até o frame 0
        if (!Number.isFinite(max)) return Infinity;
        return Math.floor((max - baseIn) / s) - (baseOut - baseIn);
    }

    /** Quantos frames de TIMELINE a cabeça ainda pode crescer sem sair da mídia. */
    folgaCabecaFrames(c, baseIn, baseOut, minIn = 0) {
        if (!this.clipeTemRetime(c)) return baseIn - minIn;
        const s = this.velocidadeDoClipe(c);
        if (!c.reverse) return Math.floor((baseIn - minIn) / s);
        const max = this.getMaxMediaFrames(c);                 // reverso: a fonte avança até o fim
        if (!Number.isFinite(max)) return Infinity;
        return Math.floor((max - baseIn) / s) - (baseOut - baseIn);
    }

    /**
     * Garante que cortes vindos do JSON de salvamento ou de arrays dinâmicos
     * tenham sempre inFrame e outFrame inteiros válidos, in e out consistentes em segundos,
     * e respeitem rigidamente os limites de mídia bruta para evitar quadros congelados.
     * 
     * IMPORTANTE: frames de clipe são SEMPRE em fps da TIMELINE (não do vídeo fonte).
     * Misturar unidades fazia clipes de vídeos 30fps ocuparem mais timeline do que
     * têm de mídia (fim congelado) e desalinhava o playhead do Program.
     */
    conformCuts(cuts) {
        const fps = this.fps || 24;
        return cuts.map((cut, index) => {
            let inFrame = cut.inFrame !== undefined ? cut.inFrame : secondsToFrames(cut.in, fps);
            let outFrame = cut.outFrame !== undefined ? cut.outFrame : secondsToFrames(cut.out, fps);

            if (!cut.is_freeze) {
                if (this.clipeTemRetime(cut)) {
                    // Em clipe com velocidade outFrame é duração de TIMELINE, não frame da
                    // fonte: comparar com a mídia cortava um clipe a 50% pela metade.
                    const folga = this.folgaCaudaFrames(cut, inFrame, outFrame);
                    if (folga < 0) outFrame += folga;
                } else {
                    const maxMedia = this.getMaxMediaFrames(cut);
                    if (Number.isFinite(maxMedia) && maxMedia > 0) {
                        if (outFrame > maxMedia) outFrame = maxMedia;
                    }
                }
                if (inFrame < 0) inFrame = 0;
            }

            const isText = cut.type === "text";
            const defaultTrack = isText ? "T1" : "V1";

            return {
                ...cut,
                id: cut.id || `cut_${index}_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
                video_id: cut.video_id,
                inFrame: Math.round(inFrame),
                outFrame: Math.round(outFrame),
                in: cut.in !== undefined ? cut.in : framesToSeconds(inFrame, fps),
                out: cut.out !== undefined ? cut.out : framesToSeconds(outFrame, fps),
                track: cut.track || defaultTrack,
                timelineStartFrame: cut.timelineStartFrame,
                link_id: cut.link_id || null,
                colorLabel: cut.colorLabel ?? cut.color_label ?? null,
                // Garante objeto de keyframes inicializado com clone profundo se aplicável
                keyframes: cut.keyframes ? deepCloneSequenceValue(cut.keyframes, {}) : {},
                ...(cut.keyframes_meta !== undefined ? { keyframes_meta: deepCloneSequenceValue(cut.keyframes_meta, {}) } : {})
            };
        });
    }

    /**
     * Auto-configura resolução e fps da sequência a partir do primeiro clipe de vídeo inserido
     * numa timeline vazia (Fase 2.3).
     */
    _autoConfigureFromFirstVideo(video) {
        if ((this._getCuts() || []).length !== 0 || !video) return false;
        let w = 1920, h = 1080;
        if (video.resolution && typeof video.resolution === "string" && video.resolution.includes("x")) {
            const parts = video.resolution.split("x").map(Number);
            if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1]) && parts[0] > 0 && parts[1] > 0) {
                w = parts[0];
                h = parts[1];
            }
        }
        const fps = parseFloat(video.fps) || 24;
        this.width = w;
        this.height = h;
        this.fps = fps;
        this._emit("timelineFpsChanged", this.fps);
        this._emit("timelinePropertiesChanged", { width: w, height: h, fps });
        return true;
    }

    /**
     * Inserção avançada de mídias (vídeos ou fotos) na timeline com suporte a múltiplos modos:
     * - "playhead": na posição atual da agulha (padrão / duplo clique)
     * - "end": no final do último clipe da timeline (Shift + duplo clique)
     * - "first_gap": no primeiro espaço vazio a partir do frame 0 (Ctrl + duplo clique) -> agulha vai pro início
     * - "next_gap": no próximo espaço vazio após a agulha (Ctrl + Shift + duplo clique) -> agulha vai pro início
     * - "start": no início da timeline / Frame 0 (Alt + Shift + duplo clique) -> agulha vai pro início
     * - "ripple": ripple insert abrindo espaço na agulha (Alt + duplo clique)
     * - "overlay": sobreposição em pista superior / B-Roll (Ctrl + Alt + duplo clique)
     * - "replace": substitui o clipe selecionado na timeline mantendo posição
     *
     * @param {Object} params
     * @param {"video"|"photo"} [params.type="video"] Tipo da mídia
     * @param {number|string} params.id ID do vídeo ou foto
     * @param {number} [params.inSec] Ponto IN em segundos
     * @param {number} [params.outSec] Ponto OUT em segundos
     * @param {string} [params.mode="end"] Modo de inserção
     * @param {string} [params.targetTrack=null] Pista de destino opcional
     * @param {number} [params.timelineStartFrame=null] Frame inicial explícito
     * @returns {Object|null} Novo clipe adicionado ou substituído
     */
    insertMedia({ type = "video", id, inSec = null, outSec = null, mode = "end", targetTrack = null, timelineStartFrame = null, is_subclip = false, subclip_id = null, parent_video_id = null, name = null, hard_boundaries = false } = {}) {
        if (!id) return null;
        let realId = id;
        let isSub = is_subclip;
        let parentVidId = parent_video_id;
        let subId = subclip_id;
        let clipName = name;
        let hardBounds = hard_boundaries;

        if (!parentVidId && (String(id).startsWith("subclip_") || isSub)) {
            const subclips = (typeof window.getProjectSubclips === "function") ? window.getProjectSubclips() : [];
            const foundSub = subclips.find(s => String(s.id) === String(id) || String(s.subclip_id) === String(id));
            if (foundSub) {
                isSub = true;
                subId = foundSub.id;
                parentVidId = foundSub.parent_video_id;
                realId = parentVidId;
                if (!clipName) clipName = foundSub.name || foundSub.title;
                if (inSec === null || inSec === undefined) inSec = foundSub.in;
                if (outSec === null || outSec === undefined) outSec = foundSub.out;
                hardBounds = !!foundSub.hard_boundaries;
            }
        }
        if (isSub && parentVidId) {
            realId = parentVidId;
        }

        const isVideo = type === "video";
        const video = isVideo ? (this._getMediaCatalog().allVideos || []).find(v => String(v.id) === String(realId)) : null;
        const photo = !isVideo ? (this._getMediaCatalog().allPhotos || []).find(p => String(p.id) === String(realId)) : null;
        const mediaRot = isVideo
            ? ((video && video.rotation) || ((this._getMediaCatalog().activeVideo || null) && String((this._getMediaCatalog().activeVideo || null).id) === String(realId) ? (this._getMediaCatalog().activeVideo || null).rotation : 0) || 0)
            : ((photo && photo.rotation) || ((this._getMediaCatalog().activePhoto || null) && String((this._getMediaCatalog().activePhoto || null).id) === String(realId) ? (this._getMediaCatalog().activePhoto || null).rotation : 0) || 0);
        const rotNorm = ((Math.round(Number(mediaRot) || 0) % 360) + 360) % 360;

        // Captura se a timeline estava vazia ANTES da inserção (Auto-Zoom Inteligente)
        const wasEmptyTimeline = (this._getCuts() || []).length === 0;

        // Auto-configuração no primeiro clipe de vídeo da timeline (Fase 2.3)
        this._autoConfigureFromFirstVideo(video);

        const fps = this.fps || 24;

        // 1. Determina limites de tempo (In / Out)
        let actualInSec = 0.0;
        let actualOutSec = 5.0;

        if (isVideo) {
            const vidDur = (video && video.duration && video.duration > 0) ? video.duration : 5.0;
            actualInSec = (inSec !== null && inSec !== undefined) ? Number(inSec) : 0.0;
            actualOutSec = (outSec !== null && outSec !== undefined) ? Number(outSec) : vidDur;
            if (actualOutSec <= actualInSec) actualOutSec = actualInSec + vidDur;
        } else {
            actualInSec = 0.0;
            actualOutSec = (outSec !== null && outSec !== undefined) ? Number(outSec) : PHOTO_DEFAULT_DURATION;
        }

        const inFrame = Math.max(0, secondsToFrames(actualInSec, fps));
        const outFrame = Math.max(inFrame + 1, secondsToFrames(actualOutSec, fps));
        const durFrames = outFrame - inFrame;
        const effDurSec = durFrames / fps;

        // 2. Determina Pista de Destino e Posição na Timeline
        const currentCuts = this.conformCuts(this._getCuts() || []);

        const getTrackEndFrame = (trackId) => {
            const cutsOnTrack = currentCuts.filter(c => c.track === trackId);
            return cutsOnTrack.reduce((max, c) => Math.max(max, (c.timelineStartFrame || 0) + (c.outFrame - c.inFrame)), 0);
        };

        let track = targetTrack;
        if (track) {
            const tObj = this.getTrack(track);
            // Se a pista solicitada explicitamente estiver oculta ou bloqueada, desconsidera
            if (tObj && (tObj.hidden || tObj.locked)) {
                track = null;
            }
        }

        const openVideoTracks = this.getVideoTracks().filter(t => !t.locked && !t.hidden);
        const unlockedVideoTracks = this.getVideoTracks().filter(t => !t.locked);
        if (unlockedVideoTracks.length === 0 && mode !== "overlay") {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Todas as pistas de vídeo estão travadas com cadeado.", "warning");
            }
            return null;
        }
        const usableVideoTracks = openVideoTracks.length > 0 ? openVideoTracks : unlockedVideoTracks;

        let startFrame = 0;
        let setPlayheadAtStart = false;

        if (mode === "end") {
            if (!track) {
                // Mapeia o término da timeline em cada pista de vídeo aberta
                const trackEnds = usableVideoTracks.map(t => ({
                    track: t,
                    endFrame: getTrackEndFrame(t.id)
                }));
                const maxEnd = Math.max(0, ...trackEnds.map(te => te.endFrame));
                const candidates = trackEnds.filter(te => te.endFrame === maxEnd);

                // Regra de ouro: se ambas (ou múltiplas abertas) empatarem no final da timeline, SEMPRE preferir a pista 1 (V1)
                const v1Candidate = candidates.find(c => c.track.id === "V1");
                if (v1Candidate) {
                    track = "V1";
                } else {
                    track = (candidates[0] && candidates[0].track.id) || (usableVideoTracks[0] && usableVideoTracks[0].id) || "V1";
                }
                startFrame = maxEnd;
            } else {
                startFrame = getTrackEndFrame(track);
            }
            if (timelineStartFrame !== null && timelineStartFrame !== undefined) {
                startFrame = Math.max(0, Math.round(timelineStartFrame));
            }
        } else if (mode === "overlay") {
            if (!track) {
                const activeTrackId = (this.selectedTrack && !this.getTrack(this.selectedTrack)?.hidden && !this.getTrack(this.selectedTrack)?.locked)
                    ? this.selectedTrack
                    : (usableVideoTracks.find(t => t.id === "V1")?.id || usableVideoTracks[0]?.id || "V1");
                const curIdx = usableVideoTracks.findIndex(t => t.id === activeTrackId);
                if (curIdx > 0) {
                    track = usableVideoTracks[curIdx - 1].id;
                } else if (usableVideoTracks.some(t => t.id === "V2") && activeTrackId !== "V2") {
                    track = "V2";
                } else {
                    const newT = this.addVideoTrack();
                    track = newT ? newT.id : (usableVideoTracks[0] || { id: "V1" }).id;
                }
            }
            startFrame = (timelineStartFrame !== null && timelineStartFrame !== undefined)
                ? Math.max(0, Math.round(timelineStartFrame))
                : ((this.playheadFrame !== null && this.playheadFrame !== undefined) ? this.playheadFrame : 0);
        } else {
            if (!track) {
                if (this.selectedTrack) {
                    const tObj = this.getTrack(this.selectedTrack);
                    if (tObj && tObj.kind === "video" && !tObj.locked && !tObj.hidden) {
                        track = this.selectedTrack;
                    }
                }
                if (!track) {
                    const v2 = usableVideoTracks.find(t => t.id === "V2");
                    const v1 = usableVideoTracks.find(t => t.id === "V1");
                    if (!isVideo || (video && video.video_type === "broll")) {
                        track = (v2 || v1 || usableVideoTracks[0] || { id: "V1" }).id;
                    } else {
                        track = (v1 || usableVideoTracks[0] || { id: "V1" }).id;
                    }
                }
            }

            if (timelineStartFrame !== null && timelineStartFrame !== undefined) {
                startFrame = Math.max(0, Math.round(timelineStartFrame));
            } else if (mode === "start") {
                startFrame = 0;
                setPlayheadAtStart = true;
            } else if (mode === "first_gap") {
                const gaps = this.getTrackGaps(track);
                if (gaps.length > 0) {
                    startFrame = gaps[0].startFrame;
                } else {
                    startFrame = getTrackEndFrame(track);
                }
                setPlayheadAtStart = true;
            } else if (mode === "next_gap") {
                const curPlayhead = (this.playheadFrame !== null && this.playheadFrame !== undefined) ? this.playheadFrame : 0;
                const gaps = this.getTrackGaps(track);
                const nextGap = gaps.find(g => g.endFrame > curPlayhead);
                if (nextGap) {
                    startFrame = Math.max(curPlayhead, nextGap.startFrame);
                } else {
                    startFrame = getTrackEndFrame(track);
                }
                setPlayheadAtStart = true;
            } else if (mode === "replace") {
                const selClip = currentCuts.find(c => c.id === this.selectedClipId);
                if (selClip) {
                    startFrame = selClip.timelineStartFrame || 0;
                    const selTrackObj = this.getTrack(selClip.track);
                    if (selTrackObj && !selTrackObj.hidden && !selTrackObj.locked) {
                        track = selClip.track;
                    }
                } else {
                    startFrame = (this.playheadFrame !== null && this.playheadFrame !== undefined) ? this.playheadFrame : 0;
                }
            } else {
                // "playhead", "ripple"
                startFrame = (this.playheadFrame !== null && this.playheadFrame !== undefined) ? this.playheadFrame : 0;
            }
        }

        startFrame = Math.max(0, Math.round(startFrame));

        // Prevenção de Sobreposição na Ingestão (Task 3.5):
        // Se estiver em modo clamp e inserindo na agulha, nunca coloca um clipe em cima de outro.
        if (this.dragCollisionMode === "clamp" && (mode === "playhead" || mode === "overlay")) {
            const hasCollision = (tId, sf, dur) => {
                const cutsOnTrack = currentCuts.filter(c => c.track === tId);
                return cutsOnTrack.some(c => {
                    const cStart = c.timelineStartFrame || 0;
                    const cEnd = cStart + (c.outFrame - c.inFrame);
                    return sf < cEnd && (sf + dur) > cStart;
                });
            };

            const audioTId = isVideo ? this.pairedAudioTrackId(track) : null;
            const isCollision = hasCollision(track, startFrame, durFrames) ||
                (audioTId && hasCollision(audioTId, startFrame, durFrames));

            if (isCollision) {
                // 1. Tenta achar uma pista de vídeo alternativa livre no ponto da agulha
                let placedOnAlternative = false;
                for (const altTrack of usableVideoTracks) {
                    const altAudio = this.pairedAudioTrackId(altTrack.id);
                    if (!hasCollision(altTrack.id, startFrame, durFrames) &&
                        (!altAudio || !hasCollision(altAudio, startFrame, durFrames))) {
                        track = altTrack.id;
                        placedOnAlternative = true;
                        break;
                    }
                }

                // 2. Se todas as pistas estiverem ocupadas no ponto da agulha:
                if (!placedOnAlternative) {
                    // Busca o primeiro gap disponível a partir da agulha que caiba o clipe
                    const gaps = this.getTrackGaps(track, [], true);
                    const gapAfterPlayhead = gaps.find(g => g.startFrame >= startFrame && g.durationFrames >= durFrames);
                    if (gapAfterPlayhead) {
                        startFrame = gapAfterPlayhead.startFrame;
                    } else {
                        // Sem gaps suficientes: posiciona no final da timeline nessa pista
                        startFrame = getTrackEndFrame(track);
                    }
                }
            }
        }

        // 4. Executa a Ingestão com Histórico (Undo/Redo)
        const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
        const audioTrackId = isVideo ? this.pairedAudioTrackId(track) : null;
        const linkId = audioTrackId ? `link_${stamp}` : null;

        let createdCut = null;

        this.history.record(() => {
            let workingCuts = [...currentCuts];

            // A) Modo Replace: Remove o clipe selecionado e parceiro de áudio
            if (mode === "replace" && this.selectedClipId) {
                const selId = this.selectedClipId;
                const selClip = workingCuts.find(c => c.id === selId);
                const partnerLinkId = selClip?.link_id;
                workingCuts = workingCuts.filter(c => c.id !== selId && (!partnerLinkId || c.link_id !== partnerLinkId));
            }

            // B) Modo Ripple: Empurra clipes subsequentes e divide cortes intersectados
            if (mode === "ripple") {
                const splitAndShift = [];
                for (const c of workingCuts) {
                    const cStart = c.timelineStartFrame || 0;
                    const cDur = c.outFrame - c.inFrame;
                    const cEnd = cStart + cDur;

                    if (cStart >= startFrame) {
                        splitAndShift.push({
                            ...c,
                            timelineStartFrame: cStart + durFrames,
                            timeline_start: (cStart + durFrames) / fps
                        });
                    } else if (cStart < startFrame && cEnd > startFrame) {
                        const offsetFrames = startFrame - cStart;
                        const newLink = c.link_id ? `link_${Date.now()}_${Math.floor(Math.random()*900+100)}` : null;

                        splitAndShift.push({
                            ...c,
                            ...this.fatiaDoClipe(c, 0, offsetFrames)
                        });

                        splitAndShift.push({
                            ...c,
                            id: `cut_${Date.now()}_${Math.floor(Math.random()*900+100)}_${c.id.endsWith("_a") ? "a" : "v"}`,
                            timelineStartFrame: startFrame + durFrames,
                            timeline_start: (startFrame + durFrames) / fps,
                            ...this.fatiaDoClipe(c, offsetFrames, cDur - offsetFrames),
                            link_id: newLink
                        });
                    } else {
                        splitAndShift.push(c);
                    }
                }
                workingCuts = splitAndShift;
            }

            // C) Criação do novo corte
            if (isVideo) {
                createdCut = {
                    id: `cut_${stamp}`,
                    type: "video",
                    video_id: realId,
                    inFrame: inFrame,
                    outFrame: outFrame,
                    in: actualInSec,
                    out: actualOutSec,
                    track: track,
                    timelineStartFrame: startFrame,
                    timeline_start: startFrame / fps,
                    link_id: linkId,
                    rotation: rotNorm,
                    effects: rotNorm ? [{ type: "transform", rotation: rotNorm, scale: 1, x: 0, y: 0 }] : []
                };
                if (isSub) {
                    createdCut.is_subclip = true;
                    createdCut.subclip_id = subId || id;
                    createdCut.parent_video_id = realId;
                    createdCut.name = clipName;
                    createdCut.hard_boundaries = !!hardBounds;
                    createdCut.subclip_in_frame = inFrame;
                    createdCut.subclip_out_frame = outFrame;
                    createdCut.subclip_in = actualInSec;
                    createdCut.subclip_out = actualOutSec;
                }
                workingCuts.push(createdCut);

                if (audioTrackId) {
                    const audioCut = {
                        id: `cut_${stamp}_a`,
                        type: "video",
                        video_id: realId,
                        inFrame: inFrame,
                        outFrame: outFrame,
                        in: actualInSec,
                        out: actualOutSec,
                        track: audioTrackId,
                        timelineStartFrame: startFrame,
                        timeline_start: startFrame / fps,
                        link_id: linkId
                    };
                    if (isSub) {
                        audioCut.is_subclip = true;
                        audioCut.subclip_id = subId || id;
                        audioCut.parent_video_id = realId;
                        audioCut.name = clipName;
                        audioCut.hard_boundaries = !!hardBounds;
                        audioCut.subclip_in_frame = inFrame;
                        audioCut.subclip_out_frame = outFrame;
                        audioCut.subclip_in = actualInSec;
                        audioCut.subclip_out = actualOutSec;
                    }
                    workingCuts.push(audioCut);
                }
            } else {
                createdCut = {
                    id: `cut_${stamp}`,
                    type: "photo",
                    photo_id: id,
                    video_id: null,
                    inFrame: 0,
                    outFrame: durFrames,
                    in: 0,
                    out: effDurSec,
                    track: track,
                    timelineStartFrame: startFrame,
                    timeline_start: startFrame / fps,
                    link_id: null,
                    rotation: rotNorm,
                    effects: rotNorm
                        ? [{ type: "fit", mode: "fit" }, { type: "transform", rotation: rotNorm, scale: 1, x: 0, y: 0 }]
                        : [{ type: "fit", mode: "fit" }]
                };
                workingCuts.push(createdCut);
            }

            this._setCuts(workingCuts);
        });

        // 5. Ajuste da Agulha (Playhead), Seleção e Centralização
        if (createdCut) {
            this.selectedClipId = createdCut.id;
            this.selectedClipIds = new Set([createdCut.id]);
            this.selectedTrack = track;
            this._emit("timelineClipSelected", createdCut.id);
        }

        if (typeof this.setPlayheadFrame === "function") {
            this.setPlayheadFrame(startFrame);
        }
        if (typeof window !== "undefined" && window.TIMELINE_INTERACTION && typeof window.TIMELINE_INTERACTION.ensureFrameVisible === "function") {
            window.TIMELINE_INTERACTION.ensureFrameVisible(startFrame);
        }

        // 6. Foco e Notificação
        if (typeof window !== "undefined") window.activeFocusedPlayer = "program";
        const mediaTitle = isVideo ? (video?.title || video?.filename || "Vídeo") : (photo?.title || photo?.filename || "Foto");
        const modeLabels = {
            playhead: "na agulha",
            end: "no final da timeline",
            first_gap: "no 1º espaço vazio",
            next_gap: "no próximo espaço vazio",
            start: "no início da timeline (Frame 0)",
            ripple: "com empurrão (Ripple Insert)",
            overlay: `sobreposto em ${track}`,
            replace: "substituindo clipe"
        };
        const label = modeLabels[mode] || "na timeline";

        this._emit("statusChanged", { text: `"${mediaTitle}" inserido ${label}.`, active: true });
        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            window.showToast(`${isVideo ? 'Vídeo' : 'Foto'} inserido ${label}!`, "success");
        }

        // Auto-Zoom Inteligente: a primeira mídia de uma timeline vazia já nasce enquadrada
        if (wasEmptyTimeline) this.zoomToFit();

        return createdCut;
    }

    /**
     * Inserção de Três Pontos: Insere o trecho ativo do Source Player na agulha da timeline.
     * Suporta Inserção Ripple (isRipple = true, tecla ',') empurrando clipes subsequentes,
     * ou Sobrescrita (isRipple = false, tecla '.') substituindo o material sob o intervalo.
     * Avança a agulha automaticamente para o final do trecho inserido (Continuous Storytelling Edit).
     * 
     * @param {Object|null} [sourceData=null] Dados opcionais do clipe (caso venha de teste ou evento)
     * @param {boolean} [isRipple=true] true para Ripple Insert, false para Overwrite Edit
     * @returns {Object|null} Objeto contendo o clipe criado e status da operação
     */
    insertSourceClipAtPlayhead(sourceData = null, isRipple = true) {
        let mediaType = sourceData?.type || ((this._getMediaCatalog().activeVideo || null) ? "video" : ((this._getMediaCatalog().activePhoto || null) ? "photo" : null));
        let mediaId = sourceData?.id || (mediaType === "video" ? (this._getMediaCatalog().activeVideo || null)?.id : (this._getMediaCatalog().activePhoto || null)?.id);

        if (!mediaType || !mediaId) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Nenhuma mídia selecionada no Source Player.", "warning");
            }
            return null;
        }

        const isVideo = mediaType === "video";
        const videoObj = isVideo ? ((this._getMediaCatalog().allVideos || []).find(v => String(v.id) === String(mediaId)) || (this._getMediaCatalog().activeVideo || null)) : null;
        const photoObj = !isVideo ? ((this._getMediaCatalog().allPhotos || []).find(p => String(p.id) === String(mediaId)) || (this._getMediaCatalog().activePhoto || null)) : null;
        let rotVal = 0;
        if (isVideo) {
            rotVal = (typeof videoObj?.rotation === "number") ? ((videoObj.rotation % 360) + 360) % 360 : 0;
        } else {
            rotVal = (typeof photoObj?.rotation === "number") ? ((photoObj.rotation % 360) + 360) % 360 : 0;
        }

        // Captura se a timeline estava vazia ANTES da inserção (Auto-Zoom Inteligente)
        const wasEmptyTimeline = (this._getCuts() || []).length === 0;

        // Auto-configuração no primeiro clipe da timeline se vazia
        this._autoConfigureFromFirstVideo(videoObj);

        const fps = this.fps || 24;

        // 1. Determinação de In / Out (Frames e Segundos)
        let inFrame = 0;
        let outFrame = 0;

        if (sourceData && sourceData.inFrame !== undefined && sourceData.outFrame !== undefined) {
            inFrame = Math.max(0, Math.round(sourceData.inFrame));
            outFrame = Math.max(inFrame + 1, Math.round(sourceData.outFrame));
        } else {
            let inSec = 0.0;
            let outSec = 5.0;

            if (sourceData && (sourceData.inSec !== undefined || sourceData.outSec !== undefined)) {
                inSec = sourceData.inSec !== undefined && sourceData.inSec !== null ? Number(sourceData.inSec) : 0.0;
                outSec = sourceData.outSec !== undefined && sourceData.outSec !== null ? Number(sourceData.outSec) : (isVideo ? (videoObj?.duration || 5.0) : PHOTO_DEFAULT_DURATION);
            } else {
                inSec = ((typeof STATE !== "undefined" && STATE ? STATE.markerIn : null) !== null && (typeof STATE !== "undefined" && STATE ? STATE.markerIn : null) !== undefined) ? Number((typeof STATE !== "undefined" && STATE ? STATE.markerIn : null)) : 0.0;
                if ((typeof STATE !== "undefined" && STATE ? STATE.markerOut : null) !== null && (typeof STATE !== "undefined" && STATE ? STATE.markerOut : null) !== undefined) {
                    outSec = Number((typeof STATE !== "undefined" && STATE ? STATE.markerOut : null));
                } else if (isVideo) {
                    const srcVidEl = (typeof document !== "undefined") ? document.getElementById("source-video") : null;
                    outSec = (srcVidEl && srcVidEl.duration && !isNaN(srcVidEl.duration)) ? srcVidEl.duration : (videoObj?.duration || 5.0);
                } else {
                    outSec = PHOTO_DEFAULT_DURATION;
                }
            }

            if (outSec <= inSec) {
                outSec = inSec + (isVideo ? (videoObj?.duration || 5.0) : PHOTO_DEFAULT_DURATION);
            }

            inFrame = Math.max(0, Math.round(inSec * fps));
            outFrame = Math.max(inFrame + 1, Math.round(outSec * fps));
        }

        const durFrames = outFrame - inFrame;
        const actualInSec = inFrame / fps;
        const actualOutSec = outFrame / fps;

        // 2. Determinação do Modo de Inserção (AV, V ou A) e Pistas Alvo
        let streamMode = sourceData?.streamMode;
        if (!streamMode) {
            if (sourceData?.includeAudio !== undefined && sourceData?.includeVideo !== undefined) {
                if (sourceData.includeVideo && sourceData.includeAudio) streamMode = "av";
                else if (sourceData.includeVideo) streamMode = "v";
                else if (sourceData.includeAudio) streamMode = "a";
                else streamMode = "av";
            } else if (sourceData?.includeAudio !== undefined) {
                streamMode = sourceData.includeAudio ? "av" : "v";
            } else if (sourceData?.includeVideo !== undefined) {
                streamMode = sourceData.includeVideo ? "av" : "a";
            } else if (typeof STATE !== "undefined" && STATE.sourceStreamMode) {
                streamMode = STATE.sourceStreamMode;
            } else {
                streamMode = "av";
            }
        }

        // Fotos não têm áudio
        if (!isVideo && streamMode === "a") {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Fotos não possuem faixa de áudio.", "warning");
            }
            return null;
        }

        let shouldInsertVideo = isVideo ? (streamMode === "av" || streamMode === "v") : true;
        let shouldInsertAudio = isVideo && (streamMode === "av" || streamMode === "a");

        if (sourceData && sourceData.targetAudioTrack === null) {
            shouldInsertAudio = false;
        }
        if (sourceData && sourceData.targetTrack === null) {
            shouldInsertVideo = false;
        }

        let targetVideoTrack = shouldInsertVideo ? (sourceData?.targetTrack || null) : null;
        let targetAudioTrack = shouldInsertAudio ? (sourceData?.targetAudioTrack || undefined) : null;

        if (shouldInsertVideo && !targetVideoTrack) {
            if (this.selectedTrack && this.trackKindOf(this.selectedTrack) === "video") {
                targetVideoTrack = this.selectedTrack;
            } else {
                const vidTracks = this.getVideoTracks().filter(t => !t.locked);
                targetVideoTrack = (vidTracks.find(t => t.id === "V1") || vidTracks[0] || { id: "V1" }).id;
            }
        }

        if (shouldInsertAudio && targetAudioTrack === undefined) {
            if (this.selectedTrack && this.trackKindOf(this.selectedTrack) === "audio") {
                targetAudioTrack = this.selectedTrack;
            } else {
                const baseVid = targetVideoTrack || (this.selectedTrack && this.trackKindOf(this.selectedTrack) === "video" ? this.selectedTrack : "V1");
                targetAudioTrack = this.pairedAudioTrackId(baseVid) || "A1";
            }
        }

        // 3. Verificação de Pistas Travadas (Track Locks)
        const isVidLocked = (shouldInsertVideo && targetVideoTrack) ? (this.tracks ? this.tracks.some(t => t.id === targetVideoTrack && t.locked) : false) : false;
        const isAudLocked = (shouldInsertAudio && targetAudioTrack) ? (this.tracks ? this.tracks.some(t => t.id === targetAudioTrack && t.locked) : false) : false;

        // Se todas as pistas alvos pretendidas estiverem travadas:
        if ((shouldInsertVideo && shouldInsertAudio && isVidLocked && isAudLocked) ||
            (shouldInsertVideo && !shouldInsertAudio && isVidLocked) ||
            (shouldInsertAudio && !shouldInsertVideo && isAudLocked)) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("A(s) pista(s) de destino estão bloqueadas.", "warning");
            }
            return null;
        }

        // 4. Posição da Agulha (Playhead Frame)
        const startFrame = (this.playheadFrame !== null && this.playheadFrame !== undefined) ? Math.max(0, Math.round(this.playheadFrame)) : 0;

        // 5. Execução Atômica no Histórico (Undo / Redo)
        const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
        const linkId = (shouldInsertVideo && !isVidLocked && shouldInsertAudio && !isAudLocked) ? `link_${stamp}` : null;
        let createdCut = null;

        this.history.record(() => {
            const currentCuts = this.conformCuts(this._getCuts() || []);
            let workingCuts = [...currentCuts];
            const splitLinkMap = new Map();

            if (isRipple) {
                // Modo Inserção Ripple (,): empurra clipes subsequentes e fatia clipes sob a agulha,
                // nas pistas de destino e em toda pista destravada com Sync Lock ligado.
                const destinos = [];
                if (shouldInsertVideo && !isVidLocked && targetVideoTrack) destinos.push(targetVideoTrack);
                if (shouldInsertAudio && !isAudLocked && targetAudioTrack) destinos.push(targetAudioTrack);
                workingCuts = this.rippleInsertEmPistasSincronizadas(destinos, startFrame, durFrames, [], workingCuts, splitLinkMap);
            } else {
                // Modo Sobrescrita (.): substitui / fatia o material existente no intervalo [startFrame, startFrame + durFrames)
                if (shouldInsertVideo && !isVidLocked && targetVideoTrack) {
                    workingCuts = this.overwriteTimeRange(targetVideoTrack, startFrame, durFrames, [], workingCuts, splitLinkMap);
                }
                if (shouldInsertAudio && !isAudLocked && targetAudioTrack) {
                    workingCuts = this.overwriteTimeRange(targetAudioTrack, startFrame, durFrames, [], workingCuts, splitLinkMap);
                }
            }

            // Inserção dos novos cortes
            if (isVideo) {
                const subclipName = sourceData?.name || (sourceData?.is_subclip ? (sourceData.title || sourceData.video?.title) : null);
                if (shouldInsertVideo && !isVidLocked && targetVideoTrack) {
                    createdCut = {
                        id: `cut_${stamp}`,
                        type: "video",
                        video_id: mediaId,
                        inFrame: inFrame,
                        outFrame: outFrame,
                        in: actualInSec,
                        out: actualOutSec,
                        track: targetVideoTrack,
                        timelineStartFrame: startFrame,
                        timeline_start: startFrame / fps,
                        link_id: linkId,
                        rotation: rotVal,
                        effects: rotVal ? [{ type: "transform", rotation: rotVal, scale: 1, x: 0, y: 0 }] : []
                    };
                    if (sourceData?.is_subclip) {
                        createdCut.is_subclip = true;
                        createdCut.subclip_id = sourceData.subclip_id || sourceData.id;
                        createdCut.name = subclipName;
                        createdCut.hard_boundaries = !!sourceData.hard_boundaries;
                        createdCut.subclip_in_frame = inFrame;
                        createdCut.subclip_out_frame = outFrame;
                        createdCut.subclip_in = actualInSec;
                        createdCut.subclip_out = actualOutSec;
                    }
                    workingCuts.push(createdCut);
                }

                if (shouldInsertAudio && !isAudLocked && targetAudioTrack) {
                    const audioCut = {
                        id: `cut_${stamp}_a`,
                        type: "video",
                        video_id: mediaId,
                        inFrame: inFrame,
                        outFrame: outFrame,
                        in: actualInSec,
                        out: actualOutSec,
                        track: targetAudioTrack,
                        timelineStartFrame: startFrame,
                        timeline_start: startFrame / fps,
                        link_id: linkId
                    };
                    if (sourceData?.is_subclip) {
                        audioCut.is_subclip = true;
                        audioCut.subclip_id = sourceData.subclip_id || sourceData.id;
                        audioCut.name = subclipName;
                        audioCut.hard_boundaries = !!sourceData.hard_boundaries;
                        audioCut.subclip_in_frame = inFrame;
                        audioCut.subclip_out_frame = outFrame;
                        audioCut.subclip_in = actualInSec;
                        audioCut.subclip_out = actualOutSec;
                    }
                    if (!createdCut) createdCut = audioCut;
                    workingCuts.push(audioCut);
                }
            } else {
                // Foto (Still)
                if (!isVidLocked) {
                    createdCut = {
                        id: `cut_${stamp}`,
                        type: "photo",
                        photo_id: mediaId,
                        video_id: null,
                        inFrame: 0,
                        outFrame: durFrames,
                        in: 0,
                        out: durFrames / fps,
                        track: targetVideoTrack,
                        timelineStartFrame: startFrame,
                        timeline_start: startFrame / fps,
                        link_id: null,
                        rotation: rotVal,
                        effects: rotVal
                            ? [{ type: "fit", mode: "fit" }, { type: "transform", rotation: rotVal, scale: 1, x: 0, y: 0 }]
                            : [{ type: "fit", mode: "fit" }]
                    };
                    workingCuts.push(createdCut);
                }
            }

            this._setCuts(workingCuts);

            // 6. Avanço Automático da Agulha (Continuous Storytelling Edit)
            const newPlayheadFrame = startFrame + durFrames;
            this.setPlayheadFrame(newPlayheadFrame);

            // Seleciona o novo clipe inserido
            if (createdCut) {
                this.selectedClipId = createdCut.id;
                this.selectedClipIds = new Set([createdCut.id]);
                this.selectedTrack = createdCut.track;
                this._emit("timelineClipSelected", createdCut.id);
            }
        });

        // Garante visibilidade da agulha na viewport
        if (typeof window !== "undefined" && window.TIMELINE_INTERACTION && typeof window.TIMELINE_INTERACTION.ensureFrameVisible === "function") {
            window.TIMELINE_INTERACTION.ensureFrameVisible(startFrame + durFrames);
        }

        // Foco e Notificação
        if (typeof window !== "undefined") {
            if (typeof window !== "undefined") window.activeFocusedPlayer = "program";
        }
        const mediaTitle = isVideo ? (videoObj?.title || videoObj?.filename || "Vídeo") : (photoObj?.title || photoObj?.filename || "Foto");
        const modeLabel = isRipple ? "inserido com Ripple (,)" : "sobrescrito (.)";
        this._emit("statusChanged", { text: `"${mediaTitle}" ${modeLabel} na agulha.`, active: true });
        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            window.showToast(`${isVideo ? 'Vídeo' : 'Foto'} ${modeLabel}!`, "success");
        }

        // Auto-Zoom Inteligente: a primeira mídia de uma timeline vazia já nasce enquadrada
        if (wasEmptyTimeline) this.zoomToFit();

        return createdCut;
    }

    /**
     * Sobrescrita de Três Pontos (Overwrite Edit — tecla '.'):
     * Insere o trecho do Source na agulha substituindo o material sob o intervalo sem empurrar a cauda.
     */
    overwriteSourceClipAtPlayhead(sourceData = null) {
        return this.insertSourceClipAtPlayhead(sourceData, false);
    }

    /**
     * Adiciona um novo corte à timeline de forma compatível e reativa.
     */
    addCut(videoId, inSec, outSec, track = null, timelineStartFrame = null, options = {}) {
        let realVideoId = videoId;
        let isSub = options && !!options.is_subclip;
        let subId = options && options.subclip_id;
        let subName = options && options.name;
        let hardBounds = options && !!options.hard_boundaries;

        if (String(videoId).startsWith("subclip_") || isSub) {
            const subclips = (typeof window.getProjectSubclips === "function") ? window.getProjectSubclips() : [];
            const foundSub = subclips.find(s => String(s.id) === String(videoId) || String(s.subclip_id) === String(videoId));
            if (foundSub && foundSub.parent_video_id) {
                realVideoId = foundSub.parent_video_id;
                isSub = true;
                subId = foundSub.id;
                if (!subName) subName = foundSub.name || foundSub.title;
                if (options.hard_boundaries === undefined) hardBounds = !!foundSub.hard_boundaries;
            }
        }
        const video = (this._getMediaCatalog().allVideos || []).find(v => String(v.id) === String(realVideoId));
        // Captura se a timeline estava vazia ANTES da inserção (Auto-Zoom Inteligente)
        const wasEmptyTimeline = (this._getCuts() || []).length === 0;

        // Pista inexistente/travada vira roteamento automático
        if (track) {
            const t = this.getTrack(track);
            if (!t || t.kind !== "video" || t.locked) track = null;
        }

        // Sem pista definida: entrevistas vão para V1 (falas); b-rolls para V2
        if (!track) {
            const videoTracks = this.getVideoTracks().filter(t => !t.locked);
            if (videoTracks.length === 0) {
                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast("Todas as pistas de vídeo estão travadas com cadeado.", "warning");
                }
                return null;
            }
            const v2 = videoTracks.find(t => t.id === "V2");
            const v1 = videoTracks.find(t => t.id === "V1");
            if (video && video.video_type === "broll" && v2) {
                track = v2.id;
            } else {
                track = (v1 || videoTracks[0]).id;
            }
        }
        if (options && options.audioTrackId && this.isTrackLocked(options.audioTrackId)) {
            options = { ...options, audioTrackId: this.pairedAudioTrackId(track) };
        }
        // Auto-configuração no primeiro clipe de vídeo (Fase 2.3)
        this._autoConfigureFromFirstVideo(video);

        const inFrame = secondsToFrames(inSec, this.fps);
        const outFrame = secondsToFrames(outSec, this.fps);
        const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;

        // Par A/V: o áudio nasce vinculado (link_id) na pista de áudio pareada (ou especificada em options)
        const audioTrackId = options && (options.audioTrackId || (options.audioTrack !== undefined ? options.audioTrack : this.pairedAudioTrackId(track)));
        const linkId = audioTrackId ? `link_${stamp}` : null;

        // Se timelineStartFrame não foi passado, anexa ao final dos clipes existentes na pista
        let startFrame = timelineStartFrame;
        const trackCuts = (this._getCuts() || []).filter(c => c.track === track);
        const durFrames = outFrame - inFrame;

        if (startFrame === null || startFrame === undefined) {
            startFrame = trackCuts.reduce((max, c) => Math.max(max, (c.timelineStartFrame || 0) + (c.outFrame - c.inFrame)), 0);
        } else if (this.dragCollisionMode === "clamp") {
            const hasCollision = trackCuts.some(c => {
                const cStart = c.timelineStartFrame || 0;
                const cEnd = cStart + (c.outFrame - c.inFrame);
                return startFrame < cEnd && (startFrame + durFrames) > cStart;
            });
            if (hasCollision) {
                // Tenta achar outra pista de vídeo livre no mesmo startFrame
                const videoTracks = this.getVideoTracks().filter(t => !t.locked);
                let placed = false;
                for (const alt of videoTracks) {
                    const altCuts = (this._getCuts() || []).filter(c => c.track === alt.id);
                    if (!altCuts.some(c => startFrame < (c.timelineStartFrame + (c.outFrame - c.inFrame)) && (startFrame + durFrames) > c.timelineStartFrame)) {
                        track = alt.id;
                        placed = true;
                        break;
                    }
                }
                if (!placed) {
                    const gaps = this.getTrackGaps(track, [], true);
                    const fitGap = gaps.find(g => g.startFrame >= startFrame && g.durationFrames >= durFrames);
                    if (fitGap) {
                        startFrame = fitGap.startFrame;
                    } else {
                        startFrame = trackCuts.reduce((max, c) => Math.max(max, (c.timelineStartFrame || 0) + (c.outFrame - c.inFrame)), 0);
                    }
                }
            }
        }

        let rot = 0;
        if (video && typeof video.rotation === 'number') {
            rot = ((video.rotation % 360) + 360) % 360;
        } else if ((this._getMediaCatalog().activeVideo || null) && String((this._getMediaCatalog().activeVideo || null).id) === String(videoId) && typeof (this._getMediaCatalog().activeVideo || null).rotation === 'number') {
            rot = (((this._getMediaCatalog().activeVideo || null).rotation % 360) + 360) % 360;
        }
        const newCut = {
            id: `cut_${stamp}`,
            type: "video",
            video_id: realVideoId,
            inFrame: inFrame,
            outFrame: outFrame,
            in: inSec,
            out: outSec,
            track: track,
            timelineStartFrame: Math.max(0, Math.round(startFrame)),
            timeline_start: Math.max(0, Math.round(startFrame)) / this.fps,
            link_id: linkId,
            rotation: rot,
            effects: rot ? [{ type: "transform", rotation: rot, scale: 1, x: 0, y: 0 }] : [],
            audioTrackId: audioTrackId || null,
            crossfadeFrames: options && options.crossfadeFrames !== undefined ? options.crossfadeFrames : undefined,
            is_speech_cut: options && !!options.is_speech_cut,
            speaker_id: options && options.speaker_id ? options.speaker_id : undefined,
            is_concurrent: options && !!options.is_concurrent
        };
        if (isSub) {
            newCut.is_subclip = true;
            newCut.subclip_id = subId;
            newCut.parent_video_id = realVideoId;
            newCut.name = subName;
            newCut.hard_boundaries = !!hardBounds;
            newCut.subclip_in_frame = inFrame;
            newCut.subclip_out_frame = outFrame;
            newCut.subclip_in = inSec;
            newCut.subclip_out = outSec;
        }

        this.history.record(() => {
            const currentCuts = this.conformCuts(this._getCuts());
            currentCuts.push(newCut);
            if (audioTrackId) {
                const audioCut = {
                    id: `cut_${stamp}_a`,
                    type: "video",
                    video_id: realVideoId,
                    inFrame: inFrame,
                    outFrame: outFrame,
                    in: inSec,
                    out: outSec,
                    track: audioTrackId,
                    crossfadeFrames: options && options.crossfadeFrames !== undefined ? options.crossfadeFrames : undefined,
                    is_speech_cut: options && !!options.is_speech_cut,
                    speaker_id: options && options.speaker_id ? options.speaker_id : undefined,
                    is_concurrent: options && !!options.is_concurrent,
                    timelineStartFrame: Math.max(0, Math.round(startFrame)),
                    timeline_start: Math.max(0, Math.round(startFrame)) / this.fps,
                    link_id: linkId
                };
                if (isSub) {
                    audioCut.is_subclip = true;
                    audioCut.subclip_id = subId;
                    audioCut.parent_video_id = realVideoId;
                    audioCut.name = subName;
                    audioCut.hard_boundaries = !!hardBounds;
                    audioCut.subclip_in_frame = inFrame;
                    audioCut.subclip_out_frame = outFrame;
                    audioCut.subclip_in = inSec;
                    audioCut.subclip_out = outSec;
                }
                currentCuts.push(audioCut);
            }

            // Atualiza o estado global reativo
            this._setCuts(currentCuts);
            this.selectedClipId = newCut.id;
            this.selectedClipIds = new Set([newCut.id]);
            this.selectedTrack = track;
            if (typeof this.setPlayheadFrame === "function") {
                this.setPlayheadFrame(Math.max(0, Math.round(startFrame)));
            }
            if (typeof window !== "undefined" && window.TIMELINE_INTERACTION && typeof window.TIMELINE_INTERACTION.ensureFrameVisible === "function") {
                window.TIMELINE_INTERACTION.ensureFrameVisible(Math.max(0, Math.round(startFrame)));
            }
        });

        // Auto-Zoom Inteligente: o primeiro clipe de uma timeline vazia nasce legível
        if (wasEmptyTimeline) this.zoomToFit();

        return newCut;
    }

    /**
     * Entra só com o som de um vídeo, numa pista de áudio (soltar a mídia sobre A1, A2...).
     * Sem `ripple`, quem chama já garantiu que o intervalo está livre.
     */
    addSoundCut(videoId, inSec, outSec, trackId, timelineStartFrame, { ripple = false, fala = null, subclipe = null } = {}) {
        if (this.trackKindOf(trackId) !== "audio" || this.isTrackLocked(trackId)) return null;
        const inFrame = secondsToFrames(inSec, this.fps);
        const outFrame = Math.max(inFrame + 1, secondsToFrames(outSec, this.fps));
        const inicio = Math.max(0, Math.round(timelineStartFrame));
        const novo = {
            id: `cut_${Date.now()}_${Math.floor(Math.random() * 1000)}_a`,
            type: "video",
            video_id: videoId,
            inFrame,
            outFrame,
            in: inSec,
            out: outSec,
            track: trackId,
            timelineStartFrame: inicio,
            timeline_start: inicio / this.fps,
            link_id: null,
            ...(fala ? { is_speech_cut: true, crossfadeFrames: 2, ...fala } : {}),
            ...(subclipe ? {
                is_subclip: true,
                parent_video_id: videoId,
                subclip_in_frame: inFrame,
                subclip_out_frame: outFrame,
                subclip_in: inSec,
                subclip_out: outSec,
                ...subclipe
            } : {})
        };
        const estavaVazia = (this._getCuts() || []).length === 0;
        this.history.record(() => {
            let cortes = this.conformCuts(this._getCuts() || []);
            if (ripple) cortes = this.rippleInsertEmPistasSincronizadas([trackId], inicio, outFrame - inFrame, [], cortes, new Map());
            this._setCuts([...cortes, novo]);
            this.selectedClipId = novo.id;
            this.selectedClipIds = new Set([novo.id]);
            this.selectedTrack = trackId;
        });
        if (estavaVazia) this.zoomToFit();
        return novo;
    }

    /**
     * Insere um corte de fala a partir de seleção textual na timeline.
     * Suporta roteamento cirúrgico para pistas dedicadas de áudio concorrente:
     * Locutor 1 -> Pista A1, Locutor 2 (concorrente/secundário) -> Pista A2.
     * @param {number|string} videoId - ID do vídeo fonte
     * @param {number} inSec - Ponto de corte inicial em segundos
     * @param {number} outSec - Ponto de corte final em segundos
     * @param {Object} [options={}] - Configurações de roteamento e fala
     */
    insertSpeechCut(videoId, inSec, outSec, options = {}) {
        const opts = options && typeof options === "object" ? options : {};
        const isSecondary = !!(opts.isSecondary || (opts.speakerIndex && opts.speakerIndex > 0) || (opts.speakerOrder === "2"));
        const videoTrack = opts.videoTrackId || "V1";
        const audioTrack = opts.audioTrackId || (isSecondary ? "A2" : "A1");
        const mode = typeof opts.mode === "string" ? opts.mode : null;

        // Retrocompatibilidade estrita: sem mode ou mode === "end", delega exatamente para addCut.
        if (mode !== "ripple" && mode !== "overwrite") {
            return this.addCut(videoId, inSec, outSec, videoTrack, opts.timelineStartFrame, {
                ...opts,
                audioTrackId: audioTrack,
                crossfadeFrames: opts.crossfadeFrames !== undefined ? opts.crossfadeFrames : 2,
                is_speech_cut: true,
                speaker_id: opts.speakerId || null,
                is_concurrent: !!opts.isConcurrent || isSecondary
            });
        }

        let realVideoId = videoId;
        let isSub = !!opts.is_subclip;
        let subId = opts.subclip_id;
        let subName = opts.name;
        let hardBounds = !!opts.hard_boundaries;

        if (String(videoId).startsWith("subclip_") || isSub) {
            const subclips = (typeof window !== "undefined" && typeof window.getProjectSubclips === "function")
                ? window.getProjectSubclips()
                : [];
            const foundSub = subclips.find(s => String(s.id) === String(videoId) || String(s.subclip_id) === String(videoId));
            if (foundSub && foundSub.parent_video_id) {
                realVideoId = foundSub.parent_video_id;
                isSub = true;
                subId = foundSub.id;
                if (!subName) subName = foundSub.name || foundSub.title;
                if (opts.hard_boundaries === undefined) hardBounds = !!foundSub.hard_boundaries;
            }
        }

        const catalog = this._getMediaCatalog();
        const videoObj = (catalog.allVideos || []).find(v => String(v.id) === String(realVideoId))
            || (catalog.activeVideo && String(catalog.activeVideo.id) === String(realVideoId) ? catalog.activeVideo : null);

        // Checa travas (Track Lock) ANTES de alterar estado ou gravar histórico
        const isVidLocked = Array.isArray(this.tracks) ? this.tracks.some(t => t.id === videoTrack && t.locked) : false;
        const isAudLocked = Array.isArray(this.tracks) ? this.tracks.some(t => t.id === audioTrack && t.locked) : false;
        if (isVidLocked && isAudLocked) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("As pistas de vídeo e áudio de destino estão bloqueadas.", "warning");
            }
            return null;
        }

        const destTracks = [];
        if (!isVidLocked && videoTrack) destTracks.push(videoTrack);
        if (!isAudLocked && audioTrack) destTracks.push(audioTrack);
        if (destTracks.length === 0) return null;

        const wasEmptyTimeline = (this._getCuts() || []).length === 0;
        this._autoConfigureFromFirstVideo(videoObj);

        const fps = this.fps || 24;
        const inFrame = Math.max(0, Math.round(Number(inSec) * fps));
        const outFrame = Math.max(inFrame + 1, Math.round(Number(outSec) * fps));
        const durFrames = outFrame - inFrame;
        const actualInSec = inFrame / fps;
        const actualOutSec = outFrame / fps;

        const startFrame = Number.isFinite(opts.timelineStartFrame)
            ? Math.max(0, Math.round(opts.timelineStartFrame))
            : Math.max(0, Math.round(this.playheadFrame || 0));

        let rotVal = 0;
        if (videoObj && typeof videoObj.rotation === "number") {
            rotVal = ((videoObj.rotation % 360) + 360) % 360;
        }

        const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const linkId = (!isVidLocked && !isAudLocked && videoTrack && audioTrack) ? `link_${stamp}` : null;
        const crossfadeFrames = opts.crossfadeFrames !== undefined ? opts.crossfadeFrames : 2;
        const speakerId = opts.speakerId || null;
        const isConcurrent = !!opts.isConcurrent || isSecondary;

        let videoCut = null;
        let audioCut = null;

        this.history.record(() => {
            const currentCuts = this.conformCuts(this._getCuts() || []);
            let workingCuts = [...currentCuts];
            const splitLinkMap = new Map();

            if (mode === "ripple") {
                workingCuts = this.rippleInsertEmPistasSincronizadas(destTracks, startFrame, durFrames, [], workingCuts, splitLinkMap);
            } else {
                for (const trackId of destTracks) {
                    workingCuts = this.overwriteTimeRange(trackId, startFrame, durFrames, [], workingCuts, splitLinkMap);
                }
            }

            if (!isVidLocked && videoTrack) {
                videoCut = {
                    id: `cut_${stamp}`,
                    type: "video",
                    video_id: realVideoId,
                    inFrame,
                    outFrame,
                    in: actualInSec,
                    out: actualOutSec,
                    track: videoTrack,
                    timelineStartFrame: startFrame,
                    timeline_start: startFrame / fps,
                    link_id: linkId,
                    rotation: rotVal,
                    effects: rotVal ? [{ type: "transform", rotation: rotVal, scale: 1, x: 0, y: 0 }] : [],
                    audioTrackId: (!isAudLocked && audioTrack) ? audioTrack : null,
                    crossfadeFrames,
                    is_speech_cut: true,
                    speaker_id: speakerId,
                    is_concurrent: isConcurrent
                };
                if (isSub) {
                    videoCut.is_subclip = true;
                    videoCut.subclip_id = subId;
                    videoCut.parent_video_id = realVideoId;
                    videoCut.name = subName;
                    videoCut.hard_boundaries = !!hardBounds;
                    videoCut.subclip_in_frame = inFrame;
                    videoCut.subclip_out_frame = outFrame;
                    videoCut.subclip_in = actualInSec;
                    videoCut.subclip_out = actualOutSec;
                }
                workingCuts.push(videoCut);
            }

            if (!isAudLocked && audioTrack) {
                audioCut = {
                    id: `cut_${stamp}_a`,
                    type: "video",
                    video_id: realVideoId,
                    inFrame,
                    outFrame,
                    in: actualInSec,
                    out: actualOutSec,
                    track: audioTrack,
                    timelineStartFrame: startFrame,
                    timeline_start: startFrame / fps,
                    link_id: linkId,
                    crossfadeFrames,
                    is_speech_cut: true,
                    speaker_id: speakerId,
                    is_concurrent: isConcurrent
                };
                if (isSub) {
                    audioCut.is_subclip = true;
                    audioCut.subclip_id = subId;
                    audioCut.parent_video_id = realVideoId;
                    audioCut.name = subName;
                    audioCut.hard_boundaries = !!hardBounds;
                    audioCut.subclip_in_frame = inFrame;
                    audioCut.subclip_out_frame = outFrame;
                    audioCut.subclip_in = actualInSec;
                    audioCut.subclip_out = actualOutSec;
                }
                workingCuts.push(audioCut);
            }

            this._setCuts(workingCuts);
            if (typeof this.validateTransitions === "function") {
                this.validateTransitions();
            }

            const createdCut = videoCut || audioCut;
            const newPlayheadFrame = startFrame + durFrames;
            if (typeof this.setPlayheadFrame === "function") {
                this.setPlayheadFrame(newPlayheadFrame);
            } else {
                this.playheadFrame = newPlayheadFrame;
            }

            if (createdCut) {
                this.selectedClipId = createdCut.id;
                this.selectedClipIds = new Set([createdCut.id]);
                this.selectedTrack = createdCut.track;
                this._emit("timelineClipSelected", createdCut.id);
            }
        });

        if (typeof window !== "undefined" && window.TIMELINE_INTERACTION && typeof window.TIMELINE_INTERACTION.ensureFrameVisible === "function") {
            window.TIMELINE_INTERACTION.ensureFrameVisible(startFrame + durFrames);
        }
        if (typeof window !== "undefined") {
            window.activeFocusedPlayer = "program";
        }
        if (wasEmptyTimeline) this.zoomToFit();

        return videoCut || audioCut;
    }

    /**
     * Insere um par de falas sobrepostas (concorrentes) na timeline sem colisão,
     * roteando Locutor 1 para A1 e Locutor 2 para A2.
     * @param {Object} speaker1 - Dados do Locutor 1 { videoId, inSec, outSec, speakerId }
     * @param {Object} speaker2 - Dados do Locutor 2 { videoId, inSec, outSec, speakerId }
     * @param {Object} [options={}] - Opções compartilhadas
     */
    insertConcurrentSpeechPair(speaker1, speaker2, options = {}) {
        const results = [];
        const startFrame = options.timelineStartFrame !== undefined ? options.timelineStartFrame : null;
        
        // Locutor 1 -> V1 / A1
        const cut1 = this.insertSpeechCut(speaker1.videoId, speaker1.inSec, speaker1.outSec, {
            ...options,
            speakerId: speaker1.speakerId || "Locutor 1",
            isSecondary: false,
            audioTrackId: "A1",
            videoTrackId: "V1",
            timelineStartFrame: startFrame
        });
        results.push(cut1);
        
        // Locutor 2 -> V1 / A2 (sobreposto temporalmente sem colisão de áudio)
        const s2StartFrame = startFrame !== null ? startFrame : (cut1 && cut1.timelineStartFrame !== undefined ? cut1.timelineStartFrame : null);
        const cut2 = this.insertSpeechCut(speaker2.videoId, speaker2.inSec, speaker2.outSec, {
            ...options,
            speakerId: speaker2.speakerId || "Locutor 2",
            isSecondary: true,
            audioTrackId: "A2",
            videoTrackId: speaker2.videoTrackId || "V1",
            timelineStartFrame: s2StartFrame
        });
        results.push(cut2);
        
        return results;
    }

    /**
     * Adiciona uma FOTO (still) como clipe na timeline.
     * Fotos não têm faixa de áudio (link_id sempre null) e usam uma duração padrão
     * (ajustável depois pelo trim). Enquadramento default = "fit" (contido, editável por clipe).
     */
    addPhotoCut(photoId, { durationSec = PHOTO_DEFAULT_DURATION, track = null, timelineStartFrame = null } = {}) {
        // Captura se a timeline estava vazia ANTES da inserção (Auto-Zoom Inteligente)
        const wasEmptyTimeline = (this._getCuts() || []).length === 0;
        // Roteamento: fotos vão para uma pista de vídeo LIVRE (como B-roll V2); fallback = V1
        if (track) {
            const t = this.getTrack(track);
            if (!t || t.kind !== "video" || t.locked) track = null;
        }
        if (!track) {
            const videoTracks = this.getVideoTracks().filter(t => !t.locked);
            if (videoTracks.length === 0) {
                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast("Todas as pistas de vídeo estão travadas com cadeado.", "warning");
                }
                return null;
            }
            const v2 = videoTracks.find(t => t.id === "V2");
            const v1 = videoTracks.find(t => t.id === "V1");
            track = (v2 || v1 || videoTracks[0]).id;
        }

        const dur = Math.max(0.1, Number(durationSec) || PHOTO_DEFAULT_DURATION);
        const outFrame = secondsToFrames(dur, this.fps);
        const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;

        let startFrame = timelineStartFrame;
        if (startFrame === null || startFrame === undefined) {
            const trackCuts = (this._getCuts() || []).filter(c => c.track === track);
            startFrame = trackCuts.reduce((max, c) => Math.max(max, (c.timelineStartFrame || 0) + (c.outFrame - c.inFrame)), 0);
        }

        const photo = (this._getMediaCatalog().allPhotos || []).find(p => String(p.id) === String(photoId));
        let rot = 0;
        if (photo && typeof photo.rotation === 'number') {
            rot = ((photo.rotation % 360) + 360) % 360;
        } else if ((this._getMediaCatalog().activePhoto || null) && String((this._getMediaCatalog().activePhoto || null).id) === String(photoId) && typeof (this._getMediaCatalog().activePhoto || null).rotation === 'number') {
            rot = (((this._getMediaCatalog().activePhoto || null).rotation % 360) + 360) % 360;
        }
        const newCut = {
            id: `cut_${stamp}`,
            type: "photo",
            photo_id: photoId,
            video_id: null,
            inFrame: 0,
            outFrame: outFrame,
            in: 0,
            out: dur,
            track: track,
            timelineStartFrame: Math.max(0, Math.round(startFrame)),
            timeline_start: Math.max(0, Math.round(startFrame)) / this.fps,
            link_id: null,
            rotation: rot,
            effects: rot
                ? [{ type: "fit", mode: "fit" }, { type: "transform", rotation: rot, scale: 1, x: 0, y: 0 }]
                : [{ type: "fit", mode: "fit" }]
        };

        this.history.record(() => {
            const currentCuts = this.conformCuts(this._getCuts());
            currentCuts.push(newCut);
            this._setCuts(currentCuts);
        });

        // Auto-Zoom Inteligente: a primeira mídia de uma timeline vazia já nasce enquadrada
        if (wasEmptyTimeline) this.zoomToFit();

        return newCut;
    }

    /**
     * Adiciona um novo clipe de TEXTO / TÍTULO / GC à timeline.
     * Suporta presets, keyframes paramétricos e personalização de tipografia.
     */
    addTextClip(textData = {}, startFrame = null, durationFrames = null, trackId = null) {
        const fps = this.fps || 24;
        const sFrame = startFrame !== null && startFrame !== undefined ? Math.round(startFrame) : this.playheadFrame;
        const durFrames = durationFrames !== null && durationFrames !== undefined ? Math.max(1, Math.round(durationFrames)) : Math.round(4 * fps); // 4s padrão

        let targetTrack = trackId;
        if (targetTrack && this.isTrackLocked(targetTrack)) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("A pista de texto está travada com cadeado.", "warning");
            }
            return null;
        }
        if (!targetTrack) {
            const allTextTracks = this.getTextTracks();
            const openTextTracks = allTextTracks.filter(t => !t.locked && !t.hidden);
            const unlockedTextTracks = allTextTracks.filter(t => !t.locked);
            if (allTextTracks.length > 0 && unlockedTextTracks.length === 0) {
                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast("Todas as pistas de texto estão travadas com cadeado.", "warning");
                }
                return null;
            }
            targetTrack = openTextTracks.length > 0
                ? openTextTracks[0].id
                : (unlockedTextTracks.length > 0 ? unlockedTextTracks[0].id : null);
            if (!targetTrack) {
                const newT = this.addTextTrack();
                targetTrack = newT.id;
            }
        }

        const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
        const newClip = {
            id: textData.id || `txt_${stamp}`,
            type: "text",
            textCategory: textData.textCategory || textData.category || "lower_third",
            text: textData.text || "Novo Texto",
            subtext: textData.subtext || "",
            fontFamily: textData.fontFamily || "Outfit",
            fontSize: textData.fontSize !== undefined ? textData.fontSize : 36,
            fontWeight: textData.fontWeight || "700",
            fontStyle: textData.fontStyle || "normal",
            color: textData.color || "#ffffff",
            backgroundColor: textData.backgroundColor || "transparent",
            boxPadding: textData.boxPadding !== undefined ? textData.boxPadding : 8,
            boxBorderRadius: textData.boxBorderRadius !== undefined ? textData.boxBorderRadius : 4,
            alignment: textData.alignment || "center",
            posX: textData.posX !== undefined ? textData.posX : 0,
            posY: textData.posY !== undefined ? textData.posY : 36,
            scale: textData.scale !== undefined ? textData.scale : 1.0,
            rotation: textData.rotation !== undefined ? textData.rotation : 0,
            opacity: textData.opacity !== undefined ? textData.opacity : 1.0,
            tracking: textData.tracking !== undefined ? textData.tracking : 0,
            lineHeight: textData.lineHeight !== undefined ? textData.lineHeight : 1.2,
            keyframes: textData.keyframes ? JSON.parse(JSON.stringify(textData.keyframes)) : {},
            track: targetTrack,
            inFrame: 0,
            outFrame: durFrames,
            in: 0,
            out: durFrames / fps,
            timelineStartFrame: Math.max(0, sFrame),
            timeline_start: Math.max(0, sFrame) / fps,
            link_id: null
        };

        this.history.record(() => {
            const currentCuts = this.conformCuts(this._getCuts() || []);
            currentCuts.push(newClip);
            this._setCuts(currentCuts);
            this.selectedClipId = newClip.id;
            this.selectedClipIds.clear();
            this.selectedClipIds.add(newClip.id);
            this._emit("timelineSelectedClipChanged", newClip.id);
        });

        return newClip;
    }

    /**
     * Adiciona um lote de clipes de texto/legenda em UMA única transação de histórico (1 Ctrl+Z).
     * Cria a pista `trackName` ("Legendas") se não existir e `trackName + " 2"` apenas quando
     * algum item trouxer `pistaIndice === 1`.
     */
    addTextClips(lote = [], { trackName = "Legendas", replaceIds = [], updateOrfasIds = [], limparOrfasIds = null } = {}) {
        const fps = this.fps || 24;
        const itens = Array.isArray(lote) ? lote : [];
        const removerSet = new Set((replaceIds || []).map(String));
        const orfasSet = new Set((updateOrfasIds || []).map(String));
        // limparOrfasIds: regeneração parcial diz quais editadas deixaram de ser órfãs.
        // null = comportamento antigo (toda editada fora de orfasSet volta a não-órfã).
        const limparSet = Array.isArray(limparOrfasIds) ? new Set(limparOrfasIds.map(String)) : null;
        if (itens.length === 0 && removerSet.size === 0 && orfasSet.size === 0) return [];

        const garantirPistaTexto = (nome) => {
            const existentes = this.getTextTracks();
            const achada = existentes.find(t => String(t.name || "").trim().toLowerCase() === nome.toLowerCase());
            if (achada) return achada;
            const nova = this.addTextTrack(nome);
            if (nova && nova.name !== nome) nova.name = nome;
            return nova;
        };

        const inseridos = [];
        this.history.begin();
        try {
            const pista1 = itens.some(it => (it.pistaIndice || 0) === 0) ? garantirPistaTexto(trackName) : null;
            const pista2 = itens.some(it => (it.pistaIndice || 0) === 1) ? garantirPistaTexto(`${trackName} 2`) : null;

            const currentCuts = this.conformCuts(this._getCuts() || [])
                .filter(c => !removerSet.has(String(c.id)))
                .map(c => {
                    if (c.legenda && orfasSet.has(String(c.id))) {
                        return { ...c, legenda: { ...c.legenda, orfa: true } };
                    }
                    if (c.legenda && c.legenda.editada && (!limparSet || limparSet.has(String(c.id)))) {
                        return { ...c, legenda: { ...c.legenda, orfa: false } };
                    }
                    return c;
                });

            // Invariante: dois clipes nunca ocupam o mesmo tempo na mesma pista. A legenda que JÁ
            // está na pista (do usuário ou de outra geração) nunca é mexida; a nova é aparada se o
            // choque for pequeno, senão desce para "<trackName> 2", "<trackName> 3"…
            const intervalo = (c) => {
                const s = Number.isFinite(c.timelineStartFrame)
                    ? Math.round(c.timelineStartFrame)
                    : Math.round((Number(c.timeline_start) || 0) * fps);
                const d = Number.isFinite(c.outFrame) && Number.isFinite(c.inFrame) && c.outFrame > c.inFrame
                    ? Math.round(c.outFrame - c.inFrame)
                    : Math.max(1, Math.round(((Number(c.out) || 0) - (Number(c.in) || 0)) * fps));
                return [s, s + d];
            };
            const ocupantes = (trackId, s, e) => currentCuts.filter(c => {
                if (c.track !== trackId) return false;
                const [cs, ce] = intervalo(c);
                return cs < e && s < ce;
            });
            const maxApara = Math.max(1, Math.round(0.25 * fps));
            const minDur = Math.max(1, Math.round(0.5 * fps));
            const encaixar = (trackId, s, e, podeApararInicio) => {
                let ns = s, ne = e;
                for (const c of ocupantes(trackId, s, e)) {
                    const [cs, ce] = intervalo(c);
                    if (podeApararInicio && cs <= ns && ce > ns && ce < ne && ce - ns <= maxApara) ns = ce;
                    else if (cs > ns && cs < ne && ce >= ne && ne - cs <= maxApara) ne = cs;
                    else return null;
                }
                if (ne - ns < Math.min(minDur, e - s)) return null;
                return ocupantes(trackId, ns, ne).length === 0 ? [ns, ne] : null;
            };
            const pistasCandidatas = function* (preferida) {
                if (preferida) yield preferida;
                for (let k = 2; k <= 9; k++) {
                    const nome = `${trackName} ${k}`;
                    const existente = this.getTextTracks().find(t => String(t.name || "").trim().toLowerCase() === nome.toLowerCase());
                    if (existente && existente.id === preferida?.id) continue;
                    yield existente || garantirPistaTexto(nome);
                }
            }.bind(this);
            let realocadas = 0, aparadas = 0, puladasTravadas = 0;

            const stamp = Date.now();
            itens.forEach((raw, idx) => {
                const { pistaIndice, ...dados } = raw || {};
                const trackObj = (pistaIndice === 1 && pista2) ? pista2 : (pista1 || garantirPistaTexto(trackName));
                const sFrame0 = Number.isFinite(dados.timelineStartFrame)
                    ? Math.max(0, Math.round(dados.timelineStartFrame))
                    : Math.max(0, Math.round((Number(dados.timeline_start) || 0) * fps));
                const durFrames0 = Number.isFinite(dados.outFrame) && Number.isFinite(dados.inFrame) && dados.outFrame > dados.inFrame
                    ? Math.round(dados.outFrame - dados.inFrame)
                    : Math.max(1, Math.round(((Number(dados.out) || 1) - (Number(dados.in) || 0)) * fps));
                // Karaokê: tempos das palavras contam do início do clipe; aparar o início os deslocaria.
                const podeApararInicio = !(Array.isArray(dados.legenda?.palavras) && dados.legenda.palavras.length);
                const preferida = (dados.track && this.getTrack(dados.track)) || trackObj;
                let destino = null, faixa = null;
                for (const pista of pistasCandidatas(preferida)) {
                    if (!pista || pista.locked) continue;
                    faixa = encaixar(pista.id, sFrame0, sFrame0 + durFrames0, podeApararInicio);
                    if (faixa) { destino = pista; break; }
                }
                if (!destino) {
                    if (!preferida || preferida.locked) {
                        puladasTravadas++;
                        return;
                    }
                    destino = preferida;
                    faixa = [sFrame0, sFrame0 + durFrames0];
                }
                const sFrame = faixa[0];
                const durFrames = faixa[1] - faixa[0];
                let legendaAjustada = dados.legenda;
                let posYAjustado = dados.posY;
                if (destino.id !== preferida?.id) {
                    realocadas++;
                    // Realocada por choque com legenda existente na preferida: vai para o lado oposto.
                    if (dados.legenda && typeof dados.legenda === "object" && dados.legenda.tipo !== "som") {
                        const choquesBase = preferida
                            ? ocupantes(preferida.id, sFrame, sFrame + durFrames).filter(c => c.legenda)
                            : [];
                        if (choquesBase.length > 0) {
                            const ocupanteNoTopo = choquesBase.some(c =>
                                c.legenda?.ancora === "topo" || c.legenda?.posicao === "topo"
                            );
                            if (ocupanteNoTopo) {
                                legendaAjustada = { ...dados.legenda, posicao: "centro", ancora: "baixo" };
                                posYAjustado = 42;
                            } else {
                                legendaAjustada = { ...dados.legenda, posicao: "topo", ancora: "topo" };
                                posYAjustado = -42;
                            }
                        }
                    }
                } else if (faixa[0] !== sFrame0 || faixa[1] !== sFrame0 + durFrames0) {
                    aparadas++;
                }
                const clip = {
                    ...dados,
                    ...(legendaAjustada !== undefined ? { legenda: legendaAjustada } : {}),
                    ...(posYAjustado !== undefined ? { posY: posYAjustado } : {}),
                    id: dados.id || `leg_${stamp}_${idx}`,
                    type: "text",
                    track: destino.id,
                    inFrame: 0,
                    outFrame: durFrames,
                    in: 0,
                    out: durFrames / fps,
                    timelineStartFrame: sFrame,
                    timeline_start: sFrame / fps,
                    link_id: null,
                };
                currentCuts.push(clip);
                inseridos.push(clip);
            });

            this._setCuts(currentCuts);
            if ((realocadas || aparadas || puladasTravadas) && typeof window !== "undefined" && typeof window.showToast === "function") {
                const partes = [];
                if (realocadas) partes.push(`${realocadas} foram para outra pista de legendas`);
                if (aparadas) partes.push(`${aparadas} foram encurtadas`);
                if (puladasTravadas) partes.push(`${puladasTravadas} ficaram de fora (pistas travadas)`);
                window.showToast(`Para não sobrepor legendas que já estavam na pista: ${partes.join(" e ")}.`, "info");
            }
            if (inseridos.length > 0) {
                this.selectedClipId = inseridos[0].id;
                this.selectedClipIds.clear();
                this.selectedClipIds.add(inseridos[0].id);
                this._emit("timelineSelectedClipChanged", inseridos[0].id);
            }
        } finally {
            this.history.commit();
        }

        return inseridos;
    }

    /**
     * Adiciona um corte de Cor Sólida (Color Matte - Task 18) à timeline.
     * Utilizável em qualquer pista de vídeo (V1, V2, V3...).
     */
    addColorMatteCut({ color = "#000000", color_name = "Preto", name = null, durationSec = 5.0, track = null, timelineStartFrame = null, blend_mode = "normal", blendMode = null } = {}) {
        const wasEmptyTimeline = (this._getCuts() || []).length === 0;
        let targetTrack = track;
        if (targetTrack) {
            const t = this.getTrack(targetTrack);
            if (!t || t.kind !== "video" || t.locked) targetTrack = null;
        }
        if (!targetTrack) {
            const videoTracks = this.getVideoTracks().filter(t => !t.locked);
            if (videoTracks.length === 0) {
                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast("Todas as pistas de vídeo estão travadas com cadeado.", "warning");
                }
                return null;
            }
            const v1 = videoTracks.find(t => t.id === "V1");
            targetTrack = (v1 || videoTracks[0]).id;
        }

        const fps = this.fps || 24;
        const dur = Math.max(0.1, Number(durationSec) || 5.0);
        const outFrame = secondsToFrames(dur, fps);
        const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;

        let startFrame = timelineStartFrame;
        if (startFrame === null || startFrame === undefined) {
            startFrame = this.playheadFrame;
        }

        const hexColor = String(color || "#000000").trim();
        const colorName = String(color_name || name || "Cor Sólida").trim();
        const itemName = String(name || colorName || `Cor Sólida (${hexColor})`).trim();
        const bMode = String(blendMode || blend_mode || "normal").trim().toLowerCase();

        const newCut = {
            id: `cut_matte_${stamp}`,
            type: "video",
            kind: "color_matte",
            color: hexColor,
            color_name: colorName,
            name: itemName,
            blend_mode: bMode,
            blendMode: bMode,
            video_id: null,
            photo_id: null,
            inFrame: 0,
            outFrame: outFrame,
            in: 0.0,
            out: dur,
            duration: dur,
            duration_seconds: dur,
            track: targetTrack,
            timelineStartFrame: Math.max(0, Math.round(startFrame)),
            timeline_start: Math.max(0, Math.round(startFrame)) / fps,
            link_id: null,
            disabled: false,
            effects: [
                { type: "fit", mode: "fill" },
                {
                    type: "transform",
                    opacity: 1.0,
                    scale: 1.0,
                    x: 0,
                    y: 0,
                    rotation: 0,
                    blend_mode: bMode,
                    blendMode: bMode,
                    disabled: false
                }
            ]
        };

        this.history.record(() => {
            const currentCuts = this.conformCuts(this._getCuts() || []);
            currentCuts.push(newCut);
            this._setCuts(currentCuts);
        });

        if (wasEmptyTimeline) this.zoomToFit();
        return newCut;
    }

    /**
     * Adiciona um corte de Camada de Ajuste (Adjustment Layer - Task 17) à timeline.
     * Clipes transparentes posicionados em pistas de vídeo superiores (V2, V3...) cujos
     * efeitos propagam cumulativamente para todas as pistas inferiores.
     */
    addAdjustmentCut({ name = null, durationSec = 5.0, track = null, timelineStartFrame = null, effects = [] } = {}) {
        const wasEmptyTimeline = (this._getCuts() || []).length === 0;
        let targetTrack = track;
        if (targetTrack) {
            const t = this.getTrack(targetTrack);
            if (!t || t.kind !== "video" || t.locked) targetTrack = null;
        }
        if (!targetTrack) {
            const videoTracks = this.getVideoTracks().filter(t => !t.locked);
            if (videoTracks.length === 0) {
                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast("Todas as pistas de vídeo estão travadas com cadeado.", "warning");
                }
                return null;
            }
            const v2 = videoTracks.find(t => t.id === "V2");
            const v3 = videoTracks.find(t => t.id === "V3");
            targetTrack = (v2 || v3 || videoTracks[0]).id;
        }

        const fps = this.fps || 24;
        const dur = Math.max(0.1, Number(durationSec) || 5.0);
        const outFrame = secondsToFrames(dur, fps);
        const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;

        let startFrame = timelineStartFrame;
        if (startFrame === null || startFrame === undefined) {
            startFrame = this.playheadFrame;
        }

        const defaultEffects = (effects && effects.length > 0) ? effects : [
            {
                type: "color",
                brightness: 0,
                contrast: 0,
                saturation: 100,
                hue: 0,
                sepia: 0,
                grayscale: 0,
                blur: 0,
                disabled: false
            },
            {
                type: "crop",
                top: 0,
                bottom: 0,
                left: 0,
                right: 0,
                disabled: false
            },
            {
                type: "transform",
                opacity: 1.0,
                scale: 1.0,
                x: 0,
                y: 0,
                rotation: 0,
                disabled: false
            }
        ];

        const newCut = {
            id: `cut_adj_${stamp}`,
            type: "video",
            kind: "adjustment",
            name: name || "Camada de Ajuste",
            video_id: null,
            photo_id: null,
            inFrame: 0,
            outFrame: outFrame,
            in: 0.0,
            out: dur,
            duration: dur,
            duration_seconds: dur,
            track: targetTrack,
            timelineStartFrame: Math.max(0, Math.round(startFrame)),
            timeline_start: Math.max(0, Math.round(startFrame)) / fps,
            link_id: null,
            disabled: false,
            effects: JSON.parse(JSON.stringify(defaultEffects))
        };

        this.history.record(() => {
            const currentCuts = this.conformCuts(this._getCuts() || []);
            currentCuts.push(newCut);
            this._setCuts(currentCuts);
        });

        if (wasEmptyTimeline) this.zoomToFit();
        return newCut;
    }

    /**
     * Retorna o nível hierárquico de uma pista de vídeo (ex: V1 = 1, V2 = 2, V3 = 3).
     */
    getTrackLevel(trackId) {
        if (!trackId) return 0;
        const m = String(trackId).match(/^V(\d+)$/i);
        if (m) return parseInt(m[1], 10);
        const tracks = this.tracks || [];
        const idx = tracks.findIndex(t => t.id === trackId);
        if (idx !== -1) {
            return idx;
        }
        const num = parseInt(String(trackId).replace(/\D/g, "") || "0", 10);
        return num;
    }

    /**
     * Retorna se a pista candidateTrack está visualmente/hierarquicamente acima de targetTrackId.
     */
    isTrackAbove(candidateTrackId, targetTrackId) {
        if (!candidateTrackId || !targetTrackId || candidateTrackId === targetTrackId) return false;
        return this.getTrackLevel(candidateTrackId) > this.getTrackLevel(targetTrackId);
    }

    /**
     * Retorna os efeitos cumulativos agregados de todas as camadas de ajuste em pistas
     * superiores a trackId no frame atual.
     * @param {string} trackId - ID da pista de referência (ex: "V1")
     * @param {number} currentFrame - Frame atual da timeline
     * @returns {Array<Object>} Lista de efeitos ativos ordenados hierarquicamente
     */
    getCumulativeAdjustmentEffects(trackId, currentFrame) {
        const cuts = this._getCuts() || [];
        const frame = (currentFrame !== undefined && currentFrame !== null) ? currentFrame : this.playheadFrame;

        const matchingCuts = cuts.filter(c => {
            if (!c || c.kind !== "adjustment" || c.disabled) return false;
            const start = c.timelineStartFrame || 0;
            const dur = (c.outFrame || 0) - (c.inFrame || 0);
            if (frame < start || frame >= start + dur) return false;
            return this.isTrackAbove(c.track, trackId);
        });

        // Ordena da pista mais baixa para a mais alta (V2 depois V3) para cascata cumulativa
        matchingCuts.sort((a, b) => this.getTrackLevel(a.track) - this.getTrackLevel(b.track));

        const aggregated = [];
        const fps = this.fps || 24;
        for (const cut of matchingCuts) {
            const fadeFactor = computeAdjustmentFadeFactor(cut, frame, fps);
            if (Array.isArray(cut.effects)) {
                for (const ef of cut.effects) {
                    if (ef && !ef.disabled) {
                        const modEff = {
                            ...ef,
                            _track: cut.track,
                            _cutId: cut.id,
                            _sourceAdjustmentId: cut.id,
                            _fadeFactor: fadeFactor
                        };
                        if (ef.type === "color") {
                            const rawB = typeof ef.brightness === "number" ? ef.brightness : 0;
                            const rawC = typeof ef.contrast === "number" ? ef.contrast : 0;
                            const rawS = typeof ef.saturation === "number" ? ef.saturation : 100;
                            const rawH = typeof ef.hue === "number" ? ef.hue : 0;
                            const rawSep = typeof ef.sepia === "number" ? ef.sepia : 0;
                            const rawGray = typeof ef.grayscale === "number" ? ef.grayscale : 0;
                            const rawBlur = typeof ef.blur === "number" ? ef.blur : 0;

                            modEff.brightness = rawB * fadeFactor;
                            modEff.contrast = rawC * fadeFactor;
                            modEff.saturation = 100 + (rawS - 100) * fadeFactor;
                            modEff.hue = rawH * fadeFactor;
                            modEff.sepia = rawSep * fadeFactor;
                            modEff.grayscale = rawGray * fadeFactor;
                            modEff.blur = rawBlur * fadeFactor;
                            if (typeof ef.opacity === "number") {
                                modEff.opacity = 1.0 - (1.0 - ef.opacity) * fadeFactor;
                            }
                        } else if (ef.type === "transform") {
                            if (typeof ef.opacity === "number") {
                                modEff.opacity = 1.0 - (1.0 - ef.opacity) * fadeFactor;
                            }
                        } else if (ef.type === "crop") {
                            if (typeof ef.top === "number") modEff.top = ef.top * fadeFactor;
                            if (typeof ef.right === "number") modEff.right = ef.right * fadeFactor;
                            if (typeof ef.bottom === "number") modEff.bottom = ef.bottom * fadeFactor;
                            if (typeof ef.left === "number") modEff.left = ef.left * fadeFactor;
                        }
                        aggregated.push(modEff);
                    }
                }
            }
        }
        return aggregated;
    }

    /**
     * Migração A/V: garante que existam pistas de áudio e cria clipes de áudio
     * vinculados para clipes de vídeo sem par (timelines antigas v1/v2 sem áudio).
     */
    migrateCutsToAV(cuts) {
        if (!this.getAudioTracks().length) {
            this.tracks.push(
                { id: "A1", name: "Áudio Falas", kind: "audio", volume: 1.0, muted: false, locked: false, syncLocked: true, magnetic: false },
                { id: "A2", name: "Áudio B-Roll", kind: "audio", volume: 1.0, muted: false, locked: false, syncLocked: true, magnetic: false }
            );
            this._emit("timelineTracksChanged", this.tracks);
        }

        const result = [...cuts];
        cuts.forEach((cut, idx) => {
            // Fotos e geradores sintéticos (fundo de cor, ajuste, texto) não têm áudio.
            // `link_id: null` explícito = clipe desvinculado de propósito (ex.: colado sem o par);
            // timelines antigas sem áudio não têm a chave, e só essas são migradas.
            if (this.trackKindOf(cut.track) !== "video" || cut.link_id || cut.link_id === null) return;
            if (isSyntheticGeneratorClip(cut)) return;
            const audioTrackId = this.pairedAudioTrackId(cut.track);
            if (!audioTrackId) return;
            const linkId = `link_migr_${idx}_${Date.now()}`;
            cut.link_id = linkId;
            result.push({
                ...cut,
                id: `${cut.id || `cut_migr_${idx}`}_a`,
                track: audioTrackId,
                link_id: linkId
            });
        });
        return result;
    }

    // ── SUGESTÕES DE IA (GHOST CLIPS) ───────────────────────────────────

    /**
     * Define as sugestões fantasma da IA (renderizadas na pista de IA).
     */
    setGhostSuggestions(suggestions) {
        const videoTracks = this.getVideoTracks();
        const fallbackTrack = videoTracks.length ? videoTracks[0].id : "V2";

        this.ghostTrack = suggestions.map((s, index) => {
            const fps = this.fps;
            const inFrame = s.inFrame !== undefined ? s.inFrame : secondsToFrames(s.in, fps);
            const outFrame = s.outFrame !== undefined ? s.outFrame : secondsToFrames(s.out, fps);

            return {
                id: s.id || `ghost_${index}_${Date.now()}`,
                type: s.type || "video",
                video_id: s.video_id ?? null,
                photo_id: s.photo_id ?? null,
                inFrame: Math.round(inFrame),
                outFrame: Math.round(outFrame),
                in: s.in !== undefined ? s.in : framesToSeconds(inFrame, fps),
                out: s.out !== undefined ? s.out : framesToSeconds(outFrame, fps),
                // O backend envia timelineStartFrame: null + posição em segundos
                // (timeline_start ou timeline_start_s) — null NÃO pode virar frame 0
                timelineStartFrame: (s.timelineStartFrame !== undefined && s.timelineStartFrame !== null)
                    ? Math.round(s.timelineStartFrame)
                    : secondsToFrames(
                        (s.timeline_start_s !== undefined && s.timeline_start_s !== null)
                            ? s.timeline_start_s
                            : (s.timeline_start || 0),
                        fps
                    ),
                track: this.getTrack(s.track) ? s.track : fallbackTrack, // pista de DESTINO ao aceitar
                action: s.action || "INSERT", // "INSERT", "DELETE", "REPLACE"
                reason: s.reason || "Recomendação semântica da IA",
                persona: s.persona || null,
                targetClipId: s.targetClipId || s.target_clip_id || null, // Para exclusões ou substituições
                origin: s.origin || "ai",
                alternatives: s.alternatives || []
            };
        });
        this._emit("timelineGhostUpdated", this.ghostTrack);
    }

    /**
     * Aceita uma sugestão da IA e a integra como corte real na pista de destino.
     */
    acceptGhostSuggestion(ghostId) {
        const index = this.ghostTrack.findIndex(g => g.id === ghostId);
        if (index === -1) return false;

        const suggestion = this.ghostTrack[index];
        if (suggestion.track && this.isTrackLocked(suggestion.track)) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("A pista de destino está travada com cadeado", "warning");
            }
            return false;
        }
        if (suggestion.targetClipId) {
            const targetCut = (this._getCuts() || []).find(c => c.id === suggestion.targetClipId);
            if (targetCut && this.isTrackLocked(targetCut.track)) {
                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast("A pista alvo está travada com cadeado", "warning");
                }
                return false;
            }
        }

        this.history.record(() => {
            const currentCuts = this.conformCuts(this._getCuts());
            const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;

            // Monta o(s) clipe(s) da sugestão: foto = still único (sem áudio); vídeo = par A/V
            const buildPair = (timelineStartFrame) => {
                if (suggestion.type === "photo") {
                    return [{
                        id: `cut_${stamp}`,
                        type: "photo",
                        photo_id: suggestion.photo_id,
                        video_id: null,
                        inFrame: suggestion.inFrame,
                        outFrame: suggestion.outFrame,
                        in: suggestion.in,
                        out: suggestion.out,
                        track: suggestion.track,
                        link_id: null,
                        origin: suggestion.origin || "ai",
                        effects: [{ type: "fit", mode: "fit" }],
                        timelineStartFrame
                    }];
                }
                const audioTrackId = this.pairedAudioTrackId(suggestion.track);
                const linkId = audioTrackId ? `link_${stamp}` : null;
                const base = {
                    type: "video",
                    video_id: suggestion.video_id,
                    inFrame: suggestion.inFrame,
                    outFrame: suggestion.outFrame,
                    in: suggestion.in,
                    out: suggestion.out,
                    link_id: linkId,
                    origin: suggestion.origin || "ai",
                    alternatives: suggestion.alternatives || []
                };
                const pair = [{ ...base, id: `cut_${stamp}`, track: suggestion.track, timelineStartFrame }];
                if (audioTrackId) {
                    pair.push({ ...base, id: `cut_${stamp}_a`, track: audioTrackId, timelineStartFrame });
                }
                return pair;
            };

            // Remove um clipe e o par vinculado a ele (preservando parceiros em pistas travadas)
            const removeWithPartner = (clipId) => {
                const target = currentCuts.find(c => c.id === clipId);
                if (!target || this.isTrackLocked(target.track)) return;
                const removeIds = new Set([target.id]);
                if (target.link_id) {
                    currentCuts.forEach(c => {
                        if (c.link_id === target.link_id) {
                            if (this.isTrackLocked(c.track)) {
                                c.link_id = null;
                            } else {
                                removeIds.add(c.id);
                            }
                        }
                    });
                }
                for (let i = currentCuts.length - 1; i >= 0; i--) {
                    if (removeIds.has(currentCuts[i].id)) currentCuts.splice(i, 1);
                }
            };

            // REPLACE sem alvo válido degrada para INSERT na posição do ghost —
            // aceitar uma sugestão nunca pode ser um no-op silencioso
            let action = suggestion.action;
            if (action === "REPLACE" &&
                (!suggestion.targetClipId || !currentCuts.some(c => c.id === suggestion.targetClipId))) {
                console.warn(`[Timeline] REPLACE sem clipe alvo (${suggestion.targetClipId}); inserindo na posição sugerida.`);
                action = "INSERT";
            }

            if (action === "INSERT") {
                currentCuts.push(...buildPair(suggestion.timelineStartFrame));
            } else if (action === "DELETE" && suggestion.targetClipId) {
                removeWithPartner(suggestion.targetClipId);
            } else if (action === "REPLACE" && suggestion.targetClipId) {
                // Substitui no mesmo índice (preserva a ordem do ripple na pista magnética)
                const targetIdx = currentCuts.findIndex(c => c.id === suggestion.targetClipId);
                if (targetIdx !== -1) {
                    const old = currentCuts[targetIdx];
                    const pair = buildPair(old.timelineStartFrame);
                    currentCuts[targetIdx] = pair[0];
                    if (old.link_id) {
                        for (let i = currentCuts.length - 1; i >= 0; i--) {
                            const c = currentCuts[i];
                            if (c.link_id === old.link_id && c.id !== pair[0].id) currentCuts.splice(i, 1);
                        }
                    }
                    if (pair[1]) currentCuts.push(pair[1]);
                }
            }

            // Remove da lista de sugestões
            this.ghostTrack.splice(index, 1);

            // Ordena os cortes por início na timeline para que a inserção na pista magnética respeite a ordem cronológica
            currentCuts.sort((a, b) => {
                const startA = a.timelineStartFrame !== undefined ? a.timelineStartFrame : (a.timeline_start || 0) * this.fps;
                const startB = b.timelineStartFrame !== undefined ? b.timelineStartFrame : (b.timeline_start || 0) * this.fps;
                return startA - startB;
            });

            // Emite eventos
            this._setCuts(currentCuts);
            this._emit("timelineGhostUpdated", this.ghostTrack);
        });
    }

    /**
     * Rejeita e descarta uma sugestão de IA.
     */
    rejectGhostSuggestion(ghostId) {
        const index = this.ghostTrack.findIndex(g => g.id === ghostId);
        if (index === -1) return;

        this.history.record(() => {
            this.ghostTrack.splice(index, 1);
            this._emit("timelineGhostUpdated", this.ghostTrack);
        });
    }

    /**
     * Aceita em lote todas as sugestões ativas da trilha fantasma (ghostTrack),
     * aplicando as mutações de forma atômica no estado da timeline.
     */
    acceptAllGhostSuggestions() {
        if (!this.ghostTrack || this.ghostTrack.length === 0) {
            return { acceptedCount: 0, finalCuts: this._getCuts() };
        }

        const count = this.ghostTrack.length;
        this.history.record(() => {
            const currentCuts = this.conformCuts(this._getCuts());
            const ghostsToProcess = [...this.ghostTrack];

            ghostsToProcess.forEach((suggestion) => {
                const stamp = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
                const buildPair = (timelineStartFrame) => {
                    if (suggestion.type === "photo") {
                        return [{
                            id: `cut_${stamp}`,
                            type: "photo",
                            photo_id: suggestion.photo_id,
                            video_id: null,
                            inFrame: suggestion.inFrame,
                            outFrame: suggestion.outFrame,
                            in: suggestion.in,
                            out: suggestion.out,
                            track: suggestion.track,
                            link_id: null,
                            origin: suggestion.origin || "ai",
                            effects: [{ type: "fit", mode: "fit" }],
                            timelineStartFrame
                        }];
                    }
                    const audioTrackId = suggestion.audioTrackId || this.pairedAudioTrackId(suggestion.track);
                    const linkId = audioTrackId ? `link_${stamp}` : null;
                    const base = {
                        type: "video",
                        video_id: suggestion.video_id,
                        inFrame: suggestion.inFrame,
                        outFrame: suggestion.outFrame,
                        in: suggestion.in,
                        out: suggestion.out,
                        link_id: linkId,
                        origin: suggestion.origin || "ai",
                        alternatives: suggestion.alternatives || []
                    };
                    const pair = [{ ...base, id: `cut_${stamp}`, track: suggestion.track, timelineStartFrame }];
                    if (audioTrackId) {
                        pair.push({ ...base, id: `cut_${stamp}_a`, track: audioTrackId, timelineStartFrame });
                    }
                    return pair;
                };

                const removeWithPartner = (clipId) => {
                    const target = currentCuts.find(c => c.id === clipId);
                    if (!target) return;
                    const removeIds = new Set([target.id]);
                    if (target.link_id) {
                        currentCuts.forEach(c => { if (c.link_id === target.link_id) removeIds.add(c.id); });
                    }
                    for (let i = currentCuts.length - 1; i >= 0; i--) {
                        if (removeIds.has(currentCuts[i].id)) currentCuts.splice(i, 1);
                    }
                };

                let action = suggestion.action;
                if (action === "REPLACE" && (!suggestion.targetClipId || !currentCuts.some(c => c.id === suggestion.targetClipId))) {
                    action = "INSERT";
                }

                if (action === "INSERT") {
                    currentCuts.push(...buildPair(suggestion.timelineStartFrame));
                } else if (action === "DELETE" && suggestion.targetClipId) {
                    removeWithPartner(suggestion.targetClipId);
                } else if (action === "REPLACE" && suggestion.targetClipId) {
                    const targetIdx = currentCuts.findIndex(c => c.id === suggestion.targetClipId);
                    if (targetIdx !== -1) {
                        const old = currentCuts[targetIdx];
                        const pair = buildPair(old.timelineStartFrame);
                        currentCuts[targetIdx] = pair[0];
                        if (old.link_id) {
                            for (let i = currentCuts.length - 1; i >= 0; i--) {
                                const c = currentCuts[i];
                                if (c.link_id === old.link_id && c.id !== pair[0].id) currentCuts.splice(i, 1);
                            }
                        }
                        if (pair[1]) currentCuts.push(pair[1]);
                    }
                }
            });

            currentCuts.sort((a, b) => {
                const startA = a.timelineStartFrame !== undefined ? a.timelineStartFrame : (a.timeline_start || 0) * this.fps;
                const startB = b.timelineStartFrame !== undefined ? b.timelineStartFrame : (b.timeline_start || 0) * this.fps;
                return startA - startB;
            });

            this.ghostTrack = [];
            this._setCuts(currentCuts);
            this._emit("timelineGhostUpdated", this.ghostTrack);
            this._emit("timelineCutsUpdated", currentCuts);
        });

        return { acceptedCount: count, finalCuts: this._getCuts() };
    }

    /**
     * Rejeita em lote todas as sugestões da trilha fantasma (ghostTrack),
     * sem alterar os cortes ativos na timeline.
     */
    rejectAllGhostSuggestions() {
        const count = this.ghostTrack ? this.ghostTrack.length : 0;
        this.history.record(() => {
            this.ghostTrack = [];
            this._emit("timelineGhostUpdated", this.ghostTrack);
        });
        return { rejectedCount: count };
    }

    /**
     * Retorna o resumo estruturado de diferenças da proposta fantasma (Diff Summary).
     */
    getTimelineDiffSummary() {
        const ghosts = this.ghostTrack || [];
        const additions = ghosts.filter(g => g.action === "INSERT").length;
        const replacements = ghosts.filter(g => g.action === "REPLACE").length;
        const deletions = ghosts.filter(g => g.action === "DELETE").length;
        const tracks = new Set(ghosts.map(g => g.track).filter(Boolean));
        
        let deltaDurationS = 0;
        ghosts.forEach(g => {
            const dur = framesToSeconds(g.outFrame - g.inFrame, this.fps);
            if (g.action === "INSERT") deltaDurationS += dur;
            else if (g.action === "DELETE") deltaDurationS -= dur;
        });

        return {
            total: ghosts.length,
            additions,
            replacements,
            deletions,
            affectedTracks: Array.from(tracks),
            netDurationDeltaS: deltaDurationS
        };
    }

    /**
     * Popula a timeline com marcadores editoriais gerados pelo Agente Copilot,
     * incluindo rótulos de beat narrativo, cores temáticas e justificativas dramáticas.
     * @param {Array<Object>} markersList - Lista de marcadores a injetar
     * @returns {Array<Object>} Marcadores criados e registrados
     */
    populateRoughCutMarkers(markersList = []) {
        if (!Array.isArray(markersList) || markersList.length === 0) return [];
        const createdMarkers = [];
        
        this.history.record(() => {
            markersList.forEach((m, idx) => {
                let frame = m.frame;
                if (frame === undefined || frame === null) {
                    const startS = m.timeline_start !== undefined ? m.timeline_start : (m.start_s || 0);
                    frame = secondsToFrames(startS, this.fps);
                }
                const label = m.label || `Beat ${idx + 1}`;
                const color = m.color || "#8b5cf6";
                const comment = m.comment || m.dramatic_justification || "Justificativa Dramática do Primeiro Corte";
                const clipId = m.clipId || m.clip_id || undefined;
                
                const marker = this.addMarker({
                    frame: Math.round(frame),
                    label,
                    color,
                    comment,
                    clipId
                });
                if (marker) createdMarkers.push(marker);
            });
            this._emit("timelineMarkersChanged", this.markers);
        });

        return createdMarkers;
    }

    /**
     * Substitui a mídia de um clipe na timeline por uma candidata do carrossel de alternativas.
     */
    replaceClipWithAlternative(clipId, alternativeVideoId, newIn, newOut, useIdealDuration) {
        const preClip = (this._getCuts() || []).find(c => c.id === clipId);
        if (!preClip || this.isTrackLocked(preClip.track)) return false;

        this.history.record(() => {
            const currentCuts = this.conformCuts(this._getCuts());
            const targetIdx = currentCuts.findIndex(c => c.id === clipId);
            if (targetIdx === -1) return;

            const targetVideoClip = currentCuts[targetIdx];
            if (this.isTrackLocked(targetVideoClip.track)) return;
            const oldDuration = targetVideoClip.out - targetVideoClip.in;

            // Determinar nova duração do slot
            let newDuration = oldDuration;
            if (useIdealDuration) {
                newDuration = newOut - newIn;
            } else {
                newOut = newIn + oldDuration;
            }
            const delta = newDuration - oldDuration;

            // Encontrar parceiro de áudio (somente se a pista de áudio não estiver travada)
            const rawAudioPartner = targetVideoClip.link_id
                ? currentCuts.find(c => c.link_id === targetVideoClip.link_id && c.id !== targetVideoClip.id)
                : null;
            const audioPartner = (rawAudioPartner && !this.isTrackLocked(rawAudioPartner.track)) ? rawAudioPartner : null;

            // A mídia atual vira alternativa (a troca é reversível pelo carrossel)
            const alts = targetVideoClip.alternatives || [];
            if (!alts.some(a => a.video_id === targetVideoClip.video_id)) {
                alts.push({
                    video_id: targetVideoClip.video_id,
                    in_s: targetVideoClip.in,
                    out_s: targetVideoClip.out,
                    ideal_duration_s: oldDuration,
                    reason: "Escolha anterior neste slot"
                });
            }
            targetVideoClip.alternatives = alts;

            // Atualizar o vídeo original
            targetVideoClip.video_id = alternativeVideoId;
            targetVideoClip.in = newIn;
            targetVideoClip.out = newOut;
            targetVideoClip.inFrame = Math.round(newIn * this.fps);
            targetVideoClip.outFrame = Math.round(newOut * this.fps);

            // Atualizar o áudio parceiro
            if (audioPartner) {
                audioPartner.video_id = alternativeVideoId;
                audioPartner.in = newIn;
                audioPartner.out = newOut;
                audioPartner.inFrame = Math.round(newIn * this.fps);
                audioPartner.outFrame = Math.round(newOut * this.fps);
            }

            // Se for alteração de duração com ripple, empurra clipes seguintes nas pistas sincronizadas (Sync Lock)
            if (delta !== 0) {
                const deltaFrames = Math.round(delta * this.fps);
                const targetEndFrame = (targetVideoClip.timelineStartFrame || 0) + Math.round(oldDuration * this.fps);
                const syncTracks = this.getSyncLockedTrackIds();

                currentCuts.forEach(c => {
                    if (c.id !== targetVideoClip.id && (!targetVideoClip.link_id || c.link_id !== targetVideoClip.link_id) &&
                        syncTracks.includes(c.track) && (c.timelineStartFrame || 0) >= targetEndFrame - 1) {
                        c.timelineStartFrame = Math.max(0, (c.timelineStartFrame || 0) + deltaFrames);
                        c.timeline_start = c.timelineStartFrame / this.fps;
                    }
                });
            }

            // Ordena os cortes por início na timeline para que a inserção na pista magnética respeite a ordem cronológica
            currentCuts.sort((a, b) => {
                const startA = a.timelineStartFrame !== undefined ? a.timelineStartFrame : (a.timeline_start || 0) * this.fps;
                const startB = b.timelineStartFrame !== undefined ? b.timelineStartFrame : (b.timeline_start || 0) * this.fps;
                return startA - startB;
            });

            // Atualiza os cortes
            this._setCuts(currentCuts);
        });
    }

    /**
     * Substituição de Clipe na Timeline (Replace Edit — Task 9):
     * Troca a mídia de um clipe existente (vídeo ou foto) por outra mídia da
     * biblioteca mantendo, por construção, TODAS as propriedades do clipe original:
     * posição (timelineStartFrame), DURAÇÃO exata (outFrame - inFrame), efeitos e
     * animações (Ken Burns, Transform, Crop, Cor), velocidade, cor, rotação e keyframes —
     * o objeto do clipe NÃO é recriado, apenas video_id/photo_id/type e a janela in/out.
     *
     * A janela da nova mídia é ancorada pelo IN (alignMode "in", padrão) ou pelo OUT
     * (alignMode "out") da fonte, e clampada à duração real da mídia bruta; se a mídia
     * nova for mais curta que o clipe, a duração é reduzida à mídia inteira
     * (durationAdjusted = true) em vez de gerar quadro congelado.
     *
     * Pares A/V vinculados: substituição por outro VÍDEO atualiza o áudio parceiro em
     * sincronia (preserva syncOffset de J/L-cuts); substituição por FOTO remove o áudio
     * vinculado (foto não possui faixa de áudio).
     *
     * A operação NUNCA move outros clipes: sem ripple, sem gaps, sem colisões.
     *
     * @param {string} targetClipId ID do clipe da timeline a substituir.
     * @param {number|string} newMediaId ID da nova mídia (vídeo ou foto).
     * @param {"in"|"out"|"range"} [alignMode="in"] Ancoragem da janela da nova mídia (pelo IN, pelo OUT, ou trecho explícito [IN–OUT] do modo "range" — Replace com Alt+Ctrl).
     * @param {{mediaType?: "video"|"photo", sourceInSec?: number, sourceOutSec?: number, maxDurationFrames?: number}} [options] maxDurationFrames limita a duração ao espaço livre na pista (a substituição nunca invade o clipe seguinte).
     * @returns {{success: boolean, reason?: string, clip?: Object, removedPartnerId?: string|null, durationAdjusted?: boolean}}
     */
    replaceClip(targetClipId, newMediaId, alignMode = "in", options = {}) {
        const fail = (reason) => ({ success: false, reason, clip: null, removedPartnerId: null, durationAdjusted: false });

        const cuts = this.conformCuts(this._getCuts() || []);
        const target = cuts.find(c => c.id === targetClipId);
        if (!target) return fail("target_not_found");

        // Somente clipes de vídeo/foto em pistas de vídeo podem ser substituídos
        if (target.type === "text" || target.type === "adjustment" || this.trackKindOf(target.track) !== "video") {
            return fail("invalid_target");
        }

        const trackObj = this.getTrack(target.track);
        if (trackObj && trackObj.locked) return fail("track_locked");

        // Resolve a nova mídia (vídeo x foto). Sem hint de tipo, prefere a tabela de vídeos.
        const requestedType = options.mediaType || options.type || null;
        let video = null;
        let photo = null;
        if (requestedType !== "photo") video = (this._getMediaCatalog().allVideos || []).find(v => String(v.id) === String(newMediaId)) || null;
        if (requestedType !== "video") photo = (this._getMediaCatalog().allPhotos || []).find(p => String(p.id) === String(newMediaId)) || null;
        let isNewVideo;
        if (requestedType === "photo") isNewVideo = false;
        else if (requestedType === "video") isNewVideo = true;
        else isNewVideo = Boolean(video) || !photo;
        const media = isNewVideo ? video : photo;
        if (!media) return fail("media_not_found");

        const fps = this.fps || 24;
        const oldDur = Math.max(1, Math.round(target.outFrame - target.inFrame));

        // Duração máxima da mídia bruta da nova fonte (fotos/geradores são estáticos = Infinity)
        let maxMedia = Infinity;
        if (isNewVideo) {
            const durSec = (media.duration !== undefined && media.duration !== null && Number.isFinite(Number(media.duration)) && Number(media.duration) > 0)
                ? Number(media.duration) : null;
            if (durSec !== null) maxMedia = Math.max(1, Math.round(durSec * fps));
        }

        // Espaço livre na pista: a substituição NUNCA invade o clipe seguinte.
        // Informado pelo chamador (opcional); default = sem limite.
        const maxRoom = (options.maxDurationFrames !== undefined && options.maxDurationFrames !== null && Number.isFinite(Number(options.maxDurationFrames)))
            ? Math.max(1, Math.round(Number(options.maxDurationFrames)))
            : Infinity;

        // Janela da nova mídia
        const toFrame = (sec) => (sec === null || sec === undefined || !Number.isFinite(Number(sec))) ? null : Math.round(Number(sec) * fps);
        let newIn;
        let newOut;
        let durationAdjusted = false;

        if (alignMode === "range") {
            // Trecho explícito [IN–OUT] escolhido pelo usuário (Replace Edit com Alt+Ctrl)
            const reqIn = Math.max(0, toFrame(options.sourceInSec) ?? 0);
            const reqOut = Math.max(reqIn + 1, toFrame(options.sourceOutSec) ?? (reqIn + oldDur));
            const reqDur = reqOut - reqIn;
            if (!isNewVideo) {
                // Fotos: sem janela interna — o trecho define apenas a nova duração
                newIn = 0;
                newOut = Math.max(1, Math.min(reqDur, maxRoom));
            } else {
                newIn = reqIn;
                if (Number.isFinite(maxMedia) && newIn > maxMedia - 1) newIn = Math.max(0, maxMedia - 1);
                newOut = reqOut;
                if (Number.isFinite(maxMedia) && newOut > maxMedia) newOut = maxMedia;
                if ((newOut - newIn) > maxRoom) newOut = newIn + maxRoom;
                newOut = Math.max(newIn + 1, newOut);
            }
            durationAdjusted = (newOut - newIn) !== reqDur;
        } else if (!isNewVideo) {
            // Fotos (still): a janela é apenas a duração (inFrame = 0, como em addPhotoCut)
            const newDur = Math.min(oldDur, maxRoom);
            newIn = 0;
            newOut = newDur;
            durationAdjusted = newDur < oldDur;
        } else {
            // Duração preservada com clamp rígido à mídia bruta (evita fim congelado)
            let newDur = Number.isFinite(maxMedia) ? Math.min(oldDur, maxMedia) : oldDur;
            newDur = Math.min(newDur, maxRoom);
            const sourceOutF = toFrame(options.sourceOutSec);
            let anchorIn = (alignMode === "out" && sourceOutF !== null) ? (sourceOutF - newDur) : toFrame(options.sourceInSec);
            if (anchorIn === null || !Number.isFinite(anchorIn)) anchorIn = 0;
            newIn = Math.max(0, Math.round(anchorIn));
            if (Number.isFinite(maxMedia) && (newIn + newDur) > maxMedia) newIn = Math.max(0, maxMedia - newDur);
            newOut = newIn + newDur;
            durationAdjusted = newDur < oldDur;
        }

        let removedPartnerId = null;

        this.history.record(() => {
            const working = cuts.find(c => c.id === targetClipId);
            if (!working) return;

            // Troca a identidade da mídia SEM recriar o clipe (efeitos/Ken Burns, cor,
            // rotação, velocidade, keyframes e demais propriedades permanecem intactos)
            working.type = isNewVideo ? "video" : "photo";
            working.video_id = isNewVideo ? media.id : null;
            working.photo_id = isNewVideo ? null : media.id;
            working.inFrame = Math.round(newIn);
            working.outFrame = Math.round(newOut);
            working.in = Math.round(newIn) / fps;
            this.sincronizarOutDoClipe(working); // velocidade é preservada: out = in + duração * speed

            // Par A/V vinculado
            if (working.link_id) {
                const partner = cuts.find(c => c.id !== working.id && c.link_id === working.link_id) || null;
                if (partner) {
                    if (this.isTrackLocked(partner.track)) {
                        // Pista do parceiro travada com cadeado: preserva parceiro intacto desvinculando-o
                        partner.link_id = null;
                        working.link_id = null;
                    } else if (isNewVideo) {
                        // Mantém o par sincronizado (preserva syncOffset de J/L-cuts)
                        partner.video_id = media.id;
                        partner.inFrame = working.inFrame;
                        partner.outFrame = working.outFrame;
                        partner.in = working.in;
                        partner.out = working.out;
                    } else {
                        // Foto não possui faixa de áudio: remove o segmento vinculado
                        const idx = cuts.indexOf(partner);
                        if (idx !== -1) cuts.splice(idx, 1);
                        removedPartnerId = partner.id;
                        working.link_id = null;
                    }
                } else if (!isNewVideo) {
                    working.link_id = null;
                }
            }

            cuts.sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));

            this._setCuts(cuts);
            this.selectedClipId = working.id;
            this.selectedClipIds = new Set([working.id]);
            this.selectedTrack = working.track;
        });

        const updated = (this._getCuts() || []).find(c => c.id === targetClipId) || null;
        return { success: true, reason: null, clip: updated, removedPartnerId, durationAdjusted };
    }

    /**
     * Divide um clipe específico no frame indicado (Lâmina / Blade Tool).
     * @param {string} clipId ID do clipe a ser fatiado.
     * @param {number} splitFrame Posição do frame onde o corte ocorrerá.
     * @param {boolean} splitLinked Se true (padrão), fatia também o clipe parceiro vinculado (ex: áudio/vídeo).
     * @returns {object|null} Retorna os clipes criados ou null se a operação não puder ser executada.
     */
    splitClipAtFrame(clipId, splitFrame, splitLinked = true) {
        let result = null;
        this.history.record(() => {
            const currentCuts = [...this._getCuts()];
            const targetIdx = currentCuts.findIndex(c => c.id === clipId);
            if (targetIdx === -1) return;

            const clip = currentCuts[targetIdx];
            const track = this.getTrack(clip.track);
            if (track && track.locked) return;

            const fps = this.fps || 24;

            // Verifica se o frame intersecta o clipe estritamente
            const startFrame = clip.timelineStartFrame !== undefined ? clip.timelineStartFrame : Math.round((clip.timeline_start || 0) * fps);
            const durationFrames = clip.outFrame - clip.inFrame;
            const endFrame = startFrame + durationFrames;

            if (splitFrame <= startFrame || splitFrame >= endFrame) {
                return; // Ponto fora dos limites do clipe
            }

            // Descobrir se há clipe parceiro vinculado
            const partner = (splitLinked && clip.link_id)
                ? currentCuts.find(c => c.link_id === clip.link_id && c.id !== clip.id)
                : null;

            const partnerTrack = partner ? this.getTrack(partner.track) : null;
            const canSplitPartner = partner && (!partnerTrack || !partnerTrack.locked);

            const newLinkPartner = (clip.link_id && canSplitPartner)
                ? `link_${Date.now()}_${Math.floor(Math.random() * 900 + 100)}`
                : null;

            const doSplit = (c, linkId) => {
                const cStart = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
                const offsetFrames = splitFrame - cStart;

                // Criar o segundo clipe (parte direita)
                const secondClip = {
                    ...c,
                    id: `cut_${Date.now()}_${Math.floor(Math.random() * 900 + 100)}_${c.id.endsWith("_a") ? "a" : "v"}`,
                    effects: Array.isArray(c.effects) ? JSON.parse(JSON.stringify(c.effects)) : [],
                    keyframes: this._clonarValorJson(c.keyframes, {}),
                    ...(c.keyframes_meta !== undefined ? { keyframes_meta: this._clonarValorJson(c.keyframes_meta, {}) } : {}),
                    timelineStartFrame: splitFrame,
                    timeline_start: splitFrame / fps,
                    link_id: linkId
                };
                // Direita: perde a cabeça até o corte; esquerda: perde a cauda depois dele
                // (com velocidade/reverso a fonte anda na escala certa).
                const baseIn = c.inFrame, baseOut = c.outFrame;
                this.aplicarCabeca(secondClip, baseIn, baseOut, offsetFrames, { deslocarFaixas: false });
                this.aplicarCauda(c, baseIn, baseOut, offsetFrames - (baseOut - baseIn));
                this._dividirFaixasAudio(c, secondClip, offsetFrames / fps);

                currentCuts.push(secondClip);
                return secondClip;
            };

            const rightTarget = doSplit(clip, newLinkPartner);
            let rightPartner = null;

            if (canSplitPartner) {
                const pStart = partner.timelineStartFrame !== undefined ? partner.timelineStartFrame : Math.round((partner.timeline_start || 0) * fps);
                const pEnd = pStart + (partner.outFrame - partner.inFrame);
                if (splitFrame > pStart && splitFrame < pEnd) {
                    rightPartner = doSplit(partner, newLinkPartner);
                }
            }

            this._setCuts(currentCuts);
            result = {
                leftClip: clip,
                rightClip: rightTarget,
                partnerRightClip: rightPartner
            };
        });
        return result;
    }

    /**
     * Divide todos os clipes que interceptam o frame em todas as pistas destravadas (Lâmina Global / Shift+C).
     * @param {number} splitFrame Frame onde o corte global ocorrerá.
     * @returns {Array<object>} Lista dos novos clipes gerados no lado direito.
     */
    splitAllTracksAtFrame(splitFrame) {
        let createdClips = [];
        this.history.record(() => {
            const currentCuts = [...this._getCuts()];
            const fps = this.fps || 24;

            // Conjunto de IDs de pistas destravadas e ativas (não IA)
            const unlockedTrackIds = new Set(
                this.tracks.filter(t => !t.locked && t.kind !== "ai").map(t => t.id)
            );

            // Filtra clipes que cruzam o frame nas pistas destravadas
            const targets = currentCuts.filter(c => {
                if (!unlockedTrackIds.has(c.track)) return false;
                const s = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
                const e = s + (c.outFrame - c.inFrame);
                return splitFrame > s && splitFrame < e;
            });

            if (targets.length === 0) return;

            // Mapa para compartilhar novos IDs de link entre parceiros divididos juntos
            const linkMap = new Map();

            for (const c of targets) {
                const cStart = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
                const offsetFrames = splitFrame - cStart;

                let newLinkId = null;
                if (c.link_id) {
                    if (!linkMap.has(c.link_id)) {
                        linkMap.set(c.link_id, `link_${Date.now()}_${Math.floor(Math.random() * 900 + 100)}`);
                    }
                    newLinkId = linkMap.get(c.link_id);
                }

                const secondClip = {
                    ...c,
                    id: `cut_${Date.now()}_${Math.floor(Math.random() * 900 + 100)}_${c.id.endsWith("_a") ? "a" : "v"}`,
                    effects: Array.isArray(c.effects) ? JSON.parse(JSON.stringify(c.effects)) : [],
                    keyframes: this._clonarValorJson(c.keyframes, {}),
                    ...(c.keyframes_meta !== undefined ? { keyframes_meta: this._clonarValorJson(c.keyframes_meta, {}) } : {}),
                    timelineStartFrame: splitFrame,
                    timeline_start: splitFrame / fps,
                    link_id: newLinkId
                };
                const baseIn = c.inFrame, baseOut = c.outFrame;
                this.aplicarCabeca(secondClip, baseIn, baseOut, offsetFrames, { deslocarFaixas: false });
                this.aplicarCauda(c, baseIn, baseOut, offsetFrames - (baseOut - baseIn));
                this._dividirFaixasAudio(c, secondClip, offsetFrames / fps);

                currentCuts.push(secondClip);
                createdClips.push(secondClip);
            }

            this._setCuts(currentCuts);
        });
        return createdClips;
    }

    /**
     * Divide um clipe em dois no frame especificado (mantido para compatibilidade).
     */
    splitClip(clipId, splitFrame) {
        if (!clipId) {
            return this.splitAtPlayhead(true);
        }
        return this.splitClipAtFrame(clipId, splitFrame, true);
    }

    /**
     * Divide o(s) clipe(s) que interceptam a agulha (Playhead).
     * Se houver clipe selecionado que cruza a agulha, divide o selecionado.
     * Se nenhum clipe estiver selecionado (ou o selecionado não cruzar a agulha),
     * busca automaticamente o clipe sob a agulha:
     *   1º na pista ativa (this.selectedTrack);
     *   2º na pista V1;
     *   3º em qualquer pista de vídeo destravada sob a agulha;
     *   4º em qualquer outra pista destravada sob a agulha.
     * 
     * @param {boolean} [splitLinked=true] Se true (padrão), divide também o par vinculado (ex: áudio/vídeo).
     * @returns {object|null} Retorna o objeto resultado com { leftClip, rightClip, partnerRightClip } ou null se nenhum clipe interceptar.
     */
    splitAtPlayhead(splitLinked = true) {
        const playhead = this.playheadFrame || 0;
        const cuts = this._getCuts() || [];
        if (cuts.length === 0) return null;
        const fps = this.fps || 24;

        const coversPlayhead = (c) => {
            const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
            const dur = (c.outFrame || 0) - (c.inFrame || 0);
            const end = start + dur;
            return playhead > start && playhead < end;
        };

        // 1. Clipes selecionados em pistas destravadas que cruzam a agulha
        let targets = [];
        if (this.selectedClipIds && this.selectedClipIds.size > 0) {
            targets = cuts.filter(c => this.selectedClipIds.has(c.id) && !this.isTrackLocked(c.track) && coversPlayhead(c));
        } else if (this.selectedClipId) {
            const c = cuts.find(item => item.id === this.selectedClipId);
            if (c && !this.isTrackLocked(c.track) && coversPlayhead(c)) {
                targets.push(c);
            }
        }

        // 2. Se nenhum clipe selecionado cruzar a agulha, busca automaticamente sob o playhead
        if (targets.length === 0) {
            const unlockedTracks = new Set(
                (this.tracks || []).filter(t => !t.locked && t.kind !== "ai").map(t => t.id)
            );

            // a) Pista selecionada no momento (se for válida e destravada)
            if (this.selectedTrack && unlockedTracks.has(this.selectedTrack)) {
                const trackClip = cuts.find(c => c.track === this.selectedTrack && coversPlayhead(c));
                if (trackClip) targets.push(trackClip);
            }

            // b) Pista principal de vídeo "V1" (se destravada)
            if (targets.length === 0 && unlockedTracks.has("V1")) {
                const v1Clip = cuts.find(c => c.track === "V1" && coversPlayhead(c));
                if (v1Clip) targets.push(v1Clip);
            }

            // c) Qualquer clipe de vídeo sob a agulha em pistas destravadas
            if (targets.length === 0) {
                const videoClip = cuts.find(c => unlockedTracks.has(c.track) && c.track && c.track.startsWith("V") && coversPlayhead(c));
                if (videoClip) targets.push(videoClip);
            }

            // d) Qualquer outro clipe (áudio, texto, etc.) sob a agulha em pistas destravadas
            if (targets.length === 0) {
                const anyClip = cuts.find(c => unlockedTracks.has(c.track) && coversPlayhead(c));
                if (anyClip) targets.push(anyClip);
            }
        }

        if (targets.length === 0) return null;

        const processedIds = new Set();
        let finalResult = null;

        for (const target of targets) {
            if (processedIds.has(target.id)) continue;
            const res = this.splitClipAtFrame(target.id, playhead, splitLinked);
            if (res) {
                finalResult = res;
                processedIds.add(target.id);
                if (res.leftClip) processedIds.add(res.leftClip.id);
                if (res.rightClip) {
                    processedIds.add(res.rightClip.id);
                    this.selectedClipId = res.rightClip.id;
                    if (this.selectedClipIds) {
                        this.selectedClipIds.clear();
                        this.selectedClipIds.add(res.rightClip.id);
                    }
                }
                if (res.partnerRightClip) {
                    processedIds.add(res.partnerRightClip.id);
                    if (this.selectedClipIds) {
                        this.selectedClipIds.add(res.partnerRightClip.id);
                    }
                }
            }
        }

        return finalResult;
    }

    /**
     * Captura o quadro sob a agulha (ou no frame especificado) e insere um clipe estático (still)
     * na timeline com duração configurável (padrão 3s) em modo Ripple ou Overwrite.
     * 
     * @param {string|null} [clipId=null] ID do clipe a ser congelado. Se nulo, busca automaticamente sob o playhead.
     * @param {number|null} [playheadFrame=null] Frame na timeline. Se nulo, usa o playheadFrame atual.
     * @param {number} [durationSec=3.0] Duração do clipe estático em segundos (padrão 3.0s).
     * @param {string} [mode="ripple"] Modo de inserção: "ripple" (empurra para frente) ou "overwrite" (sobrescreve).
     * @returns {object|null} Retorna o novo clipe congelado inserido ou null se a operação não puder ser realizada.
     */
    createFreezeFrameCut(clipId = null, playheadFrame = null, durationSec = 3.0, mode = "ripple") {
        const fps = this.fps || 24;
        const targetFrame = (playheadFrame !== null && playheadFrame !== undefined)
            ? Math.round(playheadFrame)
            : (this.playheadFrame !== undefined ? this.playheadFrame : Math.round(((typeof STATE !== "undefined" && STATE ? STATE.currentTime : 0) || 0) * fps));

        const cuts = this._getCuts() || [];
        if (cuts.length === 0) return null;

        const durSec = Math.max(0.1, Number(durationSec) || 3.0);
        const durationFrames = Math.max(1, Math.round(durSec * fps));

        const coversFrame = (c) => {
            const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
            const dur = (c.outFrame || 0) - (c.inFrame || 0);
            const end = start + dur;
            return targetFrame >= start && targetFrame <= end;
        };

        let targetClip = null;

        // Função auxiliar para checar se uma pista é de vídeo
        const isVideoTrack = (trackId) => {
            if (!trackId) return false;
            const t = this.getTrack(trackId);
            if (t) return t.kind === "video";
            return String(trackId).startsWith("V");
        };

        // 1. Se clipId foi fornecido:
        if (clipId) {
            const found = cuts.find(c => c.id === clipId);
            if (found) {
                if (isVideoTrack(found.track)) {
                    targetClip = found;
                } else if (found.link_id) {
                    // Se o usuário clicou ou selecionou o áudio vinculado,
                    // localiza obrigatoriamente o corte de VÍDEO correspondente
                    targetClip = cuts.find(c => c.link_id === found.link_id && isVideoTrack(c.track)) || null;
                }
            }
        }

        // 2. Se não achou por clipId, busca entre os selecionados que cruzam a agulha (prioridade estrita para VÍDEO)
        if (!targetClip) {
            const selectedCandidates = [];
            if (this.selectedClipIds && this.selectedClipIds.size > 0) {
                for (const id of this.selectedClipIds) {
                    const c = cuts.find(item => item.id === id);
                    if (c && coversFrame(c)) selectedCandidates.push(c);
                }
            } else if (this.selectedClipId) {
                const c = cuts.find(item => item.id === this.selectedClipId);
                if (c && coversFrame(c)) selectedCandidates.push(c);
            }

            // Prioriza diretamente clipe de vídeo entre os selecionados
            targetClip = selectedCandidates.find(c => isVideoTrack(c.track));

            // Se o selecionado for um corte de áudio vinculado a um vídeo, resolve o parceiro de vídeo
            if (!targetClip) {
                const audioCandidate = selectedCandidates.find(c => c.link_id);
                if (audioCandidate) {
                    targetClip = cuts.find(c => c.link_id === audioCandidate.link_id && isVideoTrack(c.track) && coversFrame(c));
                }
            }
        }

        // 3. Se nenhum selecionado cruza o playhead, busca automaticamente clipe de VÍDEO sob a agulha
        if (!targetClip) {
            const unlockedVideoTracks = (this.tracks || [])
                .filter(t => !t.locked && t.kind === "video")
                .map(t => t.id);

            const coversStrict = (c) => {
                const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
                const dur = (c.outFrame || 0) - (c.inFrame || 0);
                const end = start + dur;
                return targetFrame >= start && targetFrame < end;
            };

            const findVideoClip = (trId) => {
                return cuts.find(c => c.track === trId && coversStrict(c)) ||
                       cuts.find(c => c.track === trId && coversFrame(c));
            };

            // a) Pista selecionada no momento (se for de vídeo)
            if (this.selectedTrack && unlockedVideoTracks.includes(this.selectedTrack)) {
                targetClip = findVideoClip(this.selectedTrack);
            }
            // b) Pista principal de vídeo "V1"
            if (!targetClip && unlockedVideoTracks.includes("V1")) {
                targetClip = findVideoClip("V1");
            }
            // c) Qualquer pista de vídeo destravada sob a agulha (na ordem das pistas)
            if (!targetClip) {
                for (const trId of unlockedVideoTracks) {
                    const hit = findVideoClip(trId);
                    if (hit) {
                        targetClip = hit;
                        break;
                    }
                }
            }
            // d) Fallback para qualquer corte em pista não travada cuja pista comece com "V"
            if (!targetClip) {
                targetClip = cuts.find(c => c.track && c.track.startsWith("V") && !this.isTrackLocked(c.track) && coversStrict(c)) ||
                             cuts.find(c => c.track && c.track.startsWith("V") && !this.isTrackLocked(c.track) && coversFrame(c));
            }
        }

        // Se mesmo assim não houver clipe de vídeo sob a agulha, aborta com segurança
        if (!targetClip || !isVideoTrack(targetClip.track)) {
            return null;
        }

        const track = this.getTrack(targetClip.track);
        if (track && track.locked) return null;

        const cStart = targetClip.timelineStartFrame !== undefined ? targetClip.timelineStartFrame : Math.round((targetClip.timeline_start || 0) * fps);
        const cDur = (targetClip.outFrame || 0) - (targetClip.inFrame || 0);
        const cEnd = cStart + cDur;

        // Se fora dos limites
        if (targetFrame < cStart || targetFrame > cEnd) return null;

        const isTail = (targetFrame >= cEnd - 1);
        let actualInsertFrame = targetFrame;
        let freezeTimeSec = 0;
        let freezeFrameInSource = 0;

        if (isTail) {
            // No último frame visível (cEnd - 1) ou na borda final (cEnd):
            // Congela o último frame válido da mídia (outFrame - 1)
            // e anexa o bloco estático exatamente ao final do clipe (cEnd),
            // preservando o clipe inteiro e evitando gerar um fragmento residual indesejado de 1 frame.
            actualInsertFrame = cEnd;
        } else {
            actualInsertFrame = targetFrame;
        }
        // Congela o quadro que o player MOSTRA nesse ponto (na cauda, o último visível).
        // Antes a conta era in + offset/fps: num clipe a 200% ou reverso o freeze pegava
        // outro quadro da fonte, não o que estava na tela.
        if (targetClip.is_freeze) {
            freezeTimeSec = (targetClip.freeze_time !== undefined) ? targetClip.freeze_time : (targetClip.in || 0);
            freezeFrameInSource = (targetClip.freeze_frame !== undefined) ? targetClip.freeze_frame : (targetClip.inFrame || 0);
        } else {
            const quadroTela = isTail ? Math.max(cStart, cEnd - 1) : targetFrame;
            freezeTimeSec = this.fonteNoFrame({ ...targetClip, timelineStartFrame: cStart }, quadroTela);
            freezeFrameInSource = Math.round(freezeTimeSec * fps);
        }

        let createdFreezeClip = null;

        this.history.record(() => {
            const splitLinkMap = new Map();
            let currentCuts = this.conformCuts(this._getCuts());

            // Procura se tem clipe parceiro vinculado
            const partner = (targetClip.link_id)
                ? currentCuts.find(c => c.link_id === targetClip.link_id && c.id !== targetClip.id)
                : null;
            const partnerTrack = partner ? this.getTrack(partner.track) : null;
            const canShiftPartner = partner && (!partnerTrack || !partnerTrack.locked);

            const isOverwrite = mode === "overwrite";

            if (isOverwrite) {
                currentCuts = this.overwriteTimeRange(targetClip.track, actualInsertFrame, durationFrames, [], currentCuts, splitLinkMap);
            } else {
                // Modo ripple (padrão): abre espaço na pista do clipe, na do áudio vinculado e em toda pista com Sync Lock ligado
                currentCuts = this.rippleInsertEmPistasSincronizadas(
                    [targetClip.track, canShiftPartner ? partner.track : null],
                    actualInsertFrame, durationFrames, [], currentCuts, splitLinkMap
                );
            }

            const stamp = `${Date.now()}_${Math.floor(Math.random() * 900 + 100)}`;
            const rawName = targetClip.name || "";
            const cleanName = rawName.replace(/^(❄|\[Freeze[^\]]*\]|Freeze:|\s)+/gi, "").trim();

            createdFreezeClip = {
                id: `cut_${stamp}_freeze`,
                type: targetClip.type || "video",
                video_id: targetClip.video_id,
                parent_video_id: targetClip.parent_video_id || targetClip.video_id,
                photo_id: targetClip.photo_id || null,
                is_freeze: true,
                freeze_time: freezeTimeSec,
                freeze_frame: freezeFrameInSource,
                inFrame: freezeFrameInSource,
                outFrame: freezeFrameInSource + durationFrames,
                in: freezeTimeSec,
                out: freezeTimeSec + (durationFrames / fps),
                timelineStartFrame: actualInsertFrame,
                timeline_start: actualInsertFrame / fps,
                track: targetClip.track,
                link_id: null,
                rotation: targetClip.rotation || 0,
                effects: targetClip.effects ? JSON.parse(JSON.stringify(targetClip.effects)) : [{ type: "fit", mode: "fit" }],
                name: cleanName || undefined
            };

            currentCuts.push(createdFreezeClip);
            this._setCuts(currentCuts);

            this.selectedClipId = createdFreezeClip.id;
            if (this.selectedClipIds) {
                this.selectedClipIds.clear();
                this.selectedClipIds.add(createdFreezeClip.id);
            }
        });

        if (createdFreezeClip) {
            this._emit("timelineCutsChanged", this._getCuts());
            this._emit("timelineClipSelected", createdFreezeClip.id);
        }

        return createdFreezeClip;
    }

    /**
     * Altera a velocidade percentual, duração e sentido de reprodução de um clipe (Task 13).
     * Suporta recálculo proporcional de duração, reversão, ripple edit e sincronia de pares A/V vinculados.
     * @param {string} clipId - ID do clipe alvo (ou null para usar o clipe selecionado / sob a agulha)
     * @param {Object} options - { speed: number, durationFrames: number, reverse: boolean, ripple: boolean, pitchCorrection: boolean }
     * @returns {Object|null} Objeto com informações do clipe atualizado ou null em caso de falha.
     */
    changeClipSpeed(clipId, options = {}) {
        let targetId = clipId || this.selectedClipId;
        const cuts = this.conformCuts(this._getCuts() || []);
        let targetClip = cuts.find(c => c.id === targetId);

        // Se nenhum clipe informado ou selecionado, busca o clipe sob a agulha
        if (!targetClip && typeof this.playheadFrame === "number") {
            const curFrame = this.playheadFrame;
            // Prioriza pista de vídeo sobre áudio
            const underPlayhead = cuts.filter(c => {
                const s = c.timelineStartFrame || 0;
                const d = (c.outFrame || 0) - (c.inFrame || 0);
                return curFrame >= s && curFrame <= s + d;
            });
            targetClip = underPlayhead.find(c => this.trackKindOf(c.track) === "video") || underPlayhead[0] || null;
            if (targetClip) targetId = targetClip.id;
        }

        if (!targetClip) return null;

        const targetTrack = this.getTrack(targetClip.track);
        if (targetTrack && targetTrack.locked) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("A pista está travada com cadeado", "warning");
            }
            return null;
        }

        const fps = this.fps || 24;
        const oldDurFrames = Math.max(1, (targetClip.outFrame || 0) - (targetClip.inFrame || 0));

        // Base de frames de mídia sem distorção de velocidade anterior
        let baseMediaFrames = targetClip.source_duration_frames;
        if (!baseMediaFrames || isNaN(baseMediaFrames)) {
            const currentSpeed = (typeof targetClip.speed === "number" && targetClip.speed > 0) ? targetClip.speed : 1.0;
            baseMediaFrames = Math.max(1, Math.round(oldDurFrames * currentSpeed));
        }

        // Calcula nova velocidade e nova duração em frames
        let newSpeed = 1.0;
        let newDurFrames = oldDurFrames;

        if (options.durationFrames !== undefined && options.durationFrames !== null && Number(options.durationFrames) > 0) {
            newDurFrames = Math.max(1, Math.round(Number(options.durationFrames)));
            newSpeed = (options.speed !== undefined && options.speed !== null && Number(options.speed) > 0)
                ? Number(options.speed)
                : (baseMediaFrames / newDurFrames);
        } else if (options.speed !== undefined && options.speed !== null && Number(options.speed) > 0) {
            newSpeed = Math.max(0.01, Math.min(100.0, Number(options.speed)));
            newDurFrames = Math.max(1, Math.round(baseMediaFrames / newSpeed));
        } else if (typeof targetClip.speed === "number" && targetClip.speed > 0) {
            newSpeed = targetClip.speed;
            newDurFrames = Math.max(1, Math.round(baseMediaFrames / newSpeed));
        }

        const isReverse = options.reverse !== undefined ? !!options.reverse : !!targetClip.reverse;
        const pitchCorr = options.pitchCorrection !== undefined ? !!options.pitchCorrection : (targetClip.pitch_correction !== false);
        const timelineMode = options.mode || (options.ripple === false ? "none" : (options.cutSubsequent ? "cut" : "ripple"));
        const isRipple = timelineMode === "ripple";

        const deltaFrames = newDurFrames - oldDurFrames;
        const oldTargetStart = targetClip.timelineStartFrame || 0;
        const newTargetStart = (options.newTimelineStartFrame !== undefined && options.newTimelineStartFrame !== null)
            ? Math.max(0, Math.round(Number(options.newTimelineStartFrame)))
            : oldTargetStart;

        if (timelineMode === "cut" || timelineMode === "ripple") {
            this._lastClipSpeedMode = timelineMode;
        }

        // Procura parceiro vinculado A/V (respeita flag updateLinked: false para modo Alt desvinculado)
        const shouldUpdateLinked = options.updateLinked !== false;
        const partner = (shouldUpdateLinked && targetClip.link_id)
            ? cuts.find(c => c.link_id === targetClip.link_id && c.id !== targetClip.id)
            : null;
        const partnerTrack = partner ? this.getTrack(partner.track) : null;
        if (partner && partnerTrack && partnerTrack.locked) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("A pista vinculada está travada", "warning");
            }
            return null;
        }

        this.history.record(() => {
            let currentCuts = this.conformCuts(this._getCuts() || []);
            const clipToUpdate = currentCuts.find(c => c.id === targetId);
            if (!clipToUpdate) return;

            const partnerToUpdate = (shouldUpdateLinked && clipToUpdate.link_id)
                ? currentCuts.find(c => c.link_id === clipToUpdate.link_id && c.id !== clipToUpdate.id)
                : null;

            const targetStart = oldTargetStart;
            const targetOldEnd = targetStart + oldDurFrames;
            const newTargetEnd = newTargetStart + newDurFrames;

            // 1. Atualiza propriedades de velocidade, duração e início no clipe
            clipToUpdate.speed = newSpeed;
            clipToUpdate.reverse = isReverse;
            clipToUpdate.pitch_correction = pitchCorr;
            clipToUpdate.source_duration_frames = baseMediaFrames;
            clipToUpdate.timelineStartFrame = newTargetStart;
            clipToUpdate.timeline_start = newTargetStart / fps;
            clipToUpdate.outFrame = clipToUpdate.inFrame + newDurFrames;
            clipToUpdate.out = (clipToUpdate.in || 0) + (baseMediaFrames / fps);

            if (partnerToUpdate) {
                partnerToUpdate.speed = newSpeed;
                partnerToUpdate.reverse = isReverse;
                partnerToUpdate.pitch_correction = pitchCorr;
                partnerToUpdate.source_duration_frames = baseMediaFrames;
                partnerToUpdate.timelineStartFrame = newTargetStart;
                partnerToUpdate.timeline_start = newTargetStart / fps;
                partnerToUpdate.outFrame = partnerToUpdate.inFrame + newDurFrames;
                partnerToUpdate.out = (partnerToUpdate.in || 0) + (baseMediaFrames / fps);
            }

            // 2. Comportamento na Timeline: Cut (Manter Duração) vs Ripple (Deslocar) vs None
            if (timelineMode === "cut") {
                if (deltaFrames > 0) {
                    const affectedTrackIds = new Set([clipToUpdate.track]);
                    if (partnerToUpdate) affectedTrackIds.add(partnerToUpdate.track);
                    const syncTracks = this.getSyncLockedTrackIds ? this.getSyncLockedTrackIds() : [];
                    syncTracks.forEach(tId => affectedTrackIds.add(tId));

                    const toRemoveIds = new Set();
                    currentCuts.forEach(c => {
                        if (c.id === clipToUpdate.id || (partnerToUpdate && c.id === partnerToUpdate.id)) return;
                        if (!affectedTrackIds.has(c.track)) return;

                        const cStart = c.timelineStartFrame || 0;
                        const cDur = Math.max(1, (c.outFrame || 0) - (c.inFrame || 0));
                        const cEnd = cStart + cDur;

                        // Se o corte cai ou inicia dentro do intervalo de expansão [targetOldEnd, newTargetEnd]
                        if (cStart < newTargetEnd && cEnd > targetOldEnd) {
                            if (cEnd <= newTargetEnd) {
                                // O corte é totalmente sobrescrito pelo clipe que cresceu
                                toRemoveIds.add(c.id);
                            } else {
                                // O corte é cortado no início: move cStart para newTargetEnd e consome a mídia
                                const overlap = newTargetEnd - cStart;
                                this.aplicarCabeca(c, c.inFrame || 0, c.outFrame || 0, overlap);
                                c.timelineStartFrame = newTargetEnd;
                                c.timeline_start = newTargetEnd / fps;
                            }
                        }
                    });

                    if (toRemoveIds.size > 0) {
                        currentCuts = currentCuts.filter(c => !toRemoveIds.has(c.id));
                    }
                }
                // Se deltaFrames <= 0, os cortes subsequentes permanecem nas suas posições exatas
            } else if (timelineMode === "ripple" && deltaFrames !== 0) {
                const affectedTrackIds = new Set([clipToUpdate.track]);
                if (partnerToUpdate) affectedTrackIds.add(partnerToUpdate.track);

                // Inclui pistas marcadas com syncLocked
                const syncTracks = this.getSyncLockedTrackIds ? this.getSyncLockedTrackIds() : [];
                syncTracks.forEach(tId => affectedTrackIds.add(tId));

                currentCuts.forEach(c => {
                    if (c.id === clipToUpdate.id || (partnerToUpdate && c.id === partnerToUpdate.id)) return;
                    if (affectedTrackIds.has(c.track)) {
                        const cStart = c.timelineStartFrame || 0;
                        if (cStart >= targetOldEnd) {
                            c.timelineStartFrame = Math.max(0, cStart + deltaFrames);
                            c.timeline_start = c.timelineStartFrame / fps;
                        }
                    }
                });
            }

            // 3. Posicionamento Relativo da Agulha (Playhead):
            // Permanece na mesma porcentagem interna do vídeo editado, e não na posição temporal estática
            if (typeof this.playheadFrame === "number") {
                let alpha = (this.playheadFrame - targetStart) / oldDurFrames;
                if (alpha < 0 || alpha > 1) {
                    alpha = Math.max(0, Math.min(1, alpha));
                }
                const newPlayhead = Math.max(0, Math.round(newTargetStart + (alpha * newDurFrames)));
                if (typeof this.setPlayheadFrame === "function") {
                    this.setPlayheadFrame(newPlayhead);
                } else {
                    this.playheadFrame = newPlayhead;
                    this.playheadSeconds = newPlayhead / fps;
                    this._emit("timelinePlayheadChanged", this.playheadFrame);
                }
            }

            this._setCuts(currentCuts);
        });

        this._emit("timelineCutsChanged", this._getCuts());
        this._emit("timelineClipSelected", targetClip.id);

        return {
            clipId: targetClip.id,
            speed: newSpeed,
            reverse: isReverse,
            durationFrames: newDurFrames,
            pitchCorrection: pitchCorr,
            deltaFrames: deltaFrames,
            timelineStartFrame: newTargetStart,
            mode: timelineMode
        };
    }

    /**
     * Preenche automaticamente o espaço vazio (lacuna) adjacente na pista estendendo a duração
     * e ajustando a velocidade do clipe selecionado (Fit to Gap — Ctrl+Alt+R).
     * @param {string|null} clipId - ID do clipe ou null para o selecionado / sob a agulha
     * @param {"auto"|"both"|"left"|"right"} direction - Direção do preenchimento
     * @returns {Object|null}
     */
    fillTrackGap(clipId = null, direction = "auto") {
        let targetId = clipId || this.selectedClipId;
        const cuts = this.conformCuts(this._getCuts() || []);
        let clip = cuts.find(c => c.id === targetId);

        if (!clip && typeof this.playheadFrame === "number") {
            const curFrame = this.playheadFrame;
            const underPlayhead = cuts.filter(c => {
                const s = c.timelineStartFrame || 0;
                const d = (c.outFrame || 0) - (c.inFrame || 0);
                return curFrame >= s && curFrame <= s + d;
            });
            clip = underPlayhead.find(c => this.trackKindOf(c.track) === "video") || underPlayhead[0] || null;
            if (clip) targetId = clip.id;
        }

        if (!clip) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Selecione um clipe ou posicione a agulha para preencher espaço (Ctrl+Alt+R)", "warning");
            }
            return null;
        }

        const track = this.getTrack(clip.track);
        if (track && track.locked) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("A pista está travada com cadeado", "warning");
            }
            return null;
        }

        const trackCuts = cuts
            .filter(c => c.track === clip.track && c.id !== clip.id)
            .sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));

        const oldDurFrames = Math.max(1, (clip.outFrame || 0) - (clip.inFrame || 0));
        const clipStart = clip.timelineStartFrame || 0;
        const clipEnd = clipStart + oldDurFrames;

        // 1. Espaço à esquerda (para trás)
        let prevEnd = 0;
        for (let i = trackCuts.length - 1; i >= 0; i--) {
            const c = trackCuts[i];
            const cS = c.timelineStartFrame || 0;
            const cD = Math.max(1, (c.outFrame || 0) - (c.inFrame || 0));
            if (cS + cD <= clipStart) {
                prevEnd = cS + cD;
                break;
            }
        }
        const gapLeft = Math.max(0, clipStart - prevEnd);

        // 2. Espaço à direita (para frente)
        let nextStart = null;
        for (let i = 0; i < trackCuts.length; i++) {
            const c = trackCuts[i];
            const cS = c.timelineStartFrame || 0;
            if (cS >= clipEnd) {
                nextStart = cS;
                break;
            }
        }
        if (nextStart === null) {
            let maxOverallEnd = 0;
            cuts.forEach(c => {
                const s = c.timelineStartFrame || 0;
                const d = Math.max(1, (c.outFrame || 0) - (c.inFrame || 0));
                if (s + d > maxOverallEnd) maxOverallEnd = s + d;
            });
            if (maxOverallEnd > clipEnd) {
                nextStart = maxOverallEnd;
            }
        }
        const gapRight = (nextStart !== null) ? Math.max(0, nextStart - clipEnd) : 0;

        let chosenDir = direction;
        if (chosenDir === "auto") {
            if (gapLeft > 0 && gapRight > 0) chosenDir = "both";
            else if (gapRight > 0) chosenDir = "right";
            else if (gapLeft > 0) chosenDir = "left";
            else {
                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast("Nenhum espaço vazio adjacente na pista para preencher", "info");
                }
                return null;
            }
        }

        let newStart = clipStart;
        let newDur = oldDurFrames;
        let labelDir = "";

        if (chosenDir === "both") {
            if (gapLeft <= 0 && gapRight <= 0) return null;
            newStart = prevEnd;
            newDur = (nextStart !== null ? nextStart : clipEnd) - prevEnd;
            labelDir = "Ambos os Lados";
        } else if (chosenDir === "left") {
            if (gapLeft <= 0) return null;
            newStart = prevEnd;
            newDur = clipEnd - prevEnd;
            labelDir = "Para Trás";
        } else if (chosenDir === "right") {
            if (gapRight <= 0 || nextStart === null) return null;
            newStart = clipStart;
            newDur = nextStart - clipStart;
            labelDir = "Para Frente";
        }

        const currentSpeed = (typeof clip.speed === "number" && clip.speed > 0) ? clip.speed : 1.0;
        const baseMediaFrames = clip.source_duration_frames || Math.max(1, Math.round(oldDurFrames * currentSpeed));
        const newSpeed = baseMediaFrames / newDur;

        const res = this.changeClipSpeed(clip.id, {
            speed: newSpeed,
            durationFrames: newDur,
            newTimelineStartFrame: newStart,
            reverse: Boolean(clip.reverse),
            pitchCorrection: clip.pitch_correction !== false,
            mode: "none" // NUNCA empurra outros clipes da timeline: apenas preenche o espaço vazio existente!
        });

        if (res) {
            const pct = Math.round(newSpeed * 100);
            const addedFrames = newDur - oldDurFrames;
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast(`⚡ Espaço preenchido (${labelDir}): velocidade ${pct}% (+${addedFrames}f)`, "success");
            }
            if (typeof window !== "undefined") {
                if (typeof window !== "undefined" && window.TIMELINE_INTERACTION && window.TIMELINE_INTERACTION.renderer) {
                    window.TIMELINE_INTERACTION.renderer.requestRedraw();
                }
                if (typeof window !== "undefined" && window.player && typeof window.player.syncVideoToPlayhead === "function") {
                    window.player.syncVideoToPlayhead();
                }
            }
        }
        return res;
    }

    /**
     * Retorna a lista de transições ativas na timeline.
     * @returns {Array}
     */
    getTransitions() {
        return this.transitions || [];
    }

    /**
     * Retorna as transições associadas a um clipe específico.
     * @param {string} clipId - ID do clipe
     * @returns {Array}
     */
    getTransitionsForClip(clipId) {
        if (!clipId || !this.transitions) return [];
        return this.transitions.filter(t => t.clipAId === clipId || t.clipBId === clipId);
    }

    /**
     * Localiza uma transição em uma pista próxima a um determinado frame.
     * @param {string} trackId - ID da pista (ex: "A1")
     * @param {number} frame - Coordenada temporal em frames
     * @param {number} [toleranceFrames=6] - Tolerância em frames
     * @returns {Object|null}
     */
    getTransitionAt(trackId, frame, toleranceFrames = 6) {
        if (!trackId || this.isTrackLocked(trackId) || typeof frame !== "number" || !this.transitions) return null;
        return this.transitions.find(t => {
            if (t.track !== trackId) return false;
            const halfA = t.halfAFrames !== undefined ? t.halfAFrames : Math.round((t.durationFrames || 24) / 2);
            const halfB = t.halfBFrames !== undefined ? t.halfBFrames : Math.round((t.durationFrames || 24) / 2);
            return frame >= (t.cutFrame - halfA - toleranceFrames) && frame <= (t.cutFrame + halfB + toleranceFrames);
        }) || null;
    }

    /**
     * Detecta se as coordenadas temporais coincidem com uma borda de transição (para resize) ou seu corpo.
     * @param {string} trackId - ID da pista (ex: "A1")
     * @param {number} frame - Coordenada temporal em frames
     * @param {number} [toleranceFrames=4] - Tolerância para detectar a borda
     * @returns {{ transition: Object, edge: "left"|"right"|"body" }|null}
     */
    getTransitionHit(trackId, frame, toleranceFrames = 4) {
        if (!trackId || this.isTrackLocked(trackId) || typeof frame !== "number" || !this.transitions) return null;
        const zoom = this.zoom || 1;
        const tol = (typeof toleranceFrames === "number") 
            ? Math.min(toleranceFrames, Math.max(1, Math.round(6 / zoom))) 
            : Math.max(1, Math.round(6 / zoom));

        for (const t of this.transitions) {
            if (t.track !== trackId) continue;
            const halfA = t.halfAFrames !== undefined ? t.halfAFrames : Math.round((t.durationFrames || 24) / 2);
            const halfB = t.halfBFrames !== undefined ? t.halfBFrames : Math.round((t.durationFrames || 24) / 2);
            const startFrame = t.cutFrame - halfA;
            const endFrame = t.cutFrame + halfB;

            if (Math.abs(frame - startFrame) <= tol) {
                return { transition: t, edge: "left" };
            }
            if (Math.abs(frame - endFrame) <= tol) {
                return { transition: t, edge: "right" };
            }
            if (frame > (startFrame - tol) && frame < (endFrame + tol)) {
                return { transition: t, edge: "body" };
            }
        }
        return null;
    }

    /**
     * Aplica transição de Crossfade de Áudio de Junção com Potência Constante (Task 15 — Ctrl+Shift+D).
     * Suporta junções contíguas entre dois clipes de áudio, clipes selecionados ou detecção automática sob a agulha.
     * @param {Object} [options={}] - Parâmetros opcionais { clipAId, clipBId, trackId, cutFrame, duration_s, durationFrames, alignment, curve, tension }
     * @returns {Object|null} Objeto com { transition, clipA, clipB } ou null em caso de falha/bloqueio.
     */
    addAudioCrossfade(options = {}) {
        const cuts = this.conformCuts(this._getCuts() || []);
        if (!cuts || cuts.length === 0) return null;
        const fps = this.fps || 24;

        let clipA = null;
        let clipB = null;
        let trackId = options.trackId || null;

        // 1. Clipes explicitamente fornecidos
        if (options.clipAId && options.clipBId) {
            clipA = cuts.find(c => c.id === options.clipAId);
            clipB = cuts.find(c => c.id === options.clipBId);
            if (clipA && !trackId) trackId = clipA.track;
        } else if (options.clipAId && !options.clipBId) {
            const target = cuts.find(c => c.id === options.clipAId);
            if (target && this.trackKindOf(target.track) === "audio") {
                trackId = target.track;
                const trackClips = cuts.filter(c => c.track === trackId).sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));
                const targetStart = target.timelineStartFrame || 0;
                const targetEnd = targetStart + ((target.outFrame || 0) - (target.inFrame || 0));
                const playhead = (typeof this.playheadFrame === "number") ? this.playheadFrame : targetStart;
                
                const distToStart = Math.abs(playhead - targetStart);
                const distToEnd = Math.abs(playhead - targetEnd);
                
                if (distToStart <= distToEnd) {
                    const pred = trackClips.find(c => {
                        const cEnd = (c.timelineStartFrame || 0) + ((c.outFrame || 0) - (c.inFrame || 0));
                        return Math.abs(cEnd - targetStart) <= 1 && c.id !== target.id;
                    });
                    if (pred) {
                        clipA = pred;
                        clipB = target;
                    }
                }
                if (!clipA || !clipB) {
                    const succ = trackClips.find(c => {
                        return Math.abs((c.timelineStartFrame || 0) - targetEnd) <= 1 && c.id !== target.id;
                    });
                    if (succ) {
                        clipA = target;
                        clipB = succ;
                    }
                }
                if (!clipA || !clipB) {
                    const pred = trackClips.find(c => {
                        const cEnd = (c.timelineStartFrame || 0) + ((c.outFrame || 0) - (c.inFrame || 0));
                        return Math.abs(cEnd - targetStart) <= 1 && c.id !== target.id;
                    });
                    if (pred) {
                        clipA = pred;
                        clipB = target;
                    }
                }
            }
        }

        // 2. Clipes selecionados na timeline
        if (!clipA || !clipB) {
            const selectedIds = this.selectedClipIds && this.selectedClipIds.size > 0 
                ? Array.from(this.selectedClipIds) 
                : (this.selectedClipId ? [this.selectedClipId] : []);
            
            const selectedAudioClips = cuts.filter(c => selectedIds.includes(c.id) && this.trackKindOf(c.track) === "audio");
            
            if (selectedAudioClips.length >= 2) {
                // Procura par contíguo na mesma pista
                const byTrack = {};
                selectedAudioClips.forEach(c => {
                    if (!byTrack[c.track]) byTrack[c.track] = [];
                    byTrack[c.track].push(c);
                });
                for (const tId in byTrack) {
                    const list = byTrack[tId].sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));
                    for (let i = 0; i < list.length - 1; i++) {
                        const c1 = list[i];
                        const c2 = list[i + 1];
                        const end1 = (c1.timelineStartFrame || 0) + ((c1.outFrame || 0) - (c1.inFrame || 0));
                        if (Math.abs((c2.timelineStartFrame || 0) - end1) <= 1) {
                            clipA = c1;
                            clipB = c2;
                            trackId = tId;
                            break;
                        }
                    }
                    if (clipA && clipB) break;
                }
            } else if (selectedAudioClips.length === 1) {
                // Um único clipe de áudio selecionado: busca vizinho contíguo mais próximo
                const target = selectedAudioClips[0];
                trackId = target.track;
                const trackClips = cuts.filter(c => c.track === trackId).sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));
                const targetStart = target.timelineStartFrame || 0;
                const targetEnd = targetStart + ((target.outFrame || 0) - (target.inFrame || 0));
                const playhead = (typeof this.playheadFrame === "number") ? this.playheadFrame : targetStart;
                
                const distToStart = Math.abs(playhead - targetStart);
                const distToEnd = Math.abs(playhead - targetEnd);
                
                if (distToStart <= distToEnd) {
                    const pred = trackClips.find(c => {
                        const cEnd = (c.timelineStartFrame || 0) + ((c.outFrame || 0) - (c.inFrame || 0));
                        return Math.abs(cEnd - targetStart) <= 1 && c.id !== target.id;
                    });
                    if (pred) {
                        clipA = pred;
                        clipB = target;
                    }
                } else {
                    const succ = trackClips.find(c => {
                        return Math.abs((c.timelineStartFrame || 0) - targetEnd) <= 1 && c.id !== target.id;
                    });
                    if (succ) {
                        clipA = target;
                        clipB = succ;
                    }
                }

                // Se o clipe selecionado não possui vizinhos adjacentes (clipe isolado), aplica fade de potência constante nas bordas
                if (!clipA && !clipB) {
                    const trackObj = this.getTrack ? this.getTrack(trackId) : (this.tracks || []).find(t => t.id === trackId);
                    if (trackObj && trackObj.locked) return null;

                    const curDurS = Math.max(0.1, ((target.outFrame || 0) - (target.inFrame || 0)) / fps);
                    const fadeDurS = Math.min(1.0, Math.max(0.1, curDurS * 0.4));
                    let appliedSide = "in";

                    this.history.record(() => {
                        const cTarget = (this._getCuts() || []).find(c => c.id === target.id);
                        if (!cTarget) return;
                        if (!cTarget.effects) cTarget.effects = [];

                        if (distToStart <= distToEnd) {
                            cTarget.effects = cTarget.effects.filter(e => !(e.type === "crossfade" && e.side === "in"));
                            cTarget.effects.push({
                                type: "crossfade",
                                side: "in",
                                duration_s: fadeDurS,
                                curve: options.curve || "equal_power",
                                tension: typeof options.tension === "number" ? options.tension : 0,
                                disabled: false
                            });
                            appliedSide = "in";
                        } else {
                            cTarget.effects = cTarget.effects.filter(e => !(e.type === "crossfade" && e.side === "out"));
                            cTarget.effects.push({
                                type: "crossfade",
                                side: "out",
                                duration_s: fadeDurS,
                                curve: options.curve || "equal_power",
                                tension: typeof options.tension === "number" ? options.tension : 0,
                                disabled: false
                            });
                            appliedSide = "out";
                        }
                    });

                    this._emit("timelineCutsChanged", this._getCuts());
                    return { clip: target, type: "edge_fade", side: appliedSide, duration_s: fadeDurS };
                }
            }
        }

        // 3. Detecção automática baseada na agulha de reprodução (Playhead)
        if (!clipA || !clipB) {
            const playhead = (typeof this.playheadFrame === "number") ? this.playheadFrame : 0;
            const audioTracks = (this.tracks || []).filter(t => t.kind === "audio" && !t.locked).map(t => t.id);
            
            // Prioriza a pista selecionada se for de áudio e destravada
            const tracksToSearch = (this.selectedTrack && audioTracks.includes(this.selectedTrack))
                ? [this.selectedTrack, ...audioTracks.filter(t => t !== this.selectedTrack)]
                : audioTracks;

            let closestDist = Infinity;
            for (const tId of tracksToSearch) {
                const trackClips = cuts.filter(c => c.track === tId).sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));
                for (let i = 0; i < trackClips.length - 1; i++) {
                    const c1 = trackClips[i];
                    const c2 = trackClips[i + 1];
                    const end1 = (c1.timelineStartFrame || 0) + ((c1.outFrame || 0) - (c1.inFrame || 0));
                    const start2 = c2.timelineStartFrame || 0;
                    if (Math.abs(start2 - end1) <= 1) {
                        const dist = Math.abs(playhead - end1);
                        if (dist < closestDist && dist <= Math.max(48, fps * 2)) {
                            closestDist = dist;
                            clipA = c1;
                            clipB = c2;
                            trackId = tId;
                        }
                    }
                }
            }
        }

        if (!clipA || !clipB || !trackId) {
            return null;
        }

        // Proteção: pista travada com cadeado não pode receber transição
        const trackObj = this.getTrack ? this.getTrack(trackId) : (this.tracks || []).find(t => t.id === trackId);
        if (trackObj && trackObj.locked) {
            return null;
        }

        const cutFrame = options.cutFrame !== undefined 
            ? options.cutFrame 
            : (clipA.timelineStartFrame || 0) + ((clipA.outFrame || 0) - (clipA.inFrame || 0));

        const durAClip = Math.max(1, (clipA.outFrame || 0) - (clipA.inFrame || 0));
        const durBClip = Math.max(1, (clipB.outFrame || 0) - (clipB.inFrame || 0));
        const clipAStart = Math.max(0, clipA.timelineStartFrame || 0);
        const clipBStart = (clipB.timelineStartFrame !== undefined) ? clipB.timelineStartFrame : cutFrame;
        const clipBEnd = clipBStart + durBClip;

        const safetyMargin = Math.min(4, Math.max(1, Math.floor(Math.min(durAClip, durBClip) / 6)));
        const maxMutualCap = Math.max(1, Math.min(durAClip - safetyMargin, durBClip - safetyMargin));

        let maxLimA = Math.max(1, Math.min(maxMutualCap, cutFrame - clipAStart - safetyMargin));
        let maxLimB = Math.max(1, Math.min(maxMutualCap, clipBEnd - cutFrame - safetyMargin));

        // Prevenção de colisão com transições vizinhas na mesma pista
        const otherTrs = (this.transitions || []).filter(t => t.track === trackId);
        const prevTrs = otherTrs.filter(t => t.cutFrame < cutFrame);
        if (prevTrs.length > 0) {
            prevTrs.sort((a, b) => b.cutFrame - a.cutFrame);
            const prevR = prevTrs[0].cutFrame + (prevTrs[0].halfBFrames !== undefined ? prevTrs[0].halfBFrames : 15);
            maxLimA = Math.min(maxLimA, Math.max(1, cutFrame - prevR - safetyMargin));
        }
        const nextTrs = otherTrs.filter(t => t.cutFrame > cutFrame);
        if (nextTrs.length > 0) {
            nextTrs.sort((a, b) => a.cutFrame - b.cutFrame);
            const nextL = nextTrs[0].cutFrame - (nextTrs[0].halfAFrames !== undefined ? nextTrs[0].halfAFrames : 15);
            maxLimB = Math.min(maxLimB, Math.max(1, nextL - cutFrame - safetyMargin));
        }
        const maxSymLim = Math.max(1, Math.min(maxLimA, maxLimB));

        const reqDurS = (typeof options.duration_s === "number" && options.duration_s > 0) ? options.duration_s : 1.0;
        const reqDurFrames = (typeof options.durationFrames === "number" && options.durationFrames > 0) 
            ? options.durationFrames 
            : Math.round(reqDurS * fps);

        const alignment = options.alignment || "center"; // "center", "start", "end"
        let halfA, halfB;
        if (alignment === "start") {
            halfA = 1;
            halfB = Math.max(1, Math.min(reqDurFrames, maxLimB));
        } else if (alignment === "end") {
            halfA = Math.max(1, Math.min(reqDurFrames, maxLimA));
            halfB = 1;
        } else {
            // "center"
            halfA = Math.max(1, Math.min(Math.floor(reqDurFrames / 2), maxSymLim));
            halfB = Math.max(1, Math.min(Math.ceil(reqDurFrames / 2), maxSymLim));
        }
        const totalDurFrames = halfA + halfB;
        const totalDurS = totalDurFrames / fps;

        let createdTransition = null;

        this.history.record(() => {
            const currentCuts = this._getCuts() || [];
            const cA = currentCuts.find(c => c.id === clipA.id);
            const cB = currentCuts.find(c => c.id === clipB.id);
            if (!cA || !cB) return;

            const transId = options.id || ("trans_cf_" + Date.now() + "_" + Math.random().toString(36).substr(2, 6));
            createdTransition = {
                id: transId,
                type: "audio_crossfade",
                kind: "audio",
                track: trackId,
                cutFrame: cutFrame,
                clipAId: cA.id,
                clipBId: cB.id,
                durationFrames: totalDurFrames,
                duration_s: totalDurS,
                halfAFrames: halfA,
                halfBFrames: halfB,
                alignment: alignment,
                curve: options.curve || "equal_power",
                tension: typeof options.tension === "number" ? options.tension : 0
            };

            // Atualiza efeitos no clipe A (Fade Out com Potência Constante)
            cA.effects = (cA.effects || []).filter(e => !(e.type === "crossfade" && e.side === "out"));
            cA.effects.push({
                type: "crossfade",
                side: "out",
                duration_s: halfA / fps,
                curve: createdTransition.curve,
                tension: createdTransition.tension,
                transitionId: createdTransition.id,
                disabled: false
            });

            // Atualiza efeitos no clipe B (Fade In com Potência Constante)
            cB.effects = (cB.effects || []).filter(e => !(e.type === "crossfade" && e.side === "in"));
            cB.effects.push({
                type: "crossfade",
                side: "in",
                duration_s: halfB / fps,
                curve: createdTransition.curve,
                tension: createdTransition.tension,
                transitionId: createdTransition.id,
                disabled: false
            });

            // Registra a transição na lista de transições da timeline
            if (!this.transitions) this.transitions = [];
            this.transitions = this.transitions.filter(t => !(t.track === trackId && Math.abs(t.cutFrame - cutFrame) <= 1));
            this.transitions.push(createdTransition);
            this.selectedTransitionId = createdTransition.id;

            this._setCuts(currentCuts);
        });

        if (createdTransition) {
            this._emit("timelineCutsChanged", this._getCuts());
            this._emit("timelineTransitionsChanged", this.transitions);
        }

        const finalCuts = this._getCuts() || [];
        const finalClipA = finalCuts.find(c => c.id === clipA.id) || clipA;
        const finalClipB = finalCuts.find(c => c.id === clipB.id) || clipB;

        return createdTransition ? { transition: createdTransition, clipA: finalClipA, clipB: finalClipB } : null;
    }

    /**
     * Quantos quadros de MÍDIA sobram em cada ponta de um clipe para alimentar uma fusão, seguindo a mesma regra
     * do export (grafo_video: _transicoes_da_pista): limites travados (hard_boundaries) não têm sobra; foto, fundo
     * de cor e quadro congelado têm sobra de sobra; senão vale o que o arquivo tem além do trecho usado (com a
     * velocidade). No clipe invertido a cabeça usa o que vem DEPOIS do trecho no arquivo, e a cauda, o que vem antes.
     * @returns {{ cabeca: number, cauda: number, motivo: "limites"|"arquivo"|null }}
     */
    _sobraDeMidia(c) {
        if (!c) return { cabeca: Infinity, cauda: Infinity, motivo: null };
        if (c.hard_boundaries) return { cabeca: 0, cauda: 0, motivo: "limites" };
        if (c.is_freeze || c.type === "photo" || c.photo_id || c.type === "text" || c.textCategory) {
            return { cabeca: Infinity, cauda: Infinity, motivo: null };
        }
        const inF = c.inFrame || 0;
        const outF = c.outFrame || 0;
        const cabeca = Math.max(0, this.folgaCabecaFrames(c, inF, outF));
        const cauda = Math.max(0, this.folgaCaudaFrames(c, inF, outF));
        return { cabeca, cauda, motivo: "arquivo" };
    }

    /**
     * Diz o que congela numa fusão: o plano que sai precisa de mídia depois do fim (halfB quadros) e o que entra,
     * antes do começo (halfA quadros). Onde falta mídia, o export (e o preview) seguram o último quadro de A /
     * o primeiro de B. Não muda nada: só descreve.
     * @param {Object} tr - Fusão (precisa de clipAId, clipBId, halfAFrames, halfBFrames).
     * @returns {{ a: {clipId, frames, motivo}|null, b: {clipId, frames, motivo}|null }} null no lado que não congela.
     */
    congelamentoDaFusao(tr) {
        const out = { a: null, b: null };
        if (!tr) return out;
        const cuts = this._getCuts() || [];
        const a = cuts.find(c => c.id === tr.clipAId);
        const b = cuts.find(c => c.id === tr.clipBId);
        const halfA = tr.halfAFrames !== undefined ? tr.halfAFrames : Math.round((tr.durationFrames || 24) / 2);
        const halfB = tr.halfBFrames !== undefined ? tr.halfBFrames : Math.round((tr.durationFrames || 24) / 2);
        const sa = this._sobraDeMidia(a);
        const sb = this._sobraDeMidia(b);
        if (a && halfB > sa.cauda) out.a = { clipId: a.id, frames: halfB - sa.cauda, motivo: sa.motivo };
        if (b && halfA > sb.cabeca) out.b = { clipId: b.id, frames: halfA - sb.cabeca, motivo: sb.motivo };
        return out;
    }

    /**
     * Texto do aviso depois de aplicar uma fusão de vídeo, para TODOS os caminhos que aplicam fusão (Ctrl+D,
     * menu de contexto, botões). Com sobra de mídia nos dois lados devolve o texto de sempre; sem sobra, diz qual
     * plano congela e por quantos quadros.
     * @param {Object} tr - Fusão criada.
     * @param {string} [textoNormal] - Frase para quando nada congela.
     * @returns {{ level: "success"|"warning", text: string, congela: Object }}
     */
    descreverFusaoAplicada(tr, textoNormal = "Transição de Vídeo (Cross Dissolve) aplicada na emenda") {
        const congela = this.congelamentoDaFusao(tr);
        if (!congela.a && !congela.b) return { level: "success", text: textoNormal, congela };
        const cuts = this._getCuts() || [];
        const nome = (id, lado) => {
            const c = cuts.find(x => x.id === id);
            const n = c && (c.name || c.label || c.title);
            return n ? `${lado} "${n}"` : lado;
        };
        const porque = (m) => m === "limites" ? "os limites do trecho estão travados"
            : "o arquivo não tem mais imagem nessa ponta";
        const partes = [];
        if (congela.a) partes.push(`${nome(congela.a.clipId, "o plano da esquerda")} segura o último quadro por ${textoQuadros(congela.a.frames)} (${porque(congela.a.motivo)})`);
        if (congela.b) partes.push(`${nome(congela.b.clipId, "o plano da direita")} segura o primeiro quadro por ${textoQuadros(congela.b.frames)} (${porque(congela.b.motivo)})`);
        return { level: "warning", text: `${textoNormal.replace(/ na emenda$/, "")} na emenda, mas sem sobra de imagem: ${partes.join("; ")}.`, congela };
    }

    /**
     * Aplica transição de vídeo de junção na emenda entre dois clipes contíguos na mesma pista de vídeo (Task 16 — Ctrl+D).
     * Suporta Cross Dissolve (video_cross_dissolve), Dip to Black (video_dip_black) e Dip to White (video_dip_white).
     * @param {Object} [options={}] - Parâmetros { clipAId, clipBId, trackId, cutFrame, duration_s, durationFrames, alignment, type, curve, tension }
     * @returns {Object|null} Objeto com { transition, clipA, clipB } ou null em caso de falha/bloqueio.
     */
    addVideoTransition(options = {}) {
        const cuts = this.conformCuts(this._getCuts() || []);
        if (!cuts || cuts.length === 0) return null;
        const fps = this.fps || 24;

        let clipA = null;
        let clipB = null;
        let trackId = options.trackId || null;

        // 1. Clipes explicitamente fornecidos
        if (options.clipAId && options.clipBId) {
            clipA = cuts.find(c => c.id === options.clipAId);
            clipB = cuts.find(c => c.id === options.clipBId);
            if (clipA && !trackId) trackId = clipA.track;
        } else if (options.clipAId && !options.clipBId) {
            const target = cuts.find(c => c.id === options.clipAId);
            if (target && this.trackKindOf(target.track) === "video") {
                trackId = target.track;
                const trackClips = cuts.filter(c => c.track === trackId).sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));
                const targetStart = target.timelineStartFrame || 0;
                const targetEnd = targetStart + ((target.outFrame || 0) - (target.inFrame || 0));
                const playhead = (typeof this.playheadFrame === "number") ? this.playheadFrame : targetStart;
                
                const distToStart = Math.abs(playhead - targetStart);
                const distToEnd = Math.abs(playhead - targetEnd);
                
                if (distToStart <= distToEnd) {
                    const pred = trackClips.find(c => {
                        const cEnd = (c.timelineStartFrame || 0) + ((c.outFrame || 0) - (c.inFrame || 0));
                        return Math.abs(cEnd - targetStart) <= 1 && c.id !== target.id;
                    });
                    if (pred) {
                        clipA = pred;
                        clipB = target;
                    }
                }
                if (!clipA || !clipB) {
                    const succ = trackClips.find(c => {
                        return Math.abs((c.timelineStartFrame || 0) - targetEnd) <= 1 && c.id !== target.id;
                    });
                    if (succ) {
                        clipA = target;
                        clipB = succ;
                    }
                }
                if (!clipA || !clipB) {
                    const pred = trackClips.find(c => {
                        const cEnd = (c.timelineStartFrame || 0) + ((c.outFrame || 0) - (c.inFrame || 0));
                        return Math.abs(cEnd - targetStart) <= 1 && c.id !== target.id;
                    });
                    if (pred) {
                        clipA = pred;
                        clipB = target;
                    }
                }
            }
        }

        // 2. Clipes selecionados na timeline
        if (!clipA || !clipB) {
            const selectedIds = this.selectedClipIds && this.selectedClipIds.size > 0 
                ? Array.from(this.selectedClipIds) 
                : (this.selectedClipId ? [this.selectedClipId] : []);
            
            const selectedVideoClips = cuts.filter(c => selectedIds.includes(c.id) && this.trackKindOf(c.track) === "video");
            
            if (selectedVideoClips.length >= 2) {
                const byTrack = {};
                selectedVideoClips.forEach(c => {
                    if (!byTrack[c.track]) byTrack[c.track] = [];
                    byTrack[c.track].push(c);
                });
                for (const tId in byTrack) {
                    const list = byTrack[tId].sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));
                    for (let i = 0; i < list.length - 1; i++) {
                        const c1 = list[i];
                        const c2 = list[i + 1];
                        const end1 = (c1.timelineStartFrame || 0) + ((c1.outFrame || 0) - (c1.inFrame || 0));
                        if (Math.abs((c2.timelineStartFrame || 0) - end1) <= 1) {
                            clipA = c1;
                            clipB = c2;
                            trackId = tId;
                            break;
                        }
                    }
                    if (clipA && clipB) break;
                }
            } else if (selectedVideoClips.length === 1) {
                const target = selectedVideoClips[0];
                trackId = target.track;
                const trackClips = cuts.filter(c => c.track === trackId).sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));
                const targetStart = target.timelineStartFrame || 0;
                const targetEnd = targetStart + ((target.outFrame || 0) - (target.inFrame || 0));
                const playhead = (typeof this.playheadFrame === "number") ? this.playheadFrame : targetStart;
                
                const distToStart = Math.abs(playhead - targetStart);
                const distToEnd = Math.abs(playhead - targetEnd);
                
                if (distToStart <= distToEnd) {
                    const pred = trackClips.find(c => {
                        const cEnd = (c.timelineStartFrame || 0) + ((c.outFrame || 0) - (c.inFrame || 0));
                        return Math.abs(cEnd - targetStart) <= 1 && c.id !== target.id;
                    });
                    if (pred) {
                        clipA = pred;
                        clipB = target;
                    }
                } else {
                    const succ = trackClips.find(c => {
                        return Math.abs((c.timelineStartFrame || 0) - targetEnd) <= 1 && c.id !== target.id;
                    });
                    if (succ) {
                        clipA = target;
                        clipB = succ;
                    }
                }
            }
        }

        // 3. Detecção automática baseada na agulha de reprodução (Playhead)
        if (!clipA || !clipB) {
            const playhead = (typeof this.playheadFrame === "number") ? this.playheadFrame : 0;
            const videoTracks = (this.tracks || []).filter(t => t.kind === "video" && !t.locked && !t.hidden).map(t => t.id);
            
            const tracksToSearch = (this.selectedTrack && videoTracks.includes(this.selectedTrack))
                ? [this.selectedTrack, ...videoTracks.filter(t => t !== this.selectedTrack)]
                : videoTracks;

            let closestDist = Infinity;
            for (const tId of tracksToSearch) {
                const trackClips = cuts.filter(c => c.track === tId).sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));
                for (let i = 0; i < trackClips.length - 1; i++) {
                    const c1 = trackClips[i];
                    const c2 = trackClips[i + 1];
                    const end1 = (c1.timelineStartFrame || 0) + ((c1.outFrame || 0) - (c1.inFrame || 0));
                    const start2 = c2.timelineStartFrame || 0;
                    if (Math.abs(start2 - end1) <= 1) {
                        const dist = Math.abs(playhead - end1);
                        if (dist < closestDist && dist <= Math.max(48, fps * 2)) {
                            closestDist = dist;
                            clipA = c1;
                            clipB = c2;
                            trackId = tId;
                        }
                    }
                }
            }
        }

        if (!clipA || !clipB || !trackId) return null;
        if (clipA.track !== clipB.track || clipA.track !== trackId) return null;

        // Pistas de vídeo apenas
        if (this.trackKindOf(trackId) !== "video") return null;

        // Proteção contra pistas travadas
        const trackObj = (this.tracks || []).find(t => t.id === trackId);
        if (trackObj && trackObj.locked) return null;

        const cutFrame = options.cutFrame !== undefined 
            ? options.cutFrame 
            : (clipA.timelineStartFrame || 0) + ((clipA.outFrame || 0) - (clipA.inFrame || 0));
        const clipAStart = Math.max(0, clipA.timelineStartFrame || 0);
        const clipBStart = (clipB.timelineStartFrame !== undefined) ? clipB.timelineStartFrame : cutFrame;
        const durA = Math.max(1, (clipA.outFrame || 0) - (clipA.inFrame || 0));
        const durB = Math.max(1, (clipB.outFrame || 0) - (clipB.inFrame || 0));
        const clipBEnd = clipBStart + durB;

        const safetyMargin = 4;
        const maxMutualCap = Math.max(1, Math.min(durA - safetyMargin, durB - safetyMargin));

        let maxLimA = Math.max(1, Math.min(maxMutualCap, cutFrame - clipAStart - safetyMargin));
        let maxLimB = Math.max(1, Math.min(maxMutualCap, clipBEnd - cutFrame - safetyMargin));

        // Prevenção de colisão com outras transições na mesma pista
        const otherTrs = (this.transitions || []).filter(t => t.track === trackId);
        const prevTrs = otherTrs.filter(t => t.cutFrame < cutFrame);
        if (prevTrs.length > 0) {
            prevTrs.sort((a, b) => b.cutFrame - a.cutFrame);
            const prevR = prevTrs[0].cutFrame + (prevTrs[0].halfBFrames !== undefined ? prevTrs[0].halfBFrames : 12);
            maxLimA = Math.min(maxLimA, Math.max(1, cutFrame - prevR - safetyMargin));
        }
        const nextTrs = otherTrs.filter(t => t.cutFrame > cutFrame);
        if (nextTrs.length > 0) {
            nextTrs.sort((a, b) => a.cutFrame - b.cutFrame);
            const nextL = nextTrs[0].cutFrame - (nextTrs[0].halfAFrames !== undefined ? nextTrs[0].halfAFrames : 12);
            maxLimB = Math.min(maxLimB, Math.max(1, nextL - cutFrame - safetyMargin));
        }
        const maxSymLim = Math.max(1, Math.min(maxLimA, maxLimB));

        const reqDurFrames = (typeof options.durationFrames === "number" && options.durationFrames > 0)
            ? options.durationFrames
            : Math.round(((typeof options.duration_s === "number" ? options.duration_s : 1.0)) * fps);

        const alignment = options.alignment || "center";
        let halfA, halfB;
        if (alignment === "start") {
            halfA = 1;
            halfB = Math.max(1, Math.min(reqDurFrames, maxLimB));
        } else if (alignment === "end") {
            halfA = Math.max(1, Math.min(reqDurFrames, maxLimA));
            halfB = 1;
        } else {
            halfA = Math.max(1, Math.min(Math.floor(reqDurFrames / 2), maxSymLim));
            halfB = Math.max(1, Math.min(Math.ceil(reqDurFrames / 2), maxSymLim));
        }

        const totalDurFrames = halfA + halfB;
        const totalDurS = totalDurFrames / fps;

        const validTypes = ["video_cross_dissolve", "video_dip_black", "video_dip_white"];
        const transType = validTypes.includes(options.type) ? options.type : "video_cross_dissolve";

        let createdTransition = null;

        this.history.record(() => {
            const currentCuts = this._getCuts() || [];
            const cA = currentCuts.find(c => c.id === clipA.id);
            const cB = currentCuts.find(c => c.id === clipB.id);
            if (!cA || !cB) return;

            const transId = options.id || ("trans_v_" + Date.now() + "_" + Math.random().toString(36).substr(2, 6));
            createdTransition = {
                id: transId,
                type: transType,
                kind: "video",
                track: trackId,
                cutFrame: cutFrame,
                clipAId: cA.id,
                clipBId: cB.id,
                durationFrames: totalDurFrames,
                duration_s: totalDurS,
                halfAFrames: halfA,
                halfBFrames: halfB,
                alignment: alignment,
                curve: options.curve || "linear",
                tension: typeof options.tension === "number" ? options.tension : 0
            };

            cA.effects = (cA.effects || []).filter(e => !(e.type === "crossfade" && e.side === "out"));
            cA.effects.push({
                type: "crossfade",
                side: "out",
                duration_s: halfA / fps,
                transitionId: createdTransition.id,
                transitionType: transType,
                disabled: false
            });

            cB.effects = (cB.effects || []).filter(e => !(e.type === "crossfade" && e.side === "in"));
            cB.effects.push({
                type: "crossfade",
                side: "in",
                duration_s: halfB / fps,
                transitionId: createdTransition.id,
                transitionType: transType,
                disabled: false
            });

            if (!this.transitions) this.transitions = [];
            this.transitions = this.transitions.filter(t => !(t.track === trackId && Math.abs(t.cutFrame - cutFrame) <= 1));
            this.transitions.push(createdTransition);
            this.selectedTransitionId = createdTransition.id;

            this._setCuts(currentCuts);
        });

        if (createdTransition) {
            this._emit("timelineCutsChanged", this._getCuts());
            this._emit("timelineTransitionsChanged", this.transitions);
        }

        const finalCuts = this._getCuts() || [];
        const finalClipA = finalCuts.find(c => c.id === clipA.id) || clipA;
        const finalClipB = finalCuts.find(c => c.id === clipB.id) || clipB;

        return createdTransition ? { transition: createdTransition, clipA: finalClipA, clipB: finalClipB } : null;
    }

    /**
     * Remove uma transição de corte pelo ID e limpa os efeitos nos clipes correspondentes.
     * @param {string} transitionId - ID da transição a remover
     * @returns {boolean} True se removida com sucesso
     */
    removeTransition(transitionId) {
        if (!transitionId || !this.transitions) return false;
        const trans = this.transitions.find(t => t.id === transitionId);
        if (!trans || this.isTrackLocked(trans.track)) return false;

        this.history.record(() => {
            const currentCuts = this._getCuts() || [];
            const cA = currentCuts.find(c => c.id === trans.clipAId);
            const cB = currentCuts.find(c => c.id === trans.clipBId);

            if (cA && cA.effects) {
                cA.effects = cA.effects.filter(e => e.transitionId !== transitionId);
            }
            if (cB && cB.effects) {
                cB.effects = cB.effects.filter(e => e.transitionId !== transitionId);
            }

            this.transitions = this.transitions.filter(t => t.id !== transitionId);
            if (this.selectedTransitionId === transitionId) {
                this.selectedTransitionId = null;
            }
            this._setCuts(currentCuts);
        });

        this._emit("timelineCutsChanged", this._getCuts());
        this._emit("timelineTransitionsChanged", this.transitions);
        return true;
    }

    /**
     * Calcula os limites físicos estritos de expansão para uma transição de corte (Crossfade),
     * garantindo que as metades da transição nunca ultrapassem os limites físicos dos clipes,
     * o início da timeline (frame 0) nem transições adjacentes na mesma pista.
     * @param {string} transitionId - ID da transição
     * @returns {Object|null} Limites calculados ou null
     */
    getTransitionLimits(transitionId) {
        if (!transitionId || !this.transitions) return null;
        const tr = this.transitions.find(t => t.id === transitionId);
        if (!tr) return null;

        const cuts = this._getCuts() || [];
        const clipA = cuts.find(c => c.id === tr.clipAId);
        const clipB = cuts.find(c => c.id === tr.clipBId);
        if (!clipA || !clipB) return null;

        const durAClip = Math.max(1, (clipA.outFrame || 0) - (clipA.inFrame || 0));
        const durBClip = Math.max(1, (clipB.outFrame || 0) - (clipB.inFrame || 0));
        const clipAStart = Math.max(0, clipA.timelineStartFrame || 0);
        const cutFrame = (typeof tr.cutFrame === "number") ? tr.cutFrame : (clipAStart + durAClip);
        const clipBStart = (clipB.timelineStartFrame !== undefined) ? clipB.timelineStartFrame : cutFrame;
        const clipBEnd = clipBStart + durBClip;

        // Margem tátil de segurança para evitar que a alça de transição cole na extremidade
        // do clipe, preservando sempre uma zona de clique/trim visível para o editor
        const safetyMargin = (tr && tr.kind === "video") ? 4 : Math.min(4, Math.max(1, Math.floor(Math.min(durAClip, durBClip) / 6)));

        // Teto Mútuo Cruzado: um crossfade acústico ou de vídeo entre A e B não pode ter uma metade maior
        // do que a extensão total do clipe parceiro (o clipe oposto deve ter mídia/áudio suficiente para a fusão)
        const maxMutualCap = Math.max(1, Math.min(durAClip - safetyMargin, durBClip - safetyMargin));

        // Limite Físico Lado A: nunca antes do início do clipe A, respeitando teto mútuo e margem
        let maxHalfA = Math.max(1, Math.min(maxMutualCap, cutFrame - clipAStart - safetyMargin));

        // Limite Físico Lado B: nunca depois do fim do clipe B, respeitando teto mútuo e margem
        let maxHalfB = Math.max(1, Math.min(maxMutualCap, clipBEnd - cutFrame - safetyMargin));

        // Prevenção de Colisão: não sobrepor transições vizinhas na mesma pista
        const otherTransitions = (this.transitions || []).filter(t => t.track === tr.track && t.id !== tr.id);
        const prevTrList = otherTransitions.filter(t => t.cutFrame < cutFrame);
        if (prevTrList.length > 0) {
            prevTrList.sort((a, b) => b.cutFrame - a.cutFrame);
            const prevTr = prevTrList[0];
            const prevRight = prevTr.cutFrame + (prevTr.halfBFrames !== undefined ? prevTr.halfBFrames : 15);
            maxHalfA = Math.min(maxHalfA, Math.max(1, cutFrame - prevRight - safetyMargin));
        }

        const nextTrList = otherTransitions.filter(t => t.cutFrame > cutFrame);
        if (nextTrList.length > 0) {
            nextTrList.sort((a, b) => a.cutFrame - b.cutFrame);
            const nextTr = nextTrList[0];
            const nextLeft = nextTr.cutFrame - (nextTr.halfAFrames !== undefined ? nextTr.halfAFrames : 15);
            maxHalfB = Math.min(maxHalfB, Math.max(1, nextLeft - cutFrame - safetyMargin));
        }

        const maxSymmetricHalf = Math.max(1, Math.min(maxHalfA, maxHalfB));

        return {
            cutFrame,
            durAClip,
            durBClip,
            clipAStart,
            clipBEnd,
            maxHalfA,
            maxHalfB,
            maxSymmetricHalf
        };
    }

    /**
     * Atualiza a duração e as metades (halfA / halfB) de uma transição de corte existente,
     * respeitando rigorosamente os limites físicos da pista e sincronizando os efeitos.
     * @param {string} transitionId - ID da transição
     * @param {number} halfAFrames - Duração em quadros para o lado esquerdo (Clip A)
     * @param {number} halfBFrames - Duração em quadros para o lado direito (Clip B)
     * @param {boolean} isSymmetric - Se true, aplica a trava simétrica rígida
     * @returns {Object|null} A transição atualizada ou null
     */
    updateTransitionDuration(transitionId, halfAFrames, halfBFrames, isSymmetric = false) {
        if (!transitionId || !this.transitions) return null;
        const tr = this.transitions.find(t => t.id === transitionId);
        if (!tr || this.isTrackLocked(tr.track)) return null;

        const cuts = this._getCuts() || [];
        const clipA = cuts.find(c => c.id === tr.clipAId);
        const clipB = cuts.find(c => c.id === tr.clipBId);
        if (!clipA || !clipB) return null;

        const limits = this.getTransitionLimits(transitionId);
        const fps = this.fps || 24;
        const durAClip = Math.max(1, (clipA.outFrame || 0) - (clipA.inFrame || 0));
        const durBClip = Math.max(1, (clipB.outFrame || 0) - (clipB.inFrame || 0));

        const maxA = limits ? limits.maxHalfA : durAClip - 1;
        const maxB = limits ? limits.maxHalfB : durBClip - 1;
        const maxSym = limits ? limits.maxSymmetricHalf : Math.min(maxA, maxB);

        const reqA = Math.round(halfAFrames);
        const reqB = Math.round(halfBFrames);
        let clampedHalfA, clampedHalfB;

        if (isSymmetric && reqA === reqB) {
            const clamped = Math.max(1, Math.min(reqA, maxSym));
            clampedHalfA = clamped;
            clampedHalfB = clamped;
        } else {
            clampedHalfA = Math.max(1, Math.min(reqA, maxA));
            clampedHalfB = Math.max(1, Math.min(reqB, maxB));
        }

        const hitLimitA = clampedHalfA >= maxA || (isSymmetric && clampedHalfA >= maxSym);
        const hitLimitB = clampedHalfB >= maxB || (isSymmetric && clampedHalfB >= maxSym);
        tr.hitLimit = hitLimitA || hitLimitB;
        tr.hitLimitA = hitLimitA;
        tr.hitLimitB = hitLimitB;
        tr.maxHalfA = maxA;
        tr.maxHalfB = maxB;
        tr.maxSymmetricHalf = maxSym;

        const totalDurFrames = clampedHalfA + clampedHalfB;
        const totalDurS = totalDurFrames / fps;

        tr.halfAFrames = clampedHalfA;
        tr.halfBFrames = clampedHalfB;
        tr.durationFrames = totalDurFrames;
        tr.duration_s = totalDurS;

        // Atualiza ou adiciona o efeito no Clip A
        if (!clipA.effects) clipA.effects = [];
        let effA = clipA.effects.find(e => e.transitionId === tr.id && e.side === "out");
        if (effA) {
            effA.duration_s = clampedHalfA / fps;
            if (tr.type) effA.transitionType = tr.type;
        } else {
            clipA.effects.push({
                type: "crossfade",
                side: "out",
                duration_s: clampedHalfA / fps,
                curve: tr.curve || (tr.kind === "video" ? "linear" : "equal_power"),
                tension: tr.tension || 0,
                transitionId: tr.id,
                transitionType: tr.type,
                disabled: false
            });
        }

        // Atualiza ou adiciona o efeito no Clip B
        if (!clipB.effects) clipB.effects = [];
        let effB = clipB.effects.find(e => e.transitionId === tr.id && e.side === "in");
        if (effB) {
            effB.duration_s = clampedHalfB / fps;
            if (tr.type) effB.transitionType = tr.type;
        } else {
            clipB.effects.push({
                type: "crossfade",
                side: "in",
                duration_s: clampedHalfB / fps,
                curve: tr.curve || (tr.kind === "video" ? "linear" : "equal_power"),
                tension: tr.tension || 0,
                transitionId: tr.id,
                transitionType: tr.type,
                disabled: false
            });
        }

        return tr;
    }

    /**
     * Valida todas as transições da timeline e remove automaticamente
     * transições órfãs cujos clipes não existem mais, foram movidos de pista
     * ou não estão mais contíguos na timeline (quando separados).
     * Sincroniza também cutFrame caso os clipes tenham sido movidos juntos.
     * @returns {boolean} True se alguma transição foi modificada ou removida.
     */
    validateTransitions() {
        if (!this.transitions || this.transitions.length === 0) return false;
        const cuts = this._getCuts() || [];
        const validTransitions = [];
        let changed = false;

        this.transitions.forEach(tr => {
            const clipA = cuts.find(c => c.id === tr.clipAId);
            const clipB = cuts.find(c => c.id === tr.clipBId);

            // 1. Se algum dos clipes foi deletado da timeline: transição órfã
            if (!clipA || !clipB) {
                changed = true;
                if (clipA && clipA.effects) clipA.effects = clipA.effects.filter(e => e.transitionId !== tr.id);
                if (clipB && clipB.effects) clipB.effects = clipB.effects.filter(e => e.transitionId !== tr.id);
                return;
            }

            // 2. Se os clipes foram movidos para pistas diferentes: transição órfã
            if (clipA.track !== tr.track || clipB.track !== tr.track) {
                changed = true;
                if (clipA.effects) clipA.effects = clipA.effects.filter(e => e.transitionId !== tr.id);
                if (clipB.effects) clipB.effects = clipB.effects.filter(e => e.transitionId !== tr.id);
                return;
            }

            // 3. Verifica contiguidade na timeline (se foram separados por um gap ou rearranjo)
            const endA = (clipA.timelineStartFrame || 0) + ((clipA.outFrame || 0) - (clipA.inFrame || 0));
            const startB = (clipB.timelineStartFrame || 0);

            // Tolerância máxima de 1 frame para colagem magnética
            if (Math.abs(startB - endA) > 1) {
                // OS CLIPES FORAM SEPARADOS: remove a transição e seus efeitos nos clipes
                changed = true;
                if (clipA.effects) clipA.effects = clipA.effects.filter(e => e.transitionId !== tr.id);
                if (clipB.effects) clipB.effects = clipB.effects.filter(e => e.transitionId !== tr.id);
                return;
            }

            // 4. Se continuam juntos mas foram movidos (deslocados na régua), atualiza cutFrame
            if (tr.cutFrame !== endA) {
                tr.cutFrame = endA;
                changed = true;
            }

            validTransitions.push(tr);
        });

        if (changed) {
            this.transitions = validTransitions;
            if (this.selectedTransitionId && !validTransitions.some(t => t.id === this.selectedTransitionId)) {
                this.selectedTransitionId = null;
            }
            this._emit("timelineTransitionsChanged", this.transitions);
            this._emit("timelineCutsChanged", cuts);
        }

        return changed;
    }

    /**
     * Define as propriedades da sequência (largura, altura e fps) e reescala clipes.
     */
    setTimelineProperties({ width, height, fps }) {
        const newW = parseInt(width);
        const newH = parseInt(height);
        const newFps = parseFloat(fps);

        if (isNaN(newW) || newW <= 0 || newW % 2 !== 0) return false;
        if (isNaN(newH) || newH <= 0 || newH % 2 !== 0) return false;
        if (isNaN(newFps) || newFps <= 0) return false;

        const oldFps = this.fps;
        const fpsChanged = oldFps !== newFps;

        this.history.record(() => {
            this.width = newW;
            this.height = newH;
            this.fps = newFps;

            if (fpsChanged && this._getCuts().length > 0) {
                const cuts = this._getCuts().map(cut => {
                    return {
                        ...cut,
                        inFrame: Math.round(cut.in * newFps),
                        outFrame: Math.round(cut.out * newFps),
                        timelineStartFrame: Math.round(cut.timeline_start * newFps)
                    };
                });
                this._setCuts(cuts);
            }

            this._emit("timelineFpsChanged", this.fps);
            this._emit("timelinePropertiesChanged", { width: this.width, height: this.height, fps: this.fps });
        });
        return true;
    }

    /**
     * Diz POR QUE um arraste (slip, slide, rolling) parou: qual dos limites segurou o deslocamento pedido.
     * Não muda nenhum limite; só olha as listas de candidatos que quem chama já usou.
     * @param {number} pedido - Deslocamento que o mouse pediu (quadros).
     * @param {number} aplicado - Deslocamento que valeu depois dos limites.
     * @param {Array<{v: number, t: string}>} maxCand - Limites superiores (valor e texto do motivo).
     * @param {Array<{v: number, t: string}>} minCand - Limites inferiores.
     * @returns {{ lado: "max"|"min", texto: string }|null} null quando nada segurou o arraste.
     */
    _limiteDoArraste(pedido, aplicado, maxCand, minCand) {
        if (pedido === aplicado) return null;
        const lista = pedido > aplicado ? maxCand : minCand;
        const validos = lista.filter(c => Number.isFinite(c.v));
        if (validos.length === 0) return null;
        const alvo = pedido > aplicado
            ? validos.reduce((m, c) => (c.v < m.v ? c : m))
            : validos.reduce((m, c) => (c.v > m.v ? c : m));
        return { lado: pedido > aplicado ? "max" : "min", texto: alvo.t };
    }

    /**
     * Desliza o conteúdo interno de um clipe (Slip Tool), alterando inFrame e outFrame
     * sem alterar timelineStartFrame nem a duração do clipe na timeline.
     * 
     * @param {string} clipId ID do clipe a ser deslizado.
     * @param {number} deltaFrames Deslocamento relativo em frames (positivo avança no tempo do vídeo, negativo recua).
     * @param {boolean} [slipLinked=true] Se true, desliza também o par A/V vinculado sincronizadamente.
     * @param {number|null} [baseIn=null] Ponto IN de referência original (usado em arrasto contínuo).
     * @param {number|null} [baseOut=null] Ponto OUT de referência original (usado em arrasto contínuo).
     * @param {number|null} [partnerBaseIn=null] Ponto IN de referência do parceiro (usado em arrasto contínuo).
     * @param {number|null} [partnerBaseOut=null] Ponto OUT de referência do parceiro (usado em arrasto contínuo).
     * @returns {object|null} Objeto com dados do slip ou null se a operação não puder ser executada.
     */
    slipClip(clipId, deltaFrames, slipLinked = true, baseIn = null, baseOut = null, partnerBaseIn = null, partnerBaseOut = null) {
        if (!clipId) return null;

        let result = null;
        const doSlip = () => {
            const cuts = [...this._getCuts()];
            const clip = cuts.find(c => c.id === clipId);
            if (!clip) return;

            const trackObj = this.getTrack(clip.track);
            if (trackObj && trackObj.locked) return;

            const fps = this.fps || 24;

            const refIn = (baseIn !== null && baseIn !== undefined) ? baseIn : clip.inFrame;
            const refOut = (baseOut !== null && baseOut !== undefined) ? baseOut : clip.outFrame;
            const duration = refOut - refIn;
            if (duration <= 0) return;

            const maxMediaFrames = this.getMaxMediaFrames(clip);

            // Limites do clipe principal:
            // newIn = refIn + delta >= 0 => delta >= -refIn
            let minDelta = -refIn;
            // fim da fonte + delta <= maxMediaFrames (com velocidade o trecho da fonte é
            // duração * speed, não outFrame)
            let maxDelta = Number.isFinite(maxMediaFrames) ? (maxMediaFrames - this.fimFonteFrames(clip, refIn, refOut)) : Infinity;
            const minCand = [{ v: minDelta, t: "começo do arquivo" }];
            const maxCand = [{ v: maxDelta, t: "fim do arquivo" }];

            // Parceiro vinculado (áudio/vídeo)
            let partner = null;
            let partnerRefIn = 0;
            let partnerRefOut = 0;
            if (slipLinked && clip.link_id) {
                partner = cuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
                if (partner) {
                    const partnerTrack = this.getTrack(partner.track);
                    if (partnerTrack && partnerTrack.locked) {
                        partner = null; // Pista do parceiro travada: não move parceiro
                    } else {
                        partnerRefIn = (partnerBaseIn !== null && partnerBaseIn !== undefined) ? partnerBaseIn : partner.inFrame;
                        partnerRefOut = (partnerBaseOut !== null && partnerBaseOut !== undefined) ? partnerBaseOut : partner.outFrame;
                        const partnerMaxFrames = this.getMaxMediaFrames(partner);

                        minDelta = Math.max(minDelta, -partnerRefIn);
                        minCand.push({ v: -partnerRefIn, t: `começo do arquivo do par vinculado (pista ${partner.track})` });
                        if (Number.isFinite(partnerMaxFrames)) {
                            maxDelta = Math.min(maxDelta, partnerMaxFrames - this.fimFonteFrames(partner, partnerRefIn, partnerRefOut));
                            maxCand.push({ v: partnerMaxFrames - this.fimFonteFrames(partner, partnerRefIn, partnerRefOut), t: `fim do arquivo do par vinculado (pista ${partner.track})` });
                        }
                    }
                }
            }

            if (minDelta > maxDelta) {
                return;
            }

            const clampedDelta = Math.max(minDelta, Math.min(maxDelta, deltaFrames));
            const limite = this._limiteDoArraste(deltaFrames, clampedDelta, maxCand, minCand);

            // Aplica ao clipe principal (timelineStartFrame e duração permanecem intactos)
            clip.inFrame = refIn + clampedDelta;
            clip.outFrame = refOut + clampedDelta;
            clip.in = clip.inFrame / fps;
            this.sincronizarOutDoClipe(clip);

            if (partner) {
                partner.inFrame = partnerRefIn + clampedDelta;
                partner.outFrame = partnerRefOut + clampedDelta;
                partner.in = partner.inFrame / fps;
                this.sincronizarOutDoClipe(partner);
                const videoCut = (this.trackKindOf(clip.track) === "video") ? clip : partner;
                const audioCut = (this.trackKindOf(clip.track) === "audio") ? clip : partner;
                if (videoCut && audioCut) {
                    audioCut.syncOffset = (audioCut.timelineStartFrame - audioCut.inFrame) - (videoCut.timelineStartFrame - videoCut.inFrame);
                }
            } else if (clip.link_id) {
                // Modo independente J/L Slip (Alt pressionado): parceiro permanece estático e syncOffset é mantido
                const other = cuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
                if (other) {
                    if (partnerBaseIn !== null && partnerBaseIn !== undefined) {
                        other.inFrame = partnerBaseIn;
                        other.outFrame = partnerBaseOut;
                        other.in = other.inFrame / fps;
                        this.sincronizarOutDoClipe(other);
                    }
                    const videoCut = (this.trackKindOf(clip.track) === "video") ? clip : other;
                    const audioCut = (this.trackKindOf(clip.track) === "audio") ? clip : other;
                    if (videoCut && audioCut) {
                        audioCut.syncOffset = (audioCut.timelineStartFrame - audioCut.inFrame) - (videoCut.timelineStartFrame - videoCut.inFrame);
                    }
                }
            }

            this._setCuts(cuts);
            result = {
                limite,
                clipId: clip.id,
                appliedDelta: clampedDelta,
                inFrame: clip.inFrame,
                outFrame: clip.outFrame,
                duration: duration,
                timelineStartFrame: clip.timelineStartFrame,
                partnerClipId: partner ? partner.id : null,
                partnerInFrame: partner ? partner.inFrame : null,
                partnerOutFrame: partner ? partner.outFrame : null
            };
        };

        if (this.history.pending) {
            doSlip();
        } else {
            this.history.record(doSlip);
        }

        return result;
    }

    /**
     * Move a posição física do clipe na timeline mantendo seu conteúdo (in/out) e duração intactos,
     * compensando o movimento ajustando simultaneamente o OUT do vizinho anterior e o IN do vizinho posterior.
     * A duração total da timeline não se altera.
     * 
     * @param {string} clipId ID do clipe a ser deslizado.
     * @param {number} deltaFrames Deslocamento relativo em frames (positivo avança na timeline, negativo recua).
     * @param {boolean} [slideLinked=true] Se true, move também o par A/V vinculado sincronizadamente.
     * @param {Object|null} [baseRef=null] Referência original para arrasto contínuo estável.
     * @returns {Object|null} Metadados do resultado do slide ou null se a operação não puder ser executada.
     */
    slideClip(clipId, deltaFrames, slideLinked = true, baseRef = null) {
        if (!clipId) return null;

        let result = null;
        const doSlide = () => {
            const cuts = [...this._getCuts()];
            const clip = cuts.find(c => c.id === clipId);
            if (!clip) return;

            const trackObj = this.getTrack(clip.track);
            if (trackObj && trackObj.locked) return;

            const fps = this.fps || 24;

            // Clipes na mesma pista ordenados
            const cutsOnTrack = cuts
                .filter(c => c.track === clip.track)
                .sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));
            const clipIdx = cutsOnTrack.findIndex(c => c.id === clip.id);
            if (clipIdx <= 0 || clipIdx >= cutsOnTrack.length - 1) {
                // Não tem vizinho anterior ou posterior na mesma pista
                return;
            }

            const leftClip = cutsOnTrack[clipIdx - 1];
            const rightClip = cutsOnTrack[clipIdx + 1];

            const refClipStart = (baseRef && baseRef.clipStart !== undefined && baseRef.clipStart !== null)
                ? baseRef.clipStart : clip.timelineStartFrame;
            const refLeftOut = (baseRef && baseRef.leftOut !== undefined && baseRef.leftOut !== null)
                ? baseRef.leftOut : leftClip.outFrame;
            const refLeftIn = (baseRef && baseRef.leftIn !== undefined && baseRef.leftIn !== null)
                ? baseRef.leftIn : leftClip.inFrame;
            const refLeftStart = (baseRef && baseRef.leftStart !== undefined && baseRef.leftStart !== null)
                ? baseRef.leftStart : leftClip.timelineStartFrame;
            const refRightIn = (baseRef && baseRef.rightIn !== undefined && baseRef.rightIn !== null)
                ? baseRef.rightIn : rightClip.inFrame;
            const refRightOut = (baseRef && baseRef.rightOut !== undefined && baseRef.rightOut !== null)
                ? baseRef.rightOut : rightClip.outFrame;
            const refRightStart = (baseRef && baseRef.rightStart !== undefined && baseRef.rightStart !== null)
                ? baseRef.rightStart : rightClip.timelineStartFrame;

            const clipDur = clip.outFrame - clip.inFrame;
            const leftDur = refLeftOut - refLeftIn;
            const rightDur = refRightOut - refRightIn;

            if (clipDur <= 0 || leftDur <= 0 || rightDur <= 0) return;

            const minDur = 1;

            // Limites do clipe principal:
            // delta > 0 (direita):
            // - Left expande até o fim da mídia (folga em frames de TIMELINE, com
            //   velocidade/reverso considerados)
            // - Right encolhe: rightDur - delta >= minDur => delta <= rightDur - minDur
            let maxDelta = Math.min(
                this.folgaCaudaFrames(leftClip, refLeftIn, refLeftOut),
                rightDur - minDur
            );

            // delta < 0 (esquerda):
            // - Left encolhe: leftDur + delta >= minDur => delta >= minDur - leftDur
            // - Right expande até o início da mídia
            let minDelta = Math.max(
                minDur - leftDur,
                -this.folgaCabecaFrames(rightClip, refRightIn, refRightOut)
            );
            // Motivos dos limites (só para avisar a pessoa; os limites acima não mudam)
            const maxCand = [
                { v: this.folgaCaudaFrames(leftClip, refLeftIn, refLeftOut), t: "fim do arquivo do vizinho da esquerda" },
                { v: rightDur - minDur, t: "o vizinho da direita chegou a 1 quadro" }
            ];
            const minCand = [
                { v: minDur - leftDur, t: "o vizinho da esquerda chegou a 1 quadro" },
                { v: -this.folgaCabecaFrames(rightClip, refRightIn, refRightOut), t: "começo do arquivo do vizinho da direita" }
            ];

            // Parceiro vinculado (áudio/vídeo)
            let partner = null;
            let partnerLeft = null;
            let partnerRight = null;
            let refPartnerClipStart = 0;
            let refPartnerLeftOut = 0;
            let refPartnerLeftIn = 0;
            let refPartnerLeftStart = 0;
            let refPartnerRightIn = 0;
            let refPartnerRightOut = 0;
            let refPartnerRightStart = 0;

            if (slideLinked && clip.link_id) {
                partner = cuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
                if (partner) {
                    const pTrack = this.getTrack(partner.track);
                    if (pTrack && pTrack.locked) {
                        partner = null;
                    } else {
                        const pCuts = cuts
                            .filter(c => c.track === partner.track)
                            .sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));
                        const pIdx = pCuts.findIndex(c => c.id === partner.id);
                        if (pIdx > 0 && pIdx < pCuts.length - 1) {
                            partnerLeft = pCuts[pIdx - 1];
                            partnerRight = pCuts[pIdx + 1];

                            refPartnerClipStart = (baseRef && baseRef.partnerClipStart !== undefined && baseRef.partnerClipStart !== null)
                                ? baseRef.partnerClipStart : partner.timelineStartFrame;
                            refPartnerLeftOut = (baseRef && baseRef.partnerLeftOut !== undefined && baseRef.partnerLeftOut !== null)
                                ? baseRef.partnerLeftOut : partnerLeft.outFrame;
                            refPartnerLeftIn = (baseRef && baseRef.partnerLeftIn !== undefined && baseRef.partnerLeftIn !== null)
                                ? baseRef.partnerLeftIn : partnerLeft.inFrame;
                            refPartnerLeftStart = (baseRef && baseRef.partnerLeftStart !== undefined && baseRef.partnerLeftStart !== null)
                                ? baseRef.partnerLeftStart : partnerLeft.timelineStartFrame;
                            refPartnerRightIn = (baseRef && baseRef.partnerRightIn !== undefined && baseRef.partnerRightIn !== null)
                                ? baseRef.partnerRightIn : partnerRight.inFrame;
                            refPartnerRightOut = (baseRef && baseRef.partnerRightOut !== undefined && baseRef.partnerRightOut !== null)
                                ? baseRef.partnerRightOut : partnerRight.outFrame;
                            refPartnerRightStart = (baseRef && baseRef.partnerRightStart !== undefined && baseRef.partnerRightStart !== null)
                                ? baseRef.partnerRightStart : partnerRight.timelineStartFrame;

                            const pLeftDur = refPartnerLeftOut - refPartnerLeftIn;
                            const pRightDur = refPartnerRightOut - refPartnerRightIn;
                            if (pLeftDur > 0 && pRightDur > 0) {
                                maxDelta = Math.min(
                                    maxDelta,
                                    this.folgaCaudaFrames(partnerLeft, refPartnerLeftIn, refPartnerLeftOut),
                                    pRightDur - minDur
                                );
                                minDelta = Math.max(
                                    minDelta,
                                    minDur - pLeftDur,
                                    -this.folgaCabecaFrames(partnerRight, refPartnerRightIn, refPartnerRightOut)
                                );
                                const pista = partner.track;
                                maxCand.push(
                                    { v: this.folgaCaudaFrames(partnerLeft, refPartnerLeftIn, refPartnerLeftOut), t: `fim do arquivo do vizinho da esquerda na pista ${pista} (par vinculado)` },
                                    { v: pRightDur - minDur, t: `o vizinho da direita na pista ${pista} (par vinculado) chegou a 1 quadro` }
                                );
                                minCand.push(
                                    { v: minDur - pLeftDur, t: `o vizinho da esquerda na pista ${pista} (par vinculado) chegou a 1 quadro` },
                                    { v: -this.folgaCabecaFrames(partnerRight, refPartnerRightIn, refPartnerRightOut), t: `começo do arquivo do vizinho da direita na pista ${pista} (par vinculado)` }
                                );
                            }
                        }
                    }
                }
            }

            if (minDelta > maxDelta) {
                return;
            }

            const clampedDelta = Math.max(minDelta, Math.min(maxDelta, deltaFrames));
            const limite = this._limiteDoArraste(deltaFrames, clampedDelta, maxCand, minCand);

            // Aplica ao clipe principal e seus vizinhos
            clip.timelineStartFrame = refClipStart + clampedDelta;
            clip.timeline_start = clip.timelineStartFrame / fps;

            this.aplicarCauda(leftClip, refLeftIn, refLeftOut, clampedDelta);

            if (baseRef) {
                if (baseRef._rightKeyframes === undefined) {
                    baseRef._rightKeyframes = rightClip.keyframes ? this._clonarValorJson(rightClip.keyframes, {}) : null;
                } else {
                    rightClip.keyframes = baseRef._rightKeyframes ? this._clonarValorJson(baseRef._rightKeyframes, {}) : {};
                }
            }
            this.aplicarCabeca(rightClip, refRightIn, refRightOut, clampedDelta);
            rightClip.timelineStartFrame = refRightStart + clampedDelta;
            rightClip.timeline_start = rightClip.timelineStartFrame / fps;

            if (partner && partnerLeft && partnerRight) {
                partner.timelineStartFrame = refPartnerClipStart + clampedDelta;
                partner.timeline_start = partner.timelineStartFrame / fps;

                this.aplicarCauda(partnerLeft, refPartnerLeftIn, refPartnerLeftOut, clampedDelta);

                if (baseRef) {
                    if (baseRef._partnerRightKeyframes === undefined) {
                        baseRef._partnerRightKeyframes = partnerRight.keyframes ? this._clonarValorJson(partnerRight.keyframes, {}) : null;
                    } else {
                        partnerRight.keyframes = baseRef._partnerRightKeyframes ? this._clonarValorJson(baseRef._partnerRightKeyframes, {}) : {};
                    }
                }
                this.aplicarCabeca(partnerRight, refPartnerRightIn, refPartnerRightOut, clampedDelta);
                partnerRight.timelineStartFrame = refPartnerRightStart + clampedDelta;
                partnerRight.timeline_start = partnerRight.timelineStartFrame / fps;

                const videoCut = (this.trackKindOf(clip.track) === "video") ? clip : partner;
                const audioCut = (this.trackKindOf(clip.track) === "audio") ? clip : partner;
                if (videoCut && audioCut) {
                    audioCut.syncOffset = (audioCut.timelineStartFrame - audioCut.inFrame) - (videoCut.timelineStartFrame - videoCut.inFrame);
                }
            } else if (clip.link_id) {
                // Modo independente (Alt)
                const other = cuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
                if (other) {
                    const videoCut = (this.trackKindOf(clip.track) === "video") ? clip : other;
                    const audioCut = (this.trackKindOf(clip.track) === "audio") ? clip : other;
                    if (videoCut && audioCut) {
                        audioCut.syncOffset = (audioCut.timelineStartFrame - audioCut.inFrame) - (videoCut.timelineStartFrame - videoCut.inFrame);
                    }
                }
            }

            this._setCuts(cuts);
            result = {
                limite,
                clipId: clip.id,
                appliedDelta: clampedDelta,
                timelineStartFrame: clip.timelineStartFrame,
                inFrame: clip.inFrame,
                outFrame: clip.outFrame,
                duration: clipDur,
                leftClipId: leftClip.id,
                leftClip: leftClip,
                leftOutFrame: leftClip.outFrame,
                leftDuration: leftClip.outFrame - leftClip.inFrame,
                rightClipId: rightClip.id,
                rightClip: rightClip,
                rightInFrame: rightClip.inFrame,
                rightTimelineStartFrame: rightClip.timelineStartFrame,
                rightDuration: rightClip.outFrame - rightClip.inFrame,
                partnerClipId: partner ? partner.id : null,
                partnerTimelineStartFrame: partner ? partner.timelineStartFrame : null,
                partnerLeftClipId: partnerLeft ? partnerLeft.id : null,
                partnerLeftOutFrame: partnerLeft ? partnerLeft.outFrame : null,
                partnerRightClipId: partnerRight ? partnerRight.id : null,
                partnerRightInFrame: partnerRight ? partnerRight.inFrame : null
            };
        };

        if (this.history.pending) {
            doSlide();
        } else {
            this.history.record(doSlide);
        }

        return result;
    }

    /**
     * Leva a(s) fusão(ões) da emenda junto com o corte durante um rolling edit, mantendo o transitionId,
     * os lados (halfA / halfB) e a duração. Se o plano não comportar mais a fusão (ficou curto demais, ou bateu
     * em outra fusão), ela é ENCURTADA até caber, a partir dos valores de antes do arraste (então o resultado só
     * depende de onde o mouse está, não do caminho). Quem chama mostra o aviso.
     *
     * @param {Array<Array<Object>>} pares - Pares [plano que sai, plano que entra] que se moveram (o par vinculado pode ser nulo).
     * @param {Object|null} rollingBase - Base do arraste: guarda a foto das fusões em `_fusoes` na primeira chamada.
     * @returns {Array<{id: string, de: number[], para: number[], encurtada: boolean}>}
     */
    _fotoFusoesDoRolling(pares, rollingBase = null) {
        if (rollingBase && rollingBase._fusoes) return rollingBase._fusoes;
        const validos = pares.filter(p => p && p[0] && p[1]);
        const base = (this.transitions || [])
            .filter(tr => validos.some(([a, b]) => tr.clipAId === a.id && tr.clipBId === b.id))
            .map(tr => ({
                id: tr.id,
                cutFrame: tr.cutFrame,
                halfA: tr.halfAFrames !== undefined ? tr.halfAFrames : Math.round((tr.durationFrames || 24) / 2),
                halfB: tr.halfBFrames !== undefined ? tr.halfBFrames : Math.round((tr.durationFrames || 24) / 2)
            }));
        if (rollingBase) rollingBase._fusoes = base;
        else this._fusoesDoRollingAvulso = base;
        return base;
    }

    _acompanharFusoesNoRolling(pares, rollingBase = null) {
        const base = (rollingBase && rollingBase._fusoes) || this._fusoesDoRollingAvulso || [];
        const cuts = this._getCuts() || [];
        const resultado = [];
        base.forEach(b => {
            const tr = (this.transitions || []).find(t => t.id === b.id);
            if (!tr) return;
            const a = cuts.find(c => c.id === tr.clipAId);
            if (!a) return;
            tr.cutFrame = (a.timelineStartFrame || 0) + Math.max(0, (a.outFrame || 0) - (a.inFrame || 0));
            this.updateTransitionDuration(tr.id, b.halfA, b.halfB);
            resultado.push({
                id: tr.id,
                de: [b.halfA, b.halfB],
                para: [tr.halfAFrames, tr.halfBFrames],
                encurtada: tr.halfAFrames < b.halfA || tr.halfBFrames < b.halfB
            });
        });
        this._fusoesDoRolling = resultado; // o fim do arraste (history.commit) guarda o que ficou encurtado
        if (resultado.length > 0) this._emit("timelineTransitionsChanged", this.transitions);
        return resultado;
    }

    /** Devolve a(s) fusão(ões) da emenda ao que eram antes do arraste (usado ao cancelar com Esc). */
    restaurarFusoesDoRolling(rollingBase) {
        this._fusoesDoRolling = null;
        if (!rollingBase || !rollingBase._fusoes) return;
        rollingBase._fusoes.forEach(b => {
            const tr = (this.transitions || []).find(t => t.id === b.id);
            if (!tr) return;
            // Direto, sem limite: é o valor de antes do arraste (que já era válido).
            const fps = this.fps || 24;
            tr.cutFrame = b.cutFrame;
            tr.halfAFrames = b.halfA;
            tr.halfBFrames = b.halfB;
            tr.durationFrames = b.halfA + b.halfB;
            tr.duration_s = (b.halfA + b.halfB) / fps;
            const cuts = this._getCuts() || [];
            const efA = ((cuts.find(c => c.id === tr.clipAId) || {}).effects || []).find(e => e.transitionId === tr.id && e.side === "out");
            const efB = ((cuts.find(c => c.id === tr.clipBId) || {}).effects || []).find(e => e.transitionId === tr.id && e.side === "in");
            if (efA) efA.duration_s = b.halfA / fps;
            if (efB) efB.duration_s = b.halfB / fps;
        });
        this._emit("timelineTransitionsChanged", this.transitions);
    }

    /**
     * Ajusta o ponto de corte entre dois clipes contíguos na mesma pista (Rolling Edit Tool - tecla N).
     * Estende um clipe e encurta o outro no mesmo número de frames (deltaFrames),
     * mantendo rigorosamente inalterada a duração total da timeline e a posição dos demais clipes.
     * 
     * @param {string} leftClipId ID do clipe à esquerda da emenda (Clip A).
     * @param {string} rightClipId ID do clipe à direita da emenda (Clip B).
     * @param {number} deltaFrames Deslocamento relativo da emenda (positivo move para a direita, negativo para a esquerda).
     * @param {boolean} [syncLinkedAudio=true] Se true, move também o par de cortes vinculado na pista de áudio/vídeo.
     * @param {Object|null} [rollingBase=null] Snapshot base para arrasto contínuo sem drift numérico.
     * @returns {Object|null} Metadados do resultado do rolling edit ou null se a operação não puder ser executada.
     */
    rollingEdit(leftClipId, rightClipId, deltaFrames, syncLinkedAudio = true, rollingBase = null) {
        if (!leftClipId || !rightClipId) return null;

        let result = null;
        const doRolling = () => {
            const cuts = [...this._getCuts()];
            const leftClip = cuts.find(c => c.id === leftClipId);
            const rightClip = cuts.find(c => c.id === rightClipId);
            if (!leftClip || !rightClip) return;

            // Devem estar na mesma pista
            if (leftClip.track !== rightClip.track) return;

            const trackObj = this.getTrack(leftClip.track);
            if (trackObj && trackObj.locked) return;

            const fps = this.fps || 24;

            // Valores de referência da base original ou atuais
            const refLeftStart = (rollingBase && rollingBase.leftStart !== undefined && rollingBase.leftStart !== null)
                ? rollingBase.leftStart : leftClip.timelineStartFrame;
            const refLeftIn = (rollingBase && rollingBase.leftIn !== undefined && rollingBase.leftIn !== null)
                ? rollingBase.leftIn : leftClip.inFrame;
            const refLeftOut = (rollingBase && rollingBase.leftOut !== undefined && rollingBase.leftOut !== null)
                ? rollingBase.leftOut : leftClip.outFrame;
            const refLeftDuration = refLeftOut - refLeftIn;

            const refRightStart = (rollingBase && rollingBase.rightStart !== undefined && rollingBase.rightStart !== null)
                ? rollingBase.rightStart : rightClip.timelineStartFrame;
            const refRightIn = (rollingBase && rollingBase.rightIn !== undefined && rollingBase.rightIn !== null)
                ? rollingBase.rightIn : rightClip.inFrame;
            const refRightOut = (rollingBase && rollingBase.rightOut !== undefined && rollingBase.rightOut !== null)
                ? rollingBase.rightOut : rightClip.outFrame;
            const refRightDuration = refRightOut - refRightIn;

            if (refLeftDuration <= 0 || refRightDuration <= 0) return;

            const minDur = 1;

            // Invariantes Matemáticas & Clamping Bidirecional Rígido (folgas de mídia em
            // frames de TIMELINE, com velocidade/reverso considerados):
            // 1. Expansão para a direita (delta > 0):
            // - Left expande até o fim da mídia
            // - Right encolhe: refRightDuration - delta >= minDur => delta <= refRightDuration - minDur
            let maxDelta = Math.min(
                this.folgaCaudaFrames(leftClip, refLeftIn, refLeftOut),
                refRightDuration - minDur
            );

            // 2. Expansão para a esquerda (delta < 0):
            // - Left encolhe: refLeftDuration + delta >= minDur => delta >= -(refLeftDuration - minDur)
            // - Right expande até o início da mídia
            let minDelta = Math.max(
                -(refLeftDuration - minDur),
                -this.folgaCabecaFrames(rightClip, refRightIn, refRightOut)
            );
            // Motivos dos limites (só para avisar a pessoa; os limites acima não mudam)
            const maxCand = [
                { v: this.folgaCaudaFrames(leftClip, refLeftIn, refLeftOut), t: "fim do arquivo do plano da esquerda" },
                { v: refRightDuration - minDur, t: "o plano da direita chegou a 1 quadro" }
            ];
            const minCand = [
                { v: -(refLeftDuration - minDur), t: "o plano da esquerda chegou a 1 quadro" },
                { v: -this.folgaCabecaFrames(rightClip, refRightIn, refRightOut), t: "começo do arquivo do plano da direita" }
            ];

            // Pares vinculados (A/V)
            let partnerLeft = null;
            let partnerRight = null;
            let refPartnerLeftStart = 0;
            let refPartnerLeftIn = 0;
            let refPartnerLeftOut = 0;
            let refPartnerRightStart = 0;
            let refPartnerRightIn = 0;
            let refPartnerRightOut = 0;

            if (syncLinkedAudio && leftClip.link_id && rightClip.link_id) {
                partnerLeft = cuts.find(c => c.id !== leftClip.id && c.link_id === leftClip.link_id);
                partnerRight = cuts.find(c => c.id !== rightClip.id && c.link_id === rightClip.link_id);

                if (partnerLeft && partnerRight && partnerLeft.track === partnerRight.track) {
                    const pTrack = this.getTrack(partnerLeft.track);
                    if (pTrack && pTrack.locked) {
                        partnerLeft = null;
                        partnerRight = null;
                    } else {
                        refPartnerLeftStart = (rollingBase && rollingBase.partnerLeftStart !== undefined && rollingBase.partnerLeftStart !== null)
                            ? rollingBase.partnerLeftStart : partnerLeft.timelineStartFrame;
                        refPartnerLeftIn = (rollingBase && rollingBase.partnerLeftIn !== undefined && rollingBase.partnerLeftIn !== null)
                            ? rollingBase.partnerLeftIn : partnerLeft.inFrame;
                        refPartnerLeftOut = (rollingBase && rollingBase.partnerLeftOut !== undefined && rollingBase.partnerLeftOut !== null)
                            ? rollingBase.partnerLeftOut : partnerLeft.outFrame;
                        const pLeftDur = refPartnerLeftOut - refPartnerLeftIn;

                        refPartnerRightStart = (rollingBase && rollingBase.partnerRightStart !== undefined && rollingBase.partnerRightStart !== null)
                            ? rollingBase.partnerRightStart : partnerRight.timelineStartFrame;
                        refPartnerRightIn = (rollingBase && rollingBase.partnerRightIn !== undefined && rollingBase.partnerRightIn !== null)
                            ? rollingBase.partnerRightIn : partnerRight.inFrame;
                        refPartnerRightOut = (rollingBase && rollingBase.partnerRightOut !== undefined && rollingBase.partnerRightOut !== null)
                            ? rollingBase.partnerRightOut : partnerRight.outFrame;
                        const pRightDur = refPartnerRightOut - refPartnerRightIn;

                        if (pLeftDur > 0 && pRightDur > 0) {
                            maxDelta = Math.min(
                                maxDelta,
                                this.folgaCaudaFrames(partnerLeft, refPartnerLeftIn, refPartnerLeftOut),
                                pRightDur - minDur
                            );
                            minDelta = Math.max(
                                minDelta,
                                -(pLeftDur - minDur),
                                -this.folgaCabecaFrames(partnerRight, refPartnerRightIn, refPartnerRightOut)
                            );
                            const pista = partnerLeft.track;
                            maxCand.push(
                                { v: this.folgaCaudaFrames(partnerLeft, refPartnerLeftIn, refPartnerLeftOut), t: `fim do arquivo do plano da esquerda na pista ${pista} (par vinculado)` },
                                { v: pRightDur - minDur, t: `o plano da direita na pista ${pista} (par vinculado) chegou a 1 quadro` }
                            );
                            minCand.push(
                                { v: -(pLeftDur - minDur), t: `o plano da esquerda na pista ${pista} (par vinculado) chegou a 1 quadro` },
                                { v: -this.folgaCabecaFrames(partnerRight, refPartnerRightIn, refPartnerRightOut), t: `começo do arquivo do plano da direita na pista ${pista} (par vinculado)` }
                            );
                        }
                    }
                } else {
                    partnerLeft = null;
                    partnerRight = null;
                }
            }

            if (minDelta > maxDelta) {
                return;
            }

            const clampedDelta = Math.max(minDelta, Math.min(maxDelta, deltaFrames));
            const limite = this._limiteDoArraste(deltaFrames, clampedDelta, maxCand, minCand);

            // Foto das fusões da emenda ANTES de mexer em qualquer plano (o _setCuts de uma sequência isolada
            // já reajusta o corte da fusão).
            this._fotoFusoesDoRolling([[leftClip, rightClip], [partnerLeft, partnerRight]], rollingBase);

            // Aplica as alterações no Clip A (Left)
            this.aplicarCauda(leftClip, refLeftIn, refLeftOut, clampedDelta);

            // Aplica as alterações no Clip B (Right)
            if (rollingBase) {
                if (rollingBase._rightKeyframes === undefined) {
                    rollingBase._rightKeyframes = rightClip.keyframes ? this._clonarValorJson(rightClip.keyframes, {}) : null;
                } else {
                    rightClip.keyframes = rollingBase._rightKeyframes ? this._clonarValorJson(rollingBase._rightKeyframes, {}) : {};
                }
            }
            this.aplicarCabeca(rightClip, refRightIn, refRightOut, clampedDelta);
            rightClip.timelineStartFrame = refRightStart + clampedDelta;
            rightClip.timeline_start = rightClip.timelineStartFrame / fps;

            // Sincronia de parceiros A/V
            if (partnerLeft && partnerRight) {
                this.aplicarCauda(partnerLeft, refPartnerLeftIn, refPartnerLeftOut, clampedDelta);

                if (rollingBase) {
                    if (rollingBase._partnerRightKeyframes === undefined) {
                        rollingBase._partnerRightKeyframes = partnerRight.keyframes ? this._clonarValorJson(partnerRight.keyframes, {}) : null;
                    } else {
                        partnerRight.keyframes = rollingBase._partnerRightKeyframes ? this._clonarValorJson(rollingBase._partnerRightKeyframes, {}) : {};
                    }
                }
                this.aplicarCabeca(partnerRight, refPartnerRightIn, refPartnerRightOut, clampedDelta);
                partnerRight.timelineStartFrame = refPartnerRightStart + clampedDelta;
                partnerRight.timeline_start = partnerRight.timelineStartFrame / fps;

                // Atualiza syncOffset para os dois pares
                const videoA = (this.trackKindOf(leftClip.track) === "video") ? leftClip : partnerLeft;
                const audioA = (this.trackKindOf(leftClip.track) === "audio") ? leftClip : partnerLeft;
                if (videoA && audioA) {
                    audioA.syncOffset = (audioA.timelineStartFrame - audioA.inFrame) - (videoA.timelineStartFrame - videoA.inFrame);
                }

                const videoB = (this.trackKindOf(rightClip.track) === "video") ? rightClip : partnerRight;
                const audioB = (this.trackKindOf(rightClip.track) === "audio") ? rightClip : partnerRight;
                if (videoB && audioB) {
                    audioB.syncOffset = (audioB.timelineStartFrame - audioB.inFrame) - (videoB.timelineStartFrame - videoB.inFrame);
                }
            } else {
                // Modo independente J/L Cut com Alt: se left ou right tiver parceiro, atualiza syncOffset
                if (leftClip.link_id) {
                    const pA = cuts.find(c => c.id !== leftClip.id && c.link_id === leftClip.link_id);
                    if (pA) {
                        const videoA = (this.trackKindOf(leftClip.track) === "video") ? leftClip : pA;
                        const audioA = (this.trackKindOf(leftClip.track) === "audio") ? leftClip : pA;
                        if (videoA && audioA) {
                            audioA.syncOffset = (audioA.timelineStartFrame - audioA.inFrame) - (videoA.timelineStartFrame - videoA.inFrame);
                        }
                    }
                }
                if (rightClip.link_id) {
                    const pB = cuts.find(c => c.id !== rightClip.id && c.link_id === rightClip.link_id);
                    if (pB) {
                        const videoB = (this.trackKindOf(rightClip.track) === "video") ? rightClip : pB;
                        const audioB = (this.trackKindOf(rightClip.track) === "audio") ? rightClip : pB;
                        if (videoB && audioB) {
                            audioB.syncOffset = (audioB.timelineStartFrame - audioB.inFrame) - (videoB.timelineStartFrame - videoB.inFrame);
                        }
                    }
                }
            }

            this._setCuts(cuts);
            // A fusão (transição) da emenda anda junto com o corte, e encurta se o plano não comportar mais.
            const fusoes = this._acompanharFusoesNoRolling([[leftClip, rightClip], [partnerLeft, partnerRight]], rollingBase);
            result = {
                limite,
                fusoes,
                leftClipId: leftClip.id,
                leftClip: leftClip,
                leftOutFrame: leftClip.outFrame,
                leftDuration: leftClip.outFrame - leftClip.inFrame,
                rightClipId: rightClip.id,
                rightClip: rightClip,
                rightInFrame: rightClip.inFrame,
                rightTimelineStartFrame: rightClip.timelineStartFrame,
                rightDuration: rightClip.outFrame - rightClip.inFrame,
                appliedDelta: clampedDelta,
                partnerLeftClipId: partnerLeft ? partnerLeft.id : null,
                partnerRightClipId: partnerRight ? partnerRight.id : null
            };
        };

        if (this.history.pending) {
            doRolling();
        } else {
            this.history.record(doRolling);
        }

        return result;
    }
}

CapiauTimelineState.prototype.computeAdjustmentFadeFactor = computeAdjustmentFadeFactor;
CapiauTimelineState.prototype.computeClipFadeFactor = computeClipFadeFactor;

export class TimelineSequenceState extends CapiauTimelineState {
    constructor(options = {}) {
        super({ isolated: true, ...(options && typeof options === "object" ? options : {}) });
    }
}

// --- HISTÓRICO DE UNDO/REDO (snapshots de clipes, pistas e sugestões) ---

let _renderCacheProvider = null;
export function registerRenderCacheProvider(provider) {
    _renderCacheProvider = provider;
}
export function getRenderCacheProvider() {
    if (_renderCacheProvider) return _renderCacheProvider;
    if (typeof globalThis !== "undefined" && globalThis.RENDER_CACHE_MANAGER) return globalThis.RENDER_CACHE_MANAGER;
    if (typeof window !== "undefined" && window.RENDER_CACHE_MANAGER) return window.RENDER_CACHE_MANAGER;
    return null;
}

const safeHistoryReplacer = (key, value) => {
    if (key && typeof key === "string" && key.startsWith("_")) return undefined;
    return value;
};

export class TimelineHistory {
    constructor(sequence = null) {
        this._sequence = sequence;
        this.undoStack = [];
        this.redoStack = [];
        this.pending = null; // snapshot pré-transação (para drags contínuos)
        this.limit = 100;
        this.isRestoring = false; // Flag para suprimir invalidações espúrias durante Undo/Redo
    }

    _getSequence() {
        if (this._sequence) return this._sequence;
        if (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER) {
            return SEQUENCE_MANAGER.getActiveSequence();
        }
        return null;
    }

    _capture() {
        const seq = this._getSequence();
        const rc = (seq && seq._isActiveSequence()) ? getRenderCacheProvider() : null;
        return JSON.parse(JSON.stringify({
            cuts: seq ? seq._getCuts() : ((typeof STATE !== "undefined" && STATE.activeTimelineCuts) || []),
            tracks: seq ? seq.tracks : [],
            ghosts: seq ? seq.ghostTrack : [],
            fps: (seq && seq.fps) || 24,
            width: (seq && seq.width) || 1920,
            height: (seq && seq.height) || 1080,
            selectedClipId: seq ? seq.selectedClipId : null,
            selectedClipIds: Array.from((seq && seq.selectedClipIds) || []),
            activeTool: (seq && seq.activeTool) || "select",
            selectedGhostClipId: seq ? seq.selectedGhostClipId : null,
            inFrame: seq ? seq.inFrame : null,
            outFrame: seq ? seq.outFrame : null,
            markers: (seq && seq.markers) || [],
            avisos: (seq && seq.avisos) || [],
            selectedMarkerIds: Array.from((seq && seq.selectedMarkerIds) || []),
            transitions: ((seq && seq.transitions) || []).map(t => ({ ...t })),
            selectedTransitionId: (seq && seq.selectedTransitionId) || null,
            playheadFrame: (seq && seq.playheadFrame !== undefined && seq.playheadFrame !== null) ? seq.playheadFrame : 0,
            renderCacheToken: (rc && typeof rc.getCurrentToken === "function") ? rc.getCurrentToken() : null
        }, safeHistoryReplacer));
    }

    /** Abre uma transação (ex: mousedown de um drag/trim). Idempotente. */
    begin() {
        if (!this.pending) this.pending = this._capture();
    }

    /** Fecha a transação: empilha o estado anterior somente se algo mudou. */
    commit() {
        if (!this.pending) return;
        const seq = this._getSequence();
        if (seq && typeof seq.validateTransitions === "function") {
            seq.validateTransitions();
        }
        const before = this.pending;
        this.pending = null;
        const mudou = JSON.stringify(before, safeHistoryReplacer) !== JSON.stringify(this._capture(), safeHistoryReplacer);
        // Depois da comparação: um ripple que não conseguiu andar entra na lista, mas não vira um passo de Ctrl+Z.
        if (registrarAcontecimentos(seq)) seq._emit("timelineAvisosChanged", seq.id);
        if (!mudou) return;
        this.undoStack.push(before);
        if (this.undoStack.length > this.limit) this.undoStack.shift();
        this.redoStack = [];
        if (seq && typeof seq.bumpRevision === "function") {
            seq.bumpRevision();
        }
        this._notify();

        // Limpa snapshots órfãos de render cache apenas para a sequência ativa na UI
        if (!seq || seq._isActiveSequence()) {
            const rc = getRenderCacheProvider();
            if (rc && typeof rc.pruneSnapshots === "function") {
                const activeTokens = new Set();
                for (const s of this.undoStack) if (s && s.renderCacheToken) activeTokens.add(s.renderCacheToken);
                for (const s of this.redoStack) if (s && s.renderCacheToken) activeTokens.add(s.renderCacheToken);
                if (this.pending && this.pending.renderCacheToken) activeTokens.add(this.pending.renderCacheToken);
                if (rc.getCurrentToken && rc.getCurrentToken()) activeTokens.add(rc.getCurrentToken());
                rc.pruneSnapshots(activeTokens);
            }
        }
    }

    /** Envolve uma operação pontual numa transação própria (ou adere à transação aberta). */
    record(fn) {
        if (this.pending) {
            fn();
            return;
        }
        this.begin();
        try {
            fn();
        } finally {
            this.commit();
        }
    }

    _restore(snap) {
        const seq = this._getSequence();
        if (!seq) return;
        this.isRestoring = true;
        try {
            seq.selectedClipId = snap.selectedClipId !== undefined ? snap.selectedClipId : null;
            seq.selectedClipIds = new Set(snap.selectedClipIds || (snap.selectedClipId ? [snap.selectedClipId] : []));
            if (snap.activeTool) {
                seq.activeTool = snap.activeTool;
                seq._emit("timelineToolChanged", seq.activeTool);
            }
            seq.selectedGhostClipId = snap.selectedGhostClipId !== undefined ? snap.selectedGhostClipId : null;
            const prevFps = seq.fps;
            const prevWidth = seq.width;
            const prevHeight = seq.height;
            if (snap.fps !== undefined && snap.fps !== null) seq.fps = snap.fps;
            if (snap.width !== undefined && snap.width !== null) seq.width = snap.width;
            if (snap.height !== undefined && snap.height !== null) seq.height = snap.height;
            const fpsChanged = seq.fps !== prevFps;
            const propsChanged = fpsChanged || seq.width !== prevWidth || seq.height !== prevHeight;
            seq.setTracks(snap.tracks);
            if (!seq.isolated) {
                STATE.activeTimelineCuts = snap.cuts || [];
            } else {
                seq._setCuts(snap.cuts || [], { skipValidateTransitions: true });
            }
            seq.ghostTrack = snap.ghosts || [];
            if (snap.inFrame !== undefined) seq.inFrame = snap.inFrame;
            if (snap.outFrame !== undefined) seq.outFrame = snap.outFrame;
            if (snap.markers !== undefined) {
                seq.markers = JSON.parse(JSON.stringify(snap.markers));
                seq.selectedMarkerIds = new Set(snap.selectedMarkerIds || []);
                seq._emit("timelineMarkersChanged", seq.markers);
            }
            // Sem "timelineAvisosChanged": ele grava o estado da aba, e desfazer não deve gravar nada no banco
            if (snap.avisos !== undefined) seq.avisos = JSON.parse(JSON.stringify(snap.avisos));
            if (snap.transitions !== undefined) {
                seq.transitions = (snap.transitions || []).map(t => ({ ...t }));
                seq.selectedTransitionId = snap.selectedTransitionId || null;
                seq._emit("timelineTransitionsChanged", seq.transitions);
            }
            if (snap.playheadFrame !== undefined && snap.playheadFrame !== null) {
                if (typeof seq.setPlayheadFrame === "function") {
                    seq.setPlayheadFrame(snap.playheadFrame);
                } else {
                    seq.playheadFrame = snap.playheadFrame;
                }
            }

            // Restaura o snapshot de Render Cache apenas quando esta é a sequência ativa
            if (seq._isActiveSequence()) {
                const rc = getRenderCacheProvider();
                if (rc && typeof rc.restoreSnapshot === "function") {
                    rc.restoreSnapshot(snap.renderCacheToken || null);
                }
            }

            if (fpsChanged) seq._emit("timelineFpsChanged", seq.fps);
            if (propsChanged) {
                seq._emit("timelinePropertiesChanged", {
                    width: seq.width,
                    height: seq.height,
                    fps: seq.fps,
                });
            }
            seq._emit("timelineInOutChanged", { inFrame: seq.inFrame, outFrame: seq.outFrame });
            seq._emit("timelineGhostUpdated", seq.ghostTrack);
            seq._emit("timelineRestored");
            this._notify();
        } finally {
            this.isRestoring = false;
        }
    }

    undo() {
        if (!this.undoStack.length) return false;
        const current = this._capture();
        const snap = this.undoStack.pop();
        this.redoStack.push(current);
        this._restore(snap);
        return true;
    }

    redo() {
        if (!this.redoStack.length) return false;
        const current = this._capture();
        const snap = this.redoStack.pop();
        this.undoStack.push(current);
        this._restore(snap);
        return true;
    }

    clear() {
        this.undoStack = [];
        this.redoStack = [];
        this.pending = null;
        this._notify();

        const seq = this._getSequence();
        if (!seq || seq._isActiveSequence()) {
            const rc = getRenderCacheProvider();
            if (rc && typeof rc.pruneSnapshots === "function") {
                const activeTokens = new Set();
                if (rc.getCurrentToken && rc.getCurrentToken()) activeTokens.add(rc.getCurrentToken());
                rc.pruneSnapshots(activeTokens);
            }
        }
    }

    _notify() {
        const seq = this._getSequence();
        const payload = {
            canUndo: this.undoStack.length > 0,
            canRedo: this.redoStack.length > 0
        };
        if (seq && typeof seq._emit === "function") {
            seq._emit("timelineHistoryChanged", payload);
        } else if (typeof STATE !== "undefined" && STATE && typeof STATE.emit === "function") {
            STATE.emit("timelineHistoryChanged", payload);
        }
    }
}

export class TimelineSequenceManager {
    constructor(options = {}) {
        this._sequences = new Map();
        this._activeSequenceId = null;
        this._idCounter = 0;
        this._isSwitchingSequence = false;
        this._clipboard = null;

        const canBindGlobal = typeof STATE !== "undefined" && STATE && typeof STATE.registerActiveSequenceProvider === "function";
        const defaultSeq = new TimelineSequenceState({
            id: options.defaultId || "seq_default",
            name: options.defaultName || "Sequência Principal",
            kind: "edit",
            tabOrder: 0,
            isolated: canBindGlobal,
            headless: Boolean(options.headless)
        });
        this._sequences.set(defaultSeq.id, defaultSeq);
        this._activeSequenceId = defaultSeq.id;

        if (canBindGlobal) {
            STATE.registerActiveSequenceProvider(() => this.getActiveSequence());
        }
    }

    get isSwitchingSequence() {
        return this._isSwitchingSequence;
    }

    get clipboard() {
        return this._clipboard;
    }

    getActiveSequence() {
        return this._sequences.get(this._activeSequenceId) || this._sequences.values().next().value || null;
    }

    getActiveSequenceId() {
        return this._activeSequenceId;
    }

    getSequence(id) {
        if (!id) return null;
        return this._sequences.get(String(id)) || null;
    }

    findByDbId(dbId) {
        if (dbId === undefined || dbId === null) return null;
        const num = Number(dbId);
        if (!Number.isFinite(num)) return null;
        for (const seq of this._sequences.values()) {
            if (seq && seq.dbId !== null && Number(seq.dbId) === num) {
                return seq;
            }
        }
        return null;
    }

    hasSequence(id) {
        return Boolean(id && this._sequences.has(String(id)));
    }

    listSequences({ kind = null, baseSequenceId = null } = {}) {
        const all = Array.from(this._sequences.values());
        return all.filter(seq => {
            if (kind) {
                if (kind === "ghost") {
                    if (!seq.isGhostClone()) return false;
                } else if (seq.kind !== kind) {
                    return false;
                }
            }
            if (baseSequenceId && seq.baseSequenceId !== String(baseSequenceId)) return false;
            return true;
        });
    }

    getGhostClones(baseSequenceId = null) {
        return this.listSequences({ kind: "ghost", baseSequenceId });
    }

    createSequence(options = {}) {
        const opts = (options && typeof options === "object") ? options : {};
        const id = opts.id ? String(opts.id) : `seq_${++this._idCounter}_${Date.now().toString(36)}`;
        if (this._sequences.has(id)) {
            throw new Error(`Sequência com id "${id}" já existe.`);
        }
        const tabOrder = Number.isFinite(Number(opts.tabOrder))
            ? Number(opts.tabOrder)
            : this._sequences.size;
        const seq = new TimelineSequenceState({
            ...opts,
            id,
            tabOrder,
            isolated: opts.isolated !== undefined ? Boolean(opts.isolated) : true
        });
        this._sequences.set(seq.id, seq);
        if (opts.activate) {
            this.setActiveSequence(seq.id);
        } else if (typeof STATE !== "undefined" && STATE && typeof STATE.emit === "function") {
            STATE.emit("sequencesListChanged", this.listSequences());
        }
        return seq;
    }

    createSequenceFromSnapshot(snap, options = {}) {
        const seq = this.createSequence({
            ...(snap || {}),
            ...(options || {}),
            cuts: undefined
        });
        if (snap) {
            seq.loadSnapshot(snap, { silent: true });
        }
        if (options && options.activate) {
            this.setActiveSequence(seq.id);
        }
        return seq;
    }

    cloneSequence(sourceId = this._activeSequenceId, options = {}) {
        const source = this.getSequence(sourceId) || this.getActiveSequence();
        if (!source) return null;
        const opts = (options && typeof options === "object") ? options : {};
        const cloneId = opts.id ? String(opts.id) : `${source.id}_clone_${++this._idCounter}`;
        if (this._sequences.has(cloneId)) {
            throw new Error(`Sequência com id "${cloneId}" já existe.`);
        }
        const cloned = source.clone({
            ...opts,
            id: cloneId,
            tabOrder: Number.isFinite(Number(opts.tabOrder)) ? Number(opts.tabOrder) : this._sequences.size
        });
        this._sequences.set(cloned.id, cloned);
        if (opts.activate) {
            this.setActiveSequence(cloned.id);
        } else if (typeof STATE !== "undefined" && STATE && typeof STATE.emit === "function") {
            STATE.emit("sequencesListChanged", this.listSequences());
        }
        return cloned;
    }

    renameSequence(sequenceId, newName, { markDirty = true } = {}) {
        const seq = this.getSequence(sequenceId) || this.getActiveSequence();
        const clean = String(newName || "").trim();
        if (!seq || !clean) return null;
        if (seq.name === clean) return seq;
        seq.name = clean;
        if (markDirty) {
            seq.bumpRevision();
        } else {
            seq.updatedAt = new Date().toISOString();
        }
        if (!seq.headless && typeof STATE !== "undefined" && STATE && typeof STATE.emit === "function") {
            STATE.emit("sequenceRenamed", {
                sequenceId: seq.id,
                dbId: seq.dbId,
                name: seq.name,
                isActive: seq.id === this._activeSequenceId
            });
            STATE.emit("sequencesListChanged", this.listSequences());
        }
        return seq;
    }

    reorderSequences(orderedIds = []) {
        if (!Array.isArray(orderedIds) || orderedIds.length === 0) return this.listSequences();
        const nextMap = new Map();
        let orderIdx = 0;
        for (const rawId of orderedIds) {
            const id = String(rawId);
            const seq = this._sequences.get(id);
            if (seq && !nextMap.has(id)) {
                seq.tabOrder = orderIdx++;
                nextMap.set(id, seq);
            }
        }
        for (const [id, seq] of this._sequences.entries()) {
            if (!nextMap.has(id)) {
                seq.tabOrder = orderIdx++;
                nextMap.set(id, seq);
            }
        }
        this._sequences = nextMap;
        if (typeof STATE !== "undefined" && STATE && typeof STATE.emit === "function") {
            STATE.emit("sequencesListChanged", this.listSequences());
        }
        return this.listSequences();
    }

    nextSequence() {
        const list = this.listSequences();
        if (list.length <= 1) return this.getActiveSequence();
        const idx = list.findIndex(s => s.id === this._activeSequenceId);
        const next = list[(idx + 1) % list.length];
        return next ? this.setActiveSequence(next.id) : null;
    }

    prevSequence() {
        const list = this.listSequences();
        if (list.length <= 1) return this.getActiveSequence();
        const idx = list.findIndex(s => s.id === this._activeSequenceId);
        const prev = list[(idx - 1 + list.length) % list.length];
        return prev ? this.setActiveSequence(prev.id) : null;
    }

    setActiveSequence(sequenceId) {
        const id = String(sequenceId || "");
        const nextSeq = this._sequences.get(id);
        if (!nextSeq) return null;
        const prevId = this._activeSequenceId;
        if (prevId === id) return nextSeq;

        this._activeSequenceId = id;
        if (nextSeq.isolated && typeof STATE !== "undefined" && STATE) {
            STATE._activeTimelineCuts = nextSeq.cuts;
        }
        this._emitActiveSequenceSwitchEvents(nextSeq, prevId);
        return nextSeq;
    }

    removeSequence(sequenceId) {
        const id = String(sequenceId || "");
        const target = this._sequences.get(id);
        if (!target) return false;
        const nonGhostCount = Array.from(this._sequences.values()).filter(s => !s.isGhostClone()).length;
        if (!target.isGhostClone() && nonGhostCount <= 1) {
            return false; // Protege a última sequência principal editável
        }
        this._sequences.delete(id);
        // Reindexa tabOrder
        let idx = 0;
        for (const seq of this._sequences.values()) {
            seq.tabOrder = idx++;
        }
        if (typeof STATE !== "undefined" && STATE && typeof STATE.emit === "function") {
            STATE.emit("sequenceRemoved", { sequenceId: id, dbId: target.dbId, kind: target.kind });
        }
        if (this._activeSequenceId === id) {
            const fallback = Array.from(this._sequences.values()).find(s => !s.isGhostClone())
                || this._sequences.values().next().value;
            if (fallback) {
                this.setActiveSequence(fallback.id);
            }
        } else if (typeof STATE !== "undefined" && STATE && typeof STATE.emit === "function") {
            STATE.emit("sequencesListChanged", this.listSequences());
        }
        return true;
    }

    /**
     * Copia os clipes selecionados da sequência informada para o clipboard compartilhado entre abas.
     * Inclui pares A/V vinculados (link_id) e transições internas cujo par A/B esteja todo selecionado.
     */
    copyClips(sequenceId = this._activeSequenceId, { includeLinked = true, excludeLocked = false } = {}) {
        const seq = this.getSequence(sequenceId) || this.getActiveSequence();
        if (!seq) return { count: 0, clips: [] };
        const cuts = seq._getCuts() || [];
        const baseIds = new Set();
        if (seq.selectedClipIds && seq.selectedClipIds.size > 0) {
            for (const cid of seq.selectedClipIds) baseIds.add(String(cid));
        } else if (seq.selectedClipId) {
            baseIds.add(String(seq.selectedClipId));
        }
        if (baseIds.size === 0) return { count: 0, clips: [] };

        if (includeLinked) {
            const linkIds = new Set();
            for (const c of cuts) {
                if (baseIds.has(String(c.id)) && c.link_id) {
                    linkIds.add(String(c.link_id));
                }
            }
            for (const c of cuts) {
                if (c.link_id && linkIds.has(String(c.link_id))) {
                    baseIds.add(String(c.id));
                }
            }
        }

        // Recorte: só entra no clipboard o que o liftDelete realmente remove (pistas travadas ficam de fora).
        if (excludeLocked) {
            for (const c of cuts) {
                if (baseIds.has(String(c.id)) && seq.isTrackLocked(c.track)) baseIds.delete(String(c.id));
            }
        }

        const picked = cuts
            .filter(c => baseIds.has(String(c.id)))
            .sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));
        if (picked.length === 0) return { count: 0, clips: [] };

        const srcFps = Number(seq.fps) || 24;
        const minStart = Math.min(...picked.map(c => Number(c.timelineStartFrame) || 0));
        const trackKinds = {};
        for (const c of picked) {
            const tr = seq.getTrack ? seq.getTrack(c.track) : null;
            const prefix = String(c.track || "").charAt(0);
            // Tipos reais das pistas: "video" | "audio" | "text" (pistas T*).
            trackKinds[c.track] = (tr && tr.kind)
                || (prefix === "A" ? "audio" : (prefix === "T" ? "text" : "video"));
        }

        const copiedClips = picked.map(c => {
            const cloned = deepCloneSequenceValue(c, { ...c });
            const startF = Number(c.timelineStartFrame) || 0;
            const inF = Number(c.inFrame) || 0;
            const outF = Number(c.outFrame) || (inF + 1);
            return {
                clip: cloned,
                relStartFrame: startF - minStart,
                relStartSec: (startF - minStart) / srcFps,
                durationFrames: Math.max(1, outF - inF),
                durationSec: Math.max(1, outF - inF) / srcFps,
                trackKind: trackKinds[c.track] || "video",
            };
        });

        const copiedTransitions = (seq.transitions || [])
            .filter(t => t && baseIds.has(String(t.clipAId)) && baseIds.has(String(t.clipBId)))
            .map(t => ({
                transition: deepCloneSequenceValue(t, { ...t }),
                relCutFrame: (Number(t.cutFrame) || 0) - minStart,
                relCutSec: ((Number(t.cutFrame) || 0) - minStart) / srcFps,
            }));

        this._clipboard = {
            sourceSequenceId: seq.id,
            sourceSequenceName: seq.name,
            sourceFps: srcFps,
            copiedAt: Date.now(),
            items: copiedClips,
            transitions: copiedTransitions,
            // Ordem vertical das pistas na origem (topo -> base), usada para preservar camadas ao colar.
            sourceTrackOrder: (seq.tracks || []).map(t => t.id),
        };

        if (!seq.headless && typeof STATE !== "undefined" && STATE && typeof STATE.emit === "function") {
            STATE.emit("timelineClipboardChanged", {
                count: copiedClips.length,
                sourceSequenceId: seq.id,
            });
        }
        return { count: copiedClips.length, clips: copiedClips.map(item => item.clip) };
    }

    /**
     * Recorta os clipes selecionados (copia para o clipboard compartilhado e remove com liftDelete).
     */
    cutClips(sequenceId = this._activeSequenceId, options = {}) {
        const seq = this.getSequence(sequenceId) || this.getActiveSequence();
        if (!seq) return { count: 0, clips: [] };
        const res = this.copyClips(seq.id, { ...options, excludeLocked: true });
        if (res.count === 0) return res;
        if (typeof seq.liftDeleteSelectedClips === "function") {
            seq.liftDeleteSelectedClips();
        }
        return res;
    }

    /**
     * Cola os clipes do clipboard compartilhado na sequência alvo (na agulha ou em `targetFrame`),
     * convertendo FPS se necessário, preservando vínculos A/V e evitando sobreposição (Task 3.5).
     */
    pasteClips(sequenceId = this._activeSequenceId, { targetFrame = null } = {}) {
        const seq = this.getSequence(sequenceId) || this.getActiveSequence();
        if (!seq || !this._clipboard || !Array.isArray(this._clipboard.items) || this._clipboard.items.length === 0) {
            return [];
        }

        const cb = this._clipboard;
        const targetFps = Number(seq.fps) || 24;
        const srcFps = Number(cb.sourceFps) || targetFps;
        const sameFps = Math.abs(targetFps - srcFps) < 1e-6;
        const anchorFrame = (targetFrame !== null && targetFrame !== undefined && Number.isFinite(Number(targetFrame)))
            ? Math.max(0, Math.round(Number(targetFrame)))
            : Math.max(0, Math.round(Number(seq.playheadFrame) || 0));

        const stamp = `${Date.now().toString(36)}_${Math.floor(Math.random() * 10000)}`;
        const idMap = new Map();
        const linkMap = new Map();
        const normKind = (k) => (k === "title" ? "text" : (k || "video"));

        // Mapeia cada pista de ORIGEM distinta para uma pista de DESTINO distinta (nunca duas para a mesma),
        // preservando a ordem vertical entre as pistas do mesmo tipo.
        const planTrackMap = () => {
            const result = new Map(); // origTrackId -> destTrackId | null
            const kindOfSrc = new Map();
            for (const item of cb.items) {
                if (!kindOfSrc.has(item.clip.track)) kindOfSrc.set(item.clip.track, normKind(item.trackKind));
            }
            const srcOrder = Array.isArray(cb.sourceTrackOrder) ? cb.sourceTrackOrder : [];
            const srcIdx = (id) => { const i = srcOrder.indexOf(id); return i < 0 ? Number.MAX_SAFE_INTEGER : i; };
            const destIdx = (id) => (seq.tracks || []).findIndex(t => t && t.id === id);
            const claimed = new Set();
            const usable = (t, kind) => t && t.kind === kind && !seq.isTrackLocked(t.id) && !claimed.has(t.id);

            for (const kind of ["video", "audio", "text"]) {
                // Origens do tipo, do topo para a base.
                const srcTracks = Array.from(kindOfSrc.keys())
                    .filter(id => kindOfSrc.get(id) === kind)
                    .sort((a, b) => srcIdx(a) - srcIdx(b));
                if (srcTracks.length === 0) continue;

                // 1) Pista exata (mesmo id) quando existe, está destravada e do mesmo tipo.
                for (const sid of srcTracks) {
                    const exact = seq.getTrack ? seq.getTrack(sid) : null;
                    if (usable(exact, kind)) {
                        result.set(sid, exact.id);
                        claimed.add(exact.id);
                    }
                }
                // 2) Demais: próxima pista destravada livre do mesmo tipo respeitando a ordem vertical.
                const toCreate = [];
                srcTracks.forEach((sid, i) => {
                    if (result.has(sid)) return;
                    let lo = -1, hi = Number.MAX_SAFE_INTEGER;
                    for (let j = 0; j < srcTracks.length; j++) {
                        const other = result.get(srcTracks[j]);
                        if (!other) continue;
                        if (j < i) lo = Math.max(lo, destIdx(other));
                        else if (j > i) hi = Math.min(hi, destIdx(other));
                    }
                    const cand = (seq.tracks || []).find(t => usable(t, kind) && destIdx(t.id) > lo && destIdx(t.id) < hi);
                    if (cand) {
                        result.set(sid, cand.id);
                        claimed.add(cand.id);
                    } else {
                        toCreate.push(sid);
                    }
                });
                // 3) Sem candidata: cria pista. addVideoTrack insere no topo, então cria da base para o topo.
                if (kind === "video") toCreate.reverse();
                for (const sid of toCreate) {
                    let created = null;
                    if (kind === "video" && typeof seq.addVideoTrack === "function") created = seq.addVideoTrack();
                    else if (kind === "audio" && typeof seq.addAudioTrack === "function") created = seq.addAudioTrack();
                    else if (kind === "text" && typeof seq.addTextTrack === "function") created = seq.addTextTrack();
                    if (created) {
                        result.set(sid, created.id);
                        claimed.add(created.id);
                    } else {
                        result.set(sid, null);
                    }
                }
            }
            return result;
        };

        let pasted = [];
        seq.history.record(() => {
            const existingCuts = seq._getCuts() || [];
            const staged = [];
            const trackPlan = planTrackMap();

            // Vínculos A/V cujo parceiro não veio junto no clipboard (ex.: recorte com parceiro travado) são desfeitos.
            const linkCounts = new Map();
            for (const item of cb.items) {
                if (item.clip.link_id) {
                    const k = String(item.clip.link_id);
                    linkCounts.set(k, (linkCounts.get(k) || 0) + 1);
                }
            }

            cb.items.forEach((item, idx) => {
                const orig = item.clip;
                const destTrack = trackPlan.get(orig.track);
                if (!destTrack) return;

                const nextClip = deepCloneSequenceValue(orig, { ...orig });
                const newId = `clip_paste_${stamp}_${idx}`;
                idMap.set(String(orig.id), newId);
                nextClip.id = newId;
                nextClip.track = destTrack;

                if (orig.link_id) {
                    const origLink = String(orig.link_id);
                    if ((linkCounts.get(origLink) || 0) < 2) {
                        nextClip.link_id = null;
                    } else {
                        if (!linkMap.has(origLink)) {
                            linkMap.set(origLink, `link_paste_${stamp}_${linkMap.size}`);
                        }
                        nextClip.link_id = linkMap.get(origLink);
                    }
                }

                // Cross-FPS: início e fim são arredondados separadamente, de modo que clipes contíguos
                // na origem continuem exatamente contíguos (sem 1 quadro de sobreposição).
                const relFrames = sameFps
                    ? Math.round(item.relStartFrame)
                    : Math.round(item.relStartSec * targetFps);
                const durFrames = sameFps
                    ? Math.max(1, Math.round(item.durationFrames))
                    : Math.max(1, Math.round((item.relStartSec + item.durationSec) * targetFps) - relFrames);

                if (sameFps) {
                    const inF = Number.isFinite(Number(orig.inFrame))
                        ? Math.round(Number(orig.inFrame))
                        : Math.round((Number(orig.in) || 0) * targetFps);
                    nextClip.inFrame = inF;
                    nextClip.outFrame = inF + durFrames;
                } else {
                    const inSec = Number(orig.in) || 0;
                    const inF = Math.round(inSec * targetFps);
                    nextClip.inFrame = inF;
                    nextClip.outFrame = inF + durFrames;
                    nextClip.in = inSec;
                    const speed = Number(orig.speed);
                    if (Number.isFinite(speed) && speed > 0 && Math.abs(speed - 1) > 1e-9) {
                        nextClip.out = inSec + (durFrames / targetFps) * speed;
                    } else {
                        nextClip.out = inSec + (durFrames / targetFps);
                    }
                }

                staged.push({
                    origId: String(orig.id),
                    clip: nextClip,
                    baseStart: anchorFrame + relFrames,
                    dur: durFrames,
                });
            });

            if (staged.length === 0) return;

            // Remapeia transitionId dos efeitos de crossfade: transição copiada (com os DOIS clipes colados)
            // ganha id novo; efeitos cujo par não veio junto (metade órfã) são removidos.
            const stagedByOrig = new Map(staged.map(st => [st.origId, st]));
            const trPlan = new Map(); // id antigo -> { newId, halfA, halfB, trItem, tIdx }
            (cb.transitions || []).forEach((trItem, tIdx) => {
                const t = trItem && trItem.transition;
                if (!t || !t.id) return;
                const stA = stagedByOrig.get(String(t.clipAId));
                const stB = stagedByOrig.get(String(t.clipBId));
                if (!stA || !stB) return;
                let halfA = Math.round(Number(t.halfAFrames));
                let halfB = Math.round(Number(t.halfBFrames));
                if (!Number.isFinite(halfA) || halfA < 1 || !Number.isFinite(halfB) || halfB < 1) {
                    const total = Math.max(2, Math.round(Number(t.durationFrames) || (Number(t.duration_s) || 0) * srcFps) || 2);
                    halfA = Math.floor(total / 2);
                    halfB = total - halfA;
                }
                if (!sameFps) {
                    halfA = Math.max(1, Math.round(halfA / srcFps * targetFps));
                    halfB = Math.max(1, Math.round(halfB / srcFps * targetFps));
                }
                // Clamp de segurança: meia-janela nunca excede a duração de cada clipe (rule NLE 1.4).
                halfA = Math.max(1, Math.min(halfA, stA.dur, stB.dur));
                halfB = Math.max(1, Math.min(halfB, stA.dur, stB.dur));
                trPlan.set(String(t.id), { newId: `tr_paste_${stamp}_${tIdx}`, halfA, halfB, trItem, tIdx });
            });
            for (const st of staged) {
                if (!Array.isArray(st.clip.effects)) continue;
                st.clip.effects = st.clip.effects.filter(e => {
                    if (!e || e.transitionId === undefined || e.transitionId === null) return true;
                    const plan = trPlan.get(String(e.transitionId));
                    if (!plan) return false; // metade órfã
                    const t = plan.trItem.transition;
                    const isA = st.origId === String(t.clipAId) && e.side === "out";
                    const isB = st.origId === String(t.clipBId) && e.side === "in";
                    if (!isA && !isB) return false; // lado incoerente com a transição
                    e.transitionId = plan.newId;
                    if (!sameFps) e.duration_s = (isA ? plan.halfA : plan.halfB) / targetFps;
                    return true;
                });
            }

            // Encontra o menor deslocamento >= 0 que elimina qualquer colisão nas pistas de destino
            // preservando integralmente os offsets relativos e o sync A/V do grupo colado.
            let groupShift = 0;
            for (let guard = 0; guard < 128; guard++) {
                let neededShift = groupShift;
                for (const st of staged) {
                    const s = st.baseStart + groupShift;
                    const e = s + st.dur;
                    for (const ex of existingCuts) {
                        if (!ex || ex.track !== st.clip.track) continue;
                        const exS = Number(ex.timelineStartFrame) || 0;
                        const exE = exS + Math.max(1, (Number(ex.outFrame) || 0) - (Number(ex.inFrame) || 0));
                        if (s < exE && e > exS) {
                            neededShift = Math.max(neededShift, exE - st.baseStart);
                        }
                    }
                }
                if (neededShift === groupShift) break;
                groupShift = neededShift;
            }

            const newCuts = staged.map(st => {
                const startF = Math.max(0, st.baseStart + groupShift);
                st.clip.timelineStartFrame = startF;
                st.clip.timeline_start = startF / targetFps;
                return st.clip;
            });

            const mergedCuts = [...existingCuts, ...newCuts];
            seq._setCuts(mergedCuts, { skipValidateTransitions: true });

            // Remapeia transições internas copiadas
            if (Array.isArray(cb.transitions) && cb.transitions.length > 0) {
                const remappedTr = [];
                cb.transitions.forEach((trItem, tIdx) => {
                    const tr = deepCloneSequenceValue(trItem.transition, { ...trItem.transition });
                    const plan = trPlan.get(String(tr.id));
                    const newA = idMap.get(String(tr.clipAId));
                    const newB = idMap.get(String(tr.clipBId));
                    if (!plan || !newA || !newB) return;
                    const clipA = (seq._getCuts() || []).find(c => String(c.id) === String(newA));
                    if (!clipA) return;
                    const relCut = sameFps
                        ? Math.round(trItem.relCutFrame)
                        : Math.round(trItem.relCutSec * targetFps);
                    tr.id = plan.newId;
                    tr.clipAId = newA;
                    tr.clipBId = newB;
                    tr.track = clipA.track;
                    tr.cutFrame = Math.max(0, anchorFrame + relCut + groupShift);
                    if (!sameFps) {
                        tr.halfAFrames = plan.halfA;
                        tr.halfBFrames = plan.halfB;
                        tr.durationFrames = plan.halfA + plan.halfB;
                        tr.duration_s = tr.durationFrames / targetFps;
                    }
                    remappedTr.push(tr);
                });
                if (remappedTr.length > 0) {
                    seq.transitions = [...(seq.transitions || []), ...remappedTr];
                    seq._emit("timelineTransitionsChanged", seq.transitions);
                }
            }

            const pastedIds = newCuts.map(c => c.id);
            if (typeof seq.selectClips === "function") {
                seq.selectClips(pastedIds);
            } else {
                seq.selectedClipId = pastedIds[0] || null;
                seq.selectedClipIds = new Set(pastedIds);
            }
            pasted = newCuts;
        });

        if (pasted.length > 0 && seq._isActiveSequence() && typeof window !== "undefined" && window.timelineInteraction?.ensureFrameVisible) {
            window.timelineInteraction.ensureFrameVisible(pasted[0].timelineStartFrame || 0);
        }
        return pasted;
    }

    applyAtomicTurn(sequenceId, mutatorFn, meta = {}) {
        const seq = this.getSequence(sequenceId) || this.getActiveSequence();
        if (!seq || typeof mutatorFn !== "function") return null;
        let result = null;
        seq.history.record(() => {
            result = mutatorFn(seq, meta);
        });
        return { sequence: seq, revision: seq.revision, result };
    }

    resetToSingleSequence(options = {}) {
        const opts = (options && typeof options === "object") ? options : {};
        const prevIds = Array.from(this._sequences.keys());
        const canBindGlobal = typeof STATE !== "undefined" && STATE && typeof STATE.registerActiveSequenceProvider === "function";
        this._sequences.clear();
        if (prevIds.length > 0 && typeof STATE !== "undefined" && STATE && typeof STATE.emit === "function") {
            STATE.emit("sequencesReset", { removedIds: prevIds });
        }
        const fresh = new TimelineSequenceState({
            id: opts.id || "seq_default",
            name: opts.name || "Sequência Principal",
            kind: opts.kind || "edit",
            dbId: opts.dbId !== undefined ? opts.dbId : null,
            tabOrder: 0,
            isolated: opts.isolated !== undefined ? Boolean(opts.isolated) : canBindGlobal,
            headless: Boolean(opts.headless)
        });
        this._sequences.set(fresh.id, fresh);
        this._activeSequenceId = fresh.id;
        if (fresh.isolated && typeof STATE !== "undefined" && STATE) {
            STATE._activeTimelineCuts = fresh.cuts;
        }
        this._emitActiveSequenceSwitchEvents(fresh, null);
        return fresh;
    }

    _emitActiveSequenceSwitchEvents(seq, previousSequenceId) {
        if (!seq || seq.headless || typeof STATE === "undefined" || !STATE || typeof STATE.emit !== "function") {
            return;
        }
        this._isSwitchingSequence = true;
        try {
            STATE.emit("activeSequenceChanged", {
                sequenceId: seq.id,
                dbId: seq.dbId,
                previousSequenceId,
                kind: seq.kind,
                name: seq.name,
                baseSequenceId: seq.baseSequenceId,
                parentTimelineDbId: seq.parentTimelineDbId
            });
            STATE.emit("sequencesListChanged", this.listSequences());
            STATE.emit("timelineTracksChanged", seq.tracks);
            STATE.emit("timelineFpsChanged", seq.fps);
            STATE.emit("timelinePropertiesChanged", { width: seq.width, height: seq.height, fps: seq.fps });
            STATE.emit("timelineCutsUpdated", seq.cuts);
            STATE.emit("timelineMarkersChanged", seq.markers);
            STATE.emit("timelineTransitionsChanged", seq.transitions);
            STATE.emit("timelineGhostUpdated", seq.ghostTrack);
            STATE.emit("timelineInOutChanged", { inFrame: seq.inFrame, outFrame: seq.outFrame });
            STATE.emit("timelinePlayheadChanged", seq.playheadFrame);
            STATE.emit("timelineZoomChanged", seq.zoom);
            STATE.emit("timelineScrollChanged", seq.scrollLeftFrame);
            STATE.emit("timelineVScrollChanged", seq.scrollTop);
            STATE.emit("timelineToolChanged", seq.activeTool);
            STATE.emit("timelineSelectionChanged", seq.selectedClipId);
            STATE.emit("timelineHistoryChanged", {
                canUndo: Boolean(seq.history && seq.history.undoStack.length > 0),
                canRedo: Boolean(seq.history && seq.history.redoStack.length > 0)
            });
            STATE.emit("timelineRestored");
        } finally {
            this._isSwitchingSequence = false;
        }
    }
}

export const SEQUENCE_MANAGER = new TimelineSequenceManager();

function createActiveFacadeProxy(resolveTarget, specialProps = {}) {
    return new Proxy({}, {
        get(_, prop) {
            if (Object.prototype.hasOwnProperty.call(specialProps, prop)) {
                return specialProps[prop];
            }
            const target = resolveTarget();
            if (prop === "__target") return target;
            if (!target) return undefined;
            const val = Reflect.get(target, prop, target);
            if (typeof val === "function") {
                if (prop === "computeAdjustmentFadeFactor" || prop === "computeClipFadeFactor") {
                    return val;
                }
                return val.bind(target);
            }
            return val;
        },
        set(_, prop, value) {
            const target = resolveTarget();
            if (!target) return false;
            return Reflect.set(target, prop, value, target);
        },
        has(_, prop) {
            if (Object.prototype.hasOwnProperty.call(specialProps, prop)) return true;
            const target = resolveTarget();
            return target ? Reflect.has(target, prop) : false;
        },
        deleteProperty(_, prop) {
            const target = resolveTarget();
            return target ? Reflect.deleteProperty(target, prop) : false;
        },
        ownKeys() {
            const target = resolveTarget();
            return target ? Reflect.ownKeys(target) : [];
        },
        getOwnPropertyDescriptor(_, prop) {
            if (Object.prototype.hasOwnProperty.call(specialProps, prop)) {
                return { enumerable: true, configurable: true, writable: true, value: specialProps[prop] };
            }
            const target = resolveTarget();
            if (!target) return undefined;
            const desc = Reflect.getOwnPropertyDescriptor(target, prop);
            if (!desc) return undefined;
            return { ...desc, configurable: true };
        },
        getPrototypeOf() {
            const target = resolveTarget();
            return target ? Reflect.getPrototypeOf(target) : Object.prototype;
        }
    });
}

export const TIMELINE_STATE = createActiveFacadeProxy(
    () => SEQUENCE_MANAGER.getActiveSequence(),
    {
        __isTimelineFacade: true,
        computeAdjustmentFadeFactor,
        computeClipFadeFactor
    }
);

export const TIMELINE_HISTORY = createActiveFacadeProxy(
    () => {
        const seq = SEQUENCE_MANAGER.getActiveSequence();
        return seq ? seq.history : null;
    },
    { __isHistoryFacade: true }
);

if (typeof window !== "undefined") {
    window.SEQUENCE_MANAGER = SEQUENCE_MANAGER;
    window.TIMELINE_STATE = TIMELINE_STATE;
    window.TIMELINE_HISTORY = TIMELINE_HISTORY;
    window.computeAdjustmentFadeFactor = computeAdjustmentFadeFactor;
    window.computeClipFadeFactor = computeClipFadeFactor;
}

if (typeof STATE !== "undefined" && STATE && typeof STATE.on === "function") {
    // Sincroniza rotação de mídia com clipes existentes na timeline e estado global
    STATE.on("mediaRotated", ({ mediaType, mediaId, rotation }) => {
        const rotNorm = ((Math.round(Number(rotation) || 0) % 360) + 360) % 360;
        if (mediaType === "video") {
            const v = (STATE.allVideos || []).find(it => String(it.id) === String(mediaId));
            if (v) v.rotation = rotNorm;
            if (STATE.activeVideo && String(STATE.activeVideo.id) === String(mediaId)) {
                STATE.activeVideo.rotation = rotNorm;
            }
        } else if (mediaType === "photo") {
            const p = (STATE.allPhotos || []).find(it => String(it.id) === String(mediaId));
            if (p) p.rotation = rotNorm;
            if (STATE.activePhoto && String(STATE.activePhoto.id) === String(mediaId)) {
                STATE.activePhoto.rotation = rotNorm;
            }
        }

        let changed = false;
        (STATE.activeTimelineCuts || []).forEach(cut => {
            if (TIMELINE_STATE.isTrackLocked(cut.track)) return;
            const matches = (mediaType === "video" && String(cut.video_id) === String(mediaId)) ||
                            (mediaType === "photo" && String(cut.photo_id) === String(mediaId));
            if (matches) {
                cut.rotation = rotation;
                if (!cut.effects) cut.effects = [];
                let tf = cut.effects.find(e => e.type === "transform");
                if (tf) {
                    tf.rotation = rotation;
                } else if (rotation !== 0) {
                    cut.effects.push({ type: "transform", rotation: rotation, scale: 1, x: 0, y: 0 });
                }
                changed = true;
            }
        });
        if (changed) {
            STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
            if (typeof window !== "undefined") {
                if (typeof window.player?.updateProgramView === "function") {
                    window.player.updateProgramView();
                } else if (typeof window.player?.syncVideoToPlayhead === "function") {
                    window.player.syncVideoToPlayhead();
                }
            }
        }
    });

    // Valida e limpa transições automaticamente quando os clipes mudam na timeline
    STATE.on("timelineCutsUpdated", () => {
        if (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER && SEQUENCE_MANAGER.isSwitchingSequence) {
            return;
        }
        if (typeof TIMELINE_HISTORY !== "undefined" && TIMELINE_HISTORY && TIMELINE_HISTORY.isRestoring) {
            return;
        }
        if (typeof TIMELINE_STATE !== "undefined" && typeof TIMELINE_STATE.validateTransitions === "function") {
            TIMELINE_STATE.validateTransitions();
        }
    });
}
