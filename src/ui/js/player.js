// Gerenciador do Player de Vídeo Duplo (Source/Program), atalhos JKL e workspaces multi-monitores.
import { STATE } from "./state.js";
import { CapIAuAPI } from "./api.js";
import { FaceManager } from "./faces.js";
import { TIMELINE_STATE, TIMELINE_HISTORY, evaluateFadeCurve, computeAdjustmentFadeFactor, computeClipFadeFactor, formatRulerTimecode, computeSafeMarginsGeometry, SAFE_MARGINS_ASPECT_PRESETS, SAFE_MARGINS_ASPECT_ORDER, DEFAULT_SAFE_MARGINS_CONFIG } from "./timelineState.js";
export { computeSafeMarginsGeometry, SAFE_MARGINS_ASPECT_PRESETS, SAFE_MARGINS_ASPECT_ORDER, DEFAULT_SAFE_MARGINS_CONFIG };
import { getActiveElement } from "./workspaceManager.js";
import { PlayerTextOverlayManager } from "./playerTextOverlay.js";
import { KEYMAP_SERVICE } from "./keymapService.js";
import { themeColor } from "./themeTokens.js";
import { RENDER_CACHE_MANAGER } from "./renderCache.js";
import { CADEIA_AUDIO_VERSAO, LIMITES as AUDIO_CADEIA_LIMITES, normalizarCadeiaAoVivo, nivelVolumeClipe, carregarLimitador, criarLimitador, ligarSaidaMedidor, precisaGate, topologiaCadeia, criarNosCadeia, criarGate, encerrarGate, carregarGate, desconectarNosCadeia, aplicarParametros, ligarCadeia, criarBarramentoMedidor, lerNiveisMedidor, dbParaPercentualMedidor } from "./audioCadeia.js";
import { amostrarClipVolume } from "./automacaoFaixa.js";

// Foco global do teclado para players: "source" ou "program"
window.activeFocusedPlayer = "source";

const AUDIO_METER_DEFAULT_WIDTH = 26;
const AUDIO_METER_MIN_WIDTH = 18;
const AUDIO_METER_MAX_WIDTH = 96;
const AUDIO_METER_SCALE_THRESHOLD = 42;
const AUDIO_METER_COLLAPSE_DRAG_THRESHOLD = 12;
const AUDIO_METER_RESIZER_WIDTH = 4;
const AUDIO_METER_WIDTH_STORAGE_KEY = "capiau_audio_meter_width_v1";
const AUDIO_METER_COLLAPSED_STORAGE_KEY = "capiau_audio_meter_collapsed_v1";

export function formatTimecode(secs, fps = null) {
    if (isNaN(secs) || secs === null || secs < 0) return "00:00:00:00";
    const currentFps = Number(fps || TIMELINE_STATE?.fps) > 0 ? Number(fps || TIMELINE_STATE?.fps) : 24;
    const fpsBase = Math.max(1, Math.round(currentFps));
    const totalIntFrames = Math.max(0, Math.round(Number(secs) * currentFps));
    const totalSeconds = Math.floor(totalIntFrames / fpsBase);
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    const f = totalIntFrames % fpsBase;

    const pad = (n) => String(Math.floor(Math.abs(Number(n) || 0))).padStart(2, '0');
    return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(f)}`;
}

/**
 * Troca o texto só quando muda. Regravar o mesmo texto ainda substitui o nó e obriga o
 * navegador a reavaliar estilo/layout da página inteira — a cada quadro, nos contadores.
 */
function setTextIfChanged(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
}

/**
 * Interpolação Matemática dos 3 subtipos de transição de vídeo:
 * - video_cross_dissolve: dissolvência cruzada linear (sem escurecimento/dip para preto)
 * - video_dip_black: mergulho no preto (ponto nulo em t=0.5)
 * - video_dip_white: flash branco com overlay puro (#program-player-dip-white-overlay)
 *
 * @param {number} t - Progresso normalizado de 0.0 a 1.0 na janela da transição.
 * @param {string} [type="video_cross_dissolve"] - Tipo canônico da transição.
 * @returns {{ opacityA: number, opacityB: number, overlayWhite: number }}
 */
export function evaluateVideoTransitionOpacities(t, type = "video_cross_dissolve") {
    const clampedT = Math.max(0.0, Math.min(1.0, Number(t) || 0));
    if (type === "video_cross_dissolve" || type === "cross_dissolve") {
        return {
            opacityA: 1.0 - clampedT,
            opacityB: clampedT,
            overlayWhite: 0.0
        };
    } else if (type === "video_dip_black") {
        if (clampedT <= 0.5) {
            return {
                opacityA: 1.0 - (2.0 * clampedT),
                opacityB: 0.0,
                overlayWhite: 0.0
            };
        } else {
            return {
                opacityA: 0.0,
                opacityB: 2.0 * (clampedT - 0.5),
                overlayWhite: 0.0
            };
        }
    } else if (type === "video_dip_white") {
        const whiteOpacity = 1.0 - 2.0 * Math.abs(clampedT - 0.5);
        return {
            opacityA: clampedT <= 0.5 ? 1.0 : 0.0,
            opacityB: clampedT > 0.5 ? 1.0 : 0.0,
            overlayWhite: whiteOpacity
        };
    }
    return { opacityA: 1.0, opacityB: 0.0, overlayWhite: 0.0 };
}

/**
 * Calcula o retângulo do conteúdo visível (content rect) dentro do viewport do Program
 * para o modo de enquadramento (`fit` ou `fill`) e rotação, em pixels e em % do contêiner.
 */
export function computeContentRect({
    mediaAspect = 16 / 9,
    fitMode = "fit",
    rotation = 0,
    viewportWidth = 1920,
    viewportHeight = 1080
} = {}) {
    const pW = (typeof viewportWidth === "number" && Number.isFinite(viewportWidth) && viewportWidth > 0) ? viewportWidth : 1920;
    const pH = (typeof viewportHeight === "number" && Number.isFinite(viewportHeight) && viewportHeight > 0) ? viewportHeight : 1080;
    const safeAspect = (typeof mediaAspect === "number" && Number.isFinite(mediaAspect) && mediaAspect > 0) ? mediaAspect : (pW / pH);
    const rotNorm = ((Math.round(Number(rotation) || 0) % 360) + 360) % 360;
    const effAspect = (rotNorm === 90 || rotNorm === 270) ? (1 / safeAspect) : safeAspect;
    let fracW = 1;
    let fracH = 1;
    if (fitMode !== "fill" && pW > 0 && pH > 0 && effAspect > 0) {
        const frameAspect = pW / pH;
        if (effAspect < frameAspect) {
            fracW = effAspect / frameAspect;
        } else {
            fracH = frameAspect / effAspect;
        }
    }
    const sideways = (rotNorm === 90 || rotNorm === 270);
    const elWPct = ((sideways ? fracH * pH : fracW * pW) / pW) * 100;
    const elHPct = ((sideways ? fracW * pW : fracH * pH) / pH) * 100;
    const w = fracW * pW;
    const h = fracH * pH;
    return {
        x: (pW - w) / 2,
        y: (pH - h) / 2,
        w,
        h,
        fracW,
        fracH,
        sideways,
        rotNorm,
        mediaAspect: safeAspect,
        effAspect,
        elWPct,
        elHPct,
        boxWPct: elWPct,
        boxHPct: elHPct
    };
}

/**
 * Normaliza e aplica trava defensiva par-a-par para crop inset em CSS (`[0, 90]`, soma <= 90).
 */
export function normalizeCropInset(cropEffect) {
    if (!cropEffect || cropEffect.disabled) {
        return { top: 0, right: 0, bottom: 0, left: 0 };
    }
    const clamp90 = (v) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(0, Math.min(90, n)) : 0;
    };
    const top = clamp90(cropEffect.top);
    const rightRaw = clamp90(cropEffect.right);
    const bottomRaw = clamp90(cropEffect.bottom);
    const left = clamp90(cropEffect.left);
    const right = (left + rightRaw > 90) ? Math.max(0, 90 - left) : rightRaw;
    const bottom = (top + bottomRaw > 90) ? Math.max(0, 90 - top) : bottomRaw;
    return { top, right, bottom, left };
}

if (typeof window !== "undefined") {
    window.evaluateVideoTransitionOpacities = evaluateVideoTransitionOpacities;
}

/**
 * Converte array de efeitos visuais cumulativos em string CSS backdrop-filter (Task 17 — Adjustment Layer).
 */
export function buildCssBackdropFilter(effects) {
    if (!Array.isArray(effects) || effects.length === 0) return "none";
    const parts = [];
    effects.forEach(eff => {
        if (!eff || eff.disabled) return;
        if (eff.type === "color") {
            if (typeof eff.brightness === "number" && eff.brightness !== 0) {
                parts.push(`brightness(${((eff.brightness + 100) / 100).toFixed(2)})`);
            }
            if (typeof eff.contrast === "number" && eff.contrast !== 0) {
                parts.push(`contrast(${((eff.contrast + 100) / 100).toFixed(2)})`);
            }
            if (typeof eff.saturation === "number" && eff.saturation !== 100) {
                parts.push(`saturate(${(eff.saturation / 100).toFixed(2)})`);
            }
            if (typeof eff.hue === "number" && eff.hue !== 0) {
                parts.push(`hue-rotate(${eff.hue}deg)`);
            }
            if (typeof eff.sepia === "number" && eff.sepia > 0) {
                parts.push(`sepia(${(eff.sepia / 100).toFixed(2)})`);
            }
            if (typeof eff.grayscale === "number" && eff.grayscale > 0) {
                parts.push(`grayscale(${(eff.grayscale / 100).toFixed(2)})`);
            }
            if (typeof eff.blur === "number" && eff.blur > 0) {
                parts.push(`blur(${eff.blur}px)`);
            }
        }
    });
    return parts.length > 0 ? parts.join(" ") : "none";
}

if (typeof window !== "undefined") {
    window.buildCssBackdropFilter = buildCssBackdropFilter;
}

/**
 * Converte coordenadas de bounding box no padrão canônico Gemini [ymin, xmin, ymax, xmax] (escala 0-1000)
 * para pixels absolutos e percentuais CSS baseados nas dimensões do contêiner.
 * Também oferece retrocompatibilidade transparente com caixas legadas [x, y, w, h] (0.0-1.0).
 *
 * @param {Array<number>} box - Coordenadas [ymin, xmin, ymax, xmax] ou [x, y, w, h].
 * @param {number} [img_w=1000] - Largura do contêiner em pixels.
 * @param {number} [img_h=1000] - Altura do contêiner em pixels.
 * @param {boolean} [isLegacyXywh=false] - Força interpretação como [x, y, w, h].
 * @returns {{ top: number, left: number, width: number, height: number, leftPct: number, topPct: number, widthPct: number, heightPct: number, ymin: number, xmin: number, ymax: number, xmax: number }}
 */
export function canonical_to_pixel_box(box, img_w = 1000, img_h = 1000, isLegacyXywh = false) {
    if (!box || !Array.isArray(box) || box.length !== 4) {
        return {
            top: 0, left: 0, width: 0, height: 0,
            leftPct: 0, topPct: 0, widthPct: 0, heightPct: 0,
            ymin: 0, xmin: 0, ymax: 0, xmax: 0
        };
    }

    const w = Math.max(1, Number(img_w) || 1000);
    const h = Math.max(1, Number(img_h) || 1000);

    let ymin, xmin, ymax, xmax;

    if (isLegacyXywh) {
        // [x, y, w, h] (top-left)
        const [lx, ly, lw, lh] = box.map(v => Number(v) || 0);
        const factor = (Math.max(lx, ly, lw, lh) <= 1.0) ? 1000 : 1;
        xmin = lx * factor;
        ymin = ly * factor;
        xmax = (lx + lw) * factor;
        ymax = (ly + lh) * factor;
    } else {
        // Gemini canonical [ymin, xmin, ymax, xmax]
        const vals = box.map(v => Number(v) || 0);
        const maxVal = Math.max(...vals);
        const factor = (maxVal <= 1.0 && maxVal > 0) ? 1000 : 1;
        ymin = vals[0] * factor;
        xmin = vals[1] * factor;
        ymax = vals[2] * factor;
        xmax = vals[3] * factor;
    }

    // Inverter se invertido acidentalmente
    if (ymin > ymax) [ymin, ymax] = [ymax, ymin];
    if (xmin > xmax) [xmin, xmax] = [xmax, xmin];

    const yminClamped = Math.max(0, Math.min(1000, Math.round(ymin)));
    const xminClamped = Math.max(0, Math.min(1000, Math.round(xmin)));
    const ymaxClamped = Math.max(yminClamped, Math.min(1000, Math.round(ymax)));
    const xmaxClamped = Math.max(xminClamped, Math.min(1000, Math.round(xmax)));

    const left = Math.round((xminClamped / 1000) * w);
    const top = Math.round((yminClamped / 1000) * h);
    const width = Math.round(((xmaxClamped - xminClamped) / 1000) * w);
    const height = Math.round(((ymaxClamped - yminClamped) / 1000) * h);

    const leftPct = parseFloat(((xminClamped / 1000) * 100).toFixed(2));
    const topPct = parseFloat(((yminClamped / 1000) * 100).toFixed(2));
    const widthPct = parseFloat((((xmaxClamped - xminClamped) / 1000) * 100).toFixed(2));
    const heightPct = parseFloat((((ymaxClamped - yminClamped) / 1000) * 100).toFixed(2));

    return {
        top,
        left,
        width,
        height,
        leftPct,
        topPct,
        widthPct,
        heightPct,
        ymin: yminClamped,
        xmin: xminClamped,
        ymax: ymaxClamped,
        xmax: xmaxClamped
    };
}

/**
 * Analisa uma string de entrada para navegação por timecode (absoluta ou relativa).
 *
 * Suporta:
 *  - Relativo por frames: "+50", "-24", "+48", "+50f", "-10frames"
 *  - Relativo por segundos: "+2s", "-1.5s", "+0.5s", "-10sec"
 *  - Relativo com notação de pontos NLE: "+1." (+1s), "+10." (+10s), "+1.." (+1min), "-2." (-2s)
 *  - Relativo com timecode SMPTE: "+00:00:02:00", "+01:00", "-00:00:05:00"
 *  - Absoluto SMPTE: "00:01:23:12", "01:23:12", "01:23"
 *  - Absoluto por segundos: "83s", "1.5s", "90sec"
 *  - Absoluto por frames: "150f", "2400frames"
 *  - Absoluto por notação de pontos NLE: "1." (1s), "10." (10s), "1.." (1min), "1..." (1h)
 *  - Shorthand numérico puro NLE:
 *      - <= 2 dígitos: "50" -> frame 50
 *      - > 2 dígitos com FF < fps: "12312" -> 01:23:12, "1200" -> 12:00, "100" -> 01:00
 *      - > 2 dígitos com FF >= fps: "150" (com fps=24, 50 >= 24) -> frame 150
 *
 * @param {string} inputStr - String digitada pelo usuário.
 * @param {number} [currentFrame=0] - Posição atual da agulha em frames.
 * @param {number} [fps=24] - Taxa de quadros por segundo.
 * @param {number|null} [maxFrames=null] - Limite máximo opcional de frames.
 * @returns {{ targetFrame: number, deltaFrames: number, isRelative: boolean, valid: boolean, error?: string, formattedTimecode: string }}
 */
export function parseTimecodeNavigation(inputStr, currentFrame = 0, fps = 24, maxFrames = null) {
    const fpsVal = Number(fps) > 0 ? Number(fps) : 24;
    const fpsBase = Math.max(1, Math.round(fpsVal));
    const curF = Math.max(0, Math.round(Number(currentFrame) || 0));

    if (typeof inputStr !== "string") {
        return { targetFrame: curF, deltaFrames: 0, isRelative: false, valid: false, error: "Entrada inválida", formattedTimecode: formatTimecode(curF / fpsVal, fpsVal) };
    }

    const raw = inputStr.trim();
    if (!raw) {
        return { targetFrame: curF, deltaFrames: 0, isRelative: false, valid: false, error: "Entrada vazia", formattedTimecode: formatTimecode(curF / fpsVal, fpsVal) };
    }

    let isRelative = false;
    let sign = 1;
    let valStr = raw;

    if (raw.startsWith("+") || raw.startsWith("-")) {
        isRelative = true;
        sign = raw.startsWith("-") ? -1 : 1;
        valStr = raw.slice(1).trim();
    }

    if (!valStr) {
        return { targetFrame: curF, deltaFrames: 0, isRelative, valid: false, error: "Valor ausente após sinal", formattedTimecode: formatTimecode(curF / fpsVal, fpsVal) };
    }

    let frameEquivalent = 0;
    let parsed = false;
    const valLower = valStr.toLowerCase();

    // 1. Notação por pontos clássica NLE: "1.", "10.", "1..", "1...", "+1.", etc.
    const dotMatch = valStr.match(/^(\d+(?:\.\d+)?)\.{1,3}$/);
    if (dotMatch) {
        const numVal = parseFloat(dotMatch[1]);
        const dotCount = valStr.length - dotMatch[1].length;
        if (!isNaN(numVal)) {
            if (dotCount === 1) {
                frameEquivalent = Math.round(numVal * fpsBase);
            } else if (dotCount === 2) {
                frameEquivalent = Math.round(numVal * 60 * fpsBase);
            } else if (dotCount === 3) {
                frameEquivalent = Math.round(numVal * 3600 * fpsBase);
            }
            parsed = true;
        }
    }

    // 2. Sufixo de segundos: "83s", "1.5s", "10sec", "10seconds"
    if (!parsed) {
        const secMatch = valLower.match(/^(\d+(?:\.\d+)?)\s*(s|sec|seconds)$/);
        if (secMatch) {
            const secs = parseFloat(secMatch[1]);
            if (!isNaN(secs)) {
                frameEquivalent = Math.round(secs * fpsBase);
                parsed = true;
            }
        }
    }

    // 3. Sufixo de frames: "50f", "150fr", "200frames"
    if (!parsed) {
        const frameMatch = valLower.match(/^(\d+)\s*(f|fr|frames)$/);
        if (frameMatch) {
            const fVal = parseInt(frameMatch[1], 10);
            if (!isNaN(fVal)) {
                frameEquivalent = fVal;
                parsed = true;
            }
        }
    }

    // 4. Timecode SMPTE com dois-pontos ou ponto-e-vírgula: "00:01:23:12", "01:23:12", "01:23"
    if (!parsed && (valStr.includes(":") || valStr.includes(";"))) {
        const parts = valStr.split(/[:;]/).map(s => s.trim());
        if (parts.length >= 2 && parts.every(p => /^\d+$/.test(p))) {
            const nums = parts.map(Number);
            if (nums.length === 4) {
                // HH:MM:SS:FF
                const [h, m, s, f] = nums;
                frameEquivalent = (h * 3600 + m * 60 + s) * fpsBase + f;
                parsed = true;
            } else if (nums.length === 3) {
                // MM:SS:FF
                const [m, s, f] = nums;
                frameEquivalent = (m * 60 + s) * fpsBase + f;
                parsed = true;
            } else if (nums.length === 2) {
                // MM:SS
                const [m, s] = nums;
                frameEquivalent = (m * 60 + s) * fpsBase;
                parsed = true;
            }
        }
    }

    // 5. Números inteiros puros
    if (!parsed && /^\d+$/.test(valStr)) {
        if (isRelative) {
            // Em modo relativo (+50, -24), inteiros sem sufixo são EXATAMENTE frames!
            frameEquivalent = parseInt(valStr, 10);
            parsed = true;
        } else {
            // Em modo absoluto:
            // Se <= 2 dígitos (ex: "50", "8"): frame 50
            if (valStr.length <= 2) {
                frameEquivalent = parseInt(valStr, 10);
                parsed = true;
            } else {
                // Shorthand NLE: analisa da direita para a esquerda em pares de 2 dígitos
                const len = valStr.length;
                const ffStr = valStr.slice(Math.max(0, len - 2));
                const ssStr = len > 2 ? valStr.slice(Math.max(0, len - 4), len - 2) : "0";
                const mmStr = len > 4 ? valStr.slice(Math.max(0, len - 6), len - 4) : "0";
                const hhStr = len > 6 ? valStr.slice(0, len - 6) : "0";

                const ff = parseInt(ffStr, 10) || 0;
                const ss = parseInt(ssStr, 10) || 0;
                const mm = parseInt(mmStr, 10) || 0;
                const hh = parseInt(hhStr, 10) || 0;

                // Se os últimos dois dígitos forem maiores ou iguais a fpsBase (ex: "150" com fps=24 -> ff=50 >= 24),
                // trata diretamente como número puro de frames (frame 150)
                if (ff >= fpsBase && len <= 4) {
                    frameEquivalent = parseInt(valStr, 10);
                } else {
                    frameEquivalent = (hh * 3600 + mm * 60 + ss) * fpsBase + ff;
                }
                parsed = true;
            }
        }
    }

    if (!parsed) {
        return {
            targetFrame: curF,
            deltaFrames: 0,
            isRelative,
            valid: false,
            error: "Formato de timecode não reconhecido",
            formattedTimecode: formatTimecode(curF / fpsVal, fpsVal)
        };
    }

    let targetFrame = Math.round(isRelative ? (curF + sign * frameEquivalent) : frameEquivalent);
    let deltaFrames = targetFrame - curF;

    // Clamping seguro
    if (targetFrame < 0) {
        targetFrame = 0;
        deltaFrames = targetFrame - curF;
    }
    if (maxFrames !== null && maxFrames !== undefined && Number(maxFrames) > 0) {
        const maxF = Math.round(Number(maxFrames));
        if (targetFrame > maxF) {
            targetFrame = maxF;
            deltaFrames = targetFrame - curF;
        }
    }

    return {
        targetFrame,
        deltaFrames,
        isRelative,
        valid: true,
        formattedTimecode: formatTimecode(targetFrame / fpsVal, fpsVal)
    };
}
if (typeof window !== "undefined") {
    window.parseTimecodeNavigation = parseTimecodeNavigation;
}

/**
 * Transforma um elemento de timecode em um controle numérico interativo por clique.
 *
 * @param {HTMLElement} el - Elemento DOM do timecode (span).
 * @param {Function} getContextFn - Função que retorna { currentFrame, fps, maxFrames, isSource }.
 * @param {Function} onCommitFn - Callback acionado com o resultado parseado ao confirmar (Enter).
 * @returns {{ activate: Function } | null}
 */
export function setupInteractiveTimecode(el, getContextFn, onCommitFn) {
    if (!el) return null;

    el.classList.add("interactive-timecode");
    el.style.cursor = "text";

    const activate = () => {
        if (el._timecodeInputActive) return;
        el._timecodeInputActive = true;

        const ctx = (typeof getContextFn === "function" ? getContextFn() : {}) || {};
        const fps = Number(ctx.fps) > 0 ? Number(ctx.fps) : (TIMELINE_STATE?.fps || 24);
        const currentFrame = Number(ctx.currentFrame) >= 0 ? Math.round(Number(ctx.currentFrame)) : 0;
        const initialText = formatTimecode(currentFrame / fps, fps);

        // Oculta o span original
        el.style.display = "none";

        // Cria o input inline
        const input = document.createElement("input");
        input.type = "text";
        input.className = "timecode-inline-input";
        input.value = initialText;
        input.setAttribute("aria-label", "Timecode");
        input.setAttribute("autocomplete", "off");
        input.setAttribute("spellcheck", "false");

        el.parentNode.insertBefore(input, el.nextSibling);

        requestAnimationFrame(() => {
            if (input.parentNode) {
                input.focus();
                input.select();
            }
        });

        let isClosing = false;

        const cleanup = () => {
            if (isClosing) return;
            isClosing = true;
            el._timecodeInputActive = false;
            if (input.parentNode) {
                input.parentNode.removeChild(input);
            }
            el.style.display = "";
        };

        const commit = (val) => {
            const res = parseTimecodeNavigation(val, currentFrame, fps, ctx.maxFrames);
            if (res.valid) {
                cleanup();
                if (typeof onCommitFn === "function") {
                    onCommitFn(res);
                }
            } else {
                input.classList.add("input-error");
                input.style.borderColor = "var(--color-rose, #f43f5e)";
                input.style.boxShadow = "0 0 8px rgba(244, 63, 94, 0.6)";
                if (window.showToast) {
                    window.showToast(res.error || "Formato de timecode inválido (ex: +50, -24, 83s, 00:01:23:12)", "warn");
                }
                setTimeout(() => {
                    if (input.parentNode) {
                        input.style.borderColor = "var(--accent, #06b6d4)";
                        input.style.boxShadow = "0 0 8px rgba(6, 182, 212, 0.5)";
                    }
                }, 800);
            }
        };

        input.addEventListener("keydown", (e) => {
            e.stopPropagation();

            if (KEYMAP_SERVICE.matches(e, "navigation.goto_timecode")) {
                e.preventDefault();
                cleanup();
                return;
            }

            if (e.key === "Enter" || e.code === "Enter" || e.code === "NumpadEnter") {
                e.preventDefault();
                commit(input.value);
            } else if (e.key === "Escape" || e.code === "Escape") {
                e.preventDefault();
                cleanup();
            } else if (e.key === "ArrowUp" || e.code === "ArrowUp") {
                e.preventDefault();
                const step = e.shiftKey ? 10 : 1;
                const parsedCur = parseTimecodeNavigation(input.value, currentFrame, fps, ctx.maxFrames);
                const baseF = parsedCur.valid ? parsedCur.targetFrame : currentFrame;
                const nextF = Math.max(0, baseF + step);
                input.value = formatTimecode(nextF / fps, fps);
                input.select();
            } else if (e.key === "ArrowDown" || e.code === "ArrowDown") {
                e.preventDefault();
                const step = e.shiftKey ? 10 : 1;
                const parsedCur = parseTimecodeNavigation(input.value, currentFrame, fps, ctx.maxFrames);
                const baseF = parsedCur.valid ? parsedCur.targetFrame : currentFrame;
                const nextF = Math.max(0, baseF - step);
                input.value = formatTimecode(nextF / fps, fps);
                input.select();
            }
        });

        input.addEventListener("blur", () => {
            if (isClosing) return;
            if (input.value.trim() !== initialText.trim()) {
                const res = parseTimecodeNavigation(input.value, currentFrame, fps, ctx.maxFrames);
                if (res.valid) {
                    commit(input.value);
                    return;
                }
            }
            cleanup();
        });
    };

    el.addEventListener("click", (e) => {
        e.stopPropagation();
        activate();
    });

    el.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        activate();
    });

    return { activate };
}

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * 1. SOURCE PLAYER - MONITOR DE ORIGEM (ESQUERDA)
 * ─────────────────────────────────────────────────────────────────────────────
 */
export class SourcePlayer {
    constructor() {
        this.speedsForward = [1.0, 2.0, 4.0, 8.0, 16.0];
        this.speedsReverse = [-1.0, -2.0, -4.0, -8.0, -16.0];
        this.jklState = 'K';
        this.jklIndex = 0;
        this.isReversing = false;
        this.reverseRate = 1.0;
        this.reverseRafId = null;
        this.reverseInterval = null;
        this._osdTimeout = null;
        
        this.videoFaces = [];
        this.overlayContainer = null;

        let savedFaceOverlayPref = false;
        try {
            const raw = localStorage.getItem("capiau_source_face_overlay");
            if (raw !== null) savedFaceOverlayPref = raw === "true";
        } catch (_) {}
        this.isFaceOverlayEnabled = savedFaceOverlayPref;
        this._isSourceHovered = false;
        this._isAltPeekActive = false;
        
        this.init();
    }

    // Atalho para resolver o elemento do DOM de forma dinâmica (suporta pop-out)
    el(id) {
        return getActiveElement(id);
    }

    init() {
        // Observa mudanças globais na biblioteca
        STATE.on("activeVideoChanged", (video) => {
            window.activeFocusedPlayer = "source";
            this.loadVideo(video);
        });
        STATE.on("activePhotoChanged", (photo) => {
            window.activeFocusedPlayer = "source";
            this.loadPhoto(photo);
        });
        STATE.on("mediaRotated", ({ mediaType, mediaId, rotation }) => {
            if (mediaType === "video" && STATE.activeVideo && String(STATE.activeVideo.id) === String(mediaId)) {
                STATE.activeVideo.rotation = rotation;
                this.applyRotation(rotation);
            } else if (mediaType === "photo" && STATE.activePhoto && String(STATE.activePhoto.id) === String(mediaId)) {
                STATE.activePhoto.rotation = rotation;
                this.applyRotation(rotation);
            }
        });
        STATE.on("markerInChanged", () => this.updateMarkersUI());
        STATE.on("markerOutChanged", () => this.updateMarkersUI());

        STATE.on("playerPlayed", (sender) => {
            if (sender !== "source") {
                this.pause();
            }
        });

        STATE.on("videoFacesUpdated", (videoId) => {
            if (STATE.activeVideo && STATE.activeVideo.id === videoId) {
                CapIAuAPI.fetchVideoFaces(videoId)
                    .then(faces => {
                        this.videoFaces = faces || [];
                        const video = this.el("source-video");
                        if (video && video.paused && !this.isReversing) {
                            this.updateFacesOverlay();
                        }
                    })
                    .catch(err => console.error("Erro ao recarregar faces:", err));
            }
        });

        // Eventos do Elemento de Vídeo
        const video = this.el("source-video");
        if (video) {
            video.addEventListener("timeupdate", () => this.onTimeUpdate());
            video.addEventListener("loadedmetadata", () => this.onLoadedMetadata());
            video.addEventListener("seeked", () => {
                if (video._pendingSeekTarget !== null && video._pendingSeekTarget !== undefined) {
                    const target = video._pendingSeekTarget;
                    video._pendingSeekTarget = null;
                    const fpsVal = TIMELINE_STATE?.fps || 24;
                    if (Math.abs(video.currentTime - target) > (0.5 / fpsVal)) {
                        video.currentTime = target;
                    }
                }
            });
            video.addEventListener("play", () => {
                this.onPlayStateChange(true);
                STATE.emit("playerPlayed", "source");
            });
            video.addEventListener("pause", () => {
                if (!this.isReversing) {
                    this.jklState = 'K';
                    this.jklIndex = 0;
                    this.onPlayStateChange(false);
                }
            });
            video.addEventListener("ended", () => {
                this.pause();
            });
            video.addEventListener("seeked", () => {
                const vid = this.el("source-video");
                if (vid && (vid.paused || this._isAltPeekActive) && !this.isReversing) this.updateFacesOverlay();
            });

            this.resizeObserver = new ResizeObserver(() => {
                const vid = this.el("source-video");
                if (vid && (vid.paused || this._isAltPeekActive) && !this.isReversing) this.updateOverlaySize();
                if (this.currentRotation) {
                    this.applyRotation(this.currentRotation);
                }
            });
            this.resizeObserver.observe(video);
            const sourceVideoWrapperEl = this.el("source-video-wrapper");
            if (sourceVideoWrapperEl) {
                this.resizeObserver.observe(sourceVideoWrapperEl);
            }
        }

        // Botoes de Controle
        const btnPlay = this.el("btn-source-play");
        if (btnPlay) btnPlay.addEventListener("click", () => this.togglePlay());

        const btnPrev = this.el("btn-source-prev-frame");
        if (btnPrev) {
            btnPrev.addEventListener("click", () => {
                const vid = this.el("source-video");
                if (vid) this.seek(vid.currentTime - 0.04);
            });
        }

        const btnNext = this.el("btn-source-next-frame");
        if (btnNext) {
            btnNext.addEventListener("click", () => {
                const vid = this.el("source-video");
                if (vid) this.seek(vid.currentTime + 0.04);
            });
        }

        const btnSetThumb = this.el("btn-source-set-thumbnail");
        if (btnSetThumb) {
            btnSetThumb.addEventListener("click", async (e) => {
                if (!STATE.activeVideo) {
                    if (window.showToast) window.showToast("Nenhum vídeo ativo para definir miniatura.", "error");
                    else alert("Nenhum vídeo ativo para definir miniatura.");
                    return;
                }
                const vid = this.el("source-video");
                if (!vid) return;
                
                await window.setVideoThumbnail(STATE.activeVideo.id, vid.currentTime, e.currentTarget);
            });
        }

        const btnToggleFaces = this.el("btn-source-toggle-faces");
        if (btnToggleFaces) {
            btnToggleFaces.addEventListener("click", () => this.toggleFaceOverlay());
        }
        STATE.on("keymapChanged", () => this.updateFaceOverlayButtonUI());
        this.updateFaceOverlayButtonUI();

        const btnToggleCrucial = this.el("btn-source-toggle-crucial");
        if (btnToggleCrucial) {
            btnToggleCrucial.addEventListener("click", () => this.toggleCrucialMomentAtCurrentTime());
        }

        const sourceVideoWrapper = this.el("source-video-wrapper");
        if (sourceVideoWrapper) {
            sourceVideoWrapper.addEventListener("mouseenter", (e) => {
                this._isSourceHovered = true;
                if (e && e.altKey && !e.ctrlKey && !e.metaKey) {
                    this.setAltPeek(true);
                }
                if (window._galleryController) {
                    const activeMedia = STATE.activeVideo || STATE.activePhoto;
                    if (activeMedia) {
                        sourceVideoWrapper._mediaData = activeMedia;
                        sourceVideoWrapper._mediaKind = STATE.activeVideo ? "video" : "photo";
                        window._galleryController.activeItem = sourceVideoWrapper;
                    }
                }
            });
            sourceVideoWrapper.addEventListener("mouseleave", () => {
                this._isSourceHovered = false;
                if (this._isAltPeekActive) {
                    this.setAltPeek(false);
                }
                if (window._galleryController && window._galleryController.activeItem === sourceVideoWrapper) {
                    window._galleryController.activeItem = null;
                }
            });
            sourceVideoWrapper.addEventListener("mousemove", (e) => {
                const altPressed = !!(e && e.altKey && !e.ctrlKey && !e.metaKey);
                if (altPressed && !this._isAltPeekActive) {
                    this.setAltPeek(true);
                } else if (!altPressed && this._isAltPeekActive) {
                    this.setAltPeek(false);
                }
            });

            sourceVideoWrapper.addEventListener("click", (e) => {
                if ((e.ctrlKey || e.metaKey) && e.shiftKey) {
                    e.stopPropagation();
                    e.preventDefault();
                    this.toggleCrucialMomentAtCurrentTime();
                }
            }, true);
        }

            const ownerDoc = sourceVideoWrapper?.ownerDocument || (typeof document !== "undefined" ? document : null);
            if (ownerDoc && typeof ownerDoc.addEventListener === "function") {
                ownerDoc.addEventListener("keydown", (e) => {
                    if ((e.key === "Alt" || e.code === "AltLeft" || e.code === "AltRight") && !e.ctrlKey && !e.metaKey) {
                        if (this._isSourceHovered && !this._isAltPeekActive) {
                            e.preventDefault();
                            this.setAltPeek(true);
                        }
                    }
                });
                ownerDoc.addEventListener("keyup", (e) => {
                    if (e.key === "Alt" || e.code === "AltLeft" || e.code === "AltRight" || !e.altKey) {
                        if (this._isAltPeekActive) {
                            this.setAltPeek(false);
                        }
                    }
                });
            }
            if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
                window.addEventListener("blur", () => {
                    this._isSourceHovered = false;
                    if (this._isAltPeekActive) {
                        this.setAltPeek(false);
                    }
                });
            }

        const btnInterviewSetThumb = this.el("btn-interview-modal-set-thumb");
        if (btnInterviewSetThumb) {
            btnInterviewSetThumb.addEventListener("click", async (e) => {
                if (!STATE.activeVideo) {
                    if (window.showToast) window.showToast("Nenhum vídeo ativo para definir miniatura.", "error");
                    else alert("Nenhum vídeo ativo para definir miniatura.");
                    return;
                }
                const vid = this.el("interview-modal-video");
                if (!vid) return;

                await window.setVideoThumbnail(STATE.activeVideo.id, vid.currentTime, e.currentTarget);
            });
        }

        const scrubber = this.el("source-scrubber-progress-bar");
        if (scrubber) {
            scrubber.addEventListener("click", (e) => this.seekScrubber(e));
            scrubber.addEventListener("mousedown", (e) => this.startScrubberDrag(e));
        }

        // Timecode Interativo do Source Player (Task 11)
        const curTimeEl = this.el("source-current-time");
        if (curTimeEl) {
            this._interactiveTimecode = setupInteractiveTimecode(
                curTimeEl,
                () => {
                    const vid = this.el("source-video");
                    const fps = Number(STATE.activeVideo?.fps || TIMELINE_STATE?.fps) || 24;
                    const curSec = (vid && !isNaN(vid.currentTime)) ? vid.currentTime : 0;
                    const durSec = (vid && !isNaN(vid.duration)) ? vid.duration : 0;
                    return {
                        currentFrame: Math.round(curSec * fps),
                        fps,
                        maxFrames: durSec > 0 ? Math.round(durSec * fps) : null,
                        isSource: true
                    };
                },
                (res) => {
                    const vid = this.el("source-video");
                    if (!vid) return;
                    const fps = Number(STATE.activeVideo?.fps || TIMELINE_STATE?.fps) || 24;
                    const targetSec = res.targetFrame / fps;
                    this.seek(targetSec);
                    if (window.showToast) {
                        const signStr = res.deltaFrames >= 0 ? `+${res.deltaFrames}` : `${res.deltaFrames}`;
                        window.showToast(`Source: ${res.formattedTimecode} (${signStr}f)`, "info");
                    }
                }
            );
        }

        // Marcadores & Ações de Montagem 3 Pontos
        const btnIn = this.el("btn-mark-in");
        if (btnIn) btnIn.addEventListener("click", () => this.markIn());

        const btnOut = this.el("btn-mark-out");
        if (btnOut) btnOut.addEventListener("click", () => this.markOut());

        const btnToggleAudio = this.el("btn-source-toggle-audio");
        if (btnToggleAudio) {
            btnToggleAudio.addEventListener("click", () => {
                const newMode = STATE.cycleSourceStreamMode();
                if (typeof window.showToast === "function") {
                    const labels = {
                        av: "Canais na inserção: ÁUDIO + VÍDEO (AV)",
                        v: "Canais na inserção: SOMENTE VÍDEO (V)",
                        a: "Canais na inserção: SOMENTE ÁUDIO (A)"
                    };
                    window.showToast(labels[newMode] || `Modo: ${newMode.toUpperCase()}`, "info");
                }
            });
        }

        const btnInsert = this.el("btn-source-insert");
        if (btnInsert) btnInsert.addEventListener("click", () => this.insertAtPlayhead());

        const btnOverwrite = this.el("btn-source-overwrite");
        if (btnOverwrite) btnOverwrite.addEventListener("click", () => this.overwriteAtPlayhead());

        const btnCreateSubclip = this.el("btn-source-create-subclip");
        if (btnCreateSubclip) btnCreateSubclip.addEventListener("click", () => this.openCreateSubclipModal());

        const btnReverseMatch = this.el("btn-source-reverse-match");
        if (btnReverseMatch) {
            btnReverseMatch.addEventListener("click", () => this.reverseMatchFrame(1));
            btnReverseMatch.addEventListener("contextmenu", (e) => {
                e.preventDefault();
                if (window.player && typeof window.player.toggleReverseMatchPopover === "function") {
                    window.player.toggleReverseMatchPopover();
                }
            });
        }

        const hudPrev = document.getElementById("hud-reverse-match-prev");
        if (hudPrev) {
            hudPrev.addEventListener("click", (e) => {
                e.stopPropagation();
                if (window.player && typeof window.player.reverseMatchFrameFromSource === "function") {
                    window.player.reverseMatchFrameFromSource(-1);
                }
            });
        }

        const hudNext = document.getElementById("hud-reverse-match-next");
        if (hudNext) {
            hudNext.addEventListener("click", (e) => {
                e.stopPropagation();
                if (window.player && typeof window.player.reverseMatchFrameFromSource === "function") {
                    window.player.reverseMatchFrameFromSource(1);
                }
            });
        }

        const hudList = document.getElementById("hud-reverse-match-list");
        if (hudList) {
            hudList.addEventListener("click", (e) => {
                e.stopPropagation();
                if (window.player && typeof window.player.toggleReverseMatchPopover === "function") {
                    window.player.toggleReverseMatchPopover();
                }
            });
        }

        if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
            document.addEventListener("click", (e) => {
                if (e && e.target && typeof e.target.closest === "function") {
                    if (!e.target.closest("#popover-reverse-match-list") && 
                        !e.target.closest("#hud-reverse-match-list") && 
                        !e.target.closest(".btn-reverse-match-container")) {
                        if (window.player && typeof window.player.closeReverseMatchPopover === "function") {
                            window.player.closeReverseMatchPopover();
                        }
                    }
                }
            });
        }

        const btnAppend = this.el("btn-append-timeline");
        if (btnAppend) btnAppend.addEventListener("click", () => this.appendToTimeline());

        STATE.on("sourceInsertRequested", () => this.insertAtPlayhead());
        STATE.on("sourceOverwriteRequested", () => this.overwriteAtPlayhead());
        STATE.on("sourceStreamModeChanged", (mode) => this.updateStreamModeUI(mode));
        STATE.on("sourceAudioEnabledChanged", () => this.updateStreamModeUI(STATE.sourceStreamMode));
        this.updateStreamModeUI(STATE.sourceStreamMode);

        // Vincula foco visual
        const panel = document.getElementById("source-player-panel");
        if (panel) {
            const setSourceFocus = () => {
                if (window.activeFocusedPlayer !== "source") {
                    window.activeFocusedPlayer = "source";
                    console.log("[Player] Foco do teclado definido para SOURCE");
                }
            };
            panel.addEventListener("click", setSourceFocus, true);
            panel.addEventListener("mousedown", setSourceFocus, true);
        }
    }

    applyRotation(rotation = 0) {
        const rot = ((Math.round(Number(rotation) || 0) % 360) + 360) % 360;
        this.currentRotation = rot;
        const targetEl = STATE.activePhoto ? this.el("source-player-photo") : this.el("source-video");
        if (!targetEl) return;
        const wrapper = this.el("source-video-wrapper");

        targetEl.style.position = "absolute";
        targetEl.style.left = "50%";
        targetEl.style.top = "50%";
        targetEl.style.transformOrigin = "center center";

        if (rot === 90 || rot === 270) {
            const wH = wrapper ? wrapper.clientHeight : 0;
            const wW = wrapper ? wrapper.clientWidth : 0;
            if (wH > 0 && wW > 0) {
                this._rotationRetryAttempts = 0;
                targetEl.style.width = `${wH}px`;
                targetEl.style.height = `${wW}px`;
                targetEl.style.maxWidth = "none";
                targetEl.style.maxHeight = "none";
                targetEl.style.transform = `translate(-50%, -50%) rotate(${rot}deg)`;
            } else {
                // Blindagem (popout recém-aberto, aba oculta, splitter em transição): o
                // contêiner ainda está com dimensões zeradas. Mantém a rotação coerente
                // e reagenda a geometria assim que o layout ganhar dimensões (o
                // ResizeObserver de #source-video-wrapper também cobre esse caminho).
                targetEl.style.transform = `translate(-50%, -50%) rotate(${rot}deg)`;
                if ((this._rotationRetryAttempts || 0) < 30 && !this._rotationRetryScheduled) {
                    this._rotationRetryScheduled = true;
                    const reagendar = () => {
                        this._rotationRetryScheduled = false;
                        this._rotationRetryAttempts = (this._rotationRetryAttempts || 0) + 1;
                        this.applyRotation(this.currentRotation);
                    };
                    if (typeof requestAnimationFrame === "function") {
                        requestAnimationFrame(reagendar);
                    } else {
                        setTimeout(reagendar, 50);
                    }
                }
            }
        } else if (rot === 180) {
            targetEl.style.width = "100%";
            targetEl.style.height = "100%";
            targetEl.style.maxWidth = "";
            targetEl.style.maxHeight = "";
            targetEl.style.transform = "translate(-50%, -50%) rotate(180deg)";
        } else {
            targetEl.style.width = "100%";
            targetEl.style.height = "100%";
            targetEl.style.maxWidth = "";
            targetEl.style.maxHeight = "";
            targetEl.style.transform = "translate(-50%, -50%)";
        }
    }

    loadVideo(video) {
        const vid = this.el("source-video");
        if (!vid) return;

        if (!video) {
            // Blindagem: o setter de activePhoto emite activeVideoChanged(null) DEPOIS de
            // carregar a foto; um applyRotation(0) incondicional aqui desfaria a rotação da
            // foto ativa (applyRotation elege o alvo por STATE.activePhoto).
            if (!STATE.activePhoto) {
                this.applyRotation(0);
                this.hidePhoto();
                vid.src = "";
                vid.removeAttribute("data-loaded-src");
                const title = this.el("source-player-title");
                if (title) title.textContent = "Nenhum clipe carregado";
                STATE.markerIn = null;
                STATE.markerOut = null;
                this.videoFaces = [];
                this.clearFacesOverlay();
                const crucialCont = this.el("source-crucial-markers-container");
                if (crucialCont) crucialCont.innerHTML = "";
                const btnCrucial = this.el("btn-source-toggle-crucial");
                if (btnCrucial) btnCrucial.classList.remove("active");
            }
            return;
        }

        this.hidePhoto();
        this.applyRotation(video.rotation || 0);

        let videoSrc = "";
        let streamVidId = video.parent_video_id || video.id;
        if (String(streamVidId).startsWith("subclip_")) {
            const subclips = (typeof window.getProjectSubclips === "function") ? window.getProjectSubclips() : [];
            const foundSub = subclips.find(s => String(s.id) === String(streamVidId));
            if (foundSub && foundSub.parent_video_id) {
                streamVidId = foundSub.parent_video_id;
            }
        }
        if (video.proxy_path && (video.proxy_path.startsWith("/") || video.proxy_path.startsWith("http"))) {
            videoSrc = video.proxy_path;
        } else {
            videoSrc = `/api/video/${streamVidId}/stream`;
        }
        
        vid.style.zIndex = "1";
        if (vid.dataset.loadedSrc !== videoSrc) {
            vid.src = videoSrc;
            vid.dataset.loadedSrc = videoSrc;
            vid.load();
        }
        
        const title = this.el("source-player-title");
        if (title) {
            title.textContent = (video.title || video.filename) + (video.is_subclip ? " [Subclipe]" : "");
            title.title = video.filename;
        }

        // Restaura marcadores salvos da mídia (ou in/out fixos do subclipe)
        if (video.is_subclip) {
            STATE.markerIn = (video.in !== undefined && video.in !== null) ? Number(video.in) : 0.0;
            STATE.markerOut = (video.out !== undefined && video.out !== null) ? Number(video.out) : (video.duration || 5.0);
            if (vid.readyState >= 1) {
                this.seek(STATE.markerIn);
            } else {
                vid.addEventListener("loadedmetadata", () => {
                    this.seek(STATE.markerIn);
                }, { once: true });
            }
        } else {
            const savedMarkers = (STATE && typeof STATE.getMediaMarkers === "function") ? STATE.getMediaMarkers(video.id) : null;
            STATE.markerIn = (savedMarkers && savedMarkers.in !== undefined) ? savedMarkers.in : (video.inTime ?? null);
            STATE.markerOut = (savedMarkers && savedMarkers.out !== undefined) ? savedMarkers.out : (video.outTime ?? null);
        }
        this.updateMarkersUI();
        this.setSpeed(1.0);
        this.jklState = 'K';

        this.videoFaces = [];
        this.clearFacesOverlay();
        this.updateCrucialMarkersUI();
        this.updateCrucialButtonState();

        CapIAuAPI.fetchVideoFaces(streamVidId)
            .then(faces => {
                this.videoFaces = faces || [];
                const innerVid = this.el("source-video");
                if (innerVid && innerVid.paused) {
                    this.updateFacesOverlay();
                }
            })
            .catch(err => {
                console.error("Erro ao carregar faces:", err);
                this.videoFaces = [];
            });
    }

    loadPhoto(photo) {
        if (!photo) {
            // Espelho da blindagem do loadVideo: com vídeo ativo, o activePhotoChanged(null)
            // emitido logo após carregar o vídeo não pode zerar a rotação dele.
            if (!STATE.activeVideo) {
                this.applyRotation(0);
                this.hidePhoto();
            }
            return;
        }
        const vid = this.el("source-video");
        if (vid) {
            vid.pause();
            vid.style.display = "none";
        }
        
        const imgEl = this.el("source-player-photo");
        if (!imgEl) return;
        
        const src = (photo.proxy_path && (photo.proxy_path.startsWith("/") || photo.proxy_path.startsWith("http")))
            ? photo.proxy_path 
            : `/api/photo/${photo.id}/file`;
        imgEl.src = src;
        imgEl.style.display = "block";
        this.applyRotation(photo.rotation || 0);
        
        const title = this.el("source-player-title");
        if (title) {
            title.textContent = photo.title || photo.filename;
            title.title = photo.filename;
        }
        
        const savedMarkers = (STATE && typeof STATE.getMediaMarkers === "function") ? STATE.getMediaMarkers(photo.id) : null;
        STATE.markerIn = (savedMarkers && savedMarkers.in !== undefined) ? savedMarkers.in : null;
        STATE.markerOut = (savedMarkers && savedMarkers.out !== undefined) ? savedMarkers.out : null;
        this.updateMarkersUI();
        
        const curTime = this.el("source-current-time");
        if (curTime && !curTime._timecodeInputActive) curTime.textContent = "00:00:00:00";
        
        const durTime = this.el("source-duration-time");
        if (durTime) durTime.textContent = "00:00:00:00";

        const fill = this.el("source-scrubber-progress-fill");
        if (fill) fill.style.width = "0%";

        const handle = this.el("source-scrubber-progress-handle");
        if (handle) handle.style.left = "0%";
        
        this.videoFaces = [];
        this.clearFacesOverlay();
        const crucialCont = this.el("source-crucial-markers-container");
        if (crucialCont) crucialCont.innerHTML = "";
        const btnCrucial = this.el("btn-source-toggle-crucial");
        if (btnCrucial) btnCrucial.classList.remove("active");
    }

    hidePhoto() {
        const imgEl = this.el("source-player-photo");
        if (imgEl) {
            imgEl.style.display = "none";
            imgEl.src = "";
        }
        const vid = this.el("source-video");
        if (vid) {
            vid.style.display = "block";
            this.applyRotation(STATE.activeVideo ? (STATE.activeVideo.rotation || 0) : 0);
        }
    }

    onTimeUpdate() {
        const vid = this.el("source-video");
        if (!vid) return;

        const cur = vid.currentTime;
        const dur = vid.duration || 0;

        const curTime = this.el("source-current-time");
        if (curTime && !curTime._timecodeInputActive) curTime.textContent = formatTimecode(cur);
        
        if (dur > 0) {
            const pct = (cur / dur) * 100;
            const fill = this.el("source-scrubber-progress-fill");
            if (fill) fill.style.width = `${pct}%`;
            const handle = this.el("source-scrubber-progress-handle");
            if (handle) handle.style.left = `${pct}%`;
        }

        if (vid.paused || this._isAltPeekActive) {
            this.updateFacesOverlay();
        }
        this.updateCrucialButtonState();
    }

    activateTimecodeInput() {
        if (this._interactiveTimecode?.activate) {
            this._interactiveTimecode.activate();
        }
    }

    onLoadedMetadata() {
        const vid = this.el("source-video");
        if (!vid) return;
        const durTime = this.el("source-duration-time");
        if (durTime) durTime.textContent = formatTimecode(vid.duration);
        this.updateCrucialMarkersUI();
        this.updateCrucialButtonState();
        this.updateMarkersUI();
        this.onTimeUpdate();
    }

    onPlayStateChange(isPlaying) {
        const btnPlay = this.el("btn-source-play");
        if (btnPlay) {
            btnPlay.innerHTML = (isPlaying || this.isReversing) 
                ? `<i class="fa-solid fa-pause"></i>`
                : `<i class="fa-solid fa-play"></i>`;
        }
        this.updateFacesOverlay();
    }

    play(speed = 1.0) {
        const vid = this.el("source-video");
        if (!vid || !vid.src) return;
        vid._pendingSeekTarget = null;
        this.stopReverse();
        this.setSpeed(speed);
        this.jklState = 'L';
        vid.play().catch(() => {});
        this.onPlayStateChange(true);
    }

    get isPlaying() {
        const vid = this.el("source-video");
        return !!(this.isReversing || (vid && !vid.paused));
    }

    pause() {
        this.stopReverse();
        const vid = this.el("source-video");
        if (vid && !vid.paused) {
            vid.pause();
        }
        this.jklState = 'K';
        this.jklIndex = 0;
        this.onPlayStateChange(false);
    }

    togglePlay() {
        const vid = this.el("source-video");
        if (!vid || !vid.src) return;
        
        if (this.isReversing || (vid && !vid.paused)) {
            this.pause();
        } else {
            this.play(1.0);
        }
    }

    seek(seconds) {
        const vid = this.el("source-video");
        if (!vid) return;
        this.stopReverse();
        const target = Math.max(0, Math.min(seconds, vid.duration || 0));
        const fpsVal = TIMELINE_STATE?.fps || 24;
        if (Math.abs(vid.currentTime - target) > (0.5 / fpsVal)) {
            if (vid.seeking) {
                vid._pendingSeekTarget = target;
            } else {
                vid._pendingSeekTarget = null;
                vid.currentTime = target;
            }
        } else if (!vid.seeking) {
            vid._pendingSeekTarget = null;
        }
    }

    seekScrubber(e) {
        const vid = this.el("source-video");
        const bar = this.el("source-scrubber-progress-bar");
        if (!vid || !vid.duration || !bar) return;
        
        const rect = bar.getBoundingClientRect();
        const pct = (e.clientX - rect.left) / rect.width;
        this.seek(pct * vid.duration);
    }

    startScrubberDrag(e) {
        // No documento do clique: com o player numa janela destacada, o mouse anda lá, não aqui.
        const doc = e?.target?.ownerDocument || document;
        const onMouseMove = (moveEvent) => this.seekScrubber(moveEvent);
        const onMouseUp = () => {
            doc.removeEventListener("mousemove", onMouseMove);
            doc.removeEventListener("mouseup", onMouseUp);
        };
        doc.addEventListener("mousemove", onMouseMove);
        doc.addEventListener("mouseup", onMouseUp);
    }

    setSpeed(speed) {
        const vid = this.el("source-video");
        if (!vid) return;
        this.stopReverse();
        
        STATE.playbackSpeed = speed;
        vid.playbackRate = Math.abs(speed);
    }

    startReverse(rate = -1.0) {
        this.stopReverse();
        const vid = this.el("source-video");
        if (!vid || !vid.src) return;

        this.isReversing = true;
        this.reverseRate = Math.abs(rate);
        this.jklState = 'J';
        vid.pause();
        STATE.emit("playerPlayed", "source");
        this.onPlayStateChange(true);

        let lastTime = performance.now();
        const step = () => {
            if (!this.isReversing) return;
            const now = performance.now();
            const elapsedSecs = (now - lastTime) / 1000;
            lastTime = now;

            if (vid.currentTime <= 0.001) {
                vid.currentTime = 0;
                this.pause();
                return;
            }

            if (!vid.seeking) {
                const stepSecs = elapsedSecs * this.reverseRate;
                vid.currentTime = Math.max(0, vid.currentTime - stepSecs);
            }
            this.reverseRafId = requestAnimationFrame(step);
        };
        this.reverseRafId = requestAnimationFrame(step);
    }

    stopReverse() {
        this.isReversing = false;
        if (this.reverseRafId) {
            cancelAnimationFrame(this.reverseRafId);
            this.reverseRafId = null;
        }
        if (this.reverseInterval) {
            clearInterval(this.reverseInterval);
            this.reverseInterval = null;
        }
    }

    shuttleForward() {
        const vid = this.el("source-video");
        if (!vid || !vid.src) return;
        if (this.jklState === 'K' || (!this.isReversing && vid.paused)) {
            this.jklState = 'L';
            this.jklIndex = 0;
            this.play(this.speedsForward[0]);
        } else if (this.jklState === 'L') {
            this.jklIndex = Math.min(this.jklIndex + 1, this.speedsForward.length - 1);
            this.play(this.speedsForward[this.jklIndex]);
        } else if (this.jklState === 'J') {
            if (this.jklIndex > 0) {
                this.jklIndex--;
                this.startReverse(this.speedsReverse[this.jklIndex]);
            } else {
                this.jklState = 'L';
                this.jklIndex = 0;
                this.play(this.speedsForward[0]);
            }
        }
        this.showShuttleOsd(this.jklState === 'L' ? `${this.speedsForward[this.jklIndex]}x` : `${this.speedsReverse[this.jklIndex]}x`);
    }

    shuttleReverse() {
        const vid = this.el("source-video");
        if (!vid || !vid.src) return;
        if (this.jklState === 'K' || (!this.isReversing && vid.paused)) {
            this.jklState = 'J';
            this.jklIndex = 0;
            this.startReverse(this.speedsReverse[0]);
        } else if (this.jklState === 'J') {
            this.jklIndex = Math.min(this.jklIndex + 1, this.speedsReverse.length - 1);
            this.startReverse(this.speedsReverse[this.jklIndex]);
        } else if (this.jklState === 'L') {
            if (this.jklIndex > 0) {
                this.jklIndex--;
                this.play(this.speedsForward[this.jklIndex]);
            } else {
                this.jklState = 'J';
                this.jklIndex = 0;
                this.startReverse(this.speedsReverse[0]);
            }
        }
        this.showShuttleOsd(this.jklState === 'J' ? `${this.speedsReverse[this.jklIndex]}x` : `${this.speedsForward[this.jklIndex]}x`);
    }

    shuttlePlay() {
        this.jklState = 'L';
        this.jklIndex = 0;
        this.play(this.speedsForward[0]);
        this.showShuttleOsd(`${this.speedsForward[0]}x`);
    }

    shuttleStop() {
        this.pause();
        this.showShuttleOsd("Pausado");
    }

    shuttleFastForward() {
        const vid = this.el("source-video");
        if (!vid || !vid.src) return;
        if (this.jklState === 'K' || (!this.isReversing && vid.paused)) {
            this.jklState = 'L';
            this.jklIndex = 1; // Inicia direto em 2x (acelerado)
            this.play(this.speedsForward[this.jklIndex]);
        } else if (this.jklState === 'L') {
            this.jklIndex = Math.min(this.jklIndex + 1, this.speedsForward.length - 1);
            this.play(this.speedsForward[this.jklIndex]);
        } else if (this.jklState === 'J') {
            if (this.jklIndex > 0) {
                this.jklIndex--;
                this.startReverse(this.speedsReverse[this.jklIndex]);
            } else {
                this.jklState = 'L';
                this.jklIndex = 0;
                this.play(this.speedsForward[0]);
            }
        }
        this.showShuttleOsd(this.jklState === 'L' ? `${this.speedsForward[this.jklIndex]}x` : `${this.speedsReverse[this.jklIndex]}x`);
    }

    shuttleFastReverse() {
        const vid = this.el("source-video");
        if (!vid || !vid.src) return;
        if (this.jklState === 'K' || (!this.isReversing && vid.paused)) {
            this.jklState = 'J';
            this.jklIndex = 1; // Inicia direto em -2x (reverso acelerado)
            this.startReverse(this.speedsReverse[this.jklIndex]);
        } else if (this.jklState === 'J') {
            this.jklIndex = Math.min(this.jklIndex + 1, this.speedsReverse.length - 1);
            this.startReverse(this.speedsReverse[this.jklIndex]);
        } else if (this.jklState === 'L') {
            if (this.jklIndex > 0) {
                this.jklIndex--;
                this.play(this.speedsForward[this.jklIndex]);
            } else {
                this.jklState = 'J';
                this.jklIndex = 0;
                this.startReverse(this.speedsReverse[0]);
            }
        }
        this.showShuttleOsd(this.jklState === 'J' ? `${this.speedsReverse[this.jklIndex]}x` : `${this.speedsForward[this.jklIndex]}x`);
    }

    shuttleSlowForward() {
        const vid = this.el("source-video");
        if (!vid || !vid.src) return;
        this.jklState = 'L';
        this.play(0.25);
        this.showShuttleOsd("0.25x (Câmera Lenta)");
    }

    shuttleSlowReverse() {
        const vid = this.el("source-video");
        if (!vid || !vid.src) return;
        this.jklState = 'J';
        this.startReverse(0.25);
        this.showShuttleOsd("-0.25x (Câmera Lenta)");
    }

    showShuttleOsd(text) {
        const panel = this.el("source-player-panel");
        if (!panel) return;
        let osd = panel.querySelector(".player-shuttle-osd");
        if (!osd) {
            osd = document.createElement("div");
            osd.className = "player-shuttle-osd";
            osd.style.cssText = "position:absolute; top:45px; left:50%; transform:translateX(-50%); background:var(--t-surface-2, rgba(18,18,24,0.85)); color:var(--accent); padding:4px 12px; border-radius:12px; font-size:var(--fs-11); font-weight:700; font-family:var(--font-heading); letter-spacing:0.5px; border:1px solid var(--t-line-strong, rgba(6,182,212,0.4)); backdrop-filter:blur(8px); box-shadow:0 4px 12px rgba(0,0,0,0.5); pointer-events:none; z-index:99; transition:opacity 0.2s ease; opacity:0;";
            panel.appendChild(osd);
        }
        osd.textContent = text;
        osd.style.opacity = "1";
        if (this._osdTimeout) clearTimeout(this._osdTimeout);
        this._osdTimeout = setTimeout(() => {
            if (osd) osd.style.opacity = "0";
        }, 1200);
    }

    markIn() {
        const vid = this.el("source-video");
        if (!vid || !vid.src) return;
        STATE.markerIn = vid.currentTime;
    }

    markOut() {
        const vid = this.el("source-video");
        if (!vid || !vid.src) return;
        STATE.markerOut = vid.currentTime;
    }

    updateMarkersUI() {
        const markerInBar = this.el("source-marker-in-pos");
        const markerOutBar = this.el("source-marker-out-pos");
        const vid = this.el("source-video");

        if (vid && vid.duration > 0) {
            if (STATE.markerIn !== null) {
                const pctIn = (STATE.markerIn / vid.duration) * 100;
                if (markerInBar) {
                    markerInBar.style.left = `${pctIn}%`;
                    markerInBar.style.display = "block";
                }
            } else if (markerInBar) {
                markerInBar.style.display = "none";
            }

            if (STATE.markerOut !== null) {
                const pctOut = (STATE.markerOut / vid.duration) * 100;
                if (markerOutBar) {
                    markerOutBar.style.left = `${pctOut}%`;
                    markerOutBar.style.display = "block";
                }
            } else if (markerOutBar) {
                markerOutBar.style.display = "none";
            }
        }
    }

    async toggleCrucialMomentAtCurrentTime() {
        if (!STATE.activeVideo) {
            if (window.showToast) window.showToast("Nenhum vídeo ativo para marcar momento crucial.", "warning");
            return;
        }
        const vid = this.el("source-video");
        if (!vid) return;

        const curTime = Number(vid.currentTime.toFixed(2));
        try {
            const res = await CapIAuAPI.updateCrucialMoments(STATE.activeVideo.id, "toggle", curTime);
            STATE.activeVideo.crucial_moments = res.crucial_moments || [];
            this.updateCrucialMarkersUI();
            this.updateCrucialButtonState();
            if (window.libraryInstance) {
                window.libraryInstance.scheduleRenderMedia({ preserveScroll: true });
            }
            const moments = res.crucial_moments || [];
            const isPresent = moments.some(m => Math.abs(m - curTime) < 0.35);
            const msg = isPresent 
                ? `Momento crucial adicionado aos ${formatTimecode(curTime)}!` 
                : `Momento crucial removido aos ${formatTimecode(curTime)}!`;
            if (window.showToast) window.showToast(msg, "success");
        } catch (err) {
            console.error("Erro ao atualizar momento crucial:", err);
            if (window.showToast) window.showToast("Erro ao marcar momento: " + err.message, "error");
        }
    }

    updateCrucialMarkersUI() {
        const container = this.el("source-crucial-markers-container");
        if (!container) return;
        container.innerHTML = "";

        const vid = this.el("source-video");
        const dur = (vid && vid.duration > 0) ? vid.duration : (STATE.activeVideo?.duration || 0);
        if (dur <= 0 || !STATE.activeVideo?.crucial_moments) return;

        const moments = Array.isArray(STATE.activeVideo.crucial_moments) ? STATE.activeVideo.crucial_moments : [];
        moments.forEach(m => {
            const pct = Math.max(0, Math.min(100, (m / dur) * 100));
            const tick = document.createElement("div");
            tick.className = "source-crucial-tick";
            tick.style.left = `${pct}%`;
            tick.title = `Momento Crucial: ${formatTimecode(m)} (Clique para saltar)`;
            tick.addEventListener("click", (e) => {
                e.stopPropagation();
                this.seek(m);
            });
            container.appendChild(tick);
        });
    }

    updateCrucialButtonState() {
        const btn = this.el("btn-source-toggle-crucial");
        if (!btn) return;
        const vid = this.el("source-video");
        if (!vid || !STATE.activeVideo?.crucial_moments) {
            btn.classList.remove("active");
            return;
        }
        const cur = vid.currentTime;
        const moments = Array.isArray(STATE.activeVideo.crucial_moments) ? STATE.activeVideo.crucial_moments : [];
        const isNear = moments.some(m => Math.abs(m - cur) < 0.35);
        btn.classList.toggle("active", isNear);
        if (isNear) {
            btn.title = "Desmarcar Momento Crucial neste Ponto (Ctrl+Shift+Click)";
        } else {
            btn.title = "Marcar Momento Crucial no Frame Atual (Ctrl+Shift+Click)";
        }
    }

    appendToTimeline() {
        // Foto ativa (still): insere com a duração padrão (ajustável depois no trim)
        if (!STATE.activeVideo && STATE.activePhoto) {
            TIMELINE_STATE.addPhotoCut(STATE.activePhoto.id, {});
            return;
        }
        if (!STATE.activeVideo) return;
        const vid = this.el("source-video");
        const inTime = STATE.markerIn !== null ? STATE.markerIn : 0.0;
        const outTime = STATE.markerOut !== null ? STATE.markerOut : (vid ? vid.duration : 0.0);
        
        if (inTime >= outTime) {
            alert("Ponto In deve ser menor que o ponto Out.");
            return;
        }

        // Usa o TIMELINE_STATE para rotear o clipe à pista correta
        // (entrevistas → pista magnética de falas; b-rolls → pista livre)
        const isSubclip = !!STATE.activeVideo.is_subclip;
        const mediaId = isSubclip ? (STATE.activeVideo.parent_video_id || STATE.activeVideo.id) : STATE.activeVideo.id;
        TIMELINE_STATE.addCut(mediaId, inTime, outTime, null, null, isSubclip ? {
            is_subclip: true,
            subclip_id: STATE.activeVideo.id,
            parent_video_id: STATE.activeVideo.parent_video_id,
            name: STATE.activeVideo.title || STATE.activeVideo.filename,
            hard_boundaries: !!STATE.activeVideo.hard_boundaries
        } : {});

        STATE.markerIn = null;
        STATE.markerOut = null;
    }

    /**
     * Extrai os dados do trecho ativo do Source Player (mídia e marcadores [IN-OUT]).
     */
    getSourceClipData() {
        if (STATE.activeVideo) {
            const vid = this.el("source-video");
            const inSec = (STATE.markerIn !== null && STATE.markerIn !== undefined) ? Number(STATE.markerIn) : 0.0;
            const outSec = (STATE.markerOut !== null && STATE.markerOut !== undefined) ? Number(STATE.markerOut) : (vid && vid.duration && !isNaN(vid.duration) ? vid.duration : (STATE.activeVideo.duration || 5.0));
            if (inSec >= outSec) {
                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast("Ponto IN deve ser menor que o ponto OUT.", "warning");
                }
                return null;
            }
            const streamMode = STATE.sourceStreamMode || "av";
            const isSubclip = !!STATE.activeVideo.is_subclip;
            const mediaId = isSubclip ? (STATE.activeVideo.parent_video_id || STATE.activeVideo.id) : STATE.activeVideo.id;
            return {
                type: "video",
                id: mediaId,
                inSec,
                outSec,
                video: STATE.activeVideo,
                name: isSubclip ? (STATE.activeVideo.title || STATE.activeVideo.filename) : null,
                is_subclip: isSubclip,
                subclip_id: isSubclip ? STATE.activeVideo.id : null,
                parent_video_id: isSubclip ? STATE.activeVideo.parent_video_id : null,
                hard_boundaries: isSubclip ? !!STATE.activeVideo.hard_boundaries : false,
                streamMode,
                includeAudio: streamMode === "av" || streamMode === "a",
                includeVideo: streamMode === "av" || streamMode === "v"
            };
        }
        if (STATE.activePhoto) {
            const streamMode = STATE.sourceStreamMode || "av";
            if (streamMode === "a") {
                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast("Fotos não possuem faixa de áudio.", "warning");
                }
                return null;
            }
            return {
                type: "photo",
                id: STATE.activePhoto.id,
                inSec: 0,
                outSec: 5.0,
                photo: STATE.activePhoto,
                streamMode: "v",
                includeAudio: false,
                includeVideo: true
            };
        }
        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            window.showToast("Nenhuma mídia carregada no Source Player.", "warning");
        }
        return null;
    }

    /**
     * Abre o modal de criação de subclipe virtual a partir das marcas IN / OUT.
     * Oferece chips com todas as sugestões geradas pela IA e atalho Enter / Confirmar.
     */
    openCreateSubclipModal() {
        const video = STATE.activeVideo;
        if (!video) {
            if (typeof window.showToast === "function") {
                window.showToast("Nenhum vídeo ativo no Monitor Source para criar subclipe.", "warning");
            } else {
                alert("Nenhum vídeo ativo no Monitor Source para criar subclipe.");
            }
            return;
        }

        const modal = document.getElementById("create-subclip-modal");
        if (!modal) return;

        const vidEl = this.el("source-video");
        const totalDur = (vidEl && vidEl.duration && !isNaN(vidEl.duration)) ? vidEl.duration : (video.duration || 5.0);

        let inSec = (STATE.markerIn !== null && STATE.markerIn !== undefined) ? Number(STATE.markerIn) : 0.0;
        let outSec = (STATE.markerOut !== null && STATE.markerOut !== undefined) ? Number(STATE.markerOut) : totalDur;

        if (outSec <= inSec) {
            outSec = totalDur;
            if (outSec <= inSec) outSec = inSec + 1.0;
        }

        const durSec = Math.max(0.04, outSec - inSec);

        // Preenche displays de timecode
        const inDisplay = document.getElementById("subclip-in-display");
        const outDisplay = document.getElementById("subclip-out-display");
        const durDisplay = document.getElementById("subclip-dur-display");
        if (inDisplay) inDisplay.textContent = formatTimecode(inSec);
        if (outDisplay) outDisplay.textContent = formatTimecode(outSec);
        if (durDisplay) durDisplay.textContent = formatTimecode(durSec);

        // Busca sugestões de títulos geradas pela IA (todas as variações do CapIAu)
        const candidates = (window.getCandidateTitlesForSubclip && typeof window.getCandidateTitlesForSubclip === "function")
            ? window.getCandidateTitlesForSubclip(video, inSec, outSec)
            : [{ label: "Padrão", title: `${video.title || video.filename || "Clipe"}_sub01`, type: "seq" }];

        const nameInput = document.getElementById("subclip-name-input");
        const suggestionsList = document.getElementById("subclip-title-suggestions-list");

        if (nameInput) {
            nameInput.value = candidates[0]?.title || `${video.title || video.filename || "Clipe"}_sub01`;
        }

        if (suggestionsList) {
            suggestionsList.innerHTML = "";
            candidates.forEach((cand, idx) => {
                const chip = document.createElement("button");
                chip.type = "button";
                chip.className = "subclip-title-chip" + (idx === 0 ? " active" : "");
                chip.innerHTML = `<span class="chip-type-badge">${cand.label}</span> <span class="chip-text">${cand.title}</span>`;
                chip.addEventListener("click", () => {
                    if (nameInput) {
                        nameInput.value = cand.title;
                        suggestionsList.querySelectorAll(".subclip-title-chip").forEach(c => c.classList.remove("active"));
                        chip.classList.add("active");
                        nameInput.focus();
                        nameInput.select();
                    }
                });
                suggestionsList.appendChild(chip);
            });
        }

        // Exibe o modal
        modal.style.display = "flex";
        modal.classList.add("open");

        if (nameInput) {
            setTimeout(() => {
                nameInput.focus();
                nameInput.select();
            }, 50);
        }

        const closeModal = () => {
            modal.style.display = "none";
            modal.classList.remove("open");
            document.removeEventListener("keydown", handleModalKeydown);
        };

        const confirmCreation = () => {
            const chosenTitle = nameInput ? nameInput.value.trim() : "";
            const finalTitle = chosenTitle || candidates[0]?.title || `${video.title || video.filename}_sub01`;
            const chkHard = document.getElementById("chk-subclip-hard-boundaries");
            const hardBoundaries = chkHard ? chkHard.checked : false;

            if (window.createSubclip && typeof window.createSubclip === "function") {
                const newSub = window.createSubclip({
                    video,
                    inSec,
                    outSec,
                    title: finalTitle,
                    hardBoundaries
                });
                closeModal();
                if (typeof window.showToast === "function") {
                    window.showToast(`Subclipe "${finalTitle}" criado na Biblioteca!`, "success");
                }
            } else {
                closeModal();
            }
        };

        const handleModalKeydown = (e) => {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                closeModal();
            } else if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                e.stopPropagation();
                confirmCreation();
            }
        };

        document.addEventListener("keydown", handleModalKeydown);

        const btnConfirm = document.getElementById("btn-confirm-subclip");
        if (btnConfirm) {
            btnConfirm.onclick = (e) => {
                e.preventDefault();
                confirmCreation();
            };
        }

        const btnCancel = document.getElementById("btn-cancel-subclip");
        if (btnCancel) {
            btnCancel.onclick = (e) => {
                e.preventDefault();
                closeModal();
            };
        }

        const btnClose = document.getElementById("btn-close-subclip-modal");
        if (btnClose) {
            btnClose.onclick = (e) => {
                e.preventDefault();
                closeModal();
            };
        }

        modal.onclick = (e) => {
            if (e.target === modal) {
                closeModal();
            }
        };
    }

    /**
     * Atualiza o estado visual do botão de canais na inserção (AV / V / A).
     */
    updateStreamModeUI(mode) {
        const btn = this.el("btn-source-toggle-audio");
        if (!btn) return;
        const currentMode = mode || STATE.sourceStreamMode || "av";

        if (btn.classList) {
            btn.classList.remove("mode-av", "mode-v", "mode-a", "active");
            btn.classList.add(`mode-${currentMode}`);
            if (currentMode === "av") btn.classList.add("active");
        }

        const iconAV = typeof btn.querySelector === "function" ? btn.querySelector(".stream-icon-av") : null;
        const iconV = typeof btn.querySelector === "function" ? btn.querySelector(".stream-icon-v") : null;
        const iconA = typeof btn.querySelector === "function" ? btn.querySelector(".stream-icon-a") : null;
        const badge = typeof btn.querySelector === "function" ? btn.querySelector(".stream-mode-badge") : null;

        if (iconAV) iconAV.style.display = currentMode === "av" ? "" : "none";
        if (iconV) iconV.style.display = currentMode === "v" ? "" : "none";
        if (iconA) iconA.style.display = currentMode === "a" ? "" : "none";

        const descriptions = {
            av: "Canais de Inserção: Áudio + Vídeo (AV) — Clique para alternar [Ctrl+Alt+A]",
            v: "Canais de Inserção: Somente Vídeo (V) — Clique para alternar [Ctrl+Alt+A]",
            a: "Canais de Inserção: Somente Áudio (A) — Clique para alternar [Ctrl+Alt+A]"
        };
        const tooltip = descriptions[currentMode] || `Canais: ${currentMode.toUpperCase()}`;
        if (typeof btn.setAttribute === "function") {
            btn.setAttribute("data-tooltip", tooltip);
            btn.setAttribute("title", tooltip);
        }
        if (badge) {
            badge.textContent = currentMode.toUpperCase();
        }
    }

    /**
     * Retrocompatibilidade com updateAudioToggleUI
     */
    updateAudioToggleUI(enabled) {
        this.updateStreamModeUI(enabled ? "av" : "v");
    }

    /**
     * Inserção Ripple na Agulha (tecla ','):
     * Insere o trecho do Source Player no playhead empurrando clipes subsequentes.
     */
    insertAtPlayhead() {
        const data = this.getSourceClipData();
        if (!data) return null;
        if (typeof TIMELINE_STATE !== "undefined" && typeof TIMELINE_STATE.insertSourceClipAtPlayhead === "function") {
            const cut = TIMELINE_STATE.insertSourceClipAtPlayhead(data, true);
            if (typeof window !== "undefined" && window.TIMELINE_INTERACTION && window.TIMELINE_INTERACTION.renderer) {
                window.TIMELINE_INTERACTION.renderer.requestRedraw();
            }
            return cut;
        }
        return null;
    }

    /**
     * Sobrescrita na Agulha (tecla '.'):
     * Insere o trecho do Source Player no playhead substituindo o material sob o intervalo.
     */
    overwriteAtPlayhead() {
        const data = this.getSourceClipData();
        if (!data) return null;
        if (typeof TIMELINE_STATE !== "undefined" && typeof TIMELINE_STATE.overwriteSourceClipAtPlayhead === "function") {
            const cut = TIMELINE_STATE.overwriteSourceClipAtPlayhead(data);
            if (typeof window !== "undefined" && window.TIMELINE_INTERACTION && window.TIMELINE_INTERACTION.renderer) {
                window.TIMELINE_INTERACTION.renderer.requestRedraw();
            }
            return cut;
        }
        return null;
    }

    /**
     * Localiza o quadro original na fonte a partir da timeline (Match Frame).
     */
    matchFrame() {
        if (typeof window !== "undefined" && window.player && typeof window.player.matchFrameFromTimeline === "function") {
            return window.player.matchFrameFromTimeline();
        }
        return null;
    }

    /**
     * Localiza o quadro da fonte na timeline ativa (Reverse Match Frame).
     */
    reverseMatchFrame(direction = 1) {
        if (typeof window !== "undefined" && window.player && typeof window.player.reverseMatchFrameFromSource === "function") {
            return window.player.reverseMatchFrameFromSource(direction);
        }
        return null;
    }

    createOverlayContainer() {
        if (this.overlayContainer) return;
        const wrapper = this.el("source-video-wrapper");
        const vid = this.el("source-video");
        if (!wrapper || !vid) return;

        this.overlayContainer = document.createElement("div");
        this.overlayContainer.id = "source-video-face-overlay-container";
        this.overlayContainer.style.position = "absolute";
        this.overlayContainer.style.zIndex = "2";
        this.overlayContainer.style.pointerEvents = "auto";
        this.overlayContainer.style.boxSizing = "border-box";
        this.overlayContainer.style.overflow = "hidden";
        
        this.overlayContainer.addEventListener("mousedown", (e) => this.onMouseDown(e));
        wrapper.appendChild(this.overlayContainer);
    }

    updateOverlaySize() {
        const vid = this.el("source-video");
        if (!vid || !vid.videoWidth || !this.overlayContainer) return;

        const wWidth = vid.videoWidth;
        const wHeight = vid.videoHeight;
        const eWidth = vid.clientWidth;
        const eHeight = vid.clientHeight;

        const videoRatio = wWidth / wHeight;
        const elementRatio = eWidth / eHeight;

        let actualWidth, actualHeight, contentLeft, contentTop;

        if (elementRatio > videoRatio) {
            actualHeight = eHeight;
            actualWidth = actualHeight * videoRatio;
            contentLeft = (eWidth - actualWidth) / 2;
            contentTop = 0;
        } else {
            actualWidth = eWidth;
            actualHeight = actualWidth / videoRatio;
            contentLeft = 0;
            contentTop = (eHeight - actualHeight) / 2;
        }

        const videoRect = vid.getBoundingClientRect();
        const containerRect = vid.parentElement.getBoundingClientRect();

        const overlayLeft = videoRect.left - containerRect.left + contentLeft;
        const overlayTop = videoRect.top - containerRect.top + contentTop;

        this.overlayContainer.style.left = `${overlayLeft}px`;
        this.overlayContainer.style.top = `${overlayTop}px`;
        this.overlayContainer.style.width = `${actualWidth}px`;
        this.overlayContainer.style.height = `${actualHeight}px`;
    }

    toggleFaceOverlay(forceState = null) {
        if (forceState !== null) {
            this.isFaceOverlayEnabled = !!forceState;
        } else {
            this.isFaceOverlayEnabled = !this.isFaceOverlayEnabled;
        }

        try {
            localStorage.setItem("capiau_source_face_overlay", this.isFaceOverlayEnabled ? "true" : "false");
        } catch (_) {}

        this.updateFaceOverlayButtonUI();

        const btn = this.el("btn-source-toggle-faces");
        if (btn) {
            btn.classList.add("btn-thumb-click-pulse");
            setTimeout(() => btn.classList.remove("btn-thumb-click-pulse"), 250);
        }

        if (this.isFaceOverlayEnabled) {
            const vid = this.el("source-video");
            if (vid && vid.paused && !this.isReversing) {
                this.updateFacesOverlay();
            }
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Detecção Facial no Source: Ativada", "info");
            }
        } else {
            this.clearFacesOverlay();
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Detecção Facial no Source: Desativada", "info");
            }
        }
    }

    updateFaceOverlayButtonUI() {
        const btn = this.el("btn-source-toggle-faces");
        if (!btn) return;

        const isEnabled = !!this.isFaceOverlayEnabled;
        btn.classList.toggle("active", isEnabled);
        btn.setAttribute("aria-pressed", isEnabled ? "true" : "false");

        let shortcut = "Ctrl+Alt+B";
        try {
            if (typeof KEYMAP_SERVICE !== "undefined" && typeof KEYMAP_SERVICE.getShortcutDisplay === "function") {
                const s = KEYMAP_SERVICE.getShortcutDisplay("ai.toggle_source_face_overlay");
                if (s) shortcut = s;
            }
        } catch (_) {}

        const tip = isEnabled
            ? `Detecção Facial no Source: Ativada [${shortcut}] — Clique para desativar`
            : `Detecção Facial no Source: Desativada [${shortcut}] — Clique para ativar`;

        btn.setAttribute("data-tooltip", tip);
        btn.title = tip;
    }

    setAltPeek(active) {
        if (this._isAltPeekActive === active) return;
        this._isAltPeekActive = !!active;

        if (this._isAltPeekActive) {
            if (!this.isFaceOverlayEnabled) {
                this.updateFacesOverlay();
            }
        } else {
            if (!this.isFaceOverlayEnabled) {
                this.clearFacesOverlay();
            }
        }
    }

    updateFacesOverlay() {
        if (!this.isFaceOverlayEnabled && !this._isAltPeekActive) {
            this.clearFacesOverlay();
            return;
        }
        const vid = this.el("source-video");
        if (!vid || !vid.src) {
            this.clearFacesOverlay();
            return;
        }

        if (vid.paused || this._isAltPeekActive) {
            if (!this.overlayContainer) {
                this.createOverlayContainer();
            }
            if (this.overlayContainer) {
                this.overlayContainer.style.display = "block";
                this.updateOverlaySize();

                const currentTime = vid.currentTime;
                const tolerance = 5.0;

                if (!this.videoFaces || this.videoFaces.length === 0) {
                    this.renderFaces([]);
                    return;
                }

                let bestTimestamp = null;
                let minDiff = Infinity;
                for (const face of this.videoFaces) {
                    const diff = Math.abs(face.timestamp - currentTime);
                    if (diff < minDiff) {
                        minDiff = diff;
                        bestTimestamp = face.timestamp;
                    }
                }

                if (bestTimestamp !== null && minDiff <= tolerance) {
                    const frameFaces = this.videoFaces.filter(face => Math.abs(face.timestamp - bestTimestamp) < 0.1);
                    this.renderFaces(frameFaces);
                } else {
                    this.renderFaces([]);
                }
            }
        } else {
            this.clearFacesOverlay();
        }
    }

    renderFaces(frameFaces) {
        const mapped = (frameFaces || []).map(f => ({ ...f, is_legacy_xywh: true }));
        return this.renderGroundingBoxes(mapped);
    }

    /**
     * Renderiza caixas delimitadoras de grounding (Gemini Canonical [ymin, xmin, ymax, xmax] 0-1000)
     * para pessoas e adereços cenográficos (props/objetos) no overlay do player.
     * Clicar em qualquer caixa dispara busca semântica instantânea (Click-to-Search Grounding) no acervo.
     */
    renderGroundingBoxes(detections = []) {
        if (!this.overlayContainer) return;
        
        const oldBoxes = this.overlayContainer.querySelectorAll(".face-box, .grounding-box");
        oldBoxes.forEach(box => box.remove());

        const cWidth = this.overlayContainer.clientWidth || 1000;
        const cHeight = this.overlayContainer.clientHeight || 1000;

        detections.forEach(item => {
            // Ignora descartes e falsos positivos rotulados como Não Relevante / Não é Rosto
            if (item.name === "Não Relevante" || item.name === "Não é Rosto" || item.status === "rejected" || item.rejected) {
                return;
            }

            const rawBox = item.box_2d || item.bounding_box || item.box;
            if (!rawBox || rawBox.length !== 4) return;

            // Suporte automático a caixas legadas de face [x, y, w, h] vs Gemini Canonical [ymin, xmin, ymax, xmax]
            const isLegacyXywh = item.is_legacy_xywh ?? item.is_xywh ?? (item.box_2d ? false : (item.is_canonical ? false : true));
            const pBox = canonical_to_pixel_box(rawBox, cWidth, cHeight, isLegacyXywh);
            const isProp = item.type === "prop" || item.entity_type === "prop" || item.category === "prop" || item.is_object;
            const label = item.name || item.label || item.object_name || (isProp ? "Objeto" : "Quem é?");
            const entityType = isProp ? "prop" : "person";

            const boxDiv = document.createElement("div");
            boxDiv.className = isProp ? "grounding-box prop-box" : "face-box grounding-box person-box";
            boxDiv.style.position = "absolute";
            boxDiv.style.left = `${pBox.leftPct}%`;
            boxDiv.style.top = `${pBox.topPct}%`;
            boxDiv.style.width = `${pBox.widthPct}%`;
            boxDiv.style.height = `${pBox.heightPct}%`;
            boxDiv.style.boxSizing = "border-box";
            boxDiv.style.cursor = "pointer";
            boxDiv.style.pointerEvents = "auto";
            boxDiv.style.transition = "all 0.15s ease";
            
            // Design System Styling (Seamless & Glassmorphic)
            if (isProp) {
                boxDiv.style.border = "1.5px solid rgba(16, 185, 129, 0.75)";
                boxDiv.style.background = "rgba(16, 185, 129, 0.08)";
            } else {
                boxDiv.style.border = "1.5px solid rgba(6, 182, 212, 0.75)";
                boxDiv.style.background = "rgba(6, 182, 212, 0.08)";
            }
            boxDiv.title = (label === "Quem é?" || label === "Objeto")
                ? "Clique com botão direito para identificar"
                : `Clique para buscar cenas com "${label}" no acervo (ou botão direito para editar)`;

            // Floating Name Tag (Outfit 10px, dark background)
            // Desacoplado de .face-name-tag para evitar colisão com bottom:-22px e distorção de altura
            const isNearTop = pBox.topPct < 4;
            const nameTag = document.createElement("span");
            nameTag.className = isNearTop ? "grounding-name-tag is-near-top" : "grounding-name-tag";
            nameTag.style.cssText = `
                position: absolute;
                ${isNearTop ? "top: 2px; left: 2px; transform: none;" : "top: -2px; left: 0; transform: translateY(-100%);"}
                bottom: auto !important;
                height: auto !important;
                background: var(--t-surface-2, rgba(18, 18, 24, 0.95));
                color: ${isProp ? "#6ee7b7" : "#67e8f9"};
                font-family: 'Outfit', sans-serif;
                font-size: var(--fs-10);
                padding: 1px 5px;
                border-radius: 3px;
                white-space: nowrap;
                pointer-events: none;
                box-shadow: 0 2px 6px rgba(0,0,0,0.5);
                border: 1px solid ${isProp ? "rgba(16, 185, 129, 0.3)" : "rgba(6, 182, 212, 0.3)"};
            `;
            nameTag.textContent = label;
            boxDiv.appendChild(nameTag);

            // Click-to-Search Grounding Dispatcher
            boxDiv.addEventListener("click", async (e) => {
                e.stopPropagation();

                // Micro-interação tátil de pulso (Design System Seção V.12)
                boxDiv.classList.add("btn-thumb-click-pulse");
                setTimeout(() => boxDiv.classList.remove("btn-thumb-click-pulse"), 250);

                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast(`Buscando cenas com "${label}" no acervo...`, "info");
                }

                // Dispara evento global de busca semântica por grounding
                const canonicalBox = [pBox.ymin, pBox.xmin, pBox.ymax, pBox.xmax];
                STATE.emit("groundingSearchRequested", {
                    query: label,
                    entityType,
                    box: canonicalBox,
                    videoId: STATE.activeVideo?.id
                });

                // Atualiza campos de busca na biblioteca ou chat copilot se presentes
                if (typeof document !== "undefined") {
                    const searchInput = document.getElementById("search-input") || document.getElementById("library-search");
                    if (searchInput) {
                        searchInput.value = label;
                        searchInput.dispatchEvent(new Event("input", { bubbles: true }));
                    }

                    const chatInput = document.getElementById("chat-input");
                    if (chatInput) {
                        chatInput.value = `Encontre todas as cenas do projeto contendo ${label}`;
                    }
                }
            });

            // Se for pessoa e clicar com botão direito, permite anotação/rotulação de face
            boxDiv.addEventListener("contextmenu", async (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!isProp && item.id) {
                    let speakers = [];
                    try {
                        speakers = await CapIAuAPI.fetchProjectSpeakers(STATE.currentProjectId);
                    } catch (err) {
                        console.warn("Erro ao carregar speakers:", err);
                    }
                    const name = await showAnnotationModal(speakers, item.name || "");
                    if (name) {
                        const trimmedName = name.trim();
                        const res = await CapIAuAPI.labelFace(item.id, trimmedName);
                        await FaceManager.handleLabelResponse(res, item.id, async () => {
                            if (STATE.activeVideo) {
                                const faces = await CapIAuAPI.fetchVideoFaces(STATE.activeVideo.id);
                                this.videoFaces = faces || [];
                                this.updateFacesOverlay();
                            }
                        });
                    }
                }
            });

            this.overlayContainer.appendChild(boxDiv);
        });
    }

    clearFacesOverlay() {
        if (this.overlayContainer) {
            this.overlayContainer.style.display = "none";
            const oldBoxes = this.overlayContainer.querySelectorAll(".face-box, .grounding-box");
            oldBoxes.forEach(box => box.remove());
        }
    }

    onMouseDown(e) {
        window.activeFocusedPlayer = "source";
        console.log("[Player] Foco do teclado definido para SOURCE via overlay mousedown");
        if (e.target.closest(".face-box")) return;

        e.preventDefault();
        e.stopPropagation();

        const rect = this.overlayContainer.getBoundingClientRect();
        this.startX = e.clientX - rect.left;
        this.startY = e.clientY - rect.top;
        this.isDrawing = true;

        this.drawingBox = document.createElement("div");
        this.drawingBox.className = "face-box overlap-bubble";
        this.drawingBox.style.border = "2px dashed var(--accent)";
        this.drawingBox.style.background = "rgba(6, 182, 212, 0.1)";
        this.drawingBox.style.left = `${this.startX}px`;
        this.drawingBox.style.top = `${this.startY}px`;
        this.drawingBox.style.width = "0px";
        this.drawingBox.style.height = "0px";
        this.overlayContainer.appendChild(this.drawingBox);

        this.mouseMoveHandler = (ev) => this.onMouseMove(ev);
        this.mouseUpHandler = (ev) => this.onMouseUp(ev);

        // No documento do clique: com o Source numa janela destacada, o mouse anda lá. Ouvindo aqui,
        // o soltar nunca chegava, a caixa ficava presa e esticava ao passar pela janela principal.
        this.drawingDoc = this.overlayContainer.ownerDocument || document;
        this.drawingDoc.addEventListener("mousemove", this.mouseMoveHandler);
        this.drawingDoc.addEventListener("mouseup", this.mouseUpHandler);
    }

    onMouseMove(e) {
        if (!this.isDrawing || !this.drawingBox) return;

        const rect = this.overlayContainer.getBoundingClientRect();
        const currentX = Math.max(0, Math.min(e.clientX - rect.left, rect.width));
        const currentY = Math.max(0, Math.min(e.clientY - rect.top, rect.height));

        const left = Math.min(this.startX, currentX);
        const top = Math.min(this.startY, currentY);
        const width = Math.abs(this.startX - currentX);
        const height = Math.abs(this.startY - currentY);

        this.drawingBox.style.left = `${left}px`;
        this.drawingBox.style.top = `${top}px`;
        this.drawingBox.style.width = `${width}px`;
        this.drawingBox.style.height = `${height}px`;
    }

    async onMouseUp(e) {
        if (!this.isDrawing) return;
        this.isDrawing = false;

        const doc = this.drawingDoc || document;
        doc.removeEventListener("mousemove", this.mouseMoveHandler);
        doc.removeEventListener("mouseup", this.mouseUpHandler);

        if (!this.drawingBox) return;

        const rect = this.overlayContainer.getBoundingClientRect();
        const finalWidth = parseFloat(this.drawingBox.style.width);
        const finalHeight = parseFloat(this.drawingBox.style.height);
        const finalLeft = parseFloat(this.drawingBox.style.left);
        const finalTop = parseFloat(this.drawingBox.style.top);

        this.drawingBox.remove();
        this.drawingBox = null;

        if (finalWidth < 15 || finalHeight < 15) {
            window.activeFocusedPlayer = "source";
            console.log("[Player] Foco do teclado definido para SOURCE via overlay click");
            
            const now = Date.now();
            const lastClick = this.lastOverlayClick || 0;
            this.lastOverlayClick = now;
            
            if (now - lastClick < 300) {
                if (this.clickTimeout) {
                    clearTimeout(this.clickTimeout);
                    this.clickTimeout = null;
                }
                const btnExpand = this.el("btn-expand-source");
                if (btnExpand) btnExpand.click();
            } else {
                this.clickTimeout = setTimeout(() => {
                    this.clickTimeout = null;
                    const vid = this.el("source-video");
                    if (vid && vid.src) {
                        if (vid.paused) vid.play(); else vid.pause();
                        const btnPlay = this.el("btn-source-play");
                        if (btnPlay) {
                            btnPlay.innerHTML = vid.paused
                                ? `<i class="fa-solid fa-play"></i>`
                                : `<i class="fa-solid fa-pause"></i>`;
                        }
                    }
                }, 220);
            }
            return;
        }

        const x = finalLeft / rect.width;
        const y = finalTop / rect.height;
        const w = finalWidth / rect.width;
        const h = finalHeight / rect.height;

        let speakers = [];
        try {
            speakers = await CapIAuAPI.fetchProjectSpeakers(STATE.currentProjectId);
        } catch (err) {
            console.warn("Erro ao buscar speakers:", err);
        }

        const name = await showAnnotationModal(speakers, "");
        if (name && STATE.activeVideo) {
            const trimmedName = name.trim();
            if (trimmedName) {
                try {
                    const vid = this.el("source-video");
                    const payload = {
                        project_id: STATE.currentProjectId,
                        video_id: STATE.activeVideo.id,
                        timestamp: vid ? vid.currentTime : 0,
                        bounding_box: [x, y, w, h],
                        name: trimmedName
                    };

                    const res = await CapIAuAPI.addManualFace(payload);
                    if (res && res.status === "success") {
                        const faces = await CapIAuAPI.fetchVideoFaces(STATE.activeVideo.id);
                        this.videoFaces = faces || [];
                        this.updateFacesOverlay();
                    }
                } catch (err) {
                    console.error("Erro ao salvar:", err);
                }
            }
        }
    }
}

let _observedWrapper = null;
let _viewportResizeObserver = null;
let _scrollbarFadeTimeout = null;

export function showProgramScrollbarsTemporarily() {
    const scrollbarV = getActiveElement("program-scrollbar-v");
    const scrollbarH = getActiveElement("program-scrollbar-h");
    if (scrollbarV) scrollbarV.classList.add("visible");
    if (scrollbarH) scrollbarH.classList.add("visible");

    if (_scrollbarFadeTimeout) clearTimeout(_scrollbarFadeTimeout);
    _scrollbarFadeTimeout = setTimeout(() => {
        if (scrollbarV) scrollbarV.classList.remove("visible");
        if (scrollbarH) scrollbarH.classList.remove("visible");
    }, 1200);
}

export function updateProgramScrollbars() {
    const wrapper = getActiveElement("program-video-wrapper");
    const scrollbarV = getActiveElement("program-scrollbar-v");
    const scrollbarH = getActiveElement("program-scrollbar-h");
    const thumbV = getActiveElement("program-scrollbar-v-thumb");
    const thumbH = getActiveElement("program-scrollbar-h-thumb");
    if (!wrapper || !scrollbarV || !scrollbarH || !thumbV || !thumbH) return;

    const tw = TIMELINE_STATE?.width || 1920;
    const th = TIMELINE_STATE?.height || 1080;
    const PAD = 16;

    const availW = Math.max(0, wrapper.clientWidth - PAD * 2);
    const availH = Math.max(0, wrapper.clientHeight - PAD * 2);
    const fitScale = (availW > 0 && availH > 0) ? Math.min(availW / tw, availH / th) : 0.5;

    const zoom = TIMELINE_STATE?.previewZoom || "fit";
    const scale = (zoom === "fit") ? fitScale : Number(zoom);

    const vW = Math.round(tw * scale);
    const vH = Math.round(th * scale);
    const wW = wrapper.clientWidth;
    const wH = wrapper.clientHeight;

    const overflowX = vW > wW + 2;
    const overflowY = vH > wH + 2;

    scrollbarV.style.display = overflowY ? "block" : "none";
    scrollbarH.style.display = overflowX ? "block" : "none";

    scrollbarV.classList.toggle("active", overflowY);
    scrollbarH.classList.toggle("active", overflowX);

    const panX = TIMELINE_STATE?.previewPanX || 0;
    const panY = TIMELINE_STATE?.previewPanY || 0;

    if (overflowY) {
        const maxPanY = (vH - wH) / 2;
        const normY = maxPanY > 0 ? (panY + maxPanY) / (2 * maxPanY) : 0.5;
        const thumbFracH = Math.max(0.15, Math.min(1, wH / vH));
        const trackH = scrollbarV.clientHeight || wH;
        const thumbH_px = Math.max(16, Math.round(trackH * thumbFracH));
        const top_px = Math.round((1 - normY) * (trackH - thumbH_px));
        thumbV.style.height = `${thumbH_px}px`;
        thumbV.style.transform = `translateY(${top_px}px)`;
    }

    if (overflowX) {
        const maxPanX = (vW - wW) / 2;
        const normX = maxPanX > 0 ? (panX + maxPanX) / (2 * maxPanX) : 0.5;
        const thumbFracW = Math.max(0.15, Math.min(1, wW / vW));
        const trackW = scrollbarH.clientWidth || wW;
        const thumbW_px = Math.max(16, Math.round(trackW * thumbFracW));
        const left_px = Math.round((1 - normX) * (trackW - thumbW_px));
        thumbH.style.width = `${thumbW_px}px`;
        thumbH.style.transform = `translateX(${left_px}px)`;
    }
}

export function updateProgramMinimap() {
    const wrapper = getActiveElement("program-video-wrapper");
    const minimap = getActiveElement("program-player-minimap");
    const canvas = getActiveElement("program-minimap-canvas");
    const rectEl = getActiveElement("program-minimap-rect");
    if (!wrapper || !minimap || !canvas || !rectEl) return;

    const tw = TIMELINE_STATE?.width || 1920;
    const th = TIMELINE_STATE?.height || 1080;
    const PAD = 16;

    const availW = Math.max(0, wrapper.clientWidth - PAD * 2);
    const availH = Math.max(0, wrapper.clientHeight - PAD * 2);
    const fitScale = (availW > 0 && availH > 0) ? Math.min(availW / tw, availH / th) : 0.5;

    const zoom = TIMELINE_STATE?.previewZoom || "fit";
    const scale = (zoom === "fit") ? fitScale : Number(zoom);

    const vW = Math.round(tw * scale);
    const vH = Math.round(th * scale);
    const wW = wrapper.clientWidth;
    const wH = wrapper.clientHeight;

    const hasOverflow = (vW > wW + 2) || (vH > wH + 2);

    if (!hasOverflow) {
        minimap.style.display = "none";
        return;
    }

    minimap.style.display = "block";

    // Renderiza quadro no canvas do minimapa
    const ctx = canvas.getContext ? canvas.getContext("2d") : null;
    if (ctx) {
        const mw = canvas.width;
        const mh = canvas.height;
        ctx.fillStyle = themeColor("surface-1", "#0a080e");
        ctx.fillRect(0, 0, mw, mh);

        const aspect = tw / th;
        const mAspect = mw / mh;
        let dw, dh, dx, dy;
        if (aspect > mAspect) {
            dw = mw;
            dh = mw / aspect;
            dx = 0;
            dy = (mh - dh) / 2;
        } else {
            dh = mh;
            dw = mh * aspect;
            dx = (mw - dw) / 2;
            dy = 0;
        }

        let frameDrawn = false;
        const collectVisibleMedia = (prefixIds, extraPrefix, checkReady) => {
            const seen = new Set();
            const out = [];
            for (const id of prefixIds) {
                const el = getActiveElement(id);
                if (el && !seen.has(el)) {
                    seen.add(el);
                    out.push(el);
                }
            }
            if (typeof document !== "undefined") {
                const doc = out[0]?.ownerDocument || document;
                doc.querySelectorAll(`[id^="${extraPrefix}"]`).forEach(el => {
                    if (!seen.has(el)) {
                        seen.add(el);
                        out.push(el);
                    }
                });
            }
            return out.filter(el => el.style.display !== "none" && checkReady(el));
        };

        const activePhotos = collectVisibleMedia(
            ["program-player-photo", "program-player-photo-b"],
            "program-player-photo-",
            el => el.complete && el.naturalWidth > 0
        );
        const activeVids = collectVisibleMedia(
            ["program-video-a", "program-video-b", "program-video-c", "program-video-d"],
            "program-video-extra-",
            el => el.readyState >= 2
        );
        const visualCandidates = [...activePhotos, ...activeVids]
            .sort((a, b) => (Number(b.style.zIndex || 0) - Number(a.style.zIndex || 0)));

        for (const el of visualCandidates) {
            try {
                ctx.drawImage(el, dx, dy, dw, dh);
                frameDrawn = true;
                break;
            } catch (_) {}
        }

        if (!frameDrawn) {
            ctx.fillStyle = themeColor("surface-3", "#16121f");
            ctx.fillRect(dx, dy, dw, dh);
            ctx.strokeStyle = "rgba(168, 85, 247, 0.4)";
            ctx.lineWidth = 1;
            ctx.strokeRect(dx + 0.5, dy + 0.5, dw - 1, dh - 1);
        }

        // Posiciona e dimensiona o retângulo indicador de enquadramento
        const panX = TIMELINE_STATE?.previewPanX || 0;
        const panY = TIMELINE_STATE?.previewPanY || 0;

        const visFracW = Math.min(1, wW / vW);
        const visFracH = Math.min(1, wH / vH);

        const rectW = Math.max(6, Math.min(dw, visFracW * dw));
        const rectH = Math.max(6, Math.min(dh, visFracH * dh));

        const normCenterX = 0.5 - (panX / (tw * scale));
        const normCenterY = 0.5 - (panY / (th * scale));

        let rectLeft = dx + (normCenterX * dw) - (rectW / 2);
        let rectTop = dy + (normCenterY * dh) - (rectH / 2);

        rectLeft = Math.max(dx, Math.min(dx + dw - rectW, rectLeft));
        rectTop = Math.max(dy, Math.min(dy + dh - rectH, rectTop));

        rectEl.style.left = `${Math.round(rectLeft)}px`;
        rectEl.style.top = `${Math.round(rectTop)}px`;
        rectEl.style.width = `${Math.round(rectW)}px`;
        rectEl.style.height = `${Math.round(rectH)}px`;
    }
}

export function syncProgramViewport() {
    const wrapper = getActiveElement("program-video-wrapper");
    const viewport = getActiveElement("program-player-viewport");
    if (!wrapper || !viewport) return;

    if (typeof ResizeObserver !== "undefined") {
        if (_observedWrapper !== wrapper) {
            if (_viewportResizeObserver) {
                _viewportResizeObserver.disconnect();
            }
            _observedWrapper = wrapper;
            _viewportResizeObserver = new ResizeObserver(() => {
                syncProgramViewport();
            });
            _viewportResizeObserver.observe(wrapper);
        }
    }

    const tw = TIMELINE_STATE?.width || 1920;
    const th = TIMELINE_STATE?.height || 1080;
    const PAD = 16;

    const availW = Math.max(0, wrapper.clientWidth - PAD * 2);
    const availH = Math.max(0, wrapper.clientHeight - PAD * 2);
    const fitScale = (availW > 0 && availH > 0) ? Math.min(availW / tw, availH / th) : 0.5;

    const zoom = TIMELINE_STATE?.previewZoom || "fit";
    const scale = (zoom === "fit") ? fitScale : Number(zoom);

    const vW = Math.round(tw * scale);
    const vH = Math.round(th * scale);

    const tamanhoMudou = viewport.style.width !== `${vW}px` || viewport.style.height !== `${vH}px`;
    viewport.style.width = `${vW}px`;
    viewport.style.height = `${vH}px`;
    // Títulos escalam com o monitor (tituloRender.js): avisar para redesenhar na escala nova.
    if (tamanhoMudou) STATE.emit("programViewportResized", { width: vW, height: vH });

    // Limites e translação de pan
    const wW = wrapper.clientWidth;
    const wH = wrapper.clientHeight;
    const maxPanX = Math.max(0, (vW - wW) / 2);
    const maxPanY = Math.max(0, (vH - wH) / 2);

    let panX = TIMELINE_STATE?.previewPanX || 0;
    let panY = TIMELINE_STATE?.previewPanY || 0;

    if (vW <= wW) panX = 0; else panX = Math.max(-maxPanX, Math.min(maxPanX, panX));
    if (vH <= wH) panY = 0; else panY = Math.max(-maxPanY, Math.min(maxPanY, panY));

    if (TIMELINE_STATE) {
        TIMELINE_STATE.previewPanX = panX;
        TIMELINE_STATE.previewPanY = panY;
    }

    viewport.style.transform = `translate(-50%, -50%) translate3d(${panX}px, ${panY}px, 0px)`;

    updateProgramMinimap();
    updateProgramScrollbars();
    syncSafeMarginsOverlay();
}

/**
 * Constrói o markup SVG vetorial para as Margens de Segurança (Action Safe 90%, Title Safe 80%,
 * Cruz Central, Grade dos Terços) e Máscaras de Proporção (16:9, 9:16, 1:1, 2.39:1, 4:5, 4:3).
 */
export function buildSafeMarginsSVGMarkup(width = 1920, height = 1080, config = {}) {
    const geo = computeSafeMarginsGeometry(width, height, config);
    const W = geo.width;
    const H = geo.height;
    const cfg = geo.config;
    const fontSize = Math.max(10, Math.round(Math.min(W, H) * 0.018));
    const pad = Math.max(4, Math.round(fontSize * 0.45));

    const parts = [];
    parts.push(
        `<svg class="safe-margins-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" data-aspect-mask="${geo.aspectMask.key}" data-mask-type="${geo.aspectMask.maskType}">`
    );

    // 1. Máscara de Proporção (Barras Letterbox / Pillarbox + Moldura Ativa)
    if (geo.aspectMask.hasMask) {
        for (const bar of geo.aspectMask.bars) {
            parts.push(
                `<rect class="safe-mask-bar" data-mask-side="${bar.side}" x="${bar.x.toFixed(2)}" y="${bar.y.toFixed(2)}" width="${bar.width.toFixed(2)}" height="${bar.height.toFixed(2)}" fill-opacity="${geo.aspectMask.opacity}" />`
            );
        }
        const ar = geo.aspectMask.activeRect;
        parts.push(
            `<rect class="safe-mask-border" data-mask-active-rect="true" x="${ar.x.toFixed(2)}" y="${ar.y.toFixed(2)}" width="${ar.width.toFixed(2)}" height="${ar.height.toFixed(2)}" />`
        );
        parts.push(
            `<text class="safe-guide-label is-aspect-badge" data-safe-label="aspect" x="${(ar.right - pad * 1.4).toFixed(2)}" y="${(ar.y + fontSize * 1.3).toFixed(2)}" text-anchor="end" font-size="${fontSize}px">${geo.aspectMask.shortLabel}</text>`
        );
    }

    // 2. Grade da Regra dos Terços (3x3)
    if (cfg.ruleOfThirds) {
        for (const vLine of geo.ruleOfThirds.verticals) {
            parts.push(
                `<line class="safe-thirds-line" data-thirds="v" x1="${vLine.x.toFixed(2)}" y1="${vLine.y1.toFixed(2)}" x2="${vLine.x.toFixed(2)}" y2="${vLine.y2.toFixed(2)}" />`
            );
        }
        for (const hLine of geo.ruleOfThirds.horizontals) {
            parts.push(
                `<line class="safe-thirds-line" data-thirds="h" x1="${hLine.x1.toFixed(2)}" y1="${hLine.y.toFixed(2)}" x2="${hLine.x2.toFixed(2)}" y2="${hLine.y.toFixed(2)}" />`
            );
        }
    }

    // 3. Action Safe (90%)
    if (cfg.actionSafe !== false) {
        const a = geo.actionSafe;
        parts.push(
            `<rect class="safe-box-action" data-safe-zone="action-90" data-coverage="0.9" x="${a.x.toFixed(2)}" y="${a.y.toFixed(2)}" width="${a.width.toFixed(2)}" height="${a.height.toFixed(2)}" />`
        );
        parts.push(
            `<text class="safe-guide-label is-action-safe" data-safe-label="action-90" x="${(a.x + pad).toFixed(2)}" y="${(a.y + fontSize * 1.15).toFixed(2)}" font-size="${fontSize}px">90%</text>`
        );
    }

    // 4. Title Safe (80%)
    if (cfg.titleSafe !== false) {
        const t = geo.titleSafe;
        parts.push(
            `<rect class="safe-box-title" data-safe-zone="title-80" data-coverage="0.8" x="${t.x.toFixed(2)}" y="${t.y.toFixed(2)}" width="${t.width.toFixed(2)}" height="${t.height.toFixed(2)}" />`
        );
        parts.push(
            `<text class="safe-guide-label is-title-safe" data-safe-label="title-80" x="${(t.x + pad).toFixed(2)}" y="${(t.y + fontSize * 1.15).toFixed(2)}" font-size="${fontSize}px">80%</text>`
        );
    }

    // 5. Cruz Central (Center Crosshair)
    if (cfg.centerCross !== false) {
        const c = geo.centerCross;
        parts.push(`<g class="safe-center-cross" data-safe-zone="center-cross">`);
        parts.push(
            `<line class="safe-center-cross-line" data-axis="h" x1="${c.horizontal.x1.toFixed(2)}" y1="${c.horizontal.y1.toFixed(2)}" x2="${c.horizontal.x2.toFixed(2)}" y2="${c.horizontal.y2.toFixed(2)}" />`
        );
        parts.push(
            `<line class="safe-center-cross-line" data-axis="v" x1="${c.vertical.x1.toFixed(2)}" y1="${c.vertical.y1.toFixed(2)}" x2="${c.vertical.x2.toFixed(2)}" y2="${c.vertical.y2.toFixed(2)}" />`
        );
        parts.push(
            `<circle class="safe-center-cross-circle" cx="${c.cx.toFixed(2)}" cy="${c.cy.toFixed(2)}" r="${c.radius.toFixed(2)}" />`
        );
        parts.push(`</g>`);
    }

    parts.push(`</svg>`);
    return parts.join("");
}

/**
 * Sincroniza o botão, badge e overlay vetorial de Margens de Segurança no Program Player
 * (compatível com janelas popout via getActiveElement — Diretriz 6).
 */
export function syncSafeMarginsOverlay() {
    const enabled = Boolean(TIMELINE_STATE?.safeMarginsEnabled);
    const cfg = TIMELINE_STATE?.safeMarginsConfig || DEFAULT_SAFE_MARGINS_CONFIG;
    const tw = TIMELINE_STATE?.width || 1920;
    const th = TIMELINE_STATE?.height || 1080;

    const btn = getActiveElement("btn-program-safe-margins");
    const badge = getActiveElement("badge-program-safe-margins");
    const overlay = getActiveElement("program-safe-margins-overlay");

    const aspectKey = cfg.aspectMask || "none";
    const preset = SAFE_MARGINS_ASPECT_PRESETS[aspectKey] || SAFE_MARGINS_ASPECT_PRESETS.none;

    if (btn) {
        btn.classList.toggle("active", enabled);
        btn.setAttribute("aria-pressed", String(enabled));
        const statusStr = enabled ? "Ativo" : "Inativo";
        const maskStr = aspectKey !== "none" ? ` · Máscara ${preset.shortLabel}` : "";
        btn.setAttribute(
            "data-tooltip",
            `Margens de Segurança (${statusStr}${maskStr}) — Action 90% / Title 80% / Cruz Central [Ctrl+Shift+G] · Clique direito ou seta para opções`
        );
    }

    if (badge) {
        if (aspectKey !== "none") {
            badge.textContent = preset.shortLabel;
            badge.style.display = "inline-flex";
        } else {
            badge.textContent = "";
            badge.style.display = "none";
        }
    }

    if (!overlay) return;

    if (!enabled) {
        overlay.style.display = "none";
        return;
    }

    overlay.style.display = "block";
    const renderKey = `${tw}x${th}:${JSON.stringify(cfg)}`;
    if (overlay._lastSafeMarginsKey !== renderKey || !overlay.innerHTML) {
        overlay._lastSafeMarginsKey = renderKey;
        overlay.innerHTML = buildSafeMarginsSVGMarkup(tw, th, cfg);
    }
}

// Tolerância (s) para considerar que um buffer já está no ponto certo da mídia e portanto
// pode emendar no clipe seguinte sem seek. Precisa ser maior que a banda da correção de
// deriva (0.08 s), senão toda emenda de razor cut viraria um seek e travaria o decoder.
const BUFFER_CONTINUITY_TOLERANCE = 0.1;

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * 2. PROGRAM PLAYER - MONITOR DE PROGRAMA / TIMELINE (DIREITA)
 * ─────────────────────────────────────────────────────────────────────────────
 */
export class ProgramPlayer {
    constructor() {
        this.isPlaying = false;
        this.playRequest = null;
        this.speedsForward = [1.0, 2.0, 4.0, 8.0, 16.0];
        this.speedsReverse = [-1.0, -2.0, -4.0, -8.0, -16.0];
        this.jklState = 'K';
        this.jklIndex = 0;
        this.playbackSpeed = 1.0;
        this.isPlayInOut = false;
        this._osdTimeout = null;
        this._settingManualTransformFromPreview = false;
        this._meterUiState = {
            clipLatched: false,
            peakHoldPctL: 0,
            peakHoldPctR: 0,
            peakHoldUntilL: 0,
            peakHoldUntilR: 0,
            boundClipEl: null,
            boundResizerEl: null,
            boundMeterDblEl: null,
            boundRestoreEl: null,
            meterWidth: AUDIO_METER_DEFAULT_WIDTH,
            meterCollapsed: false,
            meterLayoutLoaded: false
        };
        this.textOverlayManager = (typeof PlayerTextOverlayManager === "function") ? new PlayerTextOverlayManager() : { init: () => {}, render: () => {} };
        this.init();
    }

    el(id) {
        return getActiveElement(id);
    }

    init() {
        this._vincularBotaoClipMedidor();
        this._vincularControlesMedidor();
        if (this.textOverlayManager && typeof this.textOverlayManager.init === "function") {
            this.textOverlayManager.init();
        }
        // Redesenha e sincroniza o player sempre que a timeline muda
        STATE.on("timelineCutsUpdated", () => {
            this.syncVideoToPlayhead();
            this.updateMarkersUI();
        });
        STATE.on("timelineRestored", () => {
            this.syncVideoToPlayhead();
            this.updateMarkersUI();
        });

        // Troca de aba de sequência (Estágio 2D / Task 25): pausa reprodução, limpa claim
        // dos decoders para evitar frame/áudio residual da sequência anterior e recompõe o Program.
        STATE.on("activeSequenceChanged", () => {
            if (this.isPlaying) {
                this.pause();
            }
            try {
                this._videoPool().forEach(el => {
                    if (!el) return;
                    if (!el.paused && typeof el.pause === "function") el.pause();
                    if (el.dataset) el.dataset.activeClipId = "";
                    el._pendingSeekTarget = null;
                });
                const audioPool = typeof this._audioPool === "function" ? this._audioPool() : [];
                audioPool.forEach(el => {
                    if (!el) return;
                    if (!el.paused && typeof el.pause === "function") el.pause();
                    if (el.dataset) el.dataset.activeClipId = "";
                });
                if (this._audioTrackPools && typeof this._audioTrackPools.forEach === "function") {
                    this._audioTrackPools.forEach(pair => {
                        [pair?.a, pair?.b].forEach(el => {
                            if (!el) return;
                            if (!el.paused && typeof el.pause === "function") el.pause();
                            if (el.dataset) el.dataset.activeClipId = "";
                        });
                    });
                }
            } catch (_) {}
            const rcCanvas = this.el("program-player-render-cache");
            if (rcCanvas && typeof RENDER_CACHE_MANAGER !== "undefined" && RENDER_CACHE_MANAGER && !RENDER_CACHE_MANAGER.hasFrame(TIMELINE_STATE.playheadFrame || 0)) {
                rcCanvas.style.display = "none";
            }
            syncProgramViewport();
            this.syncVideoToPlayhead();
            this.updateMarkersUI();
        });

        // Escuta mudanças manuais da agulha (scrubbing)
        STATE.on("timelinePlayheadChanged", () => this.syncVideoToPlayhead());

        // Escuta mudanças de pontos In/Out e Loop
        STATE.on("timelineInOutChanged", () => this.updateMarkersUI());
        STATE.on("timelineLoopChanged", (isLoop) => this.updateLoopButtonUI(isLoop));

        // Fotos podem carregar depois da timeline: recompõe quando a lista chega
        STATE.on("photosUpdated", () => this.syncVideoToPlayhead());

        // Sincroniza o viewport caso as propriedades ou zoom de preview mudem
        STATE.on("timelinePropertiesChanged", () => syncProgramViewport());
        STATE.on("previewZoomChanged", () => syncProgramViewport());

        // Atualiza o overlay de transformações quando a seleção muda
        STATE.on("timelineSelectionChanged", () => {
            if (!this._settingManualTransformFromPreview) {
                TIMELINE_STATE.setManualTransformClipId(null);
            }
            this.syncVideoToPlayhead();
        });

        // Atualiza reativamente ao alternar o modo de alças automáticas
        STATE.on("timelineAutoTransformOverlayChanged", () => {
            this.syncTransformOverlay();
        });

        // Botão de alternar modo de transformação no header do Program Player
        const btnTransformMode = this.el("btn-toggle-auto-transform");
        if (btnTransformMode) {
            const updateTransformBtnUI = (isAuto) => {
                btnTransformMode.classList.toggle("active", !!isAuto);
                btnTransformMode.setAttribute(
                    "data-tooltip",
                    isAuto
                        ? "Modo de Alças: Automático (Exibindo sempre ao selecionar clipe) — Clique para alternar para Manual (Ctrl+Clique)"
                        : "Modo de Alças: Manual (Padrão: Ctrl+Clique no vídeo para exibir) — Clique para ativar modo Automático"
                );
            };
            updateTransformBtnUI(TIMELINE_STATE.autoTransformOverlay);
            btnTransformMode.addEventListener("click", () => {
                const next = TIMELINE_STATE.toggleAutoTransformOverlay();
                updateTransformBtnUI(next);
                if (window.showToast) {
                    window.showToast(
                        next
                            ? "Alças de Transformação: Automático (ao selecionar clipe)"
                            : "Alças de Transformação: Manual (Ctrl+Clique no Preview)",
                        "info"
                    );
                }
            });
            STATE.on("timelineAutoTransformOverlayChanged", (isAuto) => updateTransformBtnUI(isAuto));
        }

        // Botão e Flyout de Margens de Segurança & Máscaras de Proporção (Task 24)
        this.initSafeMarginsControls();
        STATE.on("safeMarginsChanged", () => {
            syncSafeMarginsOverlay();
            this._refreshSafeMarginsFlyoutIfOpen();
        });
        syncSafeMarginsOverlay();

        // Botão Play Program
        const btnPlay = this.el("btn-program-play");
        if (btnPlay) btnPlay.addEventListener("click", () => this.togglePlay());

        // Botões de Entrada, Saída e Loop no Program Player
        const btnMarkIn = this.el("btn-program-mark-in");
        if (btnMarkIn) btnMarkIn.addEventListener("click", () => TIMELINE_STATE.setInPoint());

        const btnMarkOut = this.el("btn-program-mark-out");
        if (btnMarkOut) btnMarkOut.addEventListener("click", () => TIMELINE_STATE.setOutPoint());

        const btnClearInOut = this.el("btn-program-clear-in-out");
        if (btnClearInOut) btnClearInOut.addEventListener("click", () => TIMELINE_STATE.clearInOut());

        const btnMatchFrame = this.el("btn-match-frame");
        if (btnMatchFrame) {
            btnMatchFrame.addEventListener("click", () => {
                if (typeof window !== "undefined" && window.player && typeof window.player.matchFrameFromTimeline === "function") {
                    window.player.matchFrameFromTimeline();
                }
            });
        }

        const btnLoop = this.el("btn-program-loop");
        if (btnLoop) btnLoop.addEventListener("click", () => TIMELINE_STATE.toggleLoop());

        const btnPlayInOut = this.el("btn-program-play-in-out");
        if (btnPlayInOut) btnPlayInOut.addEventListener("click", () => this.playInOut());

        // Navegação de frames
        const btnPrev = this.el("btn-program-prev-frame");
        if (btnPrev) {
            btnPrev.addEventListener("click", () => {
                TIMELINE_STATE.setPlayheadFrame(Math.max(0, TIMELINE_STATE.playheadFrame - 1));
            });
        }

        const btnNext = this.el("btn-program-next-frame");
        if (btnNext) {
            btnNext.addEventListener("click", () => {
                const maxDur = this.getDurationFrames();
                TIMELINE_STATE.setPlayheadFrame(Math.min(maxDur, TIMELINE_STATE.playheadFrame + 1));
            });
        }

        // Scrubber
        const scrubber = this.el("program-scrubber-progress-bar");
        if (scrubber) {
            scrubber.addEventListener("click", (e) => this.seekScrubber(e));
            scrubber.addEventListener("mousedown", (e) => this.startScrubberDrag(e));
        }

        // Timecode Interativo do Program Player & Timeline (Task 11)
        const curTimeEl = this.el("program-current-time");
        if (curTimeEl) {
            this._interactiveProgramTimecode = setupInteractiveTimecode(
                curTimeEl,
                () => ({
                    currentFrame: TIMELINE_STATE?.playheadFrame || 0,
                    fps: TIMELINE_STATE?.fps || 24,
                    maxFrames: this.getDurationFrames() || null,
                    isSource: false
                }),
                (res) => this.jumpToFrame(res)
            );
        }

        const bindTimelineHeaderTimecode = () => {
            const timelineTcEl = getActiveElement("timeline-current-time");
            if (timelineTcEl) {
                const fpsVal = TIMELINE_STATE?.fps || 24;
                if (!timelineTcEl._timecodeInputActive) {
                    timelineTcEl.textContent = formatTimecode((TIMELINE_STATE?.playheadFrame || 0) / fpsVal, fpsVal);
                }
                if (!timelineTcEl._timecodeBound) {
                    timelineTcEl._timecodeBound = true;
                    this._interactiveTimelineTimecode = setupInteractiveTimecode(
                        timelineTcEl,
                        () => ({
                            currentFrame: TIMELINE_STATE?.playheadFrame || 0,
                            fps: TIMELINE_STATE?.fps || 24,
                            maxFrames: this.getDurationFrames() || null,
                            isSource: false
                        }),
                        (res) => this.jumpToFrame(res)
                    );
                }
            }

            const box = getActiveElement("timeline-timecode-box");
            if (box && !box._timecodeBoxBound) {
                box._timecodeBoxBound = true;
                box.style.cursor = "text";
                box.addEventListener("click", (e) => {
                    e.stopPropagation();
                    this.activateTimecodeInput("timeline");
                });
            }
        };
        this.bindTimelineHeaderTimecode = bindTimelineHeaderTimecode;
        bindTimelineHeaderTimecode();
        setTimeout(bindTimelineHeaderTimecode, 200);

        STATE.on("timelinePlayheadChanged", (frame) => {
            const curProgramEl = this.el("program-current-time");
            const curTimelineEl = getActiveElement("timeline-current-time");
            const fpsVal = TIMELINE_STATE?.fps || 24;
            const formattedTc = formatTimecode(frame / fpsVal, fpsVal);
            if (curProgramEl && !curProgramEl._timecodeInputActive) setTextIfChanged(curProgramEl, formattedTc);
            if (curTimelineEl && !curTimelineEl._timecodeInputActive) setTextIfChanged(curTimelineEl, formattedTc);
        });

        // Foco visual do teclado
        const panel = document.getElementById("program-player-panel");
        if (panel) {
            const setProgramFocus = () => {
                if (window.activeFocusedPlayer !== "program") {
                    window.activeFocusedPlayer = "program";
                    console.log("[Player] Foco do teclado definido para PROGRAM");
                }
            };
            panel.addEventListener("click", setProgramFocus, true);
            panel.addEventListener("mousedown", setProgramFocus, true);
        }

        STATE.on("playerPlayed", (sender) => {
            if (sender !== "program") {
                this.pause();
            }
        });

        // Inicializa controle de zoom livre, pan/scroll e minimapa
        this.initProgramZoomAndPan();
    }

    initSafeMarginsControls() {
        const bindButtons = () => {
            const btn = this.el("btn-program-safe-margins");
            const btnMenu = this.el("btn-program-safe-margins-menu");

            if (btn && !btn._safeMarginsBound) {
                btn._safeMarginsBound = true;
                btn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    const next = TIMELINE_STATE.toggleSafeMargins();
                    if (typeof window !== "undefined" && typeof window.showToast === "function") {
                        const aspect = TIMELINE_STATE.safeMarginsConfig?.aspectMask || "none";
                        const maskInfo = aspect !== "none" ? ` · Máscara ${aspect}` : "";
                        window.showToast(
                            next
                                ? `Margens de Segurança: Ativadas (90% / 80%${maskInfo})`
                                : "Margens de Segurança: Ocultas",
                            "info"
                        );
                    }
                });
                btn.addEventListener("contextmenu", (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    this.toggleSafeMarginsFlyout(btn);
                });
            }

            if (btnMenu && !btnMenu._safeMarginsMenuBound) {
                btnMenu._safeMarginsMenuBound = true;
                btnMenu.addEventListener("click", (e) => {
                    e.stopPropagation();
                    this.toggleSafeMarginsFlyout(btnMenu);
                });
            }
        };

        bindButtons();
        STATE.on("workspacePopoutChanged", () => {
            setTimeout(() => {
                bindButtons();
                syncSafeMarginsOverlay();
            }, 60);
        });
    }

    toggleSafeMarginsFlyout(anchorEl = null) {
        const trigger = anchorEl || this.el("btn-program-safe-margins-menu") || this.el("btn-program-safe-margins");
        if (!trigger || typeof document === "undefined") return;

        const doc = trigger.ownerDocument || document;
        const existing = doc.getElementById("safe-margins-flyout-menu");
        if (existing) {
            this.closeSafeMarginsFlyout(doc);
            return;
        }

        const flyout = doc.createElement("div");
        flyout.id = "safe-margins-flyout-menu";
        flyout.className = "safe-margins-flyout";

        const btnChevron = this.el("btn-program-safe-margins-menu");
        if (btnChevron) btnChevron.classList.add("is-open");

        this._populateSafeMarginsFlyout(flyout);
        doc.body.appendChild(flyout);

        // Posicionamento fixo ancorado ao botão sem cortar nas bordas da janela (Diretriz 14)
        const rect = trigger.getBoundingClientRect();
        const winW = doc.defaultView?.innerWidth || 1280;
        const winH = doc.defaultView?.innerHeight || 720;
        const flyW = flyout.offsetWidth || 240;
        const flyH = flyout.offsetHeight || 280;

        let left = rect.right - flyW;
        if (left < 8) left = Math.max(8, rect.left);
        if (left + flyW > winW - 8) left = Math.max(8, winW - flyW - 8);

        let top = rect.bottom + 6;
        if (top + flyH > winH - 8) {
            top = Math.max(8, rect.top - flyH - 6);
        }

        flyout.style.left = `${Math.round(left)}px`;
        flyout.style.top = `${Math.round(top)}px`;

        const onDocMouseDown = (ev) => {
            if (!flyout.contains(ev.target) && !trigger.contains(ev.target)) {
                this.closeSafeMarginsFlyout(doc);
            }
        };
        const onDocKeyDown = (ev) => {
            if (ev.key === "Escape") {
                this.closeSafeMarginsFlyout(doc);
            }
        };
        flyout._cleanupListeners = () => {
            doc.removeEventListener("mousedown", onDocMouseDown, true);
            doc.removeEventListener("keydown", onDocKeyDown, true);
        };
        doc.addEventListener("mousedown", onDocMouseDown, true);
        doc.addEventListener("keydown", onDocKeyDown, true);
    }

    _populateSafeMarginsFlyout(flyout) {
        if (!flyout) return;
        const state = TIMELINE_STATE.getSafeMarginsState();
        const enabled = state.enabled;
        const cfg = state.config;

        const checkIcon = (on) => on
            ? `<i class="fa-solid fa-check" style="color: var(--accent, #06b6d4); font-size: var(--fs-10);"></i>`
            : `<span style="width: 10px; display: inline-block;"></span>`;

        const aspectButtonsHtml = SAFE_MARGINS_ASPECT_ORDER.map(key => {
            const p = SAFE_MARGINS_ASPECT_PRESETS[key];
            const isAct = (cfg.aspectMask || "none") === key;
            return `<button type="button" class="safe-margins-aspect-pill ${isAct ? "is-active" : ""}" data-aspect-mask="${key}" title="${p.label}">${p.shortLabel}</button>`;
        }).join("");

        flyout.innerHTML = `
            <div class="safe-margins-flyout-section-title">Guias do Monitor (Safe Margins)</div>
            <button type="button" class="safe-margins-flyout-item ${enabled ? "is-active" : ""}" data-safe-action="toggle-enabled">
                <span>Exibir Overlay no Monitor</span>
                ${checkIcon(enabled)}
            </button>
            <div class="safe-margins-flyout-sep"></div>
            <button type="button" class="safe-margins-flyout-item ${cfg.actionSafe ? "is-active" : ""}" data-safe-toggle="actionSafe">
                <span>Action Safe (90%)</span>
                ${checkIcon(cfg.actionSafe)}
            </button>
            <button type="button" class="safe-margins-flyout-item ${cfg.titleSafe ? "is-active" : ""}" data-safe-toggle="titleSafe">
                <span>Title Safe (80%)</span>
                ${checkIcon(cfg.titleSafe)}
            </button>
            <button type="button" class="safe-margins-flyout-item ${cfg.centerCross ? "is-active" : ""}" data-safe-toggle="centerCross">
                <span>Cruz Central (Center Cross)</span>
                ${checkIcon(cfg.centerCross)}
            </button>
            <button type="button" class="safe-margins-flyout-item ${cfg.ruleOfThirds ? "is-active" : ""}" data-safe-toggle="ruleOfThirds">
                <span>Grade dos Terços (3×3)</span>
                ${checkIcon(cfg.ruleOfThirds)}
            </button>
            <button type="button" class="safe-margins-flyout-item ${cfg.relativeToMask ? "is-active" : ""}" data-safe-toggle="relativeToMask">
                <span>Margens 90%/80% na Máscara</span>
                ${checkIcon(cfg.relativeToMask)}
            </button>
            <div class="safe-margins-flyout-sep"></div>
            <div class="safe-margins-flyout-section-title">Máscara de Proporção (Aspect Ratio)</div>
            <div class="safe-margins-aspect-grid">
                ${aspectButtonsHtml}
            </div>
        `;

        const btnToggleMain = flyout.querySelector('[data-safe-action="toggle-enabled"]');
        if (btnToggleMain) {
            btnToggleMain.addEventListener("click", (e) => {
                e.stopPropagation();
                TIMELINE_STATE.toggleSafeMargins();
            });
        }

        flyout.querySelectorAll("[data-safe-toggle]").forEach(btn => {
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                const prop = btn.dataset.safeToggle;
                const cur = Boolean(TIMELINE_STATE.safeMarginsConfig?.[prop]);
                TIMELINE_STATE.setSafeMarginsConfig({ [prop]: !cur });
                if (!TIMELINE_STATE.safeMarginsEnabled) {
                    TIMELINE_STATE.toggleSafeMargins(true);
                }
            });
        });

        flyout.querySelectorAll("[data-aspect-mask]").forEach(pill => {
            pill.addEventListener("click", (e) => {
                e.stopPropagation();
                const maskKey = pill.dataset.aspectMask;
                TIMELINE_STATE.setSafeMarginsAspectMask(maskKey);
            });
        });
    }

    _refreshSafeMarginsFlyoutIfOpen() {
        if (typeof document === "undefined") return;
        const btn = this.el("btn-program-safe-margins");
        const doc = btn?.ownerDocument || document;
        const flyout = doc.getElementById("safe-margins-flyout-menu");
        if (flyout) {
            this._populateSafeMarginsFlyout(flyout);
        }
    }

    closeSafeMarginsFlyout(targetDoc = null) {
        if (typeof document === "undefined") return;
        const doc = targetDoc || this.el("btn-program-safe-margins")?.ownerDocument || document;
        const flyout = doc.getElementById("safe-margins-flyout-menu");
        if (flyout) {
            if (typeof flyout._cleanupListeners === "function") {
                flyout._cleanupListeners();
            }
            flyout.remove();
        }
        const btnChevron = this.el("btn-program-safe-margins-menu");
        if (btnChevron) btnChevron.classList.remove("is-open");
    }

    jumpToFrame(res) {
        if (!res || isNaN(res.targetFrame)) return;
        const prevFrame = TIMELINE_STATE.playheadFrame;
        const targetFrame = Math.max(0, Math.round(res.targetFrame));
        if (prevFrame === targetFrame) return;

        // Histórico de ações (Ctrl+Z / Ctrl+Y)
        if (typeof TIMELINE_HISTORY !== "undefined" && TIMELINE_HISTORY && typeof TIMELINE_HISTORY.record === "function") {
            TIMELINE_HISTORY.record(() => {
                TIMELINE_STATE.setPlayheadFrame(targetFrame);
            });
        } else {
            TIMELINE_STATE.setPlayheadFrame(targetFrame);
        }

        if (window.timelineInteraction?.ensureFrameVisible) {
            window.timelineInteraction.ensureFrameVisible(targetFrame);
        }
        this.syncVideoToPlayhead();
        if (window.showToast) {
            const fpsVal = TIMELINE_STATE?.fps || 24;
            const fpsBase = Math.max(1, Math.round(fpsVal));
            const signStr = res.deltaFrames >= 0 ? `+${res.deltaFrames}` : `${res.deltaFrames}`;
            const s = Math.floor(Math.abs(res.deltaFrames) / fpsBase);
            const f = Math.abs(res.deltaFrames) % fpsBase;
            const detailStr = res.isRelative ? ` (${signStr}f = ${s}s ${f}f)` : ` (${signStr}f)`;
            window.showToast(`Playhead: ${res.formattedTimecode}${detailStr}`, "info");
        }
    }

    activateTimecodeInput(target = "timeline") {
        if (target === "timeline" || target === "auto") {
            const timelineTcEl = getActiveElement("timeline-current-time");
            if (timelineTcEl) {
                if (!this._interactiveTimelineTimecode && typeof this.bindTimelineHeaderTimecode === "function") {
                    this.bindTimelineHeaderTimecode();
                }
                if (this._interactiveTimelineTimecode?.activate) {
                    this._interactiveTimelineTimecode.activate();
                    return;
                }
            }
        }
        if (this._interactiveProgramTimecode?.activate) {
            this._interactiveProgramTimecode.activate();
            return;
        }
        if (this._interactiveTimelineTimecode?.activate) {
            this._interactiveTimelineTimecode.activate();
        }
    }

    initProgramZoomAndPan() {
        const wrapper = this.el("program-video-wrapper");
        const minimap = this.el("program-player-minimap");
        if (!wrapper) return;

        let isSpacePressed = false;
        let isPanning = false;
        let panStartX = 0;
        let panStartY = 0;
        let initialPanX = 0;
        let initialPanY = 0;

        // 1. Zoom livre com Shift + Wheel e Pan/Scroll com Wheel comum
        wrapper.addEventListener("wheel", (e) => {
            const tw = TIMELINE_STATE?.width || 1920;
            const th = TIMELINE_STATE?.height || 1080;
            const PAD = 16;
            const availW = Math.max(0, wrapper.clientWidth - PAD * 2);
            const availH = Math.max(0, wrapper.clientHeight - PAD * 2);
            const fitScale = (availW > 0 && availH > 0) ? Math.min(availW / tw, availH / th) : 0.5;
            const zoom = TIMELINE_STATE?.previewZoom || "fit";
            let scale = (zoom === "fit") ? fitScale : Number(zoom);
            if (isNaN(scale) || scale <= 0) scale = fitScale;

            if (e.shiftKey) {
                // ZOOM LIVRE (Focalizado na posição do cursor)
                e.preventDefault();
                e.stopPropagation();

                const delta = -e.deltaY;
                const factor = delta > 0 ? 1.15 : (1 / 1.15);
                let targetScale = scale * factor;

                // Limita zoom entre 10% (0.10) e 1000% (10.0)
                targetScale = Math.max(0.10, Math.min(10.0, targetScale));

                const rect = wrapper.getBoundingClientRect();
                const mouseOffsetX = e.clientX - (rect.left + rect.width / 2);
                const mouseOffsetY = e.clientY - (rect.top + rect.height / 2);

                const curPanX = TIMELINE_STATE?.previewPanX || 0;
                const curPanY = TIMELINE_STATE?.previewPanY || 0;

                // Ponto na imagem antes do zoom
                const pointX = (mouseOffsetX - curPanX) / scale;
                const pointY = (mouseOffsetY - curPanY) / scale;

                // Novo pan para manter o mesmo ponto sob o cursor
                let newPanX = mouseOffsetX - pointX * targetScale;
                let newPanY = mouseOffsetY - pointY * targetScale;

                const newVW = Math.round(tw * targetScale);
                const newVH = Math.round(th * targetScale);
                const maxPanX = Math.max(0, (newVW - wrapper.clientWidth) / 2);
                const maxPanY = Math.max(0, (newVH - wrapper.clientHeight) / 2);

                newPanX = Math.max(-maxPanX, Math.min(maxPanX, newPanX));
                newPanY = Math.max(-maxPanY, Math.min(maxPanY, newPanY));

                if (newVW <= wrapper.clientWidth) newPanX = 0;
                if (newVH <= wrapper.clientHeight) newPanY = 0;

                if (TIMELINE_STATE) {
                    TIMELINE_STATE.previewZoom = parseFloat(targetScale.toFixed(3));
                    TIMELINE_STATE.previewPanX = newPanX;
                    TIMELINE_STATE.previewPanY = newPanY;
                }

                STATE.emit("previewZoomChanged", TIMELINE_STATE.previewZoom);
                syncProgramViewport();
                showProgramScrollbarsTemporarily();
                if (window.triggerAutosave) window.triggerAutosave();
            } else {
                // PAN / SCROLL COM WHEEL COMUM
                const vW = Math.round(tw * scale);
                const vH = Math.round(th * scale);
                const wW = wrapper.clientWidth;
                const wH = wrapper.clientHeight;

                const overflowX = vW > wW + 2;
                const overflowY = vH > wH + 2;

                if (overflowX || overflowY) {
                    e.preventDefault();
                    e.stopPropagation();

                    let curPanX = TIMELINE_STATE?.previewPanX || 0;
                    let curPanY = TIMELINE_STATE?.previewPanY || 0;

                    const maxPanX = overflowX ? Math.max(0, (vW - wW) / 2) : 0;
                    const maxPanY = overflowY ? Math.max(0, (vH - wH) / 2) : 0;

                    if (e.altKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
                        // Rolagem Horizontal
                        const dx = e.deltaX !== 0 ? e.deltaX : e.deltaY;
                        curPanX -= dx * 0.8;
                    } else {
                        // Rolagem Vertical
                        if (overflowY) {
                            curPanY -= e.deltaY * 0.8;
                        } else if (overflowX) {
                            // Se só houver transbordo horizontal, roda vertical rola em X
                            curPanX -= e.deltaY * 0.8;
                        }
                    }

                    curPanX = Math.max(-maxPanX, Math.min(maxPanX, curPanX));
                    curPanY = Math.max(-maxPanY, Math.min(maxPanY, curPanY));

                    if (TIMELINE_STATE) {
                        TIMELINE_STATE.previewPanX = curPanX;
                        TIMELINE_STATE.previewPanY = curPanY;
                    }

                    syncProgramViewport();
                    showProgramScrollbarsTemporarily();
                }
            }
        }, { passive: false });

        // 2. Pan por Arraste (Botão do meio, Espaço+Drag, ou Drag quando ampliado)
        wrapper.addEventListener("mousedown", (e) => {
            if (e.target.closest("#program-player-minimap")) return;
            if (e.target.closest(".program-scrollbar")) return;

            // Ctrl+Clique no vídeo do Preview: ativa ou alterna o overlay de transformação (Fase 4 / Interação Direta)
            if ((e.ctrlKey || e.metaKey) && e.button === 0) {
                e.preventDefault();
                e.stopPropagation();
                this.handlePreviewCtrlClick(e);
                return;
            }

            // Clique fora no wrapper vazio (letterbox / pillarbox) fecha transformação manual
            if (e.target === wrapper && e.button === 0 && !e.ctrlKey && !e.metaKey) {
                if (TIMELINE_STATE.manualTransformClipId) {
                    TIMELINE_STATE.setManualTransformClipId(null);
                    this.syncTransformOverlay();
                }
            }

            if (e.target.closest(".transform-handle") || e.target.closest(".transform-handle-rot")) {
                if (!isSpacePressed && e.button !== 1) return;
            }

            const isMiddle = e.button === 1;
            const isLeft = e.button === 0;

            const tw = TIMELINE_STATE?.width || 1920;
            const th = TIMELINE_STATE?.height || 1080;
            const PAD = 16;
            const availW = Math.max(0, wrapper.clientWidth - PAD * 2);
            const availH = Math.max(0, wrapper.clientHeight - PAD * 2);
            const fitScale = (availW > 0 && availH > 0) ? Math.min(availW / tw, availH / th) : 0.5;
            const zoom = TIMELINE_STATE?.previewZoom || "fit";
            const scale = (zoom === "fit") ? fitScale : Number(zoom);
            const vW = Math.round(tw * scale);
            const vH = Math.round(th * scale);
            const hasOverflow = (vW > wrapper.clientWidth || vH > wrapper.clientHeight);
            const isHandle = e.target.closest(".transform-handle") || e.target.closest(".transform-handle-rot");
            if (isMiddle || (isLeft && (isSpacePressed || (hasOverflow && !isHandle)))) {
                isPanning = true;
                panStartX = e.clientX;
                panStartY = e.clientY;
                initialPanX = TIMELINE_STATE?.previewPanX || 0;
                initialPanY = TIMELINE_STATE?.previewPanY || 0;
                wrapper.classList.add("is-panning");
                showProgramScrollbarsTemporarily();
                e.preventDefault();
                e.stopPropagation();
            }
        });

        if (typeof window !== "undefined") {
            window.addEventListener("mousemove", (e) => {
                if (!isPanning) return;
                const tw = TIMELINE_STATE?.width || 1920;
                const th = TIMELINE_STATE?.height || 1080;
                const PAD = 16;
                const availW = Math.max(0, wrapper.clientWidth - PAD * 2);
                const availH = Math.max(0, wrapper.clientHeight - PAD * 2);
                const fitScale = (availW > 0 && availH > 0) ? Math.min(availW / tw, availH / th) : 0.5;
                const zoom = TIMELINE_STATE?.previewZoom || "fit";
                const scale = (zoom === "fit") ? fitScale : Number(zoom);
                const vW = Math.round(tw * scale);
                const vH = Math.round(th * scale);

                const maxPanX = Math.max(0, (vW - wrapper.clientWidth) / 2);
                const maxPanY = Math.max(0, (vH - wrapper.clientHeight) / 2);

                const dx = e.clientX - panStartX;
                const dy = e.clientY - panStartY;

                let newPanX = initialPanX + dx;
                let newPanY = initialPanY + dy;

                newPanX = Math.max(-maxPanX, Math.min(maxPanX, newPanX));
                newPanY = Math.max(-maxPanY, Math.min(maxPanY, newPanY));

                if (TIMELINE_STATE) {
                    TIMELINE_STATE.previewPanX = newPanX;
                    TIMELINE_STATE.previewPanY = newPanY;
                }

                syncProgramViewport();
                showProgramScrollbarsTemporarily();
            });

            window.addEventListener("mouseup", () => {
                if (isPanning) {
                    isPanning = false;
                    wrapper.classList.remove("is-panning");
                    if (window.triggerAutosave) window.triggerAutosave();
                }
            });

            // 3. Teclado: Espaço para Pan e Escape para desativar Transform
            window.addEventListener("keydown", (e) => {
                if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
                if (e.code === "Space" && !isSpacePressed && !e.repeat) {
                    if (window.activeFocusedPlayer === "program" || wrapper.matches(":hover")) {
                        isSpacePressed = true;
                        wrapper.classList.add("space-mode");
                    }
                }
                if (e.key === "Escape" || e.code === "Escape") {
                    if (TIMELINE_STATE.manualTransformClipId) {
                        TIMELINE_STATE.setManualTransformClipId(null);
                        this.syncTransformOverlay();
                    }
                }
            });

            window.addEventListener("keyup", (e) => {
                if (e.code === "Space") {
                    isSpacePressed = false;
                    wrapper.classList.remove("space-mode");
                }
            });

            wrapper.addEventListener("contextmenu", (e) => {
                if (e.ctrlKey) {
                    e.preventDefault();
                }
            });
        }

        // 4. Interatividade do Minimapa (Clique e Arraste)
        if (minimap) {
            let isMinimapDragging = false;

            const handleMinimapNavigation = (e) => {
                const canvas = getActiveElement("program-minimap-canvas");
                if (!canvas) return;

                const mmRect = minimap.getBoundingClientRect();
                const clickX = e.clientX - mmRect.left;
                const clickY = e.clientY - mmRect.top;

                const tw = TIMELINE_STATE?.width || 1920;
                const th = TIMELINE_STATE?.height || 1080;
                const PAD = 16;
                const availW = Math.max(0, wrapper.clientWidth - PAD * 2);
                const availH = Math.max(0, wrapper.clientHeight - PAD * 2);
                const fitScale = (availW > 0 && availH > 0) ? Math.min(availW / tw, availH / th) : 0.5;
                const zoom = TIMELINE_STATE?.previewZoom || "fit";
                const scale = (zoom === "fit") ? fitScale : Number(zoom);

                const mw = canvas.width;
                const mh = canvas.height;
                const aspect = tw / th;
                const mAspect = mw / mh;
                let dw, dh, dx, dy;
                if (aspect > mAspect) {
                    dw = mw;
                    dh = mw / aspect;
                    dx = 0;
                    dy = (mh - dh) / 2;
                } else {
                    dh = mh;
                    dw = mh * aspect;
                    dx = (mw - dw) / 2;
                    dy = 0;
                }

                // Normalizado de 0 a 1 dentro do enquadramento no minimapa
                const normX = Math.max(0, Math.min(1, (clickX - dx) / dw));
                const normY = Math.max(0, Math.min(1, (clickY - dy) / dh));

                // Alvo no pan
                const vW = Math.round(tw * scale);
                const vH = Math.round(th * scale);
                const maxPanX = Math.max(0, (vW - wrapper.clientWidth) / 2);
                const maxPanY = Math.max(0, (vH - wrapper.clientHeight) / 2);

                let targetPanX = -(normX - 0.5) * tw * scale;
                let targetPanY = -(normY - 0.5) * th * scale;

                targetPanX = Math.max(-maxPanX, Math.min(maxPanX, targetPanX));
                targetPanY = Math.max(-maxPanY, Math.min(maxPanY, targetPanY));

                if (TIMELINE_STATE) {
                    TIMELINE_STATE.previewPanX = targetPanX;
                    TIMELINE_STATE.previewPanY = targetPanY;
                }

                syncProgramViewport();
                showProgramScrollbarsTemporarily();
            };

            minimap.addEventListener("mousedown", (e) => {
                e.preventDefault();
                e.stopPropagation();
                isMinimapDragging = true;
                handleMinimapNavigation(e);
            });

            minimap.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
            });

            minimap.addEventListener("mouseup", (e) => {
                e.preventDefault();
                e.stopPropagation();
            });

            minimap.addEventListener("dblclick", (e) => {
                e.preventDefault();
                e.stopPropagation();
            });

            if (typeof window !== "undefined") {
                window.addEventListener("mousemove", (e) => {
                    if (isMinimapDragging) {
                        e.preventDefault();
                        e.stopPropagation();
                        handleMinimapNavigation(e);
                    }
                });

                window.addEventListener("mouseup", (e) => {
                    if (isMinimapDragging) {
                        e.preventDefault();
                        e.stopPropagation();
                        isMinimapDragging = false;
                        if (window.triggerAutosave) window.triggerAutosave();
                    }
                }, true);
            }
        }
    }

    getDurationFrames() {
        const cuts = STATE.activeTimelineCuts;
        let maxFrame = 0;
        cuts.forEach(cut => {
            const end = cut.timelineStartFrame + (cut.outFrame - cut.inFrame);
            if (end > maxFrame) maxFrame = end;
        });
        return maxFrame;
    }

    togglePlay() {
        if (this.isPlaying) {
            this.pause();
        } else {
            this.play(1.0);
        }
    }

    play(speed = 1.0) {
        this.playbackSpeed = speed;
        this.jklState = speed >= 0 ? 'L' : 'J';
        this.isPlaying = true;
        if (this.audioAoVivoDisponivel() && this.el("program-audio-meter")) {
            this._ctxAudioAoVivo();
            this._retomarContextoAudioAoVivo();
        }
        this._videoPool().forEach(el => { el._pendingSeekTarget = null; });

        STATE.emit("playerPlayed", "program");

        const btnPlay = this.el("btn-program-play");
        if (btnPlay) btnPlay.innerHTML = `<i class="fa-solid fa-pause"></i>`;

        if (this.playRequest) {
            cancelAnimationFrame(this.playRequest);
            this.playRequest = null;
        }

        let lastTime = performance.now();
        const step = () => {
            if (!this.isPlaying) return;
            const now = performance.now();
            const elapsedSecs = (now - lastTime) / 1000;
            lastTime = now;

            const maxDur = this.getDurationFrames();
            const fpsVal = TIMELINE_STATE?.fps || 24;

            if (this.playbackSpeed > 0) {
                const nextFrame = TIMELINE_STATE.playheadFrame + (elapsedSecs * fpsVal * this.playbackSpeed);

                // 1. Modo Tocar de IN até OUT
                if (this.isPlayInOut) {
                    const outLimit = (TIMELINE_STATE.outFrame !== null) ? TIMELINE_STATE.outFrame : maxDur;
                    if (nextFrame >= outLimit && outLimit > 0) {
                        if (TIMELINE_STATE.isLooping) {
                            const loopStart = (TIMELINE_STATE.inFrame !== null) ? TIMELINE_STATE.inFrame : 0;
                            TIMELINE_STATE.setPlayheadFrame(loopStart);
                        } else {
                            this.pause();
                            TIMELINE_STATE.setPlayheadFrame(outLimit);
                            this.isPlayInOut = false;
                            return;
                        }
                    } else {
                        TIMELINE_STATE.setPlayheadFrame(nextFrame);
                    }
                }
                // 2. Modo de reprodução normal (com ou sem Loop)
                else {
                    if (TIMELINE_STATE.isLooping) {
                        const outLimit = (TIMELINE_STATE.outFrame !== null) ? TIMELINE_STATE.outFrame : maxDur;
                        if (nextFrame >= outLimit && outLimit > 0) {
                            const loopStart = (TIMELINE_STATE.inFrame !== null) ? TIMELINE_STATE.inFrame : 0;
                            TIMELINE_STATE.setPlayheadFrame(loopStart);
                        } else {
                            TIMELINE_STATE.setPlayheadFrame(nextFrame);
                        }
                    } else {
                        if (nextFrame >= maxDur && maxDur > 0) {
                            this.pause();
                            TIMELINE_STATE.setPlayheadFrame(maxDur);
                            return;
                        }
                        TIMELINE_STATE.setPlayheadFrame(nextFrame);
                    }
                }
            } else if (this.playbackSpeed < 0) {
                const prevFrame = TIMELINE_STATE.playheadFrame - (elapsedSecs * fpsVal * Math.abs(this.playbackSpeed));
                const inLimit = (TIMELINE_STATE.isLooping && TIMELINE_STATE.inFrame !== null) ? TIMELINE_STATE.inFrame : 0;

                if (prevFrame <= inLimit) {
                    if (TIMELINE_STATE.isLooping) {
                        const loopEnd = (TIMELINE_STATE.outFrame !== null) ? TIMELINE_STATE.outFrame : maxDur;
                        TIMELINE_STATE.setPlayheadFrame(loopEnd);
                    } else {
                        this.pause();
                        TIMELINE_STATE.setPlayheadFrame(0);
                        return;
                    }
                } else {
                    TIMELINE_STATE.setPlayheadFrame(prevFrame);
                }
            }

            // Acompanhamento da agulha de reprodução pela timeline (Playback Auto-Scroll)
            if (typeof TIMELINE_STATE?.checkFollowPlayhead === "function") {
                TIMELINE_STATE.checkFollowPlayhead(true);
            }

            // Heartbeat de atividade do editor para o backend
            if (!this.lastHeartbeatTime || now - this.lastHeartbeatTime > 2000) {
                this.lastHeartbeatTime = now;
                fetch("/api/editor/heartbeat", { method: "POST" }).catch(() => {});
            }

            this.updateAudioMeterUI(now);

            this.playRequest = requestAnimationFrame(step);
        };
        this.playRequest = requestAnimationFrame(step);
    }

    pause() {
        this.isPlaying = false;
        this.isPlayInOut = false;
        this.playbackSpeed = 1.0;
        this.jklState = 'K';
        this.jklIndex = 0;
        if (this.playRequest) {
            cancelAnimationFrame(this.playRequest);
            this.playRequest = null;
        }

        // Arredonda o scroll horizontal ao pausar para manter pixels nítidos
        if (TIMELINE_STATE && typeof TIMELINE_STATE.setScrollLeftFrame === "function") {
            TIMELINE_STATE.setScrollLeftFrame(Math.round(TIMELINE_STATE.scrollLeftFrame));
        }

        const btnPlay = this.el("btn-program-play");
        if (btnPlay) btnPlay.innerHTML = `<i class="fa-solid fa-play"></i>`;

        this._videoPool().forEach(el => { if (!el.paused) el.pause(); });
        if (this.audioPool) {
            Object.values(this.audioPool).forEach(el => {
                if (!el.paused) el.pause();
            });
        }
        if (this.audioTransitionPool) {
            Object.values(this.audioTransitionPool).forEach(el => {
                if (el && !el.paused) el.pause();
            });
        }
        if (this._paresAudio) {
            Object.values(this._paresAudio).forEach(p => {
                if (p?.a && !p.a.paused) p.a.pause();
                if (p?.b && !p.b.paused) p.b.pause();
            });
        }
        this.resetAudioMeterBars();
    }

    /**
     * Toca o trecho delimitado entre os pontos IN e OUT da timeline.
     */
    playInOut() {
        const range = TIMELINE_STATE.getEffectiveInOutFrames();
        TIMELINE_STATE.setPlayheadFrame(range.startFrame);
        this.isPlayInOut = true;
        this.play(1.0);
    }

    /**
     * Atualiza os marcadores de IN e OUT na barra de progresso do Program Player.
     */
    updateMarkersUI() {
        const markerInBar = this.el("program-marker-in-pos");
        const markerOutBar = this.el("program-marker-out-pos");
        const inOutSpan = this.el("program-inout-span");
        const durationFrames = this.getDurationFrames();

        if (durationFrames > 0) {
            const inF = TIMELINE_STATE.inFrame;
            const outF = TIMELINE_STATE.outFrame;

            let pctIn = 0;
            let pctOut = 100;

            if (inF !== null) {
                pctIn = Math.max(0, Math.min(100, (inF / durationFrames) * 100));
                if (markerInBar) {
                    markerInBar.style.left = `${pctIn}%`;
                    markerInBar.style.display = "block";
                }
            } else if (markerInBar) {
                markerInBar.style.display = "none";
            }

            if (outF !== null) {
                pctOut = Math.max(0, Math.min(100, (outF / durationFrames) * 100));
                if (markerOutBar) {
                    markerOutBar.style.left = `${pctOut}%`;
                    markerOutBar.style.display = "block";
                }
            } else if (markerOutBar) {
                markerOutBar.style.display = "none";
            }

            if (inOutSpan) {
                if (inF !== null || outF !== null) {
                    const left = (inF !== null) ? pctIn : 0;
                    const right = (outF !== null) ? pctOut : 100;
                    const width = Math.max(0, right - left);
                    inOutSpan.style.left = `${left}%`;
                    inOutSpan.style.width = `${width}%`;
                    inOutSpan.style.display = "block";
                } else {
                    inOutSpan.style.display = "none";
                }
            }
        } else {
            if (markerInBar) markerInBar.style.display = "none";
            if (markerOutBar) markerOutBar.style.display = "none";
            if (inOutSpan) inOutSpan.style.display = "none";
        }
    }

    /**
     * Atualiza o estado visual do botão de Loop no Program Player.
     */
    updateLoopButtonUI(isLooping) {
        const btnLoop = this.el("btn-program-loop");
        if (btnLoop) {
            if (isLooping) {
                btnLoop.classList.add("active");
                btnLoop.style.color = "var(--accent)";
                btnLoop.style.borderColor = "var(--accent)";
            } else {
                btnLoop.classList.remove("active");
                btnLoop.style.color = "";
                btnLoop.style.borderColor = "";
            }
        }
    }

    shuttleForward() {
        if (!this.isPlaying || this.jklState === 'K') {
            this.jklState = 'L';
            this.jklIndex = 0;
            this.play(this.speedsForward[0]);
        } else if (this.jklState === 'L') {
            this.jklIndex = Math.min(this.jklIndex + 1, this.speedsForward.length - 1);
            this.play(this.speedsForward[this.jklIndex]);
        } else if (this.jklState === 'J') {
            if (this.jklIndex > 0) {
                this.jklIndex--;
                this.play(this.speedsReverse[this.jklIndex]);
            } else {
                this.jklState = 'L';
                this.jklIndex = 0;
                this.play(this.speedsForward[0]);
            }
        }
        this.showShuttleOsd(this.jklState === 'L' ? `${this.speedsForward[this.jklIndex]}x` : `${this.speedsReverse[this.jklIndex]}x`);
    }

    shuttleReverse() {
        if (!this.isPlaying || this.jklState === 'K') {
            this.jklState = 'J';
            this.jklIndex = 0;
            this.play(this.speedsReverse[0]);
        } else if (this.jklState === 'J') {
            this.jklIndex = Math.min(this.jklIndex + 1, this.speedsReverse.length - 1);
            this.play(this.speedsReverse[this.jklIndex]);
        } else if (this.jklState === 'L') {
            if (this.jklIndex > 0) {
                this.jklIndex--;
                this.play(this.speedsForward[this.jklIndex]);
            } else {
                this.jklState = 'J';
                this.jklIndex = 0;
                this.play(this.speedsReverse[0]);
            }
        }
        this.showShuttleOsd(this.jklState === 'J' ? `${this.speedsReverse[this.jklIndex]}x` : `${this.speedsForward[this.jklIndex]}x`);
    }

    shuttlePlay() {
        this.jklState = 'L';
        this.jklIndex = 0;
        this.play(this.speedsForward[0]);
        this.showShuttleOsd(`${this.speedsForward[0]}x`);
    }

    shuttleStop() {
        this.pause();
        this.showShuttleOsd("Pausado");
    }

    shuttleFastForward() {
        if (!this.isPlaying || this.jklState === 'K') {
            this.jklState = 'L';
            this.jklIndex = 1; // Inicia direto em 2x (acelerado)
            this.play(this.speedsForward[this.jklIndex]);
        } else if (this.jklState === 'L') {
            this.jklIndex = Math.min(this.jklIndex + 1, this.speedsForward.length - 1);
            this.play(this.speedsForward[this.jklIndex]);
        } else if (this.jklState === 'J') {
            if (this.jklIndex > 0) {
                this.jklIndex--;
                this.play(this.speedsReverse[this.jklIndex]);
            } else {
                this.jklState = 'L';
                this.jklIndex = 0;
                this.play(this.speedsForward[0]);
            }
        }
        this.showShuttleOsd(this.jklState === 'L' ? `${this.speedsForward[this.jklIndex]}x` : `${this.speedsReverse[this.jklIndex]}x`);
    }

    shuttleFastReverse() {
        if (!this.isPlaying || this.jklState === 'K') {
            this.jklState = 'J';
            this.jklIndex = 1; // Inicia direto em -2x (reverso acelerado)
            this.play(this.speedsReverse[this.jklIndex]);
        } else if (this.jklState === 'J') {
            this.jklIndex = Math.min(this.jklIndex + 1, this.speedsReverse.length - 1);
            this.play(this.speedsReverse[this.jklIndex]);
        } else if (this.jklState === 'L') {
            if (this.jklIndex > 0) {
                this.jklIndex--;
                this.play(this.speedsForward[this.jklIndex]);
            } else {
                this.jklState = 'J';
                this.jklIndex = 0;
                this.play(this.speedsReverse[0]);
            }
        }
        this.showShuttleOsd(this.jklState === 'J' ? `${this.speedsReverse[this.jklIndex]}x` : `${this.speedsForward[this.jklIndex]}x`);
    }

    shuttleSlowForward() {
        this.jklState = 'L';
        this.play(0.25);
        this.showShuttleOsd("0.25x (Câmera Lenta)");
    }

    shuttleSlowReverse() {
        this.jklState = 'J';
        this.play(-0.25);
        this.showShuttleOsd("-0.25x (Câmera Lenta)");
    }

    showShuttleOsd(text) {
        const panel = this.el("program-player-panel");
        if (!panel) return;
        let osd = panel.querySelector(".player-shuttle-osd");
        if (!osd) {
            osd = document.createElement("div");
            osd.className = "player-shuttle-osd";
            osd.style.cssText = "position:absolute; top:45px; left:50%; transform:translateX(-50%); background:var(--t-surface-2, rgba(18,18,24,0.85)); color:#a855f7; padding:4px 12px; border-radius:12px; font-size:var(--fs-11); font-weight:700; font-family:var(--font-heading); letter-spacing:0.5px; border:1px solid var(--t-line-strong, rgba(168,85,247,0.4)); backdrop-filter:blur(8px); box-shadow:0 4px 12px rgba(0,0,0,0.5); pointer-events:none; z-index:99; transition:opacity 0.2s ease; opacity:0;";
            panel.appendChild(osd);
        }
        osd.textContent = text;
        osd.style.opacity = "1";
        if (this._osdTimeout) clearTimeout(this._osdTimeout);
        this._osdTimeout = setTimeout(() => {
            if (osd) osd.style.opacity = "0";
        }, 1200);
    }

    syncVideoToPlayhead() {
        try {
            syncProgramViewport();
            const currentFrame = TIMELINE_STATE.playheadFrame;
        const durationFrames = this.getDurationFrames();

        // Atualiza tempos de scrubber
        const curTimeEl = this.el("program-current-time");
        const timelineTcEl = getActiveElement("timeline-current-time");
        const fpsVal = TIMELINE_STATE?.fps || 24;
        const formattedTc = formatTimecode(currentFrame / fpsVal, fpsVal);
        if (curTimeEl && !curTimeEl._timecodeInputActive) setTextIfChanged(curTimeEl, formattedTc);
        if (timelineTcEl && !timelineTcEl._timecodeInputActive) setTextIfChanged(timelineTcEl, formattedTc);

        const durTimeEl = this.el("program-duration-time");
        setTextIfChanged(durTimeEl, formatTimecode(durationFrames / fpsVal, fpsVal));

        const fill = this.el("program-scrubber-progress-fill");
        const handle = this.el("program-scrubber-progress-handle");

        if (durationFrames > 0) {
            const pct = (currentFrame / durationFrames) * 100;
            if (fill) fill.style.width = `${pct}%`;
            if (handle) handle.style.left = `${pct}%`;
        } else {
            if (fill) fill.style.width = "0%";
            if (handle) handle.style.left = "0%";
        }

        const cuts = STATE.activeTimelineCuts;
        if (cuts && cuts.length > 0) {
            cuts.forEach(c => {
                if (c && c.video_id && String(c.video_id).startsWith("subclip_")) {
                    const subclips = (typeof window.getProjectSubclips === "function") ? window.getProjectSubclips() : [];
                    const foundSub = subclips.find(s => String(s.id) === String(c.video_id));
                    if (foundSub && foundSub.parent_video_id) {
                        c.is_subclip = true;
                        c.subclip_id = c.video_id;
                        c.parent_video_id = foundSub.parent_video_id;
                        c.video_id = foundSub.parent_video_id;
                        if (!c.name) c.name = foundSub.name || foundSub.title;
                        if (c.hard_boundaries === undefined) c.hard_boundaries = !!foundSub.hard_boundaries;
                    }
                }
            });
        }

        // ────────── RENDER CACHE NLE (PRE-RENDERED FRAME HIT) ──────────
        const renderCacheCanvas = this.el("program-player-render-cache");
        if (typeof RENDER_CACHE_MANAGER !== "undefined" && RENDER_CACHE_MANAGER && RENDER_CACHE_MANAGER.hasFrame(currentFrame)) {
            const cachedFrame = RENDER_CACHE_MANAGER.getFrame(currentFrame);
            if (renderCacheCanvas) {
                renderCacheCanvas.style.display = "block";
                const w = renderCacheCanvas.parentElement?.clientWidth || 1280;
                const h = renderCacheCanvas.parentElement?.clientHeight || 720;
                if (renderCacheCanvas.width !== w || renderCacheCanvas.height !== h) {
                    renderCacheCanvas.width = w;
                    renderCacheCanvas.height = h;
                }
                const cCtx = renderCacheCanvas.getContext("2d");
                if (cCtx && cachedFrame) {
                    try {
                        cCtx.drawImage(cachedFrame, 0, 0, renderCacheCanvas.width, renderCacheCanvas.height);
                    } catch (_) {}
                }
            }

            // Oculta camadas DOM ativas para economizar 100% da GPU durante reprodução em cache
            // Preserva dataset.activeClipId para evitar cold-start dos decoders ao sair do trecho em cache
            const pool = this._videoPool();
            pool.forEach(el => {
                if (el.style.display !== "none") el.style.display = "none";
            });
            this._photoPool().forEach(img => {
                if (img && img.style.display !== "none") img.style.display = "none";
            });
            this._mattePool().forEach(matte => {
                if (matte && matte.style.display !== "none") matte.style.display = "none";
            });
            const adjEl = this.el("program-player-adjustment");
            if (adjEl) this._adjustmentEls(adjEl, 0).forEach(el => { el.style.display = "none"; });
            const dipWhiteOverlay = document.getElementById("program-player-dip-white-overlay");
            if (dipWhiteOverlay) dipWhiteOverlay.style.display = "none";

            // Sincroniza áudio normalmente
            this.syncAudioTracks(cuts, currentFrame);
            if (this.textOverlayManager) {
                this.textOverlayManager.sync();
            }
            return;
        } else if (renderCacheCanvas && renderCacheCanvas.style.display !== "none") {
            renderCacheCanvas.style.display = "none";
        }

        // ────────── COMPOSIÇÃO MULTIPISTA COM TRANSIÇÕES (N PISTAS VISÍVEIS) ──────────
        const videoTracks = TIMELINE_STATE.getVideoTracks().filter(t => !TIMELINE_STATE.muteHiddenTracksPlayback || !t.hidden); // ordem visual: topo → base
        const clipAtPlayhead = (trackId) => cuts.find(c =>
            c.track === trackId &&
            !c.disabled &&
            c.kind !== "adjustment" &&
            currentFrame >= c.timelineStartFrame &&
            currentFrame < (c.timelineStartFrame + (c.outFrame - c.inFrame))
        );

        const findActiveVideoTransition = (trackId) => {
            return (TIMELINE_STATE?.transitions || []).find(t =>
                t.track === trackId &&
                (t.kind === "video" || (t.type && (t.type.startsWith("video_") || t.type === "cross_dissolve"))) &&
                currentFrame >= (t.cutFrame - (t.halfAFrames !== undefined ? t.halfAFrames : Math.floor((t.durationFrames || 24) / 2))) &&
                currentFrame < (t.cutFrame + (t.halfBFrames !== undefined ? t.halfBFrames : Math.ceil((t.durationFrames || 24) / 2)))
            );
        };

        const computeTransitionOpacities = (tr) => {
            const halfA = tr.halfAFrames !== undefined ? tr.halfAFrames : Math.floor((tr.durationFrames || 24) / 2);
            const halfB = tr.halfBFrames !== undefined ? tr.halfBFrames : Math.ceil((tr.durationFrames || 24) / 2);
            const tStart = tr.cutFrame - halfA;
            const tEnd = tr.cutFrame + halfB;
            const span = Math.max(1, tEnd - tStart);
            const progress = Math.max(0.0, Math.min(1.0, (currentFrame - tStart) / span));

            const tType = tr.type || "video_cross_dissolve";
            const evaluated = evaluateVideoTransitionOpacities(progress, tType);
            let appliedA = evaluated.opacityA;
            const appliedB = evaluated.opacityB;
            if (tType === "video_cross_dissolve" || tType === "cross_dissolve") {
                // Cross-dissolve: Clipe A mantém 1.0 por baixo e Clipe B sobe suavemente de 0.0 a 1.0 por cima
                appliedA = 1.0;
            }
            return {
                opacityA: appliedA,
                opacityB: appliedB,
                overlayWhite: evaluated.overlayWhite,
                type: tType
            };
        };

        const getTrackLevel = (trackId) => {
            if (TIMELINE_STATE && typeof TIMELINE_STATE.getTrackLevel === "function") {
                return TIMELINE_STATE.getTrackLevel(trackId);
            }
            const m = String(trackId || "").match(/^V(\d+)$/i);
            return m ? parseInt(m[1], 10) : 0;
        };

        const activeTrackLayers = [];
        for (let i = videoTracks.length - 1; i >= 0; i--) { // de baixo para cima
            const tr = videoTracks[i];
            const trans = findActiveVideoTransition(tr.id);
            if (trans) {
                const cA = cuts.find(c => c.id === trans.clipAId && !c.disabled && c.kind !== "adjustment");
                const cB = cuts.find(c => c.id === trans.clipBId && !c.disabled && c.kind !== "adjustment");
                if (cA && cB) {
                    activeTrackLayers.push({
                        track: tr,
                        level: getTrackLevel(tr.id),
                        trans: { transition: trans, clipA: cA, clipB: cB },
                        cut: null,
                        opacities: computeTransitionOpacities(trans)
                    });
                    continue;
                }
            }
            const hit = clipAtPlayhead(tr.id);
            if (hit) {
                activeTrackLayers.push({
                    track: tr,
                    level: getTrackLevel(tr.id),
                    trans: null,
                    cut: hit,
                    opacities: null
                });
            }
        }

        const baseEntry = activeTrackLayers.length > 0 ? activeTrackLayers[0] : null;
        const overlayEntry = activeTrackLayers.length > 1 ? activeTrackLayers[activeTrackLayers.length - 1] : null;
        const baseTrack = baseEntry ? baseEntry.track : null;
        const overlayTrack = overlayEntry ? overlayEntry.track : null;

        let maxWhite = 0.0;
        const allLayerItems = [];
        const mediaTracksPayload = [];

        activeTrackLayers.forEach((entry, idx) => {
            const zBase = 1 + idx * 4;
            mediaTracksPayload.push({
                trackId: entry.track.id,
                level: entry.level,
                zBase
            });
            if (entry.trans) {
                maxWhite = Math.max(maxWhite, entry.opacities?.overlayWhite || 0.0);
                allLayerItems.push({
                    cut: entry.trans.clipA,
                    key: `track_${entry.track.id}_a`,
                    zIndex: zBase,
                    opacity: entry.opacities.opacityA
                });
                allLayerItems.push({
                    cut: entry.trans.clipB,
                    key: `track_${entry.track.id}_b`,
                    zIndex: zBase + 1,
                    opacity: entry.opacities.opacityB
                });
            } else if (entry.cut) {
                allLayerItems.push({
                    cut: entry.cut,
                    key: `track_${entry.track.id}_a`,
                    zIndex: zBase,
                    opacity: null
                });
            }
        });

        const maxZ = activeTrackLayers.length > 0 ? (1 + (activeTrackLayers.length - 1) * 4 + 3) : 10;
        if (renderCacheCanvas) {
            renderCacheCanvas.style.zIndex = String(Math.max(45, maxZ + 5));
        }

        // Overlay global de Dip to White (#program-player-dip-white-overlay)
        const dipWhiteOverlay = document.getElementById("program-player-dip-white-overlay");
        if (dipWhiteOverlay) {
            if (maxWhite > 0.001) {
                dipWhiteOverlay.style.display = "block";
                dipWhiteOverlay.style.opacity = String(maxWhite);
                dipWhiteOverlay.style.zIndex = String(Math.max(50, maxZ + 10));
            } else {
                dipWhiteOverlay.style.display = "none";
                dipWhiteOverlay.style.opacity = "0";
            }
        }

        // ────────── COMPOSIÇÃO EM BUFFERS (VIRADA DE CLIPE SEM PISCA) ──────────
        const videoLayers = allLayerItems.filter(item => item.cut && this._videoSrcForCut(item.cut));
        const pool = this._videoPool(Math.max(4, videoLayers.length + 2));
        const claimed = new Set();
        const liveEls = new Set();
        const onAirVideos = new Set();
        if (!this._layerShown) this._layerShown = {};

        const activeVideoKeys = new Set(videoLayers.map(layer => layer.key));
        Object.keys(this._layerShown).forEach(k => {
            if (!activeVideoKeys.has(k)) delete this._layerShown[k];
        });

        // Escolhe o buffer que vai exibir um clipe, nesta ordem:
        // 1) o buffer que já contém o clipe (pré-carregado ou já no ar) — troca instantânea;
        // 2) o buffer no ar da camada, quando o corte é contíguo no mesmo arquivo (razor cut);
        // 3) um buffer ocioso — preferindo um que já tenha o mesmo arquivo carregado.
        const claimBuffer = (cut, layerKey) => {
            const held = pool.find(e => e.dataset.activeClipId === String(cut.id));
            if (held && !claimed.has(held)) { claimed.add(held); return held; }

            const src = this._videoSrcForCut(cut);
            const target = this._targetSecondsFor(cut, currentFrame);

            // O buffer no ar já está com a imagem certa: emendar nele é sempre melhor que abrir o arquivo de novo.
            const shown = this._layerShown[layerKey];
            if (shown && !claimed.has(shown) && shown.getAttribute("src") &&
                shown.dataset.loadedSrc === src &&
                Math.abs(shown.currentTime - target) < BUFFER_CONTINUITY_TOLERANCE) {
                claimed.add(shown);
                return shown;
            }

            const busy = new Set(Object.values(this._layerShown).filter(Boolean));
            const idle = pool.filter(e => !claimed.has(e) && !busy.has(e));
            const el = idle.find(e => e.dataset.loadedSrc === src)
                || idle.find(e => !e.dataset.activeClipId)
                || idle[0]
                || pool.find(e => !claimed.has(e))
                || null;
            if (el) claimed.add(el);
            return el;
        };

        // Prepara a camada e devolve o elemento que deve estar visível AGORA.
        const applyLayer = (cut, layerKey, zIndex, opacityOverride = null) => {
            if (!cut || !this._videoSrcForCut(cut)) {
                this._layerShown[layerKey] = null;
                return null;
            }

            const el = claimBuffer(cut, layerKey);
            if (!el) { this._layerShown[layerKey] = null; return null; }
            liveEls.add(el);

            const wasOnAir = this._layerShown[layerKey] === el && el.readyState > 0;
            this._prepareBuffer(el, cut, currentFrame, true);
            el.style.zIndex = String(zIndex);
            this.applyMediaEffects(el, cut, currentFrame, opacityOverride);

            const prev = this._layerShown[layerKey];
            if (wasOnAir || this._bufferHasFrame(el, cut, currentFrame) || !prev || el.readyState >= 1) {
                this._layerShown[layerKey] = el;
                return el;
            }

            this._awaitBuffer(el);
            return (prev && prev !== el) ? prev : el;
        };

        videoLayers.forEach(layer => {
            const el = applyLayer(layer.cut, layer.key, layer.zIndex, layer.opacity);
            if (el) onAirVideos.add(el);
        });

        // Pré-carrega os próximos clipes nos buffers ociosos
        this._preloadUpcoming(cuts, currentFrame, videoTracks, pool, claimed);
        this._preloadUpcomingAudio(cuts, currentFrame);

        pool.forEach(el => {
            if (onAirVideos.has(el)) {
                if (el.style.display !== "block") el.style.display = "block";
                return;
            }
            if (claimed.has(el)) {
                if (el.style.display !== "block") el.style.display = "block";
                el.style.opacity = "0";
                el.style.zIndex = "0";
                if (!liveEls.has(el) && !el.paused && typeof el.pause === "function") el.pause();
            } else {
                if (el.style.display !== "none") el.style.display = "none";
                if (!el.paused && typeof el.pause === "function") el.pause();
                el.dataset.activeClipId = "";
            }
        });

        // ────────── CAMADAS DE FOTO (STILL) ──────────
        const photoCuts = allLayerItems.filter(item => item.cut && item.cut.type === "photo" && !item.cut.disabled);
        const photoPool = this._photoPool(photoCuts.length);
        photoPool.forEach((imgSlot, idx) => {
            const item = photoCuts[idx];
            if (item) {
                this.applyPhotoSlot(imgSlot, item.cut, currentFrame, item.zIndex, item.opacity);
            } else {
                this.applyPhotoSlot(imgSlot, null, currentFrame, idx === 0 ? 2 : 11);
            }
        });

        // ────────── CAMADAS DE COR SÓLIDA (COLOR MATTE) ──────────
        const matteCuts = allLayerItems.filter(item => item.cut && (item.cut.kind === "color_matte" || item.cut.type === "color_matte") && !item.cut.disabled);
        const mattePool = this._mattePool(matteCuts.length);
        mattePool.forEach((matteSlot, idx) => {
            const item = matteCuts[idx];
            if (item) {
                this.applyMatteSlot(matteSlot, item.cut, currentFrame, item.zIndex, item.opacity);
            } else {
                this.applyMatteSlot(matteSlot, null, currentFrame, idx === 0 ? 1 : 10);
            }
        });

        // ────────── CAMADA DE AJUSTE CUMULATIVA (ADJUSTMENT LAYER) ──────────
        const adjEl = this.el("program-player-adjustment");
        this.applyAdjustmentLayer(adjEl, cuts, currentFrame, {
            base: baseTrack ? baseTrack.id : null,
            overlay: overlayTrack ? overlayTrack.id : null,
            mediaTracks: mediaTracksPayload
        });

        // Cada pista de áudio tem seu próprio elemento <audio> tocando o clipe sob o playhead
        this.syncAudioTracks(cuts, currentFrame);

        // Atualiza overlay de transformação (Fase 4)
        this.syncTransformOverlay();

        // Atualiza camada de texto e títulos com interpolação de keyframes (Fase 2)
        if (this.textOverlayManager) {
            this.textOverlayManager.sync();
        }
        } catch (err) {
            console.warn("[ProgramPlayer] Erro durante syncVideoToPlayhead:", err);
        }
    }

    /**
     * Pool de buffers <video> do Program: 2 camadas no ar (base + sobreposição) e 2 buffers
     * livres para o pré-carregamento do próximo clipe de cada camada. Os buffers extras são
     * criados sob demanda caso o HTML não os traga ou haja 3+ pistas simultâneas.
     */
    _videoPool(minSize = 4) {
        const baseIds = ["program-video-a", "program-video-b", "program-video-c", "program-video-d"];
        const targetSize = Math.max(4, minSize || 4, this._videoPoolSize || 4);
        if (targetSize > (this._videoPoolSize || 4)) this._videoPoolSize = targetSize;
        const ids = [...baseIds];
        for (let n = 5; n <= targetSize; n++) {
            ids.push(`program-video-extra-${n}`);
        }
        const mediaContainer = this.el("program-media-viewport") || this.el("program-player-viewport");
        const pool = [];

        ids.forEach(id => {
            let el = this.el(id);
            if (!el && mediaContainer) {
                el = mediaContainer.ownerDocument.createElement("video");
                el.id = id;
                el.preload = "auto";
                el.muted = true;
                el.playsInline = true;
                el.style.cssText = "position:absolute; inset:0; width:100%; height:100%; max-width:none; max-height:none; display:none;";
                mediaContainer.appendChild(el);
            }
            if (!el) return;
            if (!el._capiauSeekInit) {
                el._capiauSeekInit = true;
                el._pendingSeekTarget = null;
                el.addEventListener("seeked", () => {
                    if (el._pendingSeekTarget !== null && el._pendingSeekTarget !== undefined) {
                        const target = el._pendingSeekTarget;
                        el._pendingSeekTarget = null;
                        const fpsVal = TIMELINE_STATE?.fps || 24;
                        if (Math.abs(el.currentTime - target) > (0.5 / fpsVal)) {
                            el.currentTime = Math.max(0, target);
                        }
                    }
                });
            }
            // Ao restaurar um pop-out o workspace limpa o src de todos os <video> do painel:
            // sem zerar o dataset o buffer ficaria "carregado" com um arquivo que saiu.
            if (!el.getAttribute("src") && el.dataset.loadedSrc) {
                el.dataset.loadedSrc = "";
                el.dataset.activeClipId = "";
            }
            pool.push(el);
        });

        // Se um buffer que estava no ar saiu do DOM (pop-out/restauração), esquece a referência.
        if (this._layerShown) {
            Object.keys(this._layerShown).forEach(k => {
                if (this._layerShown[k] && !pool.includes(this._layerShown[k])) this._layerShown[k] = null;
            });
        }
        return pool;
    }

    /** Pool expansível de slots <img> para fotos em múltiplas pistas simultâneas. */
    _photoPool(minSize = 2) {
        const baseIds = ["program-player-photo", "program-player-photo-b"];
        const targetSize = Math.max(2, minSize || 2, this._photoPoolSize || 2);
        if (targetSize > (this._photoPoolSize || 2)) this._photoPoolSize = targetSize;
        const ids = [...baseIds];
        for (let n = 3; n <= targetSize; n++) {
            ids.push(`program-player-photo-${n}`);
        }
        const mediaContainer = this.el("program-media-viewport") || this.el("program-player-viewport");
        const pool = [];
        ids.forEach(id => {
            let el = this.el(id);
            if (!el) {
                const prev = pool[pool.length - 1];
                const parent = prev?.parentNode || mediaContainer;
                const doc = prev?.ownerDocument || parent?.ownerDocument || (typeof document !== "undefined" ? document : null);
                if (doc && parent) {
                    el = (prev && typeof prev.cloneNode === "function") ? prev.cloneNode(false) : doc.createElement("img");
                    el.id = id;
                    el.src = "";
                    el.style.cssText = "display:none; position: absolute; inset: 0; width: 100%; height: 100%; max-width: none; max-height: none;";
                    if (prev && prev.parentNode === parent) {
                        parent.insertBefore(el, prev.nextSibling);
                    } else {
                        parent.appendChild(el);
                    }
                }
            }
            if (el) pool.push(el);
        });
        return pool;
    }

    /** Pool expansível de slots <div> para color mattes em múltiplas pistas simultâneas. */
    _mattePool(minSize = 2) {
        const baseIds = ["program-player-matte", "program-player-matte-b"];
        const targetSize = Math.max(2, minSize || 2, this._mattePoolSize || 2);
        if (targetSize > (this._mattePoolSize || 2)) this._mattePoolSize = targetSize;
        const ids = [...baseIds];
        for (let n = 3; n <= targetSize; n++) {
            ids.push(`program-player-matte-${n}`);
        }
        const mediaContainer = this.el("program-media-viewport") || this.el("program-player-viewport");
        const pool = [];
        ids.forEach(id => {
            let el = this.el(id);
            if (!el) {
                const prev = pool[pool.length - 1];
                const parent = prev?.parentNode || mediaContainer;
                const doc = prev?.ownerDocument || parent?.ownerDocument || (typeof document !== "undefined" ? document : null);
                if (doc && parent) {
                    el = (prev && typeof prev.cloneNode === "function") ? prev.cloneNode(false) : doc.createElement("div");
                    el.id = id;
                    el.style.cssText = "display: none; position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none;";
                    if (prev && prev.parentNode === parent) {
                        parent.insertBefore(el, prev.nextSibling);
                    } else {
                        parent.appendChild(el);
                    }
                }
            }
            if (el) pool.push(el);
        });
        return pool;
    }

    /** Caminho do arquivo de vídeo de um clipe (null para fotos, cor sólida, camadas de ajuste ou mídia ausente). */
    _videoSrcForCut(cut) {
        if (!cut || cut.type === "photo" || cut.kind === "adjustment" || cut.kind === "color_matte" || cut.type === "color_matte") return null;
        let videoId = cut.parent_video_id || cut.video_id;
        let videoData = STATE.allVideos.find(v => String(v.id) === String(videoId));
        if (!videoData && String(videoId).startsWith("subclip_")) {
            const subclips = (typeof window.getProjectSubclips === "function") ? window.getProjectSubclips() : [];
            const foundSub = subclips.find(s => String(s.id) === String(videoId));
            if (foundSub && foundSub.parent_video_id) {
                videoId = foundSub.parent_video_id;
                videoData = STATE.allVideos.find(v => String(v.id) === String(videoId));
            }
        }
        if (!videoData) return null;
        const realId = videoData.parent_video_id || videoData.id;
        if (videoData.proxy_path && (videoData.proxy_path.startsWith("/") || videoData.proxy_path.startsWith("http"))) {
            return videoData.proxy_path;
        }
        if (videoData.src) {
            return videoData.src;
        }
        return `/api/video/${realId}/stream`;
    }

    /** Instante do arquivo (em segundos) correspondente a um frame da timeline com suporte a handles e hard boundaries. */
    _targetSecondsFor(cut, frame) {
        return this._targetInfoFor(cut, frame).sec;
    }

    /**
     * Como `_targetSecondsFor`, mas diz também se o instante está PRESO num limite:
     * `pinned` = o instante que a agulha pede cai fora do que o arquivo (ou o `in`/`out` com
     * hard_boundaries) pode dar, e o resultado foi segurado na borda. É o `tpad=clone` do export:
     * nesse trecho o quadro fica congelado, então o <video> tem de ficar PAUSADO, não tocando.
     */
    _targetInfoFor(cut, frame) {
        if (!cut) return { sec: 0, pinned: false, cauda: false };
        if (cut.is_freeze) {
            return { sec: (typeof cut.freeze_time === "number" && !isNaN(cut.freeze_time)) ? cut.freeze_time : (cut.in || 0), pinned: false, cauda: false };
        }
        const fps = TIMELINE_STATE?.fps || 24;
        const inSec = (typeof cut.in === "number" && !isNaN(cut.in)) ? cut.in : ((cut.inFrame || 0) / fps);
        const durFrames = Math.max(1, (cut.outFrame || 0) - (cut.inFrame || 0));
        const clipSpeed = (typeof cut.speed === "number" && cut.speed > 0) ? cut.speed : 1.0;
        const outSec = (typeof cut.out === "number" && !isNaN(cut.out))
            ? cut.out
            : (inSec + (durFrames / fps) * clipSpeed);

        const startFrame = (typeof cut.timelineStartFrame === "number" && !isNaN(cut.timelineStartFrame)) ? cut.timelineStartFrame : 0;
        const curFrame = (typeof frame === "number" && !isNaN(frame)) ? frame : 0;
        const offsetSec = ((curFrame - startFrame) / fps) * clipSpeed;
        const frameDurSec = 1 / fps;

        // Reverso alinhado ao Export (out - 1 frame): corte [in, out) sem vazar o quadro seguinte.
        // Tocando, a agulha anda em frações de quadro. No avanço a fração cai dentro do mesmo quadro do arquivo;
        // para trás ela já cairia no quadro seguinte. Por isso aqui valem quadros inteiros: cada quadro do
        // arquivo fica no ar pela duração toda, como no `reverse` do export (vale também abaixo de 1x).
        const offsetReversoSec = Math.floor(Math.floor(curFrame - startFrame + 1e-6) * clipSpeed + 1e-6) / fps;
        let rawSec = cut.reverse
            ? (outSec - frameDurSec - offsetReversoSec)
            : (inSec + offsetSec);

        // Clamping de handles vs hard boundaries:
        // Clipes com hard_boundaries congelam no primeiro/último frame.
        // Clipes com folga de mídia (handles) avançam até os limites reais do arquivo de vídeo.
        let minAllowed = 0;
        let maxAllowed = Infinity;

        if (cut.reverse && !cut.hard_boundaries) {
            // Plano invertido, como no export (grafo_video.py): o que entra na fusão usa a imagem que sobra
            // DEPOIS do `out`; o que sai, a que sobra ANTES do `in`. Só congela onde o arquivo acaba: no
            // quadro 0 ou no último quadro (`maxFrames − 1`; o alvo aqui é o começo do quadro, não o fim).
            const maxFrames = (typeof TIMELINE_STATE?.getMaxMediaFrames === "function")
                ? TIMELINE_STATE.getMaxMediaFrames(cut) : Infinity;
            if (Number.isFinite(maxFrames)) {
                // O plano nunca é cortado por uma duração anotada menor do que o trecho que ele já usa.
                maxAllowed = Math.max(outSec, maxFrames / fps) - frameDurSec;
            }
        } else if (cut.hard_boundaries) {
            minAllowed = inSec;
            // O plano é [in, out): `out` já é o primeiro quadro FORA dele. O export (tpad=clone) congela o
            // último quadro de dentro (o que tem instante < out). No avanço, o alvo fica um fio ANTES de `out`
            // (1 ms): cai dentro do último quadro de dentro e não no começo exato do seguinte, e não depende de
            // `out` estar alinhado à grade de quadros do arquivo.
            maxAllowed = cut.reverse
                ? Math.max(inSec, outSec - frameDurSec)
                : Math.max(inSec, outSec - Math.min(0.001, frameDurSec / 4));
        } else {
            if (cut.is_subclip && typeof cut.subclip_in === "number") {
                minAllowed = cut.subclip_in;
            }
            if (typeof TIMELINE_STATE?.getMaxMediaFrames === "function") {
                const maxFrames = TIMELINE_STATE.getMaxMediaFrames(cut);
                if (Number.isFinite(maxFrames)) {
                    maxAllowed = maxFrames / fps;
                }
            }
        }

        const sec = Math.max(minAllowed, Math.min(maxAllowed, rawSec));
        // 1e-6 s só absorve arredondamento de ponto flutuante: no quadro exato do limite NÃO está preso.
        const pinned = rawSec < minAllowed - 1e-6 || rawSec >= maxAllowed - 1e-6;
        // `cauda`: preso no `out` de um plano com hard_boundaries (o quadro congelado é o último de dentro).
        const cauda = pinned && !!cut.hard_boundaries && !cut.reverse && rawSec >= maxAllowed - 1e-6;
        return { sec, pinned, cauda };
    }

    /** true quando o buffer já tem o quadro certo decodificado e pode ir ao ar sem piscar. */
    _bufferHasFrame(el, cut, frame) {
        if (!el || !cut) return false;
        if (el.dataset.activeClipId !== String(cut.id)) return false;
        if (el.readyState < 2 /* HAVE_CURRENT_DATA */ || el.seeking) return false;
        return Math.abs(el.currentTime - this._targetSecondsFor(cut, frame)) < 0.5;
    }

    /**
     * Recompõe assim que o buffer terminar de abrir/posicionar. Necessário com o player
     * pausado (frame a frame / scrub), onde não há laço de animação para tentar de novo.
     */
    _awaitBuffer(el) {
        if (!el || el._capiauAwaiting) return;
        el._capiauAwaiting = true;
        const onReady = () => {
            el.removeEventListener("seeked", onReady);
            el.removeEventListener("loadeddata", onReady);
            el.removeEventListener("canplay", onReady);
            el._capiauAwaiting = false;
            this.syncVideoToPlayhead();
        };
        el.addEventListener("seeked", onReady);
        el.addEventListener("loadeddata", onReady);
        el.addEventListener("canplay", onReady);
    }

    /**
     * Deixa um buffer com o arquivo certo, no instante certo.
     * live=false ⇒ pré-carga: abre o arquivo, posiciona no primeiro frame do clipe e fica parado.
     *
     * SINCRONIA SEM SEEK-LOOP: seek "duro" num vídeo em reprodução trava o decoder
     * (~100-300ms), o que aumenta a deriva e dispara o próximo seek. Em reprodução a deriva
     * é corrigida via playbackRate (como nas NLEs); seek duro só em descontinuidade real.
     */
    _prepareBuffer(el, cut, frame, live) {
        const src = this._videoSrcForCut(cut);
        if (!el || !src) return;

        const srcChanged = el.dataset.loadedSrc !== src || !el.getAttribute("src");
        if (srcChanged) {
            el.preload = "auto";
            el.src = src;
            el.dataset.loadedSrc = src;
            el.load();
        }

        const { sec: target, pinned, cauda } = this._targetInfoFor(cut, frame);
        const clipChanged = el.dataset.activeClipId !== String(cut.id);
        if (clipChanged) el.dataset.activeClipId = String(cut.id);

        const drift = el.currentTime - target;
        const clipSpeed = (cut && typeof cut.speed === "number" && cut.speed > 0) ? cut.speed : 1.0;
        const isClipReversed = !!(cut && cut.reverse);

        // SINCRONIA COM VELOCIDADE (shuttle JKL e velocidade individual do clipe) SEM SEEK-LOOP:
        // Em reprodução, a deriva é corrigida suavemente via playbackRate em torno da
        // velocidade efetiva (baseRate); seek duro só em descontinuidade real.
        // Em reverso, o buffer fica pausado e o currentTime acompanha a agulha.
        const effectiveRate = this.playbackSpeed * clipSpeed;
        const baseRate = (this.isPlaying && effectiveRate > 0)
            ? Math.min(8.0, Math.max(0.1, effectiveRate)) : 1.0;

        if (cut && cut.is_freeze) {
            // Em quadros congelados (freeze frame), o buffer fica rigorosamente parado no alvo
            el._pendingSeekTarget = null;
            if (srcChanged || clipChanged || (Math.abs(drift) > 0.04 && !el.seeking)) {
                el.currentTime = Math.max(0, target);
            }
            if (el.playbackRate !== 1.0) el.playbackRate = 1.0;
        } else if (isClipReversed || this.playbackSpeed < 0) {
            // Clipe reverso ou shuttle reverso: mantenha o vídeo pausado e enfileire seeks se já estiver buscando
            const fpsVal = TIMELINE_STATE?.fps || 24;
            const minStep = Math.min(0.03, 0.5 / fpsVal);
            if (Math.abs(drift) > minStep) {
                if (el.seeking) {
                    el._pendingSeekTarget = Math.max(0, target);
                } else {
                    el._pendingSeekTarget = null;
                    el.currentTime = Math.max(0, target);
                }
            } else if (!el.seeking) {
                el._pendingSeekTarget = null;
            }
        } else if (pinned && this.isPlaying && this.playbackSpeed > 0) {
            // Instante preso no limite (cabeça sem sobra, cauda no fim do arquivo, hard_boundaries):
            // o export congela o quadro (tpad=clone). Aqui o vídeo fica PAUSADO no quadro de borda,
            // já posicionado, e só dá play quando a agulha passar do ponto (ramo "live" abaixo).
            el._pendingSeekTarget = null;
            // Na cauda com hard_boundaries a tolerância de 0,04 s não basta: o vídeo que vinha tocando para
            // exatamente em `out` (1º quadro FORA do plano) e ficaria ali. Vale o QUADRO mostrado, não a deriva.
            const fpsPin = TIMELINE_STATE?.fps || 24;
            const quadroErrado = cauda && Math.floor(el.currentTime * fpsPin + 1e-6) !== Math.floor(target * fpsPin + 1e-6);
            if (srcChanged || clipChanged || ((Math.abs(drift) > 0.04 || quadroErrado) && !el.seeking)) {
                el.currentTime = Math.max(0, target);
            }
            el.playbackRate = baseRate;
        } else if (srcChanged || (clipChanged && Math.abs(drift) > BUFFER_CONTINUITY_TOLERANCE)) {
            // Buffer entrando num clipe novo: posiciona antes de ir ao ar (está escondido).
            el._pendingSeekTarget = null;
            el.currentTime = Math.max(0, target);
            el.playbackRate = baseRate;
        } else if (live && this.isPlaying && this.playbackSpeed > 0) {
            el._pendingSeekTarget = null;
            if (Math.abs(drift) > 1.0) {
                el.currentTime = Math.max(0, target);
                el.playbackRate = baseRate;
            } else if (drift > 0.08) {
                el.playbackRate = baseRate * 0.92; // vídeo adiantado: segura levemente
            } else if (drift < -0.08) {
                el.playbackRate = baseRate * 1.08; // vídeo atrasado: acelera levemente
            } else if (el.playbackRate !== baseRate) {
                el.playbackRate = baseRate;
            }
        } else if (live) {
            // Pausado (scrub manual com a agulha):
            // 1) Usa limiar proporcional ao framerate para não pular quadros
            // 2) Se o elemento já estiver buscando (el.seeking), enfileira o target mais recente
            //    em _pendingSeekTarget sem abortar a decodificação da GPU/navegador
            const fpsVal = TIMELINE_STATE?.fps || 24;
            const minStep = 0.5 / fpsVal;
            if (Math.abs(drift) > minStep) {
                if (el.seeking) {
                    el._pendingSeekTarget = Math.max(0, target);
                } else {
                    el._pendingSeekTarget = null;
                    el.currentTime = Math.max(0, target);
                }
            } else if (!el.seeking) {
                el._pendingSeekTarget = null;
            }
            if (el.playbackRate !== 1.0) el.playbackRate = 1.0;
        }

        // Pistas de vídeo são só imagem: o áudio vem das pistas de áudio dedicadas
        el.muted = true;
        if (cut && cut.is_freeze) {
            if (!el.paused) el.pause();
        } else if (live && this.isPlaying && this.playbackSpeed > 0 && !isClipReversed && !pinned) {
            if (el.paused) el.play().catch(() => {});
        } else if (!el.paused) {
            el.pause();
        }
    }

    /**
     * true quando o clipe começa exatamente onde termina, no mesmo arquivo e sem salto de
     * mídia, o clipe que já está no ar — caso em que a virada é só trocar o id do clipe.
     */
    _continuesOnAir(cut, cuts) {
        if (!this._layerShown) return false;
        const onAir = Object.values(this._layerShown)
            .filter(Boolean)
            .map(e => e.dataset.activeClipId);
        if (!onAir.length) return false;

        const prev = cuts.find(c => c.track === cut.track &&
            (c.timelineStartFrame + (c.outFrame - c.inFrame)) === cut.timelineStartFrame);
        if (!prev || !onAir.includes(String(prev.id))) return false;

        const src = this._videoSrcForCut(cut);
        if (!src || this._videoSrcForCut(prev) !== src) return false;

        const fps = TIMELINE_STATE?.fps || 24;
        const prevOutSeconds = prev.in + ((prev.outFrame - prev.inFrame) / fps);
        return Math.abs(prevOutSeconds - cut.in) <= 0.02;
    }

    /**
     * Aquece os buffers ociosos com os próximos clipes das pistas de vídeo, dentro de uma
     * janela de antecedência. É isso que faz o clipe seguinte aparecer já no primeiro frame:
     * no instante do corte não há mais nada a carregar, só revelar o buffer.
     */
    _preloadUpcoming(cuts, currentFrame, videoTracks, pool, claimed) {
        if (!this._layerShown) this._layerShown = {};
        const fps = TIMELINE_STATE?.fps || 24;
        const lookaheadFrames = fps * 3; // ~3 s de antecedência para abrir e posicionar
        const trackIds = new Set(videoTracks.map(t => t.id));
        const busy = new Set(Object.values(this._layerShown || {}).filter(Boolean));

        const upcoming = cuts
            .filter(c => trackIds.has(c.track) &&
                         c.timelineStartFrame > currentFrame &&
                         (c.timelineStartFrame - currentFrame) <= lookaheadFrames &&
                         this._videoSrcForCut(c))
            .sort((a, b) => a.timelineStartFrame - b.timelineStartFrame);

        for (const cut of upcoming) {
            let targetFrame = cut.timelineStartFrame;
            const inEffect = (cut.effects || []).find(e => e.type === "crossfade" && e.side === "in" && e.transitionId && !e.disabled);
            const inTrans = inEffect
                ? (TIMELINE_STATE?.transitions || []).find(t => t.id === inEffect.transitionId)
                : (TIMELINE_STATE?.transitions || []).find(t => t.clipBId === cut.id && (t.kind === "video" || (t.type && (t.type.startsWith("video_") || t.type === "cross_dissolve"))));
            if (inTrans || inEffect) {
                const halfA = inTrans?.halfAFrames !== undefined
                    ? inTrans.halfAFrames
                    : (inEffect?.duration_s !== undefined ? Math.round(inEffect.duration_s * fps) : (inTrans?.durationFrames ? Math.floor(inTrans.durationFrames / 2) : 0));
                if (halfA > 0) {
                    targetFrame = Math.max(0, cut.timelineStartFrame - halfA);
                }
            }

            // Já aquecido: reserva o buffer, senão a varredura final o daria como ocioso
            // e o descartaria — os clipes ficariam se revezando no mesmo buffer.
            const held = pool.find(e => e.dataset.activeClipId === String(cut.id));
            if (held) {
                if (claimed.has(held) || busy.has(held)) {
                    // Já está no ar ou reivindicado pelas camadas ativas: não altere currentTime para evitar jitter/rewind
                    continue;
                }
                const target = this._targetSecondsFor(cut, targetFrame);
                if (Math.abs(held.currentTime - target) > BUFFER_CONTINUITY_TOLERANCE) {
                    held.currentTime = Math.max(0, target);
                }
                claimed.add(held);
                continue;
            }

            // Emenda perfeita (razor cut): o clipe que está no ar é do mesmo arquivo e acaba
            // exatamente onde este começa ⇒ o buffer no ar apenas continua rolando. Aquecer
            // outro buffer só gastaria um decoder e cortaria a reprodução contínua da mídia.
            // Transições exigem buffers sobrepostos, logo não devem pegar atalho de rolo contínuo.
            if (!(inTrans || inEffect) && this._continuesOnAir(cut, cuts)) continue;

            const idle = pool.filter(e => !claimed.has(e) && !busy.has(e));
            if (!idle.length) return;

            const src = this._videoSrcForCut(cut);
            const el = idle.find(e => e.dataset.loadedSrc === src)
                || idle.find(e => !e.dataset.activeClipId)
                || idle[0];
            claimed.add(el);
            this._prepareBuffer(el, cut, targetFrame, false);
        }
    }

    /**
     * Pré-carrega o áudio dos próximos clipes nas pistas de áudio usando o elemento reserva (_parReservaAudio).
     * Garante que na virada de corte entre arquivos diferentes o áudio já esteja no ponto exato sem latência.
     */
    _preloadUpcomingAudio(cuts, currentFrame) {
        if (!cuts || !cuts.length) return;
        const fps = TIMELINE_STATE?.fps || 24;
        const lookaheadFrames = fps * 3; // ~3 s de antecedência
        const audioTracks = (TIMELINE_STATE?.tracks || []).filter(t => t.kind === "audio" && (!TIMELINE_STATE.muteHiddenTracksPlayback || !t.hidden));

        audioTracks.forEach(track => {
            const principal = this.audioPool ? this.audioPool[track.id] : null;
            if (!principal) return;

            const upcoming = cuts
                .filter(c => c.track === track.id &&
                             c.timelineStartFrame > currentFrame &&
                             (c.timelineStartFrame - currentFrame) <= lookaheadFrames)
                .sort((a, b) => a.timelineStartFrame - b.timelineStartFrame);

            const nextCut = upcoming[0];
            if (!nextCut) return;

            const nextVidId = nextCut.parent_video_id || nextCut.video_id;
            let videoData = STATE.allVideos.find(v => String(v.id) === String(nextVidId));
            if (!videoData && String(nextVidId).startsWith("subclip_")) {
                const subclips = (typeof window.getProjectSubclips === "function") ? window.getProjectSubclips() : [];
                const foundSub = subclips.find(s => String(s.id) === String(nextVidId));
                if (foundSub && foundSub.parent_video_id) {
                    videoData = STATE.allVideos.find(v => String(v.id) === String(foundSub.parent_video_id));
                }
            }
            if (!videoData) return;

            const alvo = this._fonteAudioEfetiva(nextCut, videoData);
            const audioSrc = alvo.src;

            const cutInSec = (nextCut.in !== undefined && nextCut.in !== null && Number.isFinite(nextCut.in))
                ? nextCut.in
                : ((nextCut.inFrame || 0) / fps);

            // Se for corte contíguo no mesmo arquivo de áudio, o elemento principal continuará direto sem reserva
            if (principal.dataset.loadedSrc === audioSrc) {
                const durFrames = nextCut.timelineStartFrame - currentFrame;
                const projectedTime = principal.currentTime + (durFrames / fps);
                if (Math.abs(projectedTime - cutInSec) <= BUFFER_CONTINUITY_TOLERANCE) {
                    return;
                }
            }

            const reserva = this._parReservaAudio(track.id, principal);
            if (!reserva) return;

            const targetSeconds = alvo.tratado ? 0 : cutInSec;
            if (reserva.dataset.loadedSrc !== audioSrc || reserva.dataset.activeClipId !== String(nextCut.id)) {
                reserva.preload = "auto";
                reserva.src = audioSrc;
                reserva.dataset.loadedSrc = audioSrc;
                reserva.dataset.audioTratado = alvo.tratado ? "1" : "";
                reserva.dataset.activeClipId = String(nextCut.id);
                reserva.load();
            }

            if (reserva.readyState >= 1 && !reserva.seeking && Math.abs(reserva.currentTime - targetSeconds) > 0.05) {
                reserva.currentTime = Math.max(0, targetSeconds);
            }
            if (!reserva.paused) reserva.pause();
        });
    }

    /**
     * Compõe uma camada de foto (still) num elemento <img>.
     * cut null ⇒ oculta a camada. Aplica enquadramento/movimento via applyPhotoEffects.
     */
    applyPhotoSlot(imgEl, cut, currentFrame, zIndex = 2, opacityOverride = null) {
        if (!imgEl) return;
        if (!cut) {
            if (imgEl.style.display !== "none") imgEl.style.display = "none";
            imgEl.dataset.activeClipId = "";
            return;
        }
        const photo = STATE.allPhotos.find(p => String(p.id) === String(cut.photo_id));
        if (!photo) {
            if (imgEl.style.display !== "none") imgEl.style.display = "none";
            imgEl.dataset.activeClipId = "";
            return;
        }
        const src = (photo.proxy_path && (photo.proxy_path.startsWith('/') || photo.proxy_path.startsWith('http')))
            ? photo.proxy_path 
            : `/api/photo/${photo.id}/file`;
        if (imgEl.dataset.loadedSrc !== src) {
            imgEl.src = src;
            imgEl.dataset.loadedSrc = src;
        }
        imgEl.dataset.activeClipId = String(cut.id);
        imgEl.style.zIndex = String(zIndex);
        if (imgEl.style.display !== "block") imgEl.style.display = "block";
        this.applyMediaEffects(imgEl, cut, currentFrame, opacityOverride);
    }

    /**
     * Compõe uma camada de cor sólida (color_matte) pura em um elemento <div> (#program-player-matte).
     * cut null ⇒ oculta a camada. Aplica cor de fundo, opacidade, transform e crop.
     */
    applyMatteSlot(matteEl, cut, currentFrame, zIndex = 1, opacityOverride = null) {
        if (!matteEl) return;
        if (!cut || (cut.kind !== "color_matte" && cut.type !== "color_matte") || cut.disabled) {
            matteEl.style.display = "none";
            matteEl.style.backgroundColor = "";
            matteEl.style.mixBlendMode = "normal";
            matteEl.dataset.activeClipId = "";
            return;
        }

        matteEl.style.display = "block";
        matteEl.style.position = "absolute";
        matteEl.style.inset = "0";
        matteEl.style.pointerEvents = "none";
        matteEl.style.backgroundColor = cut.color || "#000000";
        matteEl.style.zIndex = String(zIndex);
        matteEl.dataset.activeClipId = String(cut.id);

        const effects = Array.isArray(cut.effects) ? cut.effects : [];
        const tf = effects.find(e => e.type === "transform" && !e.disabled) || {};
        const crop = effects.find(e => e.type === "crop" && !e.disabled);
        const blendMode = (cut.blend_mode || cut.blendMode || tf.blend_mode || tf.blendMode || "normal").toLowerCase();
        matteEl.style.mixBlendMode = blendMode;

        // Camadas de ajuste acima desta pista NÃO entram aqui: applyAdjustmentLayer as compõe
        // por cima com backdrop-filter, como o export.

        // Aplica efeitos de cor do próprio clipe de cor sólida (se houver)
        const col = effects.find(e => e.type === "color" && !e.disabled) || {};
        const colParts = [];
        if (!col.disabled) {
            if (typeof col.brightness === "number" && col.brightness !== 0) {
                colParts.push(`brightness(${((col.brightness + 100) / 100).toFixed(2)})`);
            }
            if (typeof col.contrast === "number" && col.contrast !== 0) {
                colParts.push(`contrast(${((col.contrast + 100) / 100).toFixed(2)})`);
            }
            if (typeof col.saturation === "number" && col.saturation !== 100) {
                colParts.push(`saturate(${(col.saturation / 100).toFixed(2)})`);
            }
            if (typeof col.hue === "number" && col.hue !== 0) {
                colParts.push(`hue-rotate(${col.hue}deg)`);
            }
            if (typeof col.sepia === "number" && col.sepia > 0) {
                colParts.push(`sepia(${(col.sepia / 100).toFixed(2)})`);
            }
            if (typeof col.grayscale === "number" && col.grayscale > 0) {
                colParts.push(`grayscale(${(col.grayscale / 100).toFixed(2)})`);
            }
            if (typeof col.blur === "number" && col.blur > 0) {
                colParts.push(`blur(${col.blur}px)`);
            }
        }
        matteEl.style.filter = colParts.join(" ");

        // Modulação de Fade In / Fade Out em Cor Sólida (Task: /boost fade in / fade out deve modular cor solida)
        const fps = (window.TIMELINE_STATE && window.TIMELINE_STATE.fps) || 24;
        let fadeOpacity = 1.0;
        if (typeof opacityOverride === "number" && Number.isFinite(opacityOverride)) {
            fadeOpacity = opacityOverride;
        } else if (typeof computeClipFadeFactor === "function") {
            fadeOpacity = computeClipFadeFactor(cut, currentFrame, fps);
        } else if (typeof computeAdjustmentFadeFactor === "function") {
            fadeOpacity = computeAdjustmentFadeFactor(cut, currentFrame, fps);
        } else {
            const durFrames = Math.max(1, ((cut.outFrame || 0) - (cut.inFrame || 0)) ||
                Math.round(((cut.out || 0) - (cut.in || 0)) * fps) ||
                Math.round(((cut.duration_s !== undefined ? cut.duration_s : (cut.duration || 0))) * fps));
            const startFrame = cut.timelineStartFrame !== undefined
                ? cut.timelineStartFrame
                : Math.round((cut.timeline_start || 0) * fps);
            const tIn = (currentFrame - startFrame) / fps;
            const tOut = (startFrame + durFrames - currentFrame) / fps;
            effects.filter(e => e && e.type === "crossfade").forEach(cf => {
                if (cf.disabled || cf.transitionId) return;
                const durVal = cf.duration_s !== undefined ? cf.duration_s : (cf.duration !== undefined ? cf.duration : 0.5);
                if (typeof durVal === "number" && durVal <= 0) return;
                const d = Math.max(0.001, durVal);
                if (cf.side === "in" && tIn < d) {
                    const p = Math.max(0, Math.min(1, tIn / d));
                    const factor = evaluateFadeCurve(p, cf.curve || "linear", cf.tension || 0);
                    if (typeof factor === "number" && Number.isFinite(factor)) fadeOpacity = Math.min(fadeOpacity, factor);
                }
                if (cf.side === "out" && tOut < d) {
                    const p = Math.max(0, Math.min(1, tOut / d));
                    const factor = evaluateFadeCurve(p, cf.curve || "linear", cf.tension || 0);
                    if (typeof factor === "number" && Number.isFinite(factor)) fadeOpacity = Math.min(fadeOpacity, factor);
                }
            });
        }

        const tfOp = (typeof tf.opacity === "number")
            ? Math.max(0, Math.min(1, tf.opacity))
            : ((typeof cut.opacity === "number") ? Math.max(0, Math.min(1, cut.opacity)) : 1.0);
        const op = tfOp * fadeOpacity;
        matteEl.style.opacity = String((typeof op === "number" && Number.isFinite(op)) ? Math.max(0, Math.min(1, op)) : 1.0);

        const scale = (typeof tf.scale === "number") ? tf.scale : 1.0;
        const x = tf.x || 0;
        const y = tf.y || 0;
        const rot = tf.rotation || 0;

        const tfParts = [];
        if (scale !== 1.0) tfParts.push(`scale(${scale})`);
        if (x !== 0 || y !== 0) tfParts.push(`translate(${x}px, ${y}px)`);
        if (rot !== 0) tfParts.push(`rotate(${rot}deg)`);
        matteEl.style.transform = tfParts.length > 0 ? tfParts.join(" ") : "";

        const { top: cropTop, right: cropRight, bottom: cropBottom, left: cropLeft } = normalizeCropInset(crop);

        if (cropTop > 0 || cropRight > 0 || cropBottom > 0 || cropLeft > 0) {
            matteEl.style.clipPath = `inset(${cropTop}% ${cropRight}% ${cropBottom}% ${cropLeft}%)`;
        } else {
            matteEl.style.clipPath = "";
        }
    }

    /**
     * Compõe as camadas de ajuste ativas no playhead com CSS backdrop-filter, como o export
     * (grafo_video.py, _cadeia_ajuste): tudo o que está ABAIXO da pista da camada recebe por
     * cima uma cópia filtrada com a força cheia, com alfa = opacidade × fade, só dentro do
     * crop e com o modo de mesclagem da camada. Os clipes não recebem nada da camada.
     *
     * Cada camada ativa tem o seu elemento, empilhado entre as camadas do monitor que ficam
     * abaixo e acima da pista dela. `camadas` = { base, overlay, mediaTracks? }: pistas dos
     * clipes no ar. Sem elas, as camadas ficam acima de tudo.
     */
    applyAdjustmentLayer(adjEl, cuts, currentFrame, camadas = null) {
        if (!adjEl) return;

        // Identifica camadas de ajuste ativas no playhead
        const activeAdjustments = (cuts || []).filter(c => {
            if (!c || c.kind !== "adjustment" || c.disabled) return false;
            const start = c.timelineStartFrame || 0;
            const dur = (c.outFrame || 0) - (c.inFrame || 0);
            return currentFrame >= start && currentFrame < start + dur;
        });

        // Da pista mais baixa para a mais alta: a de cima filtra o resultado da de baixo
        const getTrackLevel = (trackId) => {
            if (window.TIMELINE_STATE?.getTrackLevel) return window.TIMELINE_STATE.getTrackLevel(trackId);
            const m = String(trackId || "").match(/^V(\d+)$/i);
            return m ? parseInt(m[1], 10) : 0;
        };
        activeAdjustments.sort((a, b) => getTrackLevel(a.track) - getTrackLevel(b.track));

        const els = this._adjustmentEls(adjEl, activeAdjustments.length);
        els.slice(activeAdjustments.length).forEach(el => this._hideAdjustmentEl(el));

        const mediaTracksSorted = (camadas && Array.isArray(camadas.mediaTracks))
            ? [...camadas.mediaTracks].sort((a, b) => a.level - b.level)
            : null;
        const gapOffsets = new Map();
        const nivelBase = camadas && camadas.base ? getTrackLevel(camadas.base) : null;
        const nivelSobre = camadas && camadas.overlay ? getTrackLevel(camadas.overlay) : null;
        const fps = window.TIMELINE_STATE?.fps || 24;

        activeAdjustments.forEach((adj, i) => {
            const el = els[i];
            if (!el) return; // sem DOM para criar outro elemento

            // Primeiro bloco de cada tipo; desligado = ausente (igual a _bloco_ativo do export)
            const effects = Array.isArray(adj.effects) ? adj.effects : [];
            const bloco = (tipo) => {
                const b = effects.find(e => e && e.type === tipo);
                return (b && !b.disabled) ? b : null;
            };
            const cor = bloco("color");
            const crop = bloco("crop");
            const tf = bloco("transform");
            const tfBruto = effects.find(e => e && e.type === "transform");

            const fadeFactor = (typeof computeAdjustmentFadeFactor === "function")
                ? computeAdjustmentFadeFactor(adj, currentFrame, fps)
                : 1.0;
            const opTf = (tf && typeof tf.opacity === "number") ? tf.opacity : 1.0;
            const op = opTf * fadeFactor;

            let z;
            const nivel = getTrackLevel(adj.track);
            if (!camadas) {
                z = 25 + i;
            } else if (mediaTracksSorted) {
                let below = null;
                for (let mIdx = 0; mIdx < mediaTracksSorted.length; mIdx++) {
                    if (mediaTracksSorted[mIdx].level < nivel) {
                        below = mediaTracksSorted[mIdx];
                    }
                }
                if (!below) {
                    z = 0; // abaixo de todas as pistas de mídia ativas
                } else {
                    const countInGap = gapOffsets.get(below.zBase) || 0;
                    gapOffsets.set(below.zBase, countInGap + 1);
                    z = below.zBase + 2 + Math.min(1, countInGap);
                }
            } else if (nivelSobre !== null && nivel > nivelSobre) {
                z = 20 + i; // acima da sobreposição
            } else if (nivelBase !== null && nivel > nivelBase) {
                z = 5 + i;  // entre a base e a sobreposição
            } else {
                z = 0;      // abaixo dos clipes no ar: só filtra o fundo preto
            }

            const filterStr = cor ? buildCssBackdropFilter([cor]) : "none";
            el.style.display = "block";
            el.style.position = "absolute";
            el.style.inset = "0";
            el.style.pointerEvents = "none";
            el.style.zIndex = String(z);
            el.style.backdropFilter = filterStr;
            el.style.webkitBackdropFilter = filterStr;
            el.style.opacity = String(Number.isFinite(op) ? Math.max(0, Math.min(1, op)) : 1.0);
            el.style.mixBlendMode = (adj.blend_mode || adj.blendMode || tfBruto?.blend_mode || tfBruto?.blendMode || "normal").toLowerCase();

            const { top, right, bottom, left } = normalizeCropInset(crop);
            el.style.clipPath = (top > 0 || right > 0 || bottom > 0 || left > 0)
                ? `inset(${top}% ${right}% ${bottom}% ${left}%)`
                : "";
        });
    }

    /** Elemento da camada de ajuste do HTML mais os irmãos extras (-2, -3...), criados sob
     *  demanda logo depois dele quando há mais de uma camada ativa ao mesmo tempo. Devolve
     *  também os extras já criados que sobram, para quem chama poder escondê-los. */
    _adjustmentEls(adjEl, quantas) {
        const els = [adjEl];
        const total = Math.max(quantas, this._adjustmentElsCriados || 1);
        for (let n = 2; n <= total; n++) {
            const id = `program-player-adjustment-${n}`;
            let el = this.el(id);
            if (!el) {
                const anterior = els[els.length - 1];
                if (typeof adjEl.cloneNode !== "function" || !anterior.parentNode) break;
                el = adjEl.cloneNode(false);
                el.id = id;
                anterior.parentNode.insertBefore(el, anterior.nextSibling);
            }
            els.push(el);
        }
        this._adjustmentElsCriados = Math.max(this._adjustmentElsCriados || 1, els.length);
        return els;
    }

    _hideAdjustmentEl(el) {
        el.style.display = "none";
        el.style.backdropFilter = "none";
        el.style.webkitBackdropFilter = "none";
        el.style.clipPath = "";
        el.style.mixBlendMode = "normal";
        el.dataset.activeClipId = "";
    }

    /**
     * Aplica enquadramento (fit/fill), transformações geométricas (posição, escala, rotação, opacidade),
     * crop/movimento (Ken Burns) e filtros de cor (brilho, contraste, saturação, matiz, sépia, grayscale, blur)
     * e fades à foto ou vídeo, derivando o progresso a partir do frame atual.
     */
    applyMediaEffects(el, cut, currentFrame, opacityOverride = null) {
        if (!el || !cut) return;
        const effects = cut.effects || [];
        const fps = TIMELINE_STATE.fps || 24;
        const durFrames = Math.max(1, cut.outFrame - cut.inFrame);
        const p = Math.min(1, Math.max(0, (currentFrame - cut.timelineStartFrame) / durFrames));

        // 1. Enquadramento (fit/fill) — padrão NLE: fit (contain), sem crop destrutivo
        const fit = effects.find(e => e.type === "fit");
        const fitMode = fit ? fit.mode : "fit";
        el.style.objectFit = (fitMode === "fit") ? "contain" : "cover";
        el.style.transformOrigin = "center center";

        // 2. Transformações Geométricas e Movimento (Ken Burns)
        const kb = effects.find(e => e.type === "ken_burns");
        const tf = effects.find(e => e.type === "transform") || {};

        let scale = 1.0;
        let tx = 0;
        let ty = 0;
        let baseOpacity = 1.0;

        const media = cut.type === "photo"
            ? STATE.allPhotos?.find(p => String(p.id) === String(cut.photo_id))
            : (STATE.allVideos?.find(v => String(v.id) === String(cut.video_id)) ||
               STATE.allVideos?.find(v => String(v.id) === String(cut.parent_video_id)));
        const mediaRot = (media && media.rotation) ? media.rotation : 0;
        const cutRot = cut.rotation !== undefined ? cut.rotation : mediaRot;
        let rotation = tf.rotation !== undefined ? tf.rotation : cutRot;

        if (!tf.disabled) {
            scale = tf.scale !== undefined ? tf.scale : 1.0;
            tx = tf.x !== undefined ? tf.x : 0;
            ty = tf.y !== undefined ? tf.y : 0;
            baseOpacity = tf.opacity !== undefined ? tf.opacity : 1.0;
        }

        if (kb && !kb.disabled && cut.type === "photo") {
            const ease = kb.easing === "easeInOut"
                ? (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2)
                : p;
            const from = kb.from || {}, to = kb.to || {};
            const fs = from.scale ?? 1, ts = to.scale ?? 1;
            const fx = from.x ?? 0, txx = to.x ?? 0;
            const fy = from.y ?? 0, tyy = to.y ?? 0;
            scale = fs + (ts - fs) * ease;
            tx = fx + (txx - fx) * ease;
            ty = fy + (tyy - fy) * ease;
        }

        const parent = el.parentElement;
        let pW = parent ? parent.clientWidth : 0;
        let pH = parent ? parent.clientHeight : 0;
        if (!pW || pW <= 0) pW = TIMELINE_STATE?.width || 1920;
        if (!pH || pH <= 0) pH = TIMELINE_STATE?.height || 1080;

        const { elWPct, elHPct } = this.computeContentRect(el, media, fitMode, rotation, pW, pH);

        el.style.position = "absolute";
        el.style.setProperty("left", "50%", "important");
        el.style.setProperty("top", "50%", "important");
        el.style.setProperty("right", "auto", "important");
        el.style.setProperty("bottom", "auto", "important");
        el.style.setProperty("width", `${elWPct}%`, "important");
        el.style.setProperty("height", `${elHPct}%`, "important");
        el.style.setProperty("max-width", "none", "important");
        el.style.setProperty("max-height", "none", "important");
        el.style.removeProperty("margin");

        // Translação em % do PRÓPRIO elemento (equivale a x/y em % do quadro; mesma unidade
        // dos sliders, do snapping e do arraste no overlay). Em % do elemento a caixa continua
        // seguindo o zoom sem recomputo.
        const txElPct = (elWPct > 0) ? (tx * 100 / elWPct) : 0;
        const tyElPct = (elHPct > 0) ? (ty * 100 / elHPct) : 0;
        el.style.transform = `translate(-50%, -50%) translate(${txElPct}%, ${tyElPct}%) scale(${scale}) rotate(${rotation}deg)`;

        // 3. Filtros de Cor
        const col = effects.find(e => e.type === "color") || {};
        let brightness = 0, contrast = 0, saturation = 100, hue = 0, sepia = 0, grayscale = 0, blur = 0;
        
        if (!col.disabled) {
            brightness = col.brightness !== undefined ? col.brightness : 0;
            contrast = col.contrast !== undefined ? col.contrast : 0;
            saturation = col.saturation !== undefined ? col.saturation : 100;
            hue = col.hue !== undefined ? col.hue : 0;
            sepia = col.sepia !== undefined ? col.sepia : 0;
            grayscale = col.grayscale !== undefined ? col.grayscale : 0;
            blur = col.blur !== undefined ? col.blur : 0;
        }

        const cssFilter = `
            brightness(${1.0 + brightness / 100})
            contrast(${1.0 + contrast / 100})
            saturate(${saturation / 100})
            hue-rotate(${hue}deg)
            sepia(${sepia}%)
            grayscale(${grayscale}%)
            blur(${blur}px)
        `.trim().replace(/\s+/g, ' ');

        // Camadas de ajuste acima desta pista NÃO entram aqui: applyAdjustmentLayer as compõe
        // por cima com backdrop-filter, como o export.
        el.style.filter = cssFilter;

        // 4. Fades (dissolve) de entrada/saída por opacidade
        let fadeOpacity = 1.0;
        if (typeof opacityOverride === "number" && Number.isFinite(opacityOverride)) {
            fadeOpacity = opacityOverride;
        } else {
            const tIn = (currentFrame - (cut.timelineStartFrame || 0)) / fps;                       // s desde o início
            const tOut = ((cut.timelineStartFrame || 0) + durFrames - currentFrame) / fps;          // s até o fim
            effects.filter(e => e && e.type === "crossfade").forEach(cf => {
                if (cf.disabled || cf.transitionId) return;
                const d = Math.max(0.05, cf.duration_s || 0.5);
                if (cf.side === "in" && tIn < d) {
                    const p = Math.max(0, Math.min(1, tIn / d));
                    const factor = evaluateFadeCurve(p, cf.curve || "linear", cf.tension || 0);
                    if (typeof factor === "number" && Number.isFinite(factor)) fadeOpacity = Math.min(fadeOpacity, factor);
                }
                if (cf.side === "out" && tOut < d) {
                    const p = Math.max(0, Math.min(1, tOut / d));
                    const factor = evaluateFadeCurve(p, cf.curve || "linear", cf.tension || 0);
                    if (typeof factor === "number" && Number.isFinite(factor)) fadeOpacity = Math.min(fadeOpacity, factor);
                }
            });
        }
        
        const rawFinalOpacity = baseOpacity * fadeOpacity;
        el.style.opacity = String((typeof rawFinalOpacity === "number" && Number.isFinite(rawFinalOpacity)) ? Math.max(0, Math.min(1, rawFinalOpacity)) : 1.0);

        const blendMode = (cut.blend_mode || cut.blendMode || tf.blend_mode || tf.blendMode || "normal").toLowerCase();
        el.style.mixBlendMode = blendMode;

        // 5. Recorte Dinâmico (Crop)
        const cropEffect = effects.find(e => e.type === "crop") || {};
        const { top: cropTop, right: cropRight, bottom: cropBottom, left: cropLeft } = normalizeCropInset(cropEffect);

        if (cropTop > 0 || cropRight > 0 || cropBottom > 0 || cropLeft > 0) {
            el.style.clipPath = `inset(${cropTop}% ${cropRight}% ${cropBottom}% ${cropLeft}%)`;
        } else {
            el.style.clipPath = "";
        }
    }

    /**
     * Helper central (Fase 4/5): calcula o content rect visível da mídia dentro do viewport
     * do Program em px e em %, compartilhado por applyMediaEffects e syncTransformOverlay.
     */
    computeContentRect(el, media, fitMode = "fit", rotation = 0, pW = 0, pH = 0) {
        const parent = el ? el.parentElement : null;
        const vw = (pW && pW > 0) ? pW : ((parent && parent.clientWidth > 0) ? parent.clientWidth : (TIMELINE_STATE?.width || 1920));
        const vh = (pH && pH > 0) ? pH : ((parent && parent.clientHeight > 0) ? parent.clientHeight : (TIMELINE_STATE?.height || 1080));
        const mediaAspect = this.getMediaAspect(el, media);
        return computeContentRect({
            mediaAspect,
            fitMode,
            rotation,
            viewportWidth: vw,
            viewportHeight: vh
        });
    }

    /**
     * Proporção intrínseca da mídia para a conformação de caixa do Program:
     * pixels reais do elemento (vídeo decodificado / imagem carregada) > campo
     * `resolution` do registro da mídia > proporção do quadro da timeline (16:9).
     */
    getMediaAspect(el, media) {
        const elW = el ? (el.videoWidth || el.naturalWidth || 0) : 0;
        const elH = el ? (el.videoHeight || el.naturalHeight || 0) : 0;
        if (elW > 0 && elH > 0) return elW / elH;

        const res = (media && typeof media.resolution === "string") ? media.resolution : "";
        if (res.includes("x")) {
            const parts = res.split("x").map(Number);
            if (parts.length === 2 && parts[0] > 0 && parts[1] > 0) return parts[0] / parts[1];
        }

        const fw = TIMELINE_STATE?.width || 1920;
        const fh = TIMELINE_STATE?.height || 1080;
        return (fw > 0 && fh > 0) ? (fw / fh) : (16 / 9);
    }

    /** Elemento <audio> dedicado de uma pista (criado sob demanda, fora do DOM visível). */
    getAudioElement(trackId) {
        if (!this.audioPool) this.audioPool = {};
        if (!this.audioPool[trackId]) {
            const el = document.createElement("audio");
            el.preload = "auto";
            el.dataset.trackId = trackId;
            document.body.appendChild(el);
            // F4: WAV tratado que falhe (404, arquivo apagado, rede) precisa ser visivel
            // e devolver o clipe ao original - nunca silencio.
            el.addEventListener("error", () => this._aoErroElementoAudio(el));
            this.audioPool[trackId] = el;
        }
        return this.audioPool[trackId];
    }

    /** Elemento <audio> secundário para reprodução simultânea durante transições de corte (Crossfade). */
    getTransitionAudioElement(trackId) {
        if (!this.audioTransitionPool) this.audioTransitionPool = {};
        if (!this.audioTransitionPool[trackId]) {
            const el = document.createElement("audio");
            el.preload = "auto";
            el.dataset.trackId = trackId;
            el.dataset.isTransition = "1";
            document.body.appendChild(el);
            el.addEventListener("error", () => this._aoErroElementoAudio(el));
            this.audioTransitionPool[trackId] = el;
        }
        return this.audioTransitionPool[trackId];
    }

    /**
     * Sincroniza e modula um único elemento de áudio (fonte, posição, taxa de reprodução, efeitos e volume).
     */
    _syncSingleAudioElement(el, cut, currentFrame, forcedGain = 1.0, track, fps) {
        if (!el) return;
        if (!cut) {
            // Sem clipe não há som: nunca deixar o elemento seguir tocando a fonte antiga.
            if (!el.paused) el.pause();
            return;
        }

        const cutVidId = cut.parent_video_id || cut.video_id;
        let videoData = STATE.allVideos.find(v => String(v.id) === String(cutVidId));
        if (!videoData && String(cutVidId).startsWith("subclip_")) {
            const subclips = (typeof window.getProjectSubclips === "function") ? window.getProjectSubclips() : [];
            const foundSub = subclips.find(s => String(s.id) === String(cutVidId));
            if (foundSub && foundSub.parent_video_id) {
                videoData = STATE.allVideos.find(v => String(v.id) === String(foundSub.parent_video_id));
            }
        }
        if (!videoData) {
            if (!el.paused) el.pause();
            return;
        }

        // F4 - A/B do contrato: WAV tratado quando registrado para o clipe, original caso contrario.
        const alvo = this._fonteAudioEfetiva(cut, videoData);
        const audioSrc = alvo.src;

        const clipSpeed = (cut && typeof cut.speed === "number" && cut.speed > 0) ? cut.speed : 1.0;
        const isClipReversed = !!(cut && cut.reverse);

        // Fallback robusto para o in da fonte em segundos
        const cutInSec = (cut.in !== undefined && cut.in !== null && Number.isFinite(cut.in))
            ? cut.in
            : ((cut.inFrame || 0) / fps);
        const offsetFrames = currentFrame - (cut.timelineStartFrame ?? 0);
        const baseFonte = (el.dataset.audioTratado === "1" && alvo.tratado) ? 0 : cutInSec;

        let targetSeconds;
        if (isClipReversed) {
            const cutOutSec = (cut.out !== undefined && cut.out !== null && Number.isFinite(cut.out))
                ? cut.out
                : (cutInSec + (((cut.outFrame || 0) - (cut.inFrame || 0)) / fps) * clipSpeed);
            const offsetSec = (offsetFrames / fps) * clipSpeed;
            targetSeconds = Math.max(cutInSec, cutOutSec - offsetSec);
        } else {
            targetSeconds = baseFonte + ((offsetFrames / fps) * clipSpeed);
        }
        if (!Number.isFinite(targetSeconds)) return;

        const isHighSpeedOrReverse = this.playbackSpeed > 2.0 || this.playbackSpeed < 0 || isClipReversed || (this.playbackSpeed * clipSpeed > 2.0);
        const clipChanged = el.dataset.activeClipId !== String(cut.id);
        const srcChanged = el.dataset.loadedSrc !== audioSrc;

        if ("preservesPitch" in el) el.preservesPitch = cut.pitch_correction !== false;
        if ("webkitPreservesPitch" in el) el.webkitPreservesPitch = cut.pitch_correction !== false;

        if (srcChanged) {
            const trackId = track ? track.id : el.dataset.trackId;
            if (!clipChanged && typeof this._podeTrocarSuave === "function" && this._podeTrocarSuave(el)) {
                // Contrato F4: A/B no mesmo clipe com som no ar -> transição suave atômica
                this._iniciarTrocaSuave(trackId, el, alvo, cut);
            } else {
                if (typeof this._cancelarTrocaAudio === "function") this._cancelarTrocaAudio(trackId);
                el.dataset.audioTratado = alvo.tratado ? "1" : "";
                el.src = audioSrc;
                el.dataset.loadedSrc = audioSrc;
                el.dataset.activeClipId = String(cut.id);
                el.load();
                el.currentTime = Math.max(0, targetSeconds);
                el.playbackRate = 1.0;
                if (this.isPlaying && this.playbackSpeed > 0 && !isHighSpeedOrReverse && targetSeconds >= 0) {
                    this._retomarContextoAudioAoVivo();
                    el.play().catch(() => {});
                }
            }
        }

        if (clipChanged) {
            el.dataset.activeClipId = String(cut.id);
        }

        // Proteção contra engasgos e pulos (drift jump) em transições sem head handle:
        // Se targetSeconds < 0 (antes do corte e o arquivo de mídia começa em 0s):
        // mantém o elemento já carregado com a URL do segundo clipe em buffer quente,
        // porém pausado e com volume 0, sem tocar adiantado e pronto para play instantâneo no corte.
        if (targetSeconds < 0) {
            if (!el.paused) el.pause();
            el.volume = 0;
            if (el.currentTime !== 0 && !el.seeking) el.currentTime = 0;
            return;
        }

        // Se ultrapassou o fim da mídia da fonte (sem tail handle além do corte)
        if (videoData.duration && targetSeconds > videoData.duration) {
            if (!el.paused) el.pause();
            el.volume = 0;
            return;
        }

        targetSeconds = Math.max(0, targetSeconds);

        const drift = el.currentTime - targetSeconds;
        const isContiguous = !srcChanged && Math.abs(drift) <= BUFFER_CONTINUITY_TOLERANCE;

        if (clipChanged && !isContiguous) {
            if (!el.seeking) {
                el.currentTime = targetSeconds;
                el.playbackRate = 1.0;
            }
        } else if (this.isPlaying && this.playbackSpeed > 0 && !isHighSpeedOrReverse) {
            if (!el.seeking) {
                if (Math.abs(drift) > 0.5) {
                    el.currentTime = targetSeconds;
                    el.playbackRate = 1.0;
                } else {
                    const targetRate = Math.min(2.0, Math.max(0.1, this.playbackSpeed * clipSpeed));
                    if (drift > 0.06) el.playbackRate = targetRate * 0.97;
                    else if (drift < -0.06) el.playbackRate = targetRate * 1.03;
                    else if (el.playbackRate !== targetRate) el.playbackRate = targetRate;
                }
            }
        } else {
            if (!el.seeking && Math.abs(drift) > 0.25) {
                el.currentTime = targetSeconds;
            }
            if (el.playbackRate !== 1.0) el.playbackRate = 1.0;
        }

        // Volume do clipe individual
        const effects = cut.effects || [];
        const clipVol = nivelVolumeClipe(effects);

        // Audio Fade-in / Fade-out duration (APENAS fades de borda isolados, sem transitionId)
        let fadeVol = 1.0;
        const durCut = Math.max(1, ((cut.outFrame || 0) - (cut.inFrame || 0)) || (Math.round(((cut.out || 0) - (cut.in || 0)) * fps)));
        const tIn = (currentFrame - (cut.timelineStartFrame || 0)) / fps;
        const tOut = ((cut.timelineStartFrame || 0) + durCut - currentFrame) / fps;
        effects.filter(e => e && e.type === "crossfade").forEach(cf => {
            if (cf.disabled || cf.transitionId) return;
            const d = Math.max(0.05, cf.duration_s || 0.5);
            if (cf.side === "in" && tIn < d) {
                const p = Math.max(0, Math.min(1, tIn / d));
                const factor = evaluateFadeCurve(p, cf.curve || "linear", cf.tension || 0);
                if (typeof factor === "number" && Number.isFinite(factor)) fadeVol = Math.min(fadeVol, factor);
            }
            if (cf.side === "out" && tOut < d) {
                const p = Math.max(0, Math.min(1, tOut / d));
                const factor = evaluateFadeCurve(p, cf.curve || "linear", cf.tension || 0);
                if (typeof factor === "number" && Number.isFinite(factor)) fadeVol = Math.min(fadeVol, factor);
            }
        });

        const vol = (track && track.volume !== undefined && typeof track.volume === "number" && Number.isFinite(track.volume)) ? track.volume : 1.0;
        const startFrame = cut.timelineStartFrame !== undefined ? cut.timelineStartFrame : Math.round((cut.timeline_start || 0) * fps);
        const localTimeS = Math.max(0, (currentFrame - startFrame) / (fps || 24));
        const autoVol = typeof amostrarClipVolume === "function" ? amostrarClipVolume(cut, localTimeS) : 1.0;
        const rawFinalVol = vol * clipVol * autoVol * fadeVol * forcedGain;
        // `el.volume` para em 1: acima de 0 dB, o que passa de 1 vai no nó `reforco` do grafo e o
        // elemento leva o resto. Teto do produto = max(1, volume do clipe), igual ao export.
        const reforco = Math.max(1.0, clipVol);
        const semSom = (track && track.muted) || cut.disabled || isHighSpeedOrReverse;
        const volumeCom = (ganho) => semSom ? 0
            : (Number.isFinite(rawFinalVol) ? Math.max(0, Math.min(1.0, rawFinalVol / ganho)) : 1.0);
        el.volume = volumeCom(reforco);

        if (this.isPlaying && this.playbackSpeed > 0 && !isHighSpeedOrReverse && el.paused) {
            this._retomarContextoAudioAoVivo();
            el.play().catch(() => {});
        } else if ((!this.isPlaying || isHighSpeedOrReverse) && !el.paused) {
            el.pause();
        }

        // Ajustes de áudio AO VIVO (Etapa 2) e roteamento para medidor estéreo (Task 19)
        const paramsAoVivo = this._efeitosAudioAoVivo(effects);
        if (paramsAoVivo && !this.isPlaying && !paramsAoVivo.eqOn && !paramsAoVivo.dynOn) {
            // Só reforço e parado: nada soa, então não acorda o AudioContext à toa.
        } else if (paramsAoVivo) {
            const noGrafo = this.aplicarAudioAoVivo(el, effects);
            // Sem grafo (contexto ainda suspenso) não há reforço: toca a 0 dB, nunca mais baixo.
            if (!noGrafo && reforco > 1) el.volume = volumeCom(1.0);
        } else if (!(this.isPlaying && !el.paused && el.volume > 0 && this.rotearParaMedidorAoVivo(el))) {
            // Também quando o medidor não aceita o elemento: o grafo do clipe anterior
            // (reforço, EQ) não pode continuar valendo neste.
            this.liberarAudioAoVivo(el);
        }
    }

    syncAudioTracks(cuts, currentFrame) {
        const audioTracks = (TIMELINE_STATE?.tracks || []).filter(t => t.kind === "audio");
        const seen = new Set(audioTracks.map(t => t.id));
        const fps = TIMELINE_STATE?.fps || 24;

        if (!cuts || !cuts.length) {
            // Sem clipes na timeline: pausa elementos ainda pertencentes a pistas ativas
            // e segue para descartar eventuais pistas removidas.
            if (this.audioPool) {
                Object.keys(this.audioPool).forEach(tid => {
                    if (seen.has(tid)) {
                        const el = this.audioPool[tid];
                        if (el && !el.paused) el.pause();
                        if (el && el.dataset) el.dataset.activeClipId = "";
                    }
                });
            }
            if (this.audioTransitionPool) {
                Object.keys(this.audioTransitionPool).forEach(tid => {
                    if (seen.has(tid)) {
                        const trEl = this.audioTransitionPool[tid];
                        if (trEl && !trEl.paused) trEl.pause();
                        if (trEl && trEl.dataset) trEl.dataset.activeClipId = "";
                    }
                });
            }
        } else if (audioTracks.length) {
            this._sincronizarLimitadorMix(cuts);

            audioTracks.forEach(track => {
                let el = this.getAudioElement(track.id);

                // Se a pista de áudio estiver oculta e o mute de reprodução estiver ativo
                if (track.hidden && TIMELINE_STATE.muteHiddenTracksPlayback) {
                    if (!el.paused) el.pause();
                    el.dataset.activeClipId = "";
                    const elTr = this.audioTransitionPool?.[track.id];
                    if (elTr && !elTr.paused) elTr.pause();
                    return;
                }

                // Verifica se há transição de corte ativa nesta pista no quadro atual
                const activeTrans = (TIMELINE_STATE?.transitions || []).find(t =>
                    t.track === track.id &&
                    currentFrame >= (t.cutFrame - (t.halfAFrames !== undefined ? t.halfAFrames : 15)) &&
                    currentFrame < (t.cutFrame + (t.halfBFrames !== undefined ? t.halfBFrames : 15))
                );

                if (activeTrans) {
                    const cA = cuts.find(c => c.id === activeTrans.clipAId);
                    const cB = cuts.find(c => c.id === activeTrans.clipBId);

                    if (cA && cB) {
                        const halfA = activeTrans.halfAFrames !== undefined ? activeTrans.halfAFrames : 15;
                        const halfB = activeTrans.halfBFrames !== undefined ? activeTrans.halfBFrames : 15;
                        const tStart = activeTrans.cutFrame - halfA;
                        const tEnd = activeTrans.cutFrame + halfB;
                        const span = Math.max(1, tEnd - tStart);
                        const progress = Math.max(0, Math.min(1, (currentFrame - tStart) / span));

                        const gainA = evaluateFadeCurve(1 - progress, activeTrans.curve || "equal_power", activeTrans.tension || 0);
                        const gainB = evaluateFadeCurve(progress, activeTrans.curve || "equal_power", activeTrans.tension || 0);

                        const elTrans = this.getTransitionAudioElement(track.id);

                        // Sincroniza ambos os clipes simultaneamente durante a janela de transição (fusão contínua)
                        this._syncSingleAudioElement(el, cA, currentFrame, gainA, track, fps);
                        this._syncSingleAudioElement(elTrans, cB, currentFrame, gainB, track, fps);
                        return;
                    }
                }

                // Se não há transição ativa no momento, verifica se o elemento secundário estava tocando ou associado ao clipe
                const elTrans = this.audioTransitionPool?.[track.id];
                if (elTrans && elTrans.dataset.activeClipId) {
                    const followingCut = cuts.find(c =>
                        c.track === track.id &&
                        currentFrame >= (c.timelineStartFrame ?? 0) &&
                        currentFrame < ((c.timelineStartFrame ?? 0) + ((c.outFrame ?? 0) - (c.inFrame ?? 0)))
                    );
                    if (followingCut && elTrans.dataset.activeClipId === String(followingCut.id)) {
                        // Promoção contínua sem recarregar nem buscar: elTrans vira o elemento principal da pista
                        this.audioPool[track.id] = elTrans;
                        this.audioTransitionPool[track.id] = el;
                        el.pause();
                        el.dataset.activeClipId = "";
                        el = elTrans;
                    } else {
                        if (!elTrans.paused) elTrans.pause();
                        elTrans.dataset.activeClipId = "";
                    }
                }

                // Reprodução normal de clipe individual
                const cut = cuts.find(c =>
                    c.track === track.id &&
                    currentFrame >= (c.timelineStartFrame ?? 0) &&
                    currentFrame < ((c.timelineStartFrame ?? 0) + ((c.outFrame ?? 0) - (c.inFrame ?? 0)))
                );

                // Vão na pista (nenhum clipe sob a agulha): o som do clipe que acabou não pode
                // seguir tocando o resto do arquivo-fonte. Paridade com o export, que corta o
                // áudio no `out` do clipe. A reserva pré-carregada do próximo clipe fica intacta.
                if (!cut) {
                    if (!el.paused) el.pause();
                    el.dataset.activeClipId = "";
                    if (typeof this._cancelarTrocaAudio === "function") this._cancelarTrocaAudio(track.id);
                    return;
                }

                // Se houver reserva pré-carregada e posicionada para este corte, promove de imediato
                const clipChanged = cut ? (el.dataset.activeClipId !== String(cut.id)) : Boolean(el.dataset.activeClipId);
                const alvoCut = cut ? this._fonteAudioEfetiva(cut, (STATE.allVideos || []).find(v => String(v.id) === String(cut.parent_video_id || cut.video_id)) || {}) : null;
                const audioSrcCut = alvoCut?.src;
                const reserva = typeof this._parReservaAudio === "function" ? this._parReservaAudio(track.id, el) : null;
                if (cut && clipChanged && reserva && reserva.dataset.activeClipId === String(cut.id) &&
                    reserva.dataset.loadedSrc === audioSrcCut && reserva.readyState >= 2) {
                    const estavaTocando = !el.paused || this.isPlaying;
                    const rate = el.playbackRate;
                    if (!el.paused) el.pause();
                    this.liberarAudioAoVivo(el);
                    this.audioPool[track.id] = reserva;
                    el = reserva;
                    el.playbackRate = rate;
                    if (estavaTocando && this.isPlaying && this.playbackSpeed > 0) {
                        this._retomarContextoAudioAoVivo();
                        el.play().catch(() => {});
                    }
                }

                this._syncSingleAudioElement(el, cut, currentFrame, 1.0, track, fps);

                // F4: conduz a troca tratado/original pendente (se houver)
                this._dirigirTrocaSuave(track.id, cut, currentFrame);
            });
        }

        if (this.audioPool) {
            Object.keys(this.audioPool).forEach(tid => {
                if (!seen.has(tid)) {
                    const el = this.audioPool[tid];
                    el.pause();
                    this.descartarAudioAoVivo(el); // desconecta definitivamente sem reconectar ao barramento
                    el.src = "";
                    el.remove();
                    delete this.audioPool[tid];
                    if (this.audioTransitionPool && this.audioTransitionPool[tid]) {
                        const trEl = this.audioTransitionPool[tid];
                        trEl.pause();
                        this.descartarAudioAoVivo(trEl);
                        trEl.src = "";
                        trEl.remove();
                        delete this.audioTransitionPool[tid];
                    }
                    // F4: descarta também o par de troca e qualquer troca pendente da pista.
                    const par = this._paresAudio ? this._paresAudio[tid] : null;
                    if (par) {
                        [par.a, par.b].forEach(x => {
                            if (x && x !== el) {
                                x.pause();
                                this.descartarAudioAoVivo(x);
                                x.src = "";
                                x.remove();
                            }
                        });
                        delete this._paresAudio[tid];
                    }
                    if (this._trocasAudio) delete this._trocasAudio[tid];
                }
            });
        }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // ÁUDIO AO VIVO (Etapa 2, Tipo A) - contrato E2.
    // Grafo por elemento, criado UMA vez e reusado (WeakMap):
    //   fonte -> HPF -> low shelf -> mid peaking -> high shelf -> gate (worklet)
    //        -> compressor -> ganho de makeup -> destination.
    // REGRA INEGOCIÁVEL: nenhum caminho de código pode terminar em silêncio. Se o
    // AudioContext não existir, estiver suspenso, o worklet não carregar ou qualquer
    // nó falhar ANTES de rotear, o elemento continua tocando pelo caminho normal do
    // navegador - prefere-se não aplicar efeito a emudecer o material do usuário.
    // Limitação da plataforma: depois do createMediaElementSource o som do elemento
    // sai SÓ pelo grafo; "liberar" reconecta a fonte direto ao destino (passagem
    // plana, sem processamento), que é auditivamente o caminho normal.
    // Frequências fixas dos filtros (decisão própria, default eq_mid_hz do E4):
    // low shelf 250 Hz, mid peaking 1000 Hz (Q 1.0), high shelf 3000 Hz.
    // ─────────────────────────────────────────────────────────────────────────────
    /* C1-INICIO */
    /** false quando o navegador não suporta WebAudio; a UI avisa (contrato E2). */
    audioAoVivoDisponivel() {
        return typeof window !== "undefined" &&
            (typeof window.AudioContext === "function" || typeof window.webkitAudioContext === "function");
    }

    /** true só quando o módulo do gate carregou; addModule falhou => sempre false (nunca finge que aplicou). */
    gateAoVivoDisponivel() {
        return !!this._estadoAudioAoVivo().gatePronto;
    }

    /** Estado preguiçoso do áudio ao vivo (nada é criado até o primeiro efeito real ou medidor). */
    _estadoAudioAoVivo() {
        if (!this._audioAoVivo) {
            this._audioAoVivo = {
                ctx: null,
                grafos: new WeakMap(),  // el -> grafo; a fonte NUNCA é criada duas vezes
                ativos: new Set(),      // grafos roteados (para religar o gate quando o módulo chegar)
                medidor: null,
                limitador: null,        // nó único do mix, criado no primeiro reforço
                limitadorPedido: false,
                limitadorLigado: false,
                limitadorPromessa: null,
                gatePronto: false,
                gateFalhou: false,
                gatePromessa: null,
                retomadas: 0
            };
        }
        return this._audioAoVivo;
    }

    _ctxAudioAoVivo() {
        const est = this._estadoAudioAoVivo();
        if (est.ctx) return est.ctx;
        if (!this.audioAoVivoDisponivel()) return null;
        try {
            const AC = window.AudioContext || window.webkitAudioContext;
            est.ctx = new AC({ latencyHint: "interactive" });
        } catch (err) {
            console.warn("[player] AudioContext indisponível; áudio ao vivo desligado:", err);
            return null;
        }
        return est.ctx;
    }

    /** Retoma o contexto suspenso no mesmo caminho em que o player começa a tocar. */
    _retomarContextoAudioAoVivo() {
        const ctx = this._estadoAudioAoVivo().ctx;
        if (ctx && ctx.state === "suspended") {
            ctx.resume().catch(err => console.warn("[player] resume do AudioContext falhou:", err));
        }
    }

    /** Resolve o destino único do grafo ao vivo (barramento do medidor estéreo ou ctx.destination). */
    _destinoAudioAoVivo(ctx) {
        if (!ctx) return null;
        const est = this._estadoAudioAoVivo();
        if (est.medidor === undefined || est.medidor === null) {
            if (typeof ctx.createAnalyser === "function" && typeof ctx.createChannelSplitter === "function") {
                try {
                    est.medidor = criarBarramentoMedidor(ctx) || false;
                    this._sincronizarLimitadorMix();
                } catch (err) {
                    console.warn("[player] barramento do medidor indisponível; usando destino direto:", err);
                    est.medidor = false;
                }
            } else {
                est.medidor = false;
            }
        }
        return (est.medidor && typeof est.medidor === "object" && est.medidor.entrada)
            ? est.medidor.entrada
            : ctx.destination;
    }

    /**
     * Com algum clipe acima de 0 dB na timeline, o mix passa pelo mesmo limitador do export.
     * Sem reforço o barramento fica como sempre foi. Custo por quadro: comparar uma referência.
     */
    _sincronizarLimitadorMix(cuts) {
        const est = this._estadoAudioAoVivo();
        if (cuts && cuts !== this._cutsDoLimitador) {
            this._cutsDoLimitador = cuts;
            est.limitadorPedido = cuts.some(c => c && nivelVolumeClipe(c.effects) > 1);
        }
        if (!est.ctx || !est.medidor || est.limitadorPedido === est.limitadorLigado) return;
        if (est.limitadorPedido && !est.limitador) {
            if (!est.limitadorPromessa) {
                est.limitadorPromessa = carregarLimitador(est.ctx).then(res => {
                    est.limitador = res === false ? null : criarLimitador(est.ctx);
                    if (est.limitador) this._sincronizarLimitadorMix();
                }).catch(err => console.warn("[player] limitador do mix não carregou; som segue sem ele:", err));
            }
            return;
        }
        try {
            ligarSaidaMedidor(est.medidor, est.ctx.destination, est.limitador, est.limitadorPedido);
            est.limitadorLigado = est.limitadorPedido;
        } catch (err) {
            console.error("[player] falha ao religar a saída do mix:", err);
        }
    }

    /** Carrega o worklet do gate uma única vez; falha fica registrada e visível. */
    _carregarGateAoVivo(ctx) {
        const est = this._estadoAudioAoVivo();
        if (est.gatePronto || est.gateFalhou || !ctx || !ctx.audioWorklet || typeof ctx.audioWorklet.addModule !== "function") {
            return est.gatePromessa || Promise.resolve(false);
        }
        if (!est.gatePromessa) {
            est.gatePromessa = carregarGate(ctx, "js/audioGateWorklet.js").then((res) => {
                if (res === false) {
                    est.gateFalhou = true;
                    return false;
                }
                est.gatePronto = true;
                // O gate chegou depois de alguns grafos: religa os que esperavam por ele.
                est.ativos.forEach(g => this._religarGrafo(g, g.p));
                return true;
            }).catch(err => {
                est.gateFalhou = true; // consultável via gateAoVivoDisponivel()
                console.warn("[player] AudioWorklet do gate não carregou; cadeia segue sem gate:", err);
                return false;
            });
        }
        return est.gatePromessa;
    }

    /**
     * Normaliza clip.effects delegando para audioCadeia.js (contrato E2).
     * Retorna null quando não há efeito de áudio ativo.
     */
    _efeitosAudioAoVivo(efeitos) {
        return normalizarCadeiaAoVivo(efeitos);
    }

    /**
     * Cria o grafo do elemento UMA vez (createMediaElementSource duas vezes no mesmo
     * elemento lança exceção). Os nós comuns são criados ANTES da fonte: se qualquer um
     * falhar, o elemento ainda não foi roteado e segue no caminho normal.
     */
    _obterGrafo(el, ctx) {
        const est = this._estadoAudioAoVivo();
        let g = est.grafos.get(el);
        if (g) return g;
        let nos;
        try {
            nos = criarNosCadeia(ctx);
        } catch (err) {
            console.warn("[player] nós de áudio ao vivo não criados; elemento segue no caminho normal:", err);
            return null;
        }
        try {
            nos.fonte = ctx.createMediaElementSource(el); // única chamada por elemento
        } catch (err) {
            console.warn("[player] createMediaElementSource falhou; elemento segue no caminho normal:", err);
            return null;
        }
        g = { el, ctx, nos, gate: null, topologia: "", destino: null, p: null };
        est.grafos.set(el, g);
        return g;
    }

    _desconectarInterno(g) {
        if (!g || !g.nos) return;
        desconectarNosCadeia(g.nos, g.gate, g.nos.fonte);
    }

    _aplicarParams(g, p) {
        if (!g || !g.nos || !p) return;
        try {
            aplicarParametros(g.nos, g.gate, p);
        } catch (err) {
            console.warn("[player] falha ao ajustar parâmetro de áudio ao vivo (som continua):", err);
        }
    }

    /** Ordem fechada do contrato E2 delegada a audioCadeia.js. */
    _topologiaAudioAoVivo(p, comGate) {
        return topologiaCadeia(p, comGate);
    }

    /**
     * (Re)conecta o grafo conforme a topologia pedida. Se a reconexão falhar no meio,
     * cai para fonte->destino direto: o som NUNCA morre por culpa do grafo.
     */
    _religarGrafo(g, p) {
        if (!g || !p) return;
        g.p = p;
        const est = this._estadoAudioAoVivo();
        // Gate sob demanda: só existe após o módulo carregar; sem ele a cadeia segue.
        if (precisaGate(p) && !g.gate && est.gatePronto) {
            try {
                g.gate = criarGate(g.ctx);
            } catch (err) {
                g.gate = null;
                console.warn("[player] nó do gate não criou; cadeia segue sem gate:", err);
            }
        }
        const topo = this._topologiaAudioAoVivo(p, precisaGate(p) && !!g.gate);
        const destino = this._destinoAudioAoVivo(g.ctx);
        if (topo === g.topologia && g.destino === destino) {
            this._aplicarParams(g, p); // só valores mudaram: barato, sem rewiring
            return;
        }
        try {
            ligarCadeia(g.nos, g.gate, g.nos.fonte, destino, topo);
            g.topologia = topo;
            g.destino = destino;
            est.ativos.add(g);
        } catch (err) {
            console.error("[player] falha na religação do grafo; caindo para passagem direta:", err);
            try {
                desconectarNosCadeia(g.nos, g.gate, g.nos.fonte);
                g.nos.fonte.connect(destino);
                g.topologia = "fonte>destino";
                g.destino = destino;
            } catch (err2) {
                console.error("[player] passagem direta também falhou; áudio pode ter sumido:", err2);
            }
        }
        this._aplicarParams(g, p);
    }

    /**
     * API pública E2: aplica os efeitos de áudio AO VIVO sobre o elemento.
     * Cria/reusa o grafo e devolve true quando o elemento está roteado.
     * Qualquer falha deixa o elemento tocando pelo caminho normal (retorno false).
     */
    aplicarAudioAoVivo(el, efeitos) {
        const p = this._efeitosAudioAoVivo(efeitos);
        if (!p || !el || typeof el !== "object") {
            if (!p) this.liberarAudioAoVivo(el);
            return false;
        }
        if (!this.audioAoVivoDisponivel()) return false;
        const ctx = this._ctxAudioAoVivo();
        if (!ctx) return false;
        if (ctx.state !== "running") {
            // Contexto suspenso NÃO pode ser roteado (o som sairia só pelo grafo mudo).
            // Tenta acordar e reaplica quando rodar; enquanto isso o caminho é o normal.
            const est = this._estadoAudioAoVivo();
            if (est.retomadas > 5) {
                console.warn("[player] AudioContext continua suspenso; áudio ao vivo adiado.");
                return false;
            }
            est.retomadas++;
            ctx.resume().then(() => {
                est.retomadas = 0;
                // Reforço muda junto com `el.volume`: quem o liga é o próximo sync, não esta volta.
                if (!(p.reforco > 1)) this.aplicarAudioAoVivo(el, efeitos);
            }).catch(err => console.warn("[player] AudioContext suspenso; áudio ao vivo adiado:", err));
            return false;
        }
        this._estadoAudioAoVivo().retomadas = 0;
        if (precisaGate(p)) this._carregarGateAoVivo(ctx);
        const g = this._obterGrafo(el, ctx);
        if (!g) return false; // falhou criar: elemento intocado, som pelo caminho normal
        this._religarGrafo(g, p);
        return true;
    }

    /**
     * API pública E2: devolve o elemento ao caminho "normal". Como a fonte WebAudio é
     * permanente depois de criada, isso significa desconectar todos os blocos e ligar
     * fonte->destino direto (passagem plana). Elemento nunca roteado = no-op.
     */
    liberarAudioAoVivo(el) {
        const est = this._estadoAudioAoVivo();
        const g = (el && typeof el === "object") ? est.grafos.get(el) : null;
        if (!g) return;
        est.ativos.delete(g);
        try {
            const destino = this._destinoAudioAoVivo(g.ctx);
            this._desconectarInterno(g);
            g.nos.fonte.connect(destino);
            g.topologia = "fonte>destino";
            g.destino = destino;
            g.p = null;
        } catch (err) {
            console.error("[player] falha ao liberar grafo de áudio:", err);
        }
    }

    /**
     * Descarta definitivamente o grafo WebAudio de um elemento prestes a ser removido:
     * desconecta todos os nós (sem reconectar a fonte ao barramento/destino), remove de
     * `ativos` e do WeakMap `grafos` para permitir coleta de lixo. Elemento nunca roteado = no-op.
     */
    descartarAudioAoVivo(el) {
        const est = this._estadoAudioAoVivo();
        const g = (el && typeof el === "object") ? est.grafos.get(el) : null;
        if (!g) return;
        est.ativos.delete(g);
        try {
            this._desconectarInterno(g);
            encerrarGate(g.gate);
        } catch (err) {
            console.error("[player] falha ao desconectar grafo de áudio no descarte:", err);
        }
        g.topologia = "";
        g.destino = null;
        g.p = null;
        g.gate = null;
        est.grafos.delete(el);
    }

    /**
     * Task 19: roteia elementos sem efeitos ativos em passagem plana até o barramento
     * do medidor estéreo, apenas quando a UI do medidor está montada e o AudioContext
     * já está em "running" (nunca cria MediaElementSource com contexto suspenso).
     */
    rotearParaMedidorAoVivo(el) {
        if (!el || typeof el !== "object") return false;
        const pedidoPeloMix = this._estadoAudioAoVivo().limitadorPedido;
        if (!this.audioAoVivoDisponivel() || !(pedidoPeloMix || this.el("program-audio-meter"))) return false;
        const ctx = this._ctxAudioAoVivo();
        if (!ctx) return false;
        if (ctx.state !== "running") {
            if (this.isPlaying) this._retomarContextoAudioAoVivo();
            return false;
        }
        const destino = this._destinoAudioAoVivo(ctx);
        const est = this._estadoAudioAoVivo();
        if (!est.medidor) return false;
        const g = this._obterGrafo(el, ctx);
        if (!g) return false;
        est.ativos.delete(g);
        if (g.topologia !== "fonte>destino" || g.destino !== destino) {
            try {
                desconectarNosCadeia(g.nos, g.gate, g.nos.fonte);
                g.nos.fonte.connect(destino);
                g.topologia = "fonte>destino";
                g.destino = destino;
                g.p = null;
            } catch (err) {
                console.warn("[player] falha ao rotear elemento para o medidor:", err);
                return false;
            }
        } else {
            g.p = null;
        }
        return true;
    }
    /* C1-FIM */

    _estadoMeterUI() {
        if (!this._meterUiState) {
            this._meterUiState = {
                clipLatched: false,
                peakHoldPctL: 0,
                peakHoldPctR: 0,
                peakHoldUntilL: 0,
                peakHoldUntilR: 0,
                boundClipEl: null,
                boundResizerEl: null,
                boundMeterDblEl: null,
                boundRestoreEl: null,
                meterWidth: AUDIO_METER_DEFAULT_WIDTH,
                meterCollapsed: false,
                meterLayoutLoaded: false
            };
        }
        return this._meterUiState;
    }

    _atualizarOffsetPainelMedidor() {
        const st = this._estadoMeterUI();
        const panelEl = this.el("program-player-panel");
        if (!panelEl || !panelEl.style) return;
        const offsetPx = st.meterCollapsed
            ? AUDIO_METER_RESIZER_WIDTH
            : (st.meterWidth + AUDIO_METER_RESIZER_WIDTH);
        if (typeof panelEl.style.setProperty === "function") {
            panelEl.style.setProperty("--program-meter-offset", `${offsetPx}px`);
        } else {
            panelEl.style["--program-meter-offset"] = `${offsetPx}px`;
        }
    }

    /** Ajusta a largura do medidor lateral (18..96 px) e revela a escala dBFS a partir de 42 px. */
    setAudioMeterWidth(widthPx, { persist = true } = {}) {
        const st = this._estadoMeterUI();
        const num = Number(widthPx);
        const w = Number.isFinite(num)
            ? Math.round(Math.max(AUDIO_METER_MIN_WIDTH, Math.min(AUDIO_METER_MAX_WIDTH, num)))
            : AUDIO_METER_DEFAULT_WIDTH;
        st.meterWidth = w;

        const meterEl = this.el("program-audio-meter");
        if (meterEl) {
            if (meterEl.style) {
                meterEl.style.width = `${w}px`;
                meterEl.style.flexBasis = `${w}px`;
            }
            if (meterEl.classList && typeof meterEl.classList.toggle === "function") {
                meterEl.classList.toggle("show-scale", w >= AUDIO_METER_SCALE_THRESHOLD);
            }
        }
        this._atualizarOffsetPainelMedidor();

        if (persist && typeof localStorage !== "undefined") {
            try {
                localStorage.setItem(AUDIO_METER_WIDTH_STORAGE_KEY, String(w));
            } catch (_) {}
        }
        if (typeof syncProgramViewport === "function") syncProgramViewport();
        return w;
    }

    /** Recolhe ou expande o medidor lateral de áudio, exibindo a linha restauradora de 4 px. */
    setAudioMeterCollapsed(collapsed, { persist = true } = {}) {
        const st = this._estadoMeterUI();
        const isCollapsed = Boolean(collapsed);
        st.meterCollapsed = isCollapsed;

        const meterEl = this.el("program-audio-meter");
        const resizerEl = this.el("program-audio-meter-resizer");
        const restoreEl = this.el("reopen-program-audio-meter");

        if (meterEl && meterEl.classList && typeof meterEl.classList.toggle === "function") {
            meterEl.classList.toggle("collapsed", isCollapsed);
        }
        if (resizerEl && resizerEl.classList && typeof resizerEl.classList.toggle === "function") {
            resizerEl.classList.toggle("collapsed", isCollapsed);
        }
        if (restoreEl && restoreEl.style) {
            restoreEl.style.display = isCollapsed ? "block" : "none";
        }
        this._atualizarOffsetPainelMedidor();

        if (persist && typeof localStorage !== "undefined") {
            try {
                localStorage.setItem(AUDIO_METER_COLLAPSED_STORAGE_KEY, isCollapsed ? "1" : "0");
            } catch (_) {}
        }
        if (typeof syncProgramViewport === "function") syncProgramViewport();
        return isCollapsed;
    }

    /** Alterna o estado recolhido/expandido do medidor lateral de áudio. */
    toggleAudioMeterCollapsed() {
        const st = this._estadoMeterUI();
        return this.setAudioMeterCollapsed(!st.meterCollapsed);
    }

    _vincularControlesMedidor() {
        const st = this._estadoMeterUI();
        const meterEl = this.el("program-audio-meter");
        const resizerEl = this.el("program-audio-meter-resizer");
        const restoreEl = this.el("reopen-program-audio-meter");

        if (!st.meterLayoutLoaded && meterEl) {
            st.meterLayoutLoaded = true;
            let savedW = AUDIO_METER_DEFAULT_WIDTH;
            let savedCollapsed = false;
            if (typeof localStorage !== "undefined") {
                try {
                    const rawW = Number(localStorage.getItem(AUDIO_METER_WIDTH_STORAGE_KEY));
                    if (Number.isFinite(rawW) && rawW > 0) savedW = rawW;
                    savedCollapsed = localStorage.getItem(AUDIO_METER_COLLAPSED_STORAGE_KEY) === "1";
                } catch (_) {}
            }
            this.setAudioMeterWidth(savedW, { persist: false });
            this.setAudioMeterCollapsed(savedCollapsed, { persist: false });
        }

        if (resizerEl && st.boundResizerEl !== resizerEl && typeof resizerEl.addEventListener === "function") {
            st.boundResizerEl = resizerEl;
            resizerEl.addEventListener("dblclick", (e) => {
                if (typeof e.preventDefault === "function") e.preventDefault();
                if (typeof window !== "undefined" && typeof window.getSelection === "function") {
                    window.getSelection()?.removeAllRanges();
                }
                this.setAudioMeterCollapsed(true);
            });
            resizerEl.addEventListener("mousedown", (e) => {
                if (e.button !== undefined && e.button !== 0) return;
                if (typeof e.preventDefault === "function") e.preventDefault();
                const startX = e.clientX;
                const startWidth = st.meterWidth || AUDIO_METER_DEFAULT_WIDTH;
                let collapseByDrag = false;
                let pendingRaf = null;
                let latestX = startX;

                if (typeof document !== "undefined" && document.body?.classList) {
                    document.body.classList.add("layout-resizing");
                }
                resizerEl.classList?.add("dragging");

                const applyDrag = () => {
                    pendingRaf = null;
                    const rawWidth = startWidth + (startX - latestX);
                    if (rawWidth < AUDIO_METER_COLLAPSE_DRAG_THRESHOLD) {
                        collapseByDrag = true;
                    } else {
                        collapseByDrag = false;
                        this.setAudioMeterWidth(rawWidth, { persist: false });
                    }
                };

                const onMove = (moveEvt) => {
                    latestX = moveEvt.clientX;
                    if (typeof requestAnimationFrame === "function") {
                        if (!pendingRaf) pendingRaf = requestAnimationFrame(applyDrag);
                    } else {
                        applyDrag();
                    }
                };

                const onUp = () => {
                    if (pendingRaf && typeof cancelAnimationFrame === "function") {
                        cancelAnimationFrame(pendingRaf);
                        pendingRaf = null;
                        applyDrag();
                    }
                    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
                        window.removeEventListener("mousemove", onMove);
                        window.removeEventListener("mouseup", onUp);
                    }
                    if (typeof document !== "undefined" && document.body?.classList) {
                        document.body.classList.remove("layout-resizing");
                    }
                    resizerEl.classList?.remove("dragging");

                    if (collapseByDrag) {
                        this.setAudioMeterWidth(startWidth, { persist: true });
                        this.setAudioMeterCollapsed(true, { persist: true });
                    } else {
                        this.setAudioMeterWidth(st.meterWidth, { persist: true });
                    }
                };

                if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
                    window.addEventListener("mousemove", onMove);
                    window.addEventListener("mouseup", onUp);
                }
            });
        }

        if (meterEl && st.boundMeterDblEl !== meterEl && typeof meterEl.addEventListener === "function") {
            st.boundMeterDblEl = meterEl;
            meterEl.addEventListener("dblclick", (e) => {
                if (e.target && typeof e.target.closest === "function" && e.target.closest("#program-audio-meter-clip, button")) {
                    return;
                }
                if (typeof e.preventDefault === "function") e.preventDefault();
                if (typeof window !== "undefined" && typeof window.getSelection === "function") {
                    window.getSelection()?.removeAllRanges();
                }
                this.setAudioMeterCollapsed(true);
            });
        }

        if (restoreEl && st.boundRestoreEl !== restoreEl && typeof restoreEl.addEventListener === "function") {
            st.boundRestoreEl = restoreEl;
            restoreEl.addEventListener("click", () => this.setAudioMeterCollapsed(false));
        }
    }

    _vincularBotaoClipMedidor(clipBtn = this.el("program-audio-meter-clip")) {
        const st = this._estadoMeterUI();
        if (clipBtn && st.boundClipEl !== clipBtn && typeof clipBtn.addEventListener === "function") {
            st.boundClipEl = clipBtn;
            clipBtn.addEventListener("click", () => this.resetAudioMeterClip());
        }
    }

    /** Limpa o estado travado do LED CLIP do medidor estéreo. */
    resetAudioMeterClip() {
        const st = this._estadoMeterUI();
        st.clipLatched = false;
        const clipBtn = this.el("program-audio-meter-clip");
        if (clipBtn) {
            if (clipBtn.classList) {
                clipBtn.classList.remove("clipped");
                clipBtn.classList.remove("active");
            }
            if (typeof clipBtn.setAttribute === "function") {
                clipBtn.setAttribute("aria-pressed", "false");
            }
        }
    }

    /** Recolhe barras e marcadores de peak hold sem apagar o LED CLIP travado. */
    resetAudioMeterBars() {
        const st = this._estadoMeterUI();
        st.peakHoldPctL = 0;
        st.peakHoldPctR = 0;
        st.peakHoldUntilL = 0;
        st.peakHoldUntilR = 0;
        const canais = [
            [this.el("program-audio-meter-fill-l"), this.el("program-audio-meter-peak-l")],
            [this.el("program-audio-meter-fill-r"), this.el("program-audio-meter-peak-r")]
        ];
        for (const [fillEl, peakEl] of canais) {
            if (fillEl) {
                if (fillEl.style) fillEl.style.clipPath = "inset(100% 0 0 0)";
                if (fillEl.dataset) {
                    fillEl.dataset.pct = "0.0";
                    fillEl.dataset.db = "-inf";
                }
            }
            if (peakEl && peakEl.style) {
                peakEl.style.opacity = "0";
                peakEl.style.bottom = "0%";
            }
        }
    }

    /** Atualiza barras L/R, peak hold e LED CLIP do medidor estéreo a 60 fps durante o playback. */
    updateAudioMeterUI(now = (typeof performance !== "undefined" ? performance.now() : Date.now())) {
        const meterEl = this.el("program-audio-meter");
        if (!meterEl) return;
        const st = this._estadoMeterUI();
        const fillL = this.el("program-audio-meter-fill-l");
        const fillR = this.el("program-audio-meter-fill-r");
        const peakElL = this.el("program-audio-meter-peak-l");
        const peakElR = this.el("program-audio-meter-peak-r");
        const clipBtn = this.el("program-audio-meter-clip");
        this._vincularBotaoClipMedidor(clipBtn);
        this._vincularControlesMedidor();

        const est = this._estadoAudioAoVivo();
        if (!(this.isPlaying && est.ctx?.state === "running" && est.medidor)) {
            this.resetAudioMeterBars();
            return;
        }

        const { dbL, dbR, pctL, pctR, clipped } = lerNiveisMedidor(est.medidor);
        const atualizarCanal = (fillEl, peakEl, db, pct, pctKey, untilKey) => {
            const pctVal = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
            if (fillEl) {
                if (fillEl.style) fillEl.style.clipPath = `inset(${(100 - pctVal).toFixed(1)}% 0 0 0)`;
                if (fillEl.dataset) {
                    fillEl.dataset.pct = pctVal.toFixed(1);
                    fillEl.dataset.db = Number.isFinite(db) ? db.toFixed(1) : "-inf";
                }
            }
            if (pctVal >= st[pctKey]) {
                st[pctKey] = pctVal;
                st[untilKey] = now + 900;
            } else if (now > st[untilKey]) {
                st[pctKey] = Math.max(pctVal, st[pctKey] - 1.5);
            }
            if (peakEl && peakEl.style) {
                peakEl.style.bottom = `${st[pctKey].toFixed(1)}%`;
                peakEl.style.opacity = st[pctKey] > 0.5 ? "1" : "0";
            }
        };

        atualizarCanal(fillL, peakElL, dbL, pctL, "peakHoldPctL", "peakHoldUntilL");
        atualizarCanal(fillR, peakElR, dbR, pctR, "peakHoldPctR", "peakHoldUntilR");

        if (clipped) {
            st.clipLatched = true;
        }
        if (st.clipLatched && clipBtn) {
            if (clipBtn.classList) {
                clipBtn.classList.add("clipped");
                clipBtn.classList.add("active");
            }
            if (typeof clipBtn.setAttribute === "function") {
                clipBtn.setAttribute("aria-pressed", "true");
            }
        }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // FONTE DE ÁUDIO TRATADA (Etapa 3, Tipo B) - contrato F4.
    // A/B por clipe: registrar uma URL manda o clipe tocar o WAV derivado
    // (GET /api/audio/tratado/{video_id}/{chain_hash}.wav); registrar null volta ao
    // original. Default SEM registro = comportamento atual (original).
    // SINCRONIA: cada pista já tem seu <audio> dedicado e persistente; trocar de
    // fonte NÃO dá src/load() no elemento no ar. Um elemento PAR do pool é preparado
    // com o arquivo novo, posicionado no mesmo instante da timeline (o WAV cobre o
    // MESMO trecho [in,out]: tempo 0 do WAV = In do clipe) e a virada é atômica —
    // copia volume/mute/rate, preserva play/pause, pausa o antigo depois. É o mesmo
    // mecanismo dos buffers de vídeo (_awaitBuffer): nunca fica sem som à espera.
    // GRAFO (Etapa 2): os grafos WebAudio continuam POR ELEMENTO no WeakMap; cada
    // elemento recebe createMediaElementSource UMA vez, e quem sai do ar é apenas
    // religado em passagem plana — nenhum grafo ou ganho é duplicado na troca.
    // FALHA: 404/arquivo apagado/rede registram a falha (consultável pela UI via
    // erroFonteAudioTratada + evento "fonteAudioTratadaIndisponivel") e devolvem o
    // clipe ao original automaticamente.
    // ─────────────────────────────────────────────────────────────────────────────

    /**
     * API pública F4: define a fonte tratada de um clipe. urlOuNull = URL servível,
     * ref do efeito ("data/audio_tratado/<vid>/<hash>.wav"), hash puro, ou true para
     * usar o ref do efeito audio_render "ready" do próprio clipe. null volta ao original.
     */
    definirFonteAudioTratada(clipId, urlOuNull) {
        if (clipId === undefined || clipId === null) return;
        if (!this._fontesAudioTratadas) this._fontesAudioTratadas = new Map();
        const chave = String(clipId);
        if (urlOuNull === null || urlOuNull === undefined || urlOuNull === "") {
            this._fontesAudioTratadas.delete(chave);
        } else {
            this._fontesAudioTratadas.set(chave, urlOuNull);
        }
        // Pausado não há laço de playhead recompondo: aplica a troca agora.
        if (this.audioPool && typeof TIMELINE_STATE !== "undefined" &&
            Array.isArray(STATE.activeTimelineCuts)) {
            this.syncAudioTracks(STATE.activeTimelineCuts, TIMELINE_STATE.playheadFrame);
        }
    }

    /** API pública F4: URL servível atualmente registrada para o clipe, ou null. */
    fonteAudioTratadaAtual(clipId) {
        if (!this._fontesAudioTratadas || clipId === undefined || clipId === null) return null;
        const bruto = this._fontesAudioTratadas.get(String(clipId));
        if (bruto === undefined || bruto === null || bruto === "") return null;
        const cuts = Array.isArray(STATE.activeTimelineCuts) ? STATE.activeTimelineCuts : [];
        const cut = cuts.find(c => String(c.id) === String(clipId)) || null;
        const videoId = cut && cut.video_id !== undefined ? cut.video_id : null;
        return this._resolverUrlTratado(bruto, videoId, cut);
    }

    /** Consultável pela UI: último registro de falha da fonte tratada do clipe (ou null). */
    erroFonteAudioTratada(clipId) {
        if (!this._falhasFonteTratada || clipId === undefined || clipId === null) return null;
        const chave = String(clipId);
        let maisRecente = null;
        this._falhasFonteTratada.forEach(registro => {
            if (String(registro.clipId) === chave &&
                (!maisRecente || registro.quando > maisRecente.quando)) {
                maisRecente = registro;
            }
        });
        return maisRecente;
    }

    /**
     * Fonte efetiva do clipe: { src, tratado }. Sem registro (ou com a URL marcada como
     * falha) devolve o caminho original — exatamente como antes deste bloco existir.
     */
    _fonteAudioEfetiva(cut, videoData) {
        let effectiveVideoData = videoData;
        if (videoData && videoData.is_subclip && videoData.parent_video_id) {
            const parentVid = STATE.allVideos.find(v => String(v.id) === String(videoData.parent_video_id));
            if (parentVid) effectiveVideoData = parentVid;
        }
        const rawSrc = effectiveVideoData.proxy_path || effectiveVideoData.filepath || `/originals/${effectiveVideoData.filename}`;
        const originalSrc = String(rawSrc).replace(/\\/g, "/");
        if (!cut) return { src: originalSrc, tratado: false };
        const bruto = this._fontesAudioTratadas
            ? this._fontesAudioTratadas.get(String(cut.id)) : undefined;
        if (bruto === undefined || bruto === null || bruto === "") {
            return { src: originalSrc, tratado: false };
        }
        const url = this._resolverUrlTratado(bruto, effectiveVideoData.id, cut);
        if (!url || (this._falhasFonteTratada && this._falhasFonteTratada.has(url))) {
            return { src: originalSrc, tratado: false }; // falhou antes: original, visivelmente
        }
        return { src: url, tratado: true };
    }

    /** Converte registro do A/B em URL servível; null quando não dá para servir. */
    _resolverUrlTratado(valor, videoId, cut) {
        if (valor === true) {
            const ar = cut ? (cut.effects || []).find(e =>
                e && e.type === "audio_render" && e.status === "ready" && e.ref) : null;
            if (!ar) return null;
            valor = ar.ref;
        }
        if (typeof valor !== "string" || !valor.trim()) return null;
        const caminho = valor.trim().replace(/\\/g, "/");
        if (/^https?:/i.test(caminho)) return caminho;
        if (caminho.startsWith("/api/audio/tratado/")) return caminho;
        const m = caminho.match(/data\/audio_tratado\/([^\/]+)\/([^\/]+\.wav)$/i);
        if (m) return `/api/audio/tratado/${m[1]}/${m[2]}`;
        if (/^[a-f0-9]{8,64}$/i.test(caminho) && videoId !== null && videoId !== undefined) {
            const nome = caminho.toLowerCase().endsWith(".wav") ? caminho : `${caminho}.wav`;
            return `/api/audio/tratado/${videoId}/${nome}`;
        }
        return null;
    }

    /** Registra falha de fonte tratada e reaplica (volta ao original) imediatamente. */
    _registrarFalhaFonte(clipId, url, motivo) {
        if (!url) return;
        if (!this._falhasFonteTratada) this._falhasFonteTratada = new Map();
        const registro = {
            clipId: clipId || null,
            url,
            motivo: motivo || "falha ao carregar",
            quando: new Date().toISOString()
        };
        this._falhasFonteTratada.set(url, registro);
        console.warn("[Player] F4: fonte tratada indisponível; voltando ao original:",
            registro.motivo, url);
        if (typeof STATE !== "undefined" && typeof STATE.emit === "function") {
            STATE.emit("fonteAudioTratadaIndisponivel", { ...registro });
        }
        if (this.audioPool && typeof TIMELINE_STATE !== "undefined" &&
            Array.isArray(STATE.activeTimelineCuts)) {
            this.syncAudioTracks(STATE.activeTimelineCuts, TIMELINE_STATE.playheadFrame);
        }
    }

    /** Erro de mídia num elemento carregando/tocando WAV tratado (404, rede, decode). */
    _aoErroElementoAudio(el) {
        if (!el || el.dataset.audioTratado !== "1" || !el.error) return;
        const codigos = {
            1: "carregamento interrompido",
            2: "erro de rede",
            3: "falha de decodificação",
            4: "fonte não encontrada ou formato não suportado"
        };
        this._registrarFalhaFonte(
            el.dataset.activeClipId || null,
            el.dataset.loadedSrc || el.currentSrc || "",
            codigos[el.error.code] || ("erro " + el.error.code)
        );
    }

    /** Troca suave só faz sentido com som no ar em velocidade normal; senão, troca dura. */
    _podeTrocarSuave(el) {
        return !!(el && this.isPlaying && !el.paused &&
            this.playbackSpeed > 0 && this.playbackSpeed <= 2.0 &&
            typeof document !== "undefined" && document.body);
    }

    _trocaAudioPendente(trackId) {
        return this._trocasAudio ? (this._trocasAudio[trackId] || null) : null;
    }

    _cancelarTrocaAudio(trackId) {
        if (this._trocasAudio) delete this._trocasAudio[trackId];
    }

    /** Elemento par da pista (criado sob demanda) usado como reserva da troca suave. */
    _parReservaAudio(trackId, principal) {
        if (!this._paresAudio) this._paresAudio = {};
        let par = this._paresAudio[trackId];
        if (!par || (par.a !== principal && par.b !== principal)) {
            const novo = document.createElement("audio");
            novo.preload = "auto";
            novo.dataset.trackId = trackId;
            document.body.appendChild(novo);
            novo.addEventListener("error", () => this._aoErroElementoAudio(novo));
            par = { a: principal, b: novo };
            this._paresAudio[trackId] = par;
        }
        return par.a === principal ? par.b : par.a;
    }

    /**
     * Agenda a virada para outro arquivo SEM tocar no elemento que está no ar.
     * Devolve false quando não há reserva disponível (o chamador então faz a troca dura).
     */
    _iniciarTrocaSuave(trackId, principal, alvo, cut) {
        const clipId = String(cut.id);
        const emCurso = this._trocaAudioPendente(trackId);
        if (emCurso && emCurso.destino === alvo.src && emCurso.clipId === clipId) return true;
        const reserva = this._parReservaAudio(trackId, principal);
        if (!reserva) return false;
        if (!this._trocasAudio) this._trocasAudio = {};
        this._trocasAudio[trackId] = {
            clipId,
            destino: alvo.src,
            destinoTratado: !!alvo.tratado,
            de: principal,
            para: reserva,
            // Ancora no agendamento: quando a reserva já tem o arquivo certo (reuso,
            // ex. voltar ao original) nenhum reload ocorre e este é o único marco.
            iniciadoEm: performance.now()
        };
        console.log("[Player] F4: troca de fonte de áudio agendada para o clipe", clipId,
            alvo.tratado ? "(original -> tratado)" : "(tratado -> original)");
        return true;
    }

    /**
     * Prepara o elemento par (arquivo certo, instante certo, volume/mute acompanhando)
     * e, quando ele está pronto e posicionado, executa a VIRADA ATÔMICA: pausa o que
     * está no ar, promove o par, copia rate e estado de reprodução, roteia o grafo da
     * Etapa 2 ANTES de tocar. Até lá o elemento atual segue tocando — zero silêncio.
     */
    _dirigirTrocaSuave(trackId, cut, currentFrame) {
        const troca = this._trocasAudio ? this._trocasAudio[trackId] : null;
        if (!troca) return;
        const principal = this.audioPool ? this.audioPool[trackId] : null;
        if (!principal || principal !== troca.de) { this._cancelarTrocaAudio(trackId); return; }
        const reserva = troca.para;

        if (reserva.dataset.loadedSrc !== troca.destino ||
            (reserva.dataset.audioTratado === "1") !== troca.destinoTratado) {
            reserva.dataset.audioTratado = troca.destinoTratado ? "1" : "";
            reserva.dataset.loadedSrc = troca.destino;
            reserva.dataset.activeClipId = String(cut.id);
            reserva.src = troca.destino;
            reserva.load();
            troca.iniciadoEm = performance.now();
        }

        const fps = TIMELINE_STATE?.fps || 24;
        const offsetSegundos = (currentFrame - (cut.timelineStartFrame ?? 0)) / fps;
        const cutInSec = (cut.in !== undefined && cut.in !== null && Number.isFinite(cut.in))
            ? cut.in
            : ((cut.inFrame || 0) / fps);
        const alvoSegundos = Math.max(0, (troca.destinoTratado ? 0 : cutInSec) + offsetSegundos);

        // O par acompanha mute/volume do que está no ar enquanto prepara.
        reserva.muted = principal.muted;
        reserva.volume = principal.volume;

        if (reserva.readyState >= 1 && !reserva.seeking) {
            const deriva = reserva.currentTime - alvoSegundos;
            if (deriva > 0.1 || deriva < -0.1) {
                reserva.currentTime = alvoSegundos;
            }
        }

        // Rede/servidor preso não pode deixar o A/B eternamente pendente: registra a
        // falha e volta ao original (consultável pela UI).
        if (troca.iniciadoEm && performance.now() - troca.iniciadoEm > 12000) {
            this._registrarFalhaFonte(troca.clipId, troca.destino,
                "tempo esgotado carregando o WAV tratado");
            this._cancelarTrocaAudio(trackId);
            return;
        }

        const pronto = reserva.readyState >= 2 && !reserva.seeking &&
            Math.abs(reserva.currentTime - alvoSegundos) <= 0.15 &&
            !!troca.iniciadoEm && performance.now() - troca.iniciadoEm >= 50;
        if (!pronto) return;

        // VIRADA ATÔMICA: mesmo instante da timeline, mesmo estado de reprodução.
        const estavaTocando = !principal.paused;
        const rate = principal.playbackRate;
        if (!principal.paused) principal.pause();
        this.liberarAudioAoVivo(principal); // ex-principal volta à passagem plana, parado
        this.audioPool[trackId] = reserva;
        principal.dataset.activeClipId = "";
        reserva.dataset.activeClipId = String(cut.id);
        reserva.playbackRate = rate;
        const effects = cut.effects || [];
        if (this._efeitosAudioAoVivo(effects)) this.aplicarAudioAoVivo(reserva, effects);
        else this.liberarAudioAoVivo(reserva);
        this._cancelarTrocaAudio(trackId);
        if (estavaTocando) {
            this._retomarContextoAudioAoVivo();
            reserva.play().catch(() => {});
        }
    }

    /**
     * Trata o Ctrl+Clique no vídeo do Preview (Fase 4 / Interação Direta):
     * Ativa as alças de transformação para o clipe clicado ou sob a agulha;
     * Se já estiver ativo para este clipe, alterna/desativa.
     */
    handlePreviewCtrlClick(e) {
        const currentFrame = TIMELINE_STATE.playheadFrame;
        const cuts = STATE.activeTimelineCuts || [];

        // 1. Tenta identificar o clipe sob as coordenadas do clique
        let targetClip = null;
        const doc = e?.target?.ownerDocument || document;
        const elUnderClick = (typeof doc.elementFromPoint === "function") ? doc.elementFromPoint(e.clientX, e.clientY) : null;
        if (elUnderClick) {
            const mediaEl = elUnderClick.closest("[data-active-clip-id]");
            if (mediaEl && mediaEl.dataset.activeClipId) {
                targetClip = cuts.find(c => String(c.id) === String(mediaEl.dataset.activeClipId));
            }
        }

        // 2. Se não encontrou pelo elemento clicado, busca clipe ativo sob o playhead
        if (!targetClip) {
            // Prioridade A: o clipe atualmente selecionado na timeline se estiver sob o playhead
            if (TIMELINE_STATE.selectedClipId) {
                targetClip = cuts.find(c =>
                    String(c.id) === String(TIMELINE_STATE.selectedClipId) &&
                    !c.disabled &&
                    c.type !== "audio" &&
                    currentFrame >= c.timelineStartFrame &&
                    currentFrame < (c.timelineStartFrame + (c.outFrame - c.inFrame))
                );
            }
        }

        // Prioridade B: pista visível mais alta (overlayCut) ou base (baseCut)
        if (!targetClip) {
            const videoTracks = TIMELINE_STATE.getVideoTracks().filter(t => !TIMELINE_STATE.muteHiddenTracksPlayback || !t.hidden);
            for (let i = 0; i < videoTracks.length; i++) {
                const hit = cuts.find(c =>
                    c.track === videoTracks[i].id &&
                    !c.disabled &&
                    c.type !== "audio" &&
                    currentFrame >= c.timelineStartFrame &&
                    currentFrame < (c.timelineStartFrame + (c.outFrame - c.inFrame))
                );
                if (hit) {
                    targetClip = hit;
                    break;
                }
            }
        }

        // Prioridade C: qualquer clipe de vídeo ou foto ativo no frame
        if (!targetClip) {
            targetClip = cuts.find(c =>
                !c.disabled &&
                c.type !== "audio" &&
                currentFrame >= c.timelineStartFrame &&
                currentFrame < (c.timelineStartFrame + (c.outFrame - c.inFrame))
            );
        }

        if (!targetClip) return;

        // Se o overlay já está ativo para este clipe, alterna para desativado (toggle)
        if (String(TIMELINE_STATE.manualTransformClipId) === String(targetClip.id)) {
            TIMELINE_STATE.setManualTransformClipId(null);
            this.syncTransformOverlay();
            return;
        }

        // Pausa se o vídeo estiver reproduzindo ao iniciar transformação
        if (this.isPlaying) {
            this.pause();
        }

        this._settingManualTransformFromPreview = true;
        TIMELINE_STATE.setManualTransformClipId(targetClip.id);
        if (String(TIMELINE_STATE.selectedClipId) !== String(targetClip.id)) {
            TIMELINE_STATE.selectClip(targetClip.id);
        }
        this._settingManualTransformFromPreview = false;
        this.syncTransformOverlay();
    }

    syncTransformOverlay() {
        const selectedId = TIMELINE_STATE.selectedClipId;
        const overlay = this.el("program-transform-overlay");
        if (!overlay) return;

        if (!selectedId) {
            overlay.style.display = "none";
            overlay.innerHTML = "";
            overlay.dataset.clipId = "";
            return;
        }

        const currentFrame = TIMELINE_STATE.playheadFrame;
        const cuts = STATE.activeTimelineCuts;
        const activeClip = cuts.find(c =>
            String(c.id) === String(selectedId) &&
            currentFrame >= c.timelineStartFrame &&
            currentFrame < (c.timelineStartFrame + (c.outFrame - c.inFrame))
        );

        if (!activeClip || activeClip.type === "text" || activeClip.type === "audio") {
            overlay.style.display = "none";
            overlay.innerHTML = "";
            overlay.dataset.clipId = "";
            return;
        }

        // Modo manual: por padrão as linhas NÃO aparecem ao apenas selecionar na timeline.
        // Só aparecem quando ativadas por Ctrl+Clique no vídeo do preview,
        // OU se o modo automático ("como funciona hoje") estiver ativado pelo usuário.
        const isAuto = !!TIMELINE_STATE.autoTransformOverlay;
        const isManualActive = String(activeClip.id) === String(TIMELINE_STATE.manualTransformClipId);
        if (!isAuto && !isManualActive) {
            overlay.style.display = "none";
            overlay.innerHTML = "";
            overlay.dataset.clipId = "";
            return;
        }

        const effects = activeClip.effects || [];
        const tf = effects.find(e => e.type === "transform") || {};

        if (tf.disabled) {
            overlay.style.display = "none";
            overlay.innerHTML = "";
            overlay.dataset.clipId = "";
            return;
        }

        const scale = tf.scale !== undefined ? tf.scale : 1.0;
        const tx = tf.x !== undefined ? tf.x : 0;
        const ty = tf.y !== undefined ? tf.y : 0;

        const media = activeClip.type === "photo"
            ? STATE.allPhotos?.find(p => String(p.id) === String(activeClip.photo_id))
            : STATE.allVideos?.find(v => String(v.id) === String(activeClip.video_id));
        const mediaRot = (media && media.rotation) ? media.rotation : 0;
        const cutRot = activeClip.rotation !== undefined ? activeClip.rotation : mediaRot;
        const rotation = tf.rotation !== undefined ? tf.rotation : cutRot;

        const rotNorm = ((Math.round(rotation) % 360) + 360) % 360;
        const parent = overlay.parentElement;
        let pW = parent ? parent.clientWidth : 0;
        let pH = parent ? parent.clientHeight : 0;
        if (!pW || pW <= 0) pW = TIMELINE_STATE?.width || 1920;
        if (!pH || pH <= 0) pH = TIMELINE_STATE?.height || 1080;

        // Caixa conformada idêntica à da mídia via computeContentRect:
        // as alças contornam exatamente o retângulo visível e acompanham o zoom livre sem recomputo.
        const fitEffect = effects.find(e => e.type === "fit");
        const fitMode = fitEffect ? fitEffect.mode : "fit";
        const mediaEl = activeClip.type === "photo"
            ? (this._photoPool().find(node => node && node.dataset.activeClipId === String(activeClip.id)) || null)
            : (this._videoPool().find(node => node && node.dataset.activeClipId === String(activeClip.id)) || null);
        const { boxWPct, boxHPct } = this.computeContentRect(mediaEl, media, fitMode, rotation, pW, pH);

        overlay.style.left = "50%";
        overlay.style.top = "50%";
        overlay.style.right = "auto";
        overlay.style.bottom = "auto";
        overlay.style.width = `${boxWPct}%`;
        overlay.style.height = `${boxHPct}%`;
        overlay.style.margin = "0";

        // Mesma transformação da mídia (translação em % do próprio elemento)
        const txElPct = (boxWPct > 0) ? (tx * 100 / boxWPct) : 0;
        const tyElPct = (boxHPct > 0) ? (ty * 100 / boxHPct) : 0;
        overlay.style.transform = `translate(-50%, -50%) translate(${txElPct}%, ${tyElPct}%) scale(${scale}) rotate(${rotation}deg)`;
        overlay.style.transformOrigin = "center center";
        overlay.style.display = "block";

        // Aplica o mesmo clip-path para o Crop (Fase 5)
        const cropEffect = effects.find(e => e.type === "crop") || {};
        const { top: cropTop, right: cropRight, bottom: cropBottom, left: cropLeft } = normalizeCropInset(cropEffect);

        if (cropTop > 0 || cropRight > 0 || cropBottom > 0 || cropLeft > 0) {
            overlay.style.clipPath = `inset(${cropTop}% ${cropRight}% ${cropBottom}% ${cropLeft}%)`;
        } else {
            overlay.style.clipPath = "";
        }

        if (overlay.dataset.clipId !== String(activeClip.id)) {
            overlay.dataset.clipId = String(activeClip.id);
            overlay.innerHTML = `
                <!-- Centro (Âncora) -->
                <div class="transform-anchor"></div>

                <!-- Linha e alça de Rotação -->
                <div class="transform-rot-line"></div>
                <div class="transform-handle-rot" data-handle="rot"></div>

                <!-- 8 Alças de Redimensionamento -->
                <div class="transform-handle tl" data-handle="tl"></div>
                <div class="transform-handle tc" data-handle="tc"></div>
                <div class="transform-handle tr" data-handle="tr"></div>
                <div class="transform-handle ml" data-handle="ml"></div>
                <div class="transform-handle mr" data-handle="mr"></div>
                <div class="transform-handle bl" data-handle="bl"></div>
                <div class="transform-handle bc" data-handle="bc"></div>
                <div class="transform-handle br" data-handle="br"></div>
            `;
            this.attachOverlayDragListeners(overlay, activeClip.id);
        }

        // Contra-escala e contra-rotação nas alças
        const invScale = 1 / scale;
        const invRot = -rotation;
        overlay.querySelectorAll(".transform-handle, .transform-handle-rot").forEach(handle => {
            handle.style.transform = `scale(${invScale}) rotate(${invRot}deg)`;
        });
        const anchor = overlay.querySelector(".transform-anchor");
        if (anchor) {
            anchor.style.transform = `scale(${invScale}) rotate(${invRot}deg)`;
        }

        // Cursores rotação-aware das alças: com a caixa em 90°/270° ela gira, mas os cursores
        // do CSS (pensados para 0°/180°) não giram junto — ficariam "tudo ao contrário" no
        // hover. Mapa por quadrante (cobre também rotações livres próximas de 90°/270°).
        const cursorQuadrant = (rotNorm >= 45 && rotNorm < 135) || (rotNorm >= 225 && rotNorm < 315);
        const rotatedCursors = cursorQuadrant ? {
            tl: "nesw-resize", tc: "ew-resize", tr: "nwse-resize",
            ml: "ns-resize", mr: "ns-resize",
            bl: "nwse-resize", bc: "ew-resize", br: "nesw-resize"
        } : null;
        overlay.querySelectorAll(".transform-handle").forEach(handle => {
            const key = handle.dataset.handle;
            const cursor = rotatedCursors ? rotatedCursors[key] : null;
            if (cursor) handle.style.cursor = cursor;
            else handle.style.removeProperty("cursor");
        });
    }

    /**
     * Calcula o magnetismo/encaixe (snapping) da posição X/Y e Escala do clipe em relação às bordas
     * e centro do quadro do Program.
     * Retorna { x, y, guides: string[] }
     */
    calculateTransformSnap(rawX, rawY, scale = 1.0, cropEffect = null, vW = 1920, vH = 1080) {
        let cropLeft = 0, cropRight = 0, cropTop = 0, cropBottom = 0;
        if (cropEffect && !cropEffect.disabled) {
            cropLeft = (cropEffect.left || 0);
            cropRight = (cropEffect.right || 0);
            cropTop = (cropEffect.top || 0);
            cropBottom = (cropEffect.bottom || 0);
        }

        const activeGuides = [];
        let snappedX = rawX;
        let snappedY = rawY;

        // Tolerância em porcentagem baseada em pixels do viewport (~8-10px)
        const tolPx = 9;
        const tolX = Math.max(1.2, Math.min(2.5, vW ? (tolPx / vW) * 100 : 1.5));
        const tolY = Math.max(1.2, Math.min(2.5, vH ? (tolPx / vH) * 100 : 1.5));

        // ── PONTOS DE ENCAIXE HORIZONTAIS (X) ──
        const snapTargetsX = [
            {
                guide: "center-x",
                target: -(cropLeft - cropRight) * (scale / 2)
            },
            {
                guide: "left",
                target: 50 * (scale - 1) - (cropLeft * scale)
            },
            {
                guide: "right",
                target: 50 * (1 - scale) + (cropRight * scale)
            }
        ];

        let bestDistX = Infinity;
        let bestTargetX = null;
        for (const st of snapTargetsX) {
            const dist = Math.abs(rawX - st.target);
            if (dist <= tolX && dist < bestDistX) {
                bestDistX = dist;
                bestTargetX = st;
            }
        }

        if (bestTargetX) {
            snappedX = Math.round(bestTargetX.target * 10) / 10;
            if (Object.is(snappedX, -0) || snappedX === 0) snappedX = 0;
            activeGuides.push(bestTargetX.guide);
            if (Math.abs(scale - 1.0) < 0.01 && Math.abs(snappedX) < 0.1 && cropLeft === 0 && cropRight === 0) {
                if (!activeGuides.includes("left")) activeGuides.push("left");
                if (!activeGuides.includes("right")) activeGuides.push("right");
            }
        }

        // ── PONTOS DE ENCAIXE VERTICAIS (Y) ──
        const snapTargetsY = [
            {
                guide: "center-y",
                target: -(cropTop - cropBottom) * (scale / 2)
            },
            {
                guide: "top",
                target: 50 * (scale - 1) - (cropTop * scale)
            },
            {
                guide: "bottom",
                target: 50 * (1 - scale) + (cropBottom * scale)
            }
        ];

        let bestDistY = Infinity;
        let bestTargetY = null;
        for (const st of snapTargetsY) {
            const dist = Math.abs(rawY - st.target);
            if (dist <= tolY && dist < bestDistY) {
                bestDistY = dist;
                bestTargetY = st;
            }
        }

        if (bestTargetY) {
            snappedY = Math.round(bestTargetY.target * 10) / 10;
            if (Object.is(snappedY, -0) || snappedY === 0) snappedY = 0;
            activeGuides.push(bestTargetY.guide);
            if (Math.abs(scale - 1.0) < 0.01 && Math.abs(snappedY) < 0.1 && cropTop === 0 && cropBottom === 0) {
                if (!activeGuides.includes("top")) activeGuides.push("top");
                if (!activeGuides.includes("bottom")) activeGuides.push("bottom");
            }
        }

        return {
            x: snappedX,
            y: snappedY,
            guides: activeGuides
        };
    }

    /**
     * Exibe e anima de forma sutil e breve as linhas magnéticas de encaixe no Program.
     * @param {string[]} guides - Array com identificadores como 'left', 'right', 'top', 'bottom', 'center-x', 'center-y'
     */
    showSnapGuides(guides = []) {
        const container = this.el("program-snap-guides");
        if (!container) return;

        const allLines = container.querySelectorAll(".snap-guide-line");
        allLines.forEach(line => {
            const g = line.dataset.guide;
            if (guides && guides.includes(g)) {
                if (!line.classList.contains("snap-active")) {
                    line.classList.remove("snap-active");
                    void line.offsetWidth;
                    line.classList.add("snap-active");
                }
            } else {
                line.classList.remove("snap-active");
            }
        });
    }

    /**
     * Oculta todas as guias de encaixe magnético.
     */
    hideSnapGuides() {
        const container = this.el("program-snap-guides");
        if (!container) return;
        container.querySelectorAll(".snap-guide-line").forEach(line => {
            line.classList.remove("snap-active");
        });
    }

    attachOverlayDragListeners(overlay, clipId) {
        if (overlay._dragCleanups) {
            overlay._dragCleanups();
        }

        const cleanups = [];
        overlay._dragCleanups = () => {
            cleanups.forEach(fn => fn());
            overlay._dragCleanups = null;
        };

        const onClick = (e) => {
            if (e.ctrlKey || e.metaKey) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            const target = e.target;
            const handleType = target?.dataset?.handle;
            const wrapper = this.el("program-video-wrapper");
            const tw = TIMELINE_STATE?.width || 1920;
            const th = TIMELINE_STATE?.height || 1080;
            const PAD = 16;
            const availW = wrapper ? Math.max(0, wrapper.clientWidth - PAD * 2) : 0;
            const availH = wrapper ? Math.max(0, wrapper.clientHeight - PAD * 2) : 0;
            const fitScale = (availW > 0 && availH > 0) ? Math.min(availW / tw, availH / th) : 0.5;
            const zoom = TIMELINE_STATE?.previewZoom || "fit";
            const scale = (zoom === "fit") ? fitScale : Number(zoom);
            const vW = Math.round(tw * scale);
            const vH = Math.round(th * scale);
            const hasOverflow = wrapper ? ((vW > wrapper.clientWidth + 2) || (vH > wrapper.clientHeight + 2)) : false;

            if (!handleType && hasOverflow) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
        };
        overlay.addEventListener("click", onClick);
        cleanups.push(() => overlay.removeEventListener("click", onClick));

        const onMouseDown = (e) => {
            const clip = STATE.activeTimelineCuts.find(c => c.id === clipId);
            if (!clip) return;

            if ((e.ctrlKey || e.metaKey) && e.button === 0) {
                // Ctrl+Clique no vídeo com overlay visível: desativa o modo manual de transformação!
                e.preventDefault();
                e.stopPropagation();
                TIMELINE_STATE.setManualTransformClipId(null);
                this.syncTransformOverlay();
                return;
            }

            const target = e.target;
            const handleType = target?.dataset?.handle; // "tl", "tc", "tr", "ml", "mr", "bl", "bc", "br", "rot" ou undefined (corpo)

            const wrapper = this.el("program-video-wrapper");
            const tw = TIMELINE_STATE?.width || 1920;
            const th = TIMELINE_STATE?.height || 1080;
            const PAD = 16;
            const availW = wrapper ? Math.max(0, wrapper.clientWidth - PAD * 2) : 0;
            const availH = wrapper ? Math.max(0, wrapper.clientHeight - PAD * 2) : 0;
            const fitScale = (availW > 0 && availH > 0) ? Math.min(availW / tw, availH / th) : 0.5;
            const zoom = TIMELINE_STATE?.previewZoom || "fit";
            const scale = (zoom === "fit") ? fitScale : Number(zoom);
            const scaledVW = Math.round(tw * scale);
            const scaledVH = Math.round(th * scale);
            const hasOverflow = wrapper ? ((scaledVW > wrapper.clientWidth + 2) || (scaledVH > wrapper.clientHeight + 2)) : false;

            // Se for clique no corpo do overlay durante visualização com zoom (overflow) ou botão do meio:
            // NÃO intercepta como drag de clipe: deixa o evento subir para o wrapper para realizar o pan do viewport!
            if (!handleType && (hasOverflow || e.button === 1)) {
                return;
            }

            e.preventDefault();
            e.stopPropagation();

            const startX = e.clientX;
            const startY = e.clientY;

            const effects = clip.effects || [];
            let tf = effects.find(e => e.type === "transform");
            if (!tf) {
                tf = { type: "transform", scale: 1.0, x: 0, y: 0, rotation: 0, opacity: 1.0 };
            }

            const initialX = tf.x !== undefined ? tf.x : 0;
            const initialY = tf.y !== undefined ? tf.y : 0;
            const initialScale = tf.scale !== undefined ? tf.scale : 1.0;
            const initialRot = tf.rotation !== undefined ? tf.rotation : 0;

            TIMELINE_HISTORY.begin();

            const viewport = this.el("program-player-viewport");
            const vW = viewport.clientWidth || 1920;
            const vH = viewport.clientHeight || 1080;

            let moved = false;

            const onMouseMove = (moveEv) => {
                const deltaX = moveEv.clientX - startX;
                const deltaY = moveEv.clientY - startY;

                if (Math.hypot(deltaX, deltaY) > 3) {
                    moved = true;
                }

                const cuts = [...STATE.activeTimelineCuts];
                const targetClip = cuts.find(c => c.id === clipId);
                if (!targetClip) return;

                targetClip.effects = targetClip.effects ? targetClip.effects.map(e => ({ ...e })) : [];
                let localTf = targetClip.effects.find(e => e.type === "transform");
                if (!localTf) {
                    localTf = { type: "transform", scale: 1.0, x: 0, y: 0, rotation: 0, opacity: 1.0 };
                    targetClip.effects.push(localTf);
                }

                const cropEffect = targetClip.effects.find(e => e.type === "crop") || {};

                if (!handleType) {
                    // ARRASTAR O CLIPE (TRADUÇÃO X, Y) COM MAGNETISMO
                    const pctX = (deltaX / vW) * 100;
                    const pctY = (deltaY / vH) * 100;
                    const rawX = initialX + pctX;
                    const rawY = initialY + pctY;

                    const snap = this.calculateTransformSnap(rawX, rawY, localTf.scale || 1.0, cropEffect, vW, vH);
                    localTf.x = snap.x;
                    localTf.y = snap.y;
                    this.showSnapGuides(snap.guides);
                } else if (handleType === "rot") {
                    // ROTAÇÃO
                    const rect = viewport.getBoundingClientRect();
                    const centerX = rect.left + rect.width / 2;
                    const centerY = rect.top + rect.height / 2;
                    const startAngle = Math.atan2(startY - centerY, startX - centerX) * 180 / Math.PI;
                    const currentAngle = Math.atan2(moveEv.clientY - centerY, moveEv.clientX - centerX) * 180 / Math.PI;
                    let newRot = initialRot + (currentAngle - startAngle);
                    let roundedRot = Math.round(newRot);
                    const snapAngles = [0, 90, 180, 270, -90, -180, -270, 360, -360];
                    const snapAngle = snapAngles.find(a => Math.abs(roundedRot - a) <= 3);
                    if (snapAngle !== undefined) {
                        roundedRot = snapAngle;
                        this.showSnapGuides(["center-x", "center-y"]);
                    } else {
                        this.showSnapGuides([]);
                    }
                    localTf.rotation = roundedRot;
                } else {
                    // ESCALA
                    const rect = viewport.getBoundingClientRect();
                    const centerX = rect.left + rect.width / 2;
                    const centerY = rect.top + rect.height / 2;

                    const startDist = Math.hypot(startX - centerX, startY - centerY);
                    const currentDist = Math.hypot(moveEv.clientX - centerX, moveEv.clientY - centerY);
                    if (startDist > 0) {
                        const ratio = currentDist / startDist;
                        let rawScale = initialScale * ratio;
                        // Magnetismo de escala em 100% (1.0)
                        if (Math.abs(rawScale - 1.0) <= 0.025) {
                            rawScale = 1.0;
                            this.showSnapGuides(["left", "right", "top", "bottom"]);
                        } else {
                            this.showSnapGuides([]);
                        }
                        localTf.scale = Math.max(0.1, Math.min(10.0, parseFloat(rawScale.toFixed(3))));
                    }
                }

                STATE.activeTimelineCuts = cuts;
                this.syncVideoToPlayhead();

                const interaction = window.timelineInteraction || window.panelsManager?.timelineInteraction;
                if (interaction && typeof interaction.syncTransformInputsInPlace === "function") {
                    interaction.syncTransformInputsInPlace(localTf);
                }
            };

            const onMouseUp = (upEv) => {
                doc.removeEventListener("mousemove", onMouseMove);
                doc.removeEventListener("mouseup", onMouseUp);
                this.hideSnapGuides();
                TIMELINE_HISTORY.commit();

                if (moved) {
                    const interaction = window.timelineInteraction || window.panelsManager?.timelineInteraction;
                    const updatedClip = (STATE.activeTimelineCuts || []).find(c => c.id === clipId);
                    if (interaction && updatedClip && typeof interaction.showClipInspector === "function") {
                        interaction.showClipInspector(updatedClip);
                    }
                }

                const isMinimap = upEv && upEv.target && upEv.target.closest && upEv.target.closest("#program-player-minimap");
                // Se clicou rápido no corpo sem arrastar (e não foi no minimapa), alterna play/pause
                if (!moved && !handleType && !isMinimap) {
                    this.togglePlay();
                }
            };

            // No documento do clique: com o Program numa janela destacada, o mouse anda lá.
            const doc = overlay.ownerDocument || document;
            doc.addEventListener("mousemove", onMouseMove);
            doc.addEventListener("mouseup", onMouseUp);
        };

        overlay.addEventListener("mousedown", onMouseDown);
        cleanups.push(() => overlay.removeEventListener("mousedown", onMouseDown));
    }

    seekScrubber(e) {
        const bar = this.el("program-scrubber-progress-bar");
        if (!bar) return;
        const rect = bar.getBoundingClientRect();
        const pct = (e.clientX - rect.left) / rect.width;
        const durFrames = this.getDurationFrames();
        TIMELINE_STATE.setPlayheadFrame(Math.round(pct * durFrames));
    }

    startScrubberDrag(e) {
        // No documento do clique: com o player numa janela destacada, o mouse anda lá, não aqui.
        const doc = e?.target?.ownerDocument || document;
        const onMouseMove = (moveEvent) => this.seekScrubber(moveEvent);
        const onMouseUp = () => {
            doc.removeEventListener("mousemove", onMouseMove);
            doc.removeEventListener("mouseup", onMouseUp);
        };
        doc.addEventListener("mousemove", onMouseMove);
        doc.addEventListener("mouseup", onMouseUp);
    }

    /**
     * Exibe o monitor 2-Up (Tela Dupla) contextual para Outgoing (cauda) e Incoming (cabeça).
     * @param {Object} outgoingClip - Corte do clipe que está sendo movido/cortado.
     * @param {number} outgoingTime - Ponto de corte do clipe saindo (em segundos).
     * @param {Object} incomingClip - Corte do clipe subjacente recebendo o corte (ou null se espaço vazio).
     * @param {number} incomingTime - Ponto de corte do clipe entrando (em segundos).
     */
    show2UpPreview(outgoingClip, outgoingTime, incomingClip, incomingTime, labels = null) {
        let overlay = document.getElementById("nle-2up-overlay");
        const targetContainer = document.fullscreenElement 
            || this.el("program-player-viewport") 
            || this.el("program-video-wrapper") 
            || this.el("program-player-panel") 
            || document.body;

        if (!overlay) {
            overlay = document.createElement("div");
            overlay.id = "nle-2up-overlay";
            overlay.innerHTML = `
                <div class="nle-2up-col outgoing">
                    <div class="nle-2up-badge outgoing">
                        <span>Fim do plano que sai</span>
                        <span class="nle-2up-tc" id="nle-2up-outgoing-tc">00:00:00:00</span>
                    </div>
                    <video id="nle-2up-outgoing-vid" preload="auto" playsinline muted style="max-width:100%; max-height:100%; object-fit:contain;"></video>
                    <img id="nle-2up-outgoing-img" style="display:none; max-width:100%; max-height:100%; object-fit:contain;" />
                    <div id="nle-2up-outgoing-empty" style="display:none; color:var(--text-muted); font-size:var(--fs-12); font-family:var(--font-heading);">Espaço Vazio</div>
                </div>
                <div class="nle-2up-col incoming">
                    <div class="nle-2up-badge incoming">
                        <span>Começo do plano que entra</span>
                        <span class="nle-2up-tc" id="nle-2up-incoming-tc">00:00:00:00</span>
                    </div>
                    <video id="nle-2up-incoming-vid" preload="auto" playsinline muted style="max-width:100%; max-height:100%; object-fit:contain;"></video>
                    <img id="nle-2up-incoming-img" style="display:none; max-width:100%; max-height:100%; object-fit:contain;" />
                    <div id="nle-2up-incoming-empty" style="display:none; color:var(--text-muted); font-size:var(--fs-12); font-family:var(--font-heading);">Espaço Vazio</div>
                </div>
            `;
            targetContainer.appendChild(overlay);
        } else if (overlay.parentElement !== targetContainer) {
            targetContainer.appendChild(overlay);
        }

        overlay.classList.add("active");
        overlay.style.display = "flex";

        // Rótulos contextuais dos monitores (ex.: escolha de trecho do Replace Edit com Alt+Ctrl)
        const outBadgeLabel = overlay.querySelector(".nle-2up-badge.outgoing > span");
        const inBadgeLabel = overlay.querySelector(".nle-2up-badge.incoming > span");
        if (outBadgeLabel) outBadgeLabel.textContent = (labels && labels.outgoing) ? labels.outgoing : "Fim do plano que sai";
        if (inBadgeLabel) inBadgeLabel.textContent = (labels && labels.incoming) ? labels.incoming : "Começo do plano que entra";

        const fps = TIMELINE_STATE?.fps || 24;

        // Helper seguro de seek contínuo para players de monitor duplo (evita travar em frame 0)
        const updateVideoElement = (vid, src, targetTime) => {
            if (!vid || !src) return;
            vid.preload = "auto";
            vid.muted = true;
            vid.playsInline = true;

            const timeToSeek = Math.max(0, isNaN(targetTime) ? 0 : targetTime);

            if (vid.dataset.loadedSrc !== src) {
                vid.src = src;
                vid.dataset.loadedSrc = src;
                vid._pendingSeekTarget = timeToSeek;
                vid.load();
            } else {
                vid._pendingSeekTarget = timeToSeek;
            }

            if (!vid._seekBound) {
                vid._seekBound = true;
                vid.addEventListener("seeked", () => {
                    if (vid._pendingSeekTarget !== null && vid._pendingSeekTarget !== undefined) {
                        const target = vid._pendingSeekTarget;
                        vid._pendingSeekTarget = null;
                        const fpsVal = TIMELINE_STATE?.fps || 24;
                        if (Math.abs(vid.currentTime - target) > (0.5 / fpsVal)) {
                            vid.currentTime = Math.max(0, target);
                        }
                    }
                });
                vid.addEventListener("loadedmetadata", () => {
                    const target = vid._pendingSeekTarget !== null && vid._pendingSeekTarget !== undefined
                        ? vid._pendingSeekTarget
                        : timeToSeek;
                    vid.currentTime = Math.max(0, target);
                });
            }

            if (vid.readyState >= 1) {
                if (!vid.seeking) {
                    if (Math.abs(vid.currentTime - timeToSeek) > (0.5 / fps)) {
                        vid.currentTime = timeToSeek;
                    }
                }
            }
            vid.style.display = "block";
        };

        // 1. Configura Outgoing (Esquerda)
        const outTc = overlay.querySelector("#nle-2up-outgoing-tc");
        const outVid = overlay.querySelector("#nle-2up-outgoing-vid");
        const outImg = overlay.querySelector("#nle-2up-outgoing-img");
        const outEmpty = overlay.querySelector("#nle-2up-outgoing-empty");

        if (outgoingClip) {
            if (outTc) outTc.textContent = formatTimecode(outgoingTime, fps);
            if (outEmpty) outEmpty.style.display = "none";

            if (outgoingClip.type === "photo") {
                const photo = (STATE.allPhotos || []).find(p => String(p.id) === String(outgoingClip.photo_id));
                const src = photo ? ((photo.proxy_path && (photo.proxy_path.startsWith('/') || photo.proxy_path.startsWith('http'))) ? photo.proxy_path : `/api/photo/${photo.id}/file`) : "";
                if (outImg) {
                    outImg.src = src;
                    outImg.style.display = "block";
                }
                if (outVid) outVid.style.display = "none";
            } else {
                const src = this._videoSrcForCut(outgoingClip);
                if (outImg) outImg.style.display = "none";
                updateVideoElement(outVid, src, outgoingTime);
            }
        } else {
            if (outTc) outTc.textContent = "--:--:--:--";
            if (outVid) outVid.style.display = "none";
            if (outImg) outImg.style.display = "none";
            if (outEmpty) outEmpty.style.display = "block";
        }

        // 2. Configura Incoming (Direita)
        const inTc = overlay.querySelector("#nle-2up-incoming-tc");
        const inVid = overlay.querySelector("#nle-2up-incoming-vid");
        const inImg = overlay.querySelector("#nle-2up-incoming-img");
        const inEmpty = overlay.querySelector("#nle-2up-incoming-empty");

        if (incomingClip) {
            if (inTc) inTc.textContent = formatTimecode(incomingTime, fps);
            if (inEmpty) inEmpty.style.display = "none";

            if (incomingClip.type === "photo") {
                const photo = (STATE.allPhotos || []).find(p => String(p.id) === String(incomingClip.photo_id));
                const src = photo ? ((photo.proxy_path && (photo.proxy_path.startsWith('/') || photo.proxy_path.startsWith('http'))) ? photo.proxy_path : `/api/photo/${photo.id}/file`) : "";
                if (inImg) {
                    inImg.src = src;
                    inImg.style.display = "block";
                }
                if (inVid) inVid.style.display = "none";
            } else {
                const src = this._videoSrcForCut(incomingClip);
                if (inImg) inImg.style.display = "none";
                updateVideoElement(inVid, src, incomingTime);
            }
        } else {
            if (inTc) inTc.textContent = "--:--:--:--";
            if (inVid) inVid.style.display = "none";
            if (inImg) inImg.style.display = "none";
            if (inEmpty) inEmpty.style.display = "block";
        }
    }

    /**
     * Oculta o monitor 2-Up e pausa os vídeos do overlay para liberar decoder.
     */
    hide2UpPreview() {
        const overlay = document.getElementById("nle-2up-overlay");
        if (overlay) {
            overlay.classList.remove("active");
            overlay.style.display = "none";
            const vids = overlay.querySelectorAll("video");
            vids.forEach(v => {
                try { v.pause(); } catch (_) {}
            });
        }
    }
}

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * 3. WRAPPER COMPATÍVEL - VIDEO PLAYER (EXPOSTO PARA MAIN.JS)
 * ─────────────────────────────────────────────────────────────────────────────
 */
export class VideoPlayer {
    constructor() {
        this.sourcePlayer = new SourcePlayer();
        this.programPlayer = new ProgramPlayer();
        window.sourcePlayer = this.sourcePlayer;
        window.PLAYER_CONTROLLER = this;
        window.openCreateSubclipModal = () => this.createSubclip();
        this.isKeyKDown = false;
        this._kActionTaken = null;
        this._kJogUsed = false;
        this._kDownTime = 0;

        // Sessão de navegação cíclica de ocorrências do Reverse Match Frame
        this._reverseMatchSession = null;
        this._isShiftKeyDown = false;
        this._reverseMatchHudTimer = null;

        // Estado para atalhos de seta com Shift (Acelerado/JKL) e Ctrl (Câmera Lenta)
        this._arrowHoldState = null;

        // Escuta atalhos globais de teclado redirecionando para o player focado
        document.addEventListener("keydown", (e) => this.handleGlobalKeyboard(e));
        document.addEventListener("keyup", (e) => this.handleGlobalKeyUp(e));
        window.addEventListener("blur", () => {
            this.isKeyKDown = false;
            this._kActionTaken = null;
            this._kJogUsed = false;
            this._isShiftKeyDown = false;
            this.hideReverseMatchHUD();
            if (this._arrowHoldState) {
                if (this._arrowHoldState.isHolding) {
                    const activePlayer = window.activeFocusedPlayer === "source" ? this.sourcePlayer : this.programPlayer;
                    if (activePlayer && typeof activePlayer.shuttleStop === "function") {
                        activePlayer.shuttleStop();
                    }
                }
                this._arrowHoldState = null;
            }
        });

        window.player = this;
        if (typeof window !== "undefined") {
            window.matchFrameFromTimeline = () => this.matchFrameFromTimeline();
            window.reverseMatchFrameFromSource = (dir = 1) => this.reverseMatchFrameFromSource(dir);
        }
    }

    stepFrame(delta) {
        const fps = TIMELINE_STATE?.fps || 24;
        if (window.activeFocusedPlayer === "source") {
            const vid = this.sourcePlayer.el("source-video");
            if (vid) {
                this.sourcePlayer.stopReverse();
                this.sourcePlayer.seek(vid.currentTime + (delta / fps));
            }
        } else {
            this.programPlayer.pause();
            const maxDur = this.programPlayer.getDurationFrames();
            const newFrame = delta > 0
                ? Math.min(maxDur, TIMELINE_STATE.playheadFrame + delta)
                : Math.max(0, TIMELINE_STATE.playheadFrame + delta);
            TIMELINE_STATE.setPlayheadFrame(newFrame);
        }
    }

    _isTimelineOrProgramHovered() {
        const timelinePanel = document.getElementById("timeline-panel") || document.querySelector(".timeline-canvas-container");
        const timelineHeader = document.getElementById("timeline-header-bar");
        const programPanel = document.getElementById("program-player-panel");
        const doc = document;
        return Boolean(
            (timelinePanel && timelinePanel.matches(":hover")) ||
            (timelineHeader && timelineHeader.matches(":hover")) ||
            (programPanel && programPanel.matches(":hover")) ||
            (doc.activeElement && (doc.activeElement.id === "timeline-canvas" || timelinePanel?.contains(doc.activeElement) || programPanel?.contains(doc.activeElement)))
        );
    }

    // Atalhos de teclado compartilhados
    handleGlobalKeyboard(e) {
        const speedModal = document.getElementById("clip-speed-modal");
        const isSpeedDialogOpen = speedModal && speedModal.style.display !== "none";

        // Se a janela flutuante de velocidade estiver aberta e a Barra de Espaço for acionada:
        // Dá play/pause na agulha da timeline (Program Player) e remove o foco de inputs/botões do modal
        if (isSpeedDialogOpen && (e.code === "Space" || e.key === " " || e.keyCode === 32)) {
            e.preventDefault();
            e.stopPropagation();
            if (document.activeElement && typeof document.activeElement.blur === "function") {
                try { document.activeElement.blur(); } catch (_) {}
            }
            window.activeFocusedPlayer = "program";
            const canvas = document.getElementById("timeline-canvas");
            if (canvas && typeof canvas.focus === "function") {
                try { canvas.focus(); } catch (_) {}
            }
            if (this.programPlayer && typeof this.programPlayer.togglePlay === "function") {
                this.programPlayer.togglePlay();
            }
            return;
        }

        const activeEl = document.activeElement;
        const activeTag = activeEl?.tagName?.toLowerCase();
        const isTextInput = (activeTag === "input" && activeEl.type !== "range") ||
                            activeTag === "textarea" ||
                            activeTag === "select" ||
                            activeEl?.isContentEditable;
        if (isTextInput) return;
        if (activeTag === "input" && activeEl.type === "range") {
            try { activeEl.blur(); } catch (_) {}
        }
        if (activeTag === "button") {
            try { activeEl.blur(); } catch (_) {}
        }

        // Se houver qualquer modal aberto, ignora atalhos globais do player principal
        if (window.isAnyModalOpen && window.isAnyModalOpen()) {
            return;
        }

        // Se K estiver pressionado e outra tecla for acionada, anula o play ao soltar K
        if (this.isKeyKDown && e.code !== "KeyK") {
            this._kJogUsed = true;
        }


        const activePlayer = window.activeFocusedPlayer === "source" ? this.sourcePlayer : this.programPlayer;

        // Intercepta Shift + Setas (Acelerado / JKL) e Ctrl + Setas (Câmera Lenta)
        const isArrowLeft = (e.code === "ArrowLeft" || e.key === "ArrowLeft");
        const isArrowRight = (e.code === "ArrowRight" || e.key === "ArrowRight");
        if (isArrowLeft || isArrowRight) {
            const hasShift = !!e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
            const hasCtrl = !!(e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey;

            if (hasShift) {
                e.preventDefault();
                e.stopPropagation();

                if (!e.repeat) {
                    this._arrowHoldState = {
                        code: e.code || e.key,
                        modifier: "shift",
                        direction: isArrowRight ? 1 : -1,
                        downTime: performance.now(),
                        isHolding: false
                    };
                    if (isArrowRight) {
                        activePlayer.shuttleFastForward();
                    } else {
                        activePlayer.shuttleFastReverse();
                    }
                } else {
                    if (this._arrowHoldState) {
                        this._arrowHoldState.isHolding = true;
                    }
                }
                return;
            }

            if (hasCtrl) {
                e.preventDefault();
                e.stopPropagation();

                if (!e.repeat) {
                    this._arrowHoldState = {
                        code: e.code || e.key,
                        modifier: "ctrl",
                        direction: isArrowRight ? 1 : -1,
                        downTime: performance.now(),
                        isHolding: false
                    };
                    if (isArrowRight) {
                        activePlayer.shuttleSlowForward();
                    } else {
                        activePlayer.shuttleSlowReverse();
                    }
                } else {
                    if (this._arrowHoldState) {
                        this._arrowHoldState.isHolding = true;
                    }
                }
                return;
            }
        }

        // Ir para Timecode / Navegação Numérica (Ctrl+G / Ctrl+P)
        if (KEYMAP_SERVICE.matches(e, "navigation.goto_timecode")) {
            e.preventDefault();
            const sourcePanel = document.getElementById("source-player-panel");
            const isSourceHover = sourcePanel && (sourcePanel.matches(":hover") || sourcePanel.contains(document.activeElement));
            const isSourceActive = window.activeFocusedPlayer === "source" && !this._isTimelineOrProgramHovered();

            if (isSourceHover || isSourceActive) {
                this.sourcePlayer.activateTimecodeInput();
            } else {
                this.programPlayer.activateTimecodeInput("timeline");
            }
            return;
        }

        // Shuttle Parar / Play-Pause (K)
        if (KEYMAP_SERVICE.matches(e, "playback.shuttle_stop")) {
            e.preventDefault();
            if (e.repeat) return;

            this.isKeyKDown = true;
            this._kJogUsed = false;
            this._kDownTime = performance.now();

            if (activePlayer && activePlayer.isPlaying) {
                this._kActionTaken = "paused";
                activePlayer.shuttleStop();
            } else {
                this._kActionTaken = "pending_play";
            }
            return;
        } 
        
        // Intercepta Alt+Espaço para bloquear abertura do menu do Windows e redirecionar para Play In-Out
        if (e.altKey && !e.ctrlKey && !e.shiftKey && (e.code === "Space" || e.key === " " || e.key === "Spacebar")) {
            e.preventDefault();
            this.programPlayer.playInOut();
            return;
        }

        // Renderizar In para Out (Cache NLE) - Tecla Enter
        if (KEYMAP_SERVICE.matches(e, "timeline.render_in_to_out") || (e.key === "Enter" && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey)) {
            e.preventDefault();
            if (typeof RENDER_CACHE_MANAGER !== "undefined" && RENDER_CACHE_MANAGER) {
                RENDER_CACHE_MANAGER.renderInOut();
            }
            return;
        }

        // Cancelar pré-renderização em andamento (Escape)
        if (e.key === "Escape" && typeof RENDER_CACHE_MANAGER !== "undefined" && RENDER_CACHE_MANAGER && RENDER_CACHE_MANAGER._isRendering) {
            e.preventDefault();
            RENDER_CACHE_MANAGER.cancelRender();
            return;
        }

        // Play / Pause (Espaço)
        if (KEYMAP_SERVICE.matches(e, "playback.play_pause")) {
            e.preventDefault();
            if (isSpeedDialogOpen) {
                window.activeFocusedPlayer = "program";
                this.programPlayer.togglePlay();
                return;
            }
            activePlayer.togglePlay();
            return;
        }

        // Jog Avançar 1 frame (K + L) ou Shuttle Avanço (L)
        if (this.isKeyKDown && KEYMAP_SERVICE.matches(e, "playback.jog_next_frame", { isHoldingKey: "KeyK" })) {
            e.preventDefault();
            this._kJogUsed = true;
            this.stepFrame(1);
            return;
        } else if (KEYMAP_SERVICE.matches(e, "playback.shuttle_forward")) {
            e.preventDefault();
            if (this.isKeyKDown) {
                this._kJogUsed = true;
                this.stepFrame(1);
            } else {
                activePlayer.shuttleForward();
            }
            return;
        }

        // Jog Recuar 1 frame (K + J) ou Shuttle Reverso (J)
        if (this.isKeyKDown && KEYMAP_SERVICE.matches(e, "playback.jog_prev_frame", { isHoldingKey: "KeyK" })) {
            e.preventDefault();
            this._kJogUsed = true;
            this.stepFrame(-1);
            return;
        } else if (KEYMAP_SERVICE.matches(e, "playback.shuttle_reverse")) {
            e.preventDefault();
            if (this.isKeyKDown) {
                this._kJogUsed = true;
                this.stepFrame(-1);
            } else {
                activePlayer.shuttleReverse();
            }
            return;
        }

        // Marcar Ponto IN
        if (KEYMAP_SERVICE.matches(e, "playback.mark_in")) {
            e.preventDefault();
            if (window.activeFocusedPlayer === "source") {
                this.sourcePlayer.markIn();
            } else {
                TIMELINE_STATE.setInPoint();
            }
            return;
        } 

        // Marcar Ponto OUT
        if (KEYMAP_SERVICE.matches(e, "playback.mark_out")) {
            e.preventDefault();
            if (window.activeFocusedPlayer === "source") {
                this.sourcePlayer.markOut();
            } else {
                TIMELINE_STATE.setOutPoint();
            }
            return;
        } 

        // Limpar Ponto IN
        if (KEYMAP_SERVICE.matches(e, "playback.clear_in")) {
            e.preventDefault();
            if (window.activeFocusedPlayer === "source") {
                STATE.markerIn = null;
                this.sourcePlayer.updateMarkersUI();
            } else {
                TIMELINE_STATE.clearInPoint();
            }
            return;
        }

        // Limpar Ponto OUT
        if (KEYMAP_SERVICE.matches(e, "playback.clear_out")) {
            e.preventDefault();
            if (window.activeFocusedPlayer === "source") {
                STATE.markerOut = null;
                this.sourcePlayer.updateMarkersUI();
            } else {
                TIMELINE_STATE.clearOutPoint();
            }
            return;
        }

        // Limpar Pontos IN e OUT
        if (KEYMAP_SERVICE.matches(e, "playback.clear_in_out")) {
            e.preventDefault();
            if (window.activeFocusedPlayer === "source") {
                STATE.markerIn = null;
                STATE.markerOut = null;
                this.sourcePlayer.updateMarkersUI();
            } else {
                TIMELINE_STATE.clearInOut();
            }
            return;
        }

        // Alternar Momento Crucial
        if (KEYMAP_SERVICE.matches(e, "markers.toggle_crucial")) {
            e.preventDefault();
            this.sourcePlayer.toggleCrucialMomentAtCurrentTime();
            return;
        }

        // Marcar Clipe (X)
        if (KEYMAP_SERVICE.matches(e, "playback.mark_clip")) {
            e.preventDefault();
            TIMELINE_STATE.markClip();
            return;
        }

        // Ir para o Ponto IN
        if (KEYMAP_SERVICE.matches(e, "playback.goto_in")) {
            e.preventDefault();
            if (window.activeFocusedPlayer === "source") {
                const inPoint = STATE.markerIn;
                if (inPoint !== null) this.sourcePlayer.seek(inPoint);
                else this.sourcePlayer.seek(0);
            } else {
                this.programPlayer.pause();
                TIMELINE_STATE.seekToIn();
            }
            return;
        }

        // Ir para o Ponto OUT
        if (KEYMAP_SERVICE.matches(e, "playback.goto_out")) {
            e.preventDefault();
            if (window.activeFocusedPlayer === "source") {
                const vid = this.sourcePlayer.el("source-video");
                const outPoint = STATE.markerOut;
                if (outPoint !== null) this.sourcePlayer.seek(outPoint);
                else if (vid && vid.duration) this.sourcePlayer.seek(vid.duration);
            } else {
                this.programPlayer.pause();
                TIMELINE_STATE.seekToOut();
            }
            return;
        }

        // Tocar de IN até OUT
        if (KEYMAP_SERVICE.matches(e, "playback.play_in_to_out")) {
            e.preventDefault();
            this.programPlayer.playInOut();
            return;
        }

        // Alternar Loop IN-OUT
        if (KEYMAP_SERVICE.matches(e, "playback.toggle_loop")) {
            e.preventDefault();
            TIMELINE_STATE.toggleLoop();
            return;
        }

        // Alternar Margens de Segurança & Guias no Player (Ctrl+Shift+G)
        if (KEYMAP_SERVICE.matches(e, "timeline.toggle_safe_margins")) {
            e.preventDefault();
            const next = TIMELINE_STATE.toggleSafeMargins();
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                const aspect = TIMELINE_STATE.safeMarginsConfig?.aspectMask || "none";
                const maskInfo = aspect !== "none" ? ` · Máscara ${aspect}` : "";
                window.showToast(
                    next
                        ? `Margens de Segurança: Ativadas (90% / 80%${maskInfo})`
                        : "Margens de Segurança: Ocultas",
                    "info"
                );
            }
            return;
        }

        // Alternar Ciclicamente Máscara de Proporção no Player (Ctrl+Alt+G)
        if (KEYMAP_SERVICE.matches(e, "timeline.cycle_aspect_mask")) {
            e.preventDefault();
            const res = TIMELINE_STATE.cycleSafeMarginsAspectMask();
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                const maskKey = res?.config?.aspectMask || "none";
                const preset = SAFE_MARGINS_ASPECT_PRESETS[maskKey] || SAFE_MARGINS_ASPECT_PRESETS.none;
                window.showToast(`Máscara de Proporção: ${preset.label}`, "info");
            }
            return;
        }

        // Lift no Intervalo IN-OUT
        if (KEYMAP_SERVICE.matches(e, "edit.lift_in_out")) {
            e.preventDefault();
            const ok = TIMELINE_STATE.liftRange();
            if (ok && typeof window.showToast === "function") {
                window.showToast("Lift executado no intervalo IN-OUT", "info");
            }
            return;
        }

        // Extract no Intervalo IN-OUT
        if (KEYMAP_SERVICE.matches(e, "edit.extract_in_out")) {
            e.preventDefault();
            const ok = TIMELINE_STATE.extractRange();
            if (ok && typeof window.showToast === "function") {
                window.showToast("Extract executado no intervalo IN-OUT", "info");
            }
            return;
        }

        // Alternar Camada de Detecção Facial no Source Player (Ctrl+Alt+B)
        if (KEYMAP_SERVICE.matches(e, "ai.toggle_source_face_overlay")) {
            e.preventDefault();
            if (this.sourcePlayer) {
                this.sourcePlayer.toggleFaceOverlay();
            }
            return;
        }

        // Alternar Canais da Fonte na Inserção (AV, V, A) (Ctrl+Alt+A)
        if (KEYMAP_SERVICE.matches(e, "edit.toggle_source_audio")) {
            e.preventDefault();
            const newMode = STATE.cycleSourceStreamMode();
            if (typeof window.showToast === "function") {
                const labels = {
                    av: "Canais na inserção: ÁUDIO + VÍDEO (AV)",
                    v: "Canais na inserção: SOMENTE VÍDEO (V)",
                    a: "Canais na inserção: SOMENTE ÁUDIO (A)"
                };
                window.showToast(labels[newMode] || `Modo: ${newMode.toUpperCase()}`, "info");
            }
            return;
        }

        // Inserção Ripple na Agulha (,)
        if (KEYMAP_SERVICE.matches(e, "edit.insert")) {
            e.preventDefault();
            this.sourcePlayer.insertAtPlayhead();
            return;
        }

        // Sobrescrita na Agulha (.)
        if (KEYMAP_SERVICE.matches(e, "edit.overwrite")) {
            e.preventDefault();
            this.sourcePlayer.overwriteAtPlayhead();
            return;
        }

        // Criar Subclipe Virtual a partir de [IN-OUT] (Ctrl+U)
        if (KEYMAP_SERVICE.matches(e, "edit.create_subclip")) {
            e.preventDefault();
            this.sourcePlayer.openCreateSubclipModal();
            return;
        }

        // Localizar Quadro Original na Fonte / Match Frame (Alt+F / F / Shift+F)
        if (KEYMAP_SERVICE.matches(e, "edit.match_frame")) {
            e.preventDefault();
            this.matchFrameFromTimeline();
            return;
        }

        if (e.key === "Shift") {
            this._isShiftKeyDown = true;
        }

        // Localizar Quadro na Timeline / Reverse Match Frame (Shift+F / Alt+F)
        if (KEYMAP_SERVICE.matches(e, "edit.reverse_match_frame")) {
            e.preventDefault();
            this.reverseMatchFrameFromSource(1);
            return;
        }

        // Substituição de Clipe na Timeline / Replace Edit (Ctrl+Shift+R)
        if (KEYMAP_SERVICE.matches(e, "edit.replace_clip")) {
            e.preventDefault();
            this.replaceClipFromSource();
            return;
        }

        // Congelar Quadro / Freeze Frame (Ctrl+Shift+F)
        if (KEYMAP_SERVICE.matches(e, "edit.freeze_frame")) {
            e.preventDefault();
            this.freezeFrameAtPlayhead();
            return;
        }

        // Velocidade / Duração do Clipe / Clip Speed / Duration (Ctrl+R)
        if (KEYMAP_SERVICE.matches(e, "edit.clip_speed")) {
            e.preventDefault();
            this.openClipSpeedDialog();
            return;
        }

        // Preencher Espaço na Trilha / Fit to Gap (Ctrl+Alt+R)
        if (KEYMAP_SERVICE.matches(e, "edit.fit_to_gap")) {
            e.preventDefault();
            if (typeof TIMELINE_STATE.fillTrackGap === "function") {
                TIMELINE_STATE.fillTrackGap(null, "auto");
            }
            return;
        }

        // Inserir na Timeline (Append)
        if (KEYMAP_SERVICE.matches(e, "playback.append_timeline")) {
            if (window.activeFocusedPlayer === "source") {
                this.sourcePlayer.appendToTimeline();
                e.preventDefault();
                return;
            }
        } 

        // 1 frame para trás (quando nenhum clipe selecionado)
        if (KEYMAP_SERVICE.matches(e, "playback.step_prev")) {
            if (window.activeFocusedPlayer === "source") {
                e.preventDefault();
                const vid = this.sourcePlayer.el("source-video");
                if (vid) this.sourcePlayer.seek(vid.currentTime - (1 / (TIMELINE_STATE?.fps || 24)));
                return;
            } else if (!TIMELINE_STATE.selectedClipId && (!TIMELINE_STATE.selectedClipIds || TIMELINE_STATE.selectedClipIds.size <= 1)) {
                e.preventDefault();
                this.stepFrame(-1);
                return;
            }
        } 

        // 1 frame para frente (quando nenhum clipe selecionado)
        if (KEYMAP_SERVICE.matches(e, "playback.step_next")) {
            if (window.activeFocusedPlayer === "source") {
                e.preventDefault();
                const vid = this.sourcePlayer.el("source-video");
                if (vid) this.sourcePlayer.seek(vid.currentTime + (1 / (TIMELINE_STATE?.fps || 24)));
                return;
            } else if (!TIMELINE_STATE.selectedClipId && (!TIMELINE_STATE.selectedClipIds || TIMELINE_STATE.selectedClipIds.size <= 1)) {
                e.preventDefault();
                this.stepFrame(1);
                return;
            }
        }

        // Ponto de Corte Anterior / Início
        if (KEYMAP_SERVICE.matches(e, "playback.prev_edit_point")) {
            e.preventDefault();
            if (window.activeFocusedPlayer === "source") {
                const vid = this.sourcePlayer.el("source-video");
                if (vid) {
                    const inPoint = STATE.markerIn;
                    if (inPoint !== null && vid.currentTime > inPoint + 0.05) {
                        this.sourcePlayer.seek(inPoint);
                    } else {
                        this.sourcePlayer.seek(0);
                    }
                }
            } else {
                this.programPlayer.pause();
                const targetFrame = TIMELINE_STATE.moveToPrevEditPoint();
                if (window.timelineInteraction && typeof window.timelineInteraction.ensureFrameVisible === "function") {
                    window.timelineInteraction.ensureFrameVisible(targetFrame);
                }
            }
            return;
        }

        // Ponto de Corte Seguinte / Fim
        if (KEYMAP_SERVICE.matches(e, "playback.next_edit_point")) {
            e.preventDefault();
            if (window.activeFocusedPlayer === "source") {
                const vid = this.sourcePlayer.el("source-video");
                if (vid) {
                    const outPoint = STATE.markerOut;
                    if (outPoint !== null && vid.currentTime < outPoint - 0.05) {
                        this.sourcePlayer.seek(outPoint);
                    } else if (vid.duration) {
                        this.sourcePlayer.seek(vid.duration);
                    }
                }
            } else {
                this.programPlayer.pause();
                const targetFrame = TIMELINE_STATE.moveToNextEditPoint();
                if (window.timelineInteraction && typeof window.timelineInteraction.ensureFrameVisible === "function") {
                    window.timelineInteraction.ensureFrameVisible(targetFrame);
                }
            }
            return;
        }
    }

    handleGlobalKeyUp(e) {
        if (e.key === "Shift" || !e.shiftKey) {
            this._isShiftKeyDown = false;
            this.hideReverseMatchHUD();
        }

        const activePlayer = window.activeFocusedPlayer === "source" ? this.sourcePlayer : this.programPlayer;

        // Liberação de tecla de seta com modificador (Shift/Ctrl)
        const isArrow = (e.code === "ArrowLeft" || e.code === "ArrowRight" || e.key === "ArrowLeft" || e.key === "ArrowRight");
        if (isArrow && this._arrowHoldState && (this._arrowHoldState.code === e.code || this._arrowHoldState.code === e.key)) {
            const elapsed = performance.now() - (this._arrowHoldState.downTime || 0);
            const modifier = this._arrowHoldState.modifier;
            const wasHolding = this._arrowHoldState.isHolding || elapsed >= 250;
            this._arrowHoldState = null;

            if (modifier === "ctrl") {
                // Ctrl + Seta câmera lenta: ao soltar a tecla, pausa imediatamente
                activePlayer.shuttleStop();
                e.preventDefault();
                return;
            } else if (modifier === "shift") {
                // Shift + Seta acelerado: se segurou (>250ms), pausa; se foi toque rápido (<250ms), mantém tocando (igual JKL)
                if (wasHolding) {
                    activePlayer.shuttleStop();
                    e.preventDefault();
                    return;
                }
            }
        }

        // Se soltou Shift ou Ctrl enquanto segurava a seta, encerra o hold
        if ((e.key === "Shift" || e.key === "Control" || e.key === "Meta") && this._arrowHoldState) {
            if (this._arrowHoldState.isHolding) {
                activePlayer.shuttleStop();
            }
            this._arrowHoldState = null;
        }

        if (e.code === "KeyK") {
            const wasPendingPlay = (this._kActionTaken === "pending_play") && !this._kJogUsed;
            const elapsed = performance.now() - (this._kDownTime || 0);
            const isTap = elapsed < 500;

            this.isKeyKDown = false;
            this._kActionTaken = null;
            this._kJogUsed = false;

            if (wasPendingPlay && isTap) {
                const activePlayer = window.activeFocusedPlayer === "source" ? this.sourcePlayer : this.programPlayer;
                if (activePlayer && !activePlayer.isPlaying) {
                    if (typeof activePlayer.shuttlePlay === "function") {
                        activePlayer.shuttlePlay();
                    } else if (typeof activePlayer.togglePlay === "function") {
                        activePlayer.togglePlay();
                    }
                }
            }
        }
    }

    // Métodos delegados para manter compatibilidade com a Biblioteca/ASR
    loadVideo(video) {
        this.sourcePlayer.loadVideo(video);
    }

    loadPhoto(photo) {
        this.sourcePlayer.loadPhoto(photo);
    }

    show2UpPreview(outgoingClip, outgoingTime, incomingClip, incomingTime, labels = null) {
        if (this.programPlayer) {
            this.programPlayer.show2UpPreview(outgoingClip, outgoingTime, incomingClip, incomingTime, labels);
        }
    }

    hide2UpPreview() {
        if (this.programPlayer) {
            this.programPlayer.hide2UpPreview();
        }
    }

    /**
     * Substituição de Clipe na Timeline (Replace Edit — Ctrl+Shift+R / Task 9):
     * Troca a mídia do clipe selecionado (ou sob a agulha na pista ativa) pela mídia
     * ativa do Source Player, preservando duração exata, efeitos (Ken Burns), cor e velocidade.
     * Atravessa o barramento global (STATE / TIMELINE_STATE) — funciona também em popouts.
     */
    replaceClipFromSource() {
        if (typeof TIMELINE_STATE === "undefined" || typeof TIMELINE_STATE.replaceClip !== "function") return null;

        const sourceData = this.sourcePlayer.getSourceClipData();
        if (!sourceData) return null;

        const cuts = STATE.activeTimelineCuts || [];
        let target = null;

        // 1. Clipe selecionado na timeline
        if (TIMELINE_STATE.selectedClipId) {
            target = cuts.find(c => c.id === TIMELINE_STATE.selectedClipId) || null;
        }

        // 2. Fallback: clipe sob a agulha (pista ativa → V1 → pistas destravadas)
        if (!target && typeof TIMELINE_STATE.getClipAtPlayhead === "function") {
            target = TIMELINE_STATE.getClipAtPlayhead();
        }

        if (!target) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Selecione um clipe na timeline (ou posicione a agulha sobre ele) para substituir.", "warning");
            }
            return null;
        }

        const result = TIMELINE_STATE.replaceClip(target.id, sourceData.id, "in", {
            mediaType: sourceData.type,
            sourceInSec: sourceData.inSec,
            sourceOutSec: sourceData.outSec
        });

        if (!result || !result.success) {
            const messages = {
                track_locked: "Pista travada: destrave o cadeado para substituir o clipe.",
                invalid_target: "Substituição disponível apenas para clipes de vídeo ou foto.",
                media_not_found: "Mídia não encontrada na biblioteca.",
                target_not_found: "Clipe alvo não encontrado na timeline."
            };
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast(messages[result && result.reason] || "Não foi possível substituir o clipe.", "warning");
            }
            return result;
        }

        if (typeof window !== "undefined" && window.TIMELINE_INTERACTION) {
            if (window.TIMELINE_INTERACTION.renderer) window.TIMELINE_INTERACTION.renderer.requestRedraw();
            if (typeof window.TIMELINE_INTERACTION.refreshClipInspector === "function") {
                window.TIMELINE_INTERACTION.refreshClipInspector();
            }
        }

        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            let msg = "Clipe substituído preservando duração, efeitos e cor.";
            if (result.durationAdjusted) msg += " Mídia mais curta: duração ajustada.";
            if (result.removedPartnerId) msg += " Áudio vinculado removido (foto sem faixa de áudio).";
            window.showToast(msg, "success");
        }
        return result;
    }

    /**
     * Congelar Quadro (Freeze Frame — Ctrl+Shift+F):
     * Captura o quadro exato da mídia sob a agulha na timeline ativa
     * e insere um clipe estático (still) com duração configurável (padrão 3s).
     */
    freezeFrameAtPlayhead(durationSec = 3.0, mode = "ripple") {
        if (typeof TIMELINE_STATE === "undefined" || typeof TIMELINE_STATE.createFreezeFrameCut !== "function") return null;

        const playhead = TIMELINE_STATE.playheadFrame;
        const result = TIMELINE_STATE.createFreezeFrameCut(null, playhead, durationSec, mode);

        if (!result) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Posicione a agulha sobre um clipe na timeline para congelar o quadro.", "warning");
            }
            return null;
        }

        if (typeof window !== "undefined" && window.TIMELINE_INTERACTION) {
            if (window.TIMELINE_INTERACTION.renderer) window.TIMELINE_INTERACTION.renderer.requestRedraw();
            if (typeof window.TIMELINE_INTERACTION.refreshClipInspector === "function") {
                window.TIMELINE_INTERACTION.refreshClipInspector();
            }
        }

        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            const durText = durationSec ? `${Number(durationSec).toFixed(1)}s` : "3.0s";
            window.showToast(`❄ Quadro congelado inserido (${durText})`, "info");
        }

        this.syncVideoToPlayhead();
        return result;
    }

    /**
     * Abre a caixa de diálogo de Velocidade e Duração do Clipe selecionado ou sob a agulha.
     */
    openClipSpeedDialog(clipId = null) {
        if (typeof window !== "undefined" && typeof window.openClipSpeedDialog === "function") {
            return window.openClipSpeedDialog(clipId);
        }
        return null;
    }

    /**
     * Match Frame: Localiza o clipe sob a agulha na timeline ativa
     * e carrega o quadro correspondente no monitor Source com os marcadores [IN-OUT] projetados.
     */
    matchFrameFromTimeline() {
        if (typeof TIMELINE_STATE === "undefined") return null;

        const fps = TIMELINE_STATE.fps || 24;
        const playhead = TIMELINE_STATE.playheadFrame !== undefined ? TIMELINE_STATE.playheadFrame : 0;
        const cuts = STATE.activeTimelineCuts || [];

        const coversPlayhead = (c) => {
            const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
            const inF = c.inFrame !== undefined ? c.inFrame : Math.round((c.in || 0) * fps);
            const outF = c.outFrame !== undefined ? c.outFrame : Math.round((c.out || 0) * fps);
            const dur = Math.max(1, outF - inF);
            const end = start + dur;
            return playhead >= start && playhead < end;
        };

        let targetClip = null;

        // 1. Respeita a pista selecionada / focada se contiver clipe sob o playhead
        if (TIMELINE_STATE.selectedTrack) {
            targetClip = cuts.find(c => c.track === TIMELINE_STATE.selectedTrack && coversPlayhead(c));
        }

        // 2. Se não houver clipe na pista selecionada, busca na pista de vídeo superior com mídia sob o playhead
        if (!targetClip) {
            const videoTracks = typeof TIMELINE_STATE.getVideoTracks === "function" 
                ? TIMELINE_STATE.getVideoTracks() 
                : (TIMELINE_STATE.tracks || []).filter(t => t.kind === "video");
            for (const track of videoTracks) {
                const c = cuts.find(cut => cut.track === track.id && coversPlayhead(cut));
                if (c) {
                    targetClip = c;
                    break;
                }
            }
        }

        // 3. Fallback: qualquer pista (incluindo áudio A1/A2) com clipe sob o playhead
        if (!targetClip) {
            targetClip = cuts.find(c => coversPlayhead(c));
        }

        // 4. Nenhum clipe sob a agulha (gap vazio)
        if (!targetClip) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Nenhum clipe sob a agulha na timeline.", "info");
            }
            return null;
        }

        // 5. Localiza a mídia bruta correspondente em STATE.allVideos ou STATE.allPhotos
        const isVideo = targetClip.type === "video" || !!targetClip.video_id;
        const mediaId = targetClip.video_id || targetClip.photo_id;

        let mediaObj = null;
        const mediaType = isVideo ? "video" : "photo";

        if (isVideo) {
            mediaObj = (STATE.allVideos || []).find(v => String(v.id) === String(mediaId)) ||
                       (STATE.activeVideo && String(STATE.activeVideo.id) === String(mediaId) ? STATE.activeVideo : null);
        } else {
            mediaObj = (STATE.allPhotos || []).find(p => String(p.id) === String(mediaId)) ||
                       (STATE.activePhoto && String(STATE.activePhoto.id) === String(mediaId) ? STATE.activePhoto : null);
        }

        if (!mediaObj) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Arquivo de mídia não encontrado na biblioteca.", "warning");
            }
            return null;
        }

        // 6. Carrega a mídia no Source Player
        if (mediaType === "video") {
            STATE.activeVideo = mediaObj;
            STATE.activePhoto = null;
            if (this.sourcePlayer && typeof this.sourcePlayer.loadVideo === "function") {
                this.sourcePlayer.loadVideo(mediaObj);
            }
        } else {
            STATE.activePhoto = mediaObj;
            STATE.activeVideo = null;
            if (this.sourcePlayer && typeof this.sourcePlayer.loadPhoto === "function") {
                this.sourcePlayer.loadPhoto(mediaObj);
            }
        }

        // 7. Cálculo matemático do quadro correspondente na fonte:
        // sourceTime = (inFrame + (playheadFrame - timelineStartFrame)) / fps
        const clipStartFrame = targetClip.timelineStartFrame !== undefined 
            ? targetClip.timelineStartFrame 
            : Math.round((targetClip.timeline_start || 0) * fps);
        const clipInFrame = targetClip.inFrame !== undefined 
            ? targetClip.inFrame 
            : Math.round((targetClip.in || 0) * fps);
        const clipOutFrame = targetClip.outFrame !== undefined 
            ? targetClip.outFrame 
            : Math.round((targetClip.out || 0) * fps);

        const offsetFrames = Math.max(0, playhead - clipStartFrame);
        const sourceFrame = clipInFrame + offsetFrames;
        const sourceTime = sourceFrame / fps;

        // 8. Projeção dos marcadores originais [IN-OUT] do corte no Source Player
        STATE.markerIn = clipInFrame / fps;
        STATE.markerOut = clipOutFrame / fps;

        if (this.sourcePlayer) {
            const vid = this.sourcePlayer.el("source-video");
            if (vid) {
                if (!vid.duration || isNaN(vid.duration) || vid.readyState < 1) {
                    const onMeta = () => {
                        try { vid.removeEventListener("loadedmetadata", onMeta); } catch (_) {}
                        this.sourcePlayer.seek(sourceTime);
                        this.sourcePlayer.updateMarkersUI();
                    };
                    vid.addEventListener("loadedmetadata", onMeta);
                }
                this.sourcePlayer.seek(sourceTime);
            }
            this.sourcePlayer.updateMarkersUI();
        }

        // 9. Foco visual e operacional no Source Player
        window.activeFocusedPlayer = "source";
        const sourceWrapper = (typeof document !== "undefined") ? document.getElementById("source-video-wrapper") : null;
        if (sourceWrapper && typeof sourceWrapper.focus === "function") {
            sourceWrapper.focus();
        }

        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            window.showToast("Match Frame: Quadro localizado na fonte", "info");
        }

        // Emite evento global para sincronização multi-monitor / janelas popout (Diretriz 6)
        if (typeof STATE !== "undefined" && typeof STATE.emit === "function") {
            STATE.emit("matchFramePerformed", {
                clip: targetClip,
                media: mediaObj,
                mediaType,
                sourceTime,
                sourceFrame,
                inFrame: clipInFrame,
                outFrame: clipOutFrame
            });
        }

        return {
            clip: targetClip,
            media: mediaObj,
            mediaType,
            sourceTime,
            sourceFrame,
            inFrame: clipInFrame,
            outFrame: clipOutFrame
        };
    }

    /**
     * Reverse Match Frame: A partir da mídia e quadro sob o cursor do Source Player,
     * localiza o corte na timeline ativa e salta a agulha para o instante correspondente.
     * Suporta ciclo contínuo (Shift+F repetido ou botões do HUD) entre múltiplas ocorrências.
     */
    reverseMatchFrameFromSource(direction = 1) {
        if (typeof TIMELINE_STATE === "undefined") return null;

        const isVideo = !!STATE.activeVideo;
        const isPhoto = !isVideo && !!STATE.activePhoto;
        const media = STATE.activeVideo || STATE.activePhoto;

        if (!media) {
            this.updateReverseMatchBadge(0);
            this.hideReverseMatchHUD();
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Nenhuma mídia carregada no Source Player.", "warning");
            }
            return null;
        }

        const fps = TIMELINE_STATE.fps || 24;
        let sourceTime = 0;

        if (isVideo) {
            const vid = this.sourcePlayer ? this.sourcePlayer.el("source-video") : null;
            sourceTime = vid ? (vid.currentTime || 0) : 0;
        } else {
            sourceTime = 0;
        }

        const sourceFrame = Math.round(sourceTime * fps);
        const cuts = STATE.activeTimelineCuts || [];
        const mediaId = String(media.id);

        // Clipes que utilizam a mesma mídia
        const candidateCuts = cuts.filter(c => {
            if (isVideo) {
                return String(c.video_id) === mediaId;
            } else {
                return String(c.photo_id) === mediaId;
            }
        });

        // Filtra clipes cujo intervalo [inFrame, outFrame) engloba o sourceFrame
        let matchingCuts = candidateCuts.filter(c => {
            const inF = c.inFrame !== undefined ? c.inFrame : Math.round((c.in || 0) * fps);
            const outF = c.outFrame !== undefined ? c.outFrame : Math.round((c.out || 0) * fps);
            return sourceFrame >= inF && sourceFrame < outF;
        });

        // Deduplica pares A/V vinculados (link_id) ou cortes de áudio duplicados da mesma mídia:
        // Quando a mídia é vídeo, cada clipe montado na timeline deve ser contabilizado apenas UMA vez
        // (priorizando o corte na pista de vídeo e descartando o corte correspondente de áudio).
        if (matchingCuts.length > 1) {
            const isAudioCut = (c) => {
                if (c.isAudio === true || c.type === "audio") return true;
                if (typeof TIMELINE_STATE !== "undefined" && typeof TIMELINE_STATE.trackKindOf === "function") {
                    return TIMELINE_STATE.trackKindOf(c.track) === "audio";
                }
                const trackStr = String(c.trackName || c.track || "").toUpperCase();
                return trackStr.startsWith("A");
            };

            const seenLinks = new Set();
            const deduped = [];

            // 1. Prioriza e adiciona os cortes de vídeo, registrando seus link_ids
            matchingCuts.forEach(c => {
                if (!isAudioCut(c)) {
                    if (c.link_id) seenLinks.add(String(c.link_id));
                    deduped.push(c);
                }
            });

            // 2. Se houver corte de áudio sem par de vídeo, ou se a mídia só existir na timeline como áudio
            matchingCuts.forEach(c => {
                if (isAudioCut(c)) {
                    if (c.link_id && seenLinks.has(String(c.link_id))) {
                        // Descarta o áudio parceiro da tomada de vídeo já catalogada
                        return;
                    }
                    if (deduped.length > 0) {
                        // Já possuímos cortes de vídeo para esta mídia na timeline; não duplica com faixas de áudio
                        return;
                    }
                    if (c.link_id) seenLinks.add(String(c.link_id));
                    deduped.push(c);
                }
            });

            if (deduped.length > 0) {
                matchingCuts = deduped;
            }
        }

        // Se não encontrar corte com o quadro sob a agulha na timeline
        if (matchingCuts.length === 0) {
            this._reverseMatchSession = null;
            this.updateReverseMatchBadge(0);
            this.hideReverseMatchHUD();
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Quadro não localizado na timeline ativa", "info");
            }
            return null;
        }

        // Ordena as ocorrências cronologicamente na timeline (esquerda -> direita)
        matchingCuts.sort((a, b) => {
            const aStart = a.timelineStartFrame !== undefined ? a.timelineStartFrame : Math.round((a.timeline_start || 0) * fps);
            const bStart = b.timelineStartFrame !== undefined ? b.timelineStartFrame : Math.round((b.timeline_start || 0) * fps);
            if (aStart !== bStart) return aStart - bStart;
            return (a.track || 0) - (b.track || 0);
        });

        const totalOccurrences = matchingCuts.length;
        let currentIndex = 0;

        // Verifica se é continuação da mesma sessão ativa de Reverse Match Frame
        const isSameSession = this._reverseMatchSession &&
            this._reverseMatchSession.mediaId === mediaId &&
            this._reverseMatchSession.sourceFrame === sourceFrame &&
            this._reverseMatchSession.occurrences.length === totalOccurrences;

        if (isSameSession) {
            // Cicla para o próximo/anterior respeitando módulo N
            currentIndex = (this._reverseMatchSession.currentIndex + direction + totalOccurrences) % totalOccurrences;
        } else {
            // Nova busca: escolhe a ocorrência cujo instante resultante seja mais próximo do playhead atual
            const currentPlayhead = TIMELINE_STATE.playheadFrame || 0;
            let closestIdx = 0;
            let minDistance = Infinity;

            for (let i = 0; i < totalOccurrences; i++) {
                const c = matchingCuts[i];
                const inF = c.inFrame !== undefined ? c.inFrame : Math.round((c.in || 0) * fps);
                const startF = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
                const targetF = startF + (sourceFrame - inF);
                const dist = Math.abs(targetF - currentPlayhead);
                if (dist < minDistance) {
                    minDistance = dist;
                    closestIdx = i;
                }
            }
            currentIndex = closestIdx;
        }

        // Salva a sessão ativa
        this._reverseMatchSession = {
            mediaId,
            sourceFrame,
            occurrences: matchingCuts,
            currentIndex,
            lastTriggerTime: Date.now()
        };

        const targetCut = matchingCuts[currentIndex];
        const targetIn = targetCut.inFrame !== undefined ? targetCut.inFrame : Math.round((targetCut.in || 0) * fps);
        const targetStart = targetCut.timelineStartFrame !== undefined ? targetCut.timelineStartFrame : Math.round((targetCut.timeline_start || 0) * fps);
        const targetPlayheadFrame = targetStart + (sourceFrame - targetIn);

        // Atualiza a timeline
        TIMELINE_STATE.setPlayheadFrame(targetPlayheadFrame);
        if (typeof TIMELINE_STATE.selectClip === "function") {
            TIMELINE_STATE.selectClip(targetCut.id);
        }

        // Redesenha timeline, garante visibilidade do quadro e aplica realce ciano luminoso (glow)
        if (typeof window !== "undefined") {
            if (window.timelineInteraction && typeof window.timelineInteraction.ensureFrameVisible === "function") {
                window.timelineInteraction.ensureFrameVisible(targetPlayheadFrame);
            }
            if (window.TIMELINE_INTERACTION && window.TIMELINE_INTERACTION.renderer) {
                if (typeof window.TIMELINE_INTERACTION.renderer.flashMatchOccurrences === "function") {
                    const flashIds = [];
                    matchingCuts.forEach(c => {
                        flashIds.push(c.id);
                        if (c.link_id && Array.isArray(STATE.activeTimelineCuts)) {
                            const partner = STATE.activeTimelineCuts.find(p => p.link_id === c.link_id && p.id !== c.id);
                            if (partner) flashIds.push(partner.id);
                        }
                    });
                    window.TIMELINE_INTERACTION.renderer.flashMatchOccurrences(flashIds);
                } else if (typeof window.TIMELINE_INTERACTION.renderer.requestRedraw === "function") {
                    window.TIMELINE_INTERACTION.renderer.requestRedraw();
                }
            }
        }

        // Atualiza contador de ocorrências no botão
        this.updateReverseMatchBadge(totalOccurrences);

        // Se houver múltiplas ocorrências, exibe o Mini-HUD flutuante no Source Player
        if (totalOccurrences > 1) {
            this.showReverseMatchHUD(targetCut, currentIndex, totalOccurrences, targetPlayheadFrame, fps);
        } else {
            this.hideReverseMatchHUD();
        }

        // Foco visual e operacional no Program Player / Timeline
        window.activeFocusedPlayer = "program";
        const progWrapper = (typeof document !== "undefined") ? document.getElementById("program-video-wrapper") : null;
        if (progWrapper && typeof progWrapper.focus === "function") {
            progWrapper.focus();
        }

        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            if (totalOccurrences > 1) {
                window.showToast(`Reverse Match: Ocorrência ${currentIndex + 1} de ${totalOccurrences}`, "info");
            } else {
                window.showToast("Reverse Match Frame: Quadro localizado na timeline", "info");
            }
        }

        // Emite evento global para sincronização multi-monitor / janelas popout (Diretriz 6)
        if (typeof STATE !== "undefined" && typeof STATE.emit === "function") {
            STATE.emit("reverseMatchFramePerformed", {
                clip: targetCut,
                targetPlayheadFrame,
                sourceFrame,
                currentIndex,
                totalOccurrences
            });
        }

        return {
            clip: targetCut,
            targetPlayheadFrame,
            sourceFrame,
            currentIndex,
            totalOccurrences
        };
    }

    /**
     * Salta diretamente para uma ocorrência específica do Reverse Match Frame a partir do índice.
     */
    _jumpToReverseMatchIndex(index) {
        if (!this._reverseMatchSession) return null;
        const { occurrences, sourceFrame } = this._reverseMatchSession;
        if (!occurrences || index < 0 || index >= occurrences.length) return null;

        const fps = (typeof TIMELINE_STATE !== "undefined" && TIMELINE_STATE.fps) || 24;
        this._reverseMatchSession.currentIndex = index;

        const targetCut = occurrences[index];
        const targetIn = targetCut.inFrame !== undefined ? targetCut.inFrame : Math.round((targetCut.in || 0) * fps);
        const targetStart = targetCut.timelineStartFrame !== undefined ? targetCut.timelineStartFrame : Math.round((targetCut.timeline_start || 0) * fps);
        const targetPlayheadFrame = targetStart + (sourceFrame - targetIn);

        if (typeof TIMELINE_STATE !== "undefined") {
            TIMELINE_STATE.setPlayheadFrame(targetPlayheadFrame);
            if (typeof TIMELINE_STATE.selectClip === "function") {
                TIMELINE_STATE.selectClip(targetCut.id);
            }
        }

        if (typeof window !== "undefined") {
            if (window.timelineInteraction && typeof window.timelineInteraction.ensureFrameVisible === "function") {
                window.timelineInteraction.ensureFrameVisible(targetPlayheadFrame);
            }
            if (window.TIMELINE_INTERACTION && window.TIMELINE_INTERACTION.renderer) {
                if (typeof window.TIMELINE_INTERACTION.renderer.flashMatchOccurrences === "function") {
                    const flashIds = [];
                    occurrences.forEach(c => {
                        flashIds.push(c.id);
                        if (c.link_id && Array.isArray(STATE.activeTimelineCuts)) {
                            const partner = STATE.activeTimelineCuts.find(p => p.link_id === c.link_id && p.id !== c.id);
                            if (partner) flashIds.push(partner.id);
                        }
                    });
                    window.TIMELINE_INTERACTION.renderer.flashMatchOccurrences(flashIds);
                } else if (typeof window.TIMELINE_INTERACTION.renderer.requestRedraw === "function") {
                    window.TIMELINE_INTERACTION.renderer.requestRedraw();
                }
            }
        }

        this.showReverseMatchHUD(targetCut, index, occurrences.length, targetPlayheadFrame, fps);

        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            window.showToast(`Reverse Match: Ocorrência ${index + 1} de ${occurrences.length}`, "info");
        }

        if (typeof STATE !== "undefined" && typeof STATE.emit === "function") {
            STATE.emit("reverseMatchFramePerformed", {
                clip: targetCut,
                targetPlayheadFrame,
                sourceFrame,
                currentIndex: index,
                totalOccurrences: occurrences.length
            });
        }

        return {
            clip: targetCut,
            targetPlayheadFrame,
            sourceFrame,
            currentIndex: index,
            totalOccurrences: occurrences.length
        };
    }

    /**
     * Exibe o Mini-HUD flutuante no Source Player com informações da ocorrência ativa.
     */
    showReverseMatchHUD(cut, currentIndex, total, targetPlayheadFrame, fps) {
        if (typeof document === "undefined") return;
        const hud = document.getElementById("source-reverse-match-hud");
        if (!hud) return;

        const infoEl = document.getElementById("hud-reverse-match-info");
        if (infoEl) {
            const trackLabel = cut.trackName || (cut.isAudio ? `A${(cut.track || 0) + 1}` : `V${(cut.track || 0) + 1}`);
            const tc = typeof formatRulerTimecode === "function" 
                ? formatRulerTimecode(targetPlayheadFrame, fps) 
                : `${targetPlayheadFrame}f`;
            infoEl.textContent = `${currentIndex + 1}/${total} · ${trackLabel} · ${tc}`;
        }

        hud.classList.remove("is-hidden");
        hud.style.display = "flex";

        // Se a tecla Shift não estiver mantida pressionada, auto-oculta após 3s
        if (this._reverseMatchHudTimer) {
            clearTimeout(this._reverseMatchHudTimer);
            this._reverseMatchHudTimer = null;
        }

        if (!this._isShiftKeyDown) {
            this._reverseMatchHudTimer = setTimeout(() => {
                this.hideReverseMatchHUD();
            }, 3000);
        }
    }

    /**
     * Oculta o Mini-HUD flutuante no Source Player.
     */
    hideReverseMatchHUD() {
        if (typeof document === "undefined") return;
        const hud = document.getElementById("source-reverse-match-hud");
        if (hud) {
            hud.classList.add("is-hidden");
            setTimeout(() => {
                if (hud.classList.contains("is-hidden")) {
                    hud.style.display = "none";
                }
            }, 200);
        }
        if (this._reverseMatchHudTimer) {
            clearTimeout(this._reverseMatchHudTimer);
            this._reverseMatchHudTimer = null;
        }
    }

    /**
     * Atualiza o badge contador no botão #btn-source-reverse-match.
     */
    updateReverseMatchBadge(totalOccurrences) {
        if (typeof document === "undefined") return;
        const badge = document.getElementById("badge-source-reverse-match");
        const btn = document.getElementById("btn-source-reverse-match");

        if (badge) {
            if (totalOccurrences > 1) {
                badge.textContent = String(totalOccurrences);
                badge.style.display = "inline-flex";
            } else {
                badge.style.display = "none";
            }
        }

        if (btn) {
            if (totalOccurrences > 1) {
                btn.setAttribute("data-tooltip", `Localizar Quadro na Timeline / Reverse Match Frame [Shift+F] (${totalOccurrences} ocorrências)`);
            } else {
                btn.setAttribute("data-tooltip", "Localizar Quadro na Timeline / Reverse Match Frame [Shift+F]");
            }
        }
    }

    /**
     * Abre ou fecha o Popover com a lista completa de ocorrências.
     */
    toggleReverseMatchPopover() {
        if (typeof document === "undefined") return;
        const popover = document.getElementById("popover-reverse-match-list");
        if (!popover) return;

        if (popover.style.display === "flex" || popover.style.display === "block") {
            this.closeReverseMatchPopover();
            return;
        }

        if (!this._reverseMatchSession || !this._reverseMatchSession.occurrences || this._reverseMatchSession.occurrences.length <= 1) {
            const res = this.reverseMatchFrameFromSource(0);
            if (!res || res.totalOccurrences <= 1) return;
        }

        const { occurrences, currentIndex, sourceFrame } = this._reverseMatchSession;
        const fps = (typeof TIMELINE_STATE !== "undefined" && TIMELINE_STATE.fps) || 24;

        popover.innerHTML = "";

        const header = document.createElement("div");
        header.className = "popover-rm-header";
        header.innerHTML = `<span>Ocorrências na Timeline (${occurrences.length})</span>`;
        popover.appendChild(header);

        occurrences.forEach((c, idx) => {
            const inF = c.inFrame !== undefined ? c.inFrame : Math.round((c.in || 0) * fps);
            const startF = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
            const targetF = startF + (sourceFrame - inF);
            const tc = typeof formatRulerTimecode === "function" ? formatRulerTimecode(targetF, fps) : `${targetF}f`;
            const track = c.trackName || (c.isAudio ? `A${(c.track || 0) + 1}` : `V${(c.track || 0) + 1}`);
            const clipName = c.name || c.clipName || "Corte";

            const item = document.createElement("div");
            item.className = `popover-rm-item ${idx === currentIndex ? "is-active" : ""}`;
            item.dataset.index = String(idx);
            item.innerHTML = `
                <div style="display: flex; align-items: center; gap: var(--sp-6);">
                    <span style="color: var(--accent, #06b6d4); font-weight: bold; font-family: monospace;">${idx + 1}.</span>
                    <span style="background: rgba(255,255,255,0.08); padding: var(--sp-1) var(--sp-4); border-radius: 3px; font-size: var(--fs-10);">${track}</span>
                    <span style="font-family: monospace; font-size: var(--fs-11);">${tc}</span>
                    <span style="color: var(--text-secondary, #94a3b8); max-width: 90px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${clipName}</span>
                </div>
                <span class="rm-item-check-slot">${idx === currentIndex ? '<i class="fa-solid fa-check" style="color: var(--accent, #06b6d4); font-size: var(--fs-11);"></i>' : ''}</span>
            `;
            item.addEventListener("click", (e) => {
                e.stopPropagation();
                this._jumpToReverseMatchIndex(idx);
                // Mantém o painel aberto quando em hover e atualiza visualmente o item ativo
                const allItems = popover.querySelectorAll(".popover-rm-item");
                allItems.forEach((el, elIdx) => {
                    const checkSlot = el.querySelector(".rm-item-check-slot");
                    if (elIdx === idx) {
                        el.classList.add("is-active");
                        if (checkSlot) checkSlot.innerHTML = '<i class="fa-solid fa-check" style="color: var(--accent, #06b6d4); font-size: var(--fs-11);"></i>';
                    } else {
                        el.classList.remove("is-active");
                        if (checkSlot) checkSlot.innerHTML = '';
                    }
                });
            });
            popover.appendChild(item);
        });

        // Mantém aberto enquanto em hover e fecha após pequeno delay ao retirar o mouse
        let leaveTimer = null;
        popover.onmouseleave = () => {
            leaveTimer = setTimeout(() => {
                this.closeReverseMatchPopover();
            }, 250);
        };
        popover.onmouseenter = () => {
            if (leaveTimer) {
                clearTimeout(leaveTimer);
                leaveTimer = null;
            }
        };

        const controls = (typeof popover.closest === "function") ? popover.closest(".player-controls") : null;
        if (controls) controls.classList.add("has-popover-open");

        popover.style.display = "flex";
    }

    /**
     * Fecha o popover de ocorrências do Reverse Match Frame.
     */
    closeReverseMatchPopover() {
        if (typeof document === "undefined") return;
        const popover = document.getElementById("popover-reverse-match-list");
        if (popover) {
            popover.style.display = "none";
            popover.onmouseleave = null;
            popover.onmouseenter = null;
            const controls = (typeof popover.closest === "function") ? popover.closest(".player-controls") : null;
            if (controls) controls.classList.remove("has-popover-open");
        }
    }

    /**
     * Aciona a criação de subclipe a partir do Source Player.
     */
    createSubclip() {
        if (this.sourcePlayer) {
            this.sourcePlayer.openCreateSubclipModal();
        }
    }

    syncVideoToPlayhead() {
        if (this.programPlayer && typeof this.programPlayer.syncVideoToPlayhead === "function") {
            this.programPlayer.syncVideoToPlayhead();
        }
    }
}

export function showAnnotationModal(speakers, initialValue = "") {
    return new Promise((resolve) => {
        const oldModal = document.getElementById("annotation-modal");
        if (oldModal) oldModal.remove();

        const overlay = document.createElement("div");
        overlay.className = "modal-overlay active";
        overlay.id = "annotation-modal";
        overlay.style.zIndex = "10005";

        const content = document.createElement("div");
        content.className = "modal-content glassmorphism";
        content.style.maxWidth = "400px";
        content.style.width = "95%";
        content.style.padding = "20px";
        content.style.display = "flex";
        content.style.flexDirection = "column";
        content.style.gap = "15px";

        const header = document.createElement("div");
        header.className = "modal-header";
        header.style.display = "flex";
        header.style.alignItems = "center";
        header.style.justifyContent = "space-between";
        header.style.borderBottom = "1px solid var(--border-glass)";
        header.style.paddingBottom = "10px";
        header.innerHTML = `
            <h2 style="margin:0; font-size:var(--fs-16); color:#fff; display:flex; align-items:center; gap:var(--sp-8);">
                <i class="fa-solid fa-tags" style="color:var(--accent);"></i> Identificar Elemento
            </h2>
            <button class="btn-close-modal" style="font-size:var(--fs-24); color:var(--text-secondary); background:transparent; border:none; cursor:pointer;">&times;</button>
        `;

        const body = document.createElement("div");
        body.className = "modal-body";
        body.style.display = "flex";
        body.style.flexDirection = "column";
        body.style.gap = "10px";

        const inputLabel = document.createElement("label");
        inputLabel.textContent = "Nome da Pessoa ou Objeto:";
        inputLabel.style.fontSize = "var(--fs-11)";
        inputLabel.style.color = "var(--text-secondary)";

        const input = document.createElement("input");
        input.type = "text";
        input.value = initialValue;
        input.placeholder = "Digite o nome...";
        input.style.width = "100%";
        input.style.padding = "8px 12px";
        input.style.borderRadius = "8px";
        input.style.border = "1px solid var(--border-glass)";
        input.style.background = "rgba(255, 255, 255, 0.05)";
        input.style.color = "#fff";
        input.style.fontSize = "var(--fs-13)";
        input.style.outline = "none";
        input.style.boxSizing = "border-box";

        body.appendChild(inputLabel);
        body.appendChild(input);

        if (speakers && speakers.length > 0) {
            const suggestionsLabel = document.createElement("label");
            suggestionsLabel.textContent = "Selecionar existente:";
            suggestionsLabel.style.fontSize = "var(--fs-11)";
            suggestionsLabel.style.color = "var(--text-secondary)";
            suggestionsLabel.style.marginTop = "5px";
            body.appendChild(suggestionsLabel);

            const suggestionsContainer = document.createElement("div");
            suggestionsContainer.style.display = "flex";
            suggestionsContainer.style.flexWrap = "wrap";
            suggestionsContainer.style.gap = "6px";
            suggestionsContainer.style.maxHeight = "120px";
            suggestionsContainer.style.overflowY = "auto";
            suggestionsContainer.style.padding = "6px";
            suggestionsContainer.style.border = "1px solid var(--t-line-weak, rgba(255, 255, 255, 0.05))";
            suggestionsContainer.style.borderRadius = "8px";
            suggestionsContainer.style.background = "rgba(0, 0, 0, 0.2)";

            speakers.forEach(speaker => {
                const btn = document.createElement("button");
                btn.textContent = speaker;
                btn.style.background = "rgba(6, 182, 212, 0.1)";
                btn.style.border = "1px solid rgba(6, 182, 212, 0.3)";
                btn.style.color = "var(--accent)";
                btn.style.padding = "3px 8px";
                btn.style.borderRadius = "15px";
                btn.style.fontSize = "var(--fs-10)";
                btn.style.cursor = "pointer";
                btn.style.transition = "all 0.15s";

                btn.addEventListener("mouseover", () => {
                    btn.style.background = "rgba(6, 182, 212, 0.3)";
                    btn.style.color = "#fff";
                });
                btn.addEventListener("mouseout", () => {
                    btn.style.background = "rgba(6, 182, 212, 0.1)";
                    btn.style.color = "var(--accent)";
                });
                btn.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    closeModal(speaker);
                });

                suggestionsContainer.appendChild(btn);
            });
            body.appendChild(suggestionsContainer);
        }

        const footer = document.createElement("div");
        footer.className = "modal-footer";
        footer.style.display = "flex";
        footer.style.justifyContent = "flex-end";
        footer.style.gap = "10px";

        const btnCancel = document.createElement("button");
        btnCancel.textContent = "Cancelar";
        btnCancel.style.padding = "6px 12px";
        btnCancel.style.borderRadius = "6px";
        btnCancel.style.border = "1px solid var(--border-glass)";
        btnCancel.style.background = "transparent";
        btnCancel.style.color = "var(--text-secondary)";
        btnCancel.style.cursor = "pointer";
        btnCancel.style.fontSize = "var(--fs-12)";

        const btnConfirm = document.createElement("button");
        btnConfirm.textContent = "Confirmar";
        btnConfirm.style.padding = "6px 12px";
        btnConfirm.style.borderRadius = "6px";
        btnConfirm.style.border = "none";
        btnConfirm.style.background = "var(--accent)";
        btnConfirm.style.color = "#000";
        btnConfirm.style.fontWeight = "600";
        btnConfirm.style.cursor = "pointer";
        btnConfirm.style.fontSize = "var(--fs-12)";

        footer.appendChild(btnCancel);
        footer.appendChild(btnConfirm);

        content.appendChild(header);
        content.appendChild(body);
        content.appendChild(footer);
        overlay.appendChild(content);
        document.body.appendChild(overlay);

        setTimeout(() => input.focus(), 50);

        function closeModal(value) {
            overlay.remove();
            resolve(value);
        }

        btnCancel.addEventListener("click", () => closeModal(null));
        header.querySelector(".btn-close-modal").addEventListener("click", () => closeModal(null));
        btnConfirm.addEventListener("click", () => {
            const val = input.value.trim();
            closeModal(val || null);
        });
        input.addEventListener("keydown", (ev) => {
            if (ev.key === "Enter") {
                const val = input.value.trim();
                closeModal(val || null);
            } else if (ev.key === "Escape") {
                closeModal(null);
            }
        });
    });
}

export { ProgramPlayer as CapiauPlayer };
