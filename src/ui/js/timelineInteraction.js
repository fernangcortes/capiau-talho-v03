// Controlador de Interatividade, Cliques e Atalhos da Timeline (CapIAu-Talho)
import { STATE } from "./state.js";
import { CapIAuAPI } from "./api.js";
import { SEQUENCE_MANAGER, TIMELINE_STATE, TIMELINE_HISTORY, secondsToFrames, framesToSeconds, framesToTimecode, formatRulerTimecode, evaluateFadeCurve, FADE_CURVE_PRESETS, getClipSyncStatus, CLIP_COLOR_LABELS, resolveClipColorLabel, textoQuadros } from "./timelineState.js";
import { setTabVisibility } from "./tabsCustomization.js";

const CATEGORIAS_AUDIO_SEM_FALA = new Set(["trilha", "efeito", "ambiente", "room_tone"]);
const PRESETS_AUDIO_COM_DENOISE = new Set(["resgate_estourado", "ambiencia_preservada", "resgate_ia", "voz_limpa_ia"]);

function escapeHtml(str) {
    return String(str ?? "")
        .replace(/&(?!(?:amp|lt|gt|quot|#39|#x27);)/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

const _CROP_OPPOSITE = { left: "right", right: "left", top: "bottom", bottom: "top" };

/**
 * Garante trava par-a-par no Crop: cada lado fica em [0, 90] e left+right <= 90 / top+bottom <= 90.
 */
export function clampCropPair(crop, key, rawVal) {
    const num = Number(rawVal);
    const val = Number.isFinite(num) ? Math.max(0, Math.min(90, num)) : 0;
    const oppKey = _CROP_OPPOSITE[key];
    if (!oppKey) return val;
    const oppRaw = Number(crop?.[oppKey]);
    const oppVal = Number.isFinite(oppRaw) ? Math.max(0, Math.min(90, oppRaw)) : 0;
    const maxAllowed = Math.max(0, 90 - oppVal);
    return Math.min(val, maxAllowed);
}
import { getActiveElement, getActiveQuerySelector } from "./workspaceManager.js";
import {
    hasKeyframes,
    getKeyframeAt,
    getPrevKeyframeTime,
    getNextKeyframeTime,
    addOrUpdateKeyframe,
    removeKeyframe,
    toggleKeyframing,
    evaluateClipProperty,
    EASING_OPTIONS
} from "./keyframeEngine.js";
import { FONT_MODAL } from "./fontCatalogModal.js";
import { CURATED_FONTS, ensureFontLoaded } from "./fontManager.js";
import { aplicarCategoriaTexto } from "./textPresets.js";
import { pesoTitulo, estiloTitulo } from "./tituloRender.js";
import { KEYMAP_SERVICE } from "./keymapService.js";
import { amostrar, normalizar } from "./automacaoFaixa.js";
import { NIVEL_MAXIMO_CLIPE, nivelVolumeClipe, reforcoDoClipe } from "./audioCadeia.js";
import { decidirEntrada, rotuloEntrada } from "./arrasteTimeline.js";
import { nivelParaCurso, cursoParaNivel, somarDb, formatarNivelDb, dicaVolume } from "./volumeClipe.js";
import { criarControladorFaixaTimeline, duckingEstaDesatualizado, resumoFontesDucking } from "./timelineFaixa.js";

// Velocidades de render MEDIDAS nesta máquina (NÃO estimadas):
//   - cadeia ffmpeg .... 31 a 44x tempo real (22 min de áudio → ~43 s de render)
//   - denoise por IA ... RTF 0,71 (15,0 s de áudio em 10,7 s no worker)
// A IA é cerca de 45 vezes mais lenta que a cadeia ffmpeg: uma entrevista de
// 22 min sai em ~43 s pelo ffmpeg e leva ~16 min pela IA.
// O par "22 min → 11 min" que circulou antes misturava DUAS entrevistas
// diferentes (os 11 min eram de uma de 16 min) e subestimava a espera em ~30%.
// A estimativa usa o PISO da faixa ffmpeg para nunca prometer pressa.
// Espelho do custo documentado em PRESETS_CADEIA (src/media/audio_chain.py).
const VELOCIDADE_RENDER_FFMPEG_X_TEMPO_REAL = 31;    // medido: faixa 31–44x tempo real; piso conservador
// Medido em 23/08/2026 nesta máquina, no caminho ponta a ponta do worker:
// 15,0 s de áudio em 10,7 s, ou seja RTF 0,71 -> o áudio sai a 1/0,71 = 1,41x
// o tempo real. Mesmo valor do default de audio.denoise.rtf_medido, para a
// estimativa da interface e a das configurações não divergirem.
// (Entrevista de 16 min leva ~11 min; a de 22 min, ~16 min.)
const VELOCIDADE_RENDER_DENOISE_IA_X_TEMPO_REAL = 1.41;

// Cursores SVG em alta definição para as ferramentas de seleção de faixas (Track Select Forward / Backward)
const CURSOR_TRACK_FORWARD_ALL = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M4 6l6 6-6 6M11 6l6 6-6 6" fill="none" stroke="%23000" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 6l6 6-6 6M11 6l6 6-6 6" fill="none" stroke="%2306b6d4" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>') 12 12, e-resize`;
const CURSOR_TRACK_FORWARD_SINGLE = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M7 6l6 6-6 6" fill="none" stroke="%23000" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M7 6l6 6-6 6" fill="none" stroke="%2306b6d4" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>') 10 12, e-resize`;
const CURSOR_TRACK_BACKWARD_ALL = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M20 6l-6 6 6 6M13 6l-6 6 6 6" fill="none" stroke="%23000" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M20 6l-6 6 6 6M13 6l-6 6 6 6" fill="none" stroke="%2306b6d4" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>') 12 12, w-resize`;
const CURSOR_TRACK_BACKWARD_SINGLE = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M17 6l-6 6 6 6M13 6l-6 6 6 6" fill="none" stroke="%23000" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M17 6l-6 6 6 6M13 6l-6 6 6 6" fill="none" stroke="%2306b6d4" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>') 14 12, w-resize`;

// Cursores SVG temáticos de alta definição para Playhead (Vermelho), Ponto IN (Ciano), Ponto OUT (Rosa) e Intervalo
const CURSOR_PLAYHEAD = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M12 2v20M5 12h-3M5 9l-3 3 3 3M19 12h3M19 9l3 3-3 3" stroke="%23000" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M7 2h10v4l-5 5-5-5z" fill="%23000" stroke="%23000" stroke-width="2"/><path d="M12 2v20M5 12h-3M5 9l-3 3 3 3M19 12h3M19 9l3 3-3 3" stroke="%23ef4444" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M7 2h10v4l-5 5-5-5z" fill="%23ef4444"/></svg>') 12 12, ew-resize`;
const CURSOR_MARK_IN = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M11 4H6v16h5M12 12h9M18 8l4 4-4 4" fill="none" stroke="%23000" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M11 4H6v16h5M12 12h9M18 8l4 4-4 4" fill="none" stroke="%2306b6d4" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M6 3h5v4l-5 5z" fill="%2306b6d4"/></svg>') 6 12, w-resize`;
const CURSOR_MARK_OUT = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M13 4h5v16h-5M12 12H3M6 8l-4 4 4 4" fill="none" stroke="%23000" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M13 4h5v16h-5M12 12H3M6 8l-4 4 4 4" fill="none" stroke="%23f43f5e" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M18 3h-5v4l5 5z" fill="%23f43f5e"/></svg>') 18 12, e-resize`;
const CURSOR_IN_OUT_SPAN = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M4 6v12M20 6v12M4 12h16M7 9l-3 3 3 3M17 9l3 3-3 3" fill="none" stroke="%23000" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 6v12M7 9l-3 3 3 3" fill="none" stroke="%2306b6d4" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M20 6v12M17 9l3 3-3 3" fill="none" stroke="%23f43f5e" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 12h16" fill="none" stroke="%23e2e8f0" stroke-width="2" stroke-linecap="round"/></svg>') 12 12, grab`;

// Cursores SVG em alta definição para a Ferramenta Lâmina / Gilete (Blade Tool C / Shift+C)
const CURSOR_BLADE_SINGLE = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M4 4l7 7-2 2-7-7z" fill="%23f8fafc" stroke="%23000" stroke-width="3" stroke-linejoin="round"/><path d="M9 11l9 9 2-2-9-9z" fill="%23f59e0b" stroke="%23000" stroke-width="3" stroke-linejoin="round"/><path d="M4 4l7 7-2 2-7-7z" fill="%23f8fafc" stroke="%23f8fafc" stroke-width="1.2"/><path d="M9 11l9 9 2-2-9-9z" fill="%23f59e0b" stroke="%23f59e0b" stroke-width="1.2"/><circle cx="4" cy="4" r="1.5" fill="%23f59e0b"/></svg>') 4 4, crosshair`;
const CURSOR_BLADE_ALL = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><line x1="4" y1="1" x2="4" y2="23" stroke="%23000" stroke-width="3" stroke-dasharray="3 2"/><line x1="4" y1="1" x2="4" y2="23" stroke="%23f59e0b" stroke-width="1.5" stroke-dasharray="3 2"/><path d="M4 4l7 7-2 2-7-7z" fill="%23f8fafc" stroke="%23000" stroke-width="3" stroke-linejoin="round"/><path d="M9 11l9 9 2-2-9-9z" fill="%23f59e0b" stroke="%23000" stroke-width="3" stroke-linejoin="round"/><path d="M4 4l7 7-2 2-7-7z" fill="%23f8fafc" stroke="%23f8fafc" stroke-width="1.2"/><path d="M9 11l9 9 2-2-9-9z" fill="%23f59e0b" stroke="%23f59e0b" stroke-width="1.2"/><circle cx="4" cy="4" r="2" fill="%23f59e0b" stroke="%23000" stroke-width="1"/></svg>') 4 4, crosshair`;

// Cursor SVG em alta definição para a Ferramenta Slip (Deslizar Conteúdo Interno - Y)
const CURSOR_SLIP = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><line x1="4" y1="3" x2="4" y2="21" stroke="%23000" stroke-width="3" stroke-linecap="round"/><line x1="20" y1="3" x2="20" y2="21" stroke="%23000" stroke-width="3" stroke-linecap="round"/><line x1="4" y1="3" x2="4" y2="21" stroke="%2306b6d4" stroke-width="1.8" stroke-linecap="round"/><line x1="20" y1="3" x2="20" y2="21" stroke="%2306b6d4" stroke-width="1.8" stroke-linecap="round"/><line x1="6" y1="12" x2="18" y2="12" stroke="%23000" stroke-width="3.5" stroke-linecap="round"/><line x1="6" y1="12" x2="18" y2="12" stroke="%23fff" stroke-width="2" stroke-linecap="round"/><polygon points="9,8 5,12 9,16" fill="%2306b6d4" stroke="%23000" stroke-width="1.5" stroke-linejoin="round"/><polygon points="15,8 19,12 15,16" fill="%2306b6d4" stroke="%23000" stroke-width="1.5" stroke-linejoin="round"/></svg>') 12 12, ew-resize`;

// Cursor SVG em alta definição para a Ferramenta Slide (Deslizar Posição na Timeline - U)
const CURSOR_SLIDE = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><line x1="3" y1="3" x2="3" y2="21" stroke="%23000" stroke-width="3" stroke-linecap="round"/><line x1="21" y1="3" x2="21" y2="21" stroke="%23000" stroke-width="3" stroke-linecap="round"/><line x1="3" y1="3" x2="3" y2="21" stroke="%2306b6d4" stroke-width="1.8" stroke-linecap="round"/><line x1="21" y1="3" x2="21" y2="21" stroke="%2306b6d4" stroke-width="1.8" stroke-linecap="round"/><rect x="8" y="6" width="8" height="12" rx="1" fill="%2306b6d4" fill-opacity="0.2" stroke="%23000" stroke-width="2.5"/><rect x="8" y="6" width="8" height="12" rx="1" fill="none" stroke="%2306b6d4" stroke-width="1.5"/><line x1="4" y1="12" x2="8" y2="12" stroke="%23000" stroke-width="3.5" stroke-linecap="round"/><line x1="4" y1="12" x2="8" y2="12" stroke="%23fff" stroke-width="2" stroke-linecap="round"/><line x1="16" y1="12" x2="20" y2="12" stroke="%23000" stroke-width="3.5" stroke-linecap="round"/><line x1="16" y1="12" x2="20" y2="12" stroke="%23fff" stroke-width="2" stroke-linecap="round"/><polygon points="4,12 7,9 7,15" fill="%2306b6d4" stroke="%23000" stroke-width="1.5" stroke-linejoin="round"/><polygon points="20,12 17,9 17,15" fill="%2306b6d4" stroke="%23000" stroke-width="1.5" stroke-linejoin="round"/></svg>') 12 12, ew-resize`;

// Cursor SVG em alta definição para a Ferramenta Rolling Edit (Corte Contínuo Adjacente - N)
export const CURSOR_ROLLING = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><line x1="11" y1="3" x2="11" y2="21" stroke="%23000" stroke-width="3" stroke-linecap="round"/><line x1="13" y1="3" x2="13" y2="21" stroke="%23000" stroke-width="3" stroke-linecap="round"/><line x1="11" y1="12" x2="5" y2="12" stroke="%23000" stroke-width="3.5" stroke-linecap="round"/><line x1="13" y1="12" x2="19" y2="12" stroke="%23000" stroke-width="3.5" stroke-linecap="round"/><line x1="11" y1="3" x2="11" y2="21" stroke="%2306b6d4" stroke-width="1.8" stroke-linecap="round"/><line x1="13" y1="3" x2="13" y2="21" stroke="%2306b6d4" stroke-width="1.8" stroke-linecap="round"/><line x1="11" y1="12" x2="5" y2="12" stroke="%23fff" stroke-width="1.8" stroke-linecap="round"/><line x1="13" y1="12" x2="19" y2="12" stroke="%23fff" stroke-width="1.8" stroke-linecap="round"/><polygon points="8,8 4,12 8,16" fill="%2306b6d4" stroke="%23000" stroke-width="1.5" stroke-linejoin="round"/><polygon points="16,8 20,12 16,16" fill="%2306b6d4" stroke="%23000" stroke-width="1.5" stroke-linejoin="round"/></svg>') 12 12, ew-resize`;

// Cursores SVG em alta definição para a Ferramenta Esticar / Comprimir Taxa (Rate Stretch Tool — Shift+R / R)
export const CURSOR_RATE_STRETCH_RIGHT = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><line x1="19" y1="3" x2="19" y2="21" stroke="%23000" stroke-width="3.5" stroke-linecap="round"/><line x1="19" y1="3" x2="19" y2="21" stroke="%2306b6d4" stroke-width="2" stroke-linecap="round"/><line x1="15" y1="3" x2="19" y2="3" stroke="%2306b6d4" stroke-width="2" stroke-linecap="round"/><line x1="15" y1="21" x2="19" y2="21" stroke="%2306b6d4" stroke-width="2" stroke-linecap="round"/><line x1="3" y1="12" x2="17" y2="12" stroke="%23000" stroke-width="3" stroke-linecap="round"/><line x1="3" y1="12" x2="17" y2="12" stroke="%23fff" stroke-width="1.5" stroke-linecap="round"/><polygon points="6,9 2,12 6,15" fill="%2306b6d4" stroke="%23000" stroke-width="1" stroke-linejoin="round"/><polygon points="14,9 18,12 14,15" fill="%2306b6d4" stroke="%23000" stroke-width="1" stroke-linejoin="round"/><circle cx="10" cy="12" r="4.5" fill="%23121218" stroke="%2306b6d4" stroke-width="1.2"/><polyline points="10,9.5 10,12 12,13" stroke="%23fff" stroke-width="1.2" stroke-linecap="round"/></svg>') 12 12, ew-resize`;

export const CURSOR_RATE_STRETCH_LEFT = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><line x1="5" y1="3" x2="5" y2="21" stroke="%23000" stroke-width="3.5" stroke-linecap="round"/><line x1="5" y1="3" x2="5" y2="21" stroke="%2306b6d4" stroke-width="2" stroke-linecap="round"/><line x1="5" y1="3" x2="9" y2="3" stroke="%2306b6d4" stroke-width="2" stroke-linecap="round"/><line x1="5" y1="21" x2="9" y2="21" stroke="%2306b6d4" stroke-width="2" stroke-linecap="round"/><line x1="7" y1="12" x2="21" y2="12" stroke="%23000" stroke-width="3" stroke-linecap="round"/><line x1="7" y1="12" x2="21" y2="12" stroke="%23fff" stroke-width="1.5" stroke-linecap="round"/><polygon points="10,9 6,12 10,15" fill="%2306b6d4" stroke="%23000" stroke-width="1" stroke-linejoin="round"/><polygon points="18,9 22,12 18,15" fill="%2306b6d4" stroke="%23000" stroke-width="1" stroke-linejoin="round"/><circle cx="14" cy="12" r="4.5" fill="%23121218" stroke="%2306b6d4" stroke-width="1.2"/><polyline points="14,9.5 14,12 16,13" stroke="%23fff" stroke-width="1.2" stroke-linecap="round"/></svg>') 12 12, ew-resize`;

// Cursores SVG em alta definição para Trim de Clipes (Seleção V):
// Quando há dois clipes unidos, a ponta de seta esquerda ou direita é pintada em ciano elétrico
// para sinalizar visualmente ao editor exatamente qual clipe será manipulado no corte.
export const CURSOR_TRIM_LEFT = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><line x1="12" y1="3" x2="12" y2="21" stroke="%23000" stroke-width="3.5" stroke-linecap="round"/><line x1="12" y1="3" x2="12" y2="21" stroke="%23ffffff" stroke-width="1.8" stroke-linecap="round"/><line x1="4" y1="12" x2="20" y2="12" stroke="%23000" stroke-width="3.5" stroke-linecap="round"/><line x1="12" y1="12" x2="20" y2="12" stroke="%23ffffff" stroke-width="1.8" stroke-linecap="round"/><line x1="4" y1="12" x2="12" y2="12" stroke="%2306b6d4" stroke-width="2.2" stroke-linecap="round"/><polygon points="8,7 3,12 8,17" fill="%2306b6d4" stroke="%23000" stroke-width="1.5" stroke-linejoin="round"/><polygon points="16,7 21,12 16,17" fill="%23ffffff" stroke="%23000" stroke-width="1.5" stroke-linejoin="round"/></svg>') 12 12, ew-resize`;

export const CURSOR_TRIM_RIGHT = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><line x1="12" y1="3" x2="12" y2="21" stroke="%23000" stroke-width="3.5" stroke-linecap="round"/><line x1="12" y1="3" x2="12" y2="21" stroke="%23ffffff" stroke-width="1.8" stroke-linecap="round"/><line x1="4" y1="12" x2="20" y2="12" stroke="%23000" stroke-width="3.5" stroke-linecap="round"/><line x1="4" y1="12" x2="12" y2="12" stroke="%23ffffff" stroke-width="1.8" stroke-linecap="round"/><line x1="12" y1="12" x2="20" y2="12" stroke="%2306b6d4" stroke-width="2.2" stroke-linecap="round"/><polygon points="8,7 3,12 8,17" fill="%23ffffff" stroke="%23000" stroke-width="1.5" stroke-linejoin="round"/><polygon points="16,7 21,12 16,17" fill="%2306b6d4" stroke="%23000" stroke-width="1.5" stroke-linejoin="round"/></svg>') 12 12, ew-resize`;

export const CURSOR_TRIM_BIDIRECTIONAL = "w-resize";

// Cursor SVG em alta definição para Redimensionamento de Transição de Junção (Task 15 / Crossfade):
// Mostra o badge de transição cruzada com setas nas pontas para distinguir imediatamente do trim de clipes.
export const CURSOR_TRANSITION_RESIZE = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="14" rx="2" fill="%23121216" stroke="%2310b981" stroke-width="1.4"/><line x1="12" y1="5" x2="12" y2="19" stroke="%23ffffff" stroke-width="1" stroke-dasharray="2,2"/><polygon points="5,18 12,6 12,18" fill="rgba(6,182,212,0.45)"/><polygon points="12,18 19,6 12,6" fill="rgba(16,185,129,0.45)"/><polygon points="2,12 5,8 5,16" fill="%2306b6d4" stroke="%23000" stroke-width="1"/><polygon points="22,12 19,8 19,16" fill="%2310b981" stroke="%23000" stroke-width="1"/></svg>') 12 12, ew-resize`;

// Cursor SVG padrão NLE para adicionar ponto de keyframe na borracha de volume (Ctrl + Hover sobre a linha):
export const CURSOR_VOLUME_ADD_POINT = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><polygon points="3,2 3,15 6.8,11.8 9.2,17 11.4,16 9,10.8 13.5,10.8" fill="%23ffffff" stroke="%23000000" stroke-width="1.5" stroke-linejoin="round"/><circle cx="17" cy="17" r="5.5" fill="%2312141a" stroke="%23facc15" stroke-width="1.3"/><line x1="14.2" y1="17" x2="19.8" y2="17" stroke="%23facc15" stroke-width="1.8" stroke-linecap="round"/><line x1="17" y1="14.2" x2="17" y2="19.8" stroke="%23facc15" stroke-width="1.8" stroke-linecap="round"/></svg>') 3 2, copy`;

export class CapiauTimelineInteraction {
    constructor(renderer) {
        this.renderer = renderer;
        this.canvas = renderer.canvas;
        if (typeof window !== "undefined") {
            window.TIMELINE_INTERACTION = this;
            window.openClipSpeedDialog = (clipId) => this.openClipSpeedDialog(clipId);
        }
        
        // Estado local de interação
        this.dragState = null; // null, "scrub", "drag-clip", "drag-selection", "trim-left", "trim-right", "pan", "fade-in-drag", "fade-out-drag", "fade-in-curve", "fade-out-curve", "slip", "slide"
        this.draggedClipId = null;
        this.dragStartMouseX = 0;
        this.dragStartMouseY = 0;
        this.dragStartClipFrame = 0;
        this.dragStartInFrame = 0;
        this.dragStartOutFrame = 0;
        this.dragStartFadeDur = 0;
        this.dragStartTension = 0;
        this.dragFadeSide = "in";

        // Estado para a ferramenta Slip (Deslizar Conteúdo Interno)
        this.dragSlipLinked = true;
        this.dragPartnerStartInFrame = null;
        this.dragPartnerStartOutFrame = null;

        // Estado para a ferramenta Slide (Deslizar Posição na Timeline)
        this.dragSlideLinked = true;
        this.dragSlideBase = null;

        // Estado para a ferramenta Rolling Edit (Corte Contínuo Adjacente)
        this.dragRollingLinked = true;
        this.dragRollingBase = null;
        this.dragRollingSeamFrame = null;

        // Estado para trim vinculado A/V (Trim Head / Tail com seleção normal V)
        this.dragTrimLinked = true;
        this.dragTrimIsUnited = false;
        this.dragPartnerClipId = null;
        this.dragPartnerStartClipFrame = null;

        // Estado para arrasto múltiplo de clipes (Track Select e Multi-Select)
        this.dragInitialClipPositions = null; // Map<clipId, { startFrame, track, inFrame, outFrame, duration }>
        this.dragAnchorClip = null;
        this.dragMinStartFrame = 0;

        // Estado para seleção por retângulo / caixa (Marquee Box Selection)
        this.marqueeState = null; // { startX, startY, currentX, currentY, shiftKey, altKey, initialClips, initialMarkers }
        this.marqueeCandidate = null; // candidato antes de ultrapassar o limiar de arrasto (4px)

        // Cache de diagnósticos de áudio já buscados, chave "video_id|in|out" (somente leitura)
        this.audioDiagCache = {};

        // Estado do bloco "onde estourou" (lista clicável dentro do diagnóstico)
        this._audioDiagLastData = null;
        this._audioDiagMomentsExpanded = false;

        // Etapa 3 (contrato F2): chain_hash por clipe para o GET de acompanhamento do
        // render. O efeito no clipe segue o contrato F3 e NÃO carrega chain_hash, então
        // ele mora aqui, na sessão. Geração por clipe cancela loops de acompanhamento antigos.
        this._audioRenderHashes = {};
        this._audioRenderGeracoes = {};

        // H6: cota do Auphonic decidida pelo SERVIDOR (GET /api/audio/nuvem/cota), com
        // cache curto de sessão para não pingar o servidor a cada redesenho do painel;
        // tamanhos dos WAVs tratados quando a resposta do render os traz.
        this._cotaCacheDados = null;      // última resposta da rota de cota (ou null)
        this._cotaCacheQuando = 0;        // Date.now() da consulta
        this._cotaEmVoo = null;           // dedupe de consultas concorrentes
        this._audioRenderTamanhos = {};   // ref -> tamanho_bytes (quando a resposta trouxer)
        this._fetchCotaDuble = null;      // dublê de transporte para testes
        this._clipboardDuble = null;      // dublê da área de transferência para testes

        // L4: grade de campos ajustáveis da nuvem decidida pelo SERVIDOR
        // (GET /api/audio/nuvem/campos), com cache curto de sessão como a cota;
        // e o que o dono marcou como MANUAL por clipe — só isso sai em algorithms_override.
        this._camposNuvemCache = null;    // lista validada de campos da última boa resposta (ou null)
        this._camposNuvemQuando = 0;      // Date.now() da consulta
        this._camposNuvemEmVoo = null;    // dedupe de consultas concorrentes
        this._fetchCamposDuble = null;    // dublê de transporte para testes
        this._ajustesNuvemManuais = {};   // alvoClipId -> { campo: valor bruto escolhido }
        this._nuvemAjustesAberto = false; // área recolhível começa fechada

        // N2: glossário de áudio decidido pelo SERVIDOR (GET /api/audio/glossario) - a
        // MESMA fonte que alimenta o chat; nada de texto de explicação vivendo aqui.
        // Cache curto de sessão como a cota/campos; sem resposta boa, os ícones (i)
        // simplesmente não existem e o painel segue inteiro.
        this._glossarioCache = null;      // mapa chave -> entrada validada da última boa resposta
        this._glossarioQuando = 0;        // Date.now() da consulta
        this._glossarioEmVoo = null;      // dedupe de consultas concorrentes
        this._fetchGlossarioDuble = null; // dublê de transporte para testes
        this._explicaAberta = null;       // { chave, painel } do ÚNICO painel aberto (ou null)

        // F4: o player registra falha da fonte tratada; a UI devolve o A/B para Original.
        STATE.on("fonteAudioTratadaIndisponivel", (registro) => this._refletirFalhaFonteTratada(registro));

        // Modo de edição simultânea / sincronizada de ajustes de todos os cortes da mesma mídia
        this.syncMediaCutsMode = false;

        this._fetchAudioAutoDuble = null;
        this.dragStartKeyframes = undefined;
        this.dragPartnerStartKeyframes = undefined;
        this.faixaControlador = this._criarFaixaControlador();
        if (this.renderer && this.faixaControlador) {
            this.renderer.faixaInteracaoEstado = this.faixaControlador.estado;
        }
        
        // Posição do mouse
        this.mouseX = 0;
        this.mouseY = 0;
        this._lastHoverCanvasPos = null;

        // Rastreamento para temporizador do hover preview
        this.hoverTimer = null;
        this.hoverLastX = 0;
        this.hoverLastY = 0;
        this.hoverLastTime = 0;
        this.hoverLastClipId = null;

        // Guarda referências bound para permitir remoção
        this.boundMouseDown = (e) => this.onMouseDown(e);
        this.boundMouseMove = (e) => this.onMouseMove(e);
        this.boundMouseUp = (e) => this.onMouseUp(e);
        this.boundDblClick = (e) => this.onDblClick(e);
        this.boundContextMenu = (e) => this.onContextMenu(e);
        this.boundWheel = (e) => this.onWheel(e);
        this.boundMouseLeave = () => {
            this._lastHoverCanvasPos = null;
            if (this.faixaControlador && this.faixaControlador.limparHover() && this.renderer) {
                this.renderer.requestRedraw();
            }
            this.hideMarkerTooltip();
            this.hideFadeTooltip();
            this.hideSlipTooltip();
            this.hideTransitionTooltip();
            if (TIMELINE_STATE.hoveredTransitionId) {
                TIMELINE_STATE.hoveredTransitionId = null;
                if (this.renderer) this.renderer.requestRedraw();
            }
            if (TIMELINE_STATE.hoveredMarkerId !== null) {
                TIMELINE_STATE.hoveredMarkerId = null;
                if (this.renderer) this.renderer.requestRedraw();
            }
            if (TIMELINE_STATE.hoveredFadeHandle !== null) {
                TIMELINE_STATE.hoveredFadeHandle = null;
                if (this.renderer) this.renderer.requestRedraw();
            }
            if (this.renderer && this.renderer.bladeGuide) {
                this.renderer.bladeGuide = null;
                this.renderer.requestRedraw();
            }
            if (this.renderer && this.renderer.rollingGuide) {
                this.renderer.rollingGuide = null;
                this.renderer.requestRedraw();
            }
            if (this.renderer && this.renderer.hoveredGap) {
                this.renderer.hoveredGap = null;
                this.renderer.requestRedraw();
            }
            this.hideRollingTooltip();
            this.hideHoverPreview();
        };
        this.boundWindowBlur = () => {
            if (this.dragState) {
                if (this.dragState === "slip" || this.dragState === "slide" || this.dragState === "rolling" || this.dragState === "drag-selection" || this.dragState === "drag-clip" || this.dragState === "transition-resize") {
                    TIMELINE_HISTORY.commit();
                    STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
                }
                this.dragState = null;
                this.draggedClipId = null;
                this.resizingTransition = null;
                this.transitionResizeEdge = null;
            }
            this.hideMarkerTooltip();
            this.hideFadeTooltip();
            this.hideSlipTooltip();
            this.hideSlideTooltip();
            this.hideRollingTooltip();
            this.hideTransitionTooltip();
            this.hideHoverPreview();
            if (this.renderer) this.renderer.requestRedraw();
        };
        this.boundWindowMouseMove = (e) => {
            if (this.dragState) {
                this.onMouseMove(e);
                return;
            }
            if (this.isMarkerTooltipActive && !this.dragState && this.canvas) {
                const rect = this.canvas.getBoundingClientRect();
                if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
                    this.hideMarkerTooltip();
                    if (TIMELINE_STATE.hoveredMarkerId !== null) {
                        TIMELINE_STATE.hoveredMarkerId = null;
                        if (this.renderer) this.renderer.requestRedraw();
                    }
                }
            }
        };
        this.boundKeyDown = (e) => this.onKeyDown(e);
        this.boundKeyUp = (e) => this.onKeyUp(e);
        this.boundDragOver = (e) => {
            const dragMedia = STATE.activeDragMedia;
            const hasMedia = Boolean(
                dragMedia || 
                (e.dataTransfer && (
                    e.dataTransfer.types.includes("application/x-capiau-media") || 
                    e.dataTransfer.types.includes("Files")
                ))
            );
            if (!hasMedia) {
                return; // Ignora eventos de arrasto espúrios nativos do navegador
            }
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
            const { y, frame, track } = this.getCoordinates(e.clientX, e.clientY);

            // Replace Edit com Alt (Task 9): realce do clipe alvo sob o cursor em vez
            // do fantasma de inserção — a mídia arrastada substitui o conteúdo do clipe
            // preservando duração exata, efeitos (Ken Burns) e cor.
            if (e.altKey) {
                const replaceHit = this.findClipAt(Math.max(0, frame), track, y);
                if (replaceHit && replaceHit.type === "clip") {
                    this.entradaPrevia = null;
                    this.renderReplaceDragIndicator(replaceHit.data);
                    return;
                }
            }

            const fps = (TIMELINE_STATE && TIMELINE_STATE.fps) ? TIMELINE_STATE.fps : 24;
            const durationSec = dragMedia?.effectiveDuration || dragMedia?.duration || 5.0;
            const entrada = this.calcularEntrada(e, dragMedia || {}, Math.max(1, secondsToFrames(durationSec, fps)));
            this.entradaPrevia = entrada;
            if (this.renderer) {
                this.renderer.activeSnapFrame = entrada ? entrada.guia : null;
                this.renderer.dropIndicator = entrada && {
                    ...entrada,
                    type: "entrada",
                    rotulo: rotuloEntrada(entrada),
                    title: dragMedia?.title || dragMedia?.name || dragMedia?.filename || ""
                };
                this.renderer.requestRedraw();
            }
        };
        this.boundDragLeave = () => {
            this.entradaPrevia = null;
            if (this.renderer) {
                this.renderer.activeSnapFrame = null;
                this.renderer.dropIndicator = null;
                this.renderer.requestRedraw();
            }
        };
        this.boundWindowDragEnd = () => {
            STATE.activeDragMedia = null;
            this.entradaPrevia = null;
            if (this.renderer) {
                this.renderer.activeSnapFrame = null;
                this.renderer.dropIndicator = null;
                this.renderer.requestRedraw();
            }
        };
        this.boundDrop = (e) => this.onDrop(e);

        this.init();
    }

    /**
     * Resolve a melhor pista de destino para uma mídia sendo arrastada.
     * Trata áreas vazias abaixo das pistas, desvios de pistas de áudio/texto e pistas travadas.
     */
    resolveDropTrack(track, y, mediaType = "video") {
        if (!window.TIMELINE_STATE) return "V1";
        const allVideoTracks = (TIMELINE_STATE.getVideoTracks ? TIMELINE_STATE.getVideoTracks() : TIMELINE_STATE.tracks.filter(t => t.kind === "video"));
        const unlockedVideoTracks = allVideoTracks.filter(t => !t.locked);
        const videoTracks = unlockedVideoTracks.filter(t => !t.hidden);
        const usableVideoTracks = videoTracks.length > 0 ? videoTracks : unlockedVideoTracks;
        const defaultVideoTrack = usableVideoTracks.find(t => t.id === "V1") || usableVideoTracks[0] || null;

        if (mediaType === "audio") {
            const allAudioTracks = (TIMELINE_STATE.getAudioTracks ? TIMELINE_STATE.getAudioTracks() : TIMELINE_STATE.tracks.filter(t => t.kind === "audio"));
            const unlockedAudioTracks = allAudioTracks.filter(t => !t.locked);
            const audioTracks = unlockedAudioTracks.filter(t => !t.hidden);
            const usableAudioTracks = audioTracks.length > 0 ? audioTracks : unlockedAudioTracks;
            if (track) {
                const t = TIMELINE_STATE.getTrack(track);
                if (t && t.kind === "audio" && !t.locked) return t.id;
            }
            return usableAudioTracks[0] ? usableAudioTracks[0].id : null;
        }

        if (!defaultVideoTrack) return null;

        // Para vídeo ou foto: se o cursor estiver sobre uma pista de vídeo válida e destravada
        if (track) {
            const t = TIMELINE_STATE.getTrack(track);
            if (t && t.kind === "video" && !t.locked) return t.id;
        }

        // Se track é nulo (por exemplo, cursor abaixo de todas as pistas ou na régua)
        if (y !== undefined && y !== null && this.renderer) {
            const lanes = this.renderer.getTrackLanes().filter(l => l.track.kind === "video" && !l.track.locked);
            if (lanes.length > 0) {
                let closestLane = lanes[0];
                let minDiff = Math.abs(y - (lanes[0].top + lanes[0].height / 2));
                for (let i = 1; i < lanes.length; i++) {
                    const diff = Math.abs(y - (lanes[i].top + lanes[i].height / 2));
                    if (diff < minDiff) {
                        minDiff = diff;
                        closestLane = lanes[i];
                    }
                }
                if (closestLane) return closestLane.track.id;
            }
        }

        // Se for broll e V2 existir e estiver disponível
        const dragMedia = STATE.activeDragMedia;
        if (dragMedia && dragMedia.video_type === "broll") {
            const v2 = videoTracks.find(t => t.id === "V2");
            if (v2) return v2.id;
        }

        return defaultVideoTrack.id;
    }

    /**
     * Como a mídia arrastada entra se for solta aqui (ver decidirEntrada). null = nenhuma pista a recebe.
     * A prévia e a soltura chamam este mesmo método.
     */
    calcularEntrada(e, midia, duracao) {
        const { y, frame, track } = this.getCoordinates(e.clientX, e.clientY);
        const tipo = midia.type || "video";
        const temSom = tipo === "video" && midia.kind !== "color_matte" && midia.kind !== "adjustment";
        const pistaSob = track ? TIMELINE_STATE.getTrack(track) : null;
        const soSom = tipo === "audio" || (temSom && pistaSob?.kind === "audio" && !pistaSob.locked);
        const pista = this.resolveDropTrack(track, y, soSom ? "audio" : tipo);
        if (!pista || TIMELINE_STATE.isTrackLocked(pista)) return null;

        const lane = this.renderer?.getLane?.(pista);
        const comIma = TIMELINE_STATE.snappingEnabled && !e.altKey;
        const modoBarra = { ripple: "empurrar", overwrite: "sobrescrever" }[TIMELINE_STATE.dragCollisionMode] || null;
        const forcado = e.shiftKey ? "sobrescrever" : ((e.ctrlKey || e.metaKey) ? "empurrar" : modoBarra);
        const pistaDaFala = midia.pistaAudio && TIMELINE_STATE.getTrack(midia.pistaAudio);

        const entrada = decidirEntrada({
            quadro: frame,
            duracao,
            yRel: lane ? (y - lane.top) / lane.height : 0.5,
            pista,
            soSom,
            temSom,
            pistaSom: pistaDaFala && !pistaDaFala.locked ? pistaDaFala.id : TIMELINE_STATE.pairedAudioTrackId(pista),
            cortes: STATE.activeTimelineCuts || [],
            pistas: TIMELINE_STATE.tracks || [],
            zoom: TIMELINE_STATE.zoom || 0.5,
            forcado,
            iman: comIma ? (q) => this.snapClip(q, duracao, 8).snappedStart : undefined,
            anterior: this.entradaPrevia
        });
        const guia = comIma ? this.snapClip(entrada.quadro, duracao, 1).snapGuideFrame : null;
        return { ...entrada, forcado: Boolean(forcado), guia };
    }

    /**
     * Retorna a string de cursor CSS correspondente à ferramenta e estado da tecla Shift.
     */
    getTrackSelectCursor(tool, isShift = false) {
        if (tool === "track-forward") {
            return isShift ? CURSOR_TRACK_FORWARD_SINGLE : CURSOR_TRACK_FORWARD_ALL;
        } else if (tool === "track-backward") {
            return isShift ? CURSOR_TRACK_BACKWARD_SINGLE : CURSOR_TRACK_BACKWARD_ALL;
        }
        return "default";
    }

    /**
     * Retorna a string de cursor CSS para a Ferramenta Lâmina (Blade Tool).
     */
    getBladeCursor(isShift = false) {
        return isShift ? CURSOR_BLADE_ALL : CURSOR_BLADE_SINGLE;
    }

    /**
     * Retorna a string de cursor CSS para a Ferramenta Slip (Deslizar Conteúdo Interno).
     */
    getSlipCursor() {
        return CURSOR_SLIP;
    }

    /**
     * Retorna a string de cursor CSS para a Ferramenta Slide (Deslizar Posição na Timeline).
     */
    getSlideCursor() {
        return CURSOR_SLIDE;
    }

    /**
     * Retorna a string de cursor CSS para a Ferramenta Rolling Edit (Corte Contínuo Adjacente).
     */
    getRollingCursor() {
        return CURSOR_ROLLING;
    }

    /**
     * Retorna a string de cursor CSS para a Ferramenta Esticar / Comprimir Taxa (Rate Stretch).
     */
    getRateStretchCursor(edge = "right") {
        return edge === "left" ? CURSOR_RATE_STRETCH_LEFT : CURSOR_RATE_STRETCH_RIGHT;
    }

    init() {
        if (!this.canvas) return;
        const win = this.canvas.ownerDocument?.defaultView || window;

        // Mouse Listeners
        this.canvas.addEventListener("mousedown", this.boundMouseDown);
        this.canvas.addEventListener("mousemove", this.boundMouseMove);
        this.canvas.addEventListener("dblclick", this.boundDblClick);
        this.canvas.addEventListener("contextmenu", this.boundContextMenu);
        this.canvas.addEventListener("mouseup", this.boundMouseUp);
        win.addEventListener("mouseup", this.boundMouseUp);
        window.addEventListener("mouseup", this.boundMouseUp);
        document.addEventListener("mouseup", this.boundMouseUp);
        win.addEventListener("mousemove", this.boundWindowMouseMove);
        this.canvas.addEventListener("wheel", this.boundWheel, { passive: false });
        const doc = this.canvas ? (this.canvas.ownerDocument || document) : document;
        const headersSidebar = doc.getElementById("timeline-headers-sidebar");
        if (headersSidebar) {
            headersSidebar.removeEventListener("wheel", this.boundWheel);
            headersSidebar.addEventListener("wheel", this.boundWheel, { passive: false });
        }
        this.canvas.addEventListener("mouseleave", this.boundMouseLeave);

        // Arrastar-e-soltar de mídias da biblioteca para a timeline
        this.canvas.addEventListener("dragover", this.boundDragOver);
        this.canvas.addEventListener("dragleave", this.boundDragLeave);
        this.canvas.addEventListener("drop", this.boundDrop);
        win.addEventListener("dragend", this.boundWindowDragEnd);
        window.addEventListener("dragend", this.boundWindowDragEnd);
        document.addEventListener("dragend", this.boundWindowDragEnd);

        // Keyboard Listener global
        win.addEventListener("keydown", this.boundKeyDown);
        win.addEventListener("keyup", this.boundKeyUp);
        win.addEventListener("blur", this.boundWindowBlur);
        window.addEventListener("blur", this.boundWindowBlur);

        // Ouvir mudança de abas no painel esquerdo para atualizar ajustes
        STATE.on("leftTabChanged", (tabId) => {
            if (tabId === "tab-adjustments") {
                this.refreshClipInspector();
            }
        });

        // Ouvir restauração do histórico (undo/redo) para sincronizar o painel
        STATE.on("timelineRestored", () => {
            const doc = this.canvas ? this.canvas.ownerDocument : document;
            const modalMarker = doc.getElementById("modal-edit-marker");
            if (modalMarker && modalMarker.style.display !== "none") {
                const markerId = modalMarker.dataset.markerId;
                if (!markerId || !TIMELINE_STATE.getMarker(markerId)) {
                    modalMarker.style.display = "none";
                }
            }
            this.refreshClipInspector();
            if (this.renderer) {
                this.renderer.requestRedraw();
            }
        });

        // Inicializa a barra de ferramentas e pesquisa semântica da aba de Ajustes
        this.initAdjustmentsToolbar();

        // Inicializa os botões de ferramentas da timeline (V, T, Shift+T)
        this.initToolsToolbar();
    }

    removeListeners() {
        if (!this.canvas) return;
        const win = this.canvas.ownerDocument.defaultView || window;
        this.canvas.removeEventListener("mousedown", this.boundMouseDown);
        this.canvas.removeEventListener("mousemove", this.boundMouseMove);
        this.canvas.removeEventListener("dblclick", this.boundDblClick);
        this.canvas.removeEventListener("contextmenu", this.boundContextMenu);
        this.canvas.removeEventListener("mouseup", this.boundMouseUp);
        win.removeEventListener("mouseup", this.boundMouseUp);
        window.removeEventListener("mouseup", this.boundMouseUp);
        document.removeEventListener("mouseup", this.boundMouseUp);
        win.removeEventListener("mousemove", this.boundWindowMouseMove);
        this.canvas.removeEventListener("wheel", this.boundWheel);
        const headersSidebar = this.canvas.ownerDocument.getElementById("timeline-headers-sidebar");
        if (headersSidebar) {
            headersSidebar.removeEventListener("wheel", this.boundWheel);
        }
        this.canvas.removeEventListener("mouseleave", this.boundMouseLeave);
        this.canvas.removeEventListener("dragover", this.boundDragOver);
        this.canvas.removeEventListener("dragleave", this.boundDragLeave);
        this.canvas.removeEventListener("drop", this.boundDrop);
        win.removeEventListener("dragend", this.boundWindowDragEnd);
        window.removeEventListener("dragend", this.boundWindowDragEnd);
        document.removeEventListener("dragend", this.boundWindowDragEnd);
        win.removeEventListener("keydown", this.boundKeyDown);
        win.removeEventListener("keyup", this.boundKeyUp);
        win.removeEventListener("blur", this.boundWindowBlur);
        window.removeEventListener("blur", this.boundWindowBlur);
    }

    setCanvas(canvas) {
        if (!canvas) return;
        this.removeListeners();
        this.canvas = canvas;
        this.init();
    }

    /**
     * Mapeia coordenadas x/y relativas ao canvas para frame e track (dinâmico multipista).
     */
    getCoordinates(clientX, clientY) {
        const rect = this.canvas.getBoundingClientRect();
        const x = clientX - rect.left;
        const y = clientY - rect.top;

        const frame = Math.round(TIMELINE_STATE.scrollLeftFrame + (x / TIMELINE_STATE.zoom));

        const trackObj = this.renderer.getTrackAtY(y);
        const track = trackObj ? trackObj.id : null;

        return { x, y, frame, track, trackObj };
    }

    /**
     * Encontra qual clipe (comum ou ghost) está sob o mouse.
     */
    findClipAt(frame, track, y = null) {
        if (!track) return null;

        const trackObj = TIMELINE_STATE.getTrack(track);
        const cuts = STATE.activeTimelineCuts;

        // Pista de IA: hit-test somente nos ghost clips (INSERT/REPLACE)
        if (trackObj && trackObj.kind === "ai") {
            const ghost = TIMELINE_STATE.ghostTrack.find(g =>
                g.action !== "DELETE" &&
                frame >= g.timelineStartFrame &&
                frame <= g.timelineStartFrame + Math.max(g.outFrame - g.inFrame, Math.round(20 / TIMELINE_STATE.zoom))
            );
            if (ghost) return { type: "ghost", data: ghost };
            return null;
        }

        // Ghosts de DELETE são desenhados sobre o clipe alvo na pista original
        const deleteGhost = TIMELINE_STATE.ghostTrack.find(g => {
            if (g.action !== "DELETE" || !g.targetClipId) return false;
            const target = cuts.find(c => c.id === g.targetClipId);
            return target && target.track === track &&
                frame >= g.timelineStartFrame &&
                frame <= g.timelineStartFrame + (g.outFrame - g.inFrame);
        });
        if (deleteGhost) return { type: "ghost", data: deleteGhost };

        const clip = cuts.find(c => c.track === track && frame >= c.timelineStartFrame && frame <= c.timelineStartFrame + (c.outFrame - c.inFrame));
        if (clip) return { type: "clip", data: clip };

        return null;
    }

    /**
     * Calcula a interseção matemática de uma caixa AABB com clipes e marcadores da timeline.
     * @param {{ x1: number, x2: number, y1: number, y2: number }} box Coordenadas da caixa em pixels de canvas.
     * @returns {{ clipIds: string[], markerIds: string[] }}
     */
    computeMarqueeIntersections(box) {
        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const cuts = STATE.activeTimelineCuts || [];
        const markers = TIMELINE_STATE.getMarkersSorted ? TIMELINE_STATE.getMarkersSorted() : (TIMELINE_STATE.markers || []);

        const minX = Math.min(box.x1, box.x2);
        const maxX = Math.max(box.x1, box.x2);
        const minY = Math.min(box.y1, box.y2);
        const maxY = Math.max(box.y1, box.y2);

        const intersectedClipIds = new Set();
        const intersectedMarkerIds = new Set();

        // 1. Interseção com clipes (considera faixa de tempo e geometria vertical da pista, ignorando pistas travadas)
        for (const cut of cuts) {
            if (TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(cut.track)) continue;
            const lane = this.renderer ? this.renderer.getLane(cut.track) : null;
            if (!lane || (lane.track && (lane.track.hidden || lane.track.locked))) continue;

            const clipX1 = (cut.timelineStartFrame - scrollLeft) * zoom;
            const clipWidth = (cut.outFrame - cut.inFrame) * zoom;
            const clipX2 = clipX1 + clipWidth;
            const clipY1 = lane.top;
            const clipY2 = lane.top + lane.height;

            // AABB 2D Overlap
            const overlapX = clipX1 < maxX && clipX2 > minX;
            const overlapY = clipY1 < maxY && clipY2 > minY;

            if (overlapX && overlapY) {
                intersectedClipIds.add(cut.id);
            }
        }

        // 2. Interseção com marcadores (clip markers e ruler markers)
        for (const marker of markers) {
            const markerX = (marker.frame - scrollLeft) * zoom;
            let markerY1 = 0;
            let markerY2 = this.renderer ? this.renderer.rulerHeight : 30;

            if (marker.clipId) {
                const cut = cuts.find(c => String(c.id) === String(marker.clipId));
                if (cut) {
                    if (TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(cut.track)) continue;
                    const lane = this.renderer ? this.renderer.getLane(cut.track) : null;
                    if (lane) {
                        markerY1 = lane.top;
                        markerY2 = lane.top + 14;
                    }
                }
            }

            const mOverlapX = (markerX + 5 >= minX) && (markerX - 5 <= maxX);
            const mOverlapY = (markerY2 >= minY) && (markerY1 <= maxY);

            if (mOverlapX && mOverlapY) {
                intersectedMarkerIds.add(marker.id);
            }
        }

        return {
            clipIds: Array.from(intersectedClipIds),
            markerIds: Array.from(intersectedMarkerIds)
        };
    }

    /**
     * Verifica se o mouse está sobre a borda esquerda ou direita de um clipe para trim.
     */
    checkTrimZone(x, clip) {
        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        
        const startX = (clip.timelineStartFrame - scrollLeft) * zoom;
        const endX = startX + (clip.outFrame - clip.inFrame) * zoom;
        
        const tolerance = 6; // tolerância em pixels nas bordas
        
        if (Math.abs(x - startX) <= tolerance) return "left";
        if (Math.abs(x - endX) <= tolerance) return "right";
        return null;
    }

    /**
     * Encontra uma costura/emenda entre dois clipes contíguos na pista informada, dentro da tolerância em pixels.
     * @param {number} x Coordenada X do mouse no canvas.
     * @param {string} track ID da pista.
     * @returns {{ leftClip: Object, rightClip: Object, seamX: number, seamFrame: number, track: string }|null}
     */
    getRollingHit(x, track, tolerance = 8) {
        if (!track) return null;
        const trackObj = TIMELINE_STATE.getTrack(track);
        if (trackObj && (trackObj.locked || trackObj.kind === "ai")) return null;

        const cuts = STATE.activeTimelineCuts || [];
        const trackCuts = cuts.filter(c => c.track === track);
        if (trackCuts.length < 2) return null;

        trackCuts.sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));

        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const tol = (typeof tolerance === "number") ? tolerance : 8;

        for (let i = 0; i < trackCuts.length - 1; i++) {
            const clipA = trackCuts[i];
            const clipB = trackCuts[i + 1];
            const endFrameA = (clipA.timelineStartFrame || 0) + ((clipA.outFrame || 0) - (clipA.inFrame || 0));
            const startFrameB = (clipB.timelineStartFrame || 0);

            const endXA = (endFrameA - scrollLeft) * zoom;
            const startXB = (startFrameB - scrollLeft) * zoom;

            // Clipes são considerados contíguos se a distância for <= 1 frame ou visualmente contíguos (<= 2px)
            if (Math.abs(startFrameB - endFrameA) <= 1 || Math.abs(startXB - endXA) <= 2) {
                const seamX = (endXA + startXB) / 2;
                if (Math.abs(x - seamX) <= tol) {
                    return {
                        leftClip: clipA,
                        rightClip: clipB,
                        seamX,
                        seamFrame: startFrameB,
                        track
                    };
                }
            }
        }
        return null;
    }

    /**
     * Determina com precisão de pixel qual clipe e borda estão sob o cursor para trim,
     * resolvendo a fronteira exata entre clipes adjacentes (unidos).
     * @param {number} x Coordenada X no canvas em pixels
     * @param {string} track ID da pista
     * @returns {{ clip: object, edge: "left"|"right", isUnited: boolean, activeSide: "left"|"right" } | null}
     */
    getTrimHit(x, track) {
        if (!track) return null;
        const trackObj = TIMELINE_STATE.getTrack(track);
        if (trackObj && (trackObj.locked || trackObj.kind === "ai")) return null;

        const cuts = STATE.activeTimelineCuts || [];
        const trackCuts = cuts.filter(c => c.track === track);
        if (trackCuts.length === 0) return null;

        // Ordena por início na timeline
        trackCuts.sort((a, b) => a.timelineStartFrame - b.timelineStartFrame);

        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const tolerance = 6; // tolerância em pixels

        // 1. Procura primeiro por costuras/junções entre clipes unidos
        for (let i = 0; i < trackCuts.length - 1; i++) {
            const clipA = trackCuts[i];
            const clipB = trackCuts[i + 1];
            const endFrameA = clipA.timelineStartFrame + (clipA.outFrame - clipA.inFrame);
            const startFrameB = clipB.timelineStartFrame;

            const endXA = (endFrameA - scrollLeft) * zoom;
            const startXB = (startFrameB - scrollLeft) * zoom;

            // Clipes unidos se a distância for <= 1 frame ou visualmente contíguos (<= 2px)
            if (Math.abs(startFrameB - endFrameA) <= 1 || Math.abs(startXB - endXA) <= 2) {
                const seamX = (endXA + startXB) / 2;
                if (Math.abs(x - seamX) <= tolerance) {
                    if (x < seamX) {
                        // Cursor à esquerda da costura: manipula clipe da esquerda (Clip A, borda right)
                        return {
                            clip: clipA,
                            edge: "right",
                            isUnited: true,
                            activeSide: "left"
                        };
                    } else {
                        // Cursor à direita da costura: manipula clipe da direita (Clip B, borda left)
                        return {
                            clip: clipB,
                            edge: "left",
                            isUnited: true,
                            activeSide: "right"
                        };
                    }
                }
            }
        }

        // 2. Se não estiver em uma costura unida, verifica bordas isoladas
        let closest = null;
        let minDistance = Infinity;

        for (const clip of trackCuts) {
            const startX = (clip.timelineStartFrame - scrollLeft) * zoom;
            const endX = (clip.timelineStartFrame + (clip.outFrame - clip.inFrame) - scrollLeft) * zoom;

            const distStart = Math.abs(x - startX);
            if (distStart <= tolerance && distStart < minDistance) {
                minDistance = distStart;
                closest = {
                    clip: clip,
                    edge: "left",
                    isUnited: false,
                    activeSide: "right"
                };
            }

            const distEnd = Math.abs(x - endX);
            if (distEnd <= tolerance && distEnd < minDistance) {
                minDistance = distEnd;
                closest = {
                    clip: clip,
                    edge: "right",
                    isUnited: false,
                    activeSide: "left"
                };
            }
        }

        return closest;
    }

    /**
     * Retorna a string de cursor CSS correspondente para trim.
     * Quando há dois clipes unidos, retorna o cursor com a ponta de seta esquerda ou direita
     * pintada de ciano elétrico indicando qual vídeo será manipulado.
     * @param {"left"|"right"} activeSide Lado do clipe manipulado ("left" ou "right")
     * @param {boolean} isUnited Se o clipe está unido a outro na costura
     * @returns {string} String do cursor CSS
     */
    getTrimCursor(activeSide, isUnited = true) {
        if (!isUnited) {
            return CURSOR_TRIM_BIDIRECTIONAL;
        }
        return activeSide === "left" ? CURSOR_TRIM_LEFT : CURSOR_TRIM_RIGHT;
    }

    /**
     * Verifica se as coordenadas x e y relativas ao canvas coincidem com
     * manipuladores de Fade In / Fade Out (duração ou curva) ou área do fade.
     */
    checkFadeZone(x, y, clip, includeArea = false) {
        if (!clip) return null;
        if (TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(clip.track)) return null;
        const lane = this.renderer.getLane(clip.track);
        if (!lane || (lane.track && lane.track.locked)) return null;

        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const fps = TIMELINE_STATE.fps || 24;

        const startX = (clip.timelineStartFrame - scrollLeft) * zoom;
        const durFrames = clip.outFrame - clip.inFrame;
        const width = durFrames * zoom;
        const clipDurS = durFrames / fps;
        const clipY = lane.top;
        const clipHeight = lane.height;

        // Se fora do bloco vertical do clipe
        if (y < clipY || y > clipY + clipHeight) return null;
        // Se fora horizontalmente com margem
        if (x < startX - 4 || x > startX + width + 4) return null;

        const effects = clip.effects || [];
        const fadeInEff = effects.find(e => e.type === "crossfade" && e.side === "in" && !e.disabled && !e.transitionId);
        const fadeOutEff = effects.find(e => e.type === "crossfade" && e.side === "out" && !e.disabled && !e.transitionId);

        const fadeInDur = fadeInEff ? Math.min(clipDurS, Math.max(0, fadeInEff.duration_s || 0)) : 0;
        const fadeOutDur = fadeOutEff ? Math.min(clipDurS - fadeInDur, Math.max(0, fadeOutEff.duration_s || 0)) : 0;

        const wIn = Math.min(width, fadeInDur * fps * zoom);
        const wOut = Math.min(width - wIn, fadeOutDur * fps * zoom);

        // 1. Ponto de tensão central (Curva Fade In)
        if (fadeInDur > 0 && wIn >= 16) {
            const factorMid = evaluateFadeCurve(0.5, fadeInEff.curve || "linear", fadeInEff.tension || 0);
            const pxMid = startX + 0.5 * wIn;
            const pyMid = clipY + (1 - factorMid) * (clipHeight - 4) + 2;
            const dist = Math.hypot(x - pxMid, y - pyMid);
            if (dist <= 8) {
                return { side: "in", type: "curve", clip, effect: fadeInEff };
            }
        }

        // 2. Ponto de tensão central (Curva Fade Out)
        if (fadeOutDur > 0 && wOut >= 16) {
            const factorMid = evaluateFadeCurve(0.5, fadeOutEff.curve || "linear", fadeOutEff.tension || 0);
            const pxMid = (startX + width - wOut) + 0.5 * wOut;
            const pyMid = clipY + (1 - factorMid) * (clipHeight - 4) + 2;
            const dist = Math.hypot(x - pxMid, y - pyMid);
            if (dist <= 8) {
                return { side: "out", type: "curve", clip, effect: fadeOutEff };
            }
        }

        // 3. Puxador de duração Fade In (ou affordance de canto no topo-esquerdo)
        if (y <= clipY + 12) {
            if (fadeInDur > 0) {
                const handleX = startX + wIn;
                if (Math.abs(x - handleX) <= 6) {
                    return { side: "in", type: "duration", clip, effect: fadeInEff };
                }
            } else {
                // Canto superior esquerdo inicial
                if (x >= startX - 2 && x <= startX + 10) {
                    return { side: "in", type: "duration", clip, effect: null };
                }
            }
        }

        // 4. Puxador de duração Fade Out (ou affordance de canto no topo-direito)
        if (y <= clipY + 12) {
            if (fadeOutDur > 0) {
                const handleX = startX + width - wOut;
                if (Math.abs(x - handleX) <= 6) {
                    return { side: "out", type: "duration", clip, effect: fadeOutEff };
                }
            } else {
                // Canto superior direito final
                if (x >= startX + width - 10 && x <= startX + width + 2) {
                    return { side: "out", type: "duration", clip, effect: null };
                }
            }
        }

        // 5. Área interna da rampa de fade (quando includeArea for true, ex: menu de contexto)
        if (includeArea) {
            if (fadeInDur > 0 && x >= startX && x <= startX + wIn) {
                return { side: "in", type: "area", clip, effect: fadeInEff };
            }
            if (fadeOutDur > 0 && x >= startX + width - wOut && x <= startX + width) {
                return { side: "out", type: "area", clip, effect: fadeOutEff };
            }
        }

        return null;
    }

    /**
     * Verifica se as coordenadas (x, y) atingem a cabeça/puxador superior do Playhead.
     */
    checkHitPlayheadHead(x, y) {
        if (y > 14) return false;
        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const playheadX = (TIMELINE_STATE.playheadFrame - scrollLeft) * zoom;
        return Math.abs(x - playheadX) <= 7;
    }

    /**
     * Verifica se as coordenadas (x, y) atingem o ponto IN na régua, considerando prioridades.
     */
    checkHitMarkIn(x, y, isAlt = false) {
        const inF = TIMELINE_STATE.inFrame;
        if (inF === null) return false;
        if (y >= (this.renderer ? this.renderer.rulerHeight : 30)) return false;

        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const inX = (inF - scrollLeft) * zoom;

        // Se está na proximidade do colchete IN
        const isNearIn = Math.abs(x - inX) <= 8;
        if (!isNearIn) return false;

        const playheadX = (TIMELINE_STATE.playheadFrame - scrollLeft) * zoom;
        const isPlayheadCoincident = Math.abs(playheadX - inX) <= 7;

        if (isPlayheadCoincident) {
            // Se Alt está pressionado, captura a alça do IN
            if (isAlt) {
                return true;
            }
            // Sem Alt: a cabeça no topo (y <= 12) é reservada exclusivamente para a agulha (playhead)
            if (y <= 12 && Math.abs(x - playheadX) <= 6) {
                return false;
            }
            // Na parte inferior da régua (y > 12) ou na aba lateral do colchete à direita (inX a inX + 9)
            return (y > 12 && Math.abs(x - inX) <= 8) || (x >= inX + 2 && x <= inX + 9 && y <= 16);
        }

        return true;
    }

    /**
     * Verifica se as coordenadas (x, y) atingem o ponto OUT na régua, considerando prioridades.
     */
    checkHitMarkOut(x, y, isAlt = false) {
        const outF = TIMELINE_STATE.outFrame;
        if (outF === null) return false;
        if (y >= (this.renderer ? this.renderer.rulerHeight : 30)) return false;

        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const outX = (outF - scrollLeft) * zoom;

        // Se está na proximidade do colchete OUT
        const isNearOut = Math.abs(x - outX) <= 8;
        if (!isNearOut) return false;

        const playheadX = (TIMELINE_STATE.playheadFrame - scrollLeft) * zoom;
        const isPlayheadCoincident = Math.abs(playheadX - outX) <= 7;

        if (isPlayheadCoincident) {
            // Se Alt está pressionado, captura a alça do OUT
            if (isAlt) {
                return true;
            }
            // Sem Alt: a cabeça no topo (y <= 12) é reservada exclusivamente para a agulha (playhead)
            if (y <= 12 && Math.abs(x - playheadX) <= 6) {
                return false;
            }
            // Na parte inferior da régua (y > 12) ou na aba lateral do colchete à esquerda (outX - 9 a outX)
            return (y > 12 && Math.abs(x - outX) <= 8) || (x <= outX - 2 && x >= outX - 9 && y <= 16);
        }

        return true;
    }

    onMouseDown(e) {
        window.activeFocusedPlayer = "program";
        this.mouseDownX = e.clientX;
        this.mouseDownY = e.clientY;

        // Se o source estiver maximizado, mostra o program ao interagir com a timeline
        const sourcePanel = document.getElementById("source-player-panel");
        if (sourcePanel && sourcePanel.classList.contains("maximized")) {
            const btnExpandSource = document.getElementById("btn-expand-source");
            if (btnExpandSource) btnExpandSource.click();
            const programPanel = document.getElementById("program-player-panel");
            if (programPanel && !programPanel.classList.contains("maximized")) {
                const btnExpandProgram = document.getElementById("btn-expand-program");
                if (btnExpandProgram) btnExpandProgram.click();
            }
        }

        if (e.button === 0 || e.button === 1) {
            if (typeof e.preventDefault === "function") e.preventDefault();
        }

        // Restaura foco na timeline e desativa foco preso em inputs/sliders/botões
        if (document.activeElement && document.activeElement !== document.body && document.activeElement !== this.canvas) {
            try { document.activeElement.blur(); } catch (_) {}
        }
        if (this.canvas && typeof this.canvas.focus === "function") {
            try { this.canvas.focus(); } catch (_) {}
        }
        
        const { x, y, frame, track } = this.getCoordinates(e.clientX, e.clientY);
        this.hideHoverPreview();
        
        if (track) {
            const hit = this.findClipAt(frame, track, y);
            this.mouseDownClip = hit && hit.type === "clip" ? hit.data : null;
        } else {
            this.mouseDownClip = null;
        }

        if (e.button === 2) {
            // Clique com o botão direito é tratado exclusivamente por onContextMenu.
            if (track) {
                TIMELINE_STATE.selectedTrack = track;
                if (TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(track)) {
                    return;
                }
                const hit = this.findClipAt(frame, track, y);
                if (hit && hit.type === "clip") {
                    if (!TIMELINE_STATE.selectedClipIds || !TIMELINE_STATE.selectedClipIds.has(hit.data.id)) {
                        TIMELINE_STATE.selectClip(hit.data.id, false);
                        TIMELINE_STATE.selectedTrack = track;
                        this.syncPlayerToClip(hit.data);
                        this.refreshClipInspector();
                        if (this.renderer) this.renderer.requestRedraw();
                    }
                }
            }
            return;
        }

        // Com o rolling ativo e o mouse sobre a emenda (mesmo a que tem fusão), o clique é do rolling:
        // arrastar move o corte e leva a fusão junto. Fora da emenda, a fusão segue podendo ser escolhida.
        const rolandoNaEmenda = TIMELINE_STATE.activeTool === "rolling" && !!track && !!this.getRollingHit(x, track, 8);

        // Clique com botão esquerdo em transição de corte
        if (e.button === 0 && track && !rolandoNaEmenda && typeof TIMELINE_STATE.getTransitionHit === "function") {
            const transHit = TIMELINE_STATE.getTransitionHit(track, frame, 4);
            if (transHit) {
                // Se o mouse estiver sobre trimHit de clipe (borda de corte ou extremidade) e a transição NÃO estiver selecionada:
                // Prioriza o corte e arrasto do clipe (trim), sem sequestrar para a transição!
                const trimHit = this.getTrimHit(x, track);
                const isAlreadySelected = TIMELINE_STATE.selectedTransitionId === transHit.transition.id;

                if (trimHit && !isAlreadySelected && transHit.edge !== "body") {
                    // Deixa passar para o fluxo normal de trim do clipe abaixo
                } else {
                    TIMELINE_STATE.selectedTransitionId = transHit.transition.id;
                    TIMELINE_STATE.clearClipSelection();
                    TIMELINE_STATE.clearSelectedGap();

                    if (transHit.edge === "left" || transHit.edge === "right") {
                        this.dragState = "transition-resize";
                        this.resizingTransition = transHit.transition;
                        this.transitionResizeEdge = transHit.edge; // "left" ou "right"
                        this.transitionResizeStartMouseX = e.clientX;
                        this.transitionResizeStartHalfA = transHit.transition.halfAFrames !== undefined 
                            ? transHit.transition.halfAFrames 
                            : Math.round((transHit.transition.durationFrames || 24) / 2);
                        this.transitionResizeStartHalfB = transHit.transition.halfBFrames !== undefined 
                            ? transHit.transition.halfBFrames 
                            : Math.round((transHit.transition.durationFrames || 24) / 2);
                        TIMELINE_HISTORY.begin();
                        if (this.canvas) this.canvas.style.cursor = CURSOR_TRANSITION_RESIZE;
                        this.showTransitionTooltip(e.clientX, e.clientY, transHit.transition, e.altKey);
                    }

                    if (this.renderer) this.renderer.requestRedraw();
                    return;
                }
            }
        }
        if (e.button === 0 && TIMELINE_STATE.selectedTransitionId) {
            TIMELINE_STATE.selectedTransitionId = null;
            if (this.renderer) this.renderer.requestRedraw();
        }
        
        // 1. Clique na régua de tempo (In/Out Drag, Scrubbing, Drag de Marcador, Mover Playhead)
        if (y < this.renderer.rulerHeight) {
            const zoom = TIMELINE_STATE.zoom;
            const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
            const inF = TIMELINE_STATE.inFrame;
            const outF = TIMELINE_STATE.outFrame;

            const inX = (inF !== null) ? (inF - scrollLeft) * zoom : null;
            const outX = (outF !== null) ? (outF - scrollLeft) * zoom : null;

            // Prioridade 1: Cabeça da agulha de reprodução (Playhead) no topo da régua
            if (!e.altKey && this.checkHitPlayheadHead(x, y)) {
                this.dragState = "scrub";
                if (this.canvas) this.canvas.style.cursor = CURSOR_PLAYHEAD;
                this.updatePlayhead(TIMELINE_STATE.playheadFrame);
                this.hideMarkerTooltip();
                if (this.renderer) this.renderer.requestRedraw();
                return;
            }

            // Prioridade 2: Arraste do ponto IN na régua (se clicou no colchete IN)
            if (this.checkHitMarkIn(x, y, e.altKey)) {
                this.dragState = "drag-in-point";
                TIMELINE_STATE.isAdjustingInOut = true;
                if (this.canvas) this.canvas.style.cursor = CURSOR_MARK_IN;
                this.dragStartMouseX = e.clientX;
                this.dragStartFrame = inF;
                if (this.renderer) this.renderer.requestRedraw();
                return;
            }

            // Prioridade 3: Arraste do ponto OUT na régua (se clicou no colchete OUT)
            if (this.checkHitMarkOut(x, y, e.altKey)) {
                this.dragState = "drag-out-point";
                TIMELINE_STATE.isAdjustingInOut = true;
                if (this.canvas) this.canvas.style.cursor = CURSOR_MARK_OUT;
                this.dragStartMouseX = e.clientX;
                this.dragStartFrame = outF;
                if (this.renderer) this.renderer.requestRedraw();
                return;
            }

            // Prioridade 4: Arraste / Deslizamento da faixa IN-OUT inteira com Alt ou Shift (mantém duração constante)
            if (inX !== null && outX !== null && x > inX && x < outX && (e.altKey || e.shiftKey)) {
                this.dragState = "drag-in-out-span";
                TIMELINE_STATE.isAdjustingInOut = true;
                if (this.canvas) this.canvas.style.cursor = CURSOR_IN_OUT_SPAN;
                this.dragStartMouseX = e.clientX;
                this.dragStartInFrame = inF;
                this.dragStartOutFrame = outF;
                if (this.renderer) this.renderer.requestRedraw();
                return;
            }

            // Prioridade 5: Marcador de régua
            const hitMarker = this.getMarkerAtX(x, 10, y);
            if (hitMarker) {
                TIMELINE_STATE.selectMarker(hitMarker.id, e.shiftKey || e.ctrlKey);
                this.dragState = "drag-marker";
                this.draggedMarkerId = hitMarker.id;
                TIMELINE_STATE.hoveredMarkerId = hitMarker.id;
                TIMELINE_HISTORY.begin();
                this.updatePlayhead(hitMarker.frame);
                this.hideMarkerTooltip();
                return;
            }
            if (!e.shiftKey && !e.ctrlKey) {
                TIMELINE_STATE.clearSelectedMarkers();
            }

            // Prioridade 6: Clique geral na régua (Move Playhead e inicia Scrub)
            this.dragState = "scrub";
            if (this.canvas) this.canvas.style.cursor = CURSOR_PLAYHEAD;
            this.updatePlayhead(frame);
            this.hideMarkerTooltip();
            return;
        } else {
            const hitClipMarker = this.getMarkerAtX(x, 14, y);
            if (hitClipMarker) {
                const markerCut = hitClipMarker.clipId
                    ? (STATE.activeTimelineCuts || []).find(c => String(c.id) === String(hitClipMarker.clipId))
                    : null;
                if (!markerCut || !(TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(markerCut.track))) {
                    TIMELINE_STATE.selectMarker(hitClipMarker.id, e.shiftKey || e.ctrlKey);
                    this.updatePlayhead(hitClipMarker.frame);
                    this.hideMarkerTooltip();
                    if (this.renderer) this.renderer.requestRedraw();
                }
            }
        }

        // 2. Clique com botão do meio (Scroll/Pan), Barra de Espaço ou Ferramenta Mão (Hand Tool)
        if (e.button === 1 || (e.button === 0 && (e.spaceKey || TIMELINE_STATE.activeTool === "hand"))) {
            this.dragState = "pan";
            this.dragStartMouseX = e.clientX;
            this.dragStartClipFrame = TIMELINE_STATE.scrollLeftFrame;
            this.canvas.style.cursor = "grabbing";
            return;
        }

        // Ferramenta: Zoom / Lupa (Z)
        if (TIMELINE_STATE.activeTool === "zoom" && e.button === 0) {
            const zoomFactor = e.altKey ? 0.7 : 1.4; // Alt+clique afasta (zoom out), clique simples aproxima (zoom in)
            const minZ = TIMELINE_STATE.minZoom || 0.01;
            const maxZ = TIMELINE_STATE.maxZoom || 80.0;
            const oldZoom = TIMELINE_STATE.zoom;
            const newZoom = Math.max(minZ, Math.min(maxZ, oldZoom * zoomFactor));

            const mouseFrame = TIMELINE_STATE.scrollLeftFrame + (x / oldZoom);
            const newScrollLeft = mouseFrame - (x / newZoom);

            TIMELINE_STATE.setZoom(newZoom);
            TIMELINE_STATE.setScrollLeftFrame(newScrollLeft);
            if (this.renderer) this.renderer.requestRedraw();
            return;
        }

        // Ferramenta: Seleção por Caixa / Retângulo (Marquee Tool)
        if (TIMELINE_STATE.activeTool === "marquee" && e.button === 0) {
            this.dragState = "marquee";
            const startY = Math.max(this.renderer ? this.renderer.rulerHeight : 30, y);
            const initialClips = new Set(TIMELINE_STATE.selectedClipIds || []);
            if (TIMELINE_STATE.selectedClipId) initialClips.add(TIMELINE_STATE.selectedClipId);
            const initialMarkers = new Set(TIMELINE_STATE.selectedMarkerIds || []);

            this.marqueeState = {
                startX: x,
                startY: startY,
                currentX: x,
                currentY: startY,
                shiftKey: e.shiftKey,
                altKey: e.altKey,
                initialClips,
                initialMarkers
            };
            if (this.canvas) this.canvas.style.cursor = "crosshair";
            return;
        }

        // 3. Clique nas trilhas
        if (track) {
            // Ferramenta: Lâmina / Gilete (C / Shift+C / Alt+C)
            if (TIMELINE_STATE.activeTool === "blade" && e.button === 0) {
                const isSnapDisabled = !TIMELINE_STATE.snappingEnabled || e.ctrlKey;
                const cutFrame = isSnapDisabled ? frame : this.snapFrame(frame, 8);

                if (e.shiftKey) {
                    // Lâmina Global: corta todas as faixas destravadas naquele frame
                    const cuts = TIMELINE_STATE.splitAllTracksAtFrame(cutFrame);
                    if (cuts && cuts.length > 0) {
                        if (typeof window.showToast === "function") {
                            window.showToast(`Lâmina Global: ${cuts.length} pistas divididas no frame ${cutFrame}`, "info");
                        }
                        if (this.renderer) this.renderer.requestRedraw();
                        this.refreshClipInspector();
                    }
                } else {
                    // Lâmina Simples:
                    // Se Alt estiver pressionado (Alt + Clique): corta APENAS a pista clicada (splitLinked = false).
                    // Conforme o padrão NLE para J/L-Cuts: a parte esquerda continua unida ao parceiro de áudio/vídeo,
                    // e a parte direita gerada desune do resto do clipe (link_id: null), pronta para ser editada isoladamente.
                    // Se Alt NÃO estiver pressionado: corta a pista e o parceiro vinculado simultaneamente (splitLinked = true).
                    if (TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(track)) {
                        TIMELINE_STATE.selectedTrack = track;
                        if (typeof window !== "undefined" && typeof window.showToast === "function") {
                            window.showToast("A pista está travada com cadeado", "warning");
                        }
                        return;
                    }
                    const splitLinked = !e.altKey;
                    const hit = this.findClipAt(cutFrame, track, y) || this.findClipAt(frame, track, y);
                    if (hit && hit.type === "clip") {
                        const res = TIMELINE_STATE.splitClipAtFrame(hit.data.id, cutFrame, splitLinked);
                        if (res) {
                            if (typeof window.showToast === "function") {
                                const msg = !splitLinked
                                    ? `Corte J/L-Cut (Alt+C): pista fatiada individualmente (direita desunida)`
                                    : (res.partnerRightClip
                                        ? `Clipe e áudio vinculado fatiados no frame ${cutFrame} (C)`
                                        : `Clipe fatiado no frame ${cutFrame} (C)`);
                                window.showToast(msg, "info");
                            }
                            if (this.renderer) this.renderer.requestRedraw();
                            this.refreshClipInspector();
                        }
                    }
                }
                return;
            }

            // Ferramenta: Selecionar Faixa para Frente (T)
            if (TIMELINE_STATE.activeTool === "track-forward") {
                const hit = this.findClipAt(frame, track, y);
                const fromFrame = (hit && hit.type === "clip") ? hit.data.timelineStartFrame : frame;
                const selected = TIMELINE_STATE.selectTracksForward(fromFrame, e.shiftKey ? track : null);

                if (selected.length > 0) {
                    TIMELINE_HISTORY.begin();
                    this.dragState = "drag-selection";
                    this.dragStartMouseX = e.clientX;
                    this.dragStartMouseY = e.clientY;
                    this.dragAnchorClip = (hit && hit.type === "clip") ? hit.data : selected[0];
                    this.dragInitialClipPositions = new Map();
                    for (const c of selected) {
                        this.dragInitialClipPositions.set(c.id, {
                            startFrame: c.timelineStartFrame,
                            track: c.track,
                            inFrame: c.inFrame,
                            outFrame: c.outFrame,
                            duration: c.outFrame - c.inFrame
                        });
                    }
                    this.dragMinStartFrame = Math.min(...Array.from(this.dragInitialClipPositions.values()).map(p => p.startFrame));
                    if (hit && hit.type === "clip") this.syncPlayerToClip(hit.data);
                }
                this.refreshClipInspector();
                this.renderer.requestRedraw();
                return;
            }

            // Ferramenta: Selecionar Faixa para Trás (Shift + T)
            if (TIMELINE_STATE.activeTool === "track-backward") {
                const hit = this.findClipAt(frame, track, y);
                const fromFrame = (hit && hit.type === "clip") ? (hit.data.timelineStartFrame + (hit.data.outFrame - hit.data.inFrame)) : frame;
                const selected = TIMELINE_STATE.selectTracksBackward(fromFrame, e.shiftKey ? track : null);

                if (selected.length > 0) {
                    TIMELINE_HISTORY.begin();
                    this.dragState = "drag-selection";
                    this.dragStartMouseX = e.clientX;
                    this.dragStartMouseY = e.clientY;
                    this.dragAnchorClip = (hit && hit.type === "clip") ? hit.data : selected[0];
                    this.dragInitialClipPositions = new Map();
                    for (const c of selected) {
                        this.dragInitialClipPositions.set(c.id, {
                            startFrame: c.timelineStartFrame,
                            track: c.track,
                            inFrame: c.inFrame,
                            outFrame: c.outFrame,
                            duration: c.outFrame - c.inFrame
                        });
                    }
                    this.dragMinStartFrame = Math.min(...Array.from(this.dragInitialClipPositions.values()).map(p => p.startFrame));
                    if (hit && hit.type === "clip") this.syncPlayerToClip(hit.data);
                }
                this.refreshClipInspector();
                this.renderer.requestRedraw();
                return;
            }

            // Ferramenta: Deslizar Conteúdo Interno / Slip Tool (Y)
            if (TIMELINE_STATE.activeTool === "slip") {
                const hit = this.findClipAt(frame, track, y);
                if (hit && hit.type === "clip") {
                    const clip = hit.data;
                    const clipTrack = TIMELINE_STATE.getTrack(clip.track);
                    if (clipTrack && clipTrack.locked) {
                        TIMELINE_STATE.clearClipSelection();
                        TIMELINE_STATE.selectedTrack = track;
                        if (typeof window !== "undefined" && typeof window.showToast === "function") {
                            window.showToast("A pista está travada com cadeado", "warning");
                        }
                        this.refreshClipInspector();
                        if (this.renderer) this.renderer.requestRedraw();
                        return;
                    }

                    TIMELINE_STATE.selectClip(clip.id, false);
                    TIMELINE_STATE.selectedTrack = track;
                    TIMELINE_STATE.clearSelectedGap();

                    const cuts = STATE.activeTimelineCuts || [];
                    const rawPartner = clip.link_id
                        ? cuts.find(c => c.id !== clip.id && c.link_id === clip.link_id)
                        : null;
                    const partner = (rawPartner && !(TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(rawPartner.track)))
                        ? rawPartner
                        : null;

                    this.dragState = "slip";
                    this.draggedClipId = clip.id;
                    this.dragStartMouseX = e.clientX;
                    this.dragStartMouseY = e.clientY;
                    this.dragStartInFrame = clip.inFrame;
                    this.dragStartOutFrame = clip.outFrame;
                    this.dragStartClipFrame = clip.timelineStartFrame;
                    this.dragSlipLinked = !e.altKey;
                    this.dragPartnerStartInFrame = partner ? partner.inFrame : null;
                    this.dragPartnerStartOutFrame = partner ? partner.outFrame : null;

                    TIMELINE_HISTORY.begin();
                    this.syncPlayerToClip(clip);
                    this.showSlipTooltip(e.clientX, e.clientY, 0, TIMELINE_STATE.fps || 24);
                    this.refreshClipInspector();
                    this.renderer.requestRedraw();
                } else {
                    TIMELINE_STATE.clearClipSelection();
                    TIMELINE_STATE.clearSelectedGap();
                    TIMELINE_STATE.setTool("select");
                    if (this.canvas) this.canvas.style.cursor = "default";
                    this.refreshClipInspector();
                    if (this.renderer) this.renderer.requestRedraw();
                }
                return;
            }

            // Ferramenta: Slide (deslizar posição na timeline)
            if (TIMELINE_STATE.activeTool === "slide") {
                const hit = this.findClipAt(frame, track, y);
                if (hit && hit.type === "clip") {
                    const clip = hit.data;
                    const clipTrack = TIMELINE_STATE.getTrack(clip.track);
                    if (clipTrack && clipTrack.locked) {
                        TIMELINE_STATE.clearClipSelection();
                        TIMELINE_STATE.selectedTrack = track;
                        if (typeof window !== "undefined" && typeof window.showToast === "function") {
                            window.showToast("A pista está travada com cadeado", "warning");
                        }
                        this.refreshClipInspector();
                        if (this.renderer) this.renderer.requestRedraw();
                        return;
                    }

                    TIMELINE_STATE.selectClip(clip.id, false);
                    TIMELINE_STATE.selectedTrack = track;
                    TIMELINE_STATE.clearSelectedGap();

                    const cuts = STATE.activeTimelineCuts || [];
                    const cutsOnTrack = cuts
                        .filter(c => c.track === clip.track)
                        .sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));
                    const clipIdx = cutsOnTrack.findIndex(c => c.id === clip.id);
                    if (clipIdx <= 0 || clipIdx >= cutsOnTrack.length - 1) {
                        if (typeof window.showToast === "function") {
                            window.showToast("Para usar o slide, o plano precisa ter um vizinho de cada lado, na mesma pista.", "warning");
                        }
                        this.syncPlayerToClip(clip);
                        this.refreshClipInspector();
                        this.renderer.requestRedraw();
                        return;
                    }

                    const leftClip = cutsOnTrack[clipIdx - 1];
                    const rightClip = cutsOnTrack[clipIdx + 1];

                    this.dragState = "slide";
                    this.draggedClipId = clip.id;
                    this.dragStartMouseX = e.clientX;
                    this.dragStartMouseY = e.clientY;
                    this.dragStartClipFrame = clip.timelineStartFrame;
                    this.dragSlideLinked = !e.altKey;

                    this.dragSlideBase = {
                        clipStart: clip.timelineStartFrame,
                        leftClipId: leftClip.id,
                        leftOut: leftClip.outFrame,
                        leftIn: leftClip.inFrame,
                        leftStart: leftClip.timelineStartFrame,
                        rightClipId: rightClip.id,
                        rightIn: rightClip.inFrame,
                        rightOut: rightClip.outFrame,
                        rightStart: rightClip.timelineStartFrame,
                        partnerClipId: null,
                        partnerClipStart: null,
                        partnerLeftClipId: null,
                        partnerLeftOut: null,
                        partnerLeftIn: null,
                        partnerLeftStart: null,
                        partnerRightClipId: null,
                        partnerRightIn: null,
                        partnerRightOut: null,
                        partnerRightStart: null
                    };

                    if (this.dragSlideLinked && clip.link_id) {
                        const partner = cuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
                        if (partner) {
                            const pTrack = TIMELINE_STATE.getTrack(partner.track);
                            if (!pTrack || !pTrack.locked) {
                                const pCuts = cuts
                                    .filter(c => c.track === partner.track)
                                    .sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));
                                const pIdx = pCuts.findIndex(c => c.id === partner.id);
                                if (pIdx > 0 && pIdx < pCuts.length - 1) {
                                    const pLeft = pCuts[pIdx - 1];
                                    const pRight = pCuts[pIdx + 1];
                                    this.dragSlideBase.partnerClipId = partner.id;
                                    this.dragSlideBase.partnerClipStart = partner.timelineStartFrame;
                                    this.dragSlideBase.partnerLeftClipId = pLeft.id;
                                    this.dragSlideBase.partnerLeftOut = pLeft.outFrame;
                                    this.dragSlideBase.partnerLeftIn = pLeft.inFrame;
                                    this.dragSlideBase.partnerLeftStart = pLeft.timelineStartFrame;
                                    this.dragSlideBase.partnerRightClipId = pRight.id;
                                    this.dragSlideBase.partnerRightIn = pRight.inFrame;
                                    this.dragSlideBase.partnerRightOut = pRight.outFrame;
                                    this.dragSlideBase.partnerRightStart = pRight.timelineStartFrame;
                                }
                            }
                        }
                    }

                    TIMELINE_HISTORY.begin();
                    this.syncPlayerToClip(clip);
                    const fps = TIMELINE_STATE.fps || 24;
                    this.showSlideTooltip(e.clientX, e.clientY, 0, fps);

                    if (window.player) {
                        // Instantes da FONTE (velocidade/reverso inclusos): o 2-Up busca direto neles.
                        const outgoingTime = TIMELINE_STATE.fonteNaPosicao(leftClip, (leftClip.outFrame - leftClip.inFrame));
                        const incomingTime = TIMELINE_STATE.fonteNaPosicao(rightClip, 0);
                        window.player.show2UpPreview(leftClip, outgoingTime, rightClip, incomingTime);
                    }

                    this.refreshClipInspector();
                    this.renderer.requestRedraw();
                } else {
                    TIMELINE_STATE.clearClipSelection();
                    TIMELINE_STATE.clearSelectedGap();
                    TIMELINE_STATE.setTool("select");
                    if (this.canvas) this.canvas.style.cursor = "default";
                    this.refreshClipInspector();
                    if (this.renderer) this.renderer.requestRedraw();
                }
                return;
            }

            // Ferramenta: Esticar / Comprimir Taxa de Velocidade / Rate Stretch Tool (Shift+R / R)
            if (TIMELINE_STATE.activeTool === "rate-stretch") {
                const hit = this.findClipAt(frame, track, y);
                if (hit && hit.type === "clip") {
                    const clip = hit.data;
                    const clipTrack = TIMELINE_STATE.getTrack(clip.track);
                    if (clipTrack && clipTrack.locked) {
                        TIMELINE_STATE.clearClipSelection();
                        TIMELINE_STATE.selectedTrack = track;
                        if (typeof window.showToast === "function") {
                            window.showToast("A pista está travada com cadeado", "warning");
                        }
                        this.refreshClipInspector();
                        if (this.renderer) this.renderer.requestRedraw();
                        return;
                    }

                    TIMELINE_STATE.selectClip(clip.id, false);
                    TIMELINE_STATE.selectedTrack = track;
                    TIMELINE_STATE.clearSelectedGap();

                    const clipStart = clip.timelineStartFrame || 0;
                    const clipDur = Math.max(1, (clip.outFrame || 0) - (clip.inFrame || 0));
                    const clipEnd = clipStart + clipDur;

                    const midFrame = clipStart + clipDur / 2;
                    const edge = frame >= midFrame ? "right" : "left";

                    const cuts = STATE.activeTimelineCuts || [];
                    const rawPartner = clip.link_id
                        ? cuts.find(c => c.id !== clip.id && c.link_id === clip.link_id)
                        : null;
                    const partner = (rawPartner && !(TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(rawPartner.track)))
                        ? rawPartner
                        : null;

                    this.dragState = edge === "right" ? "rate-stretch-right" : "rate-stretch-left";
                    this.draggedClipId = clip.id;
                    this.dragStartMouseX = e.clientX;
                    this.dragStartMouseY = e.clientY;
                    this.dragStartClipFrame = clipStart;
                    this.dragStartInFrame = clip.inFrame;
                    this.dragStartOutFrame = clip.outFrame;
                    this.dragStartSpeed = (typeof clip.speed === "number" && clip.speed > 0) ? clip.speed : 1.0;

                    let baseMediaFrames = clip.source_duration_frames;
                    if (!baseMediaFrames || isNaN(baseMediaFrames)) {
                        baseMediaFrames = Math.max(1, Math.round(clipDur * this.dragStartSpeed));
                    }
                    this.dragStartSourceDuration = baseMediaFrames;
                    this.dragRateStretchLinked = !e.altKey && !!partner;

                    if (partner) {
                        this.dragPartnerClipId = partner.id;
                        this.dragPartnerStartClipFrame = partner.timelineStartFrame;
                        this.dragPartnerStartInFrame = partner.inFrame;
                        this.dragPartnerStartOutFrame = partner.outFrame;
                    } else {
                        this.dragPartnerClipId = null;
                        this.dragPartnerStartClipFrame = null;
                        this.dragPartnerStartInFrame = null;
                        this.dragPartnerStartOutFrame = null;
                    }

                    const trackCuts = cuts
                        .filter(c => c.track === clip.track && c.id !== clip.id)
                        .sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));

                    const prevClip = trackCuts.filter(c => ((c.timelineStartFrame || 0) + Math.max(1, (c.outFrame || 0) - (c.inFrame || 0))) <= clipStart).pop();
                    const nextClip = trackCuts.find(c => (c.timelineStartFrame || 0) >= clipEnd);

                    this.dragRateStretchMinStart = prevClip ? ((prevClip.timelineStartFrame || 0) + Math.max(1, (prevClip.outFrame || 0) - (prevClip.inFrame || 0))) : 0;
                    this.dragRateStretchMaxEnd = nextClip ? (nextClip.timelineStartFrame || 0) : Infinity;

                    this.currentDragRateStretch = {
                        durationFrames: clipDur,
                        speed: this.dragStartSpeed,
                        newTimelineStartFrame: clipStart
                    };

                    TIMELINE_HISTORY.begin();
                    this.syncPlayerToClip(clip);
                    const fps = TIMELINE_STATE.fps || 24;
                    this.showRateStretchTooltip(e.clientX, e.clientY, this.dragStartSpeed, clipDur, 0, fps);
                    if (this.canvas) {
                        this.canvas.style.cursor = this.getRateStretchCursor(edge);
                    }
                    this.refreshClipInspector();
                    this.renderer.requestRedraw();
                } else {
                    TIMELINE_STATE.clearClipSelection();
                    TIMELINE_STATE.clearSelectedGap();
                    TIMELINE_STATE.setTool("select");
                    if (this.canvas) this.canvas.style.cursor = "default";
                    this.refreshClipInspector();
                    if (this.renderer) this.renderer.requestRedraw();
                }
                return;
            }

            // Ferramenta: Corte Contínuo Adjacente / Rolling Edit (N)
            if (TIMELINE_STATE.activeTool === "rolling") {
                const rollingHit = this.getRollingHit(x, track, 8);
                if (rollingHit) {
                    const { leftClip, rightClip } = rollingHit;
                    const clipTrack = TIMELINE_STATE.getTrack(leftClip.track);
                    if (clipTrack && clipTrack.locked) {
                        TIMELINE_STATE.clearClipSelection();
                        TIMELINE_STATE.selectedTrack = track;
                        if (typeof window !== "undefined" && typeof window.showToast === "function") {
                            window.showToast("A pista está travada com cadeado", "warning");
                        }
                        this.updatePlayhead(rollingHit.seamFrame);
                        this.refreshClipInspector();
                        if (this.renderer) this.renderer.requestRedraw();
                        return;
                    }

                    this.dragState = "rolling";
                    this.dragStartMouseX = e.clientX;
                    this.dragStartMouseY = e.clientY;
                    this.dragRollingSeamFrame = rollingHit.seamFrame;
                    this.dragRollingLinked = !e.altKey;

                    this.updatePlayhead(rollingHit.seamFrame);

                    const cuts = STATE.activeTimelineCuts || [];
                    let partnerA = null;
                    let partnerB = null;

                    if (this.dragRollingLinked) {
                        if (leftClip.link_id) {
                            partnerA = cuts.find(c => c.id !== leftClip.id && c.link_id === leftClip.link_id);
                        }
                        if (rightClip.link_id) {
                            partnerB = cuts.find(c => c.id !== rightClip.id && c.link_id === rightClip.link_id);
                        }
                    }

                    this.dragRollingBase = {
                        leftClipId: leftClip.id,
                        leftStart: leftClip.timelineStartFrame,
                        leftIn: leftClip.inFrame,
                        leftOut: leftClip.outFrame,
                        leftDuration: leftClip.outFrame - leftClip.inFrame,
                        rightClipId: rightClip.id,
                        rightStart: rightClip.timelineStartFrame,
                        rightIn: rightClip.inFrame,
                        rightOut: rightClip.outFrame,
                        rightDuration: rightClip.outFrame - rightClip.inFrame,
                        partnerLeftClipId: (partnerA && partnerB && partnerA.track === partnerB.track) ? partnerA.id : null,
                        partnerLeftStart: (partnerA && partnerB && partnerA.track === partnerB.track) ? partnerA.timelineStartFrame : null,
                        partnerLeftIn: (partnerA && partnerB && partnerA.track === partnerB.track) ? partnerA.inFrame : null,
                        partnerLeftOut: (partnerA && partnerB && partnerA.track === partnerB.track) ? partnerA.outFrame : null,
                        partnerRightClipId: (partnerA && partnerB && partnerA.track === partnerB.track) ? partnerB.id : null,
                        partnerRightStart: (partnerA && partnerB && partnerA.track === partnerB.track) ? partnerB.timelineStartFrame : null,
                        partnerRightIn: (partnerA && partnerB && partnerA.track === partnerB.track) ? partnerB.inFrame : null,
                        partnerRightOut: (partnerA && partnerB && partnerA.track === partnerB.track) ? partnerB.outFrame : null,
                        track: leftClip.track
                    };

                    TIMELINE_HISTORY.begin();
                    const fps = TIMELINE_STATE.fps || 24;
                    this.showRollingTooltip(e.clientX, e.clientY, 0, fps, !this.dragRollingLinked);

                    if (window.player) {
                        const outgoingTime = TIMELINE_STATE.fonteNaPosicao(leftClip, Math.max(0, (leftClip.outFrame - leftClip.inFrame) - 1));
                        const incomingTime = TIMELINE_STATE.fonteNaPosicao(rightClip, 0);
                        window.player.show2UpPreview(leftClip, outgoingTime, rightClip, incomingTime);
                    }

                    if (this.renderer) {
                        this.renderer.rollingGuide = {
                            frame: rollingHit.seamFrame,
                            track: track
                        };
                        this.renderer.requestRedraw();
                    }
                    return;
                }

                // Clicou fora de uma emenda contígua com a ferramenta Rolling (N):
                // 1. Move a agulha de reprodução (Playhead) para o frame clicado e atualiza o player
                this.updatePlayhead(frame);

                // 2. Se clicou sobre um clipe em pista destravada, seleciona-o e sincroniza inspetor/player
                const hit = this.findClipAt(frame, track, y);
                if (hit && hit.type === "clip") {
                    const clip = hit.data;
                    TIMELINE_STATE.selectedTrack = track;
                    if (!(TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(clip.track))) {
                        TIMELINE_STATE.selectClip(clip.id, e.shiftKey);
                        this.syncPlayerToClip(clip);
                    } else if (!e.shiftKey && !e.ctrlKey) {
                        TIMELINE_STATE.clearClipSelection();
                        TIMELINE_STATE.clearSelectedGap();
                    }
                    this.refreshClipInspector();
                } else {
                    const gap = TIMELINE_STATE.getGapAt(frame, track);
                    if (gap) {
                        TIMELINE_STATE.selectGap(gap);
                    } else if (!e.shiftKey && !e.altKey) {
                        TIMELINE_STATE.clearClipSelection();
                        TIMELINE_STATE.clearSelectedGap();
                    }
                    this.refreshClipInspector();
                }

                // 3. Ativa scrubbing contínuo da agulha ao arrastar fora de emenda
                this.dragState = "scrub";
                if (this.canvas) this.canvas.style.cursor = CURSOR_PLAYHEAD;
                if (this.renderer) this.renderer.requestRedraw();
                return;
            }

            let hit = this.findClipAt(frame, track, y);
            const trimHit = (TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(track)) ? null : this.getTrimHit(x, track);
            if (!hit && trimHit) {
                hit = { type: "clip", data: trimHit.clip };
            }

            if (hit) {
                if (hit.type === "clip") {
                    const clip = hit.data;
                    const clipTrack = TIMELINE_STATE.getTrack(clip.track);
                    if (clipTrack && clipTrack.locked) {
                        // Pista travada com cadeado: bloqueio total de seleção, corte e arraste (foca pista p/ Shift+L e permite scrub da agulha)
                        TIMELINE_STATE.selectedTrack = track;
                        if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
                            TIMELINE_STATE.clearClipSelection();
                            TIMELINE_STATE.clearSelectedGap();
                        }
                        this.updatePlayhead(frame);
                        this.refreshClipInspector();
                        if (this.renderer) this.renderer.requestRedraw();
                        return;
                    }

                    // Clique direto no badge de descompasso de sincronia
                    const syncBadge = (this.renderer && typeof this.renderer.getSyncBadgeRect === "function") ? this.renderer.getSyncBadgeRect(clip.id) : (clip._syncBadgeRect || null);
                    const isClickOnSyncBadge = syncBadge &&
                        x >= syncBadge.x && x <= (syncBadge.x + syncBadge.w) &&
                        y >= syncBadge.y && y <= (syncBadge.y + syncBadge.h);
                    if (e.button === 0 && isClickOnSyncBadge && syncBadge.status) {
                        TIMELINE_STATE.selectClip(clip.id, e.shiftKey);
                        this.syncPlayerToClip(clip);
                        this.showClipContextMenu(e.clientX, e.clientY, clip, frame);
                        e.preventDefault();
                        return;
                    }

                    // Se clicou em um clipe que já faz parte de uma seleção múltipla, inicia arrasto em grupo (mesmo com Shift)
                    if (!trimHit && TIMELINE_STATE.selectedClipIds && TIMELINE_STATE.selectedClipIds.size > 1 && TIMELINE_STATE.selectedClipIds.has(clip.id)) {
                        TIMELINE_HISTORY.begin();
                        this.dragState = "drag-selection";
                        if (this.canvas) this.canvas.style.cursor = "grabbing";
                        this.dragStartMouseX = e.clientX;
                        this.dragStartMouseY = e.clientY;
                        this.dragLastMouseX = e.clientX;
                        this.dragDirection = 0;
                        this.dragHasMoved = false;
                        this.dragAnchorClip = clip;
                        this.dragInitialClipPositions = new Map();
                        const cuts = STATE.activeTimelineCuts || [];
                        for (const cid of TIMELINE_STATE.selectedClipIds) {
                            const c = cuts.find(x => x.id === cid);
                            if (c) {
                                this.dragInitialClipPositions.set(c.id, {
                                    startFrame: c.timelineStartFrame,
                                    track: c.track,
                                    inFrame: c.inFrame,
                                    outFrame: c.outFrame,
                                    duration: c.outFrame - c.inFrame
                                });
                            }
                        }
                        this.dragMinStartFrame = Math.min(...Array.from(this.dragInitialClipPositions.values()).map(p => p.startFrame));
                        this.syncPlayerToClip(clip);
                        this.refreshClipInspector();
                        this.renderer.requestRedraw();
                        return;
                    }

                    // Se pressionou Shift num clipe individual, preparamos para arrastar em modo Sobrescrita
                    // (caso seja apenas um clique sem arrastar, fazemos o toggle de seleção no onMouseUp)
                    if (e.shiftKey) {
                        this.pendingShiftToggleClipId = clip.id;
                    } else {
                        this.pendingShiftToggleClipId = null;
                        TIMELINE_STATE.selectClip(clip.id, false);
                    }

                    // Checa se clicou em um puxador de Fade In / Fade Out ou Ponto de Curva
                    const fadeZone = this.checkFadeZone(x, y, clip, false);
                    if (fadeZone && e.button === 0) {
                        TIMELINE_STATE.selectClip(clip.id, false);
                        TIMELINE_STATE.selectedTrack = track;
                        TIMELINE_HISTORY.begin();

                        if (fadeZone.type === "duration") {
                            this.dragState = fadeZone.side === "in" ? "fade-in-drag" : "fade-out-drag";
                            this.draggedClipId = clip.id;
                            this.dragStartMouseX = e.clientX;
                            const currentEff = (clip.effects || []).find(ef => ef.type === "crossfade" && ef.side === fadeZone.side && !ef.disabled);
                            this.dragStartFadeDur = currentEff ? (currentEff.duration_s || 0) : 0;
                            this.dragFadeSide = fadeZone.side;
                        } else if (fadeZone.type === "curve") {
                            this.dragState = fadeZone.side === "in" ? "fade-in-curve" : "fade-out-curve";
                            this.draggedClipId = clip.id;
                            this.dragStartMouseY = e.clientY;
                            const currentEff = (clip.effects || []).find(ef => ef.type === "crossfade" && ef.side === fadeZone.side && !ef.disabled);
                            this.dragStartTension = currentEff ? (currentEff.tension || 0) : 0;
                            this.dragFadeSide = fadeZone.side;
                        }

                        this.refreshClipInspector();
                        this.renderer.requestRedraw();
                        return;
                    }

                    const targetClip = trimHit ? trimHit.clip : clip;

                    if (!trimHit && e.button === 0 && this.faixaControlador) {
                        const faixaRes = this.faixaControlador.onMouseDown(e, { clip, x, y });
                        if (faixaRes && faixaRes.handled) {
                            TIMELINE_STATE.selectClip(clip.id, false);
                            TIMELINE_STATE.selectedTrack = track;
                            TIMELINE_STATE.clearSelectedGap();
                            this.dragState = faixaRes.dragState;
                            this.draggedClipId = clip.id;
                            this.refreshClipInspector();
                            if (this.renderer) this.renderer.requestRedraw();
                            return;
                        }
                    }

                    if (!e.shiftKey) {
                        TIMELINE_STATE.selectClip(targetClip.id, false);
                    }
                    TIMELINE_STATE.selectedTrack = track;
                    TIMELINE_STATE.clearSelectedGap();

                    // Abre a transação de histórico: o drag/trim vira 1 passo de undo
                    TIMELINE_HISTORY.begin();

                    const trimEdge = trimHit ? trimHit.edge : this.checkTrimZone(x, clip);

                    if (trimEdge === "left" || trimEdge === "right") {
                        const cuts = STATE.activeTimelineCuts || [];
                        const partner = targetClip.link_id
                            ? cuts.find(c => c.id !== targetClip.id && c.link_id === targetClip.link_id)
                            : null;

                        this.draggedClipId = targetClip.id;
                        this.dragStartMouseX = e.clientX;
                        this.dragStartClipFrame = targetClip.timelineStartFrame;
                        this.dragStartInFrame = targetClip.inFrame;
                        this.dragStartOutFrame = targetClip.outFrame;
                        this.dragStartKeyframes = targetClip.keyframes ? JSON.parse(JSON.stringify(targetClip.keyframes)) : null;
                        this.dragTrimLinked = !e.altKey && !!partner;
                        this.dragTrimIsUnited = trimHit ? trimHit.isUnited : false;

                        if (partner) {
                            this.dragPartnerClipId = partner.id;
                            this.dragPartnerStartClipFrame = partner.timelineStartFrame;
                            this.dragPartnerStartInFrame = partner.inFrame;
                            this.dragPartnerStartOutFrame = partner.outFrame;
                            this.dragPartnerStartKeyframes = partner.keyframes ? JSON.parse(JSON.stringify(partner.keyframes)) : null;
                        } else {
                            this.dragPartnerClipId = null;
                            this.dragPartnerStartClipFrame = null;
                            this.dragPartnerStartInFrame = null;
                            this.dragPartnerStartOutFrame = null;
                            this.dragPartnerStartKeyframes = null;
                        }

                        this.dragState = trimEdge === "left" ? "trim-left" : "trim-right";
                        this.dragHasMoved = false;
                        this.capturarBaseDoTrim();
                        if (this.canvas) {
                            const activeSide = trimHit ? trimHit.activeSide : (trimEdge === "left" ? "right" : "left");
                            this.canvas.style.cursor = this.getTrimCursor(activeSide, this.dragTrimIsUnited);
                        }
                    } else {
                        // Drag normal do clipe (com suporte a Shift para Sobrescrita e Ctrl para Ripple)
                        this.dragState = "drag-clip";
                        this.dragClipLinked = !e.altKey;
                        if (this.canvas) this.canvas.style.cursor = "grabbing";
                        this.draggedClipId = clip.id;
                        this.dragStartMouseX = e.clientX;
                        this.dragStartMouseY = e.clientY;
                        this.dragLastMouseX = e.clientX;
                        this.dragDirection = 0;
                        this.dragHoppedPastClips = new Set();
                        this.dragStartClipFrame = clip.timelineStartFrame;
                        this.dragHasMoved = false;
                        this.dragOriginalCuts = JSON.parse(JSON.stringify(STATE.activeTimelineCuts || [], (k, v) => (typeof k === "string" && k.startsWith("_")) ? undefined : v));
                        this.simulatedOverwriteResult = null;
                        this.simulatedRippleResult = null;
                    }
                    
                    // Sincroniza player com o início do clipe
                    this.syncPlayerToClip(clip);
                } else if (hit.type === "ghost") {
                    const ghost = hit.data;
                    TIMELINE_STATE.selectedGhostClipId = ghost.id;
                    TIMELINE_STATE.selectedTrack = "Ghost";
                    TIMELINE_STATE.clearSelectedGap();
                    TIMELINE_STATE.clearClipSelection();
                    
                    // Sincroniza player com o preview da sugestão
                    this.syncPlayerToClip(ghost);
                    
                    // Se clicou na sugestão, mostra opções contextuais (aceitar / recusar)
                    this.showGhostActionsPopup(e.clientX, e.clientY, ghost);
                }
            } else {
                // Clique em espaço vazio na pista: checa se há um Gap
                const gap = TIMELINE_STATE.getGapAt(frame, track);
                if (gap) {
                    TIMELINE_STATE.selectGap(gap);
                } else {
                    TIMELINE_STATE.clearSelectedGap();
                    if (!e.shiftKey && !e.altKey) {
                        TIMELINE_STATE.clearClipSelection();
                    }
                    TIMELINE_STATE.selectedGhostClipId = null;
                }

                if (e.button === 0) {
                    const startY = Math.max(this.renderer ? this.renderer.rulerHeight : 30, y);
                    const initialClips = new Set(TIMELINE_STATE.selectedClipIds || []);
                    if (TIMELINE_STATE.selectedClipId) initialClips.add(TIMELINE_STATE.selectedClipId);
                    const initialMarkers = new Set(TIMELINE_STATE.selectedMarkerIds || []);

                    this.marqueeCandidate = {
                        startX: x,
                        startY: startY,
                        clientX: e.clientX,
                        clientY: e.clientY,
                        shiftKey: e.shiftKey,
                        altKey: e.altKey,
                        initialClips,
                        initialMarkers
                    };
                }
            }
            this.refreshClipInspector();
            this.renderer.requestRedraw();
        } else if (e.button === 0) {
            // Clique em área vazia do canvas (abaixo de todas as pistas)
            if (TIMELINE_STATE.activeTool === "rolling") {
                this.updatePlayhead(frame);
                if (!e.shiftKey && !e.altKey) {
                    TIMELINE_STATE.clearSelectedGap();
                    TIMELINE_STATE.clearClipSelection();
                    TIMELINE_STATE.clearSelectedMarkers();
                    TIMELINE_STATE.selectedGhostClipId = null;
                }
                this.dragState = "scrub";
                if (this.canvas) this.canvas.style.cursor = CURSOR_PLAYHEAD;
                if (this.renderer) this.renderer.requestRedraw();
                return;
            }

            if (!e.shiftKey && !e.altKey) {
                TIMELINE_STATE.clearSelectedGap();
                TIMELINE_STATE.clearClipSelection();
                TIMELINE_STATE.clearSelectedMarkers();
                TIMELINE_STATE.selectedGhostClipId = null;
            }
            const startY = Math.max(this.renderer ? this.renderer.rulerHeight : 30, y);
            const initialClips = new Set(TIMELINE_STATE.selectedClipIds || []);
            if (TIMELINE_STATE.selectedClipId) initialClips.add(TIMELINE_STATE.selectedClipId);
            const initialMarkers = new Set(TIMELINE_STATE.selectedMarkerIds || []);

            this.marqueeCandidate = {
                startX: x,
                startY: startY,
                clientX: e.clientX,
                clientY: e.clientY,
                shiftKey: e.shiftKey,
                altKey: e.altKey,
                initialClips,
                initialMarkers
            };
            this.refreshClipInspector();
            if (this.renderer) this.renderer.requestRedraw();
        }
    }

    onMouseMove(e) {
        // Se houver um estado de arrasto ativo, mas o botão do mouse NÃO estiver pressionado (e.buttons === 0),
        // finaliza o arrasto imediatamente para impedir que fique preso ao cursor.
        if (this.dragState && e.buttons === 0) {
            this.onMouseUp(e);
            return;
        }

        const { x, y, frame, track } = this.getCoordinates(e.clientX, e.clientY);
        this.mouseX = x;
        this.mouseY = y;
        // 1. Se o mouse estiver sobre a régua (y < rulerHeight)
        if (!this.dragState && y < (this.renderer ? this.renderer.rulerHeight : 30)) {
            this._lastHoverCanvasPos = null;
            const zoom = TIMELINE_STATE.zoom;
            const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
            const inF = TIMELINE_STATE.inFrame;
            const outF = TIMELINE_STATE.outFrame;
            const inX = inF !== null ? (inF - scrollLeft) * zoom : null;
            const outX = outF !== null ? (outF - scrollLeft) * zoom : null;

            // Prioridade 1: Cabeça do Playhead no topo da régua
            if (!e.altKey && this.checkHitPlayheadHead(x, y)) {
                this.canvas.style.cursor = CURSOR_PLAYHEAD;
                this.canvas.setAttribute("data-tooltip", "Arrastar Agulha (Playhead)");
                this.hideMarkerTooltip();
                this.hideHoverPreview();
                if (TIMELINE_STATE.hoveredMarkerId !== null) {
                    TIMELINE_STATE.hoveredMarkerId = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                return;
            }

            // Prioridade 2: Ponto IN
            if (this.checkHitMarkIn(x, y, e.altKey)) {
                this.canvas.style.cursor = CURSOR_MARK_IN;
                this.canvas.setAttribute("data-tooltip", "Arrastar Ponto IN");
                this.hideMarkerTooltip();
                this.hideHoverPreview();
                if (TIMELINE_STATE.hoveredMarkerId !== null) {
                    TIMELINE_STATE.hoveredMarkerId = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                return;
            }

            // Prioridade 3: Ponto OUT
            if (this.checkHitMarkOut(x, y, e.altKey)) {
                this.canvas.style.cursor = CURSOR_MARK_OUT;
                this.canvas.setAttribute("data-tooltip", "Arrastar Ponto OUT");
                this.hideMarkerTooltip();
                this.hideHoverPreview();
                if (TIMELINE_STATE.hoveredMarkerId !== null) {
                    TIMELINE_STATE.hoveredMarkerId = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                return;
            }

            // Prioridade 4: Faixa IN-OUT com Alt ou Shift (mantém distância fixa)
            if (inX !== null && outX !== null && x > inX && x < outX && (e.altKey || e.shiftKey)) {
                this.canvas.style.cursor = CURSOR_IN_OUT_SPAN;
                this.canvas.setAttribute("data-tooltip", "Mover Intervalo IN/OUT (mantendo duração)");
                this.hideMarkerTooltip();
                this.hideHoverPreview();
                if (TIMELINE_STATE.hoveredMarkerId !== null) {
                    TIMELINE_STATE.hoveredMarkerId = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                return;
            }

            // Prioridade 5: Marcador de régua
            const hoverRulerMarker = this.getMarkerAtX(x, 10, y);
            if (hoverRulerMarker) {
                this.canvas.style.cursor = "pointer";
                this.canvas.removeAttribute("title");
                this.canvas.removeAttribute("data-tooltip");
                this.showMarkerTooltip(hoverRulerMarker, e.clientX, e.clientY);
                this.hideHoverPreview();
                if (TIMELINE_STATE.hoveredMarkerId !== hoverRulerMarker.id) {
                    TIMELINE_STATE.hoveredMarkerId = hoverRulerMarker.id;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                return;
            }

            // Prioridade 6: Intervalo IN-OUT na régua (sem Alt/Shift): Tooltip informativo de metadados
            if (inX !== null && outX !== null && x > inX && x < outX) {
                const durFrames = Math.max(0, outF - inF);
                const fps = TIMELINE_STATE.fps || 24;
                const durSec = durFrames / fps;
                const inTc = framesToTimecode(inF, fps);
                const outTc = framesToTimecode(outF, fps);
                const durTc = framesToTimecode(durFrames, fps);
                const durStr = durSec < 60 ? `${durSec.toFixed(2)}s` : `${Math.floor(durSec / 60)}m ${Math.round(durSec % 60)}s`;

                this.canvas.style.cursor = "default";
                this.canvas.setAttribute(
                    "data-tooltip",
                    `Intervalo IN–OUT: ${inTc} → ${outTc} (${durTc} · ${durStr} · ${durFrames} frames) [Alt+Arraste para mover]`
                );
                this.hideMarkerTooltip();
                this.hideHoverPreview();
                if (TIMELINE_STATE.hoveredMarkerId !== null) {
                    TIMELINE_STATE.hoveredMarkerId = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                return;
            }

            // Área livre da régua
            this.canvas.style.cursor = "default";
            this.canvas.removeAttribute("data-tooltip");
            this.hideMarkerTooltip();
            this.hideHoverPreview();
            if (TIMELINE_STATE.hoveredMarkerId !== null) {
                TIMELINE_STATE.hoveredMarkerId = null;
                if (this.renderer) this.renderer.requestRedraw();
            }
            return;
        }

        // 2. Se o mouse estiver sobre as pistas (y >= rulerHeight)
        let isHoveringMarker = false;

        // Tooltip e Rótulo de hover em Marcadores de Clipe
        if (!this.dragState) {
            const hoverMarker = this.getMarkerAtX(x, 14, y);
            if (hoverMarker) {
                isHoveringMarker = true;
                this.canvas.style.cursor = "pointer";
                this.canvas.removeAttribute("title");
                this.canvas.removeAttribute("data-tooltip");
                this.showMarkerTooltip(hoverMarker, e.clientX, e.clientY);
                this.hideHoverPreview(); // Esconde a miniatura/preview do clipe ao focar no marcador
                if (TIMELINE_STATE.hoveredMarkerId !== hoverMarker.id) {
                    TIMELINE_STATE.hoveredMarkerId = hoverMarker.id;
                    if (this.renderer) this.renderer.requestRedraw();
                }
            } else {
                this.canvas.style.cursor = "default";
                this.hideMarkerTooltip();
                if (TIMELINE_STATE.hoveredMarkerId !== null) {
                    TIMELINE_STATE.hoveredMarkerId = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
            }
        }

        if (!this.dragState && !isHoveringMarker) {
            this.updateHoverPreview(e.clientX, e.clientY, frame, track);
        } else if (isHoveringMarker) {
            this.hideHoverPreview();
            return;
        }

        if (!this.dragState && TIMELINE_STATE.activeTool !== "blade" && this.renderer && this.renderer.bladeGuide) {
            this.renderer.bladeGuide = null;
            this.renderer.requestRedraw();
        }
        if (!this.dragState && TIMELINE_STATE.activeTool !== "rolling" && this.renderer && this.renderer.rollingGuide) {
            this.renderer.rollingGuide = null;
            this.renderer.requestRedraw();
        }

        // Atualiza cursores dinâmicos de trim, fades e tooltip com nome do arquivo
        if (!this.dragState && track) {
            this._lastHoverCanvasPos = { x, y, frame, track };
            // Se a ferramenta Marquee estiver ativa, cursor crosshair!
            if (TIMELINE_STATE.activeTool === "marquee") {
                this.canvas.style.cursor = "crosshair";
                this.hideMarkerTooltip();
                if (TIMELINE_STATE.hoveredMarkerId !== null) {
                    TIMELINE_STATE.hoveredMarkerId = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                if (TIMELINE_STATE.hoveredFadeHandle !== null) {
                    TIMELINE_STATE.hoveredFadeHandle = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                return;
            }

            // Se a ferramenta Lâmina estiver ativa, atualiza cursor e guia vertical tracejada âmbar
            if (TIMELINE_STATE.activeTool === "blade") {
                this.canvas.style.cursor = this.getBladeCursor(e.shiftKey);
                this.hideMarkerTooltip();
                if (TIMELINE_STATE.hoveredMarkerId !== null) {
                    TIMELINE_STATE.hoveredMarkerId = null;
                }
                if (TIMELINE_STATE.hoveredFadeHandle !== null) {
                    TIMELINE_STATE.hoveredFadeHandle = null;
                }
                const isSnapDisabled = !TIMELINE_STATE.snappingEnabled || e.ctrlKey;
                const cutFrame = isSnapDisabled ? frame : this.snapFrame(frame, 8);
                if (this.renderer) {
                    this.renderer.bladeGuide = {
                        frame: cutFrame,
                        track: track,
                        allTracks: e.shiftKey
                    };
                    this.renderer.requestRedraw();
                }
                return;
            }

            // Se a ferramenta de seleção de faixas estiver ativa, define o cursor apropriado
            if (TIMELINE_STATE.activeTool === "track-forward" || TIMELINE_STATE.activeTool === "track-backward") {
                this.canvas.style.cursor = this.getTrackSelectCursor(TIMELINE_STATE.activeTool, e.shiftKey);
                this.hideMarkerTooltip();
                if (TIMELINE_STATE.hoveredMarkerId !== null) {
                    TIMELINE_STATE.hoveredMarkerId = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                if (TIMELINE_STATE.hoveredFadeHandle !== null) {
                    TIMELINE_STATE.hoveredFadeHandle = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                return;
            }

            // Se a ferramenta Slip estiver ativa, define o cursor apropriado
            if (TIMELINE_STATE.activeTool === "slip") {
                this.canvas.style.cursor = this.getSlipCursor();
                this.hideMarkerTooltip();
                if (TIMELINE_STATE.hoveredMarkerId !== null) {
                    TIMELINE_STATE.hoveredMarkerId = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                if (TIMELINE_STATE.hoveredFadeHandle !== null) {
                    TIMELINE_STATE.hoveredFadeHandle = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                return;
            }

            // Se a ferramenta Rate Stretch estiver ativa, atualiza cursor direcional baseado na borda do clipe sob o mouse
            if (TIMELINE_STATE.activeTool === "rate-stretch") {
                const hit = this.findClipAt(frame, track, y);
                if (hit && hit.type === "clip") {
                    const clip = hit.data;
                    const clipStart = clip.timelineStartFrame || 0;
                    const clipDur = Math.max(1, (clip.outFrame || 0) - (clip.inFrame || 0));
                    const midFrame = clipStart + clipDur / 2;
                    const edge = frame >= midFrame ? "right" : "left";
                    this.canvas.style.cursor = this.getRateStretchCursor(edge);
                } else {
                    this.canvas.style.cursor = this.getRateStretchCursor("right");
                }
                this.hideMarkerTooltip();
                if (TIMELINE_STATE.hoveredMarkerId !== null) {
                    TIMELINE_STATE.hoveredMarkerId = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                if (TIMELINE_STATE.hoveredFadeHandle !== null) {
                    TIMELINE_STATE.hoveredFadeHandle = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                return;
            }

            // Se a ferramenta Rolling Edit estiver ativa, detecta costura adjacente
            if (TIMELINE_STATE.activeTool === "rolling") {
                this.hideMarkerTooltip();
                if (TIMELINE_STATE.hoveredMarkerId !== null) {
                    TIMELINE_STATE.hoveredMarkerId = null;
                }
                if (TIMELINE_STATE.hoveredFadeHandle !== null) {
                    TIMELINE_STATE.hoveredFadeHandle = null;
                }
                const rollingHit = this.getRollingHit(x, track, 8);
                if (rollingHit) {
                    this.canvas.style.cursor = this.getRollingCursor();
                    if (this.renderer) {
                        this.renderer.rollingGuide = {
                            frame: rollingHit.seamFrame,
                            track: track
                        };
                        this.renderer.requestRedraw();
                    }
                } else {
                    this.canvas.style.cursor = "default";
                    if (this.renderer && this.renderer.rollingGuide) {
                        this.renderer.rollingGuide = null;
                        this.renderer.requestRedraw();
                    }
                }
                return;
            }

            this.hideMarkerTooltip();
            if (TIMELINE_STATE.hoveredMarkerId !== null) {
                TIMELINE_STATE.hoveredMarkerId = null;
                if (this.renderer) this.renderer.requestRedraw();
            }

            // Hover sobre transições de corte
            if (track && typeof TIMELINE_STATE.getTransitionHit === "function") {
                const trimHit = this.getTrimHit(x, track);
                const transHit = TIMELINE_STATE.getTransitionHit(track, frame, 4);
                const isSelected = transHit && TIMELINE_STATE.selectedTransitionId === transHit.transition.id;

                if (transHit && (!trimHit || isSelected || transHit.edge === "body")) {
                    if (transHit.edge === "left" || transHit.edge === "right") {
                        this.canvas.style.cursor = CURSOR_TRANSITION_RESIZE;
                        this.canvas.setAttribute("data-tooltip", "Transição: Arraste para ajustar duração (Segure Alt para ajuste assimétrico)");
                    } else {
                        this.canvas.style.cursor = "pointer";
                        this.canvas.setAttribute("data-tooltip", "Transição: Clique para selecionar ou botão direito para opções");
                    }
                    if (TIMELINE_STATE.hoveredTransitionId !== transHit.transition.id) {
                        TIMELINE_STATE.hoveredTransitionId = transHit.transition.id;
                        if (this.renderer) this.renderer.requestRedraw();
                    }
                    if (TIMELINE_STATE.hoveredFadeHandle !== null) {
                        TIMELINE_STATE.hoveredFadeHandle = null;
                        if (this.renderer) this.renderer.requestRedraw();
                    }
                    this.hideHoverPreview();
                    return;
                } else if (TIMELINE_STATE.hoveredTransitionId !== null) {
                    TIMELINE_STATE.hoveredTransitionId = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
            }

            const hit = this.findClipAt(frame, track, y);
            if (hit && hit.type === "clip") {
                const fadeZone = this.checkFadeZone(x, y, hit.data, false);
                if (fadeZone) {
                    if (fadeZone.type === "duration") {
                        this.canvas.style.cursor = "ew-resize";
                    } else if (fadeZone.type === "curve") {
                        this.canvas.style.cursor = "ns-resize";
                    }
                    const newHandle = { clipId: hit.data.id, side: fadeZone.side, type: fadeZone.type };
                    if (!TIMELINE_STATE.hoveredFadeHandle || 
                        TIMELINE_STATE.hoveredFadeHandle.clipId !== newHandle.clipId ||
                        TIMELINE_STATE.hoveredFadeHandle.side !== newHandle.side ||
                        TIMELINE_STATE.hoveredFadeHandle.type !== newHandle.type) {
                        TIMELINE_STATE.hoveredFadeHandle = newHandle;
                        if (this.renderer) this.renderer.requestRedraw();
                    }
                    this.hideHoverPreview();
                    return;
                } else {
                    if (TIMELINE_STATE.hoveredFadeHandle !== null) {
                        TIMELINE_STATE.hoveredFadeHandle = null;
                        if (this.renderer) this.renderer.requestRedraw();
                    }
                }

                if (this.renderer && this.renderer.hoveredGap) {
                    this.renderer.hoveredGap = null;
                    this.renderer.requestRedraw();
                }
                const trimHit = this.getTrimHit(x, track);
                const syncBadge = (this.renderer && typeof this.renderer.getSyncBadgeRect === "function") ? this.renderer.getSyncBadgeRect(hit.data.id) : (hit.data._syncBadgeRect || null);
                const isOverSyncBadge = syncBadge &&
                    x >= syncBadge.x && x <= (syncBadge.x + syncBadge.w) &&
                    y >= syncBadge.y && y <= (syncBadge.y + syncBadge.h);

                if (isOverSyncBadge && syncBadge.status) {
                    this.canvas.style.cursor = "pointer";
                    const status = syncBadge.status;
                    const partnerName = status.partnerKind === "video" ? "vídeo" : "áudio";
                    const lateOrEarly = status.offset > 0 ? "atrasado" : "adiantado";
                    const absOffset = Math.abs(status.offset);
                    const qWord = absOffset === 1 ? "quadro" : "quadros";
                    this.canvas.setAttribute("data-tooltip", `Fora de sincronia: ${status.text} ${qWord} (${lateOrEarly} em relação ao ${partnerName}) • Clique ou use botão direito para ressincronizar`);
                    if (this.faixaControlador && this.faixaControlador.limparHover() && this.renderer) this.renderer.requestRedraw();
                } else if (trimHit) {
                    this.canvas.style.cursor = this.getTrimCursor(trimHit.activeSide, trimHit.isUnited);
                    const curTip = typeof this.canvas.getAttribute === "function" ? this.canvas.getAttribute("data-tooltip") : null;
                    if (curTip && curTip.startsWith("Fora de sincronia:") && typeof this.canvas.removeAttribute === "function") this.canvas.removeAttribute("data-tooltip");
                    if (this.faixaControlador && this.faixaControlador.limparHover() && this.renderer) this.renderer.requestRedraw();
                } else {
                    const faixaHover = this.faixaControlador ? this.faixaControlador.onMouseMove(e, { clip: hit.data, x, y }) : null;
                    if (faixaHover && faixaHover.hoverMudou && this.renderer) this.renderer.requestRedraw();
                    if (faixaHover && faixaHover.hit && faixaHover.hit.tipo === "ponto") {
                        this.canvas.style.cursor = "pointer";
                    } else if (faixaHover && faixaHover.addPointMode) {
                        this.canvas.style.cursor = CURSOR_VOLUME_ADD_POINT;
                    } else if (faixaHover && faixaHover.hit && faixaHover.hit.tipo === "linha") {
                        this.canvas.style.cursor = "ns-resize";
                    } else {
                        this.canvas.style.cursor = "grab";
                    }
                    const curTip = typeof this.canvas.getAttribute === "function" ? this.canvas.getAttribute("data-tooltip") : null;
                    if (curTip && curTip.startsWith("Fora de sincronia:") && typeof this.canvas.removeAttribute === "function") this.canvas.removeAttribute("data-tooltip");
                }
            } else {
                if (this.faixaControlador && this.faixaControlador.limparHover() && this.renderer) {
                    this.renderer.requestRedraw();
                }
                if (TIMELINE_STATE.hoveredFadeHandle !== null) {
                    TIMELINE_STATE.hoveredFadeHandle = null;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                const gap = track ? TIMELINE_STATE.getGapAt(frame, track) : null;
                if (this.renderer) {
                    const prevGap = this.renderer.hoveredGap;
                    const isDifferent = (!prevGap && gap) || (prevGap && !gap) || (prevGap && gap && (prevGap.trackId !== gap.trackId || prevGap.startFrame !== gap.startFrame));
                    if (isDifferent) {
                        this.renderer.hoveredGap = gap;
                        this.renderer.requestRedraw();
                    }
                }
                const trimHit = this.getTrimHit(x, track);
                if (trimHit) {
                    this.canvas.style.cursor = this.getTrimCursor(trimHit.activeSide, trimHit.isUnited);
                } else {
                    this.canvas.style.cursor = "default";
                    this.canvas.removeAttribute("title");
                    const curTip = this.canvas.getAttribute("data-tooltip");
                    if (curTip && curTip.startsWith("Fora de sincronia:")) this.canvas.removeAttribute("data-tooltip");
                }
            }
        } else if (!this.dragState) {
            if (TIMELINE_STATE.activeTool === "marquee") {
                this.canvas.style.cursor = "crosshair";
            } else if (TIMELINE_STATE.activeTool === "slip") {
                this.canvas.style.cursor = this.getSlipCursor();
            } else if (TIMELINE_STATE.activeTool === "slide") {
                this.canvas.style.cursor = this.getSlideCursor();
            } else if (TIMELINE_STATE.activeTool === "rolling") {
                this.canvas.style.cursor = this.getRollingCursor();
                if (this.renderer && this.renderer.rollingGuide) {
                    this.renderer.rollingGuide = null;
                    this.renderer.requestRedraw();
                }
            } else if (TIMELINE_STATE.activeTool === "track-forward" || TIMELINE_STATE.activeTool === "track-backward") {
                this.canvas.style.cursor = this.getTrackSelectCursor(TIMELINE_STATE.activeTool, e.shiftKey);
            }
            this.hideMarkerTooltip();
            if (TIMELINE_STATE.hoveredMarkerId !== null) {
                TIMELINE_STATE.hoveredMarkerId = null;
                if (this.renderer) this.renderer.requestRedraw();
            }
            if (TIMELINE_STATE.hoveredFadeHandle !== null) {
                TIMELINE_STATE.hoveredFadeHandle = null;
                if (this.renderer) this.renderer.requestRedraw();
            }
            this.canvas.removeAttribute("title");
        }

        if (!this.dragState && this.marqueeCandidate) {
            const dist = Math.hypot(e.clientX - this.marqueeCandidate.clientX, e.clientY - this.marqueeCandidate.clientY);
            if (dist >= 4) {
                this.dragState = "marquee";
                this.marqueeState = this.marqueeCandidate;
                this.marqueeCandidate = null;
                TIMELINE_STATE.clearSelectedGap();
                if (this.canvas) this.canvas.style.cursor = "crosshair";
            }
        }

        if (!this.dragState) {
            return;
        }

        // Processar arrastes baseados no estado
        if (this.dragState === "marquee" && this.marqueeState) {
            if (this.canvas) this.canvas.style.cursor = "crosshair";
            const currentY = Math.max(this.renderer ? this.renderer.rulerHeight : 30, y);
            this.marqueeState.currentX = x;
            this.marqueeState.currentY = currentY;

            const minX = Math.min(this.marqueeState.startX, x);
            const maxX = Math.max(this.marqueeState.startX, x);
            const minY = Math.min(this.marqueeState.startY, currentY);
            const maxY = Math.max(this.marqueeState.startY, currentY);

            if (this.renderer) {
                this.renderer.marqueeBox = {
                    x: minX,
                    y: minY,
                    width: maxX - minX,
                    height: maxY - minY
                };
            }

            const { clipIds, markerIds } = this.computeMarqueeIntersections({ x1: minX, x2: maxX, y1: minY, y2: maxY });

            let mode = "replace";
            if (e.shiftKey) mode = "add";
            else if (e.altKey) mode = "subtract";

            TIMELINE_STATE.applyMarqueeSelection(
                clipIds,
                markerIds,
                mode,
                this.marqueeState.initialClips,
                this.marqueeState.initialMarkers
            );

            this.refreshClipInspector();
            if (this.renderer) this.renderer.requestRedraw();
        }
        else if (this.dragState === "drag-in-point") {
            if (this.canvas) this.canvas.style.cursor = CURSOR_MARK_IN;
            const rawFrame = Math.max(0, Math.round(frame));
            const isSnapDisabled = !TIMELINE_STATE.snappingEnabled || e.altKey;
            const snappedFrame = isSnapDisabled ? rawFrame : this.snapFrame(rawFrame, 8);
            const maxAllowed = (TIMELINE_STATE.outFrame !== null) ? TIMELINE_STATE.outFrame - 1 : Infinity;
            const targetFrame = Math.min(maxAllowed, Math.max(0, snappedFrame));
            TIMELINE_STATE.setInPoint(targetFrame);
            if (this.renderer) this.renderer.requestRedraw();
        }
        else if (this.dragState === "drag-out-point") {
            if (this.canvas) this.canvas.style.cursor = CURSOR_MARK_OUT;
            const rawFrame = Math.max(1, Math.round(frame));
            const isSnapDisabled = !TIMELINE_STATE.snappingEnabled || e.altKey;
            const snappedFrame = isSnapDisabled ? rawFrame : this.snapFrame(rawFrame, 8);
            const minAllowed = (TIMELINE_STATE.inFrame !== null) ? TIMELINE_STATE.inFrame + 1 : 1;
            const targetFrame = Math.max(minAllowed, snappedFrame);
            TIMELINE_STATE.setOutPoint(targetFrame);
            if (this.renderer) this.renderer.requestRedraw();
        }
        else if (this.dragState === "drag-in-out-span") {
            if (this.canvas) this.canvas.style.cursor = CURSOR_IN_OUT_SPAN;
            const dx = e.clientX - this.dragStartMouseX;
            const deltaFrames = Math.round(dx / TIMELINE_STATE.zoom);
            const dur = Math.max(1, this.dragStartOutFrame - this.dragStartInFrame);
            let newIn = Math.max(0, this.dragStartInFrame + deltaFrames);
            let newOut = newIn + dur;
            TIMELINE_STATE.inFrame = newIn;
            TIMELINE_STATE.outFrame = newOut;
            STATE.emit("timelineInOutChanged", { inFrame: newIn, outFrame: newOut });
            if (this.renderer) this.renderer.requestRedraw();
        }
        else if (this.dragState === "scrub") {
            if (this.canvas) this.canvas.style.cursor = CURSOR_PLAYHEAD;
            this.updatePlayhead(frame);
        } 
        else if (this.dragState === "drag-marker" && this.draggedMarkerId) {
            TIMELINE_STATE.hoveredMarkerId = this.draggedMarkerId;
            const snappedFrame = this.snapFrame(Math.max(0, Math.round(frame)));
            TIMELINE_STATE.updateMarker(this.draggedMarkerId, { frame: snappedFrame });
            this.updatePlayhead(snappedFrame);

            const activeMarker = TIMELINE_STATE.getMarker(this.draggedMarkerId);
            if (activeMarker) {
                this.showMarkerTooltip(activeMarker, e.clientX, e.clientY);
            }
        }
        else if (this.dragState === "pan") {
            const dx = e.clientX - this.dragStartMouseX;
            const deltaFrames = dx / TIMELINE_STATE.zoom;
            TIMELINE_STATE.setScrollLeftFrame(this.dragStartClipFrame - deltaFrames);
        }
        else if (this.dragState === "drag-selection" && this.dragInitialClipPositions) {
            if (this.canvas) this.canvas.style.cursor = "grabbing";
            if (Math.abs(e.clientX - this.dragStartMouseX) > 2 || Math.abs(e.clientY - this.dragStartMouseY) > 2) {
                this.dragHasMoved = true;
            }

            const dx = e.clientX - this.dragStartMouseX;
            const rawDelta = Math.round(dx / TIMELINE_STATE.zoom);
            const minPossibleDelta = -this.dragMinStartFrame;
            let deltaFrames = Math.max(minPossibleDelta, rawDelta);
            let snapGuideFrame = null;

            let mode = TIMELINE_STATE.dragCollisionMode || "clamp";
            if (e.shiftKey) mode = "overwrite";
            else if (e.ctrlKey || e.metaKey) mode = "ripple";
            this.currentDragMode = mode;

            // Mudança vertical de pistas para a seleção inteira (Item 6)
            let trackDelta = 0;
            if (this.dragAnchorClip && track) {
                const allTracks = TIMELINE_STATE.tracks || [];
                const anchorKind = TIMELINE_STATE.trackKindOf(this.dragAnchorClip.track);
                const sameKindTracks = allTracks.filter(t => (t.kind || "video") === anchorKind && !t.locked).map(t => t.id);
                const fromIdx = sameKindTracks.indexOf(this.dragAnchorClip.track);
                const toIdx = sameKindTracks.indexOf(track);
                if (fromIdx !== -1 && toIdx !== -1) {
                    trackDelta = toIdx - fromIdx;
                }
            }

            // No modo clamp (bloqueio sólido), calcula a barreira física contra clipes fixos das pistas
            if (mode === "clamp") {
                const cuts = STATE.activeTimelineCuts || [];
                const selectedIds = new Set(this.dragInitialClipPositions.keys());
                let allowedMinDelta = minPossibleDelta;
                let allowedMaxDelta = Infinity;

                for (const [clipId, initPos] of this.dragInitialClipPositions.entries()) {
                    const cDur = initPos.duration;
                    const cStart = initPos.startFrame;
                    const cEnd = cStart + cDur;
                    const curTrack = this.resolveGroupTargetTrack(initPos.track, trackDelta);
                    const trackCuts = cuts.filter(x => x.track === curTrack && !selectedIds.has(x.id));

                    for (const other of trackCuts) {
                        const oStart = other.timelineStartFrame || 0;
                        const oEnd = oStart + (other.outFrame - other.inFrame);

                        // Vizinho à esquerda
                        if (oEnd <= cStart) {
                            allowedMinDelta = Math.max(allowedMinDelta, oEnd - cStart);
                        }
                        // Vizinho à direita
                        if (oStart >= cEnd) {
                            allowedMaxDelta = Math.min(allowedMaxDelta, oStart - cEnd);
                        }
                    }
                }

                deltaFrames = Math.max(allowedMinDelta, Math.min(allowedMaxDelta, deltaFrames));
            }

            // Snapping magnético contra playhead, marcadores e clipes fora da seleção
            const isSnapDisabled = !TIMELINE_STATE.snappingEnabled || e.altKey;
            if (!isSnapDisabled && mode !== "clamp") {
                const ignoredIds = Array.from(this.dragInitialClipPositions.keys());
                const cuts = STATE.activeTimelineCuts || [];
                for (const cid of Array.from(this.dragInitialClipPositions.keys())) {
                    const c = cuts.find(x => x.id === cid);
                    if (c && c.link_id) {
                        const partner = cuts.find(x => x.id !== c.id && x.link_id === c.link_id);
                        if (partner) ignoredIds.push(partner.id);
                    }
                }
                const snapRes = this.snapSelectionDelta(this.dragInitialClipPositions, rawDelta, 8, ignoredIds);
                deltaFrames = Math.max(minPossibleDelta, snapRes.deltaFrames);
                snapGuideFrame = snapRes.snapGuideFrame;
            }

            const cuts = [...STATE.activeTimelineCuts];
            for (const [clipId, initPos] of this.dragInitialClipPositions.entries()) {
                const cut = cuts.find(c => c.id === clipId);
                if (cut) {
                    cut.timelineStartFrame = Math.max(0, initPos.startFrame + deltaFrames);
                    cut.timeline_start = cut.timelineStartFrame / (TIMELINE_STATE.fps || 24);
                    cut.track = this.resolveGroupTargetTrack(initPos.track, trackDelta);
                }
            }
            STATE.activeTimelineCuts = cuts;

            if (this.renderer) {
                const leadingFrame = Math.max(0, this.dragMinStartFrame + deltaFrames);
                this.renderer.activeSnapFrame = snapGuideFrame;
                this.renderer.dropIndicator = {
                    type: mode,
                    frame: leadingFrame,
                    trackId: this.dragAnchorClip ? this.resolveGroupTargetTrack(this.dragAnchorClip.track, trackDelta) : "V1",
                    durationFrames: 0
                };
                this.renderer.requestRedraw();
            }
        }
        else if (this.dragState === "slip" && this.draggedClipId) {
            if (this.canvas) this.canvas.style.cursor = this.getSlipCursor();
            const dx = e.clientX - this.dragStartMouseX;
            // A imagem acompanha a mão: puxar para a direita traz o que vem antes no arquivo.
            // O "|| 0" evita o -0 no contador.
            const rawDelta = -Math.round(dx / TIMELINE_STATE.zoom) || 0;
            const fps = TIMELINE_STATE.fps || 24;
            const slipLinked = !e.altKey;

            const res = TIMELINE_STATE.slipClip(
                this.draggedClipId,
                rawDelta,
                slipLinked,
                this.dragStartInFrame,
                this.dragStartOutFrame,
                this.dragPartnerStartInFrame,
                this.dragPartnerStartOutFrame
            );

            const actualDelta = res ? res.appliedDelta : rawDelta;
            this.showSlipTooltip(e.clientX, e.clientY, actualDelta, fps, !slipLinked, this.textoDoLimite(res));

            const clip = STATE.activeTimelineCuts.find(c => c.id === this.draggedClipId);
            if (clip) {
                this.syncPlayerToClip(clip, { arrastando: true });
            }

            if (this.renderer) this.renderer.requestRedraw();
        }
        else if (this.dragState === "slide" && this.draggedClipId) {
            if (this.canvas) this.canvas.style.cursor = this.getSlideCursor();
            const dx = e.clientX - this.dragStartMouseX;
            const rawDelta = Math.round(dx / TIMELINE_STATE.zoom);
            const fps = TIMELINE_STATE.fps || 24;
            const slideLinked = !e.altKey;

            const res = TIMELINE_STATE.slideClip(
                this.draggedClipId,
                rawDelta,
                slideLinked,
                this.dragSlideBase
            );

            const actualDelta = res ? res.appliedDelta : rawDelta;
            this.showSlideTooltip(e.clientX, e.clientY, actualDelta, fps, !slideLinked, this.textoDoLimite(res));

            const clip = STATE.activeTimelineCuts.find(c => c.id === this.draggedClipId);
            if (clip) {
                this.syncPlayerToClip(clip, { arrastando: true });
            }

            if (res && window.player && res.leftClip && res.rightClip) {
                // Instantes da FONTE (velocidade/reverso inclusos): o 2-Up busca direto neles.
                const outgoingTime = TIMELINE_STATE.fonteNaPosicao(res.leftClip, (res.leftClip.outFrame - res.leftClip.inFrame));
                const incomingTime = TIMELINE_STATE.fonteNaPosicao(res.rightClip, 0);
                window.player.show2UpPreview(res.leftClip, outgoingTime, res.rightClip, incomingTime);
            }

            if (this.renderer) this.renderer.requestRedraw();
        }
        else if (this.dragState === "rolling" && this.dragRollingBase) {
            if (this.canvas) this.canvas.style.cursor = this.getRollingCursor();
            const dx = e.clientX - this.dragStartMouseX;
            const rawDelta = Math.round(dx / TIMELINE_STATE.zoom);
            const fps = TIMELINE_STATE.fps || 24;
            const syncLinked = !e.altKey;

            const res = TIMELINE_STATE.rollingEdit(
                this.dragRollingBase.leftClipId,
                this.dragRollingBase.rightClipId,
                rawDelta,
                syncLinked,
                this.dragRollingBase
            );

            const actualDelta = res ? res.appliedDelta : rawDelta;
            const fusaoEncurtada = res && (res.fusoes || []).find(fu => fu.encurtada);
            this.dragRollingBase.fusaoEncurtada = fusaoEncurtada
                ? { de: fusaoEncurtada.de[0] + fusaoEncurtada.de[1], para: fusaoEncurtada.para[0] + fusaoEncurtada.para[1] }
                : null;
            this.showRollingTooltip(e.clientX, e.clientY, actualDelta, fps, !syncLinked,
                [this.textoDoLimite(res), this.textoFusaoEncurtada(this.dragRollingBase.fusaoEncurtada)].filter(Boolean).join("<br>") || null);

            if (this.renderer) {
                this.renderer.rollingGuide = {
                    frame: this.dragRollingSeamFrame + actualDelta,
                    track: this.dragRollingBase.track
                };
            }

            if (res && window.player && res.leftClip && res.rightClip) {
                const outgoingTime = TIMELINE_STATE.fonteNaPosicao(res.leftClip, Math.max(0, (res.leftClip.outFrame - res.leftClip.inFrame) - 1));
                const incomingTime = TIMELINE_STATE.fonteNaPosicao(res.rightClip, 0);
                window.player.show2UpPreview(res.leftClip, outgoingTime, res.rightClip, incomingTime);
            }

            if (this.renderer) this.renderer.requestRedraw();
        }
        else if (this.dragState === "drag-clip" && this.draggedClipId) {
            if (this.canvas) this.canvas.style.cursor = "grabbing";
            if (Math.abs(e.clientX - this.dragStartMouseX) > 2 || Math.abs(e.clientY - this.dragStartMouseY) > 2) {
                this.dragHasMoved = true;
            }

            const mouseDeltaX = e.clientX - (this.dragLastMouseX !== null ? this.dragLastMouseX : e.clientX);
            if (mouseDeltaX > 1) this.dragDirection = 1;
            else if (mouseDeltaX < -1) this.dragDirection = -1;
            this.dragLastMouseX = e.clientX;

            const baseCuts = this.dragOriginalCuts || STATE.activeTimelineCuts || [];
            const clip = baseCuts.find(c => c.id === this.draggedClipId);
            const dx = e.clientX - this.dragStartMouseX;
            const deltaFrames = Math.round(dx / TIMELINE_STATE.zoom);
            const rawStart = Math.max(0, this.dragStartClipFrame + deltaFrames);
            const clipDuration = clip ? (clip.outFrame - clip.inFrame) : 0;

            const isSnapDisabled = !TIMELINE_STATE.snappingEnabled || e.altKey;
            let snappedStart = rawStart;
            let snapGuideFrame = null;

            if (!isSnapDisabled && clip) {
                const ignoredIds = [clip.id];
                if (this.dragClipLinked !== false && clip.link_id) {
                    const partner = baseCuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
                    if (partner) ignoredIds.push(partner.id);
                }
                const snapRes = this.snapClip(rawStart, clipDuration, 8, ignoredIds);
                snappedStart = snapRes.snappedStart;
                snapGuideFrame = snapRes.snapGuideFrame;
            }

            // Trilha de destino: qualquer pista não travada sob o mouse
            let targetTrack = null;
            const trackObj = track ? TIMELINE_STATE.getTrack(track) : null;
            if (trackObj && trackObj.kind !== "ai" && !trackObj.locked) {
                targetTrack = track;
            }

            let mode = TIMELINE_STATE.dragCollisionMode || "clamp";
            if (e.shiftKey) {
                mode = "overwrite";
            } else if (e.ctrlKey || e.metaKey) {
                mode = "ripple";
            }
            this.currentDragMode = mode;

            if (mode === "overwrite") {
                this.simulatedRippleResult = null;
                const isMovingBackwards = this.dragDirection < 0 || snappedStart < this.dragStartClipFrame;
                // 1. Simulação Dinâmica Não-Destrutiva
                const sim = TIMELINE_STATE.simulateOverwrite(this.draggedClipId, snappedStart, targetTrack, this.dragOriginalCuts, isMovingBackwards);
                STATE.activeTimelineCuts = sim.simulatedCuts;
                this.simulatedOverwriteResult = sim;

                // 2. Monitor 2-Up Contextual (Tela Dupla)
                if (window.player) {
                    window.player.show2UpPreview(sim.outgoingClip, sim.outgoingTime, sim.incomingClip, sim.incomingTime);
                }

                // 3. Drop indicator simplificado (sem caixa roxa sobreposta)
                if (this.renderer) {
                    this.renderer.activeSnapFrame = snapGuideFrame;
                    this.renderer.dropIndicator = null;
                    this.renderer.requestRedraw();
                }
            } else if (mode === "ripple") {
                this.simulatedOverwriteResult = null;
                const isMovingBackwards = this.dragDirection < 0 || snappedStart < this.dragStartClipFrame;
                // 1. Simulação Dinâmica Não-Destrutiva de Ripple
                const sim = TIMELINE_STATE.simulateRipple(this.draggedClipId, snappedStart, targetTrack, this.dragOriginalCuts, isMovingBackwards);
                STATE.activeTimelineCuts = sim.simulatedCuts;
                this.simulatedRippleResult = sim;

                // 2. Monitor 2-Up Contextual (Tela Dupla para Inserção Ripple)
                if (window.player) {
                    window.player.show2UpPreview(sim.outgoingClip, sim.outgoingTime, sim.incomingClip, sim.incomingTime);
                }

                // 3. Drop indicator simplificado
                if (this.renderer) {
                    this.renderer.activeSnapFrame = snapGuideFrame;
                    this.renderer.dropIndicator = null;
                    this.renderer.requestRedraw();
                }
            } else {
                this.simulatedOverwriteResult = null;
                this.simulatedRippleResult = null;
                if (window.player) window.player.hide2UpPreview();

                // Se estava em overwrite/ripple simulado e voltou para clamp, restaura a timeline antes do cálculo de clamp
                if (this.dragOriginalCuts) {
                    STATE.activeTimelineCuts = JSON.parse(JSON.stringify(this.dragOriginalCuts));
                }

                if (this.renderer && clip) {
                    this.renderer.activeSnapFrame = snapGuideFrame;
                    this.renderer.dropIndicator = {
                        type: mode,
                        frame: snappedStart,
                        trackId: targetTrack || clip.track,
                        durationFrames: clipDuration
                    };
                }

                this.moveClip(this.draggedClipId, snappedStart, targetTrack, mode, (this.dragClipLinked !== false));
            }
        }
        else if (this.dragState === "trim-left" && this.draggedClipId) {
            this.restaurarBaseDoTrim?.();
            if (this.canvas) this.canvas.style.cursor = this.getTrimCursor("right", this.dragTrimIsUnited);
            const clip = STATE.activeTimelineCuts.find(c => c.id === this.draggedClipId);
            const dx = e.clientX - this.dragStartMouseX;
            const rawDelta = Math.round(dx / TIMELINE_STATE.zoom);
            let deltaFrames = rawDelta;
            let snapGuideFrame = null;

            const isSnapDisabled = !TIMELINE_STATE.snappingEnabled || e.altKey;
            if (!isSnapDisabled && clip) {
                const rawStart = this.dragStartClipFrame + rawDelta;
                const ignoredIds = [clip.id];
                if (clip.link_id) {
                    const partner = STATE.activeTimelineCuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
                    if (partner) ignoredIds.push(partner.id);
                }
                const snappedStart = this.snapFrame(rawStart, 8, ignoredIds);
                if (snappedStart !== rawStart) {
                    deltaFrames = snappedStart - this.dragStartClipFrame;
                    snapGuideFrame = snappedStart;
                }
            }

            if (this.renderer) this.renderer.activeSnapFrame = snapGuideFrame;
            const isRipple = e.ctrlKey || e.metaKey;
            const trimLinked = this.dragTrimLinked;
            this.trimClipLeft(this.draggedClipId, deltaFrames, isRipple, trimLinked);
        }
        else if (this.dragState === "trim-right" && this.draggedClipId) {
            this.restaurarBaseDoTrim?.();
            if (this.canvas) this.canvas.style.cursor = this.getTrimCursor("left", this.dragTrimIsUnited);
            const clip = STATE.activeTimelineCuts.find(c => c.id === this.draggedClipId);
            const dx = e.clientX - this.dragStartMouseX;
            const rawDelta = Math.round(dx / TIMELINE_STATE.zoom);
            let deltaFrames = rawDelta;
            let snapGuideFrame = null;

            const isSnapDisabled = !TIMELINE_STATE.snappingEnabled || e.altKey;
            if (!isSnapDisabled && clip) {
                const initialEnd = this.dragStartClipFrame + (this.dragStartOutFrame - this.dragStartInFrame);
                const rawEnd = initialEnd + rawDelta;
                const ignoredIds = [clip.id];
                if (clip.link_id) {
                    const partner = STATE.activeTimelineCuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
                    if (partner) ignoredIds.push(partner.id);
                }
                const snappedEnd = this.snapFrame(rawEnd, 8, ignoredIds);
                if (snappedEnd !== rawEnd) {
                    deltaFrames = snappedEnd - initialEnd;
                    snapGuideFrame = snappedEnd;
                }
            }

            if (this.renderer) this.renderer.activeSnapFrame = snapGuideFrame;
            const isRipple = e.ctrlKey || e.metaKey;
            const trimLinked = this.dragTrimLinked;
            this.trimClipRight(this.draggedClipId, deltaFrames, isRipple, trimLinked);
        }
        else if ((this.dragState === "rate-stretch-right" || this.dragState === "rate-stretch-left") && this.draggedClipId) {
            const isRight = this.dragState === "rate-stretch-right";
            if (this.canvas) this.canvas.style.cursor = this.getRateStretchCursor(isRight ? "right" : "left");
            const clip = STATE.activeTimelineCuts.find(c => c.id === this.draggedClipId);
            if (!clip) return;

            const dx = e.clientX - this.dragStartMouseX;
            const rawDelta = Math.round(dx / TIMELINE_STATE.zoom);
            let snapGuideFrame = null;

            const fps = TIMELINE_STATE.fps || 24;
            const oldDur = Math.max(1, this.dragStartOutFrame - this.dragStartInFrame);
            const baseMediaFrames = this.dragStartSourceDuration || oldDur;

            // Clamping de velocidade: 10% (0.1x) a 1000% (10.0x)
            const minAllowedDur = Math.max(1, Math.round(baseMediaFrames / 10.0)); // 1000%
            const maxAllowedDur = Math.max(1, Math.round(baseMediaFrames / 0.1));  // 10%

            const isSnapDisabled = !TIMELINE_STATE.snappingEnabled || e.altKey;

            let candidateDur = oldDur;
            let candidateStart = this.dragStartClipFrame;

            if (isRight) {
                const initialEnd = this.dragStartClipFrame + oldDur;
                let rawEnd = initialEnd + rawDelta;

                if (!isSnapDisabled) {
                    const ignoredIds = [clip.id];
                    if (clip.link_id) {
                        const partner = STATE.activeTimelineCuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
                        if (partner) ignoredIds.push(partner.id);
                    }
                    const snappedEnd = this.snapFrame(rawEnd, 8, ignoredIds);
                    if (snappedEnd !== rawEnd) {
                        snapGuideFrame = snappedEnd;
                        rawEnd = snappedEnd;
                    }
                }

                // Clamping contra vizinho da frente na mesma pista
                if (!e.shiftKey && Number.isFinite(this.dragRateStretchMaxEnd)) {
                    rawEnd = Math.min(rawEnd, this.dragRateStretchMaxEnd);
                }

                candidateDur = Math.max(minAllowedDur, Math.min(maxAllowedDur, rawEnd - this.dragStartClipFrame));
            } else {
                // Arraste pela borda esquerda
                const initialStart = this.dragStartClipFrame;
                const fixedEnd = this.dragStartClipFrame + oldDur;
                let rawStart = initialStart + rawDelta;

                if (!isSnapDisabled) {
                    const ignoredIds = [clip.id];
                    if (clip.link_id) {
                        const partner = STATE.activeTimelineCuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
                        if (partner) ignoredIds.push(partner.id);
                    }
                    const snappedStart = this.snapFrame(rawStart, 8, ignoredIds);
                    if (snappedStart !== rawStart) {
                        snapGuideFrame = snappedStart;
                        rawStart = snappedStart;
                    }
                }

                // Clamping contra início da timeline (>= 0) e vizinho anterior
                const minStart = (!e.shiftKey && typeof this.dragRateStretchMinStart === "number") ? this.dragRateStretchMinStart : 0;
                rawStart = Math.max(minStart, rawStart);

                candidateDur = Math.max(minAllowedDur, Math.min(maxAllowedDur, fixedEnd - rawStart));
                candidateStart = fixedEnd - candidateDur;
            }

            if (this.renderer) this.renderer.activeSnapFrame = snapGuideFrame;

            const computedSpeed = baseMediaFrames / candidateDur;
            this.currentDragRateStretch = {
                durationFrames: candidateDur,
                speed: computedSpeed,
                newTimelineStartFrame: candidateStart
            };

            // Atualização reativa dos dados de prévia do clipe
            clip.speed = computedSpeed;
            clip.timelineStartFrame = candidateStart;
            clip.timeline_start = candidateStart / fps;
            clip.outFrame = clip.inFrame + candidateDur;
            clip.out = (clip.in || 0) + (baseMediaFrames / fps);

            if (this.dragRateStretchLinked && this.dragPartnerClipId) {
                const partner = STATE.activeTimelineCuts.find(c => c.id === this.dragPartnerClipId);
                if (partner) {
                    partner.speed = computedSpeed;
                    partner.timelineStartFrame = candidateStart;
                    partner.timeline_start = candidateStart / fps;
                    partner.outFrame = partner.inFrame + candidateDur;
                    partner.out = (partner.in || 0) + (baseMediaFrames / fps);
                }
            }

            this.showRateStretchTooltip(e.clientX, e.clientY, computedSpeed, candidateDur, (candidateDur - oldDur), fps);
            if (this.renderer) this.renderer.requestRedraw();
        }
        else if ((this.dragState === "fade-in-drag" || this.dragState === "fade-out-drag") && this.draggedClipId) {
            const clip = STATE.activeTimelineCuts.find(c => c.id === this.draggedClipId);
            if (clip) {
                const fps = TIMELINE_STATE.fps || 24;
                const clipDurS = (clip.outFrame - clip.inFrame) / fps;
                const dx = e.clientX - this.dragStartMouseX;
                const deltaS = (this.dragState === "fade-in-drag" ? dx : -dx) / (TIMELINE_STATE.zoom * fps);
                const targetDur = Math.max(0, Math.min(clipDurS, Math.round((this.dragStartFadeDur + deltaS) * 20) / 20));
                
                const side = this.dragState === "fade-in-drag" ? "in" : "out";
                
                // Modifica diretamente no array de efeitos do clipe em memória durante o arrasto
                clip.effects = clip.effects ? clip.effects.map(ef => ({ ...ef })) : [];
                const existing = clip.effects.find(ef => ef.type === "crossfade" && ef.side === side);
                if (targetDur > 0) {
                    if (existing) {
                        existing.duration_s = targetDur;
                    } else {
                        clip.effects.push({
                            type: "crossfade",
                            side,
                            duration_s: targetDur,
                            curve: "linear",
                            tension: 0,
                            disabled: false
                        });
                    }
                } else {
                    clip.effects = clip.effects.filter(ef => !(ef.type === "crossfade" && ef.side === side));
                }

                const eff = clip.effects.find(ef => ef.type === "crossfade" && ef.side === side);
                const curveName = eff ? (FADE_CURVE_PRESETS[eff.curve]?.name || eff.curve || "Linear") : "Linear";
                this.showFadeTooltip(e.clientX, e.clientY, side === "in" ? "Fade In" : "Fade Out", `${targetDur.toFixed(2)}s (${curveName})`);
                
                // Atualiza valor do input no inspector se visível (sem recriar o DOM)
                const doc = this.canvas ? this.canvas.ownerDocument : document;
                const inp = doc.getElementById(side === "in" ? "adj-fadein" : "adj-fadeout");
                if (inp) {
                    inp.value = targetDur;
                    inp.setAttribute("data-tooltip", `${side === "in" ? "Fade In" : "Fade Out"}: ${targetDur}s`);
                }

                if (this.renderer) this.renderer.requestRedraw();
            }
        }
        else if ((this.dragState === "fade-in-curve" || this.dragState === "fade-out-curve") && this.draggedClipId) {
            const clip = STATE.activeTimelineCuts.find(c => c.id === this.draggedClipId);
            if (clip) {
                const side = this.dragState === "fade-in-curve" ? "in" : "out";
                const dy = e.clientY - this.dragStartMouseY;
                const deltaTension = -dy / 60; // 60px de arrasto vertical = 1.0 de tensão
                const targetTension = Math.max(-1.0, Math.min(1.0, Math.round((this.dragStartTension + deltaTension) * 100) / 100));

                clip.effects = clip.effects ? clip.effects.map(ef => ({ ...ef })) : [];
                const existing = clip.effects.find(ef => ef.type === "crossfade" && ef.side === side);
                if (existing) {
                    existing.curve = "custom";
                    existing.tension = targetTension;
                }

                const labelTension = targetTension === 0 ? "Linear" : (targetTension > 0 ? `Logarítmica (+${targetTension.toFixed(2)})` : `Exponencial (${targetTension.toFixed(2)})`);
                this.showFadeTooltip(e.clientX, e.clientY, `Curva Fade ${side === "in" ? "In" : "Out"}`, labelTension);
                
                const doc = this.canvas ? this.canvas.ownerDocument : document;
                const sel = doc.getElementById(side === "in" ? "adj-fadein-curve" : "adj-fadeout-curve");
                if (sel) sel.value = "custom";

                if (this.renderer) this.renderer.requestRedraw();
            }
        }
        else if (this.dragState === "audio-vol-kf" && this.faixaControlador) {
            const faixaDrag = this.faixaControlador.onMouseMove(e, { x, y, frame, track });
            if (this.canvas) {
                const axis = faixaDrag && faixaDrag.modos ? faixaDrag.modos.lockedAxis : null;
                this.canvas.style.cursor = axis === "x" ? "ew-resize" : (axis === "y" ? "ns-resize" : "move");
            }
        }
        else if (this.dragState === "transition-resize" && this.resizingTransition) {
            this.canvas.style.cursor = CURSOR_TRANSITION_RESIZE;
            const tr = this.resizingTransition;
            const dx = e.clientX - this.transitionResizeStartMouseX;
            const deltaFrames = Math.round(dx / (TIMELINE_STATE.zoom || 1));

            const limits = TIMELINE_STATE.getTransitionLimits(tr.id);
            const isAlt = !!e.altKey;

            let newHalfA = this.transitionResizeStartHalfA;
            let newHalfB = this.transitionResizeStartHalfB;
            let hitLimit = false;

            if (isAlt) {
                // Modo Assimétrico: move apenas a borda sob o mouse
                if (this.transitionResizeEdge === "left") {
                    const rawA = this.transitionResizeStartHalfA - deltaFrames;
                    newHalfA = limits ? Math.max(1, Math.min(rawA, limits.maxHalfA)) : Math.max(1, rawA);
                    if (limits && rawA >= limits.maxHalfA) hitLimit = true;
                } else {
                    const rawB = this.transitionResizeStartHalfB + deltaFrames;
                    newHalfB = limits ? Math.max(1, Math.min(rawB, limits.maxHalfB)) : Math.max(1, rawB);
                    if (limits && rawB >= limits.maxHalfB) hitLimit = true;
                }
            } else {
                // Modo Simétrico (Padrão): puxar qualquer lado expande/contrai ambos igualmente
                const delta = (this.transitionResizeEdge === "left") ? -deltaFrames : deltaFrames;
                if (limits) {
                    if (delta >= 0) {
                        // Expansão simétrica: para assim que qualquer um dos dois clipes atingir o teto
                        const maxGrowthA = Math.max(0, limits.maxHalfA - this.transitionResizeStartHalfA);
                        const maxGrowthB = Math.max(0, limits.maxHalfB - this.transitionResizeStartHalfB);
                        const maxAllowedDelta = Math.min(maxGrowthA, maxGrowthB);
                        const effDelta = Math.min(delta, maxAllowedDelta);
                        newHalfA = this.transitionResizeStartHalfA + effDelta;
                        newHalfB = this.transitionResizeStartHalfB + effDelta;
                        if (delta >= maxAllowedDelta && maxAllowedDelta < delta) {
                            hitLimit = true;
                        }
                    } else {
                        // Contração simétrica: até mínimo de 1 frame em ambos
                        const maxShrinkA = Math.max(0, this.transitionResizeStartHalfA - 1);
                        const maxShrinkB = Math.max(0, this.transitionResizeStartHalfB - 1);
                        const maxAllowedShrink = Math.min(maxShrinkA, maxShrinkB);
                        const effShrink = Math.min(-delta, maxAllowedShrink);
                        newHalfA = this.transitionResizeStartHalfA - effShrink;
                        newHalfB = this.transitionResizeStartHalfB - effShrink;
                    }
                    if (newHalfA >= limits.maxHalfA || newHalfB >= limits.maxHalfB) {
                        hitLimit = true;
                    }
                } else {
                    newHalfA = Math.max(1, this.transitionResizeStartHalfA + delta);
                    newHalfB = Math.max(1, this.transitionResizeStartHalfB + delta);
                }
            }

            const updated = TIMELINE_STATE.updateTransitionDuration(tr.id, newHalfA, newHalfB, !isAlt);
            if (updated) {
                if (hitLimit) updated.hitLimit = true;
                this.showTransitionTooltip(e.clientX, e.clientY, updated, isAlt);
                if (this.renderer) this.renderer.requestRedraw();
            }
        }
    }

    onMouseUp(e) {
        this.hideMarkerTooltip();
        this.hideFadeTooltip();
        this.hideSlipTooltip();
        this.hideSlideTooltip();
        this.hideRollingTooltip();
        this.hideTransitionTooltip();
        if (this.renderer) {
            this.renderer.activeSnapFrame = null;
            this.renderer.dropIndicator = null;
        }
        if (this.dragState === "transition-resize") {
            TIMELINE_HISTORY.commit();
            STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
            STATE.emit("timelineTransitionsChanged", TIMELINE_STATE.transitions);
            this.hideTransitionTooltip();
            this.dragState = null;
            this.resizingTransition = null;
            this.transitionResizeEdge = null;
            if (this.canvas) this.canvas.style.cursor = "default";
            if (this.renderer) this.renderer.requestRedraw();
            return;
        }
        if (this.dragState === "slip") {
            TIMELINE_HISTORY.commit();
            STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
            this.dragState = null;
            this.draggedClipId = null;
            this.refreshClipInspector();
            if (this.canvas) {
                this.canvas.style.cursor = TIMELINE_STATE.activeTool === "slip" ? this.getSlipCursor() : "default";
            }
            if (this.renderer) this.renderer.requestRedraw();
            return;
        }
        if (this.dragState === "slide") {
            TIMELINE_HISTORY.commit();
            STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
            this.dragState = null;
            this.draggedClipId = null;
            this.dragSlideBase = null;
            this.refreshClipInspector();
            this.hideSlideTooltip();
            if (this.canvas) {
                this.canvas.style.cursor = TIMELINE_STATE.activeTool === "slide" ? this.getSlideCursor() : "default";
            }
            if (window.player) window.player.hide2UpPreview();
            if (this.renderer) this.renderer.requestRedraw();
            return;
        }
        if (this.dragState === "rolling") {
            TIMELINE_HISTORY.commit();
            STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
            const avisoFusao = this.textoFusaoEncurtada(this.dragRollingBase && this.dragRollingBase.fusaoEncurtada);
            if (avisoFusao && typeof window.showToast === "function") window.showToast(avisoFusao, "warning");
            this.dragState = null;
            this.dragRollingBase = null;
            this.refreshClipInspector();
            this.hideRollingTooltip();
            if (this.canvas) {
                this.canvas.style.cursor = TIMELINE_STATE.activeTool === "rolling" ? this.getRollingCursor() : "default";
            }
            if (window.player) window.player.hide2UpPreview();
            if (this.renderer) {
                this.renderer.rollingGuide = null;
                this.renderer.requestRedraw();
            }
            return;
        }
        if (this.dragState === "marquee") {
            const wasMoved = this.marqueeState && Math.hypot(this.marqueeState.currentX - this.marqueeState.startX, this.marqueeState.currentY - this.marqueeState.startY) > 3;
            if (!wasMoved && TIMELINE_STATE.activeTool === "marquee" && !e.shiftKey && !e.altKey) {
                // Clique simples sem arraste na ferramenta marquee desmarca tudo
                TIMELINE_STATE.clearClipSelection();
                TIMELINE_STATE.clearSelectedMarkers();
                TIMELINE_STATE.clearSelectedGap();
            }
            this.dragState = null;
            this.marqueeState = null;
            this.marqueeCandidate = null;
            if (this.renderer) {
                this.renderer.marqueeBox = null;
                this.renderer.requestRedraw();
            }
            this.refreshClipInspector();
            if (this.canvas) {
                this.canvas.style.cursor = TIMELINE_STATE.activeTool === "marquee" ? "crosshair" : "default";
            }
            return;
        }
        if (this.marqueeCandidate) {
            this.marqueeCandidate = null;
        }
        if (this.dragState === "drag-in-point" || this.dragState === "drag-out-point" || this.dragState === "drag-in-out-span") {
            this.dragState = null;
            TIMELINE_STATE.isAdjustingInOut = false;
            if (this.canvas) this.canvas.style.cursor = "default";
            if (window.triggerAutosave) window.triggerAutosave();
            if (this.renderer) this.renderer.requestRedraw();
            return;
        }
        if (this.dragState === "drag-marker") {
            TIMELINE_HISTORY.commit();
            this.dragState = null;
            this.draggedMarkerId = null;
            TIMELINE_STATE.hoveredMarkerId = null;
            if (this.canvas) this.canvas.style.cursor = "default";
            if (window.triggerAutosave) window.triggerAutosave();
            if (this.renderer) this.renderer.requestRedraw();
            return;
        }
        if (this.dragState === "audio-vol-kf" && this.faixaControlador) {
            this.faixaControlador.onMouseUp();
            STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
            this.dragState = null;
            this.draggedClipId = null;
            this.refreshClipInspector();
            if (this.canvas) this.canvas.style.cursor = "default";
            if (this.renderer) this.renderer.requestRedraw();
            return;
        }
        if (this.dragState && this.dragState.startsWith("fade-")) {
            TIMELINE_HISTORY.commit();
            STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
            this.dragState = null;
            this.draggedClipId = null;
            this.refreshClipInspector();
            if (this.canvas) this.canvas.style.cursor = "default";
            if (this.renderer) this.renderer.requestRedraw();
            return;
        }
        if (this.dragState === "drag-selection") {
            if (this.currentDragMode === "overwrite" && this.dragInitialClipPositions) {
                let cuts = [...STATE.activeTimelineCuts];
                const selIds = Array.from(this.dragInitialClipPositions.keys());
                for (const clipId of selIds) {
                    const c = cuts.find(x => x.id === clipId);
                    if (c) {
                        const cDur = c.outFrame - c.inFrame;
                        cuts = TIMELINE_STATE.overwriteTimeRange(c.track, c.timelineStartFrame, cDur, selIds);
                    }
                }
                STATE.activeTimelineCuts = cuts;
            } else if (this.currentDragMode === "ripple" && this.dragInitialClipPositions) {
                let cuts = [...STATE.activeTimelineCuts];
                const selIds = Array.from(this.dragInitialClipPositions.keys());
                for (const clipId of selIds) {
                    const c = cuts.find(x => x.id === clipId);
                    if (c) {
                        const cDur = c.outFrame - c.inFrame;
                        cuts = TIMELINE_STATE.rippleInsertTimeRange(c.track, c.timelineStartFrame, cDur, selIds);
                    }
                }
                STATE.activeTimelineCuts = cuts;
            }
            TIMELINE_HISTORY.commit();
            STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
            this.dragState = null;
            this.dragInitialClipPositions = null;
            this.dragAnchorClip = null;
            this.draggedClipId = null;
            this.currentDragMode = null;
            this.dragHasMoved = false;
            this.dragDirection = 0;
            this.dragLastMouseX = null;
            this.dragHoppedPastClips = new Set();
            this.refreshClipInspector();
            if (this.canvas) {
                if (TIMELINE_STATE.activeTool === "track-forward" || TIMELINE_STATE.activeTool === "track-backward") {
                    this.canvas.style.cursor = this.getTrackSelectCursor(TIMELINE_STATE.activeTool, e?.shiftKey || false);
                } else {
                    this.canvas.style.cursor = "default";
                }
            }
            if (this.renderer) this.renderer.requestRedraw();
            return;
        }
        if (TIMELINE_STATE.hoveredMarkerId !== null) {
            TIMELINE_STATE.hoveredMarkerId = null;
            if (this.renderer) this.renderer.requestRedraw();
        }
        if (window.player) window.player.hide2UpPreview();

        // Se foi um drag no modo overwrite, consolida o corte simulado atômico
        if (this.dragState === "drag-clip" && this.draggedClipId && this.currentDragMode === "overwrite") {
            if (this.dragHasMoved) {
                if (this.simulatedOverwriteResult && this.simulatedOverwriteResult.simulatedCuts) {
                    STATE.activeTimelineCuts = this.simulatedOverwriteResult.simulatedCuts;
                } else if (this.dragOriginalCuts) {
                    const origClip = this.dragOriginalCuts.find(c => c.id === this.draggedClipId);
                    const curClip = (STATE.activeTimelineCuts || []).find(c => c.id === this.draggedClipId);
                    const targetTrack = curClip ? curClip.track : (origClip ? origClip.track : null);
                    const targetStart = curClip ? curClip.timelineStartFrame : (origClip ? origClip.timelineStartFrame : 0);
                    const isMovingBackwards = targetStart < this.dragStartClipFrame;
                    const sim = TIMELINE_STATE.simulateOverwrite(this.draggedClipId, targetStart, targetTrack, this.dragOriginalCuts, isMovingBackwards);
                    STATE.activeTimelineCuts = sim.simulatedCuts;
                }
                TIMELINE_STATE.clearClipSelection();
                TIMELINE_STATE.selectClip(this.draggedClipId);
            } else if (this.dragOriginalCuts) {
                // Se clicou sem mover, restaura a timeline original intacta
                STATE.activeTimelineCuts = JSON.parse(JSON.stringify(this.dragOriginalCuts));
            }
            this.simulatedOverwriteResult = null;
            this.dragOriginalCuts = null;
        } else if (this.dragState === "drag-clip" && this.draggedClipId && this.currentDragMode === "ripple") {
            if (this.dragHasMoved) {
                if (this.simulatedRippleResult && this.simulatedRippleResult.simulatedCuts) {
                    STATE.activeTimelineCuts = this.simulatedRippleResult.simulatedCuts;
                } else if (this.dragOriginalCuts) {
                    const origClip = this.dragOriginalCuts.find(c => c.id === this.draggedClipId);
                    const curClip = (STATE.activeTimelineCuts || []).find(c => c.id === this.draggedClipId);
                    const targetTrack = curClip ? curClip.track : (origClip ? origClip.track : null);
                    const targetStart = curClip ? curClip.timelineStartFrame : (origClip ? origClip.timelineStartFrame : 0);
                    const isMovingBackwards = targetStart < this.dragStartClipFrame;
                    const sim = TIMELINE_STATE.simulateRipple(this.draggedClipId, targetStart, targetTrack, this.dragOriginalCuts, isMovingBackwards);
                    STATE.activeTimelineCuts = sim.simulatedCuts;
                }
                TIMELINE_STATE.clearClipSelection();
                TIMELINE_STATE.selectClip(this.draggedClipId);
            } else if (this.dragOriginalCuts) {
                // Se clicou sem mover, restaura a timeline original intacta
                STATE.activeTimelineCuts = JSON.parse(JSON.stringify(this.dragOriginalCuts));
            }
            this.simulatedRippleResult = null;
            this.dragOriginalCuts = null;
        }

        // Se clicou com Shift sem mover o mouse, trata como toggle de seleção cumulativa
        if (this.pendingShiftToggleClipId && !this.dragHasMoved) {
            TIMELINE_STATE.toggleClipSelection(this.pendingShiftToggleClipId);
        }
        this.pendingShiftToggleClipId = null;
        this.dragHasMoved = false;
        this.dragDirection = 0;
        this.dragLastMouseX = null;
        this.dragHoppedPastClips = new Set();
        const wasTrim = this.dragState === "trim-left" || this.dragState === "trim-right";
        const wasRateStretch = this.dragState === "rate-stretch-right" || this.dragState === "rate-stretch-left";
        if (wasRateStretch && this.draggedClipId) {
            const clipId = this.draggedClipId;
            const stretchData = this.currentDragRateStretch;
            this.hideRateStretchTooltip();
            if (stretchData) {
                TIMELINE_STATE.changeClipSpeed(clipId, {
                    speed: stretchData.speed,
                    durationFrames: stretchData.durationFrames,
                    newTimelineStartFrame: stretchData.newTimelineStartFrame,
                    ripple: false,
                    pitchCorrection: true,
                    updateLinked: this.dragRateStretchLinked !== false
                });
                const speedPct = (stretchData.speed * 100).toFixed(1);
                if (typeof window.showToast === "function") {
                    window.showToast(`Velocidade ajustada: ${speedPct}% (${stretchData.speed.toFixed(2)}x)`, "info");
                }
            }
            this.currentDragRateStretch = null;
        }
        // Fecha a transação do drag/trim (no-op se nada mudou)
        TIMELINE_HISTORY.commit();
        if (wasTrim || wasRateStretch) {
            this.dragTrimIsUnited = false;
            STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
        }
        // Ctrl + arrastar a borda: se sobrou vão (alguma pista segurou), avisa uma vez, no lugar onde o mouse foi solto
        if (wasTrim) this.avisarRipple("Ripple da borda");
        this.dragTrimBaseline = null;
        this.dragState = null;
        this.draggedClipId = null;
        this.currentDragMode = null;
        this.mouseDownClip = null;
        this.dragInitialClipPositions = null;
        this.dragAnchorClip = null;
        this.dragTrimLinked = true;
        this.dragPartnerClipId = null;
        this.dragPartnerStartClipFrame = null;
        this.dragPartnerStartInFrame = null;
        this.dragPartnerStartOutFrame = null;
        this.dragStartKeyframes = undefined;
        this.dragPartnerStartKeyframes = undefined;
        this.dragOriginalCuts = null;
        if (this.canvas) {
            if (TIMELINE_STATE.activeTool === "marquee") {
                this.canvas.style.cursor = "crosshair";
            } else if (TIMELINE_STATE.activeTool === "slip") {
                this.canvas.style.cursor = this.getSlipCursor();
            } else if (TIMELINE_STATE.activeTool === "slide") {
                this.canvas.style.cursor = this.getSlideCursor();
            } else if (TIMELINE_STATE.activeTool === "rate-stretch") {
                this.canvas.style.cursor = this.getRateStretchCursor("right");
            } else if (TIMELINE_STATE.activeTool === "rolling") {
                const { x, track } = (e && typeof e.clientX === "number") ? this.getCoordinates(e.clientX, e.clientY) : { x: null, track: null };
                const rollingHit = (x !== null && track) ? this.getRollingHit(x, track, 8) : null;
                this.canvas.style.cursor = rollingHit ? this.getRollingCursor() : "default";
            } else if (TIMELINE_STATE.activeTool === "track-forward" || TIMELINE_STATE.activeTool === "track-backward") {
                this.canvas.style.cursor = this.getTrackSelectCursor(TIMELINE_STATE.activeTool, e?.shiftKey || false);
            } else if (e && typeof e.clientX === "number" && typeof e.clientY === "number") {
                const { x, y, frame, track } = this.getCoordinates(e.clientX, e.clientY);
                if (track && y >= (this.renderer ? this.renderer.rulerHeight : 30)) {
                    const hit = this.findClipAt(frame, track, y);
                    const trimHit = this.getTrimHit(x, track);
                    if (trimHit) {
                        this.canvas.style.cursor = this.getTrimCursor(trimHit.activeSide, trimHit.isUnited);
                    } else if (hit && hit.type === "clip") {
                        this.canvas.style.cursor = "grab";
                    } else {
                        this.canvas.style.cursor = "default";
                    }
                } else {
                    this.canvas.style.cursor = "default";
                }
            } else {
                this.canvas.style.cursor = "default";
            }
        }
        if (this.renderer) this.renderer.requestRedraw();
    }

    /**
     * Handler de clique com botão direito no canvas (menu de contexto de régua, clipes, fades, gaps).
     */
    onContextMenu(e) {
        const { x, y, frame, track } = this.getCoordinates(e.clientX, e.clientY);
        if (y < this.renderer.rulerHeight || !track) {
            e.preventDefault();
            e.stopPropagation();
            this.showRulerContextMenu(e.clientX, e.clientY, frame);
            return;
        }

        // Pista travada com cadeado físico: impede menus contextuais de edição/exclusão sobre clipes, fades, transições ou gaps
        if (track && TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(track)) {
            e.preventDefault();
            e.stopPropagation();
            TIMELINE_STATE.selectedTrack = track;
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast(`Pista ${track} travada com cadeado — destrave para editar`, "warning");
            }
            this.showRulerContextMenu(e.clientX, e.clientY, frame);
            return;
        }

        // Verifica se clicou sobre uma transição de corte
        if (track && typeof TIMELINE_STATE.getTransitionAt === "function") {
            const transHit = TIMELINE_STATE.getTransitionAt(track, frame, 4);
            if (transHit) {
                e.preventDefault();
                e.stopPropagation();
                TIMELINE_STATE.selectedTransitionId = transHit.id;
                TIMELINE_STATE.clearClipSelection();
                TIMELINE_STATE.clearSelectedGap();
                if (this.renderer) this.renderer.requestRedraw();
                this.showTransitionContextMenu(e.clientX, e.clientY, transHit);
                return;
            }
        }

        const hit = this.findClipAt(frame, track, y);
        if (hit && hit.type === "clip") {
            const fadeZone = this.checkFadeZone(x, y, hit.data, true);
            if (fadeZone) {
                e.preventDefault();
                e.stopPropagation();
                this.showFadeContextMenu(e.clientX, e.clientY, hit.data, fadeZone.side);
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            this.showClipContextMenu(e.clientX, e.clientY, hit.data, frame);
            return;
        }

        // Verifica se clicou sobre um espaço vazio (Gap)
        let gap = track ? TIMELINE_STATE.getGapAt(frame, track) : null;
        if (!gap && TIMELINE_STATE.selectedGap) {
            const sGap = TIMELINE_STATE.selectedGap;
            if (frame >= sGap.startFrame && frame <= sGap.endFrame) {
                gap = sGap;
            }
        }
        if (!gap) {
            // Se a pista clicada não tem cortes mas há um espaço vazio global na timeline
            const allCuts = STATE.activeTimelineCuts || [];
            const hasAnyClipAtFrame = allCuts.some(c => frame >= (c.timelineStartFrame || 0) && frame < (c.timelineStartFrame || 0) + (c.outFrame - c.inFrame));
            if (!hasAnyClipAtFrame && allCuts.length > 0) {
                const tracksWithClips = TIMELINE_STATE.tracks.filter(t => allCuts.some(c => c.track === t.id));
                for (const t of tracksWithClips) {
                    const g = TIMELINE_STATE.getGapAt(frame, t.id);
                    if (g) {
                        gap = g;
                        break;
                    }
                }
            }
        }

        if (gap) {
            e.preventDefault();
            e.stopPropagation();
            TIMELINE_STATE.selectGap(gap);
            if (this.renderer) this.renderer.requestRedraw();
            this.showGapContextMenu(e.clientX, e.clientY, gap, frame);
            return;
        }

        e.preventDefault();
        e.stopPropagation();
        this.showRulerContextMenu(e.clientX, e.clientY, frame);
    }

    /** Documento/janela onde a timeline está (destacada = janela destacada): menus e dicas vão para lá. */
    _uiDoc() {
        return this.canvas?.ownerDocument || document;
    }

    _uiWin() {
        return this._uiDoc().defaultView || window;
    }

    /**
     * Exibe menu de contexto da régua / timeline (marcação In/Out, Loop, Lift, Extract).
     */
    showRulerContextMenu(clientX, clientY, targetFrame) {
        const oldMenu = this._uiDoc().getElementById("custom-timeline-context-menu");
        if (oldMenu) oldMenu.remove();

        const menu = document.createElement("div");
        menu.id = "custom-timeline-context-menu";
        menu.className = "custom-context-menu";
        menu.addEventListener("contextmenu", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
        });
        menu.style.position = "fixed";
        menu.style.left = `${clientX}px`;
        menu.style.top = `${clientY}px`;
        menu.style.width = "250px";
        menu.style.zIndex = "100000";
        menu.style.padding = "6px 0";

        const title = document.createElement("div");
        title.style.padding = "6px 12px";
        title.style.fontSize = "var(--fs-10)";
        title.style.fontWeight = "bold";
        title.style.color = "var(--accent)";
        title.style.borderBottom = "1px solid var(--border-glass)";
        title.style.marginBottom = "4px";
        title.style.display = "flex";
        title.style.alignItems = "center";
        title.style.gap = "6px";
        title.innerHTML = `<i class="fa-solid fa-arrows-left-right-to-line"></i> INTERVALO & RÉGUA`;
        menu.appendChild(title);

        const currentFrame = Math.round(targetFrame !== undefined ? targetFrame : TIMELINE_STATE.playheadFrame);

        const addItem = (icon, label, kbd, action, isEnabled = true, iconColor = "var(--accent)") => {
            const item = document.createElement("div");
            item.className = "menu-item";
            item.style.display = "flex";
            item.style.alignItems = "center";
            item.style.justifyContent = "space-between";
            item.style.padding = "7px 12px";
            item.style.cursor = isEnabled ? "pointer" : "default";
            item.style.opacity = isEnabled ? "1" : "0.5";
            item.innerHTML = `
                <span style="display:flex; align-items:center; gap:var(--sp-8);">
                    <i class="${icon}" style="color:${iconColor}; width:14px; text-align:center;"></i>
                    <span>${label}</span>
                </span>
                ${kbd ? `<kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">${kbd}</kbd>` : ""}
            `;
            if (isEnabled) {
                item.onclick = () => {
                    action();
                    if (this.renderer) this.renderer.requestRedraw();
                    menu.remove();
                };
            }
            menu.appendChild(item);
        };

        const addDivider = () => {
            const div = document.createElement("div");
            div.style.height = "1px";
            div.style.background = "var(--border-glass)";
            div.style.margin = "4px 0";
            menu.appendChild(div);
        };

        // 1. Marcar In / Out / Clip
        addItem("fa-solid fa-bracket-square", "Marcar Ponto IN", "I", () => {
            TIMELINE_STATE.setInPoint(currentFrame);
        }, true, "#06b6d4");

        addItem("fa-solid fa-bracket-square", "Marcar Ponto OUT", "O", () => {
            TIMELINE_STATE.setOutPoint(currentFrame);
        }, true, "#f43f5e");

        addItem("fa-solid fa-crop-simple", "Marcar Clipe", "X", () => {
            TIMELINE_STATE.markClip();
        });

        addDivider();

        // 2. Limpar
        const hasIn = TIMELINE_STATE.inFrame !== null;
        const hasOut = TIMELINE_STATE.outFrame !== null;
        const hasAny = hasIn || hasOut;

        addItem("fa-solid fa-xmark", "Limpar Ponto IN", "Alt+I", () => {
            TIMELINE_STATE.clearInPoint();
        }, hasIn);

        addItem("fa-solid fa-xmark", "Limpar Ponto OUT", "Alt+O", () => {
            TIMELINE_STATE.clearOutPoint();
        }, hasOut);

        addItem("fa-solid fa-trash-can", "Limpar Pontos IN e OUT", "Alt+X", () => {
            TIMELINE_STATE.clearInOut();
        }, hasAny);

        addDivider();

        // 3. Navegação e Playback
        addItem("fa-solid fa-backward-step", "Ir para Ponto IN", "Shift+I", () => {
            TIMELINE_STATE.seekToIn();
        }, true);

        addItem("fa-solid fa-forward-step", "Ir para Ponto OUT", "Shift+O", () => {
            TIMELINE_STATE.seekToOut();
        }, true);

        addItem("fa-solid fa-play", "Tocar de IN até OUT", "Shift+Espaço", () => {
            if (window.programPlayer && typeof window.programPlayer.playInOut === "function") {
                window.programPlayer.playInOut();
            }
        }, true);

        addItem("fa-solid fa-repeat", TIMELINE_STATE.isLooping ? "Desativar Loop" : "Ativar Loop IN-OUT", "Ctrl+L", () => {
            TIMELINE_STATE.toggleLoop();
        }, true, TIMELINE_STATE.isLooping ? "var(--accent)" : "inherit");

        addDivider();

        // 4. Edição Destrutiva no Intervalo / Espaço
        if (TIMELINE_STATE.selectedGap) {
            const sGap = TIMELINE_STATE.selectedGap;
            addItem("fa-solid fa-arrow-right-to-bracket", "Ripple Delete no Espaço Selecionado", "Shift+Del", () => {
                const res = TIMELINE_STATE.rippleDeleteGap(sGap.trackId, sGap.startFrame, sGap.durationFrames);
                if (res && res.blocked) {
                    if (typeof window.showToast === "function") window.showToast("Ripple Delete bloqueado: áudio vinculado não possui espaço para avançar sem dessincronizar", "warning");
                } else if (res && !res.fullyClosed) {
                    if (typeof window.showToast === "function") window.showToast(`Ripple Delete: espaço fechado parcialmente (${res.actualDelta} frames) para manter sincronia`, "info");
                } else {
                    if (typeof window.showToast === "function") window.showToast("Ripple Delete: espaço fechado", "info");
                }
            }, true, "var(--accent)");
        }

        addItem("fa-solid fa-scissors", "Lift no Intervalo IN–OUT", ";", () => {
            TIMELINE_STATE.liftRange();
            if (typeof window.showToast === "function") window.showToast("Lift executado no intervalo IN-OUT", "info");
        }, hasAny);

        addItem("fa-solid fa-film", "Extract (Ripple Delete) no Intervalo IN–OUT", "'", () => {
            TIMELINE_STATE.extractRange();
            if (typeof window.showToast === "function") window.showToast("Extract (Ripple Delete) executado no intervalo IN-OUT", "info");
        }, hasAny);

        addDivider();

        addItem("fa-solid fa-closed-captioning", "Gerar legendas da sequência...", "Alt+Shift+C", () => {
            if (typeof window !== "undefined" && window.LEGENDAS_UI && typeof window.LEGENDAS_UI.open === "function") {
                window.LEGENDAS_UI.open();
            }
        }, true);

        this._uiDoc().body.appendChild(menu);

        // Ajusta posição para não vazar da tela
        const rect = menu.getBoundingClientRect();
        if (rect.right > this._uiWin().innerWidth) menu.style.left = `${this._uiWin().innerWidth - rect.width - 10}px`;
        if (rect.bottom > this._uiWin().innerHeight) menu.style.top = `${this._uiWin().innerHeight - rect.height - 10}px`;

        const closeHandler = (evt) => {
            if (!menu.contains(evt.target)) {
                menu.remove();
                this._uiDoc().removeEventListener("mousedown", closeHandler);
            }
        };
        setTimeout(() => this._uiDoc().addEventListener("mousedown", closeHandler), 10);
    }

    /**
     * Exibe o menu de contexto customizado do clipe (corte, ripple trim, divisão, etc.).
     */
    showClipContextMenu(clientX, clientY, clip, frame) {
        const oldMenu = this._uiDoc().getElementById("custom-timeline-context-menu");
        if (oldMenu) oldMenu.remove();

        const menu = document.createElement("div");
        menu.id = "custom-timeline-context-menu";
        menu.className = "custom-context-menu";
        menu.addEventListener("contextmenu", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
        });
        menu.style.position = "fixed";
        menu.style.left = `${clientX}px`;
        menu.style.top = `${clientY}px`;
        menu.style.width = "230px";
        menu.style.zIndex = "100000";
        menu.style.padding = "6px 0";

        const title = document.createElement("div");
        title.style.padding = "6px 12px";
        title.style.fontSize = "var(--fs-10)";
        title.style.fontWeight = "bold";
        title.style.color = "var(--accent)";
        title.style.borderBottom = "1px solid var(--border-glass)";
        title.style.marginBottom = "4px";
        title.style.display = "flex";
        title.style.alignItems = "center";
        title.style.gap = "6px";
        const trackName = clip.track || "V1";
        title.innerHTML = `<i class="fa-solid fa-film"></i> CLIPE [${trackName}]`;
        menu.appendChild(title);

        const playhead = TIMELINE_STATE.playheadFrame;
        const cStart = clip.timelineStartFrame || 0;
        const cDur = (clip.outFrame || 0) - (clip.inFrame || 0);
        const cEnd = cStart + cDur;
        const isPlayheadInside = cStart < playhead && playhead < cEnd;

        // 1. Ripple Delete até a Agulha (Q)
        const itemRippleHead = document.createElement("div");
        itemRippleHead.className = "menu-item";
        itemRippleHead.style.display = "flex";
        itemRippleHead.style.alignItems = "center";
        itemRippleHead.style.justifyContent = "space-between";
        itemRippleHead.style.padding = "7px 12px";
        itemRippleHead.style.cursor = isPlayheadInside ? "pointer" : "default";
        itemRippleHead.style.opacity = isPlayheadInside ? "1" : "0.5";
        itemRippleHead.innerHTML = `
            <span style="display:flex; align-items:center; gap:var(--sp-8);">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="color:var(--accent); flex-shrink:0;"><line x1="5" y1="4" x2="5" y2="20"></line><line x1="19" y1="12" x2="6" y2="12"></line><polyline points="12 6 6 12 12 18"></polyline></svg>
                <span>Ripple Início ➔ Agulha</span>
            </span>
            <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">Q</kbd>
        `;
        if (isPlayheadInside) {
            itemRippleHead.onclick = () => {
                const ok = TIMELINE_STATE.rippleTrimToPlayhead("head", clip.id);
                if (ok && !this.avisarRipple("Aparado do início até a agulha") && typeof window.showToast === "function") {
                    window.showToast("Aparado do início até a agulha", "info");
                }
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
                menu.remove();
            };
        }
        menu.appendChild(itemRippleHead);

        // 2. Ripple Delete da Agulha até o Fim (W)
        const itemRippleTail = document.createElement("div");
        itemRippleTail.className = "menu-item";
        itemRippleTail.style.display = "flex";
        itemRippleTail.style.alignItems = "center";
        itemRippleTail.style.justifyContent = "space-between";
        itemRippleTail.style.padding = "7px 12px";
        itemRippleTail.style.cursor = isPlayheadInside ? "pointer" : "default";
        itemRippleTail.style.opacity = isPlayheadInside ? "1" : "0.5";
        itemRippleTail.innerHTML = `
            <span style="display:flex; align-items:center; gap:var(--sp-8);">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="color:var(--accent); flex-shrink:0;"><line x1="19" y1="4" x2="19" y2="20"></line><line x1="5" y1="12" x2="18" y2="12"></line><polyline points="12 6 18 12 12 18"></polyline></svg>
                <span>Ripple Agulha ➔ Fim</span>
            </span>
            <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">W</kbd>
        `;
        if (isPlayheadInside) {
            itemRippleTail.onclick = () => {
                const ok = TIMELINE_STATE.rippleTrimToPlayhead("tail", clip.id);
                if (ok && !this.avisarRipple("Aparado da agulha até o fim") && typeof window.showToast === "function") {
                    window.showToast("Aparado da agulha até o fim", "info");
                }
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
                menu.remove();
            };
        }
        menu.appendChild(itemRippleTail);

        // 3. Dividir no Playhead (Z)
        const itemSplit = document.createElement("div");
        itemSplit.className = "menu-item";
        itemSplit.style.display = "flex";
        itemSplit.style.alignItems = "center";
        itemSplit.style.justifyContent = "space-between";
        itemSplit.style.padding = "7px 12px";
        itemSplit.style.cursor = isPlayheadInside ? "pointer" : "default";
        itemSplit.style.opacity = isPlayheadInside ? "1" : "0.5";
        itemSplit.innerHTML = `
            <span style="display:flex; align-items:center; gap:var(--sp-8);">
                <i class="fa-solid fa-scissors" style="color:var(--color-violet);"></i>
                <span>Dividir no Playhead</span>
            </span>
            <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">Z</kbd>
        `;
        if (isPlayheadInside) {
            itemSplit.onclick = () => {
                TIMELINE_STATE.splitClip(clip.id, playhead);
                if (typeof window.showToast === "function") {
                    window.showToast(this.comTecla("Clipe dividido na agulha", "edit.split"), "info");
                }
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
                menu.remove();
            };
        }
        menu.appendChild(itemSplit);

        // 3.5 Congelar Quadro no Playhead (Ctrl+Shift+F)
        const hasVideo = (clip.track && clip.track.startsWith("V")) || Boolean(clip.link_id);
        const isPlayheadOverClip = (typeof playhead === "number" && playhead >= cStart && playhead <= cEnd);
        const canFreezeClip = hasVideo && (isPlayheadOverClip || (typeof frame === "number" && frame >= cStart && frame <= cEnd));
        const effectiveFreezeFrame = isPlayheadOverClip ? playhead : frame;

        const itemFreeze = document.createElement("div");
        itemFreeze.className = "menu-item";
        itemFreeze.style.display = "flex";
        itemFreeze.style.alignItems = "center";
        itemFreeze.style.justifyContent = "space-between";
        itemFreeze.style.padding = "7px 12px";
        itemFreeze.style.cursor = canFreezeClip ? "pointer" : "default";
        itemFreeze.style.opacity = canFreezeClip ? "1" : "0.5";
        itemFreeze.innerHTML = `
            <span style="display:flex; align-items:center; gap:var(--sp-8);">
                <i class="fa-solid fa-snowflake" style="color:#38bdf8;"></i>
                <span>Congelar Quadro</span>
            </span>
            <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">Ctrl+Shift+F</kbd>
        `;
        if (canFreezeClip) {
            itemFreeze.onclick = () => {
                const res = TIMELINE_STATE.createFreezeFrameCut(clip.id, effectiveFreezeFrame, 3.0, "ripple");
                if (res && typeof window.showToast === "function") {
                    window.showToast("❄ Quadro congelado inserido (3.0s)", "info");
                }
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
                if (window.player && typeof window.player.syncVideoToPlayhead === "function") {
                    window.player.syncVideoToPlayhead();
                }
                menu.remove();
            };
        }
        menu.appendChild(itemFreeze);

        // 3.6 Velocidade / Duração do Clipe (Ctrl+R)
        const itemSpeed = document.createElement("div");
        itemSpeed.className = "menu-item";
        itemSpeed.style.display = "flex";
        itemSpeed.style.alignItems = "center";
        itemSpeed.style.justifyContent = "space-between";
        itemSpeed.style.padding = "7px 12px";
        itemSpeed.style.cursor = "pointer";
        itemSpeed.innerHTML = `
            <span style="display:flex; align-items:center; gap:var(--sp-8);">
                <i class="fa-solid fa-gauge-high" style="color:var(--accent);"></i>
                <span>Velocidade / Duração...</span>
            </span>
            <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">Ctrl+R</kbd>
        `;
        itemSpeed.onclick = () => {
            menu.remove();
            this.openClipSpeedDialog(clip.id);
        };
        menu.appendChild(itemSpeed);

        // 3.7 Crossfade de Áudio (Potência Constante — Ctrl+Shift+D)
        const isAudioTrack = (clip.track && clip.track.startsWith("A")) || Boolean(clip.link_id);
        if (isAudioTrack) {
            const itemCrossfade = document.createElement("div");
            itemCrossfade.className = "menu-item";
            itemCrossfade.style.display = "flex";
            itemCrossfade.style.alignItems = "center";
            itemCrossfade.style.justifyContent = "space-between";
            itemCrossfade.style.padding = "7px 12px";
            itemCrossfade.style.cursor = "pointer";
            itemCrossfade.innerHTML = `
                <span style="display:flex; align-items:center; gap:var(--sp-8);">
                    <i class="fa-solid fa-bolt" style="color:var(--color-emerald, #10b981);"></i>
                    <span>Crossfade de Áudio (Potência Constante)</span>
                </span>
                <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">Ctrl+Shift+D</kbd>
            `;
            itemCrossfade.onclick = () => {
                menu.remove();
                const res = TIMELINE_STATE.addAudioCrossfade({ clipAId: clip.id });
                if (res && typeof window.showToast === "function") {
                    window.showToast("Crossfade de Áudio (Potência Constante) aplicado", "success");
                }
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
            };
            menu.appendChild(itemCrossfade);
        } else {
            const itemVideoTrans = document.createElement("div");
            itemVideoTrans.className = "menu-item";
            itemVideoTrans.style.display = "flex";
            itemVideoTrans.style.alignItems = "center";
            itemVideoTrans.style.justifyContent = "space-between";
            itemVideoTrans.style.padding = "7px 12px";
            itemVideoTrans.style.cursor = "pointer";
            itemVideoTrans.innerHTML = `
                <span style="display:flex; align-items:center; gap:var(--sp-8);">
                    <i class="fa-solid fa-wand-magic-sparkles" style="color:var(--color-amber, #f59e0b);"></i>
                    <span>Transição de Vídeo (Cross Dissolve)</span>
                </span>
                <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">Ctrl+D</kbd>
            `;
            itemVideoTrans.onclick = () => {
                menu.remove();
                const res = TIMELINE_STATE.addVideoTransition({ clipAId: clip.id });
                if (res && typeof window.showToast === "function") {
                    const aviso = TIMELINE_STATE.descreverFusaoAplicada(res.transition, "Transição de Vídeo (Cross Dissolve) aplicada");
                    window.showToast(aviso.text, aviso.level);
                }
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
            };
            menu.appendChild(itemVideoTrans);
        }

        // Opções contextuais de Preenchimento de Lacunas na Trilha
        const allTrackCuts = (STATE.activeTimelineCuts || [])
            .filter(c => c.track === clip.track && c.id !== clip.id)
            .sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));
        const cStartCtx = clip.timelineStartFrame || 0;
        const cDurCtx = Math.max(1, (clip.outFrame || 0) - (clip.inFrame || 0));
        const cEndCtx = cStartCtx + cDurCtx;

        let prevEndCtx = 0;
        for (let i = allTrackCuts.length - 1; i >= 0; i--) {
            const c = allTrackCuts[i];
            const s = c.timelineStartFrame || 0;
            const d = Math.max(1, (c.outFrame || 0) - (c.inFrame || 0));
            if (s + d <= cStartCtx) {
                prevEndCtx = s + d;
                break;
            }
        }
        const gapLeftCtx = Math.max(0, cStartCtx - prevEndCtx);

        let nextStartCtx = null;
        for (let i = 0; i < allTrackCuts.length; i++) {
            const c = allTrackCuts[i];
            const s = c.timelineStartFrame || 0;
            if (s >= cEndCtx) {
                nextStartCtx = s;
                break;
            }
        }
        const gapRightCtx = (nextStartCtx !== null) ? Math.max(0, nextStartCtx - cEndCtx) : 0;

        if (gapLeftCtx > 0 || gapRightCtx > 0) {
            // Divisor contextual para separar ações de preenchimento de lacunas
            const sepGap = document.createElement("div");
            sepGap.className = "menu-separator";
            sepGap.style.height = "1px";
            sepGap.style.background = "var(--border-glass)";
            sepGap.style.margin = "4px 0";
            menu.appendChild(sepGap);

            if (gapLeftCtx > 0 && gapRightCtx > 0) {
                // Item 1: Ambos os Lados (Ação principal com atalho Ctrl+Alt+R)
                const itemBoth = document.createElement("div");
                itemBoth.className = "menu-item";
                itemBoth.style.display = "flex";
                itemBoth.style.alignItems = "center";
                itemBoth.style.justifyContent = "space-between";
                itemBoth.style.padding = "7px 12px";
                itemBoth.style.cursor = "pointer";
                itemBoth.title = `Preencher ambos os lados (+${gapLeftCtx}f à esquerda e +${gapRightCtx}f à direita)`;
                itemBoth.setAttribute("data-tooltip", itemBoth.title);
                itemBoth.innerHTML = `
                    <span style="display:flex; align-items:center; gap:var(--sp-8);">
                        <i class="fa-solid fa-arrows-left-right" style="color:var(--accent);"></i>
                        <span>Preencher Ambos</span>
                    </span>
                    <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">Ctrl+Alt+R</kbd>
                `;
                itemBoth.onclick = () => {
                    menu.remove();
                    TIMELINE_STATE.fillTrackGap(clip.id, "both");
                };
                menu.appendChild(itemBoth);

                // Item 2: Apenas para Frente
                const itemRight = document.createElement("div");
                itemRight.className = "menu-item";
                itemRight.style.display = "flex";
                itemRight.style.alignItems = "center";
                itemRight.style.justifyContent = "space-between";
                itemRight.style.padding = "7px 12px";
                itemRight.style.cursor = "pointer";
                itemRight.title = `Preencher espaço à frente (+${gapRightCtx}f)`;
                itemRight.setAttribute("data-tooltip", itemRight.title);
                itemRight.innerHTML = `
                    <span style="display:flex; align-items:center; gap:var(--sp-8);">
                        <i class="fa-solid fa-arrow-right" style="color:var(--accent);"></i>
                        <span>Preencher Frente</span>
                    </span>
                    <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.06); color:var(--text-secondary); padding:var(--sp-1) var(--sp-4); border-radius:3px;">+${gapRightCtx}f</kbd>
                `;
                itemRight.onclick = () => {
                    menu.remove();
                    TIMELINE_STATE.fillTrackGap(clip.id, "right");
                };
                menu.appendChild(itemRight);

                // Item 3: Apenas para Trás
                const itemLeft = document.createElement("div");
                itemLeft.className = "menu-item";
                itemLeft.style.display = "flex";
                itemLeft.style.alignItems = "center";
                itemLeft.style.justifyContent = "space-between";
                itemLeft.style.padding = "7px 12px";
                itemLeft.style.cursor = "pointer";
                itemLeft.title = `Preencher espaço atrás (+${gapLeftCtx}f)`;
                itemLeft.setAttribute("data-tooltip", itemLeft.title);
                itemLeft.innerHTML = `
                    <span style="display:flex; align-items:center; gap:var(--sp-8);">
                        <i class="fa-solid fa-arrow-left" style="color:var(--accent);"></i>
                        <span>Preencher Trás</span>
                    </span>
                    <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.06); color:var(--text-secondary); padding:var(--sp-1) var(--sp-4); border-radius:3px;">+${gapLeftCtx}f</kbd>
                `;
                itemLeft.onclick = () => {
                    menu.remove();
                    TIMELINE_STATE.fillTrackGap(clip.id, "left");
                };
                menu.appendChild(itemLeft);
            } else if (gapRightCtx > 0) {
                const itemRight = document.createElement("div");
                itemRight.className = "menu-item";
                itemRight.style.display = "flex";
                itemRight.style.alignItems = "center";
                itemRight.style.justifyContent = "space-between";
                itemRight.style.padding = "7px 12px";
                itemRight.style.cursor = "pointer";
                itemRight.title = `Preencher espaço à frente (+${gapRightCtx}f)`;
                itemRight.setAttribute("data-tooltip", itemRight.title);
                itemRight.innerHTML = `
                    <span style="display:flex; align-items:center; gap:var(--sp-8);">
                        <i class="fa-solid fa-arrow-right" style="color:var(--accent);"></i>
                        <span>Preencher Frente</span>
                    </span>
                    <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">Ctrl+Alt+R</kbd>
                `;
                itemRight.onclick = () => {
                    menu.remove();
                    TIMELINE_STATE.fillTrackGap(clip.id, "right");
                };
                menu.appendChild(itemRight);
            } else if (gapLeftCtx > 0) {
                const itemLeft = document.createElement("div");
                itemLeft.className = "menu-item";
                itemLeft.style.display = "flex";
                itemLeft.style.alignItems = "center";
                itemLeft.style.justifyContent = "space-between";
                itemLeft.style.padding = "7px 12px";
                itemLeft.style.cursor = "pointer";
                itemLeft.title = `Preencher espaço atrás (+${gapLeftCtx}f)`;
                itemLeft.setAttribute("data-tooltip", itemLeft.title);
                itemLeft.innerHTML = `
                    <span style="display:flex; align-items:center; gap:var(--sp-8);">
                        <i class="fa-solid fa-arrow-left" style="color:var(--accent);"></i>
                        <span>Preencher Trás</span>
                    </span>
                    <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">Ctrl+Alt+R</kbd>
                `;
                itemLeft.onclick = () => {
                    menu.remove();
                    TIMELINE_STATE.fillTrackGap(clip.id, "left");
                };
                menu.appendChild(itemLeft);
            }
        }

        // Divisor
        const sep1 = document.createElement("div");
        sep1.className = "menu-separator";
        sep1.style.height = "1px";
        sep1.style.background = "var(--border-glass)";
        sep1.style.margin = "4px 0";
        menu.appendChild(sep1);

        // 4. Ripple Delete Clipe (Shift+Delete)
        const itemRippleDel = document.createElement("div");
        itemRippleDel.className = "menu-item menu-item-destructive";
        itemRippleDel.style.display = "flex";
        itemRippleDel.style.alignItems = "center";
        itemRippleDel.style.justifyContent = "space-between";
        itemRippleDel.style.padding = "7px 12px";
        itemRippleDel.style.cursor = "pointer";
        itemRippleDel.innerHTML = `
            <span style="display:flex; align-items:center; gap:var(--sp-8);">
                <i class="fa-solid fa-trash-can"></i>
                <span>Ripple Delete Clipe</span>
            </span>
            <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">Shift+Del</kbd>
        `;
        itemRippleDel.onclick = () => {
            TIMELINE_STATE.rippleDeleteClip(clip.id);
            if (!this.avisarRipple("Ripple Delete") && typeof window.showToast === "function") {
                window.showToast("Clipe removido com Ripple", "info");
            }
            this.refreshClipInspector();
            if (this.renderer) this.renderer.requestRedraw();
            menu.remove();
        };
        menu.appendChild(itemRippleDel);

        // 5. Lift Delete Clipe (Delete)
        const itemLiftDel = document.createElement("div");
        itemLiftDel.className = "menu-item";
        itemLiftDel.style.display = "flex";
        itemLiftDel.style.alignItems = "center";
        itemLiftDel.style.justifyContent = "space-between";
        itemLiftDel.style.padding = "7px 12px";
        itemLiftDel.style.cursor = "pointer";
        itemLiftDel.innerHTML = `
            <span style="display:flex; align-items:center; gap:var(--sp-8);">
                <i class="fa-solid fa-trash" style="color:var(--text-muted);"></i>
                <span>Lift Delete (Manter Gap)</span>
            </span>
            <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">Del</kbd>
        `;
        itemLiftDel.onclick = () => {
            TIMELINE_STATE.liftDeleteClip(clip.id);
            if (typeof window.showToast === "function") {
                window.showToast("Clipe apagado (Lift Delete)", "info");
            }
            this.refreshClipInspector();
            if (this.renderer) this.renderer.requestRedraw();
            menu.remove();
        };
        menu.appendChild(itemLiftDel);

        const cutsOnTimeline = STATE.activeTimelineCuts || [];

        // 6. Sincronia e Vínculo A/V
        if (clip.link_id) {
            const syncStatus = getClipSyncStatus(clip, cutsOnTimeline);
            if (syncStatus) {
                const sepSync = document.createElement("div");
                sepSync.className = "menu-separator";
                sepSync.style.height = "1px";
                sepSync.style.background = "rgba(244, 63, 94, 0.35)";
                sepSync.style.margin = "4px 0";
                menu.appendChild(sepSync);

                const absOffset = Math.abs(syncStatus.offset);
                const qStr = absOffset === 1 ? "1 quadro" : `${absOffset} quadros`;
                const lateEarly = syncStatus.offset > 0 ? "atrasado" : "adiantado";

                const itemResyncMove = document.createElement("div");
                itemResyncMove.className = "menu-item";
                itemResyncMove.style.display = "flex";
                itemResyncMove.style.alignItems = "center";
                itemResyncMove.style.justifyContent = "space-between";
                itemResyncMove.style.padding = "7px 12px";
                itemResyncMove.style.cursor = "pointer";
                itemResyncMove.innerHTML = `
                    <span style="display:flex; align-items:center; gap:var(--sp-8);">
                        <i class="fa-solid fa-arrows-left-right-to-line" style="color:var(--color-rose);"></i>
                        <span>Mover para Sincronia (${syncStatus.text})</span>
                    </span>
                    <span style="font-size:var(--fs-9); color:var(--text-secondary);">${qStr} ${lateEarly}</span>
                `;
                itemResyncMove.onclick = () => {
                    this.resyncClip(clip.id, "move");
                    menu.remove();
                };
                menu.appendChild(itemResyncMove);

                const itemResyncSlip = document.createElement("div");
                itemResyncSlip.className = "menu-item";
                itemResyncSlip.style.display = "flex";
                itemResyncSlip.style.alignItems = "center";
                itemResyncSlip.style.justifyContent = "space-between";
                itemResyncSlip.style.padding = "7px 12px";
                itemResyncSlip.style.cursor = "pointer";
                itemResyncSlip.innerHTML = `
                    <span style="display:flex; align-items:center; gap:var(--sp-8);">
                        <i class="fa-solid fa-sliders" style="color:var(--accent);"></i>
                        <span>Deslizar para Sincronia (Slip)</span>
                    </span>
                    <span style="font-size:var(--fs-9); color:var(--text-secondary);">manter posição</span>
                `;
                itemResyncSlip.onclick = () => {
                    this.resyncClip(clip.id, "slip");
                    menu.remove();
                };
                menu.appendChild(itemResyncSlip);
            }

            const sep2 = document.createElement("div");
            sep2.className = "menu-separator";
            sep2.style.height = "1px";
            sep2.style.background = "var(--border-glass)";
            sep2.style.margin = "4px 0";
            menu.appendChild(sep2);

            const itemUnlink = document.createElement("div");
            itemUnlink.className = "menu-item";
            itemUnlink.style.display = "flex";
            itemUnlink.style.alignItems = "center";
            itemUnlink.style.justifyContent = "space-between";
            itemUnlink.style.padding = "7px 12px";
            itemUnlink.style.cursor = "pointer";
            itemUnlink.innerHTML = `
                <span style="display:flex; align-items:center; gap:var(--sp-8);">
                    <i class="fa-solid fa-link-slash" style="color:var(--accent);"></i>
                    <span>Desvincular Par A/V</span>
                </span>
                <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">U</kbd>
            `;
            itemUnlink.onclick = () => {
                TIMELINE_HISTORY.record(() => {
                    const cuts = [...STATE.activeTimelineCuts];
                    const linkId = clip.link_id;
                    cuts.forEach(c => { if (c.link_id === linkId) c.link_id = null; });
                    STATE.activeTimelineCuts = cuts;
                });
                if (typeof window.showToast === "function") {
                    window.showToast(this.comTecla("Par A/V desvinculado", "edit.unlink_av"), "info");
                }
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
                menu.remove();
            };
            menu.appendChild(itemUnlink);
        } else {
            // Se não tiver link_id, permite vincular caso haja clipe oposto selecionado ou da mesma mídia
            const selectedIds = Array.from(TIMELINE_STATE.selectedClipIds || []);
            const clipKind = TIMELINE_STATE.trackKindOf(clip.track);
            const oppositeKind = clipKind === "video" ? "audio" : "video";
            const partnerToLink = cutsOnTimeline.find(c => {
                if (!c || c.id === clip.id) return false;
                const isSelected = selectedIds.includes(c.id);
                const isOpposite = TIMELINE_STATE.trackKindOf(c.track) === oppositeKind;
                return isOpposite && (isSelected || c.video_id === clip.video_id);
            });
            if (partnerToLink) {
                const sepLink = document.createElement("div");
                sepLink.className = "menu-separator";
                sepLink.style.height = "1px";
                sepLink.style.background = "var(--border-glass)";
                sepLink.style.margin = "4px 0";
                menu.appendChild(sepLink);

                const itemLink = document.createElement("div");
                itemLink.className = "menu-item";
                itemLink.style.display = "flex";
                itemLink.style.alignItems = "center";
                itemLink.style.justifyContent = "space-between";
                itemLink.style.padding = "7px 12px";
                itemLink.style.cursor = "pointer";
                itemLink.innerHTML = `
                    <span style="display:flex; align-items:center; gap:var(--sp-8);">
                        <i class="fa-solid fa-link" style="color:var(--accent);"></i>
                        <span>Vincular Par Áudio/Vídeo</span>
                    </span>
                    <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">Ctrl+L</kbd>
                `;
                itemLink.onclick = () => {
                    this.linkClips(clip.id, partnerToLink.id);
                    menu.remove();
                };
                menu.appendChild(itemLink);
            }
        }

        const clickedAudioClip = this._resolverAudioDoClipe(clip);
        if (clickedAudioClip) {
            const sepDuck = document.createElement("div");
            sepDuck.className = "menu-separator";
            sepDuck.style.height = "1px";
            sepDuck.style.background = "var(--border-glass)";
            sepDuck.style.margin = "4px 0";
            menu.appendChild(sepDuck);

            const duckSel = this._resolverParDuckingDaSelecao(clip);
            const addDuckMenuItem = (iconClass, color, labelText, onClickFn, enabled = true) => {
                const it = document.createElement("div");
                it.className = "menu-item";
                it.style.display = "flex";
                it.style.alignItems = "center";
                it.style.justifyContent = "space-between";
                it.style.padding = "7px 12px";
                it.style.cursor = enabled ? "pointer" : "default";
                it.style.opacity = enabled ? "1" : "0.5";
                it.innerHTML = `
                    <span style="display:flex; align-items:center; gap:var(--sp-8);">
                        <i class="fa-solid ${iconClass}" style="color:${color}; width:14px; text-align:center;"></i>
                        <span>${escapeHtml(labelText)}</span>
                    </span>
                `;
                if (enabled) {
                    it.onclick = async () => {
                        menu.remove();
                        await onClickFn();
                    };
                }
                menu.appendChild(it);
            };

            if (duckSel && duckSel.mode === "selection" && duckSel.targets.length > 0 && duckSel.voices.length > 0) {
                const targetTracks = Array.from(new Set(duckSel.targets.map(c => c.track))).join(", ");
                const voiceTracks = Array.from(new Set(duckSel.voices.map(c => c.track))).join(", ");
                addDuckMenuItem(
                    "fa-microphone-lines",
                    "var(--accent)",
                    `Abaixar ${targetTracks} sob ${voiceTracks}`,
                    async () => {
                        for (const t of duckSel.targets) {
                            await this._aplicarDuckingAudio(t.id, t.id, duckSel.voices);
                        }
                    }
                );
            } else {
                const voiceInfo = duckSel && duckSel.voiceInfo ? duckSel.voiceInfo : this._resolverClipesVozDucking(clickedAudioClip);
                const temVoz = voiceInfo.clips.length > 0;
                const fontesTxt = temVoz ? Array.from(new Set(voiceInfo.clips.map(c => c.track))).join(", ") : "marque pista Voz";
                addDuckMenuItem(
                    "fa-microphone-lines",
                    "var(--accent)",
                    `Abaixar sob a voz (${fontesTxt})`,
                    async () => {
                        await this._aplicarDuckingAudio(clickedAudioClip.id, clickedAudioClip.id, voiceInfo.clips);
                    },
                    temVoz
                );
            }

            const trObj = (TIMELINE_STATE.tracks || []).find(t => t.id === clickedAudioClip.track);
            const curRole = trObj ? (trObj.audioRole || trObj.audio_role || null) : null;
            if (curRole === "voice") {
                addDuckMenuItem(
                    "fa-microphone-slash",
                    "var(--text-secondary)",
                    `Remover papel Voz de ${clickedAudioClip.track}`,
                    () => {
                        TIMELINE_STATE.setTrackAudioRole(clickedAudioClip.track, null);
                        this.refreshClipInspector();
                    }
                );
            } else {
                addDuckMenuItem(
                    "fa-microphone",
                    "var(--color-emerald, #10b981)",
                    `Marcar pista ${clickedAudioClip.track} como Voz`,
                    () => {
                        TIMELINE_STATE.setTrackAudioRole(clickedAudioClip.track, "voice");
                        this.refreshClipInspector();
                    }
                );
            }
            if (curRole !== "music") {
                addDuckMenuItem(
                    "fa-music",
                    "var(--color-emerald, #10b981)",
                    `Marcar pista ${clickedAudioClip.track} como Música`,
                    () => {
                        TIMELINE_STATE.setTrackAudioRole(clickedAudioClip.track, "music");
                        this.refreshClipInspector();
                    }
                );
            }
        }

        // 6.5 Rotular Cor (Task 22 — Color Labels)
        const sepColorLabel = document.createElement("div");
        sepColorLabel.className = "menu-separator";
        sepColorLabel.style.height = "1px";
        sepColorLabel.style.background = "var(--border-glass)";
        sepColorLabel.style.margin = "4px 0";
        menu.appendChild(sepColorLabel);

        const isClickedInSelection = TIMELINE_STATE.selectedClipIds && TIMELINE_STATE.selectedClipIds.has(clip.id);
        const labelTargetIds = (isClickedInSelection && TIMELINE_STATE.selectedClipIds.size > 1)
            ? Array.from(TIMELINE_STATE.selectedClipIds)
            : [clip.id];
        const currentColorObj = resolveClipColorLabel(clip.colorLabel);
        const currentColorLabel = currentColorObj ? currentColorObj.id : null;

        const itemColorLabel = document.createElement("div");
        itemColorLabel.className = "menu-item menu-item-has-submenu";
        itemColorLabel.style.display = "flex";
        itemColorLabel.style.alignItems = "center";
        itemColorLabel.style.justifyContent = "space-between";
        itemColorLabel.style.padding = "7px 12px";
        itemColorLabel.style.cursor = "pointer";
        const activeColorDot = currentColorObj
            ? `<span style="display:inline-block; width:9px; height:9px; border-radius:50%; background:${currentColorObj.hex}; flex-shrink:0;"></span>`
            : `<i class="fa-solid fa-palette" style="color:var(--accent);"></i>`;
        itemColorLabel.innerHTML = `
            <span style="display:flex; align-items:center; gap:var(--sp-8);">
                ${activeColorDot}
                <span>Rotular Cor ➔${labelTargetIds.length > 1 ? ` (${labelTargetIds.length})` : ""}</span>
            </span>
            <i class="fa-solid fa-chevron-right menu-item-chevron"></i>
            <div class="menu-submenu" style="min-width: 170px;"></div>
        `;
        const colorLabelSubmenu = itemColorLabel.querySelector(".menu-submenu");

        CLIP_COLOR_LABELS.forEach(c => {
            const sub = document.createElement("div");
            sub.className = `menu-item${currentColorLabel === c.id ? " active" : ""}`;
            sub.dataset.colorLabel = c.id;
            sub.style.display = "flex";
            sub.style.alignItems = "center";
            sub.style.justifyContent = "space-between";
            sub.style.padding = "6px 12px";
            sub.style.cursor = "pointer";
            sub.innerHTML = `
                <span style="display:flex; align-items:center; gap:var(--sp-8);">
                    <span style="display:inline-block; width:10px; height:10px; border-radius:50%; background:${c.hex}; box-shadow:0 0 0 1px rgba(255,255,255,0.2); flex-shrink:0;"></span>
                    <span>${c.name}</span>
                </span>
                ${currentColorLabel === c.id ? '<i class="fa-solid fa-check" style="font-size:var(--fs-9); color:var(--accent);"></i>' : ""}
            `;
            sub.onclick = (ev) => {
                ev.stopPropagation();
                TIMELINE_STATE.setClipColorLabel(labelTargetIds, c.id);
                if (typeof window.showToast === "function") {
                    window.showToast(`Cor "${c.name}" aplicada${labelTargetIds.length > 1 ? ` em ${labelTargetIds.length} clipes` : ""}`, "info");
                }
                if (this.renderer) this.renderer.requestRedraw();
                menu.remove();
            };
            colorLabelSubmenu.appendChild(sub);
        });

        const subSep = document.createElement("div");
        subSep.className = "menu-separator";
        subSep.style.height = "1px";
        subSep.style.background = "var(--border-glass)";
        subSep.style.margin = "4px 0";
        colorLabelSubmenu.appendChild(subSep);

        const subClear = document.createElement("div");
        subClear.className = "menu-item";
        subClear.dataset.colorLabel = "none";
        subClear.style.display = "flex";
        subClear.style.alignItems = "center";
        subClear.style.gap = "var(--sp-8)";
        subClear.style.padding = "6px 12px";
        subClear.style.cursor = "pointer";
        subClear.innerHTML = `<i class="fa-solid fa-ban" style="color:var(--text-muted); font-size:var(--fs-10);"></i><span>Padrão da Pista</span>`;
        subClear.onclick = (ev) => {
            ev.stopPropagation();
            TIMELINE_STATE.setClipColorLabel(labelTargetIds, null);
            if (typeof window.showToast === "function") {
                window.showToast("Rótulo de cor removido", "info");
            }
            if (this.renderer) this.renderer.requestRedraw();
            menu.remove();
        };
        colorLabelSubmenu.appendChild(subClear);

        menu.appendChild(itemColorLabel);

        // 7. Ações em Lote para Cortes da Mesma Mídia
        const sameMediaVideoCuts = this._getSameMediaVideoCuts(clip, cutsOnTimeline);
        const sameMediaAudioCuts = this._getSameMediaAudioCuts(clip, cutsOnTimeline);
        const totalMediaCuts = clip.type === "photo" ? sameMediaVideoCuts.length : Math.max(sameMediaVideoCuts.length, sameMediaAudioCuts.length);

        if (totalMediaCuts > 1) {
            const sepBatch = document.createElement("div");
            sepBatch.className = "menu-separator";
            sepBatch.style.height = "1px";
            sepBatch.style.background = "var(--border-glass)";
            sepBatch.style.margin = "4px 0";
            menu.appendChild(sepBatch);

            // Item: Editar Ajustes de Todos os Cortes Juntos
            const itemSyncEdit = document.createElement("div");
            itemSyncEdit.className = "menu-item";
            itemSyncEdit.style.display = "flex";
            itemSyncEdit.style.alignItems = "center";
            itemSyncEdit.style.justifyContent = "space-between";
            itemSyncEdit.style.padding = "7px 12px";
            itemSyncEdit.style.cursor = "pointer";
            itemSyncEdit.innerHTML = `
                <span style="display:flex; align-items:center; gap:var(--sp-8);">
                    <i class="fa-solid fa-link" style="color:var(--accent);"></i>
                    <span>Editar Cortes Juntos (${totalMediaCuts})</span>
                </span>
            `;
            itemSyncEdit.onclick = () => {
                this.syncMediaCutsMode = true;
                TIMELINE_STATE.selectClip(clip.id);
                this.showClipInspector(clip);
                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast(`Sincronização ativada: editando ${totalMediaCuts} cortes em lote.`, "info");
                }
                menu.remove();
            };
            menu.appendChild(itemSyncEdit);

            // Item: Propagar Ajustes Deste Clipe para os Demais
            const itemPropagate = document.createElement("div");
            itemPropagate.className = "menu-item";
            itemPropagate.style.display = "flex";
            itemPropagate.style.alignItems = "center";
            itemPropagate.style.justifyContent = "space-between";
            itemPropagate.style.padding = "7px 12px";
            itemPropagate.style.cursor = "pointer";
            itemPropagate.innerHTML = `
                <span style="display:flex; align-items:center; gap:var(--sp-8);">
                    <i class="fa-solid fa-clone" style="color:var(--color-violet, #c084fc);"></i>
                    <span>Propagar Ajustes p/ Todos (${totalMediaCuts})</span>
                </span>
            `;
            itemPropagate.onclick = () => {
                this.propagateAdjustmentsToAllMediaCuts(clip.id);
                menu.remove();
            };
            menu.appendChild(itemPropagate);
        }

        this._uiDoc().body.appendChild(menu);

        // Limita posição na tela
        const win = this.canvas.ownerDocument.defaultView || window;
        const w = menu.offsetWidth || 230;
        const h = menu.offsetHeight || 200;
        let left = clientX;
        let top = clientY;
        if (left + w > win.innerWidth - 8) left = Math.max(8, win.innerWidth - w - 8);
        if (top + h > win.innerHeight - 8) top = Math.max(8, win.innerHeight - h - 8);
        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;
        if (left + w + 175 > win.innerWidth - 8) {
            colorLabelSubmenu.classList.add("submenu-left");
        }

        itemColorLabel.addEventListener("mouseenter", () => {
            colorLabelSubmenu.style.top = "";
            colorLabelSubmenu.style.bottom = "";
            colorLabelSubmenu.style.maxHeight = "";
            colorLabelSubmenu.style.overflowY = "";

            const prevDisplay = colorLabelSubmenu.style.display;
            const prevVisibility = colorLabelSubmenu.style.visibility;
            if (colorLabelSubmenu.offsetHeight === 0) {
                colorLabelSubmenu.style.visibility = "hidden";
                colorLabelSubmenu.style.display = "block";
            }
            const subH = colorLabelSubmenu.offsetHeight;
            const subW = colorLabelSubmenu.offsetWidth || 170;
            colorLabelSubmenu.style.display = prevDisplay;
            colorLabelSubmenu.style.visibility = prevVisibility;

            const itemRect = itemColorLabel.getBoundingClientRect();
            const margin = 8;
            if (itemRect.right + subW > win.innerWidth - margin) {
                colorLabelSubmenu.classList.add("submenu-left");
            } else {
                colorLabelSubmenu.classList.remove("submenu-left");
            }

            if (itemRect.top - 4 + subH > win.innerHeight - margin) {
                const maxAvailableH = win.innerHeight - margin * 2;
                if (subH > maxAvailableH) {
                    colorLabelSubmenu.style.maxHeight = `${maxAvailableH}px`;
                    colorLabelSubmenu.style.overflowY = "auto";
                    colorLabelSubmenu.style.top = `${margin - itemRect.top}px`;
                } else {
                    const desiredViewportTop = Math.max(margin, win.innerHeight - margin - subH);
                    colorLabelSubmenu.style.top = `${desiredViewportTop - itemRect.top}px`;
                }
            }
        });

        const closeHandler = (ev) => {
            if (!menu.contains(ev.target)) {
                menu.remove();
                this._uiDoc().removeEventListener("mousedown", closeHandler);
            }
        };
        setTimeout(() => this._uiDoc().addEventListener("mousedown", closeHandler), 10);
    }

    /**
     * Exibe o menu de contexto do Gap (espaço vazio).
     */
    showGapContextMenu(clientX, clientY, gap, frame) {
        const oldMenu = this._uiDoc().getElementById("custom-timeline-context-menu");
        if (oldMenu) oldMenu.remove();

        const menu = document.createElement("div");
        menu.id = "custom-timeline-context-menu";
        menu.className = "custom-context-menu";
        menu.addEventListener("contextmenu", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
        });
        menu.style.position = "fixed";
        menu.style.left = `${clientX}px`;
        menu.style.top = `${clientY}px`;
        menu.style.width = "230px";
        menu.style.zIndex = "100000";
        menu.style.padding = "6px 0";

        const title = document.createElement("div");
        title.style.padding = "6px 12px";
        title.style.fontSize = "var(--fs-10)";
        title.style.fontWeight = "bold";
        title.style.color = "var(--accent)";
        title.style.borderBottom = "1px solid var(--border-glass)";
        title.style.marginBottom = "4px";
        title.style.display = "flex";
        title.style.alignItems = "center";
        title.style.gap = "6px";
        const trackName = gap.trackId || "V1";
        title.innerHTML = `<i class="fa-solid fa-arrows-left-right-to-line"></i> ESPAÇO VAZIO [${trackName}]`;
        menu.appendChild(title);

        const cleanup = () => {
            menu.remove();
            this._uiDoc().removeEventListener("mousedown", closeHandler);
            this._uiDoc().removeEventListener("keydown", keyHandler);
        };

        const closeHandler = (ev) => {
            if (!menu.contains(ev.target)) {
                cleanup();
            }
        };

        const keyHandler = (ev) => {
            if (ev.key === "Escape") {
                cleanup();
            }
        };

        const addItem = (icon, label, kbd, action, isEnabled = true, iconColor = "var(--accent)") => {
            const item = document.createElement("div");
            item.className = "menu-item";
            item.style.display = "flex";
            item.style.alignItems = "center";
            item.style.justifyContent = "space-between";
            item.style.padding = "7px 12px";
            item.style.cursor = isEnabled ? "pointer" : "default";
            item.style.opacity = isEnabled ? "1" : "0.5";
            item.innerHTML = `
                <span style="display:flex; align-items:center; gap:var(--sp-8);">
                    <i class="${icon}" style="color:${iconColor}; width:14px; text-align:center;"></i>
                    <span>${label}</span>
                </span>
                ${kbd ? `<kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px;">${kbd}</kbd>` : ""}
            `;
            if (isEnabled) {
                item.onclick = () => {
                    action();
                    cleanup();
                };
            }
            menu.appendChild(item);
        };

        const addDivider = () => {
            const div = document.createElement("div");
            div.style.height = "1px";
            div.style.background = "var(--border-glass)";
            div.style.margin = "4px 0";
            menu.appendChild(div);
        };

        // 1. Ripple Delete (Fechar Espaço)
        addItem("fa-solid fa-arrow-right-to-bracket", "Ripple Delete (Fechar Espaço)", "Shift+Del", () => {
            const res = TIMELINE_STATE.rippleDeleteGap(gap.trackId, gap.startFrame, gap.durationFrames);
            if (res && res.blocked) {
                if (typeof window.showToast === "function") {
                    window.showToast("Ripple Delete bloqueado: áudio vinculado não possui espaço para avançar sem dessincronizar", "warning");
                }
            } else if (res && !res.fullyClosed) {
                if (typeof window.showToast === "function") {
                    window.showToast(`Ripple Delete: espaço fechado parcialmente (${res.actualDelta} frames) para manter sincronia`, "info");
                }
            } else {
                if (typeof window.showToast === "function") {
                    window.showToast("Ripple Delete: espaço fechado", "info");
                }
            }
            if (this.renderer) this.renderer.requestRedraw();
        }, true, "var(--accent)");

        addDivider();

        // 2. Marcar Ponto IN e OUT no Intervalo do Espaço
        addItem("fa-solid fa-crop-simple", "Marcar Intervalo IN e OUT", "X", () => {
            TIMELINE_STATE.setInPoint(gap.startFrame);
            TIMELINE_STATE.setOutPoint(gap.startFrame + gap.durationFrames);
            if (this.renderer) this.renderer.requestRedraw();
            if (typeof window.showToast === "function") {
                window.showToast("Intervalo IN–OUT marcado no espaço", "info");
            }
        });

        // 3. Navegação para Início e Fim do Espaço
        addItem("fa-solid fa-backward-step", "Ir para Início do Espaço", "", () => {
            this.updatePlayhead(gap.startFrame);
            if (this.renderer) this.renderer.requestRedraw();
        });

        addItem("fa-solid fa-forward-step", "Ir para Fim do Espaço", "", () => {
            this.updatePlayhead(gap.startFrame + gap.durationFrames);
            if (this.renderer) this.renderer.requestRedraw();
        });

        addDivider();

        // 4. Desmarcar
        addItem("fa-solid fa-xmark", "Desmarcar Espaço", "Esc", () => {
            TIMELINE_STATE.clearSelectedGap();
            if (this.renderer) this.renderer.requestRedraw();
        }, true, "var(--text-muted)");

        this._uiDoc().body.appendChild(menu);

        // Previne transbordar das bordas da janela
        const rect = menu.getBoundingClientRect();
        if (rect.right > this._uiWin().innerWidth) menu.style.left = `${this._uiWin().innerWidth - rect.width - 10}px`;
        if (rect.bottom > this._uiWin().innerHeight) menu.style.top = `${this._uiWin().innerHeight - rect.height - 10}px`;

        setTimeout(() => {
            this._uiDoc().addEventListener("mousedown", closeHandler);
            this._uiDoc().addEventListener("keydown", keyHandler);
        }, 10);
    }

    /**
     * Exibe o menu de contexto customizado para ajuste rápido de curvas e remoção de Fade.
     */
    showFadeContextMenu(clientX, clientY, clip, side) {
        const oldMenu = this._uiDoc().getElementById("custom-fade-context-menu");
        if (oldMenu) oldMenu.remove();

        const menu = document.createElement("div");
        menu.id = "custom-fade-context-menu";
        menu.className = "custom-context-menu";
        menu.addEventListener("contextmenu", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
        });
        menu.style.position = "fixed";
        menu.style.left = `${clientX}px`;
        menu.style.top = `${clientY}px`;
        menu.style.width = "190px";
        menu.style.zIndex = "100000";
        menu.style.padding = "6px 0";

        const title = document.createElement("div");
        title.style.padding = "6px 12px";
        title.style.fontSize = "var(--fs-10)";
        title.style.fontWeight = "bold";
        title.style.color = "var(--accent)";
        title.style.borderBottom = "1px solid var(--border-glass)";
        title.style.marginBottom = "4px";
        title.style.display = "flex";
        title.style.alignItems = "center";
        title.style.gap = "6px";
        title.innerHTML = `<i class="fa-solid fa-circle-half-stroke"></i> FADE ${side === "in" ? "IN" : "OUT"} — CURVAS`;
        menu.appendChild(title);

        const currentEff = (clip.effects || []).find(e => e.type === "crossfade" && e.side === side && !e.disabled);
        const currentCurve = currentEff ? (currentEff.curve || "linear") : "linear";

        const presets = [
            { id: "linear", name: "Linear", icon: "fa-arrow-trend-up" },
            { id: "exponential", name: "Exponencial (Ease-In)", icon: "fa-chart-line" },
            { id: "logarithmic", name: "Logarítmica (Ease-Out)", icon: "fa-wave-square" },
            { id: "s_curve", name: "Curva em S (Suave)", icon: "fa-bezier-curve" },
            { id: "equal_power", name: "Potência Constante", icon: "fa-bolt" }
        ];

        presets.forEach(p => {
            const item = document.createElement("div");
            item.className = "menu-item";
            item.style.display = "flex";
            item.style.alignItems = "center";
            item.style.justifyContent = "space-between";
            item.style.padding = "7px 12px";
            item.style.cursor = "pointer";
            item.style.fontSize = "var(--fs-11)";

            const isActive = currentCurve === p.id;
            item.innerHTML = `
                <span style="display:flex; align-items:center; gap:var(--sp-8);">
                    <i class="fa-solid ${p.icon}" style="width:14px; color:${isActive ? 'var(--accent)' : 'var(--text-muted)'};"></i>
                    <span style="color:${isActive ? '#ffffff' : 'var(--text-secondary)'}; font-weight:${isActive ? '600' : 'normal'};">${p.name}</span>
                </span>
                ${isActive ? '<i class="fa-solid fa-check" style="color:var(--accent); font-size:var(--fs-10);"></i>' : ''}
            `;

            item.onclick = () => {
                TIMELINE_HISTORY.begin();
                const fps = TIMELINE_STATE.fps || 24;
                const clipDurS = (clip.outFrame - clip.inFrame) / fps;
                const dur = currentEff ? currentEff.duration_s : Math.min(1.0, clipDurS * 0.3);
                this.setClipFade(clip.id, side, dur, p.id, 0);
                TIMELINE_HISTORY.commit();
                STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
                menu.remove();
            };
            menu.appendChild(item);
        });

        // Divisor
        const sep = document.createElement("div");
        sep.style.height = "1px";
        sep.style.background = "var(--border-glass)";
        sep.style.margin = "4px 0";
        menu.appendChild(sep);

        // Remover Fade
        const removeItem = document.createElement("div");
        removeItem.className = "menu-item";
        removeItem.style.display = "flex";
        removeItem.style.alignItems = "center";
        removeItem.style.gap = "8px";
        removeItem.style.padding = "7px 12px";
        removeItem.style.cursor = "pointer";
        removeItem.style.fontSize = "var(--fs-11)";
        removeItem.style.color = "var(--color-rose, #f43f5e)";
        removeItem.innerHTML = `<i class="fa-solid fa-trash" style="width:14px;"></i> <span>Remover Fade</span>`;

        removeItem.onclick = () => {
            TIMELINE_HISTORY.begin();
            this.setClipFade(clip.id, side, 0);
            TIMELINE_HISTORY.commit();
            STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
            this.refreshClipInspector();
            if (this.renderer) this.renderer.requestRedraw();
            menu.remove();
        };
        menu.appendChild(removeItem);

        this._uiDoc().body.appendChild(menu);

        // Fechar ao clicar fora
        const closeHandler = (e) => {
            if (!menu.contains(e.target)) {
                menu.remove();
                this._uiDoc().removeEventListener("mousedown", closeHandler);
            }
        };
        setTimeout(() => this._uiDoc().addEventListener("mousedown", closeHandler), 10);
    }

    /**
     * Exibe o menu de contexto customizado para uma transição de corte selecionada na timeline.
     */
    showTransitionContextMenu(clientX, clientY, transition) {
        if (!transition) return;
        const oldMenu = this._uiDoc().getElementById("custom-transition-context-menu");
        if (oldMenu) oldMenu.remove();

        const menu = document.createElement("div");
        menu.id = "custom-transition-context-menu";
        menu.className = "custom-context-menu";
        menu.addEventListener("contextmenu", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
        });
        menu.style.position = "fixed";
        menu.style.left = `${clientX}px`;
        menu.style.top = `${clientY}px`;
        menu.style.width = "220px";
        menu.style.zIndex = "100000";
        menu.style.padding = "6px 0";

        const isAudio = transition.kind === "audio" || transition.type === "crossfade" || transition.type === "audio_crossfade";
        const title = document.createElement("div");
        title.style.padding = "6px 12px";
        title.style.fontSize = "var(--fs-10)";
        title.style.fontWeight = "bold";
        title.style.color = isAudio ? "var(--accent, #06b6d4)" : "var(--color-amber, #f59e0b)";
        title.style.borderBottom = "1px solid var(--border-glass, rgba(255,255,255,0.1))";
        title.style.marginBottom = "4px";
        title.style.display = "flex";
        title.style.alignItems = "center";
        title.style.gap = "6px";
        title.innerHTML = `<i class="fa-solid ${isAudio ? 'fa-bolt' : 'fa-wand-magic-sparkles'}"></i> ${isAudio ? 'CROSSFADE DE ÁUDIO' : 'TRANSIÇÃO DE VÍDEO'}`;
        menu.appendChild(title);

        const info = document.createElement("div");
        info.style.padding = "4px 12px 6px 12px";
        info.style.fontSize = "var(--fs-10)";
        info.style.color = "var(--text-muted, #94a3b8)";
        const durFrames = transition.durationFrames || 24;
        const typeNames = {
            video_cross_dissolve: "Cross Dissolve",
            video_dip_black: "Dip to Black",
            video_dip_white: "Dip to White",
            audio_crossfade: "Potência Constante"
        };
        const typeLabel = typeNames[transition.type] || (transition.curve === "equal_power" ? "Potência Constante" : (transition.type || "Transição"));
        info.innerText = `${typeLabel} • ${durFrames}f (${(durFrames / (TIMELINE_STATE.fps || 24)).toFixed(2)}s)`;
        menu.appendChild(info);

        const sep = document.createElement("div");
        sep.style.height = "1px";
        sep.style.background = "var(--border-glass, rgba(255,255,255,0.1))";
        sep.style.margin = "4px 0";
        menu.appendChild(sep);

        const removeItem = document.createElement("div");
        removeItem.className = "menu-item";
        removeItem.style.display = "flex";
        removeItem.style.alignItems = "center";
        removeItem.style.justifyContent = "space-between";
        removeItem.style.padding = "7px 12px";
        removeItem.style.cursor = "pointer";
        removeItem.style.fontSize = "var(--fs-11)";
        removeItem.style.color = "var(--color-rose, #f43f5e)";
        removeItem.innerHTML = `
            <span style="display:flex; align-items:center; gap:var(--sp-8);">
                <i class="fa-solid fa-trash" style="width:14px;"></i>
                <span>Remover Transição</span>
            </span>
            <kbd style="font-size:var(--fs-9); background:rgba(255,255,255,0.08); padding:var(--sp-1) var(--sp-4); border-radius:3px; color:var(--text-muted, #94a3b8);">Del</kbd>
        `;

        removeItem.onclick = () => {
            TIMELINE_STATE.removeTransition(transition.id);
            if (this.renderer) this.renderer.requestRedraw();
            menu.remove();
        };
        menu.appendChild(removeItem);

        this._uiDoc().body.appendChild(menu);

        // Fechar ao clicar fora
        const closeHandler = (e) => {
            if (!menu.contains(e.target)) {
                menu.remove();
                this._uiDoc().removeEventListener("mousedown", closeHandler);
            }
        };
        setTimeout(() => this._uiDoc().addEventListener("mousedown", closeHandler), 10);
    }

    /**
     * Tooltip visual durante o arrasto de duração ou curva de Fade.
     */
    showFadeTooltip(x, y, title, value) {
        let tip = this._uiDoc().getElementById("timeline-fade-tooltip");
        if (!tip) {
            tip = document.createElement("div");
            tip.id = "timeline-fade-tooltip";
            tip.style.position = "fixed";
            tip.style.zIndex = "99999";
            tip.style.pointerEvents = "none";
            tip.style.background = "var(--t-surface-2, rgba(18, 18, 24, 0.95))";
            tip.style.color = "#ffffff";
            tip.style.border = "1px solid rgba(6, 182, 212, 0.5)";
            tip.style.borderRadius = "4px";
            tip.style.padding = "4px 8px";
            tip.style.fontSize = "var(--fs-11)";
            tip.style.fontFamily = "var(--font-heading)";
            tip.style.backdropFilter = "blur(8px)";
            tip.style.boxShadow = "0 4px 12px rgba(0,0,0,0.5)";
            this._uiDoc().body.appendChild(tip);
        }
        tip.innerHTML = `<span style="color:var(--accent); font-weight:600;">${title}:</span> <span style="font-family:monospace; font-weight:500;">${value}</span>`;
        tip.style.display = "block";
        tip.style.left = `${x + 12}px`;
        tip.style.top = `${y - 28}px`;
    }

    hideFadeTooltip() {
        const tip = this._uiDoc().getElementById("timeline-fade-tooltip");
        if (tip) tip.style.display = "none";
    }

    /**
     * Tooltip visual durante o arraste da borda de transição de corte.
     */
    showTransitionTooltip(x, y, tr, isAltKey = false) {
        if (!tr) return;
        const doc = this.canvas?.ownerDocument || document;
        let tip = doc.getElementById("timeline-transition-tooltip");
        if (!tip) {
            tip = doc.createElement("div");
            tip.id = "timeline-transition-tooltip";
            tip.style.position = "fixed";
            tip.style.zIndex = "99999";
            tip.style.pointerEvents = "none";
            tip.style.background = "var(--t-surface-2, rgba(18, 18, 24, 0.95))";
            tip.style.color = "#ffffff";
            tip.style.border = "1px solid rgba(6, 182, 212, 0.5)";
            tip.style.borderRadius = "4px";
            tip.style.padding = "6px 10px";
            tip.style.fontSize = "var(--fs-11)";
            tip.style.fontFamily = "var(--font-heading)";
            tip.style.backdropFilter = "blur(8px)";
            tip.style.boxShadow = "0 4px 12px rgba(0,0,0,0.5)";
            tip.style.lineHeight = "1.4";
            (doc.body || doc.documentElement).appendChild(tip);
        }
        const durS = (tr.duration_s || 0).toFixed(2);
        const durF = tr.durationFrames || 0;
        const halfA = tr.halfAFrames !== undefined ? tr.halfAFrames : Math.round(durF / 2);
        const halfB = tr.halfBFrames !== undefined ? tr.halfBFrames : Math.round(durF / 2);
        const modeLabel = isAltKey 
            ? '<span style="color:#f59e0b; font-weight:600;">Modo Assimétrico (Alt)</span>' 
            : '<span style="color:var(--accent, #06b6d4); font-weight:600;">Modo Simétrico</span> (Segure Alt para lado único)';

        const limitWarning = tr.hitLimit 
            ? '<div style="font-size:var(--fs-10); color:#ef4444; font-weight:700; margin-top:var(--sp-2);">⚠️ (Limite do clipe)</div>' 
            : '';

        tip.innerHTML = `
            <div style="font-weight:700; color:var(--accent, #06b6d4); margin-bottom:var(--sp-2);">Transição: Potência Constante</div>
            <div>Duração: <span style="font-family:monospace; font-weight:600;">${durS}s (${durF}q)</span></div>
            <div style="font-size:var(--fs-10); color:#94a3b8;">Lado A (Fade Out): ${halfA}q &nbsp;|&nbsp; Lado B (Fade In): ${halfB}q</div>
            <div style="font-size:var(--fs-10); margin-top:var(--sp-2);">${modeLabel}</div>
            ${limitWarning}
        `;
        tip.style.display = "block";
        tip.style.left = `${x + 14}px`;
        tip.style.top = `${y - 40}px`;
    }

    hideTransitionTooltip() {
        const doc = this.canvas?.ownerDocument || document;
        const tip = doc.getElementById("timeline-transition-tooltip");
        if (tip) tip.style.display = "none";
    }

    /**
     * Tooltip visual durante o arraste da Ferramenta Slip (Deslizar Conteúdo Interno).
     */
    /** Atalho(s) do comando no perfil ativo ("Shift + N"), ou null se o comando não tem tecla. */
    tecla(cmd, max = 2) {
        const b = KEYMAP_SERVICE.activeBindings && KEYMAP_SERVICE.activeBindings[cmd];
        return (b && b.length) ? KEYMAP_SERVICE.getShortcutDisplay(cmd, max) : null;
    }

    /** "Texto (tecla)" com a tecla do perfil ativo; sem tecla, só o texto. */
    comTecla(texto, cmd) {
        const t = this.tecla(cmd);
        return t ? `${texto} (${t})` : texto;
    }

    /**
     * Reescreve as dicas (data-tooltip) dos botões que têm um modelo em data-tooltip-tpl, trocando {comando}
     * pela tecla do perfil ativo. Roda ao montar a barra e a cada mudança de perfil ou de atalho.
     */
    atualizarDicasDeAtalho(raiz = null) {
        const doc = raiz || this._uiDoc();
        if (!doc || typeof doc.querySelectorAll !== "function") return 0;
        let n = 0;
        doc.querySelectorAll("[data-tooltip-tpl]").forEach(el => {
            const tpl = el.getAttribute("data-tooltip-tpl") || "";
            const texto = tpl.replace(/\{([a-z_]+\.[a-z_]+)\}/g, (_, cmd) => this.tecla(cmd) || "sem atalho");
            el.setAttribute("data-tooltip", texto);
            n++;
        });
        return n;
    }

    /** "Parou: ..." quando o slip, o slide ou o rolling bateu num limite (motivo vem de _limiteDoArraste); senão null. */
    textoDoLimite(res) {
        return res && res.limite && res.limite.texto ? `Parou: ${res.limite.texto}.` : null;
    }

    showSlipTooltip(x, y, deltaFrames, fps = 24, isIndependent = false, aviso = null) {
        let tip = this._uiDoc().getElementById("timeline-slip-tooltip");
        if (!tip) {
            tip = document.createElement("div");
            tip.id = "timeline-slip-tooltip";
            tip.style.position = "fixed";
            tip.style.zIndex = "99999";
            tip.style.pointerEvents = "none";
            tip.style.background = "var(--t-surface-2, rgba(18, 18, 24, 0.95))";
            tip.style.color = "#ffffff";
            tip.style.border = "1px solid rgba(6, 182, 212, 0.5)";
            tip.style.borderRadius = "4px";
            tip.style.padding = "4px 8px";
            tip.style.fontSize = "var(--fs-11)";
            tip.style.fontFamily = "var(--font-heading)";
            tip.style.backdropFilter = "blur(8px)";
            tip.style.boxShadow = "0 4px 12px rgba(0,0,0,0.5)";
            this._uiDoc().body.appendChild(tip);
        }
        const sign = deltaFrames > 0 ? "+" : (deltaFrames < 0 ? "" : "±");
        const deltaSec = (deltaFrames / fps).toFixed(2);
        const secSign = deltaFrames > 0 ? "+" : (deltaFrames < 0 ? "" : "±");
        const label = isIndependent ? "Slip (Alt/J-L):" : "Slip:";
        tip.innerHTML = `<span style="color:var(--accent); font-weight:600;"><i class="fa-solid fa-arrows-left-right" style="margin-right:var(--sp-4);"></i>${label}</span> <span style="font-family:monospace; font-weight:500;">${sign}${deltaFrames}f (${secSign}${deltaSec}s)</span>${aviso ? `<br><span style="color:#f59e0b;">${aviso}</span>` : ""}`;
        tip.style.display = "block";
        tip.style.left = `${x + 14}px`;
        tip.style.top = `${y - 28}px`;
    }

    hideSlipTooltip() {
        const tip = this._uiDoc().getElementById("timeline-slip-tooltip");
        if (tip) tip.style.display = "none";
    }

    /**
     * Tooltip visual durante o arraste da Ferramenta Slide (Deslizar Posição na Timeline).
     */
    showSlideTooltip(x, y, deltaFrames, fps = 24, isIndependent = false, aviso = null) {
        let tip = this._uiDoc().getElementById("timeline-slide-tooltip");
        if (!tip) {
            tip = document.createElement("div");
            tip.id = "timeline-slide-tooltip";
            tip.style.position = "fixed";
            tip.style.zIndex = "99999";
            tip.style.pointerEvents = "none";
            tip.style.background = "var(--t-surface-2, rgba(18, 18, 24, 0.95))";
            tip.style.color = "#ffffff";
            tip.style.border = "1px solid rgba(168, 85, 247, 0.6)";
            tip.style.borderRadius = "4px";
            tip.style.padding = "4px 8px";
            tip.style.fontSize = "var(--fs-11)";
            tip.style.fontFamily = "var(--font-heading)";
            tip.style.backdropFilter = "blur(8px)";
            tip.style.boxShadow = "0 4px 12px rgba(0,0,0,0.5)";
            this._uiDoc().body.appendChild(tip);
        }
        const sign = deltaFrames > 0 ? "+" : (deltaFrames < 0 ? "" : "±");
        const deltaSec = (deltaFrames / fps).toFixed(2);
        const secSign = deltaFrames > 0 ? "+" : (deltaFrames < 0 ? "" : "±");
        const label = isIndependent ? "Slide (Alt/J-L):" : "Slide:";
        tip.innerHTML = `<span style="color:#c084fc; font-weight:600;"><i class="fa-solid fa-arrows-left-right-to-line" style="margin-right:var(--sp-4);"></i>${label}</span> <span style="font-family:monospace; font-weight:500;">${sign}${deltaFrames}f (${secSign}${deltaSec}s)</span>${aviso ? `<br><span style="color:#f59e0b;">${aviso}</span>` : ""}`;
        tip.style.display = "block";
        tip.style.left = `${x + 14}px`;
        tip.style.top = `${y - 28}px`;
    }

    hideSlideTooltip() {
        const tip = this._uiDoc().getElementById("timeline-slide-tooltip");
        if (tip) tip.style.display = "none";
    }

    /**
     * Tooltip visual durante o arraste da Ferramenta Rolling Edit (Corte Contínuo Adjacente).
     */
    /** Texto do aviso quando o rolling encurtou a fusão da emenda; null se nada foi encurtado. */
    textoFusaoEncurtada(info) {
        if (!info) return null;
        return `Fusão encurtada de ${textoQuadros(info.de)} para ${textoQuadros(info.para)}: o plano ficou curto para ela.`;
    }

    showRollingTooltip(x, y, deltaFrames, fps = 24, isIndependent = false, aviso = null) {
        let tip = this._uiDoc().getElementById("timeline-rolling-tooltip");
        if (!tip) {
            tip = document.createElement("div");
            tip.id = "timeline-rolling-tooltip";
            tip.style.position = "fixed";
            tip.style.zIndex = "99999";
            tip.style.pointerEvents = "none";
            tip.style.background = "var(--t-surface-2, rgba(18, 18, 24, 0.95))";
            tip.style.color = "#ffffff";
            tip.style.border = "1px solid rgba(6, 182, 212, 0.7)";
            tip.style.borderRadius = "4px";
            tip.style.padding = "4px 8px";
            tip.style.fontSize = "var(--fs-11)";
            tip.style.fontFamily = "var(--font-heading)";
            tip.style.backdropFilter = "blur(8px)";
            tip.style.boxShadow = "0 4px 14px rgba(0,0,0,0.6), 0 0 10px rgba(6, 182, 212, 0.25)";
            this._uiDoc().body.appendChild(tip);
        }
        const sign = deltaFrames > 0 ? "+" : (deltaFrames < 0 ? "" : "±");
        const deltaSec = (deltaFrames / fps).toFixed(2);
        const secSign = deltaFrames > 0 ? "+" : (deltaFrames < 0 ? "" : "±");
        const label = isIndependent ? "Rolling (Alt/J-L):" : "Rolling:";
        tip.innerHTML = `<span style="color:#06b6d4; font-weight:600;"><i class="fa-solid fa-arrows-split-up-and-left" style="margin-right:var(--sp-4);"></i>${label}</span> <span style="font-family:monospace; font-weight:500;">${sign}${deltaFrames}f (${secSign}${deltaSec}s)</span>${aviso ? `<br><span style="color:#f59e0b;">${aviso}</span>` : ""}`;
        tip.style.display = "block";
        tip.style.left = `${x + 14}px`;
        tip.style.top = `${y - 28}px`;
    }

    hideRollingTooltip() {
        const tip = this._uiDoc().getElementById("timeline-rolling-tooltip");
        if (tip) tip.style.display = "none";
    }

    /**
     * Tooltip visual durante o arraste da Ferramenta Rate Stretch (Esticar / Comprimir Taxa de Velocidade).
     */
    showRateStretchTooltip(x, y, speed, durationFrames, deltaFrames, fps = 24) {
        let tip = this._uiDoc().getElementById("timeline-rate-stretch-tooltip");
        if (!tip) {
            tip = document.createElement("div");
            tip.id = "timeline-rate-stretch-tooltip";
            tip.style.position = "fixed";
            tip.style.zIndex = "99999";
            tip.style.pointerEvents = "none";
            tip.style.background = "var(--t-surface-2, rgba(18, 18, 24, 0.95))";
            tip.style.color = "#ffffff";
            tip.style.border = "1px solid rgba(6, 182, 212, 0.75)";
            tip.style.borderRadius = "4px";
            tip.style.padding = "4px 8px";
            tip.style.fontSize = "var(--fs-11)";
            tip.style.fontFamily = "var(--font-heading)";
            tip.style.backdropFilter = "blur(8px)";
            tip.style.boxShadow = "0 4px 14px rgba(0,0,0,0.6), 0 0 10px rgba(6, 182, 212, 0.3)";
            this._uiDoc().body.appendChild(tip);
        }
        const speedPercent = (speed * 100).toFixed(1);
        const speedMultiplier = speed.toFixed(2);
        const sign = deltaFrames > 0 ? "+" : (deltaFrames < 0 ? "" : "±");
        const durSec = (durationFrames / fps).toFixed(2);
        tip.innerHTML = `<span style="color:#06b6d4; font-weight:600;"><i class="fa-solid fa-gauge-high" style="margin-right:var(--sp-4);"></i>Taxa:</span> <span style="color:#ef4444; font-weight:700;">${speedPercent}%</span> <span style="color:#94a3b8; font-size:var(--fs-10);">(${speedMultiplier}x)</span> · <span style="color:#a855f7; font-weight:600;">Dur:</span> <span style="font-family:monospace; font-weight:500;">${durSec}s (${sign}${deltaFrames}f)</span>`;
        tip.style.display = "block";
        tip.style.left = `${x + 14}px`;
        tip.style.top = `${y - 28}px`;
    }

    hideRateStretchTooltip() {
        const tip = this._uiDoc().getElementById("timeline-rate-stretch-tooltip");
        if (tip) tip.style.display = "none";
    }

    /**
     * Handler de clique duplo no canvas (abre edição de marcador ou pula para In/Out ao clicar na régua).
     */
    onDblClick(e) {
        const { x, y, frame, track } = this.getCoordinates(e.clientX, e.clientY);
        if (y < (this.renderer ? this.renderer.rulerHeight : 30)) {
            // Se der duplo clique na cabeça do playhead, não abre modal de marcador
            if (this.checkHitPlayheadHead(x, y)) {
                return;
            }
            if (this.checkHitMarkIn(x, y, e.altKey)) {
                TIMELINE_STATE.seekToIn();
                return;
            }
            if (this.checkHitMarkOut(x, y, e.altKey)) {
                TIMELINE_STATE.seekToOut();
                return;
            }

            const marker = this.getMarkerAtX(x, 10, y);
            if (marker) {
                this.openMarkerEditModal(marker);
                this.hideMarkerTooltip();
                return;
            }
            const newMarker = TIMELINE_STATE.addMarker({ frame: Math.round(frame) });
            this.openMarkerEditModal(newMarker);
            this.hideMarkerTooltip();
            return;
        }

        const clipMarker = this.getMarkerAtX(x, 14, y);
        if (clipMarker) {
            this.openMarkerEditModal(clipMarker);
            this.hideMarkerTooltip();
            return;
        }

        if (track && this.faixaControlador) {
            const hit = this.findClipAt(frame, track, y);
            if (hit && hit.type === "clip" && this.faixaControlador.onDoubleClick(e, { clip: hit.data, x, y })) {
                STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
                e.preventDefault();
            }
        }
    }

    /**
     * Soltura de mídia da biblioteca na timeline (foto ou vídeo).
     * Suporta Overwrite (padrão) e Ripple Insert (com Ctrl / Meta pressionado).
     */
    onDrop(e) {
        e.preventDefault();
        let payload = null;
        try {
            const raw = e.dataTransfer.getData("application/x-capiau-media");
            if (raw) payload = JSON.parse(raw);
        } catch (_) { payload = null; }

        const dragMedia = STATE.activeDragMedia;
        if (!payload && dragMedia) {
            payload = {
                type: dragMedia.type,
                id: dragMedia.id,
                inTime: dragMedia.inTime,
                outTime: dragMedia.outTime,
                duration: dragMedia.effectiveDuration,
                rotation: dragMedia.rotation || 0,
                is_subclip: dragMedia.is_subclip,
                subclip_id: dragMedia.subclip_id,
                parent_video_id: dragMedia.parent_video_id,
                hard_boundaries: dragMedia.hard_boundaries,
                name: dragMedia.title || dragMedia.name,
                fala: !!dragMedia.fala,
                falante: dragMedia.falante,
                pistaAudio: dragMedia.pistaAudio,
                simultanea: dragMedia.simultanea
            };
        }

        if (!payload || payload.id === undefined || payload.id === null) return;

        const { y, frame, track } = this.getCoordinates(e.clientX, e.clientY);
        const mediaType = payload.type || dragMedia?.type || "video";
        const pistaDestino = this.resolveDropTrack(track, y, mediaType);
        const dropFrame = Math.max(0, frame);

        if (this.renderer) {
            this.renderer.activeSnapFrame = null;
            this.renderer.dropIndicator = null;
            this.renderer.encerrarPrevia?.();
        }

        if (!pistaDestino || (TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(pistaDestino))) {
            STATE.activeDragMedia = null;
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Pista travada com cadeado: destrave para inserir mídias.", "warning");
            }
            if (this.renderer) this.renderer.requestRedraw();
            return;
        }

        // ── Replace Edit via Alt (Task 9): soltar mídia com Alt sobre um clipe existente
        // substitui o conteúdo preservando duração exata, efeitos (Ken Burns) e cor.
        // Sem clipe sob o cursor, o drop segue o fluxo normal (Alt também desliga o snapping).
        if (e.altKey && this.tryAltReplaceDrop(payload, dropFrame, track, y)) {
            STATE.activeDragMedia = null;
            if (this.renderer) this.renderer.requestRedraw();
            return;
        }

        const fps = (TIMELINE_STATE && TIMELINE_STATE.fps) ? TIMELINE_STATE.fps : 24;

        let inTime = 0.0;
        let outTime = 5.0;

        const isSub = !!(payload.is_subclip || dragMedia?.is_subclip);
        const realVideoId = isSub ? (payload.parent_video_id || dragMedia?.parent_video_id || payload.id) : payload.id;
        const subName = payload.name || dragMedia?.title || null;
        const subId = payload.subclip_id || (isSub ? payload.id : null);
        const hardBounds = !!(payload.hard_boundaries || dragMedia?.hard_boundaries);

        if (isSub && (payload.inTime === undefined || payload.outTime === undefined)) {
            const subclips = (typeof window.getProjectSubclips === "function") ? window.getProjectSubclips() : [];
            const foundSub = subclips.find(s => String(s.id) === String(subId) || String(s.id) === String(payload.id));
            if (foundSub) {
                if (payload.inTime === undefined && foundSub.in !== undefined) payload.inTime = Number(foundSub.in);
                if (payload.outTime === undefined && foundSub.out !== undefined) payload.outTime = Number(foundSub.out);
            }
        }

        if (payload.kind === "color_matte" || payload.type === "color_matte" || payload.kind === "adjustment") {
            const dur = (payload.duration || payload.duration_seconds || dragMedia?.duration || 5.0);
            inTime = 0.0;
            outTime = Number(dur) || 5.0;
        } else if (payload.type === "photo") {
            const dur = (dragMedia && dragMedia.effectiveDuration) ? dragMedia.effectiveDuration : (payload.duration || 5.0);
            inTime = 0.0;
            outTime = dur;
        } else {
            const video = (STATE.allVideos || []).find(v => String(v.id) === String(realVideoId) || String(v.id) === String(payload.id));
            const totalDur = (video && video.duration && video.duration > 0) ? video.duration : 5.0;
            if (payload.inTime !== undefined && payload.outTime !== undefined && payload.outTime > payload.inTime) {
                inTime = payload.inTime;
                outTime = payload.outTime;
            } else if (dragMedia && (String(dragMedia.id) === String(payload.id) || String(dragMedia.subclip_id) === String(payload.id)) && dragMedia.outTime > dragMedia.inTime) {
                inTime = dragMedia.inTime;
                outTime = dragMedia.outTime;
            } else if (!isSub && STATE.activeVideo && String(STATE.activeVideo.id) === String(payload.id)) {
                if (STATE.markerIn !== null && STATE.markerIn !== undefined) inTime = STATE.markerIn;
                if (STATE.markerOut !== null && STATE.markerOut !== undefined) outTime = STATE.markerOut;
                if (outTime <= inTime) outTime = totalDur;
            } else {
                inTime = 0.0;
                outTime = totalDur;
            }
        }

        const effDur = Math.max(0.1, outTime - inTime);
        const effDurFrames = Math.max(1, secondsToFrames(effDur, fps));
        const inFrame = secondsToFrames(inTime, fps);
        const outFrame = secondsToFrames(outTime, fps);

        // Determina a rotação da mídia vinda do drop
        let itemRot = 0;
        if (typeof payload.rotation === "number") {
            itemRot = payload.rotation;
        } else if (dragMedia && typeof dragMedia.rotation === "number") {
            itemRot = dragMedia.rotation;
        } else if (payload.type === "photo") {
            const p = (STATE.allPhotos || []).find(it => String(it.id) === String(payload.id));
            itemRot = p ? (p.rotation || 0) : ((STATE.activePhoto && String(STATE.activePhoto.id) === String(payload.id)) ? (STATE.activePhoto.rotation || 0) : 0);
        } else if (payload.kind !== "color_matte" && payload.type !== "color_matte" && payload.kind !== "adjustment") {
            const v = (STATE.allVideos || []).find(it => String(it.id) === String(realVideoId) || String(it.id) === String(payload.id));
            itemRot = v ? (v.rotation || 0) : ((STATE.activeVideo && (String(STATE.activeVideo.id) === String(realVideoId) || String(STATE.activeVideo.id) === String(payload.id))) ? (STATE.activeVideo.rotation || 0) : 0);
        }
        itemRot = ((Math.round(Number(itemRot) || 0) % 360) + 360) % 360;

        const entrada = this.calcularEntrada(e, payload, effDurFrames);
        this.entradaPrevia = null;
        if (!entrada) return;
        const snappedFrame = entrada.quadro;
        const isInsert = entrada.modo === "empurrar";

        // Pista nova, espaço aberto ou trecho coberto e o clipe em si: um único passo de Ctrl+Z.
        TIMELINE_HISTORY.record(() => {
            const targetTrack = entrada.novaVideo ? TIMELINE_STATE.addVideoTrack().id : entrada.pistaVideo;
            const targetAudioTrack = entrada.novaAudio ? TIMELINE_STATE.addAudioTrack().id : entrada.pistaAudio;
            if (entrada.modo === "sobrescrever") {
                const partidos = new Map(); // imagem e som cortados ao meio continuam vinculados
                STATE.activeTimelineCuts = [targetTrack, targetAudioTrack, ...entrada.somCoberto].filter(Boolean).reduce(
                    (cortes, id) => TIMELINE_STATE.overwriteTimeRange(id, snappedFrame, effDurFrames, [], cortes, partidos),
                    TIMELINE_STATE.conformCuts(STATE.activeTimelineCuts || [])
                );
            }

            if (entrada.soSom) {
                TIMELINE_STATE.addSoundCut(realVideoId, inTime, outTime, targetAudioTrack, snappedFrame, {
                    ripple: isInsert,
                    fala: payload.fala ? { speaker_id: payload.falante, is_concurrent: !!payload.simultanea } : null,
                    subclipe: isSub ? { subclip_id: subId, name: subName, hard_boundaries: hardBounds } : null
                });
            } else if (payload.fala) {
                TIMELINE_STATE.insertSpeechCut(realVideoId, inTime, outTime, {
                    mode: isInsert ? "ripple" : null,
                    timelineStartFrame: snappedFrame,
                    videoTrackId: targetTrack,
                    audioTrackId: targetAudioTrack,
                    speakerId: payload.falante,
                    isConcurrent: !!payload.simultanea
                });
            } else if (isInsert) {
                const effectsList = itemRot ? [{ type: "transform", rotation: itemRot, scale: 1, x: 0, y: 0 }] : [];
                if (payload.kind === "color_matte" || payload.type === "color_matte") {
                    TIMELINE_STATE.insertClipWithRipple({
                        type: "video",
                        kind: "color_matte",
                        color: payload.color || "#000000",
                        color_name: payload.color_name || "Cor Sólida",
                        name: payload.name || payload.color_name || "Cor Sólida",
                        video_id: null,
                        photo_id: null,
                        link_id: null,
                        inFrame: 0,
                        outFrame: effDurFrames,
                        in: 0,
                        out: effDur,
                        rotation: 0,
                        effects: [
                            { type: "fit", mode: "fill" },
                            { type: "transform", opacity: 1.0, scale: 1.0, x: 0, y: 0, rotation: 0, disabled: false }
                        ]
                    }, snappedFrame, targetTrack);
                } else if (payload.kind === "adjustment") {
                    TIMELINE_STATE.insertClipWithRipple({
                        type: "video",
                        kind: "adjustment",
                        name: payload.name || "Camada de Ajuste",
                        video_id: null,
                        photo_id: null,
                        link_id: null,
                        inFrame: 0,
                        outFrame: effDurFrames,
                        in: 0,
                        out: effDur,
                        effects: payload.effects || []
                    }, snappedFrame, targetTrack);
                } else if (payload.type === "photo") {
                    TIMELINE_STATE.insertClipWithRipple({
                        type: "photo",
                        photo_id: payload.id,
                        video_id: null,
                        inFrame: 0,
                        outFrame: secondsToFrames(effDur, fps),
                        in: 0,
                        out: effDur,
                        rotation: itemRot,
                        effects: [{ type: "fit", mode: "fit" }, ...effectsList]
                    }, snappedFrame, targetTrack);
                } else {
                    TIMELINE_STATE.insertClipWithRipple({
                        type: "video",
                        video_id: realVideoId,
                        photo_id: null,
                        inFrame: inFrame,
                        outFrame: outFrame,
                        in: inTime,
                        out: outTime,
                        rotation: itemRot,
                        effects: effectsList,
                        ...(isSub ? {
                            is_subclip: true,
                            subclip_id: subId,
                            name: subName,
                            hard_boundaries: hardBounds,
                            subclip_in_frame: inFrame,
                            subclip_out_frame: outFrame,
                            subclip_in: inTime,
                            subclip_out: outTime
                        } : {})
                    }, snappedFrame, targetTrack);
                }
            } else {
                if (payload.kind === "color_matte" || payload.type === "color_matte") {
                    TIMELINE_STATE.addColorMatteCut({
                        color: payload.color || "#000000",
                        color_name: payload.color_name || "Cor Sólida",
                        name: payload.name || payload.color_name || "Cor Sólida",
                        durationSec: effDur,
                        track: targetTrack,
                        timelineStartFrame: snappedFrame
                    });
                } else if (payload.kind === "adjustment") {
                    TIMELINE_STATE.addAdjustmentCut({
                        name: payload.name || "Camada de Ajuste",
                        durationSec: effDur,
                        track: targetTrack,
                        timelineStartFrame: snappedFrame,
                        effects: payload.effects
                    });
                } else if (payload.type === "photo") {
                    TIMELINE_STATE.addPhotoCut(payload.id, { track: targetTrack, timelineStartFrame: snappedFrame });
                } else {
                    TIMELINE_STATE.addCut(realVideoId, inTime, outTime, targetTrack, snappedFrame, isSub ? {
                        audioTrackId: targetAudioTrack,
                        is_subclip: true,
                        subclip_id: subId,
                        name: subName,
                        hard_boundaries: hardBounds,
                        inFrame,
                        outFrame,
                        inSec: inTime,
                        outSec: outTime
                    } : { audioTrackId: targetAudioTrack });
                }
            }
        });
        STATE.emit("statusChanged", { text: `${rotuloEntrada(entrada)}: ${payload.name || "trecho"}`, active: true });

        STATE.activeDragMedia = null;
        if (this.renderer) this.renderer.requestRedraw();
    }

    /**
     * Drop com Alt sobre um clipe existente: Replace Edit (Task 9).
     * Substitui a mídia do clipe sob o cursor preservando duração exata, efeitos
     * (Ken Burns), cor e velocidade — a timeline não se move (sem ripple e sem gaps).
     * @param {Object} payload Payload da mídia arrastada ({ type, id, inTime, outTime }).
     * @param {number} frame Frame da posição do drop.
     * @param {string} track Pista sob o ponteiro (bruta, antes do resolveDropTrack).
     * @param {number|null} y Coordenada vertical do ponteiro.
     * @returns {boolean} true se o gesto foi consumido pelo Replace (não insere clipe novo).
     */
    tryAltReplaceDrop(payload, frame, track, y = null) {
        if (!payload || payload.id === undefined || payload.id === null || !track) return false;

        const hit = this.findClipAt(frame, track, y);
        if (!hit || hit.type !== "clip") return false;

        const sourceInSec = (payload.inTime !== undefined && payload.inTime !== null)
            ? payload.inTime
            : ((STATE.markerIn !== null && STATE.markerIn !== undefined) ? STATE.markerIn : 0);
        const sourceOutSec = (payload.outTime !== undefined && payload.outTime !== null) ? payload.outTime : null;

        const result = (typeof TIMELINE_STATE.replaceClip === "function")
            ? TIMELINE_STATE.replaceClip(hit.data.id, payload.id, "in", {
                mediaType: payload.type || null,
                sourceInSec,
                sourceOutSec
            })
            : null;

        if (!result || !result.success) {
            const messages = {
                track_locked: "Pista travada: destrave o cadeado para substituir o clipe.",
                invalid_target: "Substituição disponível apenas para clipes de vídeo ou foto.",
                media_not_found: "Mídia de origem não encontrada na biblioteca.",
                target_not_found: "Clipe alvo não encontrado na timeline."
            };
            const msg = messages[result && result.reason] || "Não foi possível substituir o clipe.";
            if (typeof window.showToast === "function") window.showToast(msg, "warn");
            return true; // Consome o gesto: Alt sobre clipe nunca insere mídia por cima
        }

        this.refreshClipInspector();
        if (this.renderer) this.renderer.requestRedraw();

        if (typeof window.showToast === "function") {
            let msg = "Clipe substituído preservando duração, efeitos e cor. Pressione Y para deslizar o trecho.";
            if (result.durationAdjusted) msg += " Mídia mais curta: duração ajustada.";
            if (result.removedPartnerId) msg += " Áudio vinculado removido (foto sem faixa de áudio).";
            window.showToast(msg, "success");
        }
        return true;
    }

    /**
     * Task 9 — Desenha o indicador [REPLACE] com selo visual sobre o clipe alvo.
     */
    renderReplaceDragIndicator(clip) {
        if (!this.renderer) return;
        const media = STATE.activeDragMedia || null;
        const durFrames = Math.max(1, clip.outFrame - clip.inFrame);

        this.renderer.activeSnapFrame = null;
        this.renderer.dropIndicator = {
            type: "replace",
            frame: clip.timelineStartFrame,
            trackId: clip.track,
            durationFrames: durFrames,
            title: (media && (media.title || media.filename)) || "",
            mediaType: (media && media.type) || "video",
            subtitle: "Solte com Alt para substituir preservando duração e efeitos"
        };
        this.renderer.requestRedraw();
    }

    /**
     * Coleta todos os alvos magnéticos válidos na timeline (Playhead, Marcadores e Bordas de Clipes estáticos).
     */
    getSnapTargets(ignoredClipIds = null) {
        const targets = new Set();

        // 1. Playhead
        if (TIMELINE_STATE && typeof TIMELINE_STATE.playheadFrame === "number") {
            targets.add(TIMELINE_STATE.playheadFrame);
        }

        // 2. Início absoluto da timeline (Frame 0)
        targets.add(0);

        // 3. Marcadores da Timeline
        if (TIMELINE_STATE && TIMELINE_STATE.markers) {
            TIMELINE_STATE.markers.forEach(marker => {
                if (marker.id === this.draggedMarkerId) return;
                if (typeof marker.frame === "number") targets.add(marker.frame);
            });
        }

        // 4. Bordas dos cortes (Início e Fim)
        if (STATE.activeTimelineCuts) {
            const ignoredSet = ignoredClipIds ? new Set(ignoredClipIds.map(String)) : null;
            STATE.activeTimelineCuts.forEach(cut => {
                if (cut.id === this.draggedClipId) return;
                if (ignoredSet && ignoredSet.has(String(cut.id))) return;
                if (typeof cut.timelineStartFrame === "number") {
                    targets.add(cut.timelineStartFrame);
                    const dur = (cut.outFrame - cut.inFrame) || 0;
                    if (dur > 0) {
                        targets.add(cut.timelineStartFrame + dur);
                    }
                }
            });
        }

        return Array.from(targets);
    }

    /**
     * Calcula se um frame pontual deve sofrer encaixe (snapping) em relação aos alvos da timeline.
     */
    snapFrame(targetFrame, tolerancePx = 8, ignoredClipIds = null) {
        if (!TIMELINE_STATE.snappingEnabled) return targetFrame;

        const zoom = TIMELINE_STATE.zoom || 0.5;
        const toleranceFrames = tolerancePx / zoom;
        const targets = this.getSnapTargets(ignoredClipIds);

        let bestSnap = targetFrame;
        let minDiff = toleranceFrames;

        for (const t of targets) {
            const diff = Math.abs(t - targetFrame);
            if (diff < minDiff) {
                minDiff = diff;
                bestSnap = t;
            }
        }

        return bestSnap;
    }

    /**
     * Calcula o encaixe magnético bidirecional de um clipe (Início/Cabeça e Fim/Cauda).
     * Retorna { snappedStart: number, snapGuideFrame: number | null }
     */
    snapClip(rawStart, durationFrames = 0, tolerancePx = 8, ignoredClipIds = null) {
        if (!TIMELINE_STATE.snappingEnabled) {
            return { snappedStart: rawStart, snapGuideFrame: null };
        }

        const zoom = TIMELINE_STATE.zoom || 0.5;
        const toleranceFrames = tolerancePx / zoom;
        const targets = this.getSnapTargets(ignoredClipIds);

        const testHead = rawStart;
        const testTail = rawStart + durationFrames;

        let bestStart = rawStart;
        let bestSnapGuide = null;
        let minDiff = toleranceFrames;

        for (const t of targets) {
            // 1. Testa a cabeça (início do clipe) contra o alvo t
            const headDiff = Math.abs(t - testHead);
            if (headDiff < minDiff) {
                minDiff = headDiff;
                bestStart = t;
                bestSnapGuide = t;
            }

            // 2. Testa a cauda (fim do clipe) contra o alvo t (se tiver duração)
            if (durationFrames > 0) {
                const tailDiff = Math.abs(t - testTail);
                if (tailDiff < minDiff) {
                    minDiff = tailDiff;
                    bestStart = t - durationFrames;
                    bestSnapGuide = t;
                }
            }
        }

        return {
            snappedStart: Math.max(0, Math.round(bestStart)),
            snapGuideFrame: bestSnapGuide
        };
    }

    /**
     * Calcula o melhor delta magnético para um grupo de clipes (T, Shift+T ou multi-seleção).
     * Avalia as cabeças e caudas de todos os clipes selecionados contra os alvos estáticos.
     * Retorna { deltaFrames: number, snapGuideFrame: number | null }
     */
    snapSelectionDelta(initialClipPositionsMap, rawDelta, tolerancePx = 8, ignoredClipIds = null) {
        if (!TIMELINE_STATE.snappingEnabled || !initialClipPositionsMap || initialClipPositionsMap.size === 0) {
            return { deltaFrames: rawDelta, snapGuideFrame: null };
        }

        const zoom = TIMELINE_STATE.zoom || 0.5;
        const toleranceFrames = tolerancePx / zoom;
        const targets = this.getSnapTargets(ignoredClipIds);

        let bestOffset = 0;
        let bestSnapGuide = null;
        let minDiff = toleranceFrames;

        for (const pos of initialClipPositionsMap.values()) {
            const startFrame = pos.startFrame || 0;
            const dur = pos.duration || ((pos.outFrame - pos.inFrame) || 0);

            const testHead = startFrame + rawDelta;
            const testTail = testHead + dur;

            for (const t of targets) {
                // Testa cabeça do clipe
                const headDiff = Math.abs(t - testHead);
                if (headDiff < minDiff) {
                    minDiff = headDiff;
                    bestOffset = t - testHead;
                    bestSnapGuide = t;
                }

                // Testa cauda do clipe
                if (dur > 0) {
                    const tailDiff = Math.abs(t - testTail);
                    if (tailDiff < minDiff) {
                        minDiff = tailDiff;
                        bestOffset = t - testTail;
                        bestSnapGuide = t;
                    }
                }
            }
        }

        return {
            deltaFrames: rawDelta + bestOffset,
            snapGuideFrame: bestSnapGuide
        };
    }

    /**
     * Retorna um marcador cujas coordenadas visíveis em tela (em pixels) estejam próximas do cursor X.
     */
    getMarkerAtX(mouseX, tolerancePx = 14, mouseY = null) {
        const zoom = TIMELINE_STATE.zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame;
        const markers = TIMELINE_STATE.getMarkersSorted();
        if (!markers || markers.length === 0) return null;

        const cuts = STATE.activeTimelineCuts || [];

        // Se mouseY for fornecido e estiver na área das pistas (ou se for buscar marcador de clipe)
        if (mouseY !== null && mouseY >= (this.renderer ? this.renderer.rulerHeight : 30)) {
            const laneObj = this.renderer ? this.renderer.getTrackAtY(mouseY) : null;
            for (const m of markers) {
                if (m.clipId) {
                    let cut = cuts.find(c => String(c.id) === String(m.clipId));
                    if (!cut) {
                        cut = cuts.find(c => m.frame >= c.timelineStartFrame && m.frame <= c.timelineStartFrame + (c.outFrame - c.inFrame));
                    }
                    if (cut && (!laneObj || cut.track === laneObj.id)) {
                        const markerX = (m.frame - scrollLeft) * zoom;
                        if (Math.abs(markerX - mouseX) <= tolerancePx) {
                            return m;
                        }
                    }
                }
            }
            return null;
        }

        // Se hover/clique foi na régua (y < rulerHeight): busca APENAS marcadores de régua (sem clipId)
        for (const m of markers) {
            if (!m.clipId) {
                const markerX = (m.frame - scrollLeft) * zoom;
                if (Math.abs(markerX - mouseX) <= tolerancePx) {
                    return m;
                }
            }
        }
        return null;
    }

    /**
     * Exibe o modal de edição de propriedades do marcador.
     */
    openMarkerEditModal(marker) {
        if (!marker) return;
        const doc = this.canvas ? this.canvas.ownerDocument : document;
        const modal = doc.getElementById("modal-edit-marker");
        if (!modal) return;

        modal.dataset.markerId = marker.id;
        modal.dataset.userChoice = "";
        modal.dataset.initialLabel = marker.label || "";
        modal.dataset.initialComment = marker.comment || "";
        const inputLabel = doc.getElementById("marker-edit-label");
        const inputComment = doc.getElementById("marker-edit-comment");
        const timecodeEl = doc.getElementById("marker-edit-timecode");
        const iconEl = doc.getElementById("marker-edit-icon");
        const colorSwatches = modal.querySelectorAll(".marker-color-swatch");
        const typeBtns = modal.querySelectorAll(".marker-type-btn");

        if (inputLabel) inputLabel.value = marker.label || "";
        if (inputComment) inputComment.value = marker.comment || "";
        if (timecodeEl) {
            timecodeEl.textContent = framesToTimecode(marker.frame, TIMELINE_STATE.fps);
        }

        const currentColor = marker.color || "#06b6d4";
        if (iconEl) iconEl.style.color = currentColor;
        colorSwatches.forEach(swatch => {
            if (swatch.dataset.color === currentColor) {
                swatch.classList.add("selected");
            } else {
                swatch.classList.remove("selected");
            }
        });

        const activeType = marker.clipId ? "clip" : "ruler";
        typeBtns.forEach(btn => {
            if (btn.dataset.type === activeType) {
                btn.classList.add("active");
                btn.style.background = "var(--accent)";
                btn.style.color = "#000";
                btn.style.fontWeight = "700";
            } else {
                btn.classList.remove("active");
                btn.style.background = "transparent";
                btn.style.color = "var(--text-secondary)";
                btn.style.fontWeight = "500";
            }
        });

        modal.style.display = "flex";
        if (inputLabel) {
            setTimeout(() => {
                inputLabel.focus();
                inputLabel.select();
            }, 20);
        }
    }

    /**
     * Exibe a tooltip flutuante estilizada sobre o marcador na régua de tempo.
     */
    showMarkerTooltip(marker, clientX, clientY) {
        if (!marker) return;
        const doc = this.canvas ? this.canvas.ownerDocument : document;
        const tooltip = doc.getElementById("timeline-marker-tooltip");
        if (!tooltip) return;

        const titleEl = tooltip.querySelector(".marker-tooltip-title");
        const commentEl = tooltip.querySelector(".marker-tooltip-comment");

        const color = marker.color || "#06b6d4";

        tooltip.style.borderColor = color;
        if (titleEl) {
            titleEl.style.color = color;
            titleEl.innerHTML = `<i class="fa-solid fa-bookmark" style="font-size: var(--fs-9);"></i> ${marker.label || 'Marcador'}`;
        }
        if (commentEl) {
            if (marker.comment && marker.comment.trim()) {
                commentEl.textContent = marker.comment.trim();
                commentEl.style.display = "block";
            } else {
                commentEl.style.display = "none";
            }
        }

        tooltip.style.display = "flex";
        this.isMarkerTooltipActive = true;

        const tooltipRect = tooltip.getBoundingClientRect();
        let top = clientY - tooltipRect.height - 8;
        let left = clientX - tooltipRect.width / 2;

        if (top < 8) top = clientY + 18;
        const margin = 8;
        const win = doc.defaultView || window;
        if (left < margin) left = margin;
        if (left + tooltipRect.width > win.innerWidth - margin) {
            left = win.innerWidth - tooltipRect.width - margin;
        }

        tooltip.style.top = `${top}px`;
        tooltip.style.left = `${left}px`;
    }

    /**
     * Oculta a tooltip do marcador.
     */
    hideMarkerTooltip() {
        const doc = this.canvas ? this.canvas.ownerDocument : document;
        const tooltip = doc.getElementById("timeline-marker-tooltip");
        if (tooltip) {
            tooltip.style.display = "none";
            this.isMarkerTooltipActive = false;
        }
    }

    /**
     * Abre o diálogo modal de Velocidade e Duração do Clipe (Task 13 — Ctrl+R).
     * @param {string} [clipId] - ID do clipe alvo (opcional).
     */
    openClipSpeedDialog(clipId = null) {
        let targetId = clipId || TIMELINE_STATE.selectedClipId;
        const cuts = STATE.activeTimelineCuts || [];
        let clip = cuts.find(c => c.id === targetId);

        if (!clip && typeof TIMELINE_STATE.playheadFrame === "number") {
            const curFrame = TIMELINE_STATE.playheadFrame;
            const underPlayhead = cuts.filter(c => {
                const s = c.timelineStartFrame || 0;
                const d = (c.outFrame || 0) - (c.inFrame || 0);
                return curFrame >= s && curFrame <= s + d;
            });
            clip = underPlayhead.find(c => TIMELINE_STATE.trackKindOf(c.track) === "video") || underPlayhead[0] || null;
            if (clip) targetId = clip.id;
        }

        if (!clip) {
            if (typeof window.showToast === "function") {
                window.showToast("Selecione um clipe ou posicione a agulha sobre ele para ajustar a velocidade" + (this.tecla("edit.clip_speed") ? ` (${this.tecla("edit.clip_speed")})` : ""), "warning");
            }
            return;
        }

        window.activeFocusedPlayer = "program";

        const doc = this.canvas ? this.canvas.ownerDocument : document;
        const modal = doc.getElementById("clip-speed-modal");
        if (!modal) return;

        const targetNameEl = doc.getElementById("clip-speed-target-name");
        const targetTrackEl = doc.getElementById("clip-speed-target-track");
        const speedInput = doc.getElementById("clip-speed-input");
        const speedSlider = doc.getElementById("clip-speed-slider");
        const durInput = doc.getElementById("clip-speed-duration-input");
        const btnLock = doc.getElementById("btn-clip-speed-lock");
        const chkReverse = doc.getElementById("chk-clip-speed-reverse");
        const chkRipple = doc.getElementById("chk-clip-speed-ripple");
        const chkPitch = doc.getElementById("chk-clip-speed-pitch");
        const radRipple = doc.getElementById("rad-clip-speed-ripple");
        const radCut = doc.getElementById("rad-clip-speed-cut");
        const btnClose = doc.getElementById("btn-close-clip-speed-modal");
        const btnCancel = doc.getElementById("btn-cancel-clip-speed");
        const btnConfirm = doc.getElementById("btn-confirm-clip-speed");

        // Permite arrastar o diálogo flutuante pela barra de título
        const headerEl = doc.getElementById("clip-speed-header") || modal.querySelector(".modal-header");
        if (headerEl && !headerEl.__dragBound) {
            headerEl.__dragBound = true;
            headerEl.style.cursor = "move";
            let isDragging = false;
            let startX = 0, startY = 0;
            let initialLeft = 0, initialTop = 0;

            headerEl.addEventListener("mousedown", (e) => {
                if (e.target.closest("button, input")) return;
                isDragging = true;
                startX = e.clientX;
                startY = e.clientY;
                const rect = modal.getBoundingClientRect();
                initialLeft = rect.left;
                initialTop = rect.top;

                const onMouseMove = (moveEvt) => {
                    if (!isDragging) return;
                    const deltaX = moveEvt.clientX - startX;
                    const deltaY = moveEvt.clientY - startY;
                    const winW = (typeof window !== "undefined" && window.innerWidth) ? window.innerWidth : 1200;
                    const winH = (typeof window !== "undefined" && window.innerHeight) ? window.innerHeight : 800;
                    const maxLeft = Math.max(10, winW - (modal.offsetWidth || 420) - 10);
                    const maxTop = Math.max(10, winH - (modal.offsetHeight || 300) - 10);
                    const newLeft = Math.max(10, Math.min(maxLeft, initialLeft + deltaX));
                    const newTop = Math.max(10, Math.min(maxTop, initialTop + deltaY));
                    modal.style.left = `${newLeft}px`;
                    modal.style.top = `${newTop}px`;
                    modal.style.right = "auto";
                    modal.style.bottom = "auto";
                };

                const onMouseUp = () => {
                    isDragging = false;
                    doc.removeEventListener("mousemove", onMouseMove);
                    doc.removeEventListener("mouseup", onMouseUp);
                };

                doc.addEventListener("mousemove", onMouseMove);
                doc.addEventListener("mouseup", onMouseUp);
            });
        }

        if (!modal.__focusBound) {
            modal.__focusBound = true;
            modal.addEventListener("mousedown", () => {
                window.activeFocusedPlayer = "program";
            });
        }

        // Intercepta Barra de Espaço diretamente no modal para que NUNCA ative inputs ou botões,
        // disparando sempre o Play/Pause da timeline (Program Player)
        if (!modal.__spaceCaptureBound) {
            modal.__spaceCaptureBound = true;
            modal.addEventListener("keydown", (e) => {
                if (e.code === "Space" || e.key === " " || e.keyCode === 32) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (doc.activeElement && typeof doc.activeElement.blur === "function") {
                        try { doc.activeElement.blur(); } catch (_) {}
                    }
                    window.activeFocusedPlayer = "program";
                    const canvas = doc.getElementById("timeline-canvas") || this.canvas;
                    if (canvas && typeof canvas.focus === "function") {
                        try { canvas.focus(); } catch (_) {}
                    }
                    if (window.player && window.player.programPlayer && typeof window.player.programPlayer.togglePlay === "function") {
                        window.player.programPlayer.togglePlay();
                    }
                }
            }, true); // useCapture = true para interceptar antes de qualquer controle filho
        }

        this._currentSpeedClipId = clip.id;

        if (!this._clipSpeedSelectionBound) {
            this._clipSpeedSelectionBound = true;
            STATE.on("timelineClipSelected", (selectedId) => {
                const spModal = doc.getElementById("clip-speed-modal");
                if (spModal && spModal.style.display !== "none" && selectedId) {
                    if (this._currentSpeedClipId === selectedId) return;
                    this.openClipSpeedDialog(selectedId);
                }
            });
        }

        const fps = TIMELINE_STATE.fps || 24;
        const oldDurFrames = Math.max(1, (clip.outFrame || 0) - (clip.inFrame || 0));
        const currentSpeed = (typeof clip.speed === "number" && clip.speed > 0) ? clip.speed : 1.0;
        const baseMediaFrames = clip.source_duration_frames || Math.max(1, Math.round(oldDurFrames * currentSpeed));

        let isLocked = true;
        let speedPct = Math.round(currentSpeed * 100);
        let durFrames = oldDurFrames;

        let clipDisplayName = clip.name || "";
        if (!clipDisplayName) {
            if (clip.type === "photo") {
                const p = (STATE.allPhotos || []).find(ph => String(ph.id) === String(clip.photo_id));
                clipDisplayName = p ? (p.title || p.filename) : `Foto ${clip.photo_id}`;
            } else {
                const v = (STATE.allVideos || []).find(vd => String(vd.id) === String(clip.video_id));
                clipDisplayName = v ? (v.title || v.filename) : `Vídeo ${clip.video_id}`;
            }
        }
        if (targetNameEl) targetNameEl.textContent = clipDisplayName;
        if (targetTrackEl) targetTrackEl.textContent = clip.track || "V1";

        let pendingNewStartFrame = clip.timelineStartFrame || 0;

        const updateUIFromSpeed = (val) => {
            speedPct = Math.max(1, Math.min(10000, Math.round(Number(val) || 100)));
            if (speedInput) speedInput.value = speedPct;
            if (speedSlider) speedSlider.value = Math.min(500, Math.max(10, speedPct));
            modal.querySelectorAll(".speed-preset-btn").forEach(b => {
                b.classList.toggle("active", Number(b.dataset.speed) === speedPct);
            });
            if (isLocked) {
                const sFactor = speedPct / 100;
                durFrames = Math.max(1, Math.round(baseMediaFrames / sFactor));
                if (durInput) durInput.value = framesToTimecode(durFrames, fps);
            }
        };

        const updateUIFromDuration = (newDurFramesVal) => {
            durFrames = Math.max(1, Math.round(newDurFramesVal));
            if (durInput) durInput.value = framesToTimecode(durFrames, fps);
            if (isLocked) {
                const sFactor = baseMediaFrames / durFrames;
                speedPct = Math.max(1, Math.min(10000, Math.round(sFactor * 100)));
                if (speedInput) speedInput.value = speedPct;
                if (speedSlider) speedSlider.value = Math.min(500, Math.max(10, speedPct));
                modal.querySelectorAll(".speed-preset-btn").forEach(b => {
                    b.classList.toggle("active", Number(b.dataset.speed) === speedPct);
                });
            }
        };

        let isGapFillActive = false;
        const clearGapFillActive = () => {
            isGapFillActive = false;
            const btnFillLeft = doc.getElementById("btn-clip-speed-fill-left");
            const btnFillBoth = doc.getElementById("btn-clip-speed-fill-both");
            const btnFillRight = doc.getElementById("btn-clip-speed-fill-right");
            const gapInfoEl = doc.getElementById("clip-speed-gap-info");
            if (btnFillLeft) btnFillLeft.classList.remove("active");
            if (btnFillBoth) btnFillBoth.classList.remove("active");
            if (btnFillRight) btnFillRight.classList.remove("active");
            if (gapInfoEl) gapInfoEl.textContent = "";
        };

        updateUIFromSpeed(speedPct);
        if (durInput) durInput.value = framesToTimecode(durFrames, fps);
        if (chkReverse) chkReverse.checked = Boolean(clip.reverse);
        if (chkPitch) chkPitch.checked = clip.pitch_correction !== false;

        // Comportamento na Timeline: Mantém a escolha do usuário (não força retorno a deslocar)
        const savedMode = TIMELINE_STATE._lastClipSpeedMode || "ripple";
        if (radCut && radRipple && chkRipple) {
            if (savedMode === "cut") {
                radCut.checked = true;
                radRipple.checked = false;
                chkRipple.checked = false;
            } else {
                radRipple.checked = true;
                radCut.checked = false;
                chkRipple.checked = true;
            }
            radRipple.onchange = () => {
                if (radRipple.checked) {
                    TIMELINE_STATE._lastClipSpeedMode = "ripple";
                    chkRipple.checked = true;
                }
            };
            radCut.onchange = () => {
                if (radCut.checked) {
                    TIMELINE_STATE._lastClipSpeedMode = "cut";
                    chkRipple.checked = false;
                }
            };
        }

        // Preenchimento de Espaço na Trilha (Fit to Gap)
        const btnFillLeft = doc.getElementById("btn-clip-speed-fill-left");
        const btnFillBoth = doc.getElementById("btn-clip-speed-fill-both");
        const btnFillRight = doc.getElementById("btn-clip-speed-fill-right");
        const gapInfoEl = doc.getElementById("clip-speed-gap-info");

        const allCuts = STATE.activeTimelineCuts || [];
        const trackCuts = allCuts
            .filter(c => c.track === clip.track && c.id !== clip.id)
            .sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));

        const clipStart = clip.timelineStartFrame || 0;
        const clipEnd = clipStart + oldDurFrames;

        // 1. Espaço à esquerda / para trás (clipe anterior ou início 0)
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

        // 2. Espaço à direita / para frente (próximo clipe ou teto da timeline)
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
            allCuts.forEach(c => {
                const s = c.timelineStartFrame || 0;
                const d = Math.max(1, (c.outFrame || 0) - (c.inFrame || 0));
                if (s + d > maxOverallEnd) maxOverallEnd = s + d;
            });
            if (maxOverallEnd > clipEnd) {
                nextStart = maxOverallEnd;
            }
        }
        const gapRight = (nextStart !== null) ? Math.max(0, nextStart - clipEnd) : 0;

        if (btnFillLeft) {
            btnFillLeft.disabled = (gapLeft <= 0);
            if (gapLeft > 0) {
                btnFillLeft.title = `Preencher ${gapLeft}f à esquerda (início move de ${clipStart} para ${prevEnd})`;
            }
            btnFillLeft.onclick = (e) => {
                e.preventDefault();
                if (gapLeft <= 0) return;
                clearGapFillActive();
                isGapFillActive = true;
                btnFillLeft.classList.add("active");
                pendingNewStartFrame = prevEnd;
                const newDur = clipEnd - prevEnd;
                updateUIFromDuration(newDur);
                if (gapInfoEl) gapInfoEl.textContent = `← +${gapLeft}f (${framesToTimecode(gapLeft, fps)})`;
            };
        }

        if (btnFillRight) {
            btnFillRight.disabled = (gapRight <= 0);
            if (gapRight > 0) {
                btnFillRight.title = `Preencher ${gapRight}f à direita (fim move de ${clipEnd} para ${nextStart})`;
            }
            btnFillRight.onclick = (e) => {
                e.preventDefault();
                if (gapRight <= 0) return;
                clearGapFillActive();
                isGapFillActive = true;
                btnFillRight.classList.add("active");
                pendingNewStartFrame = clipStart;
                const newDur = nextStart - clipStart;
                updateUIFromDuration(newDur);
                if (gapInfoEl) gapInfoEl.textContent = `→ +${gapRight}f (${framesToTimecode(gapRight, fps)})`;
            };
        }

        if (btnFillBoth) {
            btnFillBoth.disabled = !(gapLeft > 0 && gapRight > 0);
            if (gapLeft > 0 && gapRight > 0) {
                btnFillBoth.title = `Preencher ambos os lados (${gapLeft}f à esq + ${gapRight}f à dir = ${gapLeft + gapRight}f total)`;
            }
            btnFillBoth.onclick = (e) => {
                e.preventDefault();
                if (gapLeft <= 0 || gapRight <= 0) return;
                clearGapFillActive();
                isGapFillActive = true;
                btnFillBoth.classList.add("active");
                pendingNewStartFrame = prevEnd;
                const newDur = nextStart - prevEnd;
                updateUIFromDuration(newDur);
                if (gapInfoEl) gapInfoEl.textContent = `↔ +${gapLeft + gapRight}f (${framesToTimecode(gapLeft + gapRight, fps)})`;
            };
        }

        if (btnLock) {
            btnLock.classList.add("active");
            const lockIcon = btnLock.querySelector("i");
            if (lockIcon) lockIcon.className = "fa-solid fa-link";
            btnLock.onclick = (e) => {
                e.preventDefault();
                isLocked = !isLocked;
                btnLock.classList.toggle("active", isLocked);
                if (lockIcon) lockIcon.className = isLocked ? "fa-solid fa-link" : "fa-solid fa-link-slash";
            };
        }

        if (speedInput) {
            speedInput.oninput = () => {
                pendingNewStartFrame = clip.timelineStartFrame || 0;
                clearGapFillActive();
                updateUIFromSpeed(speedInput.value);
            };
            speedInput.onchange = () => {
                pendingNewStartFrame = clip.timelineStartFrame || 0;
                clearGapFillActive();
                updateUIFromSpeed(speedInput.value);
            };
            speedInput.onkeydown = (e) => {
                if (e.key === "Enter") {
                    speedInput.blur();
                    applySpeedChange();
                }
            };
        }

        // Slider Contínuo: suporte a Duplo Clique para voltar a 100%
        if (speedSlider) {
            speedSlider.oninput = () => {
                pendingNewStartFrame = clip.timelineStartFrame || 0;
                clearGapFillActive();
                updateUIFromSpeed(speedSlider.value);
            };
            speedSlider.onchange = () => {
                try { speedSlider.blur(); } catch (_) {}
                const canvas = doc.getElementById("timeline-canvas") || this.canvas;
                if (canvas && typeof canvas.focus === "function") {
                    try { canvas.focus(); } catch (_) {}
                }
            };
            speedSlider.ondblclick = (e) => {
                e.preventDefault();
                pendingNewStartFrame = clip.timelineStartFrame || 0;
                clearGapFillActive();
                speedSlider.value = 100;
                updateUIFromSpeed(100);
                try { speedSlider.blur(); } catch (_) {}
                const canvas = doc.getElementById("timeline-canvas") || this.canvas;
                if (canvas && typeof canvas.focus === "function") {
                    try { canvas.focus(); } catch (_) {}
                }
                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast("⚡ Velocidade resetada para 100%", "info");
                }
            };
        }

        if (durInput) {
            durInput.onchange = () => {
                pendingNewStartFrame = clip.timelineStartFrame || 0;
                clearGapFillActive();
                let framesVal = durFrames;
                const parseFn = (typeof parseTimecodeNavigation === "function")
                    ? parseTimecodeNavigation
                    : (typeof window !== "undefined" && typeof window.parseTimecodeNavigation === "function")
                        ? window.parseTimecodeNavigation
                        : null;
                if (parseFn) {
                    const parsed = parseFn(durInput.value, 0, fps, 360000);
                    if (parsed && parsed.valid && parsed.targetFrame > 0) {
                        framesVal = parsed.targetFrame;
                    }
                } else {
                    const parts = durInput.value.trim().split(/[:;]/);
                    if (parts.length === 4 && parts.every(p => /^\d+$/.test(p.trim()))) {
                        const [h, m, s, f] = parts.map(Number);
                        framesVal = (h * 3600 + m * 60 + s) * fps + f;
                    } else if (parts.length === 3 && parts.every(p => /^\d+$/.test(p.trim()))) {
                        const [m, s, f] = parts.map(Number);
                        framesVal = (m * 60 + s) * fps + f;
                    } else {
                        const num = parseInt(durInput.value, 10);
                        if (!isNaN(num) && num > 0) framesVal = num;
                    }
                }
                updateUIFromDuration(framesVal);
            };
            durInput.onkeydown = (e) => {
                if (e.key === "Enter") {
                    durInput.blur();
                    applySpeedChange();
                } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    pendingNewStartFrame = clip.timelineStartFrame || 0;
                    clearGapFillActive();
                    updateUIFromDuration(durFrames + (e.shiftKey ? 10 : 1));
                } else if (e.key === "ArrowDown") {
                    e.preventDefault();
                    pendingNewStartFrame = clip.timelineStartFrame || 0;
                    clearGapFillActive();
                    updateUIFromDuration(Math.max(1, durFrames - (e.shiftKey ? 10 : 1)));
                }
            };
        }

        modal.querySelectorAll(".speed-preset-btn").forEach(b => {
            b.onclick = (e) => {
                e.preventDefault();
                pendingNewStartFrame = clip.timelineStartFrame || 0;
                clearGapFillActive();
                const pSpeed = Number(b.dataset.speed);
                if (pSpeed > 0) updateUIFromSpeed(pSpeed);
                try { b.blur(); } catch (_) {}
                const canvas = doc.getElementById("timeline-canvas") || this.canvas;
                if (canvas && typeof canvas.focus === "function") {
                    try { canvas.focus(); } catch (_) {}
                }
            };
        });

        const closeDialog = () => {
            modal.style.display = "none";
            this._currentSpeedClipId = null;
            doc.removeEventListener("keydown", handleKeydown);
            window.activeFocusedPlayer = "program";
            const canvas = doc.getElementById("timeline-canvas") || this.canvas;
            if (canvas && typeof canvas.focus === "function") {
                try { canvas.focus(); } catch (_) {}
            }
        };

        const handleKeydown = (e) => {
            if (e.key === "Escape") {
                e.preventDefault();
                closeDialog();
            } else if (e.key === "Enter" && !e.target.matches("input, textarea")) {
                e.preventDefault();
                applySpeedChange();
            }
        };
        doc.addEventListener("keydown", handleKeydown);

        if (btnClose) btnClose.onclick = closeDialog;
        if (btnCancel) btnCancel.onclick = closeDialog;

        const applySpeedChange = () => {
            const finalSpeed = speedPct / 100;
            const finalReverse = chkReverse ? chkReverse.checked : false;
            const finalPitch = chkPitch ? chkPitch.checked : true;
            const finalMode = isGapFillActive ? "none" : ((radCut && radCut.checked) ? "cut" : "ripple");
            const finalRipple = (finalMode === "ripple");

            const res = TIMELINE_STATE.changeClipSpeed(clip.id, {
                speed: finalSpeed,
                durationFrames: durFrames,
                newTimelineStartFrame: pendingNewStartFrame,
                reverse: finalReverse,
                ripple: finalRipple,
                mode: finalMode,
                pitchCorrection: finalPitch
            });

            // Desfoca imediatamente qualquer input ou botão do modal para que a barra de espaço não ative nada nele
            if (speedInput) try { speedInput.blur(); } catch (_) {}
            if (durInput) try { durInput.blur(); } catch (_) {}
            if (btnConfirm) try { btnConfirm.blur(); } catch (_) {}
            if (doc.activeElement && doc.activeElement.closest("#clip-speed-modal")) {
                try { doc.activeElement.blur(); } catch (_) {}
            }
            window.activeFocusedPlayer = "program";
            const canvas = doc.getElementById("timeline-canvas") || this.canvas;
            if (canvas && typeof canvas.focus === "function") {
                try { canvas.focus(); } catch (_) {}
            }

            if (res) {
                // Atualiza a referência do corte ativo
                const updatedClip = STATE.activeTimelineCuts.find(c => c.id === clip.id);
                if (updatedClip) {
                    clip = updatedClip;
                }
                if (this.renderer && typeof this.renderer.requestRedraw === "function") {
                    this.renderer.requestRedraw();
                }
                if (typeof this.refreshClipInspector === "function") {
                    this.refreshClipInspector();
                }
                if (window.player && typeof window.player.syncVideoToPlayhead === "function") {
                    window.player.syncVideoToPlayhead();
                }
                if (typeof window.showToast === "function") {
                    const revText = finalReverse ? " (Reverso)" : "";
                    const modeText = finalMode === "cut" ? " [Manter Tamanho]" : (finalMode === "none" ? " [Preencher Espaço]" : " [Ripple]");
                    window.showToast(`⚡ Velocidade ajustada para ${speedPct}%${revText}${modeText}`, "success");
                }
            }
        };

        if (btnConfirm) btnConfirm.onclick = applySpeedChange;

        const wasHidden = (modal.style.display === "none" || !modal.style.display);
        modal.style.display = "block";
        window.activeFocusedPlayer = "program";
        if (wasHidden) {
            setTimeout(() => {
                if (speedInput && modal.style.display !== "none") {
                    speedInput.focus();
                    speedInput.select();
                }
            }, 50);
        }
    }

    // -- INSPETOR E AJUSTES DE CLIPE DE TIMELINE --

    /** Mostra os ajustes se houver um clipe selecionado; senão limpa. */
    refreshClipInspector() {
        const clip = STATE.activeTimelineCuts.find(c => c.id === TIMELINE_STATE.selectedClipId);
        if (clip) {
            this.showClipInspector(clip);
        } else {
            this.renderAdjustmentsPanel(null);
        }
        STATE.emit("timelineSelectionChanged", TIMELINE_STATE.selectedClipId);
    }

    showClipInspector(clip) {
        // Renderiza o painel de ajustes no Inspetor
        this.renderAdjustmentsPanel(clip);

        const inspectorPanel = getActiveElement("inspector-panel");
        const reopenInspector = document.getElementById("reopen-inspector");

        // Opção 2.B aprovada pelo usuário: Silencioso se Fechado.
        // Se o painel estiver colapsado (e na janela principal), sinaliza updates na linha restauradora sem forçar abertura
        if (inspectorPanel && inspectorPanel.classList.contains("collapsed")) {
            if (reopenInspector) {
                reopenInspector.classList.add("has-updates");
            }
        }
    }

    onInspectorPopoutReady(win) {
        if (!win || !win.document) return;
        this.initAdjustmentsToolbar(win.document);
        this.refreshClipInspector();
    }

    onInspectorPopoutRestored() {
        this.initAdjustmentsToolbar(document);
        this.refreshClipInspector();
    }

    _getSameMediaVideoCuts(clip, cuts = (STATE.activeTimelineCuts || [])) {
        if (!clip) return [];
        if (clip.photo_id !== undefined && clip.photo_id !== null) {
            return cuts.filter(c => String(c.photo_id) === String(clip.photo_id));
        }
        if (clip.video_id !== undefined && clip.video_id !== null) {
            return cuts.filter(c => String(c.video_id) === String(clip.video_id) && TIMELINE_STATE.trackKindOf(c.track) !== "audio");
        }
        return [clip];
    }

    _getSameMediaAudioCuts(clip, cuts = (STATE.activeTimelineCuts || [])) {
        if (!clip) return [];
        if (clip.video_id !== undefined && clip.video_id !== null) {
            return cuts.filter(c => String(c.video_id) === String(clip.video_id) && TIMELINE_STATE.trackKindOf(c.track) === "audio");
        }
        const isAudio = TIMELINE_STATE.trackKindOf(clip.track) === "audio";
        if (isAudio) return [clip];
        if (clip.link_id) {
            const partner = cuts.find(c => c.link_id === clip.link_id && TIMELINE_STATE.trackKindOf(c.track) === "audio");
            return partner ? [partner] : [];
        }
        return [];
    }

    _getSameMediaCutsByKind(clip, kind = "all", cuts = (STATE.activeTimelineCuts || [])) {
        if (kind === "video") return this._getSameMediaVideoCuts(clip, cuts);
        if (kind === "audio") return this._getSameMediaAudioCuts(clip, cuts);
        const vCuts = this._getSameMediaVideoCuts(clip, cuts);
        const aCuts = this._getSameMediaAudioCuts(clip, cuts);
        return Array.from(new Set([...vCuts, ...aCuts]));
    }

    propagateAdjustmentsToAllMediaCuts(clipId, section = null) {
        const cuts = [...STATE.activeTimelineCuts];
        const sourceClip = cuts.find(c => c.id === clipId);
        if (!sourceClip) return;

        const videoCuts = this._getSameMediaVideoCuts(sourceClip, cuts);
        const audioCuts = this._getSameMediaAudioCuts(sourceClip, cuts);
        const totalAffected = Math.max(videoCuts.length, audioCuts.length);

        if (videoCuts.length <= 1 && audioCuts.length <= 1) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Não há outros cortes desta mídia na timeline para propagar.", "info");
            }
            return;
        }

        TIMELINE_HISTORY.record(() => {
            const sEff = sourceClip.effects || [];
            const videoEffectTypes = ["transform", "crop", "color", "fit", "ken_burns", "crossfade"];
            const audioEffectTypes = ["volume", "audio_eq", "audio_dynamics", "audio_render", "crossfade"];

            // 1. Atualizar cortes de vídeo
            videoCuts.forEach(c => {
                if (c.id !== sourceClip.id) {
                    c.effects = c.effects ? c.effects.map(e => ({ ...e })) : [];
                    if (!section || section === "all") {
                        // Preserva efeitos de áudio existentes no clipe e substitui os de vídeo
                        const preservedAudio = c.effects.filter(e => e && !videoEffectTypes.includes(e.type));
                        const clonedVideo = sEff.filter(e => e && videoEffectTypes.includes(e.type)).map(e => ({ ...e }));
                        c.effects = [...preservedAudio, ...clonedVideo];
                    } else if (videoEffectTypes.includes(section === "fades" ? "crossfade" : section)) {
                        const targetType = section === "fades" ? "crossfade" : section;
                        c.effects = c.effects.filter(e => e && e.type !== targetType);
                        const sourceMatching = sEff.filter(e => e && e.type === targetType).map(e => ({ ...e }));
                        c.effects.push(...sourceMatching);
                    }
                }
            });

            // 2. Atualizar cortes de áudio (se houver)
            let sourceAudioEffects = [];
            const isAudioTrack = TIMELINE_STATE.trackKindOf(sourceClip.track) === "audio";
            if (isAudioTrack) {
                sourceAudioEffects = sEff.filter(e => e && audioEffectTypes.includes(e.type));
            } else if (sourceClip.link_id) {
                const partner = cuts.find(c => c.link_id === sourceClip.link_id && TIMELINE_STATE.trackKindOf(c.track) === "audio");
                if (partner && partner.effects) {
                    sourceAudioEffects = partner.effects.filter(e => e && audioEffectTypes.includes(e.type));
                }
            }

            if (sourceAudioEffects.length > 0 || section) {
                audioCuts.forEach(ac => {
                    ac.effects = ac.effects ? ac.effects.map(e => ({ ...e })) : [];
                    if (!section || section === "all") {
                        const preservedVideo = ac.effects.filter(e => e && !audioEffectTypes.includes(e.type));
                        const clonedAudio = sourceAudioEffects.map(e => ({ ...e }));
                        ac.effects = [...preservedVideo, ...clonedAudio];
                    } else if (audioEffectTypes.includes(section === "fades" ? "crossfade" : section)) {
                        const targetType = section === "fades" ? "crossfade" : section;
                        ac.effects = ac.effects.filter(e => e && e.type !== targetType);
                        const sourceMatching = sourceAudioEffects.filter(e => e && e.type === targetType).map(e => ({ ...e }));
                        ac.effects.push(...sourceMatching);
                    }
                    this._notificarPlayerAudioAoVivo(ac);
                });
            }

            STATE.activeTimelineCuts = cuts;
        });

        this.refreshClipInspector();
        if (this.renderer) this.renderer.requestRedraw();

        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            let mediaName = "mídia";
            if (sourceClip.type === "photo") {
                const p = STATE.allPhotos.find(ph => String(ph.id) === String(sourceClip.photo_id));
                mediaName = p ? (p.title || p.filename) : "foto";
            } else {
                const v = STATE.allVideos.find(vd => String(vd.id) === String(sourceClip.video_id));
                mediaName = v ? (v.title || v.filename) : "vídeo";
            }
            const secText = section ? ` (${section})` : "";
            window.showToast(`Ajustes${secText} propagados com sucesso para todos os ${totalAffected} cortes de "${mediaName}"!`, "success");
        }
    }

    _mutateClipEffects(clipId, fn, targetKind = "all") {
        TIMELINE_HISTORY.record(() => {
            const cuts = [...STATE.activeTimelineCuts];
            const refClip = cuts.find(c => c.id === clipId);
            if (!refClip) return;
            const targets = this.syncMediaCutsMode ? this._getSameMediaCutsByKind(refClip, targetKind, cuts) : [refClip];
            targets.forEach(clip => {
                clip.effects = clip.effects ? clip.effects.map(e => ({ ...e })) : [];
                fn(clip);
            });
            STATE.activeTimelineCuts = cuts; // dispara recomposição do Program + redraw
        });
        const selected = STATE.activeTimelineCuts.find(c => c.id === TIMELINE_STATE.selectedClipId);
        if (selected) {
            this.showClipInspector(selected);
        } else {
            const clip = STATE.activeTimelineCuts.find(c => c.id === clipId);
            if (clip) this.showClipInspector(clip);
        }
    }

    setClipFit(clipId, mode) {
        this._mutateClipEffects(clipId, (clip) => {
            clip.effects = clip.effects.filter(e => e.type !== "fit");
            clip.effects.push({ type: "fit", mode });
        }, "video");
    }

    setClipKenBurns(clipId, preset) {
        const presets = {
            none: null,
            zoomIn: { from: { scale: 1, x: 0, y: 0 }, to: { scale: 1.25, x: 0, y: 0 } },
            zoomOut: { from: { scale: 1.25, x: 0, y: 0 }, to: { scale: 1, x: 0, y: 0 } },
            panRight: { from: { scale: 1.18, x: 6, y: 0 }, to: { scale: 1.18, x: -6, y: 0 } },
            panLeft: { from: { scale: 1.18, x: -6, y: 0 }, to: { scale: 1.18, x: 6, y: 0 } }
        };
        this._mutateClipEffects(clipId, (clip) => {
            clip.effects = clip.effects.filter(e => e.type !== "ken_burns");
            const cfg = presets[preset];
            if (cfg) clip.effects.push({ type: "ken_burns", preset, easing: "easeInOut", ...cfg });
        }, "video");
    }

    setClipTransform(clipId, key, value) {
        this._mutateClipEffects(clipId, (clip) => {
            let tf = clip.effects.find(e => e.type === "transform");
            if (!tf) {
                tf = { type: "transform", scale: 1.0, x: 0, y: 0, rotation: 0, opacity: 1.0 };
                clip.effects.push(tf);
            }
            tf[key] = value;
        }, "video");
    }

    /**
     * Atualiza apenas os inputs/sliders de Transformação já renderizados no Inspetor
     * sem reconstruir innerHTML nem emitir timelineSelectionChanged (usado durante mousemove no overlay).
     */
    syncTransformInputsInPlace(tf) {
        if (!tf) return;
        const container = getActiveElement("adjustments-panel-content");
        if (!container) return;
        const roundVal = (v) => Math.round(Number(v) * 10) / 10;
        const propLabels = { x: "Posição X", y: "Posição Y", scale: "Escala", rotation: "Rotação", opacity: "Opacidade" };
        const values = {
            x: roundVal(tf.x !== undefined ? tf.x : 0),
            y: roundVal(tf.y !== undefined ? tf.y : 0),
            scale: roundVal((tf.scale !== undefined ? tf.scale : 1.0) * 100),
            rotation: roundVal(tf.rotation !== undefined ? tf.rotation : 0),
            opacity: roundVal((tf.opacity !== undefined ? tf.opacity : 1.0) * 100)
        };
        Object.entries(values).forEach(([prop, displayVal]) => {
            const slider = container.querySelector(`input[data-prop="${prop}"]`);
            if (!slider) return;
            slider.value = String(displayVal);
            const suffix = prop === "rotation" ? "°" : "%";
            const dispText = `${displayVal}${suffix}`;
            const disp = slider.nextElementSibling;
            if (disp && disp.classList.contains("value-disp")) {
                disp.textContent = dispText;
            }
            slider.setAttribute("data-tooltip", `${propLabels[prop] || prop}: ${dispText}`);
        });
    }

    setClipBlendMode(clipId, mode) {
        const blendMode = (mode || "normal").trim().toLowerCase();
        this._mutateClipEffects(clipId, (clip) => {
            clip.blend_mode = blendMode;
            clip.blendMode = blendMode;
            let tf = clip.effects.find(e => e.type === "transform");
            if (!tf) {
                tf = { type: "transform", scale: 1.0, x: 0, y: 0, rotation: 0, opacity: 1.0 };
                clip.effects.push(tf);
            }
            tf.blend_mode = blendMode;
            tf.blendMode = blendMode;
        }, "video");
    }

    setClipColor(clipId, key, value) {
        this._mutateClipEffects(clipId, (clip) => {
            let col = clip.effects.find(e => e.type === "color");
            if (!col) {
                col = { type: "color", brightness: 0, contrast: 0, saturation: 100, hue: 0, sepia: 0, grayscale: 0, blur: 0 };
                clip.effects.push(col);
            }
            col[key] = value;
        }, "video");
    }

    setClipCrop(clipId, key, value) {
        this._mutateClipEffects(clipId, (clip) => {
            let crop = clip.effects.find(e => e.type === "crop");
            if (!crop) {
                crop = { type: "crop", top: 0, right: 0, bottom: 0, left: 0 };
                clip.effects.push(crop);
            }
            crop[key] = clampCropPair(crop, key, value);
        }, "video");
    }

    setClipVolume(clipId, level) {
        const clampedLevel = Math.max(0, Math.min(NIVEL_MAXIMO_CLIPE, Number.isFinite(Number(level)) ? Number(level) : 1.0));
        this._mutateClipEffects(clipId, (clip) => {
            clip.effects = clip.effects.filter(e => e.type !== "volume");
            clip.effects.push({ type: "volume", level: clampedLevel });
            this._notificarPlayerAudioAoVivo(clip);
        }, "audio");
    }

    setClipFade(clipId, side, dur, curve = null, tension = null) {
        const clipRef = (STATE.activeTimelineCuts || []).find(c => c.id === clipId);
        const isAudio = clipRef && TIMELINE_STATE.trackKindOf(clipRef.track) === "audio";
        this._mutateClipEffects(clipId, (clip) => {
            const existing = clip.effects.find(e => e.type === "crossfade" && e.side === side);
            const chosenDur = dur !== null ? dur : (existing ? (existing.duration_s || 0.5) : 0.5);
            const chosenCurve = curve !== null ? curve : (existing ? (existing.curve || "linear") : "linear");
            const chosenTension = tension !== null ? tension : (existing ? (existing.tension || 0) : 0);
            const wasDisabled = existing ? existing.disabled : false;

            clip.effects = clip.effects.filter(e => !(e.type === "crossfade" && e.side === side));
            if (chosenDur > 0) {
                clip.effects.push({
                    type: "crossfade",
                    side,
                    duration_s: chosenDur,
                    curve: chosenCurve,
                    tension: chosenTension,
                    disabled: wasDisabled
                });
            }
        }, isAudio ? "audio" : "video");
    }

    setClipFadeCurve(clipId, side, curve, tension = null) {
        const clipRef = (STATE.activeTimelineCuts || []).find(c => c.id === clipId);
        const isAudio = clipRef && TIMELINE_STATE.trackKindOf(clipRef.track) === "audio";
        this._mutateClipEffects(clipId, (clip) => {
            const existing = clip.effects.find(e => e.type === "crossfade" && e.side === side);
            if (existing) {
                existing.curve = curve;
                if (tension !== null) existing.tension = tension;
            } else {
                clip.effects.push({
                    type: "crossfade",
                    side,
                    duration_s: 0.5,
                    curve: curve,
                    tension: tension !== null ? tension : 0,
                    disabled: false
                });
            }
        }, isAudio ? "audio" : "video");
    }

    // ── AJUSTES DE ÁUDIO AO VIVO (Etapa 2) — contratos E1/E2/E3 ──

    /** Defaults exatos do contrato E1. Objeto NOVO a cada chamada (nunca referência compartilhada). */
    _audioAoVivoDefaults(tipo) {
        if (tipo === "audio_dynamics") {
            return { type: "audio_dynamics", gate_db: -45, comp_ratio: 2.0, comp_thresh_db: -18, makeup_db: 0, disabled: false };
        }
        return { type: "audio_eq", hpf: 80, low: 0, mid: 0, high: 0, disabled: false };
    }

    /**
     * Puro: devolve um NOVO efeito do contrato E1 com `prop` ajustado a partir do controle,
     * preservando os demais campos do efeito existente. Clamp nos limites do E1 e passo
     * compatível com o slider (inteiros em Hz/dBFS; 0.5 em dB e na razão).
     */
    _construirEfeitoAudioAoVivo(base, tipo, prop, valor) {
        const efeito = Object.assign({}, this._audioAoVivoDefaults(tipo), (base && base.type === tipo) ? base : null);
        const limites = {
            hpf: [0, 300], low: [-12, 12], mid: [-12, 12], high: [-12, 12],
            gate_db: [-90, -20], comp_ratio: [1, 20], comp_thresh_db: [-60, 0], makeup_db: [-12, 12]
        }[prop];
        let v = Number(valor);
        if (!isFinite(v)) v = efeito[prop] !== undefined ? Number(efeito[prop]) : 0;
        if (limites) v = Math.max(limites[0], Math.min(limites[1], v));
        v = (prop === "hpf" || prop === "gate_db" || prop === "comp_thresh_db") ? Math.round(v) : Math.round(v * 2) / 2;
        efeito[prop] = v;
        return efeito;
    }

    /** Texto do value-disp/tooltipped do controle (mesmo papel dos "%"/"°"/"px" das seções antigas). */
    _formatarValorAudioAoVivo(prop, valor) {
        const v = Number(valor);
        if (!isFinite(v)) return "--";
        const dbComSinal = () => `${v > 0 ? "+" : ""}${Number(v.toFixed(1))} dB`;
        if (prop === "hpf") return v > 0 ? `${Math.round(v)} Hz` : "Desligado";
        if (prop === "gate_db") return v > -90 ? `${Math.round(v)} dBFS` : "Desligado";
        if (prop === "low" || prop === "mid" || prop === "high") return dbComSinal();
        if (prop === "comp_ratio") return `${Number(v).toFixed(1)}:1`;
        if (prop === "comp_thresh_db") return `${Math.round(v)} dBFS`;
        if (prop === "makeup_db") return dbComSinal();
        return String(valor);
    }

    /** Instância do ProgramPlayer quando a API E2 existe e o navegador suporta WebAudio; senão null. */
    _playerAudioAoVivo() {
        if (typeof window === "undefined") return null;
        const pp = (window.player && window.player.programPlayer) ? window.player.programPlayer : null;
        if (!pp || typeof pp.aplicarAudioAoVivo !== "function" || typeof pp.liberarAudioAoVivo !== "function") return null;
        if (typeof pp.audioAoVivoDisponivel !== "function" || pp.audioAoVivoDisponivel() !== true) return null;
        return pp;
    }

    /** Suporte do NAVEGADOR a AudioWorklet (exigência do gate; falha de carregamento é outra condição). */
    _suportaAudioWorklet() {
        if (typeof window === "undefined" || typeof AudioWorkletNode !== "function") return false;
        const AC = window.AudioContext || window.webkitAudioContext;
        // "audioWorklet" e um GETTER do prototype: ler AC.prototype.audioWorklet executa
        // o getter com this = prototype (que nao e um AudioContext) e lanca
        // "Illegal invocation". O operador `in` so pergunta se a propriedade existe.
        return !!(AC && AC.prototype && ("audioWorklet" in AC.prototype));
    }

    /**
     * Aplica/libera NA HORA no elemento da pista que está tocando (contrato E2).
     * Só fala com elementos que JÁ existem no pool do player — quem cria elemento é o
     * player no sync dele. Nunca lança: falha deixa o som no caminho normal até o
     * próximo sync do player (que reaplica sozinho).
     */
    _criarFaixaControlador() {
        if (typeof criarControladorFaixaTimeline !== "function") return null;
        return criarControladorFaixaTimeline({
            getCuts: () => STATE.activeTimelineCuts || [],
            getFps: () => TIMELINE_STATE.fps || 24,
            isTrackLocked: (trackId) => Boolean(TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(trackId)),
            trackKindOf: (trackId) => TIMELINE_STATE.trackKindOf ? TIMELINE_STATE.trackKindOf(trackId) : "video",
            getActiveTool: () => TIMELINE_STATE.activeTool || "select",
            getSelectedClipId: () => TIMELINE_STATE.selectedClipId ?? null,
            isSnapEnabled: () => Boolean(TIMELINE_STATE.snappingEnabled),
            snapFrame: (rawFrame, tol, ignored) => this.snapFrame(rawFrame, tol, ignored),
            setActiveSnapFrame: (f) => { if (this.renderer) this.renderer.activeSnapFrame = f; },
            getClipGeom: (cut) => {
                if (!cut || !this.renderer || typeof this.renderer.getLane !== "function") return null;
                const lane = this.renderer.getLane(cut.track);
                if (!lane) return null;
                const zoom = TIMELINE_STATE.zoom || 1;
                const scrollLeft = TIMELINE_STATE.scrollLeftFrame || 0;
                const startX = ((cut.timelineStartFrame || 0) - scrollLeft) * zoom;
                const width = ((cut.outFrame || 0) - (cut.inFrame || 0)) * zoom;
                return { startX, clipY: lane.top, width, clipHeight: lane.height };
            },
            history: TIMELINE_HISTORY,
            onUpdate: () => {
                const pp = this._playerAudioAoVivo();
                if (pp && typeof pp.syncAudioTracks === "function") {
                    try { pp.syncAudioTracks(STATE.activeTimelineCuts || [], TIMELINE_STATE.playheadFrame || 0); } catch (_) {}
                }
                if (this.renderer) this.renderer.requestRedraw();
            },
        });
    }

    async _lerDetalheErroHttp(resp) {
        let detalhe = `HTTP ${resp.status}`;
        try {
            if (typeof resp.json === "function") {
                const corpoErro = await resp.json();
                if (corpoErro && (corpoErro.detail || corpoErro.erro)) {
                    detalhe = String(corpoErro.detail || corpoErro.erro);
                }
            }
        } catch (_) {}
        return detalhe;
    }

    _ehTrilhaOuMusicaAudio(cut, trackObj) {
        const vidId = cut ? (cut.parent_video_id || cut.video_id) : null;
        const videos = Array.isArray(STATE.allVideos) ? STATE.allVideos : [];
        const video = vidId !== null && vidId !== undefined
            ? videos.find(v => String(v.id) === String(vidId))
            : null;
        const textos = [
            trackObj && trackObj.name,
            video && video.category,
            cut && cut.name,
            video && video.title,
            video && video.filename,
        ].filter(Boolean).join(" ");
        if (/\b(trilha|m[uú]sica|soundtrack|bgm|sfx|efeito)\b/i.test(textos)) {
            return true;
        }
        return Boolean(
            video && video.natureza === "audio" &&
            /\b(trilha|m[uú]sica|ambiente|pulso)\b/i.test(String(video.title || video.filename || ""))
        );
    }

    _resolverAudioDoClipe(clip) {
        if (!clip) return null;
        if (TIMELINE_STATE.trackKindOf(clip.track) === "audio") return clip;
        if (clip.link_id) {
            const partner = (STATE.activeTimelineCuts || []).find(
                c => c && c.id !== clip.id && c.link_id === clip.link_id && TIMELINE_STATE.trackKindOf(c.track) === "audio"
            );
            if (partner) return partner;
        }
        return null;
    }

    _resolverClipesVozDucking(alvo, explicitVoiceClips = null) {
        if (!alvo) return { clips: [], origem: "nenhum", trackIds: [] };
        const cutsAtual = STATE.activeTimelineCuts || [];
        const trackMap = new Map((TIMELINE_STATE.tracks || []).map(t => [t.id, t]));

        if (Array.isArray(explicitVoiceClips) && explicitVoiceClips.length > 0) {
            const validos = explicitVoiceClips.filter(c =>
                c && c.id !== alvo.id && c.track !== alvo.track &&
                TIMELINE_STATE.trackKindOf(c.track) === "audio" &&
                !c.disabled && !c.reverse
            );
            return {
                clips: validos,
                origem: "selecao",
                trackIds: Array.from(new Set(validos.map(c => c.track))),
            };
        }

        const candidatos = cutsAtual.filter(c => {
            if (!c || c.id === alvo.id || c.track === alvo.track) return false;
            if (TIMELINE_STATE.trackKindOf(c.track) !== "audio") return false;
            if (c.disabled || c.reverse) return false;
            const tr = trackMap.get(c.track);
            if (tr && tr.muted) return false;
            return true;
        });

        // 1. Prioridade absoluta: pistas explicitamente marcadas como "voice"
        const explicitasVoz = candidatos.filter(c => {
            const tr = trackMap.get(c.track);
            return tr && (tr.audioRole || tr.audio_role) === "voice";
        });
        if (explicitasVoz.length > 0) {
            return {
                clips: explicitasVoz,
                origem: "pista_voz",
                trackIds: Array.from(new Set(explicitasVoz.map(c => c.track))),
            };
        }

        // 2. Fallback inteligente: exclui pistas marcadas music/sfx e heuristicas de trilha
        const somenteVoz = candidatos.filter(c => {
            const tr = trackMap.get(c.track);
            const papel = tr && (tr.audioRole || tr.audio_role);
            if (papel === "music" || papel === "sfx") return false;
            return !this._ehTrilhaOuMusicaAudio(c, tr);
        });
        if (somenteVoz.length > 0) {
            return {
                clips: somenteVoz,
                origem: "auto",
                trackIds: Array.from(new Set(somenteVoz.map(c => c.track))),
            };
        }

        return {
            clips: candidatos,
            origem: "fallback",
            trackIds: Array.from(new Set(candidatos.map(c => c.track))),
        };
    }

    _resolverParDuckingDaSelecao(clickedClip) {
        const clickedAudio = this._resolverAudioDoClipe(clickedClip);
        if (!clickedAudio) return null;

        const cutsAtual = STATE.activeTimelineCuts || [];
        const selIds = TIMELINE_STATE.selectedClipIds instanceof Set
            ? Array.from(TIMELINE_STATE.selectedClipIds)
            : [];
        const includesClicked = clickedClip && (
            selIds.includes(clickedClip.id) || selIds.includes(clickedAudio.id)
        );

        if (selIds.length > 1 && includesClicked) {
            const audioMap = new Map();
            for (const sid of selIds) {
                const raw = cutsAtual.find(c => c && c.id === sid);
                const au = this._resolverAudioDoClipe(raw);
                if (au && !au.disabled && !au.reverse) {
                    audioMap.set(au.id, au);
                }
            }
            const selecionadosAudio = Array.from(audioMap.values());
            const tracksDistintas = Array.from(new Set(selecionadosAudio.map(c => c.track)));

            if (tracksDistintas.length >= 2) {
                const trackMap = new Map((TIMELINE_STATE.tracks || []).map(t => [t.id, t]));
                const roleOf = (c) => {
                    const tr = trackMap.get(c.track);
                    return tr ? (tr.audioRole || tr.audio_role || null) : null;
                };

                const musicRoleClips = selecionadosAudio.filter(c => roleOf(c) === "music");
                const voiceRoleClips = selecionadosAudio.filter(c => roleOf(c) === "voice");

                let targets = [];
                let voices = [];

                if (musicRoleClips.length > 0 && musicRoleClips.length < selecionadosAudio.length) {
                    targets = musicRoleClips;
                    voices = selecionadosAudio.filter(c => roleOf(c) !== "music");
                } else if (voiceRoleClips.length > 0 && voiceRoleClips.length < selecionadosAudio.length) {
                    voices = voiceRoleClips;
                    targets = selecionadosAudio.filter(c => roleOf(c) !== "voice");
                } else {
                    const heurMusic = selecionadosAudio.filter(c => this._ehTrilhaOuMusicaAudio(c, trackMap.get(c.track)));
                    if (heurMusic.length > 0 && heurMusic.length < selecionadosAudio.length) {
                        targets = heurMusic;
                        voices = selecionadosAudio.filter(c => !heurMusic.includes(c));
                    } else {
                        // Ambíguo: trata a pista do clipe clicado como alvo e as outras selecionadas como voz
                        targets = selecionadosAudio.filter(c => c.track === clickedAudio.track);
                        voices = selecionadosAudio.filter(c => c.track !== clickedAudio.track);
                    }
                }

                if (targets.length > 0 && voices.length > 0) {
                    return { mode: "selection", targets, voices };
                }
            }
        }

        return {
            mode: "single",
            target: clickedAudio,
            voiceInfo: this._resolverClipesVozDucking(clickedAudio),
        };
    }

    async _aplicarDuckingAudio(clipId, targetAudioId, explicitVoiceClips = null) {
        const cutsAtual = STATE.activeTimelineCuts || [];
        const alvo = cutsAtual.find(c => c.id === targetAudioId);
        if (!alvo) return false;

        const fps = TIMELINE_STATE.fps || 24;
        const startFrame = alvo.timelineStartFrame !== undefined ? alvo.timelineStartFrame : Math.round((alvo.timeline_start || 0) * fps);
        const durFrames = Math.max(1, (alvo.outFrame || 0) - (alvo.inFrame || 0));
        const clipStartS = startFrame / fps;
        const clipDurS = durFrames / fps;

        const { clips: voiceClips, trackIds: voiceTrackIds } = this._resolverClipesVozDucking(alvo, explicitVoiceClips);
        if (voiceClips.length === 0) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast("Nenhum clipe de voz em outra pista de áudio ativa para gerar ducking.", "warning");
            }
            return false;
        }

        const buscar = this._fetchAudioAutoDuble || fetch;
        let data = null;
        try {
            const resp = await this._fetchPostJsonAutenticado(buscar, "/api/audio/ducking", {
                alvo: {
                    id: alvo.id,
                    timeline_start: clipStartS,
                    duracao_s: clipDurS,
                },
                alvo_inicio_s: clipStartS,
                alvo_duracao_s: clipDurS,
                vozes: voiceClips.map(vc => {
                    const vStartF = vc.timelineStartFrame !== undefined ? vc.timelineStartFrame : Math.round((vc.timeline_start || 0) * fps);
                    return {
                        id: String(vc.id),
                        video_id: Number(vc.parent_video_id || vc.video_id),
                        timeline_start: vStartF / fps,
                        in_s: vc.in !== undefined ? vc.in : ((vc.inFrame || 0) / fps),
                        out_s: vc.out !== undefined ? vc.out : ((vc.outFrame || 0) / fps),
                        speed: (typeof vc.speed === "number" && vc.speed > 0) ? vc.speed : 1.0,
                        reverse: Boolean(vc.reverse),
                    };
                }),
            });
            if (!resp.ok) {
                throw new Error(await this._lerDetalheErroHttp(resp));
            }
            data = await resp.json();
        } catch (err) {
            const msg = (err && err.message) ? err.message : String(err || "erro desconhecido");
            console.error("[timeline] falha ao gerar ducking:", msg);
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast(`Falha ao gerar ducking: ${msg}`, "warning");
            }
            return false;
        }

        const pontosBrutos = (data && (data.pontos || data.points || (data.keyframes && data.keyframes.volume))) || [];
        if (!Array.isArray(pontosBrutos) || (data && data.ok === false)) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast((data && (data.erro || data.detail)) || "Resposta inválida da rota de ducking.", "warning");
            }
            return false;
        }

        const pontos = normalizar(pontosBrutos);
        const fontesSnapshot = resumoFontesDucking(voiceClips, fps);

        const metaResp = (data && (data.keyframes_meta || data.meta)) || {};
        TIMELINE_HISTORY.record(() => {
            const cuts = [...(STATE.activeTimelineCuts || [])];
            const tc = cuts.find(c => c.id === targetAudioId);
            if (!tc) return;
            tc.keyframes = tc.keyframes ? { ...tc.keyframes } : {};
            tc.keyframes.volume = pontos;
            tc.keyframes_meta = tc.keyframes_meta ? { ...tc.keyframes_meta } : {};
            tc.keyframes_meta.volume = {
                ...metaResp,
                origem: "ducking",
                fontes: Array.isArray(metaResp.fontes) ? metaResp.fontes : voiceClips.map(v => v.id),
                fontes_snapshot: fontesSnapshot,
            };
            STATE.activeTimelineCuts = cuts;
        });

        const pp = this._playerAudioAoVivo();
        if (pp && typeof pp.syncAudioTracks === "function") {
            try { pp.syncAudioTracks(STATE.activeTimelineCuts || [], TIMELINE_STATE.playheadFrame || 0); } catch (_) {}
        }
        STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
        this.refreshClipInspector();
        if (this.renderer) this.renderer.requestRedraw();
        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            const fontesTxt = voiceTrackIds && voiceTrackIds.length > 0 ? voiceTrackIds.join(", ") : "outras pistas";
            window.showToast(`Auto-ducking em ${alvo.track} sob a voz de ${fontesTxt}`, "info");
        }
        return true;
    }

    async _aplicarNiveladorAudio(clipId, targetAudioId) {
        const cutsAtual = STATE.activeTimelineCuts || [];
        const alvo = cutsAtual.find(c => c.id === targetAudioId);
        if (!alvo) return false;

        const fps = TIMELINE_STATE.fps || 24;
        const startFrame = alvo.timelineStartFrame !== undefined ? alvo.timelineStartFrame : Math.round((alvo.timeline_start || 0) * fps);
        const durFrames = Math.max(1, (alvo.outFrame || 0) - (alvo.inFrame || 0));

        const clipSpeed = (typeof alvo.speed === "number" && Number.isFinite(alvo.speed) && alvo.speed > 0) ? alvo.speed : 1.0;
        const clipReverse = Boolean(alvo.reverse);

        const buscar = this._fetchAudioAutoDuble || fetch;
        let data = null;
        try {
            const resp = await this._fetchPostJsonAutenticado(buscar, "/api/audio/nivelador", {
                video_id: Number(alvo.parent_video_id || alvo.video_id),
                in_s: alvo.in !== undefined ? alvo.in : ((alvo.inFrame || 0) / fps),
                out_s: alvo.out !== undefined ? alvo.out : ((alvo.outFrame || 0) / fps),
                modo: "baixar",
                speed: clipSpeed,
                reverse: clipReverse,
            });
            if (!resp.ok) {
                throw new Error(await this._lerDetalheErroHttp(resp));
            }
            data = await resp.json();
        } catch (err) {
            const msg = (err && err.message) ? err.message : String(err || "erro desconhecido");
            console.error("[timeline] falha ao gerar nivelador:", msg);
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast(`Falha ao calcular nivelador: ${msg}`, "warning");
            }
            return false;
        }

        const pontosBrutos = (data && (data.pontos || data.points || (data.keyframes && data.keyframes.volume_nivelador))) || [];
        if (!Array.isArray(pontosBrutos) || (data && data.ok === false)) {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast((data && (data.erro || data.detail)) || "Resposta inválida da rota de nivelador.", "warning");
            }
            return false;
        }

        const pontos = normalizar(pontosBrutos);

        const metaResp = (data && (data.keyframes_meta || data.meta)) || {};
        TIMELINE_HISTORY.record(() => {
            const cuts = [...(STATE.activeTimelineCuts || [])];
            const tc = cuts.find(c => c.id === targetAudioId);
            if (!tc) return;
            tc.keyframes = tc.keyframes ? { ...tc.keyframes } : {};
            tc.keyframes.volume_nivelador = pontos;
            tc.keyframes_meta = tc.keyframes_meta ? { ...tc.keyframes_meta } : {};
            tc.keyframes_meta.volume_nivelador = {
                ...metaResp,
                origem: "nivelador",
                modo: (metaResp.params && metaResp.params.modo) || metaResp.modo || "baixar",
            };
            STATE.activeTimelineCuts = cuts;
        });

        const pp = this._playerAudioAoVivo();
        if (pp && typeof pp.syncAudioTracks === "function") {
            try { pp.syncAudioTracks(STATE.activeTimelineCuts || [], TIMELINE_STATE.playheadFrame || 0); } catch (_) {}
        }
        STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
        this.refreshClipInspector();
        if (this.renderer) this.renderer.requestRedraw();
        return true;
    }

    _limparFaixaAudio(targetAudioId, canal) {
        TIMELINE_HISTORY.record(() => {
            const cuts = [...(STATE.activeTimelineCuts || [])];
            const tc = cuts.find(c => c.id === targetAudioId);
            if (!tc) return;
            if (tc.keyframes) {
                tc.keyframes = { ...tc.keyframes };
                delete tc.keyframes[canal];
            }
            if (tc.keyframes_meta) {
                tc.keyframes_meta = { ...tc.keyframes_meta };
                delete tc.keyframes_meta[canal];
            }
            STATE.activeTimelineCuts = cuts;
        });
        const pp = this._playerAudioAoVivo();
        if (pp && typeof pp.syncAudioTracks === "function") {
            try { pp.syncAudioTracks(STATE.activeTimelineCuts || [], TIMELINE_STATE.playheadFrame || 0); } catch (_) {}
        }
        STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
        this.refreshClipInspector();
        if (this.renderer) this.renderer.requestRedraw();
    }

    _notificarPlayerAudioAoVivo(clipAlvo) {
        const pp = this._playerAudioAoVivo();
        if (!pp || !clipAlvo || !clipAlvo.track) return false;
        const el = (pp.audioPool && pp.audioPool[clipAlvo.track]) || null;
        if (!el) return false;
        // A pista está tocando OUTRO clipe: o ajuste deste não pode vazar para ele.
        const noAr = el.dataset && el.dataset.activeClipId;
        if (noAr && noAr !== String(clipAlvo.id)) return false;
        const efeitos = Array.isArray(clipAlvo.effects) ? clipAlvo.effects : [];
        const temAtivo = reforcoDoClipe(efeitos) > 1
            || efeitos.some(e => e && (e.type === "audio_eq" || e.type === "audio_dynamics") && e.disabled !== true);
        try {
            if (temAtivo) pp.aplicarAudioAoVivo(el, efeitos);
            else pp.liberarAudioAoVivo(el);
        } catch (err) {
            console.error("[timeline] falha ao aplicar áudio ao vivo no player:", err);
            return false;
        }
        return true;
    }

    setClipAudioEq(clipId, prop, valor) {
        this._mutateClipEffects(clipId, (clip) => {
            const i = clip.effects.findIndex(e => e.type === "audio_eq");
            const novo = this._construirEfeitoAudioAoVivo(i >= 0 ? clip.effects[i] : null, "audio_eq", prop, valor);
            if (i >= 0) clip.effects[i] = novo; else clip.effects.push(novo);
            this._notificarPlayerAudioAoVivo(clip);
        }, "audio");
    }

    setClipAudioDynamics(clipId, prop, valor) {
        this._mutateClipEffects(clipId, (clip) => {
            const i = clip.effects.findIndex(e => e.type === "audio_dynamics");
            const novo = this._construirEfeitoAudioAoVivo(i >= 0 ? clip.effects[i] : null, "audio_dynamics", prop, valor);
            if (i >= 0) clip.effects[i] = novo; else clip.effects.push(novo);
            this._notificarPlayerAudioAoVivo(clip);
        }, "audio");
    }

    // ==================== ABA DE AJUSTES RETRÁTIL, REORDENÁVEL & BUSCA SEMÂNTICA ====================

    _getAdjustmentsDoc() {
        const container = getActiveElement("adjustments-panel-content");
        if (container && container.ownerDocument) {
            return container.ownerDocument;
        }
        return (this.canvas && this.canvas.ownerDocument) || document;
    }

    _normalizeSearchText(str) {
        return String(str || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
    }

    _getAdjustmentAccordionStates() {
        try {
            const stored = localStorage.getItem("capiau_adj_accordion_states");
            if (stored) return JSON.parse(stored);
        } catch (e) {}
        return {
            sequence_settings: true,
            transform: true,
            crop: false,
            ken_burns: true,
            color: true,
            fades: true,
            volume: true,
            audio_eq: true,
            audio_dynamics: false,
            audio_diag: false,
            audio_render: false,
            audio_render_resultado: true,
        };
    }

    _setAdjustmentAccordionState(sectionId, isOpen) {
        try {
            const states = this._getAdjustmentAccordionStates();
            states[sectionId] = !!isOpen;
            localStorage.setItem("capiau_adj_accordion_states", JSON.stringify(states));
        } catch (e) {}
    }

    _setAllAdjustmentAccordionStates(isOpen) {
        try {
            const states = this._getAdjustmentAccordionStates();
            for (const k of Object.keys(states)) {
                states[k] = !!isOpen;
            }
            localStorage.setItem("capiau_adj_accordion_states", JSON.stringify(states));
        } catch (e) {}
    }

    _defaultAdjustmentOrder(mediaType) {
        if (mediaType === "adjustment") {
            return ["color", "transform", "crop"];
        } else if (mediaType === "text") {
            return ["text_style", "transform", "fades"];
        } else if (mediaType === "photo") {
            return ["transform", "crop", "ken_burns", "color", "fades"];
        } else if (mediaType === "audio") {
            return ["volume", "fades", "audio_eq", "audio_dynamics", "audio_diag", "audio_render", "audio_render_resultado"];
        } else if (mediaType === "video") {
            return ["transform", "crop", "color", "fades", "volume", "audio_eq", "audio_dynamics", "audio_diag", "audio_render", "audio_render_resultado"];
        }
        return ["sequence_settings"];
    }

    _getAdjustmentSectionOrder(mediaType) {
        const defaults = this._defaultAdjustmentOrder(mediaType);
        try {
            const key = `capiau_adj_order_${mediaType}`;
            const stored = localStorage.getItem(key);
            if (stored) {
                const parsed = JSON.parse(stored);
                if (Array.isArray(parsed) && parsed.length > 0) {
                    const merged = parsed.filter(id => defaults.includes(id));
                    defaults.forEach(id => {
                        if (!merged.includes(id)) merged.push(id);
                    });
                    return merged;
                }
            }
        } catch (e) {}
        return defaults;
    }

    _setAdjustmentSectionOrder(mediaType, orderArray) {
        try {
            const key = `capiau_adj_order_${mediaType}`;
            localStorage.setItem(key, JSON.stringify(orderArray));
        } catch (e) {}
    }

    _resetAdjustmentSectionOrder(mediaType) {
        try {
            const key = `capiau_adj_order_${mediaType}`;
            localStorage.removeItem(key);
        } catch (e) {}
    }

    _isSectionModified(clip, sectionId) {
        if (!clip) return false;
        const effects = clip.effects || [];
        const isAudioTrack = TIMELINE_STATE.trackKindOf(clip.track) === "audio";
        let partnerAudioClip = null;
        if (!isAudioTrack && clip.type === "video" && clip.link_id) {
            partnerAudioClip = STATE.activeTimelineCuts.find(c => c.link_id === clip.link_id && TIMELINE_STATE.trackKindOf(c.track) === "audio");
        }
        const audioTarget = isAudioTrack ? clip : partnerAudioClip;
        const audioEffects = audioTarget ? (audioTarget.effects || []) : [];

        switch (sectionId) {
            case "transform": {
                const tf = effects.find(e => e.type === "transform");
                const bm = clip.blend_mode || clip.blendMode || (tf && (tf.blend_mode || tf.blendMode));
                if (bm && bm !== "normal") return true;
                if (!tf) return false;
                return (tf.x !== undefined && tf.x !== 0) ||
                       (tf.y !== undefined && tf.y !== 0) ||
                       (tf.scale !== undefined && tf.scale !== 1.0) ||
                       (tf.rotation !== undefined && tf.rotation !== 0) ||
                       (tf.opacity !== undefined && tf.opacity !== 1.0) ||
                       tf.disabled === true;
            }
            case "crop": {
                const crop = effects.find(e => e.type === "crop");
                if (!crop) return false;
                return (crop.left !== undefined && crop.left > 0) ||
                       (crop.right !== undefined && crop.right > 0) ||
                       (crop.top !== undefined && crop.top > 0) ||
                       (crop.bottom !== undefined && crop.bottom > 0) ||
                       crop.disabled === true;
            }
            case "color": {
                const col = effects.find(e => e.type === "color");
                if (!col) return false;
                return (col.brightness !== undefined && col.brightness !== 0) ||
                       (col.contrast !== undefined && col.contrast !== 0) ||
                       (col.saturation !== undefined && col.saturation !== 100) ||
                       (col.hue !== undefined && col.hue !== 0) ||
                       (col.sepia !== undefined && col.sepia > 0) ||
                       (col.grayscale !== undefined && col.grayscale > 0) ||
                       (col.blur !== undefined && col.blur > 0) ||
                       col.disabled === true;
            }
            case "ken_burns": {
                const kb = effects.find(e => e.type === "ken_burns");
                return kb && kb.preset && kb.preset !== "none";
            }
            case "fades": {
                const fi = effects.find(e => e.type === "crossfade" && e.side === "in");
                const fo = effects.find(e => e.type === "crossfade" && e.side === "out");
                return (fi && fi.duration_s > 0) || (fo && fo.duration_s > 0);
            }
            case "volume": {
                const vol = audioEffects.find(e => e.type === "volume");
                const hasVolKf = !!(audioTarget && audioTarget.keyframes && Array.isArray(audioTarget.keyframes.volume) && audioTarget.keyframes.volume.length > 0);
                const hasNivKf = !!(audioTarget && audioTarget.keyframes && Array.isArray(audioTarget.keyframes.volume_nivelador) && audioTarget.keyframes.volume_nivelador.length > 0);
                if (hasVolKf || hasNivKf) return true;
                if (!vol) return false;
                const v = vol.level !== undefined ? vol.level : (vol.gain !== undefined ? vol.gain : 1.0);
                return (v !== 1.0) || vol.disabled === true;
            }
            case "audio_eq": {
                const eq = audioEffects.find(e => e.type === "audio_eq");
                if (!eq) return false;
                return (eq.hpf !== undefined && eq.hpf > 0) ||
                       (eq.low !== undefined && eq.low !== 0) ||
                       (eq.mid !== undefined && eq.mid !== 0) ||
                       (eq.high !== undefined && eq.high !== 0) ||
                       eq.disabled === true;
            }
            case "audio_dynamics": {
                const dyn = audioEffects.find(e => e.type === "audio_dynamics");
                if (!dyn) return false;
                return (dyn.gate_db !== undefined && dyn.gate_db !== -90) ||
                       (dyn.comp_ratio !== undefined && dyn.comp_ratio !== 1.0) ||
                       (dyn.comp_thresh_db !== undefined && dyn.comp_thresh_db !== 0) ||
                       (dyn.makeup_db !== undefined && dyn.makeup_db !== 0) ||
                       dyn.disabled === true;
            }
            case "audio_render":
            case "audio_render_resultado": {
                const ar = audioEffects.find(e => e.type === "audio_render");
                return ar && ar.status === "ready";
            }
            default:
                return false;
        }
    }

    /** Na busca, bloco do Tratamento sem linha encontrada some junto com o título.
     *  "Gerar" fica de fora: tem os botões, que não são linhas de ajuste. */
    _mostrarBlocosTratamento(section, visivel) {
        ["passos", "motor"].forEach(nome => {
            const bloco = section.querySelector(`[data-ar-grupo="${nome}"]`);
            if (bloco) bloco.style.display = visivel(bloco) ? "" : "none";
        });
    }

    _filterAdjustmentsBySearch(query) {
        const container = getActiveElement("adjustments-panel-content");
        if (!container) return;
        const doc = container.ownerDocument || document;

        const cleanQuery = this._normalizeSearchText(query);
        const states = this._getAdjustmentAccordionStates();
        const activeCat = this.activeAdjustmentCategory || "all";

        const categorySections = {
            video: ["transform", "crop", "ken_burns", "sequence_settings"],
            audio: ["volume", "audio_eq", "audio_dynamics", "audio_diag", "audio_render", "audio_render_resultado"],
            color: ["color"],
            fades: ["fades"],
            text: ["text_style", "transform", "fades"]
        };

        const map = {
            transform: {
                keywords: ["transformacao", "geometria", "posicao", "tamanho", "escala", "rotacao", "opacidade", "movimento", "transform", "pos", "angulo", "redimensionar"],
                controls: {
                    x: ["posicao x", "horizontal", "esquerda", "direita", "mover lado", "pan", "deslocar", "eixo x", "largura"],
                    y: ["posicao y", "vertical", "cima", "baixo", "subir", "descer", "tilt", "eixo y", "altura"],
                    scale: ["escala", "zoom", "aproximar", "afastar", "tamanho", "crescer", "diminuir", "ampliar", "scale", "resize", "redimensionar", "grande", "pequeno"],
                    rotation: ["rotacao", "girar", "rodar", "angulo", "inclinacao", "torto", "desentortar", "virar", "rotate", "graus"],
                    opacity: ["opacidade", "transparencia", "alpha", "invisivel", "sumir", "fantasma", "translucido", "opacity", "desaparecer"]
                }
            },
            crop: {
                keywords: ["recorte", "crop", "cortar borda", "letterbox", "faixa preta", "enquadramento", "margem", "tirar borda", "corte", "borda"],
                controls: {
                    left: ["esquerda", "left", "cortar esquerda", "lateral esquerda"],
                    right: ["direita", "right", "cortar direita", "lateral direita"],
                    top: ["topo", "top", "cima", "cortar cima", "cabeca"],
                    bottom: ["base", "bottom", "baixo", "cortar baixo", "rodape"]
                }
            },
            ken_burns: {
                keywords: ["movimento", "ken burns", "animacao foto", "pan", "zoom foto", "animar imagem", "slide foto", "zoom in", "zoom out", "dinamica foto", "deslizar"],
                controls: {
                    kb_preset: ["preset", "zoom in", "zoom out", "pan direita", "pan esquerda", "animacao", "movimento"]
                }
            },
            color: {
                keywords: ["cor", "cores", "color", "grading", "correcao de cor", "filtros", "imagem", "visual", "tonalidade", "look", "ajuste visual"],
                controls: {
                    brightness: ["brilho", "clarear", "escurecer", "luz", "iluminacao", "exposicao", "brightness", "exposure", "claro", "escuro", "sol", "iluminar"],
                    contrast: ["contraste", "punch", "vivido", "contrast", "diferenca tons", "sombra", "profundidade", "dinamica"],
                    saturation: ["saturacao", "cor", "cores vivas", "dessaturar", "vibratilidade", "saturation", "cinza", "colorido", "vibrante", "cor forte"],
                    hue: ["matiz", "tom", "trocar cor", "hue", "color shift", "temperatura", "coloracao", "pigmento"],
                    sepia: ["sepia", "vintage", "antigo", "envelhecido", "retro", "amarelado", "nostalgia", "foto velha"],
                    grayscale: ["cinzas", "preto e branco", "pb", "p&b", "monocromatico", "grayscale", "sem cor", "black and white", "noir"],
                    blur: ["desfoque", "blur", "borrar", "desfocado", "suavizar", "bokeh", "foco", "embacado", "esconder", "censurar"]
                }
            },
            fades: {
                keywords: ["transicao", "transicoes", "fade", "fades", "dissolver", "corte suave", "fusao", "fade in", "fade out", "curva fade", "suavizar", "abertura", "fechamento"],
                controls: {
                    fadein: ["fade in", "fade de entrada", "inicio", "clarear entrada", "suavizar entrada", "aparecer", "abertura", "entrada"],
                    fadeout: ["fade out", "fade de saida", "final", "escurecer final", "suavizar final", "sumir", "fechamento", "apagar", "saida"]
                }
            },
            volume: {
                keywords: ["volume", "som", "audio", "ganho", "altura som", "mudo", "aumentar volume", "diminuir volume", "decibeis", "db", "level", "potencia som", "ouvir"],
                controls: {
                    vol_level: ["volume", "som", "ganho", "decibeis", "db", "mudo", "mute", "aumentar", "diminuir", "loudness", "nivel"]
                }
            },
            audio_eq: {
                keywords: ["equalizador", "equalizacao", "eq", "timbre", "frequencia", "graves", "medios", "agudos", "hpf", "filtro", "voz", "tom", "som abafado"],
                controls: {
                    hpf: ["corte de graves", "hpf", "high pass", "filtro passa alta", "vento", "limpar vento", "rumble", "microfone bateu", "baque", "subgrave", "estalo"],
                    low: ["graves", "grave", "baixo", "peso", "corpo", "bass", "low", "boom", "batida"],
                    mid: ["medios", "medio", "voz", "presenca", "clareza fala", "mid", "mids", "nasal", "corpo voz", "entrevistado", "fala"],
                    high: ["agudos", "agudo", "ar", "brilho som", "sibilancia", "treble", "high", "abafado", "clarear som", "sopro", "definicao"]
                }
            },
            audio_dynamics: {
                keywords: ["dinamica", "gate", "compressor", "antirruido", "chiado", "ruido", "limpar audio", "limiar", "threshold", "razao", "ratio", "makeup", "ganho", "respiracao", "fundo"],
                controls: {
                    gate_db: ["gate", "antirruido", "ruido de fundo", "chiado", "respiracao", "silenciar pausas", "noise gate", "silencio", "vazamento", "limpar ruido"],
                    comp_ratio: ["razao", "ratio", "compressao", "compressor", "nivelar som", "controlar picos"],
                    comp_thresh_db: ["limiar", "threshold", "ponto de atuacao", "compressor"],
                    makeup_db: ["ganho", "makeup", "compensacao", "volume pos", "aumentar compressor"]
                }
            },
            audio_diag: {
                keywords: ["diagnostico", "analise audio", "medicao", "loudness", "lufs", "pico", "pico real", "true peak", "clipping", "estouro", "distorcao", "ruido", "lra", "ebur128", "astats", "avaliar som"],
                controls: {
                    diag_run: ["analisar", "medir", "verificar", "escanear", "teste de audio", "estourou", "onde estourou"]
                }
            },
            audio_render: {
                keywords: ["tratamento", "render audio", "auphonic", "ia", "resgate", "resgate estourado", "reparo clipping", "nivelar fala", "speechnorm", "loudnorm", "normalizar", "nuvem", "wav tratado", "restauracao", "limpeza pesada"],
                controls: {
                    ar_preset: ["preset", "resgate estourado", "so entrega", "ambiencia", "previa rapida", "ia", "voz limpa"],
                    ar_reparo: ["clipping", "reparo", "declip", "declick", "estalos", "distorcao digital"],
                    ar_fala: ["nivelar fala", "speechnorm", "locutor", "entrevista", "volume uniforme"],
                    ar_loudnorm: ["loudness", "lufs", "normalizacao", "-16 lufs", "-14 lufs", "broadcast", "padrao streaming"],
                    ar_motor: ["motor", "local", "auphonic", "nuvem", "daw"]
                }
            },
            audio_render_resultado: {
                keywords: ["resultado", "comparativo", "antes depois", "ab", "original", "tratado", "wav", "descartar", "caminho arquivo"],
                controls: {
                    ar_ab: ["comparar", "ab", "original", "tratado", "ouvir diferenca"]
                }
            },
            sequence_settings: {
                keywords: ["sequencia", "projeto", "resolucao", "fps", "frames", "quadros", "proporcao", "aspect ratio", "formato", "16:9", "9:16", "reels", "tiktok", "youtube", "4k", "full hd", "widescreen", "vertical", "quadrado", "dimensoes"],
                controls: {
                    seq_preset: ["formato", "preset", "horizontal", "vertical", "4k", "reels", "tiktok", "shorts", "stories", "instagram", "16:9", "9:16", "1:1"],
                    seq_dims: ["resolucao", "largura", "altura", "1920x1080", "1080x1920", "3840x2160", "dimensoes", "pixels", "tamanho video"],
                    seq_fps: ["fps", "taxa de quadros", "quadros por segundo", "framerate", "24 fps", "30 fps", "60 fps", "velocidade"]
                }
            }
        };

        let noResultsEl = doc.getElementById("adjustments-no-results");
        if (cleanQuery === "") {
            if (noResultsEl && typeof noResultsEl.remove === "function") noResultsEl.remove();
            else if (noResultsEl && noResultsEl.parentNode) noResultsEl.parentNode.removeChild(noResultsEl);
            container.querySelectorAll(".adjustments-section").forEach(section => {
                const sectionId = section.dataset.sectionId;
                const matchesCategory = (activeCat === "all") || (categorySections[activeCat] && categorySections[activeCat].includes(sectionId));
                if (!matchesCategory) {
                    section.style.display = "none";
                    return;
                }
                section.style.display = "";
                const isOpen = states[sectionId] !== false;
                const body = section.querySelector(".adjustments-section-body");
                if (body) body.style.display = isOpen ? "" : "none";
                const chev = section.querySelector(".adj-collapse-chevron");
                if (chev) {
                    if (isOpen) chev.classList.add("open");
                    else chev.classList.remove("open");
                }
                section.querySelectorAll(".adjustments-row").forEach(row => {
                    row.style.display = row.dataset.foraDeContexto === "1" ? "none" : "";
                    row.classList.remove("adj-search-match");
                });
                this._mostrarBlocosTratamento(section, () => true);
            });
            return;
        }

        let totalMatchedSections = 0;
        container.querySelectorAll(".adjustments-section").forEach(section => {
            const sectionId = section.dataset.sectionId;
            const matchesCategory = (activeCat === "all") || (categorySections[activeCat] && categorySections[activeCat].includes(sectionId));
            if (!matchesCategory) {
                section.style.display = "none";
                return;
            }

            const entry = map[sectionId];
            if (!entry) {
                section.style.display = "";
                return;
            }

            const sectionKeywords = entry.keywords || [];
            const sectionMatches = sectionKeywords.some(kw => {
                const nKw = this._normalizeSearchText(kw);
                return nKw.includes(cleanQuery) || cleanQuery.includes(nKw);
            });

            let matchedRowsCount = 0;
            const rows = section.querySelectorAll(".adjustments-row");
            rows.forEach(row => {
                if (row.dataset.foraDeContexto === "1") {
                    row.style.display = "none";
                    row.classList.remove("adj-search-match");
                    return;
                }
                const ctrlId = row.dataset.controlId || row.id || "";
                const rowLabel = row.querySelector("label") ? row.querySelector("label").textContent : "";
                const nRowLabel = this._normalizeSearchText(rowLabel);

                let rowMatches = sectionMatches;
                if (!rowMatches && nRowLabel.includes(cleanQuery)) {
                    rowMatches = true;
                }

                if (!rowMatches && entry.controls && entry.controls[ctrlId]) {
                    const ctrlKeywords = entry.controls[ctrlId];
                    rowMatches = ctrlKeywords.some(kw => {
                        const nKw = this._normalizeSearchText(kw);
                        return nKw.includes(cleanQuery) || cleanQuery.includes(nKw);
                    });
                }

                if (rowMatches) {
                    row.style.display = "";
                    row.classList.add("adj-search-match");
                    matchedRowsCount++;
                } else {
                    row.style.display = "none";
                    row.classList.remove("adj-search-match");
                }
            });

            this._mostrarBlocosTratamento(section, bloco => !!bloco.querySelector(".adj-search-match"));

            if (sectionMatches || matchedRowsCount > 0 || (rows.length === 0 && sectionMatches)) {
                section.style.display = "";
                const body = section.querySelector(".adjustments-section-body");
                if (body) body.style.display = "";
                const chev = section.querySelector(".adj-collapse-chevron");
                if (chev) chev.classList.add("open");
                totalMatchedSections++;
            } else {
                section.style.display = "none";
            }
        });

        if (totalMatchedSections === 0) {
            if (!noResultsEl) {
                noResultsEl = doc.createElement("div");
                noResultsEl.id = "adjustments-no-results";
                container.appendChild(noResultsEl);
            }
            noResultsEl.innerHTML = `
                <i class="fa-solid fa-magnifying-glass"></i>
                <span>Nenhuma ferramenta encontrada para "<strong>${this._audioDiagEsc(query)}</strong>"</span>
                <span style="font-size: var(--fs-10); opacity: 0.7;">Tente buscar por função como <em>clarear, chiado, cortar borda, zoom, girar, lufs</em></span>
            `;
            noResultsEl.style.display = "flex";
        } else {
            if (noResultsEl) noResultsEl.remove();
        }
    }

    _bindAdjustmentAccordionToggles(container) {
        container.querySelectorAll(".adjustments-section-header[data-section-toggle]").forEach(header => {
            header.onclick = (e) => {
                const sectionId = header.dataset.sectionToggle;
                const section = header.closest(".adjustments-section");
                if (!section) return;
                const body = section.querySelector(".adjustments-section-body");
                const chevron = header.querySelector(".adj-collapse-chevron");
                if (!body) return;

                const isCurrentlyOpen = body.style.display !== "none";
                const willBeOpen = !isCurrentlyOpen;

                body.style.display = willBeOpen ? "" : "none";
                if (chevron) {
                    if (willBeOpen) chevron.classList.add("open");
                    else chevron.classList.remove("open");
                }
                this._setAdjustmentAccordionState(sectionId, willBeOpen);
            };
        });
    }

    _bindAdjustmentsDragAndDrop(container, clip) {
        const isAudioTrack = clip && TIMELINE_STATE.trackKindOf(clip.track) === "audio";
        const isPhoto = clip && clip.type === "photo";
        const mediaType = !clip ? "sequence" : (isPhoto ? "photo" : (isAudioTrack ? "audio" : "video"));
        
        const sections = container.querySelectorAll(".adjustments-section[data-section-id]");
        let draggedSectionId = null;

        const clearAllDraggable = () => {
            sections.forEach(s => {
                if (!s.classList.contains("dragging")) {
                    s.removeAttribute("draggable");
                }
            });
        };

        sections.forEach(section => {
            const handle = section.querySelector(".adj-drag-handle");
            if (handle) {
                handle.onmousedown = () => {
                    section.setAttribute("draggable", "true");
                    const doc = section.ownerDocument || document;
                    const onWinMouseUp = () => {
                        clearAllDraggable();
                        doc.removeEventListener("mouseup", onWinMouseUp);
                    };
                    doc.addEventListener("mouseup", onWinMouseUp);
                };
            }

            section.ondragstart = (e) => {
                if (!section.hasAttribute("draggable")) {
                    e.preventDefault();
                    return false;
                }
                draggedSectionId = section.dataset.sectionId;
                section.classList.add("dragging");
                if (e.dataTransfer) {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", draggedSectionId);
                }
            };

            section.ondragend = () => {
                clearAllDraggable();
                section.removeAttribute("draggable");
                section.classList.remove("dragging");
                sections.forEach(s => {
                    s.removeAttribute("draggable");
                    s.classList.remove("drop-target-above", "drop-target-below");
                });
            };

            section.ondragover = (e) => {
                e.preventDefault();
                if (!draggedSectionId || draggedSectionId === section.dataset.sectionId) return;
                if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                
                const rect = section.getBoundingClientRect();
                const midpoint = rect.top + rect.height / 2;
                if (e.clientY < midpoint) {
                    section.classList.add("drop-target-above");
                    section.classList.remove("drop-target-below");
                } else {
                    section.classList.add("drop-target-below");
                    section.classList.remove("drop-target-above");
                }
            };

            section.ondragleave = () => {
                section.classList.remove("drop-target-above", "drop-target-below");
            };

            section.ondrop = (e) => {
                e.preventDefault();
                const sourceId = (e.dataTransfer && e.dataTransfer.getData("text/plain")) || draggedSectionId;
                const targetId = section.dataset.sectionId;
                section.classList.remove("drop-target-above", "drop-target-below");

                if (!sourceId || !targetId || sourceId === targetId) return;

                const rect = section.getBoundingClientRect();
                const insertBefore = e.clientY < (rect.top + rect.height / 2);

                const currentOrder = this._getAdjustmentSectionOrder(mediaType);
                const sourceIndex = currentOrder.indexOf(sourceId);
                if (sourceIndex < 0) return;

                currentOrder.splice(sourceIndex, 1);
                const targetIndex = currentOrder.indexOf(targetId);
                if (targetIndex < 0) {
                    currentOrder.push(sourceId);
                } else if (insertBefore) {
                    currentOrder.splice(targetIndex, 0, sourceId);
                } else {
                    currentOrder.splice(targetIndex + 1, 0, sourceId);
                }

                this._setAdjustmentSectionOrder(mediaType, currentOrder);
                this.renderAdjustmentsPanel(clip);
            };
        });
    }

    expandAllAdjustmentsSections() {
        const container = getActiveElement("adjustments-panel-content");
        if (!container) return;

        this._setAllAdjustmentAccordionStates(true);
        container.querySelectorAll(".adjustments-section").forEach(section => {
            const body = section.querySelector(".adjustments-section-body");
            const chevron = section.querySelector(".adj-collapse-chevron");
            if (body) body.style.display = "";
            if (chevron) chevron.classList.add("open");
        });
    }

    collapseAllAdjustmentsSections() {
        const container = getActiveElement("adjustments-panel-content");
        if (!container) return;

        this._setAllAdjustmentAccordionStates(false);
        container.querySelectorAll(".adjustments-section").forEach(section => {
            const body = section.querySelector(".adjustments-section-body");
            const chevron = section.querySelector(".adj-collapse-chevron");
            if (body) body.style.display = "none";
            if (chevron) chevron.classList.remove("open");
        });
    }

    resetAllClipAdjustments(clipId) {
        const clip = STATE.activeTimelineCuts.find(c => c.id === clipId);
        if (!clip) return;

        TIMELINE_HISTORY.begin();

        const isAudio = TIMELINE_STATE.trackKindOf(clip.track) === "audio";
        let targetClipId = clipId;
        let partnerClipId = null;
        if (!isAudio && clip.type === "video" && clip.link_id) {
            const partner = STATE.activeTimelineCuts.find(c => c.link_id === clip.link_id && TIMELINE_STATE.trackKindOf(c.track) === "audio");
            if (partner) partnerClipId = partner.id;
        }

        const cuts = [...STATE.activeTimelineCuts];

        if (this.syncMediaCutsMode) {
            const allMatching = this._getSameMediaCutsByKind(clip, "all", cuts);
            allMatching.forEach(c => {
                c.effects = [];
                if (TIMELINE_STATE.trackKindOf(c.track) === "audio") {
                    this._notificarPlayerAudioAoVivo(c);
                }
            });
        } else {
            const targetClip = cuts.find(c => c.id === targetClipId);
            if (targetClip) {
                targetClip.effects = [];
            }
            if (partnerClipId) {
                const partnerClip = cuts.find(c => c.id === partnerClipId);
                if (partnerClip) {
                    partnerClip.effects = [];
                }
            }
            if (partnerClipId) {
                const partnerClip = cuts.find(c => c.id === partnerClipId);
                if (partnerClip) this._notificarPlayerAudioAoVivo(partnerClip);
            } else if (isAudio && targetClip) {
                this._notificarPlayerAudioAoVivo(targetClip);
            }
        }

        STATE.activeTimelineCuts = cuts;

        TIMELINE_HISTORY.commit();
        const updatedTarget = cuts.find(c => c.id === targetClipId) || clip;
        this.renderAdjustmentsPanel(updatedTarget);
        if (this.renderer) this.renderer.requestRedraw();
        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            const totalCount = this.syncMediaCutsMode ? this._getSameMediaVideoCuts(clip, cuts).length : 1;
            const msg = (this.syncMediaCutsMode && totalCount > 1)
                ? `Todos os ajustes dos ${totalCount} cortes foram restaurados para o padrão.`
                : "Todos os ajustes do clipe foram restaurados para o padrão.";
            window.showToast(msg, "info");
        }
    }

    initToolsToolbar() {
        const doc = (this.canvas && this.canvas.ownerDocument) || document;
        const toolButtons = {
            "select": doc.getElementById("btn-tool-select"),
            "marquee": doc.getElementById("btn-tool-marquee"),
            "track-forward": doc.getElementById("btn-tool-track-forward"),
            "track-backward": doc.getElementById("btn-tool-track-backward"),
            "blade": doc.getElementById("btn-tool-blade"),
            "slip": doc.getElementById("btn-tool-slip"),
            "slide": doc.getElementById("btn-tool-slide"),
            "rolling": doc.getElementById("btn-tool-rolling"),
            "rate-stretch": doc.getElementById("btn-tool-rate-stretch"),
            "hand": doc.getElementById("btn-tool-hand"),
            "zoom": doc.getElementById("btn-tool-zoom")
        };

        const updateButtons = (tool) => {
            const current = tool || TIMELINE_STATE.activeTool || "select";
            for (const [tKey, btn] of Object.entries(toolButtons)) {
                if (btn) btn.classList.toggle("active", current === tKey);
            }
        };

        const refocusTimeline = (btn) => {
            if (btn) {
                try { btn.blur(); } catch (_) {}
            }
            if (this.canvas && typeof this.canvas.focus === "function") {
                try { this.canvas.focus(); } catch (_) {}
            }
        };

        const bindToolClick = (btn, toolName, cursorStyle) => {
            if (btn && !btn.__capiauToolBound) {
                btn.__capiauToolBound = true;
                btn.onclick = () => {
                    TIMELINE_STATE.setTool(toolName);
                    if (this.canvas && cursorStyle) this.canvas.style.cursor = cursorStyle;
                    if (this.renderer) this.renderer.requestRedraw();
                    refocusTimeline(btn);
                };
            }
        };

        bindToolClick(toolButtons["select"], "select", "default");
        bindToolClick(toolButtons["marquee"], "marquee", "crosshair");

        const btnFollow = doc.getElementById("btn-selection-follows-playhead");
        const updateFollowButton = () => {
            if (btnFollow) {
                const active = !!TIMELINE_STATE.selectionFollowsPlayhead;
                btnFollow.classList.toggle("active", active);
                btnFollow.setAttribute("data-tooltip", this.comTecla(active
                    ? "Seleção Acompanha a Agulha: ATIVADA"
                    : "Seleção Acompanha a Agulha: DESATIVADA", "timeline.toggle_selection_follows_playhead"));
            }
        };
        this.updateFollowButton = updateFollowButton;
        updateFollowButton();
        if (btnFollow && !btnFollow.__capiauBound) {
            btnFollow.__capiauBound = true;
            btnFollow.onclick = () => {
                const enabled = TIMELINE_STATE.toggleSelectionFollowsPlayhead();
                updateFollowButton();
                if (typeof window.showToast === "function") {
                    window.showToast(enabled ? "Seleção Acompanha a Agulha: Ativada" : "Seleção Acompanha a Agulha: Desativada", "info");
                }
                if (this.renderer) this.renderer.requestRedraw();
                this.refreshClipInspector();
                refocusTimeline(btnFollow);
            };
        }
        STATE.on("timelineSelectionFollowsPlayheadChanged", () => updateFollowButton());

        // Dicas com a tecla do perfil ativo: montam agora e refazem a cada troca de perfil ou de atalho.
        this.atualizarDicasDeAtalho(doc);
        if (!this.__dicasDeAtalhoLigadas) {
            this.__dicasDeAtalhoLigadas = true;
            STATE.on("keymapChanged", () => {
                this.atualizarDicasDeAtalho();
                if (this.updateFollowButton) this.updateFollowButton();
                if (this.updateFollowPlayheadButton) this.updateFollowPlayheadButton();
            });
        }

        const btnFollowPlayhead = doc.getElementById("btn-timeline-follow-playhead");
        const updateFollowPlayheadButton = () => {
            if (btnFollowPlayhead) {
                const active = !!TIMELINE_STATE.followPlayhead;
                btnFollowPlayhead.classList.toggle("active", active);
                btnFollowPlayhead.setAttribute("data-tooltip", this.comTecla(active
                    ? "Timeline Segue a Agulha: ATIVADA"
                    : "Timeline Segue a Agulha: DESATIVADA", "timeline.toggle_follow_playhead"));
            }
        };
        this.updateFollowPlayheadButton = updateFollowPlayheadButton;
        updateFollowPlayheadButton();
        if (btnFollowPlayhead && !btnFollowPlayhead.__capiauBound) {
            btnFollowPlayhead.__capiauBound = true;
            btnFollowPlayhead.onclick = () => {
                const enabled = TIMELINE_STATE.toggleFollowPlayhead();
                updateFollowPlayheadButton();
                if (typeof window.showToast === "function") {
                    window.showToast(enabled ? "Timeline Segue a Agulha: Ativada" : "Timeline Segue a Agulha: Desativada", "info");
                }
                refocusTimeline(btnFollowPlayhead);
            };
        }
        STATE.on("timelineFollowPlayheadChanged", () => updateFollowPlayheadButton());
        if (toolButtons["blade"] && !toolButtons["blade"].__capiauToolBound) {
            toolButtons["blade"].__capiauToolBound = true;
            toolButtons["blade"].onclick = () => {
                TIMELINE_STATE.setTool("blade");
                if (this.canvas) this.canvas.style.cursor = this.getBladeCursor(false);
                if (this.renderer) this.renderer.requestRedraw();
                refocusTimeline(toolButtons["blade"]);
            };
        }
        if (toolButtons["slip"] && !toolButtons["slip"].__capiauToolBound) {
            toolButtons["slip"].__capiauToolBound = true;
            toolButtons["slip"].onclick = () => {
                TIMELINE_STATE.setTool("slip");
                if (this.canvas) this.canvas.style.cursor = this.getSlipCursor();
                if (this.renderer) this.renderer.requestRedraw();
                refocusTimeline(toolButtons["slip"]);
            };
        }
        if (toolButtons["slide"] && !toolButtons["slide"].__capiauToolBound) {
            toolButtons["slide"].__capiauToolBound = true;
            toolButtons["slide"].onclick = () => {
                TIMELINE_STATE.setTool("slide");
                if (this.canvas) this.canvas.style.cursor = this.getSlideCursor();
                if (this.renderer) this.renderer.requestRedraw();
                refocusTimeline(toolButtons["slide"]);
            };
        }
        if (toolButtons["rolling"] && !toolButtons["rolling"].__capiauToolBound) {
            toolButtons["rolling"].__capiauToolBound = true;
            toolButtons["rolling"].onclick = () => {
                TIMELINE_STATE.setTool("rolling");
                if (this.canvas) this.canvas.style.cursor = "default";
                if (this.renderer) this.renderer.requestRedraw();
                refocusTimeline(toolButtons["rolling"]);
            };
        }
        if (toolButtons["rate-stretch"] && !toolButtons["rate-stretch"].__capiauToolBound) {
            toolButtons["rate-stretch"].__capiauToolBound = true;
            toolButtons["rate-stretch"].onclick = () => {
                TIMELINE_STATE.setTool("rate-stretch");
                if (this.canvas) this.canvas.style.cursor = this.getRateStretchCursor("right");
                if (this.renderer) this.renderer.requestRedraw();
                refocusTimeline(toolButtons["rate-stretch"]);
            };
        }
        bindToolClick(toolButtons["hand"], "hand", "grab");
        bindToolClick(toolButtons["zoom"], "zoom", "zoom-in");

        if (toolButtons["track-forward"] && !toolButtons["track-forward"].__capiauToolBound) {
            toolButtons["track-forward"].__capiauToolBound = true;
            toolButtons["track-forward"].onclick = () => {
                TIMELINE_STATE.setTool("track-forward");
                if (this.canvas) this.canvas.style.cursor = this.getTrackSelectCursor("track-forward", false);
                if (this.renderer) this.renderer.requestRedraw();
                refocusTimeline(toolButtons["track-forward"]);
            };
        }

        if (toolButtons["track-backward"] && !toolButtons["track-backward"].__capiauToolBound) {
            toolButtons["track-backward"].__capiauToolBound = true;
            toolButtons["track-backward"].onclick = () => {
                TIMELINE_STATE.setTool("track-backward");
                if (this.canvas) this.canvas.style.cursor = this.getTrackSelectCursor("track-backward", false);
                if (this.renderer) this.renderer.requestRedraw();
                refocusTimeline(toolButtons["track-backward"]);
            };
        }

        const btnRippleTrimHead = doc.getElementById("btn-ripple-trim-head");
        if (btnRippleTrimHead && !btnRippleTrimHead.__capiauToolBound) {
            btnRippleTrimHead.__capiauToolBound = true;
            btnRippleTrimHead.onclick = () => {
                const ok = TIMELINE_STATE.rippleTrimToPlayhead("head");
                if (ok) {
                    if (!this.avisarRipple("Aparado do início até a agulha") && typeof window.showToast === "function") {
                        window.showToast("Aparado do início até a agulha", "info");
                    }
                    if (this.renderer) this.renderer.requestRedraw();
                    this.refreshClipInspector();
                }
                refocusTimeline(btnRippleTrimHead);
            };
        }

        const btnRippleTrimTail = doc.getElementById("btn-ripple-trim-tail");
        if (btnRippleTrimTail && !btnRippleTrimTail.__capiauToolBound) {
            btnRippleTrimTail.__capiauToolBound = true;
            btnRippleTrimTail.onclick = () => {
                const ok = TIMELINE_STATE.rippleTrimToPlayhead("tail");
                if (ok) {
                    if (!this.avisarRipple("Aparado da agulha até o fim") && typeof window.showToast === "function") {
                        window.showToast("Aparado da agulha até o fim", "info");
                    }
                    if (this.renderer) this.renderer.requestRedraw();
                    this.refreshClipInspector();
                }
                refocusTimeline(btnRippleTrimTail);
            };
        }

        const btnSplitPlayhead = doc.getElementById("btn-split-playhead");
        if (btnSplitPlayhead && !btnSplitPlayhead.__capiauToolBound) {
            btnSplitPlayhead.__capiauToolBound = true;
            btnSplitPlayhead.onclick = () => {
                const res = TIMELINE_STATE.splitAtPlayhead(true);
                if (res) {
                    if (typeof window.showToast === "function") {
                        window.showToast("Clipe dividido no playhead (E / Z)", "info");
                    }
                    if (this.renderer) this.renderer.requestRedraw();
                    this.refreshClipInspector();
                } else {
                    if (typeof window.showToast === "function") {
                        window.showToast("Nenhum clipe sob a agulha para dividir", "warning");
                    }
                }
                refocusTimeline(btnSplitPlayhead);
            };
        }

        const btnFreezeFrame = doc.getElementById("btn-freeze-frame");
        if (btnFreezeFrame && !btnFreezeFrame.__capiauToolBound) {
            btnFreezeFrame.__capiauToolBound = true;
            btnFreezeFrame.onclick = () => {
                if (window.player && typeof window.player.freezeFrameAtPlayhead === "function") {
                    window.player.freezeFrameAtPlayhead(3.0, "ripple");
                } else {
                    const res = TIMELINE_STATE.createFreezeFrameCut(null, null, 3.0, "ripple");
                    if (res) {
                        if (typeof window.showToast === "function") {
                            window.showToast("❄ Quadro congelado inserido (3.0s)", "info");
                        }
                        if (this.renderer) this.renderer.requestRedraw();
                        this.refreshClipInspector();
                        if (window.player && typeof window.player.syncVideoToPlayhead === "function") {
                            window.player.syncVideoToPlayhead();
                        }
                    } else {
                        if (typeof window.showToast === "function") {
                            window.showToast("Posicione a agulha sobre um clipe para congelar", "warning");
                        }
                    }
                }
                refocusTimeline(btnFreezeFrame);
            };
        }

        // Submenu de Modos de Colisão de Pistas (Task 3.5)
        const collisionButtons = {
            "clamp": doc.getElementById("btn-collision-clamp"),
            "overwrite": doc.getElementById("btn-collision-overwrite"),
            "ripple": doc.getElementById("btn-collision-ripple")
        };
        // Guardado na instância: o flyout sai do painel para o body (abaixo) e não vai junto quando a
        // timeline é destacada ou volta; sem a referência ele ficaria preso na outra janela.
        const flyout = doc.getElementById("flyout-collision-modes") || this._collisionFlyout || null;
        if (flyout) this._collisionFlyout = flyout;
        const selectBtn = toolButtons["select"];

        const updateCollisionUI = (mode) => {
            const currentMode = mode || TIMELINE_STATE.dragCollisionMode || "clamp";
            for (const [mKey, btn] of Object.entries(collisionButtons)) {
                if (btn) btn.classList.toggle("active", currentMode === mKey);
            }
            if (selectBtn) {
                const modeLabels = {
                    "clamp": "Bloqueio Físico (Padrão)",
                    "overwrite": "Sobrescrita [Shift]",
                    "ripple": "Inserção Ripple [Ctrl]"
                };
                selectBtn.setAttribute("data-tooltip", `Ferramenta de Seleção (V) [Modo: ${modeLabels[currentMode] || currentMode}]`);
            }
        };

        // O flyout fica no body do documento da timeline (destacada = janela destacada).
        // adoptNode so quando o documento muda de fato (mesma guarda de library.js):
        // no mesmo documento e desnecessario, e o DOM falso dos autotestes nao o tem.
        if (flyout && doc.body && flyout.parentNode !== doc.body) {
            if (flyout.ownerDocument !== doc && typeof doc.adoptNode === "function") {
                doc.adoptNode(flyout);
            }
            doc.body.appendChild(flyout);
        }

        const positionAndShowFlyout = () => {
            if (!flyout || !selectBtn) return;
            const rect = selectBtn.getBoundingClientRect();
            flyout.style.left = `${Math.round(rect.right + 6)}px`;
            flyout.style.top = `${Math.round(rect.top + (rect.height / 2) - 16)}px`;
            flyout.classList.add("show");
        };

        const hideFlyout = () => {
            if (flyout) flyout.classList.remove("show");
        };

        let flyoutHideTimer = null;
        const scheduleHideFlyout = () => {
            if (flyoutHideTimer) clearTimeout(flyoutHideTimer);
            flyoutHideTimer = setTimeout(() => hideFlyout(), 250);
        };
        const cancelHideFlyout = () => {
            if (flyoutHideTimer) {
                clearTimeout(flyoutHideTimer);
                flyoutHideTimer = null;
            }
        };

        const wrapper = doc.getElementById("tool-select-wrapper");
        if (wrapper && !wrapper.__capiauFlyoutHoverBound) {
            wrapper.__capiauFlyoutHoverBound = true;
            wrapper.addEventListener("mouseenter", () => {
                cancelHideFlyout();
                positionAndShowFlyout();
            });
            wrapper.addEventListener("mouseleave", () => {
                scheduleHideFlyout();
            });
        }

        if (flyout && !flyout.__capiauFlyoutHoverBound) {
            flyout.__capiauFlyoutHoverBound = true;
            flyout.addEventListener("mouseenter", () => {
                cancelHideFlyout();
            });
            flyout.addEventListener("mouseleave", () => {
                scheduleHideFlyout();
            });
        }

        for (const [mKey, btn] of Object.entries(collisionButtons)) {
            if (btn && !btn.__capiauCollisionBound) {
                btn.__capiauCollisionBound = true;
                btn.onclick = (e) => {
                    e.stopPropagation();
                    TIMELINE_STATE.setDragCollisionMode(mKey);
                    updateCollisionUI(mKey);
                    hideFlyout();
                    if (typeof window !== "undefined" && typeof window.showToast === "function") {
                        const toastLabels = {
                            "clamp": "Modo de Movimentação: Bloqueio Físico / Colisão Sólida",
                            "overwrite": "Modo de Movimentação: Sobrescrita / Overwrite",
                            "ripple": "Modo de Movimentação: Inserção Ripple"
                        };
                        window.showToast(toastLabels[mKey], "info");
                    }
                };
            }
        }

        if (selectBtn && !selectBtn.__capiauFlyoutBound) {
            selectBtn.__capiauFlyoutBound = true;
            selectBtn.addEventListener("contextmenu", (e) => {
                e.preventDefault();
                e.stopPropagation();
                cancelHideFlyout();
                if (flyout && flyout.classList.contains("show")) {
                    hideFlyout();
                } else {
                    positionAndShowFlyout();
                }
            });
        }

        if (typeof document !== "undefined") {
            document.addEventListener("click", (e) => {
                if (flyout && flyout.classList.contains("show") && !flyout.contains(e.target) && (!selectBtn || !selectBtn.contains(e.target))) {
                    hideFlyout();
                }
            });
        }

        STATE.on("timelineCollisionModeChanged", (mode) => updateCollisionUI(mode));
        updateCollisionUI(TIMELINE_STATE.dragCollisionMode);

        STATE.on("timelineToolChanged", (tool) => {
            updateButtons(tool);
            if (tool !== "blade" && this.renderer && this.renderer.bladeGuide) {
                this.renderer.bladeGuide = null;
                this.renderer.requestRedraw();
            }
            if (tool !== "rolling" && this.renderer && this.renderer.rollingGuide) {
                this.renderer.rollingGuide = null;
                this.renderer.requestRedraw();
            }
            if (this.canvas) {
                if (tool === "blade") {
                    this.canvas.style.cursor = this.getBladeCursor(false);
                } else if (tool === "slip") {
                    this.canvas.style.cursor = this.getSlipCursor();
                } else if (tool === "slide") {
                    this.canvas.style.cursor = this.getSlideCursor();
                } else if (tool === "rolling") {
                    this.canvas.style.cursor = "default";
                } else if (tool === "marquee") {
                    this.canvas.style.cursor = "crosshair";
                } else if (tool === "hand") {
                    this.canvas.style.cursor = "grab";
                } else if (tool === "zoom") {
                    this.canvas.style.cursor = "zoom-in";
                } else if (tool === "track-forward" || tool === "track-backward") {
                    this.canvas.style.cursor = this.getTrackSelectCursor(tool, false);
                } else {
                    this.canvas.style.cursor = "default";
                }
            }
        });

        updateButtons(TIMELINE_STATE.activeTool);
    }

    initAdjustmentsToolbar(targetDoc) {
        const doc = targetDoc || this._getAdjustmentsDoc();
        if (!doc) return;
        const searchInput = doc.getElementById("adjustments-search-input");
        const clearBtn = doc.getElementById("btn-clear-adj-search");
        const expandAllBtn = doc.getElementById("btn-adj-expand-all");
        const collapseAllBtn = doc.getElementById("btn-adj-collapse-all");
        const resetAllBtn = doc.getElementById("btn-adj-reset-all");
        const resetOrderBtn = doc.getElementById("btn-adj-reset-order");
        const chipContainer = doc.getElementById("adj-category-chips");

        if (chipContainer && !chipContainer.__capiauChipsBound) {
            chipContainer.__capiauChipsBound = true;
            chipContainer.querySelectorAll(".adj-chip").forEach(chip => {
                chip.onclick = () => {
                    chipContainer.querySelectorAll(".adj-chip").forEach(c => c.classList.remove("active"));
                    chip.classList.add("active");
                    this.activeAdjustmentCategory = chip.dataset.category || "all";
                    const currentSearch = doc.getElementById("adjustments-search-input");
                    const query = currentSearch ? currentSearch.value : "";
                    this._filterAdjustmentsBySearch(query);
                };
            });
        }

        if (searchInput && !searchInput.__capiauAdjSearchBound) {
            searchInput.__capiauAdjSearchBound = true;
            searchInput.oninput = () => {
                const query = searchInput.value;
                if (clearBtn) clearBtn.style.display = query ? "block" : "none";
                this._filterAdjustmentsBySearch(query);
            };
            searchInput.onkeydown = (e) => {
                if (e.key === "Escape") {
                    searchInput.value = "";
                    if (clearBtn) clearBtn.style.display = "none";
                    this._filterAdjustmentsBySearch("");
                }
            };
        }

        if (clearBtn && !clearBtn.__capiauClearBound) {
            clearBtn.__capiauClearBound = true;
            clearBtn.onclick = () => {
                if (searchInput) {
                    searchInput.value = "";
                    clearBtn.style.display = "none";
                    searchInput.focus();
                }
                this._filterAdjustmentsBySearch("");
            };
        }

        if (expandAllBtn && !expandAllBtn.__capiauExpandBound) {
            expandAllBtn.__capiauExpandBound = true;
            expandAllBtn.onclick = () => {
                this.expandAllAdjustmentsSections();
            };
        }

        if (collapseAllBtn && !collapseAllBtn.__capiauCollapseBound) {
            collapseAllBtn.__capiauCollapseBound = true;
            collapseAllBtn.onclick = () => {
                this.collapseAllAdjustmentsSections();
            };
        }

        if (resetOrderBtn && !resetOrderBtn.__capiauResetOrderBound) {
            resetOrderBtn.__capiauResetOrderBound = true;
            resetOrderBtn.onclick = () => {
                const clip = STATE.activeTimelineCuts.find(c => c.id === TIMELINE_STATE.selectedClipId);
                const isAudioTrack = clip && TIMELINE_STATE.trackKindOf(clip.track) === "audio";
                const isPhoto = clip && clip.type === "photo";
                const mediaType = !clip ? "sequence" : (isPhoto ? "photo" : (isAudioTrack ? "audio" : "video"));
                this._resetAdjustmentSectionOrder(mediaType);
                this.renderAdjustmentsPanel(clip || null);
                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast("Ordem padrão das seções restaurada.", "info");
                }
            };
        }

        if (resetAllBtn && !resetAllBtn.__capiauResetAllBound) {
            resetAllBtn.__capiauResetAllBound = true;
            resetAllBtn.onclick = () => {
                if (TIMELINE_STATE.selectedClipId) {
                    this.resetAllClipAdjustments(TIMELINE_STATE.selectedClipId);
                } else {
                    if (typeof window !== "undefined" && typeof window.showToast === "function") {
                        window.showToast("Selecione um clipe na timeline para resetar seus ajustes.", "info");
                    }
                }
            };
        }
    }

    _escapeHTML(str) {
        if (!str) return "";
        return String(str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    }

    _renderKeyframeControl(clip, prop, relTimeS) {
        if (!clip) return "";
        const active = hasKeyframes(clip, prop);
        const atKf = getKeyframeAt(clip, prop, relTimeS);
        const hasPrev = getPrevKeyframeTime(clip, prop, relTimeS) !== null;
        const hasNext = getNextKeyframeTime(clip, prop, relTimeS) !== null;

        const stopwatchClass = active ? "btn-kf-stopwatch active" : "btn-kf-stopwatch";
        const diamondIcon = atKf ? "fa-solid fa-diamond" : "fa-regular fa-diamond";
        const diamondColor = atKf ? "color: var(--accent);" : (active ? "color: rgba(6, 182, 212, 0.5);" : "color: var(--text-muted);");

        let easingSelect = "";
        if (atKf) {
            const currentEasing = atKf.easing || "linear";
            const options = EASING_OPTIONS.map(opt => `<option value="${opt.id}" ${opt.id === currentEasing ? 'selected' : ''}>${opt.label}</option>`).join("");
            easingSelect = `<select class="kf-easing-select" data-kf-easing-prop="${prop}" title="Curva de interpolação">${options}</select>`;
        }

        return `
            <div class="kf-controls" data-prop="${prop}">
                <button class="${stopwatchClass}" data-kf-action="toggle" data-prop="${prop}" title="${active ? 'Desativar keyframes nesta propriedade' : 'Ativar animação por keyframes'}">
                    <i class="fa-solid fa-stopwatch"></i>
                </button>
                ${active ? `
                    <button class="btn-kf-nav prev" data-kf-action="prev" data-prop="${prop}" ${hasPrev ? '' : 'disabled'} title="Keyframe anterior">
                        <i class="fa-solid fa-chevron-left"></i>
                    </button>
                    <button class="btn-kf-diamond" data-kf-action="diamond" data-prop="${prop}" title="${atKf ? 'Remover keyframe neste instante' : 'Adicionar keyframe neste instante'}" style="${diamondColor}">
                        <i class="${diamondIcon}"></i>
                    </button>
                    <button class="btn-kf-nav next" data-kf-action="next" data-prop="${prop}" ${hasNext ? '' : 'disabled'} title="Próximo keyframe">
                        <i class="fa-solid fa-chevron-right"></i>
                    </button>
                    ${easingSelect}
                ` : ''}
            </div>
        `;
    }

    renderAdjustmentsPanel(clip) {
        const container = getActiveElement("adjustments-panel-content");
        if (!container) return;
        const doc = container.ownerDocument || document;

        const roundVal = (v) => {
            if (v === undefined || v === null) return 0;
            const r = Math.round(v);
            return r === 0 ? 0 : r;
        };

        const states = this._getAdjustmentAccordionStates();

        if (!clip) {
            const currentRes = `${TIMELINE_STATE.width}x${TIMELINE_STATE.height}`;
            const presetVal = ["1920x1080", "1080x1920", "3840x2160", "1080x1080"].includes(currentRes) ? currentRes : "custom";

            const gcd = (a, b) => b ? gcd(b, a % b) : a;
            const getAspectRatioText = (w, h) => {
                if (!w || !h) return "Desconhecido";
                const divisor = gcd(w, h);
                const rw = w / divisor;
                const rh = h / divisor;
                if (rw === 16 && rh === 9) return "16:9 (Widescreen)";
                if (rw === 9 && rh === 16) return "9:16 (Vertical)";
                if (rw === 4 && rh === 3) return "4:3 (Clássico)";
                if (rw === 1 && rh === 1) return "1:1 (Quadrado)";
                if (rw === 21 && rh === 9) return "21:9 (Ultrawide)";
                return `${rw}:${rh}`;
            };

            const isOpen = states["sequence_settings"] !== false;

            const html = `
                <div class="adjustments-section" data-section-id="sequence_settings" style="padding: var(--sp-4) 0;">
                    <div class="adjustments-section-header" data-section-toggle="sequence_settings">
                        <div class="adj-header-left">
                            <i class="fa-solid fa-chevron-right adj-collapse-chevron ${isOpen ? 'open' : ''}"></i>
                            <span class="adj-title-text"><i class="fa-solid fa-gear"></i> Configurações da Sequência</span>
                        </div>
                    </div>
                    <div class="adjustments-section-body" style="${isOpen ? '' : 'display:none;'} padding: var(--sp-8) var(--sp-4);">
                        <div class="adjustments-row" data-control-id="seq_preset" style="margin-bottom: var(--sp-12);">
                            <label style="font-size:var(--fs-10); text-transform:uppercase; color:var(--text-muted); width: 80px;">Formato</label>
                            <div class="control-wrap" style="flex:1;">
                                <select id="seq-preset" class="nle-select" style="width:100%; height:24px; font-size:var(--fs-11); background:rgba(0,0,0,0.3); border:1px solid var(--border-glass); color:#fff; border-radius:4px; padding:0 var(--sp-4);">
                                    <option value="1920x1080">Horizontal (1920×1080 - 16:9)</option>
                                    <option value="1080x1920">Vertical (1080×1920 - 9:16)</option>
                                    <option value="3840x2160">Ultra HD (3840×2160 - 4K)</option>
                                    <option value="1080x1080">Quadrado (1080×1080 - 1:1)</option>
                                    <option value="custom">Personalizado</option>
                                </select>
                            </div>
                        </div>
                        <div class="adjustments-row" id="seq-dims-row" data-control-id="seq_dims" style="margin-bottom: var(--sp-12);">
                            <label style="font-size:var(--fs-10); text-transform:uppercase; color:var(--text-muted); width: 80px;">Resolução</label>
                            <div class="control-wrap" style="flex:1; display:flex; gap:var(--sp-6); align-items:center;">
                                <input id="seq-width" type="number" class="nle-input" style="width:65px; height:24px; text-align:center; font-size:var(--fs-11); background:rgba(0,0,0,0.3); border:1px solid var(--border-glass); color:#fff; border-radius:4px;" min="2" step="2" value="${TIMELINE_STATE.width}">
                                <span style="color:var(--text-muted); font-size:var(--fs-10);">×</span>
                                <input id="seq-height" type="number" class="nle-input" style="width:65px; height:24px; text-align:center; font-size:var(--fs-11); background:rgba(0,0,0,0.3); border:1px solid var(--border-glass); color:#fff; border-radius:4px;" min="2" step="2" value="${TIMELINE_STATE.height}">
                            </div>
                        </div>
                        <div class="adjustments-row" style="margin-bottom: var(--sp-12);">
                            <label style="font-size:var(--fs-10); text-transform:uppercase; color:var(--text-muted); width: 80px;">Proporção</label>
                            <div class="control-wrap" style="flex:1;">
                                <span id="seq-aspect-ratio" style="color:var(--text-secondary); font-size:var(--fs-11); font-weight:bold;">${getAspectRatioText(TIMELINE_STATE.width, TIMELINE_STATE.height)}</span>
                            </div>
                        </div>
                        <div class="adjustments-row" data-control-id="seq_fps" style="margin-bottom: var(--sp-12);">
                            <label style="font-size:var(--fs-10); text-transform:uppercase; color:var(--text-muted); width: 80px;">Taxa (FPS)</label>
                            <div class="control-wrap" style="flex:1;">
                                <select id="seq-fps" class="nle-select" style="width:100%; height:24px; font-size:var(--fs-11); background:rgba(0,0,0,0.3); border:1px solid var(--border-glass); color:#fff; border-radius:4px; padding:0 var(--sp-4);">
                                    <option value="23.976">23.976 fps</option>
                                    <option value="24">24 fps</option>
                                    <option value="25">25 fps</option>
                                    <option value="29.97">29.97 fps</option>
                                    <option value="30">30 fps</option>
                                    <option value="50">50 fps</option>
                                    <option value="60">60 fps</option>
                                </select>
                            </div>
                        </div>
                        ${STATE.activeTimelineCuts.length > 0 ? `
                            <div id="seq-warning" style="margin-top:var(--sp-16); padding:var(--sp-10); border-radius:6px; background:var(--t-tint-2, rgba(234,179,8,0.1)); border:1px solid var(--t-line-strong, rgba(234,179,8,0.25)); color:#facc15; font-size:var(--fs-10); line-height:1.4; display:flex; gap:var(--sp-6);">
                                <i class="fa-solid fa-triangle-exclamation" style="font-size:var(--fs-12); margin-top:var(--sp-2);"></i>
                                <span><strong>Aviso:</strong> A timeline possui clipes. Alterar o FPS irá reescalar os frames físicos para manter a sincronia em segundos.</span>
                            </div>
                        ` : ''}
                    </div>
                </div>
            `;

            container.innerHTML = html;
            this._bindAdjustmentAccordionToggles(container);

            const presetSelect = container.querySelector("#seq-preset");
            if (presetSelect) presetSelect.value = presetVal;

            const fpsSelect = container.querySelector("#seq-fps");
            if (fpsSelect) {
                const optionsList = fpsSelect.options ? Array.from(fpsSelect.options) : [];
                const exists = optionsList.some(opt => parseFloat(opt.value) === TIMELINE_STATE.fps);
                if (!exists) {
                    const opt = doc.createElement ? doc.createElement("option") : null;
                    if (opt) {
                        opt.value = TIMELINE_STATE.fps;
                        opt.textContent = `${TIMELINE_STATE.fps} fps`;
                        fpsSelect.appendChild(opt);
                    }
                }
                fpsSelect.value = TIMELINE_STATE.fps;
            }

            const widthInput = container.querySelector("#seq-width");
            const heightInput = container.querySelector("#seq-height");
            const updateDimInputsState = () => {
                if (!presetSelect || !widthInput || !heightInput) return;
                if (presetSelect.value === "custom") {
                    if (widthInput.removeAttribute) widthInput.removeAttribute("disabled");
                    if (heightInput.removeAttribute) heightInput.removeAttribute("disabled");
                    if (widthInput.style) widthInput.style.opacity = "1";
                    if (heightInput.style) heightInput.style.opacity = "1";
                } else {
                    if (widthInput.setAttribute) widthInput.setAttribute("disabled", "true");
                    if (heightInput.setAttribute) heightInput.setAttribute("disabled", "true");
                    if (widthInput.style) widthInput.style.opacity = "0.5";
                    if (heightInput.style) heightInput.style.opacity = "0.5";
                    const parts = (presetSelect.value || "").split("x").map(Number);
                    if (parts.length === 2) {
                        widthInput.value = parts[0];
                        heightInput.value = parts[1];
                    }
                }
            };
            if (presetSelect && widthInput && heightInput) {
                updateDimInputsState();
            }
            const applySettings = () => {
                if (!widthInput || !heightInput) return;
                let wVal = parseInt(widthInput.value) || 1920;
                let hVal = parseInt(heightInput.value) || 1080;
                const w = wVal % 2 === 0 ? wVal : wVal + 1;
                const h = hVal % 2 === 0 ? hVal : hVal + 1;
                if (w !== wVal) widthInput.value = w;
                if (h !== hVal) heightInput.value = h;
                const fps = parseFloat(fpsSelect.value) || 24;
                TIMELINE_STATE.setTimelineProperties({ width: w, height: h, fps });
                const aspectSpan = container.querySelector("#seq-aspect-ratio");
                if (aspectSpan) aspectSpan.textContent = getAspectRatioText(w, h);
            };
            if (presetSelect) presetSelect.onchange = () => { updateDimInputsState(); applySettings(); };
            if (widthInput) widthInput.onchange = applySettings;
            if (heightInput) heightInput.onchange = applySettings;
            if (fpsSelect) fpsSelect.onchange = applySettings;

            this.initAdjustmentsToolbar(doc);
            const searchInput = doc ? doc.getElementById("adjustments-search-input") : null;
            const query = searchInput ? searchInput.value : "";
            this._filterAdjustmentsBySearch(query);
            return;
        }

        const effects = clip.effects || [];
        const isPhoto = clip.type === "photo";
        const isAudioTrack = TIMELINE_STATE.trackKindOf(clip.track) === "audio";
        let partnerAudioClip = null;
        if (!isAudioTrack && clip.type === "video" && clip.link_id) {
            partnerAudioClip = STATE.activeTimelineCuts.find(c => c.link_id === clip.link_id && TIMELINE_STATE.trackKindOf(c.track) === "audio");
        }
        
        let displayTitle = "Clipe de Áudio";
        let realFilename = "";
        if (clip.kind === "adjustment") {
            displayTitle = clip.name || "Camada de Ajuste";
            realFilename = displayTitle;
        } else if (clip.kind === "color_matte") {
            displayTitle = clip.name || "Cor Sólida";
            realFilename = displayTitle;
        } else if (isPhoto) {
            const photoData = STATE.allPhotos.find(p => String(p.id) === String(clip.photo_id));
            if (photoData) { displayTitle = photoData.title || photoData.filename; realFilename = photoData.filename; }
        } else {
            const videoData = STATE.allVideos.find(v => String(v.id) === String(clip.video_id));
            if (videoData) {
                if (isAudioTrack) displayTitle = videoData.title ? `${videoData.title} (Áudio)` : `${videoData.filename} (Áudio)`;
                else displayTitle = videoData.title || videoData.filename;
                realFilename = videoData.filename;
            }
        }

        const fit = effects.find(e => e.type === "fit");
        const fitMode = fit ? fit.mode : "fit";
        const kb = effects.find(e => e.type === "ken_burns");
        const kbPreset = kb ? (kb.preset || "none") : "none";

        const tf = effects.find(e => e.type === "transform") || {};
        const scale = tf.scale !== undefined ? tf.scale : 1.0;
        const x = tf.x !== undefined ? tf.x : 0;
        const y = tf.y !== undefined ? tf.y : 0;
        const rotation = tf.rotation !== undefined ? tf.rotation : 0;
        const opacity = tf.opacity !== undefined ? tf.opacity : 1.0;
        const tfDisabled = tf.disabled === true;
        const blendMode = (clip.blend_mode || clip.blendMode || tf.blend_mode || tf.blendMode || "normal").toLowerCase();

        const col = effects.find(e => e.type === "color") || {};
        const brightness = col.brightness !== undefined ? col.brightness : 0;
        const contrast = col.contrast !== undefined ? col.contrast : 0;
        const saturation = col.saturation !== undefined ? col.saturation : 100;
        const hue = col.hue !== undefined ? col.hue : 0;
        const sepia = col.sepia !== undefined ? col.sepia : 0;
        const grayscale = col.grayscale !== undefined ? col.grayscale : 0;
        const blur = col.blur !== undefined ? col.blur : 0;
        const colDisabled = col.disabled === true;

        const cropEffect = effects.find(e => e.type === "crop") || {};
        const cropTop = cropEffect.top !== undefined ? cropEffect.top : 0;
        const cropRight = cropEffect.right !== undefined ? cropEffect.right : 0;
        const cropBottom = cropEffect.bottom !== undefined ? cropEffect.bottom : 0;
        const cropLeft = cropEffect.left !== undefined ? cropEffect.left : 0;
        const cropDisabled = cropEffect.disabled === true;

        let level = 1.0;
        let volDisabled = false;
        if (isAudioTrack) {
            const vol = effects.find(e => e.type === "volume") || {};
            level = vol.level !== undefined ? vol.level : (vol.gain !== undefined ? vol.gain : 1.0);
            volDisabled = vol.disabled === true;
        } else if (partnerAudioClip) {
            const partnerEffects = partnerAudioClip.effects || [];
            const vol = partnerEffects.find(e => e.type === "volume") || {};
            level = vol.level !== undefined ? vol.level : (vol.gain !== undefined ? vol.gain : 1.0);
            volDisabled = vol.disabled === true;
        }

        const fadeIn = effects.find(e => e.type === "crossfade" && e.side === "in");
        const fadeOut = effects.find(e => e.type === "crossfade" && e.side === "out");
        const fadeInDur = fadeIn ? (fadeIn.duration_s || 0) : 0;
        const fadeOutDur = fadeOut ? (fadeOut.duration_s || 0) : 0;
        const fadeInCurve = (fadeIn && fadeIn.curve) || "linear";
        const fadeOutCurve = (fadeOut && fadeOut.curve) || "linear";
        const fadesDisabled = (fadeIn && fadeIn.disabled === true) || (fadeOut && fadeOut.disabled === true);

        const currentCuts = STATE.activeTimelineCuts || [];
        const sameVideoCuts = this._getSameMediaVideoCuts(clip, currentCuts);
        const sameAudioCuts = this._getSameMediaAudioCuts(clip, currentCuts);
        const totalMediaCuts = isPhoto ? sameVideoCuts.length : Math.max(sameVideoCuts.length, sameAudioCuts.length);
        const isSyncActive = this.syncMediaCutsMode === true;

        let batchBarHTML = "";
        if (totalMediaCuts > 1) {
            batchBarHTML = `
                <div class="adj-batch-bar ${isSyncActive ? 'active' : ''}" id="adj-batch-sync-bar">
                    <div class="adj-batch-info">
                        <i class="fa-solid ${isSyncActive ? 'fa-link' : 'fa-link-slash'} adj-batch-icon"></i>
                        <span class="adj-batch-text">${isSyncActive ? 'Editando todos os cortes' : 'Editar cortes juntos'}</span>
                        <span class="adj-batch-count-badge" data-tooltip="${totalMediaCuts} cortes desta mesma mídia na timeline">${totalMediaCuts} cortes</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:var(--sp-4);">
                        <button id="btn-toggle-sync-media-cuts" class="btn-batch-toggle ${isSyncActive ? 'active' : ''}" data-tooltip="${isSyncActive ? 'Sincronização ativa: qualquer ajuste será aplicado a todos os ' + totalMediaCuts + ' cortes deste vídeo na timeline. Clique para desativar.' : 'Ativar sincronização: editar simultaneamente todos os ' + totalMediaCuts + ' cortes desta mídia.'}">
                            <i class="fa-solid ${isSyncActive ? 'fa-toggle-on' : 'fa-toggle-off'}"></i>
                            <span>${isSyncActive ? 'Ativo' : 'Ligar'}</span>
                        </button>
                        <button id="btn-propagate-media-cuts" class="btn-batch-propagate" data-tooltip="Copiar todos os ajustes deste corte para os outros ${totalMediaCuts - 1} corte(s) deste vídeo">
                            <i class="fa-solid fa-clone"></i> <span>Propagar</span>
                        </button>
                    </div>
                </div>
            `;
        } else if (totalMediaCuts === 1) {
            batchBarHTML = `
                <div class="adj-batch-bar" style="padding: var(--sp-2) var(--sp-6); margin-bottom: var(--sp-6); opacity: 0.7;">
                    <div class="adj-batch-info">
                        <i class="fa-solid fa-film adj-batch-icon" style="font-size: var(--fs-9);"></i>
                        <span class="adj-batch-text" style="font-size: var(--fs-10);">Corte único na timeline</span>
                    </div>
                </div>
            `;
        }

        let html = `
            <div style="font-size:var(--fs-11); font-weight:bold; color:var(--accent); display:flex; gap: var(--sp-6); align-items:center; border-bottom: 1px solid var(--border-glass); padding-bottom: var(--sp-8); margin-bottom: var(--sp-4);">
                <i class="fa-solid fa-sliders"></i>
                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1;" title="${realFilename}">${displayTitle}</span>
                <span style="font-size:var(--fs-9); padding:var(--sp-2) var(--sp-6); border-radius:4px; font-weight:bold; background:var(--t-tint-2, color-mix(in srgb, var(--t-accent, rgb(6, 182, 212)) 10%, transparent)); color:var(--accent); text-transform:uppercase; letter-spacing:0.5px; margin-right: var(--sp-4);">${clip.track}</span>
                ${!isAudioTrack ? `
                <div style="display:flex; gap:var(--sp-8); align-items:center; border-left: 1px solid var(--border-glass); padding-left:var(--sp-8);">
                    <button class="nle-select-btn ${fitMode === 'fill' ? 'active' : ''}" data-action="fit:fill" title="Preencher (Fill)"><i class="fa-solid fa-expand"></i></button>
                    <button class="nle-select-btn ${fitMode === 'fit' ? 'active' : ''}" data-action="fit:fit" title="Ajustar (Fit)"><i class="fa-solid fa-compress"></i></button>
                </div>
                ` : ''}
            </div>
            ${batchBarHTML}
        `;

        const isText = clip.type === "text";
        const isAdjustment = clip.kind === "adjustment";
        const mediaType = isAdjustment ? "adjustment" : (isText ? "text" : (isPhoto ? "photo" : (isAudioTrack ? "audio" : "video")));
        const sectionOrder = this._getAdjustmentSectionOrder(mediaType);
        let audioDiagHTML = "", audioEqHTML = "", audioDynamicsHTML = "", audioRenderHTML = "", audioResultadoHTML = "", volumeHTML = "", textHTML = "";

        const fps = TIMELINE_STATE.fps || 24;
        const clipStartFrame = clip.timelineStartFrame !== undefined ? clip.timelineStartFrame : Math.round((clip.timeline_start || 0) * fps);
        const relTimeS = Math.max(0, (TIMELINE_STATE.playheadFrame - clipStartFrame) / fps);

        if (isText) {
            const isTextOpen = states["text_style"] !== false;
            const fontFamily = clip.fontFamily || "Outfit";
            const fontSize = clip.fontSize !== undefined ? clip.fontSize : 36;
            const tracking = clip.tracking !== undefined ? clip.tracking : 0;
            const color = clip.color || "#ffffff";
            const bgColor = clip.backgroundColor || "#000000";
            const alignment = clip.alignment || "center";
            // Clipe com bloco de legenda é legenda mesmo sem textCategory gravado.
            const category = clip.textCategory || (clip.legenda ? "subtitle" : "lower_third");

            const fontesProjeto = (STATE.projectData && STATE.projectData.custom_fonts) || [];
            const fontOptions = CURATED_FONTS.map(f => `<option value="${f.id}" ${f.id === fontFamily ? 'selected' : ''}>${f.name} (${f.mood})</option>`).join("")
                + fontesProjeto.map(f => `<option value="${this._escapeHTML(f.id)}" ${f.id === fontFamily ? 'selected' : ''}>${this._escapeHTML(f.name)} (enviada)</option>`).join("");
            const pesoAtual = pesoTitulo(clip);
            const estiloAtual = estiloTitulo(clip);
            const nomesPeso = { "300": "Leve", "400": "Normal", "500": "Médio", "600": "Seminegrito", "700": "Negrito", "800": "Extranegrito", "900": "Black" };
            const weightOptions = Object.entries(nomesPeso).map(([p, n]) => `<option value="${p}" ${p === pesoAtual ? 'selected' : ''}>${n} (${p})</option>`).join("");

            let bgMode = clip.bgMode || "glass_dark";
            let bgColorHex = "#000000";
            let bgOpacityPct = 75;
            const currentBg = clip.backgroundColor;

            if (!currentBg || currentBg === "transparent" || currentBg === "#00000000") {
                bgMode = "transparent";
                bgOpacityPct = 0;
            } else if (typeof currentBg === "string" && currentBg.startsWith("rgba")) {
                const m = currentBg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
                if (m) {
                    const r = parseInt(m[1]).toString(16).padStart(2, "0");
                    const g = parseInt(m[2]).toString(16).padStart(2, "0");
                    const b = parseInt(m[3]).toString(16).padStart(2, "0");
                    bgColorHex = `#${r}${g}${b}`;
                    const alpha = m[4] !== undefined ? parseFloat(m[4]) : 0.75;
                    bgOpacityPct = Math.round(alpha * 100);
                    if (alpha >= 0.98) bgMode = "solid";
                    else if (bgColorHex === "#ffffff") bgMode = "glass_light";
                    else bgMode = "glass_dark";
                }
            } else if (typeof currentBg === "string" && currentBg.startsWith("#")) {
                bgColorHex = currentBg.slice(0, 7);
                bgOpacityPct = 100;
                bgMode = "solid";
            }
            if (clip.bgMode) bgMode = clip.bgMode;

            const boxRadius = clip.boxBorderRadius !== undefined ? clip.boxBorderRadius : 4;
            const boxPad = clip.boxPadding !== undefined ? clip.boxPadding : 8;

            textHTML = `
                <div class="adjustments-section" data-section-id="text_style">
                    <div class="adjustments-section-header" data-section-toggle="text_style">
                        <div class="adj-header-left">
                            <span class="adj-drag-handle" title="Arraste para reordenar"><i class="fa-solid fa-grip-vertical"></i></span>
                            <i class="fa-solid fa-chevron-right adj-collapse-chevron ${isTextOpen ? 'open' : ''}"></i>
                            <span class="adj-title-text" style="color: #f59e0b;"><i class="fa-solid fa-font"></i> Tipografia & Conteúdo</span>
                        </div>
                        <div class="adj-header-actions" onclick="event.stopPropagation()">
                            <button id="btn-open-font-catalog" class="lib-action-btn" title="Catálogo de Fontes, Specimen & Moods" style="color:#f59e0b; padding:var(--sp-2) var(--sp-6); font-size:var(--fs-10);"><i class="fa-solid fa-swatchbook"></i> Fontes</button>
                            <button id="btn-open-brandkit-modal" class="lib-action-btn" title="Brand Kit do Projeto" style="color:var(--accent); padding:var(--sp-2) var(--sp-6); font-size:var(--fs-10);"><i class="fa-solid fa-palette"></i> Brand Kit</button>
                        </div>
                    </div>
                    <div class="adjustments-section-body" style="${isTextOpen ? '' : 'display:none;'}">
                        <div style="display: flex; flex-direction: column; gap: var(--sp-4); margin-bottom: var(--sp-8);">
                            <label style="font-size: var(--fs-10); text-transform: uppercase; color: var(--text-muted); font-weight: 700;">Texto Principal</label>
                            <textarea data-text-prop="text" rows="2" placeholder="Digite o texto..." style="width: 100%; background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); border-radius: 4px; padding: var(--sp-6); font-size: var(--fs-12); color: #fff; outline: none; font-family: inherit; resize: vertical;">${this._escapeHTML(clip.text || '')}</textarea>
                        </div>
                        <div style="display: flex; flex-direction: column; gap: var(--sp-4); margin-bottom: var(--sp-8);">
                            <label style="font-size: var(--fs-10); text-transform: uppercase; color: var(--text-muted); font-weight: 700;">Subtexto / Cargo (GC)</label>
                            <input type="text" data-text-prop="subtext" value="${this._escapeHTML(clip.subtext || '')}" placeholder="Ex: Diretora de Fotografia" style="width: 100%; background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); border-radius: 4px; padding: var(--sp-4) var(--sp-6); font-size: var(--fs-11); color: #fff; outline: none;">
                        </div>
                        <div class="adjustments-row" data-control-id="text_category">
                            <label>Categoria</label>
                            <div class="control-wrap">
                                <select data-text-prop="textCategory" class="nle-select" style="flex: 1; padding: var(--sp-2) var(--sp-4); font-size: var(--fs-10); background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); border-radius: 4px; color: #fff;">
                                    <option value="lower_third" ${category === 'lower_third' ? 'selected' : ''}>Lower Third (GC)</option>
                                    <option value="quote" ${category === 'quote' ? 'selected' : ''}>Citação / Aforismo</option>
                                    <option value="subtitle" ${category === 'subtitle' ? 'selected' : ''}>Legenda Dinâmica</option>
                                    <option value="chapter" ${category === 'chapter' ? 'selected' : ''}>Cartela de Capítulo</option>
                                    <option value="title" ${category === 'title' ? 'selected' : ''}>Título Livre</option>
                                </select>
                            </div>
                        </div>
                        <div class="adjustments-row" data-control-id="font_family">
                            <label>Fonte</label>
                            <div class="control-wrap" style="display:flex; gap:var(--sp-4); align-items:center; flex:1;">
                                <select data-text-prop="fontFamily" class="nle-select" style="flex: 1; padding: var(--sp-2) var(--sp-4); font-size: var(--fs-10); background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); border-radius: 4px; color: #fff;">
                                    ${fontOptions}
                                </select>
                            </div>
                        </div>
                        <div class="adjustments-row" data-control-id="font_weight">
                            <label>Peso</label>
                            <div class="control-wrap" style="display:flex; gap:var(--sp-4); align-items:center; flex:1;">
                                <select data-text-prop="fontWeight" class="nle-select" style="flex: 1; padding: var(--sp-2) var(--sp-4); font-size: var(--fs-10); background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); border-radius: 4px; color: #fff;">
                                    ${weightOptions}
                                </select>
                                <select data-text-prop="fontStyle" class="nle-select" style="padding: var(--sp-2) var(--sp-4); font-size: var(--fs-10); background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); border-radius: 4px; color: #fff;">
                                    <option value="normal" ${estiloAtual === 'normal' ? 'selected' : ''}>Normal</option>
                                    <option value="italic" ${estiloAtual === 'italic' ? 'selected' : ''}>Itálico</option>
                                </select>
                            </div>
                        </div>
                        <div class="adjustments-row has-keyframing" data-control-id="font_size">
                            <label>Tamanho</label>
                            <div class="control-wrap" style="display:flex; align-items:center; gap:var(--sp-4); flex:1;">
                                <input type="range" data-text-prop="fontSize" min="14" max="120" value="${fontSize}" style="flex:1;">
                                <span class="value-disp" style="min-width:35px; text-align:right;">${fontSize}px</span>
                                ${this._renderKeyframeControl(clip, "fontSize", relTimeS)}
                            </div>
                        </div>
                        <div class="adjustments-row has-keyframing" data-control-id="tracking">
                            <label>Espaçamento</label>
                            <div class="control-wrap" style="display:flex; align-items:center; gap:var(--sp-4); flex:1;">
                                <input type="range" data-text-prop="tracking" min="-5" max="30" step="0.5" value="${tracking}" style="flex:1;">
                                <span class="value-disp" style="min-width:35px; text-align:right;">${tracking}px</span>
                                ${this._renderKeyframeControl(clip, "tracking", relTimeS)}
                            </div>
                        </div>
                        <div class="adjustments-row" data-control-id="alignment">
                            <label>Alinhamento</label>
                            <div style="display:flex; gap:var(--sp-4);">
                                <button class="lib-action-btn ${alignment === 'left' ? 'active' : ''}" data-text-align="left" style="padding:var(--sp-2) var(--sp-8); font-size:var(--fs-10);"><i class="fa-solid fa-align-left"></i></button>
                                <button class="lib-action-btn ${alignment === 'center' ? 'active' : ''}" data-text-align="center" style="padding:var(--sp-2) var(--sp-8); font-size:var(--fs-10);"><i class="fa-solid fa-align-center"></i></button>
                                <button class="lib-action-btn ${alignment === 'right' ? 'active' : ''}" data-text-align="right" style="padding:var(--sp-2) var(--sp-8); font-size:var(--fs-10);"><i class="fa-solid fa-align-right"></i></button>
                            </div>
                        </div>

                        <!-- ── CONTROLES AVANÇADOS DE FUNDO & TRANSLUCIDEZ ── -->
                        <div class="adjustments-row" data-control-id="text_bg_mode">
                            <label>Estilo do Fundo</label>
                            <div class="control-wrap" style="flex:1;">
                                <select data-text-bg-mode class="nle-select" style="width:100%; padding:var(--sp-2) var(--sp-4); font-size:var(--fs-10); background:rgba(0,0,0,0.3); border:1px solid var(--border-glass); border-radius:4px; color:#fff;">
                                    <option value="transparent" ${bgMode === 'transparent' ? 'selected' : ''}>Sem Fundo (Transparente)</option>
                                    <option value="glass_dark" ${bgMode === 'glass_dark' ? 'selected' : ''}>Translúcido Escuro (Glassmorphism)</option>
                                    <option value="glass_light" ${bgMode === 'glass_light' ? 'selected' : ''}>Translúcido Claro (Frosted)</option>
                                    <option value="solid" ${bgMode === 'solid' ? 'selected' : ''}>Sólido (Opaco)</option>
                                </select>
                            </div>
                        </div>
                        <div class="adjustments-row" data-control-id="text_bg_opacity" style="${bgMode === 'transparent' ? 'display:none;' : ''}">
                            <label>Opacidade Fundo</label>
                            <div class="control-wrap" style="display:flex; align-items:center; gap:var(--sp-4); flex:1;">
                                <input type="range" data-text-bg-opacity min="5" max="100" value="${bgOpacityPct}" style="flex:1;">
                                <span class="value-disp" style="min-width:35px; text-align:right;">${bgOpacityPct}%</span>
                            </div>
                        </div>
                        <div class="adjustments-row" data-control-id="text_box_radius" style="${bgMode === 'transparent' ? 'display:none;' : ''}">
                            <label>Arredondamento</label>
                            <div class="control-wrap" style="display:flex; align-items:center; gap:var(--sp-4); flex:1;">
                                <input type="range" data-text-prop="boxBorderRadius" min="0" max="24" value="${boxRadius}" style="flex:1;">
                                <span class="value-disp" style="min-width:35px; text-align:right;">${boxRadius}px</span>
                            </div>
                        </div>
                        <div class="adjustments-row" data-control-id="text_colors">
                            <label>Cores</label>
                            <div style="display:flex; gap:var(--sp-12); align-items:center;">
                                <label style="font-size:var(--fs-9); color:var(--text-muted); display:flex; align-items:center; gap:var(--sp-4);">
                                    Texto: <input type="color" data-text-prop="color" value="${color.length === 7 ? color : '#ffffff'}" style="width:20px; height:20px; border:none; background:transparent; cursor:pointer; padding:0;">
                                </label>
                                <label style="font-size:var(--fs-9); color:var(--text-muted); display:flex; align-items:center; gap:var(--sp-4); ${bgMode === 'transparent' ? 'opacity:0.35; pointer-events:none;' : ''}">
                                    Fundo: <input type="color" data-text-bg-color value="${bgColorHex}" style="width:20px; height:20px; border:none; background:transparent; cursor:pointer; padding:0;">
                                </label>
                            </div>
                        </div>
                    </div>
                </div>
            `;
        }

        if (isAudioTrack || partnerAudioClip) {
            this.audioDiagCache = this.audioDiagCache || {};
            const diagVideoId = (clip.video_id !== undefined && clip.video_id !== null) ? clip.video_id : (partnerAudioClip ? partnerAudioClip.video_id : null);
            const diagIn = Number(clip.in);
            const diagOut = Number(clip.out);
            const diagKey = (diagVideoId !== null && isFinite(diagIn) && isFinite(diagOut)) ? `${diagVideoId}|${diagIn.toFixed(3)}|${diagOut.toFixed(3)}` : null;
            const cachedDiag = (diagKey && this.audioDiagCache[diagKey]) ? this.audioDiagCache[diagKey] : null;

            const diagEmptyInner = `<div style="font-size:var(--fs-10); color:var(--text-muted); padding:var(--sp-6) 0; line-height:1.5;">Ainda não analisado. Use "Analisar" para medir loudness, pico real, clipping, ruído e dinâmica.</div>`;
            const isDiagOpen = states["audio_diag"] !== false;
            const isDiagMod = this._isSectionModified(clip, "audio_diag");
            audioDiagHTML = `
                <div class="adjustments-section" data-section-id="audio_diag">
                    <div class="adjustments-section-header" data-section-toggle="audio_diag">
                        <div class="adj-header-left">
                            <span class="adj-drag-handle" title="Arraste para reordenar"><i class="fa-solid fa-grip-vertical"></i></span>
                            <i class="fa-solid fa-chevron-right adj-collapse-chevron ${isDiagOpen ? 'open' : ''}"></i>
                            <span class="adj-title-text"><i class="fa-solid fa-stethoscope"></i> Diagnóstico de Áudio</span>
                            ${isDiagMod ? '<span class="adj-modified-dot" title="Ajustes modificados"></span>' : ''}
                        </div>
                        <div class="adj-header-actions" onclick="event.stopPropagation()">
                            <button id="adj-audio-diag-run" title="Analisar" style="background:none; border:none; color:var(--accent); cursor:pointer; font-size:var(--fs-10); display:flex; gap:var(--sp-4); align-items:center;"><i class="fa-solid fa-wave-square"></i> Analisar</button>
                        </div>
                    </div>
                    <div id="adj-audio-diag-body" class="adjustments-section-body" style="${isDiagOpen ? '' : 'display:none;'}">${cachedDiag ? this._audioDiagResultInner(cachedDiag) : diagEmptyInner}</div>
                </div>
            `;

            const alvoAoVivo = isAudioTrack ? clip : partnerAudioClip;
            const efeitosAlvo = (alvoAoVivo && Array.isArray(alvoAoVivo.effects)) ? alvoAoVivo.effects : [];
            const eqVals = Object.assign({}, this._audioAoVivoDefaults("audio_eq"), efeitosAlvo.find(e => e.type === "audio_eq") || {});
            const dynVals = Object.assign({}, this._audioAoVivoDefaults("audio_dynamics"), efeitosAlvo.find(e => e.type === "audio_dynamics") || {});
            const eqDisabled = eqVals.disabled === true;
            const dynDisabled = dynVals.disabled === true;
            const ppAoVivo = this._playerAudioAoVivo();
            const aoVivoOk = !!ppAoVivo;
            const gatePossivel = aoVivoOk && this._suportaAudioWorklet();
            const gatePronto = gatePossivel && typeof ppAoVivo.gateAoVivoDisponivel === "function" && ppAoVivo.gateAoVivoDisponivel() === true;
            const avisoSemWebAudio = `<div style="margin:var(--sp-4) 0; padding:var(--sp-6) var(--sp-8); border-radius:4px; background:var(--t-tint-2, rgba(234,179,8,0.1)); border:1px solid var(--t-line-strong, rgba(234,179,8,0.25)); color:#facc15; font-size:var(--fs-10);">Ajustes de áudio ao vivo indisponíveis (WebAudio ausente).</div>`;
            const gateAviso = `<div style="margin:var(--sp-4) 0; padding:var(--sp-6) var(--sp-8); border-radius:4px; background:var(--t-tint-2, rgba(234,179,8,0.1)); border:1px solid var(--t-line-strong, rgba(234,179,8,0.25)); color:#facc15; font-size:var(--fs-10);">Gate indisponível (AudioWorklet ausente).</div>`;
            const gateNota = `<div style="font-size:var(--fs-9); color:var(--text-muted); padding:var(--sp-2) 0 var(--sp-4);">Gate ainda não carregou.</div>`;

            const linhaAoVivo = (attr, prop, rotulo, min, max, step, val) => {
                const disp = this._formatarValorAudioAoVivo(prop, val);
                return `<div class="adjustments-row" data-control-id="${prop}"><label>${rotulo}${this._slotExplica(this._chaveExplicaControle(prop))}</label><div class="control-wrap"><input type="range" ${attr}="${prop}" min="${min}" max="${max}" step="${step}" value="${val}" data-tooltip="${rotulo}: ${disp}"><span class="value-disp">${disp}</span></div></div>`;
            };

            const isEqOpen = states["audio_eq"] !== false;
            const isEqMod = this._isSectionModified(clip, "audio_eq");
            audioEqHTML = `
                <div class="adjustments-section" data-section-id="audio_eq">
                    <div class="adjustments-section-header" data-section-toggle="audio_eq">
                        <div class="adj-header-left">
                            <span class="adj-drag-handle" title="Arraste para reordenar"><i class="fa-solid fa-grip-vertical"></i></span>
                            <i class="fa-solid fa-chevron-right adj-collapse-chevron ${isEqOpen ? 'open' : ''}"></i>
                            <span class="adj-title-text"><i class="fa-solid fa-sliders"></i> Equalizador</span>
                            ${isEqMod ? '<span class="adj-modified-dot" title="Ajustes modificados"></span>' : ''}
                        </div>
                        ${aoVivoOk ? `<div class="adj-header-actions" onclick="event.stopPropagation()"><button class="btn-adj-bypass" data-section="audio_eq" data-tooltip="${eqDisabled ? 'Ativar equalizador' : 'Desativar equalizador'}" style="color:${eqDisabled ? 'var(--text-muted)' : 'var(--accent)'};"><i class="fa-solid ${eqDisabled ? 'fa-eye-slash' : 'fa-eye'}"></i></button><button class="btn-adj-reset" data-section="audio_eq" data-tooltip="Resetar equalizador"><i class="fa-solid fa-arrow-rotate-left"></i></button></div>` : ''}
                    </div>
                    <div class="adjustments-section-body" style="${isEqOpen ? '' : 'display:none;'} opacity:${aoVivoOk && eqDisabled ? 0.4 : 1};">${aoVivoOk ? (linhaAoVivo("data-aeq", "hpf", "HPF", 0, 300, 10, Math.round(eqVals.hpf)) + linhaAoVivo("data-aeq", "low", "Graves", -12, 12, 0.5, Number(eqVals.low)) + linhaAoVivo("data-aeq", "mid", "Médios", -12, 12, 0.5, Number(eqVals.mid)) + linhaAoVivo("data-aeq", "high", "Agudos", -12, 12, 0.5, Number(eqVals.high))) : avisoSemWebAudio}</div>
                </div>
            `;

            const isDynOpen = states["audio_dynamics"] !== false;
            const isDynMod = this._isSectionModified(clip, "audio_dynamics");
            audioDynamicsHTML = `
                <div class="adjustments-section" data-section-id="audio_dynamics">
                    <div class="adjustments-section-header" data-section-toggle="audio_dynamics">
                        <div class="adj-header-left">
                            <span class="adj-drag-handle" title="Arraste para reordenar"><i class="fa-solid fa-grip-vertical"></i></span>
                            <i class="fa-solid fa-chevron-right adj-collapse-chevron ${isDynOpen ? 'open' : ''}"></i>
                            <span class="adj-title-text"><i class="fa-solid fa-compress"></i> Dinâmica</span>
                            ${isDynMod ? '<span class="adj-modified-dot" title="Ajustes modificados"></span>' : ''}
                        </div>
                        ${aoVivoOk ? `<div class="adj-header-actions" onclick="event.stopPropagation()"><button class="btn-adj-bypass" data-section="audio_dynamics" data-tooltip="${dynDisabled ? 'Ativar dinâmica' : 'Desativar dinâmica'}" style="color:${dynDisabled ? 'var(--text-muted)' : 'var(--accent)'};"><i class="fa-solid ${dynDisabled ? 'fa-eye-slash' : 'fa-eye'}"></i></button><button class="btn-adj-reset" data-section="audio_dynamics" data-tooltip="Resetar dinâmica"><i class="fa-solid fa-arrow-rotate-left"></i></button></div>` : ''}
                    </div>
                    <div class="adjustments-section-body" style="${isDynOpen ? '' : 'display:none;'} opacity:${aoVivoOk && dynDisabled ? 0.4 : 1};">${aoVivoOk ? ((gatePossivel ? linhaAoVivo("data-adyn", "gate_db", "Gate", -90, -20, 1, Math.round(dynVals.gate_db)) + (gatePronto ? '' : gateNota) : gateAviso) + linhaAoVivo("data-adyn", "comp_ratio", "Razão", 1, 20, 0.5, Number(dynVals.comp_ratio)) + linhaAoVivo("data-adyn", "comp_thresh_db", "Limiar", -60, 0, 1, Math.round(dynVals.comp_thresh_db)) + linhaAoVivo("data-adyn", "makeup_db", "Ganho", -12, 12, 0.5, Number(dynVals.makeup_db))) : avisoSemWebAudio}</div>
                </div>
            `;

            const alvoRender = isAudioTrack ? clip : partnerAudioClip;
            const efeitoRender = (Array.isArray(alvoRender.effects) ? alvoRender.effects : []).find(e => e && e.type === "audio_render") || null;
            const opcoesIniciais = this._opcoesDeEfeitoAudioRender(efeitoRender);
            const presetInicial = this._presetDeOpcoesAudioRender(opcoesIniciais) || "custom";
            const isArOpen = states["audio_render"] !== false;
            const isArMod = this._isSectionModified(clip, "audio_render");
            const mostrarExpAr = this._lerMostrarExplicacoesAudioRender();
            const optSel = (valor, rotulo, atual) => `<option value="${valor}"${String(atual) === String(valor) ? " selected" : ""}>${rotulo}</option>`;
            const caixaPasso = (id, rotulo, marcado, explicaChaves, ctrlId) => `
                <div class="adjustments-row adj-ar-passo-row" data-control-id="${ctrlId || id}">
                    <label class="adj-ar-check-label">
                        <input id="${id}" type="checkbox" ${marcado ? "checked" : ""} style="accent-color: var(--accent); margin:0; cursor:pointer;">
                        <span>${rotulo}${this._slotExplica(explicaChaves)}</span>
                    </label>
                </div>
            `;

            const iaDbInicial = isFinite(Number(opcoesIniciais.denoise_ia_db)) ? Number(opcoesIniciais.denoise_ia_db) : 12;
            const iaMixInicial = isFinite(Number(opcoesIniciais.denoise_ia_mix)) ? Math.round(Number(opcoesIniciais.denoise_ia_mix)) : 100;
            const iaSemLimInicial = opcoesIniciais.denoise_ia_sem_limite === true;
            const lufsInicial = isFinite(Number(opcoesIniciais.lufs)) ? Number(opcoesIniciais.lufs) : -16;
            const tetoInicial = isFinite(Number(opcoesIniciais.teto)) ? Number(opcoesIniciais.teto) : -1.5;
            const fmtLufs = (v) => `${Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} LUFS`;
            const fmtTeto = (v) => `${Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} dBTP`;

            audioRenderHTML = `
                <div class="adjustments-section${mostrarExpAr ? "" : " adj-ar-hide-help"}" data-section-id="audio_render">
                    <div class="adjustments-section-header" data-section-toggle="audio_render">
                        <div class="adj-header-left">
                            <span class="adj-drag-handle" title="Arraste para reordenar"><i class="fa-solid fa-grip-vertical"></i></span>
                            <i class="fa-solid fa-chevron-right adj-collapse-chevron ${isArOpen ? 'open' : ''}"></i>
                            <span class="adj-title-text"><i class="fa-solid fa-file-audio"></i> Tratamento <span class="adj-ar-titulo-sufixo">gera arquivo</span></span>
                            ${isArMod ? '<span class="adj-modified-dot" title="Ajustes modificados"></span>' : ''}
                        </div>
                        <div class="adj-header-actions" onclick="event.stopPropagation()">
                            <button type="button" id="btn-adj-ar-toggle-help" class="adj-ar-help-toggle-btn${mostrarExpAr ? " active" : ""}" aria-pressed="${mostrarExpAr ? "true" : "false"}" title="${mostrarExpAr ? "Ocultar textos explicativos" : "Mostrar textos explicativos"}">
                                <i class="fa-solid fa-circle-info"></i><span>Explicações</span>
                            </button>
                        </div>
                    </div>
                    <div class="adjustments-section-body" style="${isArOpen ? '' : 'display:none;'}">
                        <div class="adjustments-row" data-control-id="ar_preset">
                            <label>Preset${this._slotExplica("presets resgate_estourado")}</label>
                            <div class="control-wrap">
                                <select id="adj-ar-preset" class="nle-select">
                                    ${optSel("resgate_estourado", "Resgate de captação estourada", presetInicial)}
                                    ${optSel("so_entrega", "Só entrega", presetInicial)}
                                    ${optSel("ambiencia_preservada", "Ambiência preservada", presetInicial)}
                                    ${optSel("previa_rapida", "Prévia rápida", presetInicial)}
                                    ${optSel("resgate_ia", "Resgate estourado com IA (lento)", presetInicial)}
                                    ${optSel("voz_limpa_ia", "Voz limpa com IA (lento)", presetInicial)}
                                    ${optSel("custom", "Personalizado", presetInicial)}
                                </select>
                            </div>
                        </div>
                        <div class="adj-ar-grupo" data-ar-grupo="passos">
                        <div class="adj-ar-grupo-titulo">Passos</div>
                        ${caixaPasso("adj-ar-reparo", "Reparo de clipping (adeclip + adeclick)", opcoesIniciais.reparo, "reparo_clipping adeclip adeclick", "ar_reparo")}
                        ${caixaPasso("adj-ar-ia", "Limpeza de ruído por IA (DPDFNet)", opcoesIniciais.ia === true, "denoise_ia", "ar_ia")}
                        <div id="adj-ar-ia-sliders" class="adj-ar-subsliders adj-ar-subsliders-ia" style="${opcoesIniciais.ia ? '' : 'display:none;'}">
                            <div class="adj-ar-slider-block" data-control-id="ar_ia_db">
                                <div class="adj-ar-slider-head">
                                    <span class="adj-ar-slider-lbl">Força da limpeza${this._slotExplica("atenuacao denoise_ia")}</span>
                                    <span id="adj-ar-ia-db-val" class="adj-ar-slider-val">${iaSemLimInicial ? "Máx." : `${iaDbInicial} dB`}</span>
                                </div>
                                <input id="adj-ar-ia-db" class="adj-ar-slider-input" type="range" min="6" max="18" step="1" value="${iaDbInicial}" ${iaSemLimInicial ? "disabled" : ""}>
                                <div id="adj-ar-ia-db-desc" class="adj-ar-slider-desc adj-ar-help-text">${this._descreverForcaIa(iaDbInicial, iaSemLimInicial)}</div>
                            </div>
                            <label class="adj-ar-check-label adj-ar-subcheck">
                                <input id="adj-ar-ia-sem-limite" type="checkbox" ${iaSemLimInicial ? "checked" : ""} style="accent-color: var(--accent); margin:0; cursor:pointer;">
                                <span>Remover limite (máximo — remove ambiência)${this._slotExplica("atenuacao")}</span>
                            </label>
                            <div class="adj-ar-slider-block" data-control-id="ar_ia_mix">
                                <div class="adj-ar-slider-head">
                                    <span class="adj-ar-slider-lbl">Mistura (Original ↔ IA)${this._slotExplica("mistura_ia denoise_ia")}</span>
                                    <span id="adj-ar-ia-mix-val" class="adj-ar-slider-val">${iaMixInicial}%</span>
                                </div>
                                <input id="adj-ar-ia-mix" class="adj-ar-slider-input" type="range" min="0" max="100" step="5" value="${iaMixInicial}">
                                <div id="adj-ar-ia-mix-desc" class="adj-ar-slider-desc adj-ar-help-text">${this._descreverMixIa(iaMixInicial)}</div>
                            </div>
                        </div>
                        ${caixaPasso("adj-ar-fala", "Nivelar fala (speechnorm)", opcoesIniciais.fala, "speechnorm nivelar_fala", "ar_fala")}
                        <div class="adjustments-row adj-ar-loudnorm-row" data-control-id="ar_loudnorm">
                            <label class="adj-ar-check-label">
                                <input id="adj-ar-loudnorm" type="checkbox" ${opcoesIniciais.loudnorm ? "checked" : ""} style="accent-color: var(--accent); margin:0; cursor:pointer;">
                                <span>Loudness alvo${this._slotExplica("loudnorm lufs alvo_loudness")}</span>
                            </label>
                        </div>
                        <div id="adj-ar-loudnorm-sliders" class="adj-ar-subsliders" style="${opcoesIniciais.loudnorm ? '' : 'display:none;'}">
                            <div class="adj-ar-slider-block" data-control-id="ar_lufs">
                                <div class="adj-ar-slider-head">
                                    <span class="adj-ar-slider-lbl">Volume alvo</span>
                                    <span id="adj-ar-lufs-val" class="adj-ar-slider-val">${fmtLufs(lufsInicial)}</span>
                                </div>
                                <input id="adj-ar-lufs" class="adj-ar-slider-input" type="range" min="-24" max="-12" step="0.5" value="${lufsInicial}">
                                <div class="adj-ar-lufs-pills">
                                    <button type="button" class="adj-ar-pill-btn${Math.abs(lufsInicial - (-23)) < 0.1 ? " active" : ""}" data-ar-lufs-preset="-23">-23 TV</button>
                                    <button type="button" class="adj-ar-pill-btn${Math.abs(lufsInicial - (-16)) < 0.1 ? " active" : ""}" data-ar-lufs-preset="-16">-16 Web</button>
                                    <button type="button" class="adj-ar-pill-btn${Math.abs(lufsInicial - (-14)) < 0.1 ? " active" : ""}" data-ar-lufs-preset="-14">-14 YT</button>
                                </div>
                                <div id="adj-ar-lufs-desc" class="adj-ar-slider-desc adj-ar-help-text">${this._descreverLoudnessAlvo(lufsInicial)}</div>
                            </div>
                            <div class="adj-ar-slider-block" data-control-id="ar_teto">
                                <div class="adj-ar-slider-head">
                                    <span class="adj-ar-slider-lbl">Teto de pico${this._slotExplica("dbtp true_peak_db teto_dbtp")}</span>
                                    <span id="adj-ar-teto-val" class="adj-ar-slider-val">${fmtTeto(tetoInicial)}</span>
                                </div>
                                <input id="adj-ar-teto" class="adj-ar-slider-input" type="range" min="-3" max="-0.5" step="0.5" value="${tetoInicial}">
                                <div id="adj-ar-teto-desc" class="adj-ar-slider-desc adj-ar-help-text">Margem de segurança contra distorção em MP4/AAC (recomendado: -1,5 dBTP).</div>
                            </div>
                        </div>
                        ${caixaPasso("adj-ar-limitador", "Teto de pico (alimiter)", opcoesIniciais.limitador, "alimiter limitador", "ar_limitador")}
                        </div>
                        <div class="adj-ar-grupo" data-ar-grupo="motor">
                        <div class="adj-ar-grupo-titulo">Motor</div>
                        <div class="adjustments-row" data-control-id="ar_motor">
                            <label class="adj-ar-motor-rotulo">Motor</label>
                            <div class="control-wrap adj-ar-motor-opcoes" role="radiogroup" aria-label="Motor">
                                <label><input type="radio" name="adj-ar-motor" value="local" checked> Local</label>
                                <label data-motor-auphonic style="opacity:0.45; cursor:not-allowed;" title="Consultando a cota no servidor..."><input type="radio" name="adj-ar-motor" value="auphonic" disabled> Auphonic${this._slotExplica("auphonic nuvem_auphonic")}</label>
                                <label style="opacity:0.45; cursor:not-allowed;" title="Disponível na Etapa 6"><input type="radio" name="adj-ar-motor" value="daw" disabled> DAW</label>
                            </div>
                        </div>
                        <div id="adj-ar-cota-out"></div>
                        <div id="adj-ar-nuvem-wrap" style="display:none;">
                            <button type="button" id="adj-ar-nuvem-toggle" style="background:none; border:none; padding:var(--sp-4) 0; color:var(--color-violet); cursor:pointer; font-size:var(--fs-10); display:flex; gap:var(--sp-4); align-items:center;"><i id="adj-ar-nuvem-seta" class="fa-solid fa-chevron-right"></i> Ajustes da nuvem${this._slotExplica("ajustes_nuvem auphonic_nuvem")}<span id="adj-ar-nuvem-badge" style="color:#facc15;"></span></button>
                            <div id="adj-ar-nuvem-out" style="display:none;"></div>
                        </div>
                        <div class="adj-ar-help-text adj-ar-nota">Local roda ffmpeg offline, sem custo. Auphonic usa sua cota mensal na nuvem. Enviar para DAW chega na Etapa 6.</div>
                        </div>
                        <div class="adj-ar-grupo" data-ar-grupo="gerar">
                        <div class="adj-ar-grupo-titulo">Gerar</div>
                        <div id="adj-ar-estimativa" class="adj-ar-estimativa"></div>
                        <div id="adj-ar-aviso-ia" class="adj-ar-aviso" style="display:none;">Este preset usa IA: o render pode levar vários minutos, não segundos. Vale começar pelo 'Prever 15 s' para ouvir o resultado antes de aplicar o trecho todo.</div>
                        ${(() => {
                            const catSemFala = this._categoriaAudioSemFala(alvoRender || clip);
                            const forcarSalvo = this._estadoForcarDenoise((alvoRender || clip).id);
                            const mostrarForcarDenoise = Boolean((catSemFala || forcarSalvo.revelado) && this._opcoesTemDenoise(opcoesIniciais, presetInicial));
                            return `<div id="adj-ar-forcar-denoise-wrap" class="adjustments-row adj-ar-passo-row" data-control-id="ar_forcar_denoise" data-fora-de-contexto="${mostrarForcarDenoise ? '0' : '1'}" style="${mostrarForcarDenoise ? '' : 'display:none;'}">
                            <label class="adj-ar-check-label" title="Libera denoise manualmente em mídias marcadas como trilha, efeito, ambiente ou room_tone">
                                <input id="adj-ar-forcar-denoise" type="checkbox" ${mostrarForcarDenoise && forcarSalvo.marcado ? "checked" : ""} style="accent-color: var(--accent); margin:0; cursor:pointer;">
                                <span>Forçar denoise em mídia sem fala${catSemFala ? ` (${this._audioDiagEsc(catSemFala)})` : ''}</span>
                            </label>
                        </div>`;
                        })()}
                        <div class="adj-ar-acoes">
                            <button type="button" id="adj-ar-previa" class="adj-ar-btn" title="Processa só 15 s a partir do In do clipe, para decidir antes de comprometer o trecho todo"><i class="fa-solid fa-play"></i> Prever 15 s</button>
                            <button type="button" id="adj-ar-aplicar" class="adj-ar-btn adj-ar-btn-aplicar" title="Entra numa fila de render e grava um WAV tratado; o original nunca é tocado"><i class="fa-solid fa-gears"></i> Aplicar</button>
                        </div>
                        <div id="adj-ar-previa-out"></div>
                        <div class="adj-ar-help-text adj-ar-nota">Diferente dos ajustes ao vivo (mudam na hora), o Aplicar entra numa fila: os números "depois" só aparecem quando o render termina.</div>
                        </div>
                    </div>
                </div>
            `;

            const isResOpen = states["audio_render_resultado"] !== false;
            const isResMod = this._isSectionModified(clip, "audio_render_resultado");
            audioResultadoHTML = `
                <div class="adjustments-section" data-section-id="audio_render_resultado">
                    <div class="adjustments-section-header" data-section-toggle="audio_render_resultado">
                        <div class="adj-header-left">
                            <span class="adj-drag-handle" title="Arraste para reordenar"><i class="fa-solid fa-grip-vertical"></i></span>
                            <i class="fa-solid fa-chevron-right adj-collapse-chevron ${isResOpen ? 'open' : ''}"></i>
                            <span class="adj-title-text"><i class="fa-solid fa-chart-column"></i> Resultado</span>
                            ${isResMod ? '<span class="adj-modified-dot" title="Ajustes modificados"></span>' : ''}
                        </div>
                    </div>
                    <div id="adj-ar-resultado-body" data-alvo="${alvoRender.id}" class="adjustments-section-body" style="${isResOpen ? '' : 'display:none;'}">
                        ${this._audioResultadoInner(efeitoRender, alvoRender.id)}
                    </div>
                </div>
            `;

            const clampedLevel = Math.max(0, Math.min(NIVEL_MAXIMO_CLIPE, Number.isFinite(Number(level)) ? Number(level) : 1.0));
            const isVolOpen = states["volume"] !== false;
            const isVolMod = this._isSectionModified(clip, "volume");
            const alvoAudio = isAudioTrack ? clip : partnerAudioClip;
            const alvoAudioStartF = alvoAudio ? (alvoAudio.timelineStartFrame !== undefined ? alvoAudio.timelineStartFrame : Math.round((alvoAudio.timeline_start || 0) * fps)) : clipStartFrame;
            const alvoAudioRelS = Math.max(0, (TIMELINE_STATE.playheadFrame - alvoAudioStartF) / fps);
            const kfVolAtPlayhead = alvoAudio ? getKeyframeAt(alvoAudio, "volume", alvoAudioRelS) : null;
            const temKfVol = alvoAudio ? hasKeyframes(alvoAudio, "volume") : false;
            const temKfNiv = !!(alvoAudio && alvoAudio.keyframes && Array.isArray(alvoAudio.keyframes.volume_nivelador) && alvoAudio.keyframes.volume_nivelador.length > 0);
            const duckDesatualizado = (alvoAudio && typeof duckingEstaDesatualizado === "function")
                ? duckingEstaDesatualizado(alvoAudio, STATE.activeTimelineCuts || [], fps)
                : false;
            const diamondVolClass = "fa-solid fa-diamond";
            const diamondVolStateClass = kfVolAtPlayhead ? "is-at-playhead" : (temKfVol ? "has-points" : "");
            const duckPreview = alvoAudio ? this._resolverClipesVozDucking(alvoAudio) : { clips: [], trackIds: [] };
            const duckTip = duckPreview.trackIds.length > 0
                ? `Gera curva de redução sob as falas de: ${duckPreview.trackIds.join(", ")} (altere o papel Voz no cabeçalho da pista)`
                : "Gera curva de redução de volume sob as falas de outras pistas de áudio (marque uma pista como Voz no cabeçalho)";
            volumeHTML = `
                <div class="adjustments-section" data-section-id="volume">
                    <div class="adjustments-section-header" data-section-toggle="volume">
                        <div class="adj-header-left">
                            <span class="adj-drag-handle" title="Arraste para reordenar"><i class="fa-solid fa-grip-vertical"></i></span>
                            <i class="fa-solid fa-chevron-right adj-collapse-chevron ${isVolOpen ? 'open' : ''}"></i>
                            <span class="adj-title-text"><i class="fa-solid fa-volume-high"></i> Áudio / Volume</span>
                            ${isVolMod ? '<span class="adj-modified-dot" title="Ajustes modificados"></span>' : ''}
                        </div>
                        <div class="adj-header-actions" onclick="event.stopPropagation()">
                            <button class="btn-adj-bypass" data-section="volume" data-tooltip="${volDisabled ? 'Ativar volume' : 'Desativar volume'}" style="color:${volDisabled ? 'var(--text-muted)' : 'var(--accent)'};"><i class="fa-solid ${volDisabled ? 'fa-eye-slash' : 'fa-eye'}"></i></button>
                            <button class="btn-adj-reset" data-section="volume" data-tooltip="Resetar volume"><i class="fa-solid fa-arrow-rotate-left"></i></button>
                        </div>
                    </div>
                    <div class="adjustments-section-body" style="${isVolOpen ? '' : 'display:none;'} opacity:${volDisabled ? 0.4 : 1}; pointer-events:${volDisabled ? 'none' : 'auto'}; transition:opacity 0.2s;">
                        <div class="adjustments-row has-keyframing" data-control-id="vol_level">
                            <label>Nível</label>
                            <div class="control-wrap audio-vol-control-wrap">
                                <span class="audio-vol-fader"><input id="adj-volume-slider" type="range" min="0" max="100" step="0.1" value="${nivelParaCurso(clampedLevel).toFixed(1)}" aria-label="Volume do clipe" aria-valuetext="${formatarNivelDb(clampedLevel)}" data-tooltip="${dicaVolume(clampedLevel)}"></span>
                                <span class="value-disp audio-vol-disp${clampedLevel > 1 ? ' is-reforco' : ''}">${formatarNivelDb(clampedLevel)}</span>
                                <button type="button" id="btn-vol-kf-diamond" class="btn-kf-diamond ${diamondVolStateClass}" data-tooltip="${kfVolAtPlayhead ? 'Remover keyframe de volume neste instante' : 'Adicionar keyframe de volume neste instante'}"><i class="${diamondVolClass}"></i></button>
                            </div>
                        </div>
                        <div class="audio-auto-panel" data-control-id="vol_automacao">
                            <div class="audio-auto-strip">
                                <span class="audio-auto-item">
                                    <button type="button" id="btn-audio-ducking" class="btn-audio-auto btn-audio-auto-duck" data-tooltip="${escapeHtml(duckTip)}">
                                        <i class="fa-solid fa-microphone-lines"></i>
                                        <span class="audio-auto-label">Abaixar sob a voz</span>
                                    </button>
                                    <button type="button" id="btn-audio-limpar-volume" class="btn-audio-auto-clear" ${temKfVol ? '' : 'disabled'} data-tooltip="Limpar faixa de automação de volume">
                                        <i class="fa-solid fa-xmark"></i>
                                    </button>
                                </span>
                                <span class="audio-auto-item">
                                    <button type="button" id="btn-audio-nivelador" class="btn-audio-auto btn-audio-auto-niv" data-tooltip="Gera curva de nivelamento por RMS das falas deste clipe (não é LUFS)">
                                        <i class="fa-solid fa-wave-square"></i>
                                        <span class="audio-auto-label">Nivelar falas</span>
                                    </button>
                                    <button type="button" id="btn-audio-limpar-nivelador" class="btn-audio-auto-clear" ${temKfNiv ? '' : 'disabled'} data-tooltip="Limpar faixa do nivelador">
                                        <i class="fa-solid fa-xmark"></i>
                                    </button>
                                </span>
                            </div>
                            <div class="audio-auto-meta">
                                <span class="audio-auto-note"><i class="fa-solid fa-circle-info"></i> RMS por frase — não é LUFS</span>
                                ${duckDesatualizado ? '<span id="badge-audio-ducking-desatualizado" class="badge-audio-desatualizado" data-tooltip="Um clipe de voz mudou de posição, corte ou velocidade após gerar o ducking"><i class="fa-solid fa-triangle-exclamation"></i> Desatualizado</span>' : ''}
                            </div>
                        </div>
                    </div>
                </div>
            `;
        }

        // Seção Transformação
        const isTfOpen = states["transform"] !== false;
        const isTfMod = this._isSectionModified(clip, "transform");
        const transformHTML = `
            <div class="adjustments-section" data-section-id="transform">
                <div class="adjustments-section-header" data-section-toggle="transform">
                    <div class="adj-header-left">
                        <span class="adj-drag-handle" title="Arraste para reordenar"><i class="fa-solid fa-grip-vertical"></i></span>
                        <i class="fa-solid fa-chevron-right adj-collapse-chevron ${isTfOpen ? 'open' : ''}"></i>
                        <span class="adj-title-text"><i class="fa-solid fa-arrows-up-down-left-right"></i> Transformações</span>
                        ${isTfMod ? '<span class="adj-modified-dot" title="Ajustes modificados"></span>' : ''}
                    </div>
                    <div class="adj-header-actions" onclick="event.stopPropagation()">
                        <button class="btn-adj-bypass" data-section="transform" data-tooltip="${tfDisabled ? 'Ativar transformações' : 'Desativar transformações'}" style="color:${tfDisabled ? 'var(--text-muted)' : 'var(--accent)'};"><i class="fa-solid ${tfDisabled ? 'fa-eye-slash' : 'fa-eye'}"></i></button>
                        <button class="btn-adj-reset" data-section="transform" data-tooltip="Resetar transformações"><i class="fa-solid fa-arrow-rotate-left"></i></button>
                    </div>
                </div>
                <div class="adjustments-section-body" style="${isTfOpen ? '' : 'display:none;'} opacity:${tfDisabled ? 0.4 : 1}; pointer-events:${tfDisabled ? 'none' : 'auto'}; transition:opacity 0.2s;">
                    <div class="adjustments-row has-keyframing" data-control-id="x">
                        <label>Posição X</label>
                        <div class="control-wrap" style="display:flex; align-items:center; gap:var(--sp-4); flex:1;">
                            <input type="range" data-prop="x" min="-100" max="100" value="${roundVal(x)}" data-tooltip="Posição X: ${roundVal(x)}%" style="flex:1;">
                            <span class="value-disp" style="min-width:35px; text-align:right;">${roundVal(x)}%</span>
                            ${this._renderKeyframeControl(clip, "x", relTimeS)}
                        </div>
                    </div>
                    <div class="adjustments-row has-keyframing" data-control-id="y">
                        <label>Posição Y</label>
                        <div class="control-wrap" style="display:flex; align-items:center; gap:var(--sp-4); flex:1;">
                            <input type="range" data-prop="y" min="-100" max="100" value="${roundVal(y)}" data-tooltip="Posição Y: ${roundVal(y)}%" style="flex:1;">
                            <span class="value-disp" style="min-width:35px; text-align:right;">${roundVal(y)}%</span>
                            ${this._renderKeyframeControl(clip, "y", relTimeS)}
                        </div>
                    </div>
                    <div class="adjustments-row has-keyframing" data-control-id="scale">
                        <label>Escala</label>
                        <div class="control-wrap" style="display:flex; align-items:center; gap:var(--sp-4); flex:1;">
                            <input type="range" data-prop="scale" min="50" max="300" value="${roundVal(scale * 100)}" data-tooltip="Escala: ${roundVal(scale * 100)}%" style="flex:1;">
                            <span class="value-disp" style="min-width:35px; text-align:right;">${roundVal(scale * 100)}%</span>
                            ${this._renderKeyframeControl(clip, "scale", relTimeS)}
                        </div>
                    </div>
                    <div class="adjustments-row has-keyframing" data-control-id="rotation">
                        <label>Rotação</label>
                        <div class="control-wrap" style="display:flex; align-items:center; gap:var(--sp-4); flex:1;">
                            <input type="range" data-prop="rotation" min="-180" max="180" value="${roundVal(rotation)}" data-tooltip="Rotação: ${roundVal(rotation)}°" style="flex:1;">
                            <span class="value-disp" style="min-width:35px; text-align:right;">${roundVal(rotation)}°</span>
                            ${this._renderKeyframeControl(clip, "rotation", relTimeS)}
                        </div>
                    </div>
                    <div class="adjustments-row has-keyframing" data-control-id="opacity">
                        <label>Opacidade</label>
                        <div class="control-wrap" style="display:flex; align-items:center; gap:var(--sp-4); flex:1;">
                            <input type="range" data-prop="opacity" min="0" max="100" value="${roundVal(opacity * 100)}" data-tooltip="Opacidade: ${roundVal(opacity * 100)}%" style="flex:1;">
                            <span class="value-disp" style="min-width:35px; text-align:right;">${roundVal(opacity * 100)}%</span>
                            ${this._renderKeyframeControl(clip, "opacity", relTimeS)}
                        </div>
                    </div>
                    <div class="adjustments-row" data-control-id="blend_mode">
                        <label>Mesclagem</label>
                        <div class="control-wrap" style="flex:1;">
                            <select id="adj-blend-mode" class="nle-select" style="width:100%; height:24px; font-size:var(--fs-11); background:rgba(0,0,0,0.3); border:1px solid var(--border-glass); color:#fff; border-radius:4px; padding:0 var(--sp-4);">
                                <option value="normal" ${blendMode === 'normal' ? 'selected' : ''}>Normal</option>
                                <option value="multiply" ${blendMode === 'multiply' ? 'selected' : ''}>Multiplicação (Multiply)</option>
                                <option value="screen" ${blendMode === 'screen' ? 'selected' : ''}>Divisão / Tela (Screen)</option>
                                <option value="overlay" ${blendMode === 'overlay' ? 'selected' : ''}>Sobreposição (Overlay)</option>
                                <option value="darken" ${blendMode === 'darken' ? 'selected' : ''}>Escurecer (Darken)</option>
                                <option value="lighten" ${blendMode === 'lighten' ? 'selected' : ''}>Clarear (Lighten)</option>
                                <option value="soft-light" ${blendMode === 'soft-light' || blendMode === 'softlight' ? 'selected' : ''}>Luz Suave (Soft Light)</option>
                                <option value="difference" ${blendMode === 'difference' ? 'selected' : ''}>Diferença (Difference)</option>
                            </select>
                        </div>
                    </div>
                </div>
            </div>
        `;

        // Seção Recorte (Crop)
        const isCropOpen = states["crop"] !== false;
        const isCropMod = this._isSectionModified(clip, "crop");
        const cropHTML = `
            <div class="adjustments-section" data-section-id="crop">
                <div class="adjustments-section-header" data-section-toggle="crop">
                    <div class="adj-header-left">
                        <span class="adj-drag-handle" title="Arraste para reordenar"><i class="fa-solid fa-grip-vertical"></i></span>
                        <i class="fa-solid fa-chevron-right adj-collapse-chevron ${isCropOpen ? 'open' : ''}"></i>
                        <span class="adj-title-text"><i class="fa-solid fa-scissors"></i> Recorte (Crop)</span>
                        ${isCropMod ? '<span class="adj-modified-dot" title="Ajustes modificados"></span>' : ''}
                    </div>
                    <div class="adj-header-actions" onclick="event.stopPropagation()">
                        <button class="btn-adj-bypass" data-section="crop" data-tooltip="${cropDisabled ? 'Ativar recorte' : 'Desativar recorte'}" style="color:${cropDisabled ? 'var(--text-muted)' : 'var(--accent)'};"><i class="fa-solid ${cropDisabled ? 'fa-eye-slash' : 'fa-eye'}"></i></button>
                        <button class="btn-adj-reset" data-section="crop" data-tooltip="Resetar recorte"><i class="fa-solid fa-arrow-rotate-left"></i></button>
                    </div>
                </div>
                <div class="adjustments-section-body" style="${isCropOpen ? '' : 'display:none;'} opacity:${cropDisabled ? 0.4 : 1}; pointer-events:${cropDisabled ? 'none' : 'auto'}; transition:opacity 0.2s;">
                    <div class="adjustments-row" data-control-id="left">
                        <label>Esquerda</label>
                        <div class="control-wrap">
                            <input type="range" data-crop="left" min="0" max="90" value="${roundVal(cropLeft)}" data-tooltip="Recorte Esquerda: ${roundVal(cropLeft)}%">
                            <span class="value-disp">${roundVal(cropLeft)}%</span>
                        </div>
                    </div>
                    <div class="adjustments-row" data-control-id="right">
                        <label>Direita</label>
                        <div class="control-wrap">
                            <input type="range" data-crop="right" min="0" max="90" value="${roundVal(cropRight)}" data-tooltip="Recorte Direita: ${roundVal(cropRight)}%">
                            <span class="value-disp">${roundVal(cropRight)}%</span>
                        </div>
                    </div>
                    <div class="adjustments-row" data-control-id="top">
                        <label>Topo</label>
                        <div class="control-wrap">
                            <input type="range" data-crop="top" min="0" max="90" value="${roundVal(cropTop)}" data-tooltip="Recorte Topo: ${roundVal(cropTop)}%">
                            <span class="value-disp">${roundVal(cropTop)}%</span>
                        </div>
                    </div>
                    <div class="adjustments-row" data-control-id="bottom">
                        <label>Base</label>
                        <div class="control-wrap">
                            <input type="range" data-crop="bottom" min="0" max="90" value="${roundVal(cropBottom)}" data-tooltip="Recorte Base: ${roundVal(cropBottom)}%">
                            <span class="value-disp">${roundVal(cropBottom)}%</span>
                        </div>
                    </div>
                </div>
            </div>
        `;

        // Seção Movimento (Ken Burns para fotos)
        const isKbOpen = states["ken_burns"] !== false;
        const isKbMod = this._isSectionModified(clip, "ken_burns");
        const kbHTML = `
            <div class="adjustments-section" data-section-id="ken_burns">
                <div class="adjustments-section-header" data-section-toggle="ken_burns">
                    <div class="adj-header-left">
                        <span class="adj-drag-handle" title="Arraste para reordenar"><i class="fa-solid fa-grip-vertical"></i></span>
                        <i class="fa-solid fa-chevron-right adj-collapse-chevron ${isKbOpen ? 'open' : ''}"></i>
                        <span class="adj-title-text"><i class="fa-solid fa-circle-nodes"></i> Movimento (Ken Burns)</span>
                        ${isKbMod ? '<span class="adj-modified-dot" title="Ajustes modificados"></span>' : ''}
                    </div>
                </div>
                <div class="adjustments-section-body" style="${isKbOpen ? '' : 'display:none;'}">
                    <div class="adjustments-row" data-control-id="kb_preset" style="margin-bottom:0;">
                        <select id="adj-kb-preset" class="nle-select" style="width:100%;">
                            <option value="none" ${kbPreset === 'none' ? 'selected' : ''}>Nenhum</option>
                            <option value="zoomIn" ${kbPreset === 'zoomIn' ? 'selected' : ''}>Zoom In</option>
                            <option value="zoomOut" ${kbPreset === 'zoomOut' ? 'selected' : ''}>Zoom Out</option>
                            <option value="panRight" ${kbPreset === 'panRight' ? 'selected' : ''}>Pan Direita →</option>
                            <option value="panLeft" ${kbPreset === 'panLeft' ? 'selected' : ''}>Pan Esquerda ←</option>
                        </select>
                    </div>
                </div>
            </div>
        `;

        // Seção Cores & Filtros
        const isColOpen = states["color"] !== false;
        const isColMod = this._isSectionModified(clip, "color");
        const colorHTML = `
            <div class="adjustments-section" data-section-id="color">
                <div class="adjustments-section-header" data-section-toggle="color">
                    <div class="adj-header-left">
                        <span class="adj-drag-handle" title="Arraste para reordenar"><i class="fa-solid fa-grip-vertical"></i></span>
                        <i class="fa-solid fa-chevron-right adj-collapse-chevron ${isColOpen ? 'open' : ''}"></i>
                        <span class="adj-title-text"><i class="fa-solid fa-palette"></i> Efeitos de Cor</span>
                        ${isColMod ? '<span class="adj-modified-dot" title="Ajustes modificados"></span>' : ''}
                    </div>
                    <div class="adj-header-actions" onclick="event.stopPropagation()">
                        <button class="btn-adj-bypass" data-section="color" data-tooltip="${colDisabled ? 'Ativar efeitos de cor' : 'Desativar efeitos de cor'}" style="color:${colDisabled ? 'var(--text-muted)' : 'var(--accent)'};"><i class="fa-solid ${colDisabled ? 'fa-eye-slash' : 'fa-eye'}"></i></button>
                        <button class="btn-adj-reset" data-section="color" data-tooltip="Resetar efeitos de cor"><i class="fa-solid fa-arrow-rotate-left"></i></button>
                    </div>
                </div>
                <div class="adjustments-section-body" style="${isColOpen ? '' : 'display:none;'} opacity:${colDisabled ? 0.4 : 1}; pointer-events:${colDisabled ? 'none' : 'auto'}; transition:opacity 0.2s;">
                    <div class="adjustments-row" data-control-id="brightness">
                        <label>Brilho</label>
                        <div class="control-wrap">
                            <input type="range" data-color="brightness" min="-100" max="100" value="${roundVal(brightness)}" data-tooltip="Brilho: ${roundVal(brightness)}%">
                            <span class="value-disp">${roundVal(brightness)}%</span>
                        </div>
                    </div>
                    <div class="adjustments-row" data-control-id="contrast">
                        <label>Contraste</label>
                        <div class="control-wrap">
                            <input type="range" data-color="contrast" min="-100" max="100" value="${roundVal(contrast)}" data-tooltip="Contraste: ${roundVal(contrast)}%">
                            <span class="value-disp">${roundVal(contrast)}%</span>
                        </div>
                    </div>
                    <div class="adjustments-row" data-control-id="saturation">
                        <label>Saturação</label>
                        <div class="control-wrap">
                            <input type="range" data-color="saturation" min="0" max="200" value="${roundVal(saturation)}" data-tooltip="Saturação: ${roundVal(saturation)}%">
                            <span class="value-disp">${roundVal(saturation)}%</span>
                        </div>
                    </div>
                    <div class="adjustments-row" data-control-id="hue">
                        <label>Matiz</label>
                        <div class="control-wrap">
                            <input type="range" data-color="hue" min="-180" max="180" value="${roundVal(hue)}" data-tooltip="Matiz: ${roundVal(hue)}°">
                            <span class="value-disp">${roundVal(hue)}°</span>
                        </div>
                    </div>
                    <div class="adjustments-row" data-control-id="sepia">
                        <label>Sépia</label>
                        <div class="control-wrap">
                            <input type="range" data-color="sepia" min="0" max="100" value="${roundVal(sepia)}" data-tooltip="Sépia: ${roundVal(sepia)}%">
                            <span class="value-disp">${roundVal(sepia)}%</span>
                        </div>
                    </div>
                    <div class="adjustments-row" data-control-id="grayscale">
                        <label>Cinzas</label>
                        <div class="control-wrap">
                            <input type="range" data-color="grayscale" min="0" max="100" value="${roundVal(grayscale)}" data-tooltip="Cinzas: ${roundVal(grayscale)}%">
                            <span class="value-disp">${roundVal(grayscale)}%</span>
                        </div>
                    </div>
                    <div class="adjustments-row" data-control-id="blur">
                        <label>Desfoque</label>
                        <div class="control-wrap">
                            <input type="range" data-color="blur" min="0" max="20" value="${roundVal(blur)}" data-tooltip="Desfoque: ${roundVal(blur)}px">
                            <span class="value-disp">${roundVal(blur)}px</span>
                        </div>
                    </div>
                </div>
            </div>
        `;

        // Seção Transições (Fades)
        const isFadesOpen = states["fades"] !== false;
        const isFadesMod = this._isSectionModified(clip, "fades");
        const fadesHTML = `
            <div class="adjustments-section" data-section-id="fades">
                <div class="adjustments-section-header" data-section-toggle="fades">
                    <div class="adj-header-left">
                        <span class="adj-drag-handle" title="Arraste para reordenar"><i class="fa-solid fa-grip-vertical"></i></span>
                        <i class="fa-solid fa-chevron-right adj-collapse-chevron ${isFadesOpen ? 'open' : ''}"></i>
                        <span class="adj-title-text"><i class="fa-solid fa-circle-half-stroke"></i> Transições</span>
                        ${isFadesMod ? '<span class="adj-modified-dot" title="Ajustes modificados"></span>' : ''}
                    </div>
                    <div class="adj-header-actions" onclick="event.stopPropagation()">
                        <button class="btn-adj-bypass" data-section="fades" data-tooltip="${fadesDisabled ? 'Ativar transições' : 'Desativar transições'}" style="color:${fadesDisabled ? 'var(--text-muted)' : 'var(--accent)'};"><i class="fa-solid ${fadesDisabled ? 'fa-eye-slash' : 'fa-eye'}"></i></button>
                        <button class="btn-adj-reset" data-section="fades" data-tooltip="Resetar transições"><i class="fa-solid fa-arrow-rotate-left"></i></button>
                    </div>
                </div>
                <div class="adjustments-section-body" style="${isFadesOpen ? '' : 'display:none;'} opacity:${fadesDisabled ? 0.4 : 1}; pointer-events:${fadesDisabled ? 'none' : 'auto'}; transition:opacity 0.2s;">
                    <div class="adjustments-row adjustments-row-fade" data-control-id="fadein" style="display:flex; justify-content:space-between; align-items:center; margin-bottom:var(--sp-6);">
                        <label style="font-size:var(--fs-11); color:var(--text-secondary);">Fade In</label>
                        <div style="display:flex; align-items:center; gap:var(--sp-6);">
                            <div class="control-wrap" style="display:flex; align-items:center; gap:var(--sp-2);">
                                <input id="adj-fadein" type="number" class="nle-input-flat" min="0" step="0.1" value="${fadeInDur}" data-tooltip="Fade In: ${fadeInDur}s" style="background:transparent; border:none; outline:none; color:var(--accent); font-size:var(--fs-11); font-weight:600; text-align:right; width:34px; font-family:monospace; padding:0;">
                                <span style="font-size:var(--fs-10); color:var(--text-muted); user-select:none;">s</span>
                                <div class="flat-number-stepper" style="display:flex; flex-direction:column; gap:var(--sp-1); margin-left:var(--sp-2);">
                                    <button class="btn-fade-step" data-target="adj-fadein" data-dir="up" title="Aumentar (0.1s)" style="background:transparent; border:none; padding:0; margin:0; color:var(--text-muted); font-size:var(--fs-8); height:6px; line-height:6px; cursor:pointer; display:flex; align-items:center; justify-content:center;"><i class="fa-solid fa-chevron-up"></i></button>
                                    <button class="btn-fade-step" data-target="adj-fadein" data-dir="down" title="Diminuir (0.1s)" style="background:transparent; border:none; padding:0; margin:0; color:var(--text-muted); font-size:var(--fs-8); height:6px; line-height:6px; cursor:pointer; display:flex; align-items:center; justify-content:center;"><i class="fa-solid fa-chevron-down"></i></button>
                                </div>
                            </div>
                            <select id="adj-fadein-curve" class="nle-select" style="font-size:var(--fs-10); padding:var(--sp-2) var(--sp-4); height:22px; width:95px; background:rgba(0,0,0,0.3); border:1px solid var(--border-glass); border-radius:4px; color:var(--text-secondary);">
                                <option value="linear" ${fadeInCurve === 'linear' ? 'selected' : ''}>Linear</option>
                                <option value="exponential" ${fadeInCurve === 'exponential' ? 'selected' : ''}>Exponencial</option>
                                <option value="logarithmic" ${fadeInCurve === 'logarithmic' ? 'selected' : ''}>Logarítmica</option>
                                <option value="s_curve" ${fadeInCurve === 's_curve' ? 'selected' : ''}>Curva em S</option>
                                <option value="custom" ${fadeInCurve === 'custom' ? 'selected' : ''}>Customizada</option>
                            </select>
                        </div>
                    </div>
                    <div class="adjustments-row adjustments-row-fade" data-control-id="fadeout" style="display:flex; justify-content:space-between; align-items:center;">
                        <label style="font-size:var(--fs-11); color:var(--text-secondary);">Fade Out</label>
                        <div style="display:flex; align-items:center; gap:var(--sp-6);">
                            <div class="control-wrap" style="display:flex; align-items:center; gap:var(--sp-2);">
                                <input id="adj-fadeout" type="number" class="nle-input-flat" min="0" step="0.1" value="${fadeOutDur}" data-tooltip="Fade Out: ${fadeOutDur}s" style="background:transparent; border:none; outline:none; color:var(--accent); font-size:var(--fs-11); font-weight:600; text-align:right; width:34px; font-family:monospace; padding:0;">
                                <span style="font-size:var(--fs-10); color:var(--text-muted); user-select:none;">s</span>
                                <div class="flat-number-stepper" style="display:flex; flex-direction:column; gap:var(--sp-1); margin-left:var(--sp-2);">
                                    <button class="btn-fade-step" data-target="adj-fadeout" data-dir="up" title="Aumentar (0.1s)" style="background:transparent; border:none; padding:0; margin:0; color:var(--text-muted); font-size:var(--fs-8); height:6px; line-height:6px; cursor:pointer; display:flex; align-items:center; justify-content:center;"><i class="fa-solid fa-chevron-up"></i></button>
                                    <button class="btn-fade-step" data-target="adj-fadeout" data-dir="down" title="Diminuir (0.1s)" style="background:transparent; border:none; padding:0; margin:0; color:var(--text-muted); font-size:var(--fs-8); height:6px; line-height:6px; cursor:pointer; display:flex; align-items:center; justify-content:center;"><i class="fa-solid fa-chevron-down"></i></button>
                                </div>
                            </div>
                            <select id="adj-fadeout-curve" class="nle-select" style="font-size:var(--fs-10); padding:var(--sp-2) var(--sp-4); height:22px; width:95px; background:rgba(0,0,0,0.3); border:1px solid var(--border-glass); border-radius:4px; color:var(--text-secondary);">
                                <option value="linear" ${fadeOutCurve === 'linear' ? 'selected' : ''}>Linear</option>
                                <option value="exponential" ${fadeOutCurve === 'exponential' ? 'selected' : ''}>Exponencial</option>
                                <option value="logarithmic" ${fadeOutCurve === 'logarithmic' ? 'selected' : ''}>Logarítmica</option>
                                <option value="s_curve" ${fadeOutCurve === 's_curve' ? 'selected' : ''}>Curva em S</option>
                                <option value="custom" ${fadeOutCurve === 'custom' ? 'selected' : ''}>Customizada</option>
                            </select>
                        </div>
                    </div>
                </div>
            </div>
        `;

        // Renderiza as seções na ordem definida pelo usuário
        sectionOrder.forEach(secId => {
            if (secId === "text_style" && textHTML) html += textHTML;
            else if (secId === "transform" && !isAudioTrack) html += transformHTML;
            else if (secId === "crop" && !isAudioTrack) html += cropHTML;
            else if (secId === "ken_burns" && isPhoto) html += kbHTML;
            else if (secId === "color" && !isAudioTrack) html += colorHTML;
            else if (secId === "fades") html += fadesHTML;
            else if (secId === "volume" && volumeHTML) html += volumeHTML;
            else if (secId === "audio_eq" && audioEqHTML) html += audioEqHTML;
            else if (secId === "audio_dynamics" && audioDynamicsHTML) html += audioDynamicsHTML;
            else if (secId === "audio_diag" && audioDiagHTML) html += audioDiagHTML;
            else if (secId === "audio_render" && audioRenderHTML) html += audioRenderHTML;
            else if (secId === "audio_render_resultado" && audioResultadoHTML) html += audioResultadoHTML;
        });

        const savedScrollTop = container.scrollTop;
        container.innerHTML = html;
        container.scrollTop = savedScrollTop;

        // Acoplar toggles dos accordions e drag & drop
        this._bindAdjustmentAccordionToggles(container);
        this._bindAdjustmentsDragAndDrop(container, clip);

        // Acoplar listeners funcionais dos controles
        this.attachAdjustmentsListeners(container, clip.id);

        // N2: montar ícones de explicação do glossário
        this._montarIconesExplica(container).catch((err) => console.error("[timeline] falha ao montar os ícones de explicação:", err));

        // Inicializa listeners da toolbar (chips, busca, etc.) no doc do container
        this.initAdjustmentsToolbar(doc);

        // Re-aplica busca e filtro de categoria
        const searchInput = doc ? doc.getElementById("adjustments-search-input") : null;
        const query = searchInput ? searchInput.value : "";
        this._filterAdjustmentsBySearch(query);
    }
    _audioDiagEsc(s) {
        return String(s === undefined || s === null ? "" : s)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    _audioDiagLabel(metrica) {
        const labels = {
            lufs_i: "Loudness",
            lra: "Dinâmica (LRA)",
            true_peak_db: "Pico real",
            rms_db: "RMS",
            peak_db: "Pico (sample)",
            crest_factor: "Fator de crista",
            noise_floor_db: "Ruído (piso)",
            n_samples: "Amostras",
            peak_count: "Amostras clipadas",
            clip_pct: "Clipping",
            stereo_corr: "Correlação estéreo",
            canais: "Canais",
        };
        if (!metrica) return "Métrica";
        return labels[String(metrica)] || String(metrica);
    }

    _audioDiagValor(metrica, valor) {
        if (valor === null || valor === undefined) return "--";
        const num = Number(valor);
        if (!isFinite(num)) return "-inf";
        const key = String(metrica || "");
        if (key === "n_samples" || key === "peak_count" || key === "canais") return String(Math.round(num));
        if (key === "stereo_corr") return num.toLocaleString("pt-BR", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
        if (key === "clip_pct") return `${num.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}% das amostras`;
        const unidade = key === "lufs_i" ? "LUFS" : (key === "lra" ? "LU" : "dB");
        return `${num.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${unidade}`;
    }

    _audioDiagBadge(severidade) {
        const meta = {
            ok: { label: "OK", color: "var(--color-emerald)", bg: "rgba(16,185,129,0.12)" },
            atencao: { label: "ATENÇÃO", color: "#facc15", bg: "rgba(234,179,8,0.12)" },
            grave: { label: "GRAVE", color: "var(--color-rose)", bg: "rgba(244,63,94,0.12)" },
        }[severidade] || { label: String(severidade || "?").toUpperCase(), color: "var(--text-muted)", bg: "rgba(255,255,255,0.06)" };
        return `<span style="font-size:var(--fs-8); font-weight:bold; padding:var(--sp-2) var(--sp-6); border-radius:4px; letter-spacing:0.5px; background:${meta.bg}; color:${meta.color}; white-space:nowrap;">${this._audioDiagEsc(meta.label)}</span>`;
    }

    _audioDiagResultInner(data, expandido = false) {
        this._audioDiagLastData = data;
        const erroBox = (msg) => `
            <div style="margin:var(--sp-4) 0; padding:var(--sp-6) var(--sp-8); border-radius:4px; background:var(--t-tint-2, rgba(244,63,94,0.08)); border:1px solid var(--t-line-strong, rgba(244,63,94,0.25)); color:var(--color-rose); font-size:var(--fs-10); line-height:1.4; display:flex; gap:var(--sp-6); align-items:flex-start;">
                <i class="fa-solid fa-circle-exclamation" style="margin-top:var(--sp-1);"></i>
                <span>${this._audioDiagEsc(msg)}</span>
            </div>
        `;

        if (!data || data.ok !== true) {
            return erroBox((data && data.erro) ? data.erro : "Resposta inválida da análise de áudio.");
        }

        const avaliacao = data.avaliacao || {};
        const selos = Array.isArray(avaliacao.selos) ? avaliacao.selos : [];
        if (selos.length === 0) {
            return erroBox("A análise não retornou métricas de áudio.");
        }

        const rows = selos.map(s => `
            <div style="display:flex; justify-content:space-between; align-items:center; gap:var(--sp-8); padding:var(--sp-2) 0;">
                <span style="font-size:var(--fs-10); color:var(--text-secondary); flex-shrink:0;">${this._audioDiagEsc(this._audioDiagLabel(s && s.metrica))}</span>
                ${this._slotExplica(this._chaveExplicaMetrica(s && s.metrica))}
                <span style="display:flex; gap:var(--sp-6); align-items:center; min-width:0;">
                    <span title="${this._audioDiagEsc(s && s.texto)}" style="font-size:var(--fs-10); color:var(--text-primary); font-family:monospace; white-space:nowrap;">${this._audioDiagEsc(this._audioDiagValor(s && s.metrica, s ? s.valor : null))}</span>
                    ${this._audioDiagBadge(s && s.severidade)}
                </span>
            </div>
        `).join("");

        // Contrato C3: fonte "proxy" significa que a medida veio do intermediario, não do arquivo bruto.
        const proxyNota = data.fonte === "proxy" ? `
            <div style="margin-top:var(--sp-4); padding:var(--sp-4) var(--sp-6); border-radius:4px; background:var(--t-tint-2, rgba(234,179,8,0.1)); border:1px solid var(--t-line-strong, rgba(234,179,8,0.25)); color:#facc15; font-size:var(--fs-9); line-height:1.4; display:flex; gap:var(--sp-4); align-items:flex-start;">
                <i class="fa-solid fa-triangle-exclamation" style="margin-top:var(--sp-1);"></i>
                <span>Análise medida no proxy (arquivo intermediário): os valores podem diferir do arquivo original.</span>
            </div>
        ` : "";

        const fonteLinha = (data.fonte && data.fonte !== "proxy") ? `
            <div style="margin-top:var(--sp-4); font-size:var(--fs-9); color:var(--text-muted);">
                Fonte: ${this._audioDiagEsc(data.fonte)}${data.cached === true ? " (resultado em cache)" : ""}
            </div>
        ` : "";

        const presetLinha = avaliacao.preset_sugerido ? `
            <div style="border-top:1px solid var(--border-glass); margin-top:var(--sp-4); padding-top:var(--sp-4); font-size:var(--fs-10); line-height:1.4; color:var(--accent); display:flex; gap:var(--sp-6); align-items:flex-start;">
                <i class="fa-solid fa-wand-magic-sparkles" style="margin-top:var(--sp-1);"></i>
                <span>Sugestão: ${this._audioDiagEsc(avaliacao.preset_sugerido)}</span>
            </div>
        ` : "";

        // Rodada 2: bloco "onde estourou" (contrato D1: diag.momentos + diag.envelope).
        // Resposta antiga sem as chaves novas não ganha o bloco (nem lista vazia pendurada).
        const diag = data.diag || {};
        const temSerieNova = Array.isArray(diag.momentos) || Array.isArray(diag.envelope);
        const blocoMomentos = temSerieNova ? this._audioDiagMomentsBlock(diag.momentos, expandido === true) : "";

        return `${rows}${blocoMomentos}${fonteLinha}${proxyNota}${presetLinha}`;
    }

    _audioDiagOrdenarMomentos(momentos) {
        const lista = Array.isArray(momentos)
            ? momentos.filter(m => m && typeof m === "object")
            : [];
        const picoDe = (m) => {
            const n = Number(m.pico);
            return isFinite(n) ? n : -Infinity;
        };
        return lista.slice().sort((a, b) => picoDe(b) - picoDe(a));
    }

    _audioDiagTimecode(segundos) {
        const total = Math.max(0, Math.floor(Number(segundos) || 0));
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        const pad = (n) => String(n).padStart(2, "0");
        return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
    }

    _audioDiagFormatPico(pico) {
        const n = Number(pico);
        if (!isFinite(n)) return "-- dBTP";
        const sinal = n > 0 ? "+" : "";
        return `${sinal}${n.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} dBTP`;
    }

    _audioDiagMomentsBlock(momentos, expandido) {
        const lista = this._audioDiagOrdenarMomentos(momentos);
        if (lista.length === 0) {
            return `
                <div style="border-top:1px solid var(--border-glass); margin-top:var(--sp-4); padding-top:var(--sp-4); font-size:var(--fs-10); color:var(--color-emerald); display:flex; gap:var(--sp-6); align-items:center;">
                    <i class="fa-solid fa-circle-check" style="flex-shrink:0;"></i>
                    <span>Nenhum estouro nem trecho no limite neste intervalo. Áudio sob controle.</span>
                </div>
            `;
        }

        const contaTipo = (tipo) => lista.filter(m => m.tipo === tipo).length;
        const estouros = contaTipo("estouro");
        const quases = contaTipo("quase");
        const plural = (n, singular, pluralStr) => (n === 1 ? singular : pluralStr);
        const resumo = [];
        if (estouros > 0) resumo.push(`<span style="color:var(--color-rose);">Estourou em ${estouros} ${plural(estouros, "trecho", "trechos")}</span>`);
        if (quases > 0) resumo.push(`<span style="color:#facc15;">${quases} ${plural(quases, "trecho", "trechos")} no limite</span>`);

        const MAX_VISIVEIS = 6;
        const visiveis = expandido === true ? lista : lista.slice(0, MAX_VISIVEIS);
        const linhas = visiveis.map(m => {
            const cor = (m.tipo === "estouro" || m.severidade === "grave") ? "var(--color-rose)" : "#facc15";
            const t = Number(m.inicio);
            return `
                <button type="button" class="adj-diag-jump" data-time="${isFinite(t) ? t : ""}" data-tooltip="Ir para ${this._audioDiagTimecode(t)} na timeline" style="display:flex; justify-content:space-between; align-items:center; gap:var(--sp-8); width:100%; background:none; border:none; border-radius:4px; padding:var(--sp-2) var(--sp-4); margin:var(--sp-1) 0; cursor:pointer; font-family:inherit;">
                    <span style="font-size:var(--fs-10); color:${cor}; font-family:monospace; white-space:nowrap;">${this._audioDiagTimecode(t)}</span>
                    <span style="font-size:var(--fs-10); color:${cor}; font-family:monospace; white-space:nowrap;">${this._audioDiagFormatPico(m.pico)}</span>
                </button>
            `;
        }).join("");

        const restantes = lista.length - visiveis.length;
        let toggleBtn = "";
        if (restantes > 0) {
            toggleBtn = `<button type="button" class="adj-diag-more" style="background:none; border:none; padding:var(--sp-2) var(--sp-4); color:var(--accent); cursor:pointer; font-size:var(--fs-9);">Ver mais (${restantes})</button>`;
        } else if ((expandido === true) && lista.length > MAX_VISIVEIS) {
            toggleBtn = `<button type="button" class="adj-diag-more" style="background:none; border:none; padding:var(--sp-2) var(--sp-4); color:var(--text-muted); cursor:pointer; font-size:var(--fs-9);">Ver menos</button>`;
        }

        return `
            <div style="border-top:1px solid var(--border-glass); margin-top:var(--sp-4); padding-top:var(--sp-4);">
                <div style="display:flex; gap:var(--sp-8); align-items:center; flex-wrap:wrap; font-size:var(--fs-10); font-weight:bold; margin-bottom:var(--sp-2);">${resumo.join("")}</div>
                ${linhas}
                ${toggleBtn}
            </div>
        `;
    }

    // Converte segundos ABSOLUTOS da fonte para quadro da TIMELINE:
    // desconta o in do clipe na fonte e soma a posição do clipe na timeline.
    _audioDiagSourceToTimelineFrame(clip, sourceSeconds) {
        if (!clip) return null;
        const t = Number(sourceSeconds);
        const srcIn = Number(clip.in);
        if (!isFinite(t) || !isFinite(srcIn)) return null;
        const fps = TIMELINE_STATE.fps || 24;
        let inicioNaTimeline = 0;
        if (clip.timelineStartFrame !== undefined && clip.timelineStartFrame !== null) {
            inicioNaTimeline = Number(clip.timelineStartFrame);
        } else {
            inicioNaTimeline = Math.round(Number(clip.timeline_start || 0) * fps);
        }
        if (!isFinite(inicioNaTimeline)) inicioNaTimeline = 0;
        return Math.max(0, inicioNaTimeline + secondsToFrames(t - srcIn, fps));
    }

    // ── TRATAMENTO RENDERIZADO (Etapa 3, Tipo B) — contratos F1/F2/F3/F4 ──

    /** Velocidade medida por motor, em x tempo real. Etapa 3: só Local (~90x medido no
     *  ffmpeg: clipe de 90 s renderiza em ~1 s). Quando a Etapa 4 trouxer denoise IA,
     *  entra aqui uma chave nova (ia: 1.2) e o resto não muda. */
    _velocidadesRender() {
        // Fonte única das velocidades MEDIDAS (constantes no topo do arquivo);
        // 'ia' cobre os presets *_ia, cujo custo é dominado pelo passo denoise_ia.
        return { local: VELOCIDADE_RENDER_FFMPEG_X_TEMPO_REAL, ia: VELOCIDADE_RENDER_DENOISE_IA_X_TEMPO_REAL };
    }

    /** Conta honesta da estimativa: duração do trecho ÷ velocidade medida. Puro.
     *  H6: com motor Auphonic não há velocidade medida daqui — o tempo é da fila
     *  de lá, e a preocupação real do dono é a cota, então aponta para ela.
     *  Preset de IA usa a velocidade medida do denoise_ia: prometer a conta do
     *  ffmpeg aqui mentiria ~50x (30 s anunciados para um trabalho de ~11 min). */
    _lerMostrarExplicacoesAudioRender() {
        try {
            if (typeof localStorage === "undefined") return true;
            const raw = localStorage.getItem("capiau.audioRenderShowHelp");
            if (raw === "0" || raw === "false") return false;
        } catch (_e) {}
        return true;
    }

    _salvarMostrarExplicacoesAudioRender(ativo) {
        try {
            if (typeof localStorage !== "undefined") {
                localStorage.setItem("capiau.audioRenderShowHelp", ativo ? "1" : "0");
            }
        } catch (_e) {}
    }

    _descreverForcaIa(db, semLimite) {
        if (semLimite === true) {
            return "Modo extremo: leva o fundo quase a silêncio digital entre falas (pode remover ambiência).";
        }
        const n = Number(db);
        if (!isFinite(n) || n <= 8) {
            return "Leve — remove chiado suave preservando a ambiência natural da cena.";
        }
        if (n <= 14) {
            return "Equilibrado — reduz ruído de fundo mantendo naturalidade na voz.";
        }
        return "Forte — máximo seguro contra ar-condicionado e ruído pesado sem artificializar.";
    }

    _descreverMixIa(mixPct) {
        const m = Math.max(0, Math.min(100, Math.round(Number(mixPct) || 0)));
        if (m >= 100) {
            return "100% IA — saída totalmente limpa. Reduza para devolver um pouco da sala original.";
        }
        if (m >= 60) {
            return `Natural (${m}% IA / ${100 - m}% original) — reduz ruído preservando textura da sala.`;
        }
        if (m > 0) {
            return `Sutil (${m}% IA / ${100 - m}% original) — alivia o fundo mantendo quase todo o áudio original.`;
        }
        return "0% IA (bypass) — mantém o áudio original sem aplicar limpeza por IA.";
    }

    _descreverLoudnessAlvo(lufs) {
        const n = Number(lufs);
        if (isFinite(n) && n <= -21) {
            return "Padrão TV / broadcast (-23 LUFS): mais espaço dinâmico.";
        }
        if (!isFinite(n) || n <= -15.5) {
            return "Padrão web e documentário (-16 LUFS): volume firme e equilibrado.";
        }
        return "Padrão YouTube / redes (-14 LUFS): presença mais alta.";
    }

    _estimativaRenderTexto(duracaoS, engine, preset, usaIaCustom = false) {
        const duracao = Math.max(0, Number(duracaoS) || 0);
        const curta = (s) => {
            if (s < 60) return `${Number(s.toFixed(1)).toLocaleString("pt-BR")} s`;
            const min = Math.floor(s / 60);
            const seg = Math.round(s - min * 60);
            return `${min} min ${String(seg).padStart(2, "0")} s`;
        };
        if (String(engine || "local") === "auphonic") {
            return `Estimativa (Auphonic): ${Number(duracao.toFixed(1)).toLocaleString("pt-BR")} s sobem para a nuvem; o tempo depende da fila lá. Confira a cota antes de aplicar.`;
        }
        if (this._presetEhDeIa(preset) || usaIaCustom === true) {
            const velIa = this._velocidadesRender().ia;
            const estimado = duracao / velIa;
            return `Estimativa (IA): ${Number(duracao.toFixed(1)).toLocaleString("pt-BR")} s ÷ ${velIa} ≈ ${curta(estimado)} de render — o passo de IA é dezenas de vezes mais lento que o ffmpeg.`;
        }
        const velLocal = this._velocidadesRender().local;
        const estimado = duracao / velLocal;
        return `Estimativa (Local): ${Number(duracao.toFixed(1)).toLocaleString("pt-BR")} s ÷ ${velLocal} ≈ ${curta(estimado)} de render`;
    }

    /** Os únicos presets cuja cadeia leva o passo caro denoise_ia (espelho dos
     *  *_ia de PRESETS_CADEIA em src/media/audio_chain.py). Puro. */
    _presetEhDeIa(preset) {
        return preset === "resgate_ia" || preset === "voz_limpa_ia";
    }

    /** Espelho local dos presets do contrato F1 (PRESETS_CADEIA), só para marcar o
     *  seletor. Ao enviar um preset pelo nome, quem expande de verdade é o servidor.
     *  Os dois *_ia repetem opções de um clássico + ia:true: é essa chave que os
     *  distingue na hora de nomear o preset no corpo do POST. */
    _presetsAudioRender() {
        return {
            resgate_estourado:    { reparo: true,  fala: true,  loudnorm: true, lufs: -16, teto: -1.5, limitador: true },
            so_entrega:           { reparo: false, fala: false, loudnorm: true, lufs: -16, teto: -1.5, limitador: true },
            ambiencia_preservada: { reparo: false, fala: true,  loudnorm: true, lufs: -16, teto: -1.5, limitador: false },
            previa_rapida:        { reparo: false, fala: false, loudnorm: true, lufs: -14, teto: -1,   limitador: false },
            resgate_ia:           { reparo: true,  fala: false, loudnorm: true, lufs: -16, teto: -1.5, limitador: true,  ia: true, denoise_ia_db: 18, denoise_ia_sem_limite: false, denoise_ia_mix: 100 },
            voz_limpa_ia:         { reparo: false, fala: false, loudnorm: true, lufs: -16, teto: -1.5, limitador: false, ia: true, denoise_ia_db: 6,  denoise_ia_sem_limite: false, denoise_ia_mix: 100 },
        };
    }

    /** Cadeia na ORDEM canônica do F1 (reparo de clipping sempre primeiro; loudnorm e
     *  alimiter carregam os parâmetros dos controles). Pura. */
    _montarCadeiaLocal(opcoes) {
        const o = opcoes || {};
        const num = (v, def) => { const n = Number(v); return isFinite(n) ? n : def; };
        const cadeia = [];
        if (o.reparo === true) cadeia.push("adeclip", "adeclick");
        if (o.ia === true) {
            const baseIa = o.denoise_ia_sem_limite === true ? "sem_limite" : String(num(o.denoise_ia_db, 12));
            const mixPct = o.denoise_ia_mix !== undefined
                ? Math.max(0, Math.min(100, Math.round(num(o.denoise_ia_mix, 100))))
                : 100;
            cadeia.push(mixPct < 100 ? `denoise_ia:${baseIa}:${mixPct}` : `denoise_ia:${baseIa}`);
        }
        if (o.fala === true) cadeia.push("speechnorm");
        if (o.loudnorm === true) cadeia.push(`loudnorm:${num(o.lufs, -16)}:${num(o.teto, -1.5)}`);
        if (o.limitador === true) cadeia.push(`alimiter:${num(o.teto, -1.5)}`);
        return cadeia;
    }

    _opcoesIguaisAudioRender(a, b) {
        for (const k of ["reparo", "fala", "loudnorm", "limitador", "ia"]) {
            if ((a ? !!a[k] : false) !== (b ? !!b[k] : false)) return false;
        }
        for (const k of ["lufs", "teto"]) {
            if (Number(a ? a[k] : NaN) !== Number(b ? b[k] : NaN)) return false;
        }
        if (a && a.ia) {
            const semA = Boolean(a.denoise_ia_sem_limite);
            const semB = Boolean(b && b.denoise_ia_sem_limite);
            if (semA !== semB) return false;
            const mixA = Math.round(Number(a.denoise_ia_mix !== undefined ? a.denoise_ia_mix : 100));
            const mixB = Math.round(Number(b && b.denoise_ia_mix !== undefined ? b.denoise_ia_mix : 100));
            if (mixA !== mixB) return false;
            if (!semA) {
                const dbA = Number(a.denoise_ia_db !== undefined ? a.denoise_ia_db : 12);
                const dbB = Number(b && b.denoise_ia_db !== undefined ? b.denoise_ia_db : 12);
                if (dbA !== dbB) return false;
            }
        }
        return true;
    }

    /** Nome do preset quando as opções batem exatamente com o espelho local; senão null. */
    _presetDeOpcoesAudioRender(opcoes) {
        const presets = this._presetsAudioRender();
        for (const nome of Object.keys(presets)) {
            if (this._opcoesIguaisAudioRender(opcoes, presets[nome])) return nome;
        }
        return null;
    }

    /** Lê os controles do bloco TRATAMENTO a partir de um container com querySelector. */
    _lerOpcoesAudioRender(container) {
        const marcado = (id) => { const el = container.querySelector(`#${id}`); return !!(el && el.checked); };
        const numero = (id, def) => {
            const el = container.querySelector(`#${id}`);
            const n = el ? parseFloat(el.value) : NaN;
            return isFinite(n) ? n : def;
        };
        const selPreset = container.querySelector("#adj-ar-preset");
        const defPreset = selPreset ? this._presetsAudioRender()[selPreset.value] : null;
        const elIa = container.querySelector("#adj-ar-ia");
        const ia = elIa ? !!elIa.checked : !!(defPreset && defPreset.ia === true);
        const semLimiteIa = ia && marcado("adj-ar-ia-sem-limite");
        const dbDef = (defPreset && defPreset.ia === true && defPreset.denoise_ia_db !== undefined) ? defPreset.denoise_ia_db : 12;
        return {
            reparo: marcado("adj-ar-reparo"),
            fala: marcado("adj-ar-fala"),
            loudnorm: marcado("adj-ar-loudnorm"),
            lufs: numero("adj-ar-lufs", -16),
            teto: numero("adj-ar-teto", -1.5),
            limitador: marcado("adj-ar-limitador"),
            ia,
            denoise_ia_db: ia ? numero("adj-ar-ia-db", dbDef) : undefined,
            denoise_ia_sem_limite: semLimiteIa,
            denoise_ia_mix: ia ? Math.max(0, Math.min(100, Math.round(numero("adj-ar-ia-mix", 100)))) : 100,
            forcar_denoise: marcado("adj-ar-forcar-denoise"),
        };
    }

    /** Reconstrói opções a partir da cadeia gravada no efeito (F3), para reabrir o painel coerente. */
    _opcoesDeEfeitoAudioRender(efeito) {
        const opcoes = { reparo: false, fala: false, loudnorm: false, lufs: -16, teto: -1.5, limitador: false, ia: false, denoise_ia_sem_limite: false, denoise_ia_mix: 100 };
        const cadeia = efeito && Array.isArray(efeito.chain) ? efeito.chain : [];
        for (const passo of cadeia) {
            const partes = String(passo).split(":");
            if (partes[0] === "adeclip" || partes[0] === "adeclick") opcoes.reparo = true;
            else if (partes[0] === "denoise_ia") {
                opcoes.ia = true;
                if (partes[1] !== undefined && partes[1] !== "") {
                    if (partes[1].trim().toLowerCase() === "sem_limite") {
                        opcoes.denoise_ia_sem_limite = true;
                    } else if (isFinite(Number(partes[1]))) {
                        opcoes.denoise_ia_db = Number(partes[1]);
                    }
                }
                if (partes[2] !== undefined && partes[2] !== "" && isFinite(Number(partes[2]))) {
                    opcoes.denoise_ia_mix = Math.max(0, Math.min(100, Math.round(Number(partes[2]))));
                }
            }
            else if (partes[0] === "speechnorm") opcoes.fala = true;
            else if (partes[0] === "loudnorm") {
                opcoes.loudnorm = true;
                if (partes[1] !== undefined && partes[1] !== "") opcoes.lufs = Number(partes[1]);
                if (partes[2] !== undefined && partes[2] !== "") opcoes.teto = Number(partes[2]);
            } else if (partes[0] === "alimiter") {
                opcoes.limitador = true;
                if (partes[1] !== undefined && partes[1] !== "") opcoes.teto = Number(partes[1]);
            }
        }
        return opcoes;
    }

    /** Corpo do POST do contrato F2: preset quando as opções batem com um preset,
     *  cadeia explícita quando não. Puro (independe de DOM). */
    _montarCorpoRender(opcoes, inS, outS, previa) {
        const corpo = { in: Number(inS), out: Number(outS), previa: previa === true };
        const preset = this._presetDeOpcoesAudioRender(opcoes);
        if (preset) corpo.preset = preset;
        else corpo.cadeia = this._montarCadeiaLocal(opcoes);
        if (opcoes && opcoes.forcar_denoise === true) corpo.forcar_denoise = true;
        return corpo;
    }

    _categoriaAudioSemFala(clip) {
        if (!clip) return null;
        const vidId = clip.parent_video_id !== undefined && clip.parent_video_id !== null ? clip.parent_video_id : clip.video_id;
        if (vidId === undefined || vidId === null) return null;
        const video = (STATE.allVideos || []).find(v => v && String(v.id) === String(vidId));
        const cat = String(video?.category || "").trim().toLowerCase();
        return CATEGORIAS_AUDIO_SEM_FALA.has(cat) ? cat : null;
    }

    _opcoesTemDenoise(opcoes, presetVal = null) {
        if (opcoes && opcoes.ia === true) return true;
        if (presetVal && PRESETS_AUDIO_COM_DENOISE.has(presetVal)) return true;
        const matched = this._presetDeOpcoesAudioRender(opcoes);
        return Boolean(matched && PRESETS_AUDIO_COM_DENOISE.has(matched));
    }

    _erroExigeForcarDenoise(msg) {
        const txt = String(msg || "").toLowerCase();
        return txt.includes("forcar_denoise") || txt.includes("material sem fala");
    }

    /** Marcação e revelação da caixa, por clipe: o painel é redesenhado a cada "Aplicar". */
    _estadoForcarDenoise(alvoClipId) {
        this._forcarDenoisePorClipe = this._forcarDenoisePorClipe || {};
        const chave = String(alvoClipId);
        if (!this._forcarDenoisePorClipe[chave]) this._forcarDenoisePorClipe[chave] = { marcado: false, revelado: false };
        return this._forcarDenoisePorClipe[chave];
    }

    _revelarForcarDenoise(container, alvoClipId) {
        this._estadoForcarDenoise(alvoClipId).revelado = true;
        const wrap = (container && typeof container.querySelector === "function"
            ? container.querySelector("#adj-ar-forcar-denoise-wrap")
            : null) || (this._getAdjustmentsDoc()?.getElementById("adj-ar-forcar-denoise-wrap") ?? null);
        if (wrap) {
            if (!wrap.dataset) wrap.dataset = {};
            wrap.dataset.reveladoPorErro = "1";
            wrap.dataset.foraDeContexto = "0";
            if (wrap.style) wrap.style.display = "";
        }
    }

    async _fetchPostJsonAutenticado(buscar, url, bodyObj) {
        const montarHeaders = async (forceRefresh = false) => {
            const base = { "Content-Type": "application/json" };
            if (CapIAuAPI && typeof CapIAuAPI.getAuthHeaders === "function") {
                try {
                    return await CapIAuAPI.getAuthHeaders(base, forceRefresh);
                } catch (_) {
                    return base;
                }
            }
            return base;
        };
        const headers = await montarHeaders(false);
        let resp = await buscar(url, {
            method: "POST",
            headers,
            body: JSON.stringify(bodyObj),
        });
        if (resp && resp.status === 401 && CapIAuAPI && typeof CapIAuAPI.getAuthHeaders === "function") {
            if (typeof CapIAuAPI.clearLocalToken === "function") CapIAuAPI.clearLocalToken();
            const retryHeaders = await montarHeaders(true);
            resp = await buscar(url, {
                method: "POST",
                headers: retryHeaders,
                body: JSON.stringify(bodyObj),
            });
        }
        return resp;
    }

    /** Tolerante aos dois formatos de análise: chaves curtas do plano (lufs/tp/nf/lra/
     *  clip_pct) ou completas da rota de análise (lufs_i/true_peak_db/noise_floor_db). */
    _resumirAnalise(analise) {
        if (!analise || typeof analise !== "object") return null;
        const pega = (...chaves) => {
            for (const k of chaves) {
                const v = analise[k];
                const n = Number(v);
                if (v !== undefined && v !== null && isFinite(n)) return n;
            }
            return null;
        };
        return {
            lufs: pega("lufs", "lufs_i"),
            tp: pega("tp", "true_peak_db"),
            nf: pega("nf", "noise_floor_db"),
            lra: pega("lra"),
            clip_pct: pega("clip_pct"),
        };
    }

    /** Efeito NOVO exatamente com as chaves do contrato F3 — nada entra, nada falta. */
    _montarEfeitoAudioRender(base, patch) {
        const b = (base && base.type === "audio_render") ? base : {};
        const p = patch || {};
        const ou = (novo, antigo, def) => (novo !== undefined ? novo : (antigo !== undefined ? antigo : def));
        return {
            type: "audio_render",
            engine: ou(p.engine, b.engine, "local"),
            ref: ou(p.ref, b.ref, null),
            chain: Array.isArray(p.chain) ? p.chain.slice() : (Array.isArray(b.chain) ? b.chain.slice() : []),
            status: ou(p.status, b.status, "pending"),
            analysis_before: ou(p.analysis_before, b.analysis_before, null),
            analysis_after: ou(p.analysis_after, b.analysis_after, null),
        };
    }

    /** Clipe de ÁUDIO que recebe o efeito (mesma regra das seções ao vivo: vídeo usa o parceiro via link_id). */
    _alvoAudioRenderId(clip) {
        if (!clip) return null;
        if (TIMELINE_STATE.trackKindOf(clip.track) === "audio") return clip.id;
        if (clip.type === "video" && clip.link_id) {
            const parceiro = STATE.activeTimelineCuts.find(c => c.link_id === clip.link_id && TIMELINE_STATE.trackKindOf(c.track) === "audio");
            if (parceiro) return parceiro.id;
        }
        return clip.id;
    }

    /** Grava/atualiza o efeito audio_render no clipe de áudio; o autosave sai pelo
     *  caminho de sempre (_mutateClipEffects -> STATE.activeTimelineCuts -> timelineCutsUpdated). */
    _gravarEfeitoAudioRender(alvoClipId, patch) {
        this._mutateClipEffects(alvoClipId, (c) => {
            const i = c.effects.findIndex(e => e.type === "audio_render");
            const novo = this._montarEfeitoAudioRender(i >= 0 ? c.effects[i] : null, patch);
            if (i >= 0) c.effects[i] = novo; else c.effects.push(novo);
        });
    }

    _registrarErroRender(alvoClipId, mensagem) {
        this._errosRenderAudio = this._errosRenderAudio || {};
        this._errosRenderAudio[String(alvoClipId)] = String(mensagem || "");
    }

    _erroRenderDe(alvoClipId) {
        return (this._errosRenderAudio && this._errosRenderAudio[String(alvoClipId)]) || null;
    }

    /** Extrai detail/erro JSON de respostas HTTP !ok sem quebrar se o corpo não for JSON. */
    async _extrairErroHttpAudio(resp, fallback404) {
        if (!resp) return fallback404 || "Resposta inválida do servidor.";
        let corpo = null;
        try {
            if (typeof resp.json === "function") corpo = await resp.json();
        } catch (err) {
            corpo = null;
        }
        if (corpo && typeof corpo === "object") {
            const bruto = corpo.detail !== undefined ? corpo.detail : corpo.erro;
            if (typeof bruto === "string" && bruto.trim()) return bruto.trim();
            if (Array.isArray(bruto) && bruto.length > 0) {
                const msgs = bruto
                    .map((item) => (item && typeof item === "object" && item.msg) ? String(item.msg) : String(item))
                    .filter(Boolean);
                if (msgs.length > 0) return msgs.join("; ");
            }
        }
        if (resp.status === 404 && fallback404) return fallback404;
        return `O servidor respondeu HTTP ${resp.status}.`;
    }

    /** Consulta leve da disponibilidade do motor local de denoise por IA (TTL 60 s). */
    async _consultarStatusMotorIa() {
        const agora = Date.now();
        if (this._statusIaCacheDados && (agora - (this._statusIaCacheQuando || 0)) < 60000) {
            return this._statusIaCacheDados;
        }
        if (this._statusIaEmVoo) return this._statusIaEmVoo;
        this._statusIaEmVoo = (async () => {
            const buscar = this._fetchStatusIaDuble || this._fetchRenderDuble || (typeof fetch === "function" ? fetch : null);
            let dados = null;
            if (buscar) {
                try {
                    const resp = await buscar("/api/audio/denoise/status");
                    if (resp && resp.ok && typeof resp.json === "function") {
                        const j = await resp.json();
                        if (j && typeof j === "object") dados = j;
                    }
                } catch (err) {
                    dados = null;
                }
            }
            if (dados) {
                this._statusIaCacheDados = dados;
                this._statusIaCacheQuando = Date.now();
            }
            this._statusIaEmVoo = null;
            return dados;
        })();
        return this._statusIaEmVoo;
    }

    /** ProgramPlayer cru (sem exigir WebAudio, diferente de _playerAudioAoVivo). */
    _playerPrograma() {
        if (typeof window === "undefined") return null;
        return (window.player && window.player.programPlayer) ? window.player.programPlayer : null;
    }

    /** F4: registra (ou devolve) a fonte tratada do clipe no player.
     *  true = usar o ref do próprio efeito audio_render ready; null = original. */
    _conectarFonteTratada(alvoClipId, tratado) {
        const pp = this._playerPrograma();
        if (!pp || typeof pp.definirFonteAudioTratada !== "function") return false;
        try {
            pp.definirFonteAudioTratada(alvoClipId, tratado === true ? true : null);
            return true;
        } catch (err) {
            console.error("[timeline] falha ao registrar fonte tratada no player:", err);
            return false;
        }
    }

    _urlArquivoTratado(path, videoId, chainHash) {
        const caminho = String(path || "").trim().replace(/\\/g, "/");
        if (caminho.startsWith("/api/audio/tratado/")) return caminho;
        const m = caminho.match(/data\/audio_tratado\/([^\/]+)\/([^\/]+\.wav)$/i);
        if (m) return `/api/audio/tratado/${m[1]}/${m[2]}`;
        const nome = caminho.split("/").pop() || "";
        if (/^[a-f0-9]{8,64}\.wav$/i.test(nome)) return `/api/audio/tratado/${videoId}/${nome}`;
        return `/api/audio/tratado/${videoId}/${chainHash}.wav`;
    }

    _audioResultadoInner(efeito, alvoClipId, progresso, erroRede) {
        const esc = this._audioDiagEsc;
        if (!efeito) {
            return `<div style="font-size:var(--fs-10); color:var(--text-muted); padding:var(--sp-4) 0; line-height:1.5;">Nenhum tratamento aplicado a este clipe ainda. Configure os passos acima e use "Aplicar".</div>`;
        }

        if (efeito.status === "failed") {
            const erro = this._erroRenderDe(alvoClipId);
            return `
                <div style="margin:var(--sp-4) 0; padding:var(--sp-6) var(--sp-8); border-radius:4px; background:var(--t-tint-2, rgba(244,63,94,0.08)); border:1px solid var(--t-line-strong, rgba(244,63,94,0.25)); color:var(--color-rose); font-size:var(--fs-10); line-height:1.4; display:flex; gap:var(--sp-6); align-items:flex-start;">
                    <i class="fa-solid fa-circle-exclamation" style="margin-top:var(--sp-1);"></i>
                    <span>O último render falhou${erro ? `: ${esc(erro)}` : "."}</span>
                </div>
            `;
        }

        if (efeito.status === "pending" || efeito.status === "running") {
            const pct = (typeof progresso === "number" && isFinite(progresso)) ? Math.max(0, Math.min(100, Math.round(progresso))) : null;
            return `
                <div style="font-size:var(--fs-10); color:var(--text-secondary); padding:var(--sp-4) 0; display:flex; gap:var(--sp-6); align-items:center;">
                    <i class="fa-solid fa-circle-notch fa-spin"></i>
                    <span>${efeito.status === "running" ? "Renderizando..." : "Na fila do render..."}${pct !== null ? ` ${pct}%` : ""}</span>
                </div>
                ${pct !== null ? `<div style="height:4px; border-radius:2px; background:rgba(255,255,255,0.08); overflow:hidden;"><div style="height:100%; width:${pct}%; background:var(--accent); transition:width 0.4s;"></div></div>` : ""}
                ${erroRede ? `<div style="margin-top:var(--sp-2); font-size:var(--fs-9); color:#facc15;">${esc(erroRede)}</div>` : ""}
                <div style="font-size:var(--fs-9); color:var(--text-muted); padding-top:var(--sp-2);">Sem números "depois" enquanto o render não termina.</div>
            `;
        }

        if (efeito.status === "ready") {
            const pp = this._playerPrograma();
            const tratadoAtivo = !!(pp && typeof pp.fonteAudioTratadaAtual === "function" && pp.fonteAudioTratadaAtual(alvoClipId));
            // H6: o dono tratou uma entrevista inteira e NÃO achou o WAV (nome = sha256).
            // O caminho relativo vai na tela, copiável num clique, com tamanho se a
            // resposta do render o trouxer.
            const caminhoTratado = this._caminhoTratadoDe(efeito, alvoClipId);
            const tamanhoTratado = this._tamanhoFormatado(this._tamanhoTratadoDe(caminhoTratado));
            const radio = (valor, rotulo, marcado) => `
                        <label style="display:flex; gap:var(--sp-4); align-items:center; cursor:pointer; font-size:var(--fs-10); color:var(--text-secondary);">
                            <input type="radio" name="adj-ar-ab" value="${valor}" ${marcado ? "checked" : ""} style="accent-color: var(--accent); cursor:pointer;"> ${rotulo}
                        </label>
            `;
            return `
                <div style="display:flex; justify-content:space-between; align-items:center; gap:var(--sp-8); padding:var(--sp-2) 0;">
                    <span style="display:flex; gap:var(--sp-10); align-items:center;">
                        ${radio("tratado", "Tratado", tratadoAtivo)}
                        ${radio("original", "Original", !tratadoAtivo)}
                    </span>
                    <button id="adj-ar-descartar" title="Tira o efeito do clipe (o arquivo tratado continua em disco)" style="background:none; border:none; color:var(--color-rose); cursor:pointer; font-size:var(--fs-10); display:flex; gap:var(--sp-4); align-items:center;"><i class="fa-solid fa-trash-can"></i> Descartar</button>
                </div>
                ${this._textoCaminhoTratadoInner(caminhoTratado, tamanhoTratado)}
                ${this._numerosABInner(this._resumirAnalise(efeito.analysis_before), this._resumirAnalise(efeito.analysis_after))}
                <div style="font-size:var(--fs-9); color:var(--text-muted); padding-top:var(--sp-2);">A/B troca a fonte no player sem salto de posição nem silêncio.</div>
            `;
        }

        // Status desconhecido: honesto em vez de inventar estado.
        return `<div style="font-size:var(--fs-10); color:#facc15; padding:var(--sp-4) 0;">Estado do tratamento desconhecido (${esc(String(efeito.status))}).</div>`;
    }

    /** Números antes/depois lado a lado (desenho da seção 4 do plano). Célula sem
     *  medida vira "--": nunca mostra número que não veio de medição. */
    _numerosABInner(antes, depois) {
        const fmt = (v, unidade, casas) => (v === null || v === undefined || !isFinite(Number(v)))
            ? "--"
            : `${Number(v).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas })}${unidade}`;
        const celula = (texto, forte) => `<span style="font-family:monospace; font-size:var(--fs-10); text-align:right; justify-self:end; color:${forte ? "var(--color-emerald)" : "var(--text-primary)"}; white-space:nowrap;">${texto}</span>`;
        const linhas = [
            ["Loudness", fmt(antes && antes.lufs, " LUFS", 1), fmt(depois && depois.lufs, " LUFS", 1)],
            ["Pico real", fmt(antes && antes.tp, " dBTP", 1), fmt(depois && depois.tp, " dBTP", 1)],
            ["Ruído", fmt(antes && antes.nf, " dB", 1), fmt(depois && depois.nf, " dB", 1)],
            ["Dinâmica (LRA)", fmt(antes && antes.lra, " LU", 1), fmt(depois && depois.lra, " LU", 1)],
            ["Clipping", fmt(antes && antes.clip_pct, "%", 2), fmt(depois && depois.clip_pct, "%", 2)],
        ].map(([rotulo, valAntes, valDepois]) =>
            `<span style="font-size:var(--fs-10); color:var(--text-secondary);">${rotulo}</span>${celula(valAntes)}${celula(valDepois, true)}`
        ).join("");
        return `
            <div style="border-top:1px solid var(--border-glass); margin-top:var(--sp-4); padding-top:var(--sp-4);">
                <div style="display:grid; grid-template-columns:1fr auto auto; gap:var(--sp-2) var(--sp-12); align-items:center;">
                    <span style="font-size:var(--fs-9); color:var(--text-muted); text-transform:uppercase;">Métrica</span>
                    <span style="font-size:var(--fs-9); color:var(--text-muted); text-transform:uppercase;">Antes</span>
                    <span style="font-size:var(--fs-9); color:var(--text-muted); text-transform:uppercase;">Depois</span>
                    ${linhas}
                </div>
            </div>
        `;
    }

    /** Repinta só o corpo do RESULTADO no DOM vivo (o painel pode ter sido redesenhado). */
    _pintarResultado(alvoClipId, progresso, erroRede) {
        const doc = this._getAdjustmentsDoc();
        const body = doc ? doc.getElementById("adj-ar-resultado-body") : null;
        if (!body || body.dataset.alvo !== String(alvoClipId)) return;
        const alvo = STATE.activeTimelineCuts.find(c => String(c.id) === String(alvoClipId));
        const efeito = alvo && Array.isArray(alvo.effects) ? alvo.effects.find(e => e.type === "audio_render") : null;
        body.innerHTML = this._audioResultadoInner(efeito || null, alvoClipId, progresso, erroRede);
    }

    /** F4: o player registrou falha da fonte tratada; A/B volta para Original na tela. */
    _refletirFalhaFonteTratada(registro) {
        const doc = this._getAdjustmentsDoc();
        const body = doc ? doc.getElementById("adj-ar-resultado-body") : null;
        if (!body || !registro || body.dataset.alvo !== String(registro.clipId)) return;
        const original = body.querySelector('input[name="adj-ar-ab"][value="original"]');
        if (original) original.checked = true;
        const aviso = doc.createElement("div");
        aviso.style.cssText = "margin-top:4px; padding:5px 7px; border-radius:4px; background:var(--t-tint-2, rgba(234,179,8,0.1)); border:1px solid var(--t-line-strong, rgba(234,179,8,0.25)); color:#facc15; font-size:var(--fs-9); line-height:1.4;";
        aviso.textContent = "O arquivo tratado ficou indisponível para o player; voltando ao original.";
        body.prepend(aviso);
    }

    async aplicarRenderAudio(container, clipId) {
        const clip = STATE.activeTimelineCuts.find(c => c.id === clipId);
        if (!clip) return;
        const alvoId = this._alvoAudioRenderId(clip);
        const alvo = STATE.activeTimelineCuts.find(c => c.id === alvoId);
        const btnApl = container.querySelector("#adj-ar-aplicar");
        const btnPrev = container.querySelector("#adj-ar-previa");
        if (!alvo || !btnApl) return;

        const videoId = (alvo.video_id !== undefined && alvo.video_id !== null)
            ? alvo.video_id
            : ((clip.video_id !== undefined && clip.video_id !== null) ? clip.video_id : null);
        const inS = Number(alvo.in);
        const outS = Number(alvo.out);

        if (videoId === null || !isFinite(inS) || !isFinite(outS) || outS <= inS) {
            this._registrarErroRender(alvoId, "Clipe sem fonte de áudio ou intervalo in/out inválido.");
            this._gravarEfeitoAudioRender(alvoId, { status: "failed" });
            return;
        }

        const opcoes = this._lerOpcoesAudioRender(container);
        const cadeiaEnviada = this._montarCadeiaLocal(opcoes);
        if (cadeiaEnviada.length === 0) {
            this._registrarErroRender(alvoId, "Selecione pelo menos um passo da cadeia.");
            this._gravarEfeitoAudioRender(alvoId, { status: "failed" });
            return;
        }

        // H6: o motor é o que está marcado; Auphonic só segue se o SERVIDOR disser que
        // dá (cota). Nada de gastar a nuvem sem o dono mandar — e sem cota confirmada.
        const radioMotor = container.querySelector('input[name="adj-ar-motor"]:checked');
        const motor = radioMotor ? String(radioMotor.value) : "local";
        if (motor === "auphonic") {
            const estado = this._estadoRadioAuphonic(this._cotaCacheDados);
            if (!estado.ligado) {
                this._registrarErroRender(alvoId, `Auphonic indisponível agora: ${estado.motivo}`);
                window.showToast(`Auphonic indisponível: ${estado.motivo}`, "error");
                return;
            }
        }
        const corpo = this._montarCorpoRender(opcoes, inS, outS, false);
        corpo.engine = motor; // contrato H4: default do servidor é "local" quando ausente
        // L4: SÓ o que o dono marcou como manual sai em algorithms_override — mandar o
        // bloco inteiro transformaria decisão automática em manual sem ele perceber,
        // e ele perderia a automação no clipe seguinte.
        if (motor === "auphonic") {
            const ov = this._overridesNuvemParaEnviar(alvoId);
            if (ov.erro) {
                this._registrarErroRender(alvoId, ov.erro);
                window.showToast(ov.erro, "error");
                return;
            }
            if (Object.keys(ov.campos).length > 0) corpo.algorithms_override = ov.campos;
        }

        // Contrato F3 gravado ANTES do POST: pending com a cadeia enviada. Análise
        // "antes" só entra se foi MEDIDA (diagnóstico em cache), nunca inventada.
        const chaveDiag = `${videoId}|${inS.toFixed(3)}|${outS.toFixed(3)}`;
        const diagCache = (this.audioDiagCache && this.audioDiagCache[chaveDiag]) || null;
        const antesMedido = diagCache ? this._resumirAnalise(diagCache.diag || diagCache) : null;
        this._gravarEfeitoAudioRender(alvoId, {
            engine: motor,
            ref: null,
            chain: cadeiaEnviada,
            status: "pending",
            analysis_before: antesMedido,
            analysis_after: null,
        });

        this._audioRenderGeracoes[alvoId] = (this._audioRenderGeracoes[alvoId] || 0) + 1;
        const geracao = this._audioRenderGeracoes[alvoId];

        const origApl = btnApl.innerHTML;
        btnApl.disabled = true;
        btnApl.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
        if (btnPrev) btnPrev.disabled = true;

        const buscar = this._fetchRenderDuble || fetch;
        let data = null;
        let falha = null;
        try {
            const resp = await this._fetchPostJsonAutenticado(buscar, `/api/video/${videoId}/audio/render`, corpo);
            if (resp.ok) data = await resp.json();
            else falha = await this._extrairErroHttpAudio(resp, "Rota de render não encontrada no servidor (HTTP 404).");
        } catch (err) {
            falha = "Falha de rede ao contatar o servidor de render.";
        }

        // O painel pode ter sido redesenhado durante a espera; reancorar no DOM vivo.
        const btnAplVivo = container.querySelector("#adj-ar-aplicar") || btnApl;
        btnAplVivo.disabled = false;
        btnAplVivo.innerHTML = origApl;
        const btnPrevVivo = container.querySelector("#adj-ar-previa");
        if (btnPrevVivo) btnPrevVivo.disabled = false;

        if (falha || !data || data.ok !== true) {
            const msg = falha || ((data && (data.erro || data.detail)) ? String(data.erro || data.detail) : "Resposta inválida da rota de render.");
            if (this._erroExigeForcarDenoise(msg)) this._revelarForcarDenoise(container, alvoId);
            this._registrarErroRender(alvoId, msg);
            if (this._audioRenderGeracoes[alvoId] === geracao) this._gravarEfeitoAudioRender(alvoId, { status: "failed" });
            this._pintarResultado(alvoId);
            return;
        }

        const chainHash = data.chain_hash;
        if (chainHash) this._audioRenderHashes[`${alvoId}|${cadeiaEnviada.join("|")}`] = { videoId, chainHash };

        if (this._audioRenderGeracoes[alvoId] !== geracao) return;
        this._gravarEfeitoAudioRender(alvoId, { status: data.status || "pending", ref: data.path || null });

        if (data.status === "ready" && data.path) {
            this._guardarTamanhoTratado(data.path, data.tamanho_bytes !== undefined ? data.tamanho_bytes : data.tamanho);
            await this._fecharRenderReady(alvoId, videoId, chainHash);
            return;
        }
        await this._acompanharRenderAudio(alvoId, videoId, chainHash, geracao);
    }

    /** Ready direto no POST (cache ou prévia síncrona do servidor): um GET para trazer
     *  as análises medidas e fechar. Não sobrescreve análise existente por ausência. */
    async _fecharRenderReady(alvoClipId, videoId, chainHash) {
        const buscar = this._fetchRenderDuble || fetch;
        let analises = {};
        try {
            const resp = await buscar(`/api/video/${videoId}/audio/render/${chainHash}`);
            if (resp.ok) analises = await resp.json();
        } catch (err) {
            console.error("[timeline] falha ao ler análises do render pronto:", err);
        }
        const patch = { status: "ready" };
        const antes = this._resumirAnalise(analises.analise_antes);
        const depois = this._resumirAnalise(analises.analise_depois);
        if (antes) patch.analysis_before = antes;
        if (depois) patch.analysis_after = depois;
        this._gravarEfeitoAudioRender(alvoClipId, patch);
        this._conectarFonteTratada(alvoClipId, true);
        this._pintarResultado(alvoClipId);
    }

    /** Máquina de estados pending/running -> ready|failed pelo GET do contrato F2.
     *  Progresso vai SÓ para a tela (nada de autosave por tick); o efeito muda apenas
     *  na virada de estado. Erro de REDE não marca failed: o estado do clipe espelha
     *  o SERVIDOR — rede ruim aparece como aviso amarelo enquanto o loop segue vivo. */
    async _acompanharRenderAudio(alvoClipId, videoId, chainHash, geracao) {
        if (!chainHash) return;
        const buscar = this._fetchRenderDuble || fetch;
        const esperar = this._esperarRenderDuble || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
        let falhasSeguidas = 0;
        while (true) {
            if (this._audioRenderGeracoes[alvoClipId] !== geracao) return;

            let data = null;
            let falha = null;
            try {
                const resp = await buscar(`/api/video/${videoId}/audio/render/${chainHash}`);
                if (resp.ok) data = await resp.json();
                else falha = `HTTP ${resp.status}`;
            } catch (err) {
                falha = "Falha de rede acompanhando o render.";
            }
            if (this._audioRenderGeracoes[alvoClipId] !== geracao) return;

            if (falha || !data || data.ok !== true) {
                falhasSeguidas++;
                if (falhasSeguidas >= 5) {
                    this._pintarResultado(alvoClipId, undefined, `Acompanhamento interrompido (${falha || "resposta inválida"}). Reabra o painel para tentar de novo.`);
                    return;
                }
                this._pintarResultado(alvoClipId, undefined, `${falha || "Resposta inválida do acompanhamento."} Tentando de novo...`);
            } else {
                falhasSeguidas = 0;
                const st = data.status;
                if (st === "ready") {
                    const patch = { status: "ready", ref: data.path || null };
                    this._guardarTamanhoTratado(data.path, data.tamanho_bytes !== undefined ? data.tamanho_bytes : data.tamanho);
                    const antes = this._resumirAnalise(data.analise_antes);
                    const depois = this._resumirAnalise(data.analise_depois);
                    if (antes) patch.analysis_before = antes;
                    if (depois) patch.analysis_after = depois;
                    this._gravarEfeitoAudioRender(alvoClipId, patch);
                    this._conectarFonteTratada(alvoClipId, true);
                    this._pintarResultado(alvoClipId);
                    return;
                }
                if (st === "failed") {
                    this._registrarErroRender(alvoClipId, data.erro || data.detail || "O render falhou no servidor.");
                    this._gravarEfeitoAudioRender(alvoClipId, { status: "failed" });
                    this._pintarResultado(alvoClipId);
                    return;
                }
                // pending | running: grava o efeito só quando o estado muda de verdade.
                const alvo = STATE.activeTimelineCuts.find(c => c.id === alvoClipId);
                const efAtual = alvo && Array.isArray(alvo.effects) ? alvo.effects.find(e => e.type === "audio_render") : null;
                const statusAtual = efAtual ? efAtual.status : null;
                const desejado = st === "running" ? "running" : "pending";
                if (statusAtual !== desejado) {
                    this._gravarEfeitoAudioRender(alvoClipId, { status: desejado });
                }
                this._pintarResultado(alvoClipId, data.progresso);
            }
            await esperar(1000);
        }
    }

    /** Botão "Prever 15 s": POST com previa=true (contrato F2). NÃO mexe no efeito do
     *  clipe: é uma amostra para ouvir aqui mesmo, via GET /api/audio/tratado/. */
    async _tocarPreviaAudioRender(container, clipId) {
        const saida = container.querySelector("#adj-ar-previa-out");
        const btnPrev = container.querySelector("#adj-ar-previa");
        if (!saida || !btnPrev) return;

        const clip = STATE.activeTimelineCuts.find(c => c.id === clipId);
        if (!clip) return;
        const alvoId = this._alvoAudioRenderId(clip);
        const alvo = STATE.activeTimelineCuts.find(c => c.id === alvoId);
        const videoId = (alvo && alvo.video_id !== undefined && alvo.video_id !== null)
            ? alvo.video_id
            : ((clip.video_id !== undefined && clip.video_id !== null) ? clip.video_id : null);
        const inS = alvo ? Number(alvo.in) : NaN;
        const outS = alvo ? Number(alvo.out) : NaN;

        const erroBox = (msg) => `
            <div style="margin:var(--sp-2) 0; padding:var(--sp-4) var(--sp-6); border-radius:4px; background:var(--t-tint-2, rgba(244,63,94,0.08)); border:1px solid var(--t-line-strong, rgba(244,63,94,0.25)); color:var(--color-rose); font-size:var(--fs-9); line-height:1.4;">${this._audioDiagEsc(msg)}</div>
        `;

        if (videoId === null || !isFinite(inS) || !isFinite(outS) || outS <= inS) {
            saida.innerHTML = erroBox("Clipe sem fonte de áudio ou intervalo in/out inválido para prévia.");
            return;
        }
        const opcoes = this._lerOpcoesAudioRender(container);
        if (this._montarCadeiaLocal(opcoes).length === 0) {
            saida.innerHTML = erroBox("Selecione pelo menos um passo da cadeia para prever.");
            return;
        }
        const corpo = this._montarCorpoRender(opcoes, inS, outS, true);
        corpo.engine = "local"; // H6: prévia NUNCA gasta cota de nuvem; amostra local da mesma cadeia.

        const origHtml = btnPrev.innerHTML;
        btnPrev.disabled = true;
        btnPrev.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
        const btnApl = container.querySelector("#adj-ar-aplicar");
        if (btnApl) btnApl.disabled = true;
        saida.innerHTML = `<div style="font-size:var(--fs-9); color:var(--text-muted); padding:var(--sp-2) 0; display:flex; gap:var(--sp-4); align-items:center;"><i class="fa-solid fa-circle-notch fa-spin"></i> Renderizando 15 s de prévia...</div>`;

        const buscar = this._fetchRenderDuble || fetch;
        const esperar = this._esperarRenderDuble || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
        let data = null;
        let falha = null;
        try {
            const resp = await this._fetchPostJsonAutenticado(buscar, `/api/video/${videoId}/audio/render`, corpo);
            if (resp.ok) data = await resp.json();
            else falha = await this._extrairErroHttpAudio(resp, "Rota de render não encontrada no servidor (HTTP 404).");
        } catch (err) {
            falha = "Falha de rede ao contatar o servidor de render.";
        }

        const btnPrevVivo = container.querySelector("#adj-ar-previa") || btnPrev;
        btnPrevVivo.disabled = false;
        btnPrevVivo.innerHTML = origHtml;
        const btnAplVivo = container.querySelector("#adj-ar-aplicar");
        if (btnAplVivo) btnAplVivo.disabled = false;
        const saidaViva = container.querySelector("#adj-ar-previa-out") || saida;

        if (falha || !data || data.ok !== true) {
            const msg = falha || ((data && (data.erro || data.detail)) ? String(data.erro || data.detail) : "Resposta inválida da rota de render.");
            if (this._erroExigeForcarDenoise(msg)) this._revelarForcarDenoise(container, alvoId);
            saidaViva.innerHTML = erroBox(msg);
            return;
        }

        let status = data.status || "pending";
        let path = data.path || null;
        let erroPoll = null;
        let tentativas = 0;
        while (status !== "ready" && status !== "failed" && tentativas < 60) {
            await esperar(1000);
            try {
                const r = await buscar(`/api/video/${videoId}/audio/render/${data.chain_hash}`);
                if (r.ok) {
                    const d = await r.json();
                    if (d && d.ok === true) {
                        status = d.status;
                        path = d.path || path;
                        if (d.erro || d.detail) erroPoll = String(d.erro || d.detail);
                    }
                }
            } catch (err) {
                console.error("[timeline] falha acompanhando a prévia:", err);
            }
            tentativas++;
        }

        if (status === "ready" && path && data.chain_hash) {
            const url = this._urlArquivoTratado(path, videoId, data.chain_hash);
            saidaViva.innerHTML = `
                <div style="font-size:var(--fs-9); color:var(--color-emerald); padding-top:var(--sp-2);">Prévia de 15 s pronta (não altera o clipe):</div>
                <audio controls preload="none" src="${url}" style="width:100%; height:26px; margin-top:var(--sp-2);"></audio>
            `;
        } else if (status === "failed") {
            saidaViva.innerHTML = erroBox(erroPoll || ((data && (data.erro || data.detail)) ? String(data.erro || data.detail) : "A prévia falhou no servidor."));
        } else {
            saidaViva.innerHTML = erroBox("A prévia não ficou pronta a tempo. Tente novamente.");
        }
    }

    /** Descartar: tira o efeito do CLIPE (autosave pelo caminho de sempre) e volta o
     *  player ao original. NÃO apaga arquivo do disco (órfãos são coisa do backend). */
    _descartarRenderAudio(clipId) {
        const clip = STATE.activeTimelineCuts.find(c => c.id === clipId);
        if (!clip) return;
        const alvoId = this._alvoAudioRenderId(clip);
        this._audioRenderGeracoes[alvoId] = (this._audioRenderGeracoes[alvoId] || 0) + 1; // encerra polls deste clipe
        delete this._ajustesNuvemManuais[String(alvoId)]; // L4: sem tratamento, não há o que sobrescrever
        this._mutateClipEffects(alvoId, (c) => {
            c.effects = c.effects.filter(e => !(e.type === "audio_render"));
        });
        this._conectarFonteTratada(alvoId, false);
        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            window.showToast("Tratamento descartado do clipe; o arquivo tratado segue em disco.", "success");
        }
    }

    // ==================== H6: cota da nuvem + onde ficou o arquivo ====================

    /** Cache curto de sessão: a consulta é leve, mas não deve pingar o servidor a cada
     *  redesenho do painel. */
    _COTA_TTL_MS() { return 60000; }

    /** GET /api/audio/nuvem/cota (contrato H4). Leve, só quando expira o TTL ou na
     *  primeira abertura; dedupe de chamadas concorrentes. NUNCA envia nada à nuvem. */
    async _consultarCotaAuphonic() {
        const agora = Date.now();
        if (this._cotaCacheDados !== null && (agora - this._cotaCacheQuando) < this._COTA_TTL_MS()) {
            return this._cotaCacheDados;
        }
        if (this._cotaEmVoo) return this._cotaEmVoo;
        this._cotaEmVoo = (async () => {
            const buscar = this._fetchCotaDuble || fetch;
            let dados = null;
            try {
                const resp = await buscar("/api/audio/nuvem/cota");
                if (resp.ok) {
                    const j = await resp.json();
                    if (j && typeof j === "object") dados = j;
                } else {
                    const erroCota = await this._extrairErroHttpAudio(resp);
                    dados = { ok: false, erro: erroCota || `O servidor respondeu HTTP ${resp.status} na rota de cota.` };
                }
            } catch (err) {
                console.error("[timeline] falha ao consultar a cota da nuvem:", err);
                dados = { ok: false, erro: "Não foi possível consultar a cota agora (servidor acessível?)." };
            }
            this._cotaCacheDados = dados;
            this._cotaCacheQuando = Date.now();
            this._cotaEmVoo = null;
            return dados;
        })();
        return this._cotaEmVoo;
    }

    /** Decisão do radio Auphonic SEMPRE pela resposta do SERVIDOR (contrato H4).
     *  Pura: {ligado: bool, motivo: string} — o motivo real vai no title. */
    _estadoRadioAuphonic(resposta) {
        if (!resposta || typeof resposta !== "object") {
            return { ligado: false, motivo: "Consultando a cota no servidor..." };
        }
        if (resposta.ok !== true) {
            const msg = String(resposta.erro || resposta.detail || "").trim();
            return { ligado: false, motivo: msg || "Configure a chave em Configurações > Modelos & Chaves." };
        }
        const restante = Number(resposta.restante_min);
        if (!isFinite(restante)) {
            return { ligado: false, motivo: "O servidor respondeu sem um restante de cota utilizável." };
        }
        const mes = resposta.mes ? ` (${String(resposta.mes)})` : "";
        if (restante <= 0) {
            const usados = isFinite(Number(resposta.usados_min)) ? `${Number(resposta.usados_min).toLocaleString("pt-BR")} min` : "tudo";
            return { ligado: false, motivo: `Sem cota restante neste mês${mes}: ${usados} já usados.` };
        }
        return { ligado: true, motivo: `Restam ${Number(restante).toLocaleString("pt-BR")} min de cota neste mês${mes}.` };
    }

    /** Barra da cota quando o motor Auphonic está escolhido. Pura. Com avisar=true o
     *  aviso é impossível de ignorar (caixa rose + ícone + frase do que se perde). */
    _cotaAuphonicInner(cota) {
        const esc = this._audioDiagEsc;
        const usados = Math.max(0, Number(cota.usados_min) || 0);
        const total = Math.max(0, Number(cota.total_min) || 0);
        const restante = Math.max(0, Number(cota.restante_min) || 0);
        const pct = total > 0 ? Math.min(100, Math.round((usados / total) * 100)) : 100;
        const alerta = cota.avisar === true;
        const mes = cota.mes ? ` (${esc(String(cota.mes))})` : "";
        return `
            <div class="${alerta ? "adj-ar-cota-alerta" : ""}" style="margin:var(--sp-4) 0 var(--sp-2); padding:${alerta ? "6px 8px" : "4px 8px"}; border-radius:4px; ${alerta ? "background:rgba(244,63,94,0.14); border:1px solid rgba(244,63,94,0.55);" : "background:rgba(6,182,212,0.06); border:1px solid var(--border-glass);"}">
                ${alerta ? `
                <div style="font-size:var(--fs-10); font-weight:bold; color:var(--color-rose); display:flex; gap:var(--sp-4); align-items:center; padding-bottom:var(--sp-4);">
                    <i class="fa-solid fa-triangle-exclamation"></i>
                    <span>Cota quase esgotada${mes}: só restam ${esc(restante.toLocaleString("pt-BR"))} dos ${esc(total.toLocaleString("pt-BR"))} min deste mês. Um render longo pode estourar o limite e parar no meio.</span>
                </div>` : ""}
                <div style="height:4px; border-radius:2px; background:rgba(255,255,255,0.08); overflow:hidden;" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
                    <div style="height:100%; width:${pct}%; background:${alerta ? "var(--color-rose)" : "var(--accent)"}; transition:width 0.4s;"></div>
                </div>
                <div style="font-size:var(--fs-9); color:var(--text-secondary); padding-top:var(--sp-2);">Auphonic${mes}: usados ${esc(usados.toLocaleString("pt-BR"))} de ${esc(total.toLocaleString("pt-BR"))} min — restam ${esc(restante.toLocaleString("pt-BR"))} min.</div>
            </div>
        `;
    }

    /** Caminho relativo normalizado do WAV tratado a partir do ref do efeito
     *  (contrato H1/F2: ex.: data/audio_tratado/550/9fc0945b....wav). Puro. */
    _caminhoRelativoTratado(ref) {
        const p = String(ref || "").trim().replace(/\\/g, "/");
        if (!p) return null;
        const m = p.match(/data\/audio_tratado\/[^\/]+\/[^\/]+$/i);
        return m ? m[0].replace(/^\.\//, "") : null;
    }

    /** Caminho mostrado no RESULTADO: prefere o ref gravado; sem ref na sessão,
     *  reconstrói com o chain_hash que O SERVIDOR devolveu (é ele quem nomeia o arquivo). */
    _caminhoTratadoDe(efeito, alvoClipId) {
        const direto = this._caminhoRelativoTratado(efeito && efeito.ref);
        if (direto) return direto;
        for (const chave of Object.keys(this._audioRenderHashes || {})) {
            const partes = chave.split("|");
            if (partes[0] !== String(alvoClipId)) continue;
            const reg = this._audioRenderHashes[chave];
            if (reg && reg.videoId !== undefined && reg.videoId !== null && reg.chainHash) {
                return `data/audio_tratado/${reg.videoId}/${reg.chainHash}.wav`;
            }
        }
        return null;
    }

    /** Tamanho do WAV tratado, guardado SÓ quando a resposta do render o trouxer. */
    _guardarTamanhoTratado(ref, valor) {
        if (ref === undefined || ref === null || String(ref).trim() === "") return;
        const n = Number(valor);
        if (valor === undefined || valor === null || !isFinite(n) || n < 0) return;
        this._audioRenderTamanhos[String(ref)] = n;
    }

    _tamanhoTratadoDe(caminho) {
        if (!caminho) return null;
        const chave = String(caminho);
        if (this._audioRenderTamanhos[chave] !== undefined) return this._audioRenderTamanhos[chave];
        const nome = chave.split("/").pop();
        for (const k of Object.keys(this._audioRenderTamanhos)) {
            if (k.split("/").pop() === nome) return this._audioRenderTamanhos[k];
        }
        return null;
    }

    /** Formato humano pt-BR: 379586485 -> "362 MB". Puro; null quando não há medida. */
    _tamanhoFormatado(bytes) {
        const n = Number(bytes);
        if (!isFinite(n) || n <= 0) return null;
        const unidades = [["GB", 1073741824], ["MB", 1048576], ["kB", 1024]];
        for (const [sufixo, fator] of unidades) {
            if (n >= fator) return `${(n / fator).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} ${sufixo}`;
        }
        return `${n.toLocaleString("pt-BR")} B`;
    }

    /** Bloco "onde ficou o arquivo": caminho copiável num clique, tamanho se houver e
     *  a explicação curta do porquê do nome-feio. Puro; "" quando não há caminho. */
    _textoCaminhoTratadoInner(caminho, tamanhoTexto) {
        if (!caminho) return "";
        const esc = this._audioDiagEsc;
        const tam = tamanhoTexto ? `<span style="font-size:var(--fs-9); color:var(--text-muted); white-space:nowrap; flex-shrink:0;">(${esc(tamanhoTexto)})</span>` : "";
        return `
            <div style="margin-top:var(--sp-4); padding:var(--sp-4) var(--sp-6); border-radius:4px; background:var(--t-tint-2, rgba(16,185,129,0.07)); border:1px solid var(--t-line-strong, rgba(16,185,129,0.25));">
                <div style="display:flex; gap:var(--sp-6); align-items:center;">
                    <i class="fa-solid fa-folder-open" style="color:var(--color-emerald); font-size:var(--fs-10); flex-shrink:0;"></i>
                    <span id="adj-ar-caminho" style="font-family:monospace; font-size:var(--fs-10); color:var(--text-primary); word-break:break-all; user-select:all;">${esc(caminho)}</span>
                    <button id="adj-ar-copiar-caminho" data-copia="${esc(caminho)}" title="Copia o caminho relativo do WAV tratado para a área de transferência" style="background:none; border:none; color:var(--accent); cursor:pointer; font-size:var(--fs-9); display:flex; gap:var(--sp-2); align-items:center; flex-shrink:0;"><i class="fa-solid fa-copy"></i> Copiar</button>
                    ${tam}
                </div>
                <div style="font-size:var(--fs-9); color:var(--text-muted); padding-top:var(--sp-2); line-height:1.4;">O nome é o hash SHA-256 da cadeia de tratamento — é a chave de cache: reaplicar a mesma cadeia reusa este arquivo em vez de reprocessar.</div>
            </div>
        `;
    }

    /** Cópia num clique: Clipboard API com fallback de textarea. true quando copiou. */
    async _copiarTexto(texto) {
        const valor = String(texto || "");
        if (!valor) return false;
        const duble = this._clipboardDuble;
        if (duble && typeof duble.escrever === "function") return duble.escrever(valor) === true;
        try {
            if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
                await navigator.clipboard.writeText(valor);
                return true;
            }
        } catch (err) {
            console.error("[timeline] Clipboard API indisponível:", err);
        }
        try {
            const doc = (this.canvas && this.canvas.ownerDocument) || document;
            const ta = doc.createElement("textarea");
            ta.value = valor;
            ta.setAttribute("readonly", "");
            ta.style.cssText = "position:fixed; left:-9999px; top:0;";
            doc.body.appendChild(ta);
            ta.select();
            const ok = doc.execCommand("copy");
            doc.body.removeChild(ta);
            return ok === true;
        } catch (err) {
            console.error("[timeline] fallback de cópia falhou:", err);
            return false;
        }
    }

    /** Repinta o bloco de cota conforme o motor marcado AGORA (sem rede). */
    _pintarCotaAuphonic() {
        const doc = this._getAdjustmentsDoc();
        const saida = doc ? doc.getElementById("adj-ar-cota-out") : null;
        if (!saida) return;
        const sel = doc.querySelector('input[name="adj-ar-motor"]:checked');
        if (!sel || sel.value !== "auphonic") { saida.innerHTML = ""; return; }
        const estado = this._estadoRadioAuphonic(this._cotaCacheDados);
        if (!estado.ligado) {
            saida.innerHTML = `
                <div style="margin:var(--sp-4) 0 var(--sp-2); padding:var(--sp-4) var(--sp-8); border-radius:4px; background:var(--t-tint-2, rgba(234,179,8,0.08)); border:1px solid var(--t-line-strong, rgba(234,179,8,0.3)); font-size:var(--fs-10); color:#facc15; display:flex; gap:var(--sp-4); align-items:center;">
                    <i class="fa-solid fa-circle-info"></i><span>${this._audioDiagEsc(estado.motivo)}</span>
                </div>
            `;
            return;
        }
        saida.innerHTML = this._cotaAuphonicInner(this._cotaCacheDados);
    }

    /** Liga/desliga o radio Auphonic pela resposta do SERVIDOR e repinta a cota.
     *  Consulta leve ao mostrar a seção, com cache curto; nunca submete nada. */
    async _atualizarRadioAuphonic() {
        const pintar = (cota) => {
            const doc = this._getAdjustmentsDoc();
            const radio = doc ? doc.querySelector('input[name="adj-ar-motor"][value="auphonic"]') : null;
            if (!radio) return;
            const estado = this._estadoRadioAuphonic(cota);
            const label = radio.closest("label");
            radio.disabled = !estado.ligado;
            radio.style.cursor = estado.ligado ? "pointer" : "not-allowed";
            if (label) {
                label.style.opacity = estado.ligado ? "1" : "0.45";
                label.style.cursor = estado.ligado ? "pointer" : "not-allowed";
                label.title = estado.motivo;
            }
            if (!estado.ligado && radio.checked) {
                radio.checked = false;
                const local = doc.querySelector('input[name="adj-ar-motor"][value="local"]');
                if (local) local.checked = true;
            }
            this._pintarCotaAuphonic();
        };
        if (this._cotaCacheDados !== null && (Date.now() - this._cotaCacheQuando) < this._COTA_TTL_MS()) {
            pintar(this._cotaCacheDados);
            return;
        }
        pintar(await this._consultarCotaAuphonic()); // reancora por querySelector no documento vivo
    }

    // ==================== L4: ajustes manuais da nuvem por clipe ====================

    /** TTL do cache da grade de campos, na mesma disciplina da cota. */
    _CAMPOS_NUVEM_TTL_MS() { return 60000; }

    /** GET /api/audio/nuvem/campos (contrato L2). Cache curto de sessão + dedupe.
     *  Falha de HTTP/rede/corpo inútil devolve null e NÃO envenena o cache: a área
     *  some e o envio segue 100% automático — inventar grade no cliente nunca é opção. */
    async _consultarCamposNuvem() {
        const agora = Date.now();
        if (this._camposNuvemCache !== null && (agora - this._camposNuvemQuando) < this._CAMPOS_NUVEM_TTL_MS()) {
            return this._camposNuvemCache;
        }
        if (this._camposNuvemEmVoo) return this._camposNuvemEmVoo;
        this._camposNuvemEmVoo = (async () => {
            const buscar = this._fetchCamposDuble || fetch;
            let campos = null;
            try {
                // Com o clipe identificado o servidor devolve tambem "automatico":
                // o que a medicao decidiu para ESTE trecho. Sem isso a area so
                // consegue escrever "Automatico" e o usuario nao tem como julgar
                // se discorda da maquina - que e o ponto da tela.
                const ctx = this._ctxNuvem || null;
                const qs = (ctx && ctx.videoId !== null && ctx.videoId !== undefined)
                    ? `?video_id=${ctx.videoId}&in=${Number(ctx.inS).toFixed(3)}&out=${Number(ctx.outS).toFixed(3)}`
                    : "";
                const resp = await buscar("/api/audio/nuvem/campos" + qs);
                if (resp.ok) {
                    const corpo = await resp.json();
                    this._automaticoNuvem = (corpo && typeof corpo.automatico === "object") ? corpo.automatico : null;
                    campos = this._gradeCamposNuvem(corpo);
                    if (campos === null) console.error("[timeline] rota de campos da nuvem respondeu um corpo inutilizável; seguindo sem ajustes manuais.");
                } else {
                    console.error(`[timeline] rota de campos da nuvem respondeu HTTP ${resp.status}; seguindo sem ajustes manuais.`);
                }
            } catch (err) {
                console.error("[timeline] falha ao consultar os campos ajustáveis da nuvem:", err);
            }
            if (campos !== null) {
                this._camposNuvemCache = campos;
                this._camposNuvemQuando = Date.now();
            }
            this._camposNuvemEmVoo = null;
            return campos;
        })();
        return this._camposNuvemEmVoo;
    }

    /** Valida o corpo da resposta contra o contrato L2 e devolve a lista usável
     *  [{campo, tipo, valores, rotulo, ajuda}] na ordem do SERVIDOR — ou null. */
    _gradeCamposNuvem(resposta) {
        if (!resposta || typeof resposta !== "object") return null;
        const bruto = (resposta.campos && typeof resposta.campos === "object" && !Array.isArray(resposta.campos)) ? resposta.campos : resposta;
        const lista = [];
        for (const campo of Object.keys(bruto)) {
            const def = bruto[campo];
            if (!def || typeof def !== "object") continue;
            const tipo = String(def.tipo || "");
            const valores = Array.isArray(def.valores) ? def.valores : null;
            if ((tipo !== "bool" && tipo !== "select") || (tipo === "select" && (!valores || valores.length === 0))) continue;
            lista.push({ campo, tipo, valores, rotulo: String(def.rotulo || campo), ajuda: String(def.ajuda || "") });
        }
        return lista.length > 0 ? lista : null;
    }

    /** Valor coerido para a grade: bool -> booleano; grade numérica -> número; resto -> texto. */
    _valorCoercionadoNuvem(def, valorBruto) {
        if (def.tipo === "bool") return valorBruto === true || valorBruto === "true";
        if (Array.isArray(def.valores) && def.valores.length > 0 && def.valores.every(v => typeof v === "number")) {
            const n = Number(valorBruto);
            return isFinite(n) ? n : valorBruto;
        }
        return String(valorBruto);
    }

    /** Overrides MANUAIS deste clipe, revalidados campo a campo contra a grade EM CACHE
     *  antes de sair daqui (regra de ouro). Devolve {campos:{...}} ou {erro:"..."} —
     *  campo que saiu da grade bloqueia o envio, nunca vai pela metade em silêncio. */
    _overridesNuvemParaEnviar(alvoClipId) {
        const manuais = this._ajustesNuvemManuais[String(alvoClipId)] || {};
        const chaves = Object.keys(manuais);
        if (chaves.length === 0) return { campos: {} };
        const grade = this._camposNuvemCache;
        if (!grade) return { erro: "A grade de campos da nuvem não está carregada; não vou enviar ajustes manuais pela metade." };
        const campos = {};
        for (const nome of chaves) {
            const def = grade.find(d => d.campo === nome);
            if (!def) return { erro: `O campo "${nome}" saiu da grade da nuvem; volte ele ao automático antes de aplicar.` };
            const valor = this._valorCoercionadoNuvem(def, manuais[nome]);
            if (def.tipo === "select" && !def.valores.some(v => String(v) === String(valor))) {
                return { erro: `"${def.rotulo}" está fora dos valores aceitos pela nuvem (${def.valores.map(v => String(v)).join(", ")}).` };
            }
            campos[nome] = valor;
        }
        return { campos };
    }

    /** Uma linha da área: rótulo+ajuda, controle (Auto é o padrão visível) e a marca
     *  AUTO/MANUAL com o botão de voltar ao automático. Pura. */
    _linhaAjusteNuvemInner(def, manual, auto) {
        const esc = this._audioDiagEsc;
        const estilo = "height:20px; font-size:var(--fs-10); background:rgba(0,0,0,0.3); border:1px solid var(--border-glass); color:#fff; border-radius:4px; padding:0 2px;";
        const rotuloAuto = (valor) => {
            if (valor === undefined || valor === null) return "Automático";
            if (valor === true) return "Automático (ligado)";
            if (valor === false) return "Automático (desligado)";
            const n = Number(valor);
            return `Automático (${Number.isFinite(n) ? n.toLocaleString("pt-BR") : String(valor)})`;
        };
        const optAuto = `<option value="">${esc(rotuloAuto(auto))}</option>`;
        let controle = "";
        if (def.tipo === "bool") {
            const lig = (manual === true || manual === "true") ? " selected" : "";
            const des = (manual === false || manual === "false") ? " selected" : "";
            controle = `<select class="nle-select" data-nuvem-campo="${esc(def.campo)}" title="${esc(def.ajuda)}" style="${estilo}">${optAuto}<option value="true"${lig}>Ligado</option><option value="false"${des}>Desligado</option></select>`;
        } else {
            const ops = def.valores.map((v) => {
                const sel = (manual !== undefined && manual !== null && String(manual) === String(v)) ? " selected" : "";
                const rotulo = typeof v === "number" ? v.toLocaleString("pt-BR") : esc(String(v));
                return `<option value="${esc(String(v))}"${sel}>${rotulo}</option>`;
            }).join("");
            controle = `<select class="nle-select" data-nuvem-campo="${esc(def.campo)}" title="${esc(def.ajuda)}" style="${estilo}">${optAuto}${ops}</select>`;
        }
        const ehManual = manual !== undefined && manual !== null && manual !== "";
        const marca = ehManual
            ? `<span style="font-size:var(--fs-8); font-weight:bold; color:#facc15; white-space:nowrap;">MANUAL</span><button type="button" data-volta-auto="${esc(def.campo)}" title="Volta este campo para a decisão automática da medição" style="background:none; border:none; color:var(--text-muted); cursor:pointer; font-size:var(--fs-9); padding:0 var(--sp-2);"><i class="fa-solid fa-arrow-rotate-left"></i></button>`
            : `<span style="font-size:var(--fs-8); color:var(--text-muted); white-space:nowrap;">AUTO</span>`;
        return `
            <div style="display:flex; gap:var(--sp-6); align-items:center; padding:var(--sp-2) 0 var(--sp-2) var(--sp-6); border-left:3px solid ${ehManual ? "rgba(234,179,8,0.75)" : "transparent"};">
                <span style="font-size:var(--fs-10); color:var(--text-secondary); width:110px; flex-shrink:0;" title="${esc(def.ajuda)}">${esc(def.rotulo)}</span>
                ${controle}
                ${marca}
            </div>
        `;
    }

    /** Corpo da área recolhível: cada campo da grade do SERVIDOR, Auto como padrão
     *  visível (a medição decide o que ninguém marcou). Puro. */
    _ajustesNuvemInner(campos, manuais) {
        const auto = this._automaticoNuvem || {};
        const linhas = campos.map((def) => this._linhaAjusteNuvemInner(def, manuais[def.campo], auto[def.campo])).join("");
        return `
            <div style="margin:var(--sp-2) 0 var(--sp-4); padding:var(--sp-6) var(--sp-8); border-radius:4px; background:var(--t-tint-1, rgba(139,92,246,0.06)); border:1px solid var(--border-glass);">
                <div style="font-size:var(--fs-9); color:var(--text-muted); line-height:1.45; padding-bottom:var(--sp-2);">Sem marcar nada, a medição decide tudo sozinha neste clipe. O que você marcar sai como ajuste manual para a nuvem; o resto continua automático.</div>
                ${linhas}
            </div>
        `;
    }

    /** Alvo (clipe de áudio) dono dos ajustes, anotado no corpo do RESULTADO. */
    _alvoIdDoPainelNuvem(doc) {
        const body = doc.getElementById("adj-ar-resultado-body");
        return body ? body.dataset.alvo : null;
    }

    /** Marca UM campo como manual (valor "" volta ao auto) e repinta. */
    _marcarAjusteNuvem(alvoId, campo, valorBruto) {
        if (!alvoId || !campo) return;
        const chave = String(alvoId);
        const manuais = this._ajustesNuvemManuais[chave] || {};
        if (valorBruto === "") delete manuais[campo];
        else manuais[campo] = valorBruto;
        if (Object.keys(manuais).length > 0) this._ajustesNuvemManuais[chave] = manuais;
        else delete this._ajustesNuvemManuais[chave];
        this._pintarAjustesNuvem();
    }

    /** Volta UM campo à decisão automática e repinta. */
    _voltarAjusteNuvemAoAuto(alvoId, campo) {
        this._marcarAjusteNuvem(alvoId, campo, "");
    }

    /** Mostra a área SÓ com motor Auphonic marcado E grade válida em mãos; pinta
     *  conteúdo, seta e contador de manuais. Sem rede. */
    _pintarAjustesNuvem() {
        const doc = this._getAdjustmentsDoc();
        const wrap = doc ? doc.getElementById("adj-ar-nuvem-wrap") : null;
        if (!wrap) return;
        const sel = doc ? doc.querySelector('input[name="adj-ar-motor"]:checked') : null;
        const visivel = !!sel && sel.value === "auphonic" && this._camposNuvemCache !== null;
        wrap.style.display = visivel ? "block" : "none";
        if (!visivel) return;
        const saida = doc.getElementById("adj-ar-nuvem-out");
        const seta = doc.getElementById("adj-ar-nuvem-seta");
        if (seta) seta.className = `fa-solid fa-chevron-${this._nuvemAjustesAberto ? "down" : "right"}`;
        const alvoId = this._alvoIdDoPainelNuvem(doc);
        const manuais = this._ajustesNuvemManuais[String(alvoId)] || {};
        const badge = doc.getElementById("adj-ar-nuvem-badge");
        if (badge) {
            const n = Object.keys(manuais).length;
            badge.textContent = n > 0 ? ` · ${n} ${n > 1 ? "manuais" : "manual"}` : "";
        }
        if (saida) {
            saida.style.display = this._nuvemAjustesAberto ? "block" : "none";
            if (this._nuvemAjustesAberto) saida.innerHTML = this._ajustesNuvemInner(this._camposNuvemCache, manuais);
        }
    }

    /** Busca a grade (cache curto, duble nos testes) e repinta a área. Falha da rota
     *  só esconde a área; painel e envio seguem inteiros, 100% automáticos. */
    async _atualizarAjustesNuvem() {
        await this._consultarCamposNuvem();
        this._pintarAjustesNuvem();
    }

    /** Cabos do bloco TRATAMENTO + RESULTADO (chamado de attachAdjustmentsListeners). */
    _ligarControlesAudioRender(container, clip) {
        const presetSel = container.querySelector("#adj-ar-preset");
        const estimativaEl = container.querySelector("#adj-ar-estimativa");

        const textoAvisoIaPadrao = "Este preset usa IA: o render pode levar vários minutos, não segundos. Vale começar pelo 'Prever 15 s' para ouvir o resultado antes de aplicar o trecho todo.";
        const iaSlidersWrap = container.querySelector("#adj-ar-ia-sliders");
        const loudnormSlidersWrap = container.querySelector("#adj-ar-loudnorm-sliders");
        const iaCheck = container.querySelector("#adj-ar-ia");
        const iaDbRange = container.querySelector("#adj-ar-ia-db");
        const iaSemLimCheck = container.querySelector("#adj-ar-ia-sem-limite");
        const iaMixRange = container.querySelector("#adj-ar-ia-mix");
        const loudnormCheck = container.querySelector("#adj-ar-loudnorm");
        const lufsRange = container.querySelector("#adj-ar-lufs");
        const tetoRange = container.querySelector("#adj-ar-teto");

        const syncSlidersVisuais = () => {
            const iaLigada = !!(iaCheck && iaCheck.checked);
            if (iaSlidersWrap) iaSlidersWrap.style.display = iaLigada ? "" : "none";
            const semLim = !!(iaSemLimCheck && iaSemLimCheck.checked);
            const dbVal = iaDbRange ? parseFloat(iaDbRange.value) : 12;
            if (iaDbRange) iaDbRange.disabled = semLim;
            const dbValEl = container.querySelector("#adj-ar-ia-db-val");
            if (dbValEl) dbValEl.textContent = semLim ? "Máx." : `${Math.round(isFinite(dbVal) ? dbVal : 12)} dB`;
            const dbDescEl = container.querySelector("#adj-ar-ia-db-desc");
            if (dbDescEl) dbDescEl.textContent = this._descreverForcaIa(dbVal, semLim);

            const mixVal = iaMixRange ? Math.max(0, Math.min(100, Math.round(parseFloat(iaMixRange.value)))) : 100;
            const mixValEl = container.querySelector("#adj-ar-ia-mix-val");
            if (mixValEl) mixValEl.textContent = `${isFinite(mixVal) ? mixVal : 100}%`;
            const mixDescEl = container.querySelector("#adj-ar-ia-mix-desc");
            if (mixDescEl) mixDescEl.textContent = this._descreverMixIa(isFinite(mixVal) ? mixVal : 100);

            if (loudnormSlidersWrap) loudnormSlidersWrap.style.display = (loudnormCheck && loudnormCheck.checked) ? "" : "none";
            const lufsVal = lufsRange && isFinite(parseFloat(lufsRange.value)) ? parseFloat(lufsRange.value) : -16;
            const lufsValEl = container.querySelector("#adj-ar-lufs-val");
            if (lufsValEl) lufsValEl.textContent = `${lufsVal.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} LUFS`;
            const lufsDescEl = container.querySelector("#adj-ar-lufs-desc");
            if (lufsDescEl) lufsDescEl.textContent = this._descreverLoudnessAlvo(lufsVal);
            container.querySelectorAll("[data-ar-lufs-preset]").forEach((btn) => {
                const alvo = parseFloat(btn.dataset.arLufsPreset);
                btn.classList.toggle("active", isFinite(alvo) && Math.abs(lufsVal - alvo) < 0.1);
            });

            const tetoVal = tetoRange && isFinite(parseFloat(tetoRange.value)) ? parseFloat(tetoRange.value) : -1.5;
            const tetoValEl = container.querySelector("#adj-ar-teto-val");
            if (tetoValEl) tetoValEl.textContent = `${tetoVal.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} dBTP`;

            const forcarWrap = container.querySelector("#adj-ar-forcar-denoise-wrap");
            const forcarCheck = container.querySelector("#adj-ar-forcar-denoise");
            if (forcarWrap) {
                const alvoForcar = STATE.activeTimelineCuts.find(c => c.id === this._alvoAudioRenderId(clip)) || clip;
                const catSemFala = this._categoriaAudioSemFala(alvoForcar);
                const forcarSalvo = this._estadoForcarDenoise(alvoForcar.id);
                const temDenoise = this._opcoesTemDenoise(this._lerOpcoesAudioRender(container), presetSel ? presetSel.value : null);
                const mostrarForcar = Boolean((catSemFala || forcarSalvo.revelado) && temDenoise);
                if (forcarWrap.dataset) forcarWrap.dataset.foraDeContexto = mostrarForcar ? "0" : "1";
                if (forcarWrap.style) forcarWrap.style.display = mostrarForcar ? "" : "none";
                if (!mostrarForcar && forcarCheck) forcarCheck.checked = false;
                if (forcarCheck) forcarSalvo.marcado = forcarCheck.checked;
            }
        };

        const recalcEstimativa = () => {
            if (!estimativaEl) return;
            const alvo = STATE.activeTimelineCuts.find(c => c.id === this._alvoAudioRenderId(clip));
            const duracao = alvo ? Math.max(0, Number(alvo.out) - Number(alvo.in)) : 0;
            const motorSel = container.querySelector('input[name="adj-ar-motor"]:checked');
            const presetAtual = presetSel ? String(presetSel.value || "") : "";
            const usaIa = !!(iaCheck && iaCheck.checked);
            estimativaEl.textContent = this._estimativaRenderTexto(duracao, motorSel ? motorSel.value : "local", presetAtual, usaIa);
            // Aviso NÃO bloqueante: com preset ou slider de IA o custo muda de ordem
            // de grandeza, então ele fica VISÍVEL enquanto a IA estiver ligada.
            const avisoIaEl = container.querySelector("#adj-ar-aviso-ia");
            if (avisoIaEl) {
                const ehIa = this._presetEhDeIa(presetAtual) || usaIa;
                avisoIaEl.style.display = ehIa ? "" : "none";
                if (ehIa) {
                    const stIa = this._statusIaCacheDados;
                    if (stIa && stIa.ok === false) {
                        const motivo = String(stIa.motivo || "dependências ou modelo ausentes").trim();
                        avisoIaEl.classList?.add("adj-ar-aviso-erro");
                        avisoIaEl.textContent = `Motor de IA indisponível nesta máquina: ${motivo}. Use um preset clássico (FFmpeg) ou instale o modelo/dependências.`;
                    } else {
                        avisoIaEl.classList?.remove("adj-ar-aviso-erro");
                        avisoIaEl.textContent = textoAvisoIaPadrao;
                    }
                }
            }
        };
        syncSlidersVisuais();
        recalcEstimativa();
        this._consultarStatusMotorIa().then(() => {
            if (container && container.isConnected !== false) recalcEstimativa();
        }).catch(() => {});

        const marcarCustomOuPreset = () => {
            if (presetSel) {
                const matched = this._presetDeOpcoesAudioRender(this._lerOpcoesAudioRender(container));
                presetSel.value = matched || "custom";
            }
            syncSlidersVisuais();
            recalcEstimativa();
        };

        const forcarDenoiseCheck = container.querySelector("#adj-ar-forcar-denoise");
        if (forcarDenoiseCheck) forcarDenoiseCheck.onchange = syncSlidersVisuais;
        ["adj-ar-reparo", "adj-ar-ia", "adj-ar-ia-sem-limite", "adj-ar-fala", "adj-ar-loudnorm", "adj-ar-limitador"].forEach((id) => {
            const el = container.querySelector(`#${id}`);
            if (el) el.onchange = marcarCustomOuPreset;
        });
        ["adj-ar-ia-db", "adj-ar-ia-mix", "adj-ar-lufs", "adj-ar-teto"].forEach((id) => {
            const el = container.querySelector(`#${id}`);
            if (el) {
                el.oninput = marcarCustomOuPreset;
                el.onchange = marcarCustomOuPreset;
            }
        });
        container.querySelectorAll("[data-ar-lufs-preset]").forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                if (lufsRange) lufsRange.value = String(btn.dataset.arLufsPreset);
                marcarCustomOuPreset();
            };
        });
        container.querySelectorAll('input[name="adj-ar-motor"]').forEach((radio) => {
            radio.onchange = () => { recalcEstimativa(); this._pintarCotaAuphonic(); this._pintarAjustesNuvem(); };
        });

        // H6: radio Auphonic decidido pelo SERVIDOR — consulta leve ao mostrar a seção,
        // com cache curto de sessão; nada é enviado à nuvem aqui.
        this._atualizarRadioAuphonic().catch((err) => console.error("[timeline] falha ao atualizar o radio Auphonic:", err));

        // L4: grade de ajustes da nuvem vem do SERVIDOR; falha da rota esconde só a área.
        // O contexto do clipe faz o servidor devolver TAMBÉM o que a medição decidiu
        // para este trecho. Trocar de clipe invalida o cache: mostrar a decisão do
        // clipe anterior seria pior do que não mostrar decisão nenhuma.
        const ctxAnterior = this._ctxNuvem ? this._ctxNuvem.chave : null;
        const inNuvem = Number(clip && clip.in);
        const outNuvem = Number(clip && clip.out);
        const vidNuvem = (clip && clip.video_id !== undefined) ? clip.video_id : null;
        this._ctxNuvem = (vidNuvem !== null && isFinite(inNuvem) && isFinite(outNuvem))
            ? { videoId: vidNuvem, inS: inNuvem, outS: outNuvem,
                chave: `${vidNuvem}|${inNuvem.toFixed(3)}|${outNuvem.toFixed(3)}` }
            : null;
        const ctxAtual = this._ctxNuvem ? this._ctxNuvem.chave : null;
        if (ctxAtual !== ctxAnterior) {
            this._camposNuvemCache = null;
            this._automaticoNuvem = null;
        }
        this._atualizarAjustesNuvem().catch((err) => console.error("[timeline] falha ao atualizar os ajustes da nuvem:", err));
        const nuvemToggle = container.querySelector("#adj-ar-nuvem-toggle");
        if (nuvemToggle) {
            nuvemToggle.onclick = (e) => { e.stopPropagation(); this._nuvemAjustesAberto = !this._nuvemAjustesAberto; this._pintarAjustesNuvem(); };
        }
        const nuvemOut = container.querySelector("#adj-ar-nuvem-out");
        if (nuvemOut) {
            const alvoDoPainel = () => this._alvoIdDoPainelNuvem(nuvemOut.ownerDocument);
            nuvemOut.addEventListener("change", (e) => {
                const selCampo = e.target.closest("select[data-nuvem-campo]");
                if (selCampo) this._marcarAjusteNuvem(alvoDoPainel(), selCampo.dataset.nuvemCampo, selCampo.value);
            });
            nuvemOut.addEventListener("click", (e) => {
                const volta = e.target.closest("[data-volta-auto]");
                if (volta) { e.stopPropagation(); this._voltarAjusteNuvemAoAuto(alvoDoPainel(), volta.dataset.voltaAuto); }
            });
        }

        if (presetSel) {
            presetSel.onchange = () => {
                const def = this._presetsAudioRender()[presetSel.value];
                if (!def) return;
                const marcar = (id, valor) => { const el = container.querySelector(`#${id}`); if (el) el.checked = !!valor; };
                marcar("adj-ar-reparo", def.reparo);
                marcar("adj-ar-ia", def.ia === true);
                marcar("adj-ar-ia-sem-limite", def.denoise_ia_sem_limite === true);
                marcar("adj-ar-fala", def.fala);
                marcar("adj-ar-loudnorm", def.loudnorm);
                marcar("adj-ar-limitador", def.limitador);
                if (iaDbRange && def.ia === true && def.denoise_ia_db !== undefined) {
                    iaDbRange.value = String(def.denoise_ia_db);
                }
                if (iaMixRange) {
                    iaMixRange.value = String(def.denoise_ia_mix !== undefined ? def.denoise_ia_mix : 100);
                }
                if (lufsRange) lufsRange.value = String(def.lufs);
                if (tetoRange) tetoRange.value = String(def.teto);
                syncSlidersVisuais();
                recalcEstimativa();
            };
        }

        const btnPrevia = container.querySelector("#adj-ar-previa");
        if (btnPrevia) btnPrevia.onclick = async (e) => { e.stopPropagation(); await this._tocarPreviaAudioRender(container, clip.id); };
        const btnAplicar = container.querySelector("#adj-ar-aplicar");
        if (btnAplicar) btnAplicar.onclick = async (e) => { e.stopPropagation(); await this.aplicarRenderAudio(container, clip.id); };

        const btnToggleHelp = container.querySelector("#btn-adj-ar-toggle-help");
        const arSectionEl = container.querySelector('[data-section-id="audio_render"]');
        if (btnToggleHelp && arSectionEl) {
            btnToggleHelp.onclick = (e) => {
                e.stopPropagation();
                const proximo = !this._lerMostrarExplicacoesAudioRender();
                this._salvarMostrarExplicacoesAudioRender(proximo);
                arSectionEl.classList.toggle("adj-ar-hide-help", !proximo);
                btnToggleHelp.classList.toggle("active", proximo);
                btnToggleHelp.setAttribute("aria-pressed", proximo ? "true" : "false");
                btnToggleHelp.title = proximo ? "Ocultar textos explicativos" : "Mostrar textos explicativos";
            };
        }

        // RESULTADO é repintado por fora (poll/descarte): cabos por delegação no corpo.
        const resultadoBody = container.querySelector("#adj-ar-resultado-body");
        if (resultadoBody) {
            resultadoBody.addEventListener("change", (e) => {
                const ab = e.target.closest('input[name="adj-ar-ab"]');
                if (!ab) return;
                const ok = this._conectarFonteTratada(resultadoBody.dataset.alvo, ab.value === "tratado");
                if (ok) {
                    this._pintarResultado(resultadoBody.dataset.alvo);
                    STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
                }
            });
            resultadoBody.addEventListener("click", (e) => {
                // H6: copiar o caminho do WAV tratado num clique.
                const copiar = e.target.closest("#adj-ar-copiar-caminho");
                if (copiar) {
                    const span = resultadoBody.querySelector("#adj-ar-caminho");
                    const caminho = copiar.dataset.copia || (span ? span.textContent : "");
                    this._copiarTexto(caminho).then((ok) => {
                        if (ok && typeof window !== "undefined" && typeof window.showToast === "function") {
                            window.showToast("Caminho do arquivo tratado copiado.", "success");
                        }
                    });
                    return;
                }
                if (e.target.closest("#adj-ar-descartar")) this._descartarRenderAudio(clip.id);
            });
        }
    }

    // ==================== N2/N3: explicações clicáveis (fonte única: glossário do servidor) ====================

    /** TTL do cache do glossário, na mesma disciplina da cota e dos campos da nuvem. */
    _GLOSSARIO_TTL_MS() { return 60000; }

    /** Chaves candidatas do glossário para uma métrica do diagnóstico. O servidor já
     *  nomeia as métricas (selos[].metrica); o apelido extra cobre a chave curta que
     *  o glossário pode usar. Vira ícone só a PRIMEIRA candidata que existir. Puro. */
    _chaveExplicaMetrica(metrica) {
        // A chamada vem de avaliacao.selos[].metrica, cujos valores sao os nomes
        // que avaliar() usa - NAO os nomes dos campos do diagnostico. A primeira
        // versao indexava por lufs_i/true_peak_db/noise_floor_db e por isso
        // nenhuma metrica do diagnostico ganhava icone. As chaves do lado
        // direito sao as REAIS de src/nlp/audio_glossario.py.
        const candidatas = {
            loudness: "loudness",
            pico_real: "pico_real",
            clipping: "clipping",
            ruido: "piso_ruido",
            dinamica: "dinamica_lra",
            estereo: "correlacao_canais",
            // nomes de campo do diagnostico, caso algum chamador use o dict cru
            lufs_i: "loudness",
            true_peak_db: "pico_real",
            noise_floor_db: "piso_ruido",
            lra: "dinamica_lra",
            clip_pct: "clipping",
            peak_count: "clipping",
            stereo_corr: "correlacao_canais",
        };
        return candidatas[String(metrica || "")] || "";
    }

    /** Chaves candidatas do glossário para um controle ao vivo (EQ/dinâmica). Puro. */
    _chaveExplicaControle(prop) {
        // Chaves REAIS de src/nlp/audio_glossario.py, conferidas contra
        // GET /api/audio/glossario. A primeira versao desta tabela foi escrita
        // antes do glossario existir e usava nomes inventados (eq_low, gate_db,
        // comp_ratio): nenhum casava, e o efeito era o icone sumir em silencio.
        const candidatas = {
            hpf: "hpf",
            low: "eq_bandas",
            mid: "eq_bandas",
            high: "eq_bandas",
            gate_db: "gate",
            comp_ratio: "compressor",
            comp_thresh_db: "compressor",
            makeup_db: "makeup",
        };
        return candidatas[String(prop || "")] || "";
    }

    /** Âncora inertíssima onde o ícone (i) entra DEPOIS que o glossário chegar do
     *  servidor. Recebe as chaves candidatas separadas por espaço; sem candidatas,
     *  não há âncora nenhuma. Pura. */
    _slotExplica(candidatas) {
        const chaves = String(candidatas || "").trim();
        return chaves ? `<span class="capiau-explica-slot" data-explica="${this._audioDiagEsc(chaves)}"></span>` : "";
    }

    /** GET /api/audio/glossario (contrato N2). Cache curto de sessão + dedupe, como a
     *  cota e os campos da nuvem. Falha de HTTP/rede/corpo inútil devolve null e NÃO
     *  envenena o cache: os ícones não aparecem e o painel segue 100% usável — ícone
     *  que abre painel vazio é pior que ícone nenhum. */
    async _consultarGlossario() {
        const agora = Date.now();
        if (this._glossarioCache !== null && (agora - this._glossarioQuando) < this._GLOSSARIO_TTL_MS()) {
            return this._glossarioCache;
        }
        if (this._glossarioEmVoo) return this._glossarioEmVoo;
        this._glossarioEmVoo = (async () => {
            const buscar = this._fetchGlossarioDuble || fetch;
            let entradas = null;
            try {
                const resp = await buscar("/api/audio/glossario");
                if (resp.ok) {
                    entradas = this._validarGlossario(await resp.json());
                    if (entradas === null) console.error("[timeline] rota do glossário respondeu um corpo inutilizável; seguindo sem ícones de explicação.");
                } else {
                    console.error(`[timeline] rota do glossário respondeu HTTP ${resp.status}; seguindo sem ícones de explicação.`);
                }
            } catch (err) {
                console.error("[timeline] falha ao consultar o glossário de áudio:", err);
            }
            if (entradas !== null) {
                this._glossarioCache = entradas;
                this._glossarioQuando = Date.now();
            }
            this._glossarioEmVoo = null;
            return entradas;
        })();
        return this._glossarioEmVoo;
    }

    /** Valida o corpo contra o contrato N2 ({ok, total, entradas:{chave:{titulo,resumo,
     *  detalhe,na_pratica,secao,relacionado}}}) e devolve o mapa usável — ou null.
     *  Entrada sem título não tem o que mostrar; relacionado inexistente nunca vira link. */
    _validarGlossario(resposta) {
        if (!resposta || typeof resposta !== "object" || resposta.ok !== true) return null;
        const bruto = (resposta.entradas && typeof resposta.entradas === "object" && !Array.isArray(resposta.entradas)) ? resposta.entradas : null;
        if (!bruto) return null;
        const entradas = {};
        for (const chave of Object.keys(bruto)) {
            const def = bruto[chave];
            if (!def || typeof def === "string" || Array.isArray(def)) continue;
            const titulo = String(def.titulo || "").trim();
            if (!titulo) continue;
            entradas[chave] = {
                titulo,
                resumo: String(def.resumo || ""),
                detalhe: String(def.detalhe || ""),
                na_pratica: String(def.na_pratica || ""),
                secao: String(def.secao || ""),
                relacionado: Array.isArray(def.relacionado) ? def.relacionado.map(r => String(r)).filter(Boolean) : [],
            };
        }
        return Object.keys(entradas).length > 0 ? entradas : null;
    }

    /** Troca cada âncora que tenha entrada no glossário pelo botão (i) - sutil, com o
     *  resumo curtinho na tooltip global de hover; o detalhado vem no CLIQUE. Âncora
     *  sem entrada é removida (rota falhou => nenhum ícone aparece). Reancora no DOM
     *  vivo porque o painel pode ter sido redesenhado durante a espera. */
    _montarIconesExplica(container) {
        return Promise.resolve(this._consultarGlossario()).then((entradas) => {
            const doc = (container && container.ownerDocument) || document;
            const raiz = doc.getElementById("adjustments-panel-content") || container;
            if (!raiz) return entradas;
            raiz.querySelectorAll(".capiau-explica-slot[data-explica]").forEach((slot) => {
                const lista = String(slot.dataset.explica || "").split(/\s+/).filter(Boolean);
                const chave = lista.find(k => entradas && entradas[k]) || null;
                if (!chave) { slot.remove(); return; }
                const btn = doc.createElement("button");
                btn.type = "button";
                btn.className = "capiau-explica";
                btn.dataset.explicaChave = chave;
                btn.setAttribute("aria-label", `Explicar: ${entradas[chave].titulo}`);
                if (entradas[chave].resumo) btn.setAttribute("data-tooltip", this._audioDiagEsc(entradas[chave].resumo));
                btn.innerHTML = '<i class="fa-solid fa-circle-info"></i>';
                slot.replaceWith(btn);
            });
            // Painel que ficou órfão de um redesenho não sobra como estado fantasma.
            if (this._explicaAberta && this._explicaAberta.painel && !this._explicaAberta.painel.isConnected) {
                this._explicaAberta = null;
            }
            return entradas;
        });
    }

    /** Delegação de cliques dos (i): UM ouvinte por painel - o container persiste entre
     *  redesenhos, então a marcação evita empilhar ouvintes a cada render. O clique no
     *  ícone não vaza para os handlers de seção (stopPropagation). */
    _ligarDelegacaoExplica(container) {
        if (!container || container.__capiauExplicaLigado) return;
        container.__capiauExplicaLigado = true;
        container.addEventListener("click", (e) => {
            const icone = e.target.closest(".capiau-explica");
            if (!icone) return;
            e.stopPropagation();
            this._alternarExplica(container, icone.dataset.explicaChave, icone);
        });
    }

    /** Clique no (i): segundo clique no MESMO ícone fecha; outro ícone fecha o anterior
     *  e abre o delele - UM painel aberto por vez, nunca dois. */
    _alternarExplica(container, chave, icone) {
        const aberto = this._explicaAberta;
        if (aberto && aberto.painel && aberto.painel.isConnected && aberto.chave === chave) {
            aberto.painel.remove();
            this._explicaAberta = null;
            return;
        }
        this._abrirPainelExplica(container, chave, icone, null);
    }

    /** Monta e posiciona o painel detalhado junto ao ícone (com as travas de canto do
     *  motor de tooltips da casa). Sem entrada no glossário não abre painel vazio. */
    _abrirPainelExplica(container, chave, icone, herdarDe) {
        const entrada = (this._glossarioCache || {})[chave] || null;
        if (!entrada) return;
        const doc = (container && container.ownerDocument) || document;
        if (this._explicaAberta && this._explicaAberta.painel) this._explicaAberta.painel.remove();
        const painel = doc.createElement("div");
        painel.className = "capiau-explica-painel";
        painel.dataset.explicaAtual = chave;
        painel.innerHTML = this._painelExplicaInner(entrada);
        doc.body.appendChild(painel);

        // Posição: perto do ícone; navegação por relacionados mantém o lugar do painel anterior.
        const margem = 8;
        const win = doc.defaultView || window;
        const rect = painel.getBoundingClientRect();
        const ancora = (icone && icone.isConnected) ? icone.getBoundingClientRect() : null;
        let top;
        let left;
        if (ancora) {
            top = ancora.bottom + 6;
            left = ancora.left;
            if (top + rect.height > win.innerHeight - margem) top = Math.max(margem, ancora.top - rect.height - 6);
        } else if (herdarDe && herdarDe.isConnected) {
            const r0 = herdarDe.getBoundingClientRect();
            top = r0.top;
            left = r0.left;
        } else {
            top = margem;
            left = win.innerWidth - rect.width - margem;
        }
        if (left + rect.width > win.innerWidth - margem) left = Math.max(margem, win.innerWidth - rect.width - margem);
        if (left < margem) left = margem;
        painel.style.position = "fixed";
        painel.style.top = `${Math.round(top)}px`;
        painel.style.left = `${Math.round(left)}px`;
        painel.style.zIndex = "10000";

        // Cabos do próprio painel: fechar e navegar para relacionados (delegação).
        painel.addEventListener("click", (e) => {
            const fechar = e.target.closest(".capiau-explica-fechar");
            if (fechar) {
                e.stopPropagation();
                painel.remove();
                if (this._explicaAberta && this._explicaAberta.painel === painel) this._explicaAberta = null;
                return;
            }
            const vai = e.target.closest("[data-explica-vai]");
            if (vai) {
                e.stopPropagation();
                this._navegarExplica(painel, vai.dataset.explicaVai);
            }
        });

        this._explicaAberta = { chave, painel };
    }

    /** Relacionado clicado: o MESMO painel passa a mostrar a outra entrada (o título
     *  novo também precisa existir no glossário; link morto nunca fica no ar). */
    _navegarExplica(painel, chave) {
        const entrada = (this._glossarioCache || {})[chave] || null;
        if (!entrada) {
            painel.remove();
            if (this._explicaAberta && this._explicaAberta.painel === painel) this._explicaAberta = null;
            return;
        }
        painel.dataset.explicaAtual = chave;
        painel.innerHTML = this._painelExplicaInner(entrada);
        this._explicaAberta = { chave, painel };
    }

    /** Corpo do painel: título, resumo, detalhe e o bloco "Na prática" destacado;
     *  relacionados viram botões que levam direto à explicação deles. Puro. */
    _painelExplicaInner(entrada) {
        const esc = this._audioDiagEsc;
        const relacionados = (Array.isArray(entrada.relacionado) ? entrada.relacionado : []).map((ch) => {
            const alvo = (this._glossarioCache || {})[ch] || null;
            if (!alvo) return "";
            return `<button type="button" class="capiau-explica-rel" data-explica-vai="${esc(ch)}">${esc(alvo.titulo)} <i class="fa-solid fa-arrow-right"></i></button>`;
        }).filter(Boolean).join("");
        return `
            <div class="capiau-explica-cabecalho">
                <span class="capiau-explica-titulo">${esc(entrada.titulo)}</span>
                <button type="button" class="capiau-explica-fechar" aria-label="Fechar explicação"><i class="fa-solid fa-xmark"></i></button>
            </div>
            ${entrada.resumo ? `<div class="capiau-explica-resumo" style="white-space:pre-line;">${esc(entrada.resumo)}</div>` : ""}
            ${entrada.detalhe ? `<div class="capiau-explica-detalhe" style="white-space:pre-line;">${esc(entrada.detalhe)}</div>` : ""}
            ${entrada.na_pratica ? `<div class="capiau-explica-pratica"><span class="capiau-explica-pratica-rotulo">Na prática</span><span style="white-space:pre-line;">${esc(entrada.na_pratica)}</span></div>` : ""}
            ${relacionados ? `<div class="capiau-explica-relacionados"><span class="capiau-explica-rel-rotulo">Relacionados</span>${relacionados}</div>` : ""}
        `;
    }

    async runAudioDiagnosis(container, clipId) {
        const btn = container.querySelector("#adj-audio-diag-run");
        let body = container.querySelector("#adj-audio-diag-body");
        if (!btn || !body) return;

        const clip = STATE.activeTimelineCuts.find(c => c.id === clipId);
        if (!clip) return;

        const videoId = (clip.video_id !== undefined && clip.video_id !== null) ? clip.video_id : null;
        const inS = Number(clip.in);
        const outS = Number(clip.out);

        this.audioDiagCache = this.audioDiagCache || {};
        if (videoId === null || !isFinite(inS) || !isFinite(outS) || outS <= inS) {
            body.innerHTML = this._audioDiagResultInner({ ok: false, erro: "Clipe sem fonte de áudio ou intervalo in/out inválido para análise." });
            return;
        }

        const cacheKey = `${videoId}|${inS.toFixed(3)}|${outS.toFixed(3)}`;
        const refresh = Boolean(this.audioDiagCache[cacheKey]);

        const origHtml = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> Analisando...';
        body.innerHTML = `
            <div style="font-size:var(--fs-10); color:var(--text-muted); padding:var(--sp-6) 0; display:flex; gap:var(--sp-6); align-items:center;">
                <i class="fa-solid fa-circle-notch fa-spin"></i>
                <span>Analisando o trecho com ffmpeg (ebur128 + astats)...</span>
            </div>
        `;

        let data = null;
        let falha = null;
        try {
            const resp = await fetch(`/api/video/${videoId}/audio/analysis?in=${inS.toFixed(3)}&out=${outS.toFixed(3)}${refresh ? "&refresh=true" : ""}`);
            if (resp.ok) {
                data = await resp.json();
            } else {
                falha = await this._extrairErroHttpAudio(resp, "Vídeo não encontrado no servidor (HTTP 404).");
            }
        } catch (err) {
            falha = "Falha de rede ao contatar o servidor de análise.";
        }

        // O painel pode ter sido redesenhado durante a espera; reancorar no DOM vivo.
        btn.disabled = false;
        btn.innerHTML = origHtml;
        body = container.querySelector("#adj-audio-diag-body") || body;
        this._montarIconesExplica(container).catch((err) => console.error("[timeline] falha ao montar os ícones de explicação:", err));

        if (falha) {
            body.innerHTML = this._audioDiagResultInner({ ok: false, erro: falha });
            return;
        }
        if (!data || data.ok !== true) {
            body.innerHTML = this._audioDiagResultInner(data || { ok: false });
            return;
        }

        this.audioDiagCache[cacheKey] = data;

        // Contrato D3: publica para o desenhador da faixa (timelineRenderer lê STATE.audioDiag).
        const diag = data.diag || {};
        STATE.audioDiag = STATE.audioDiag || {};
        STATE.audioDiag[cacheKey] = {
            video_id: videoId,
            in_s: inS,
            out_s: outS,
            envelope: Array.isArray(diag.envelope) ? diag.envelope : [],
            momentos: Array.isArray(diag.momentos) ? diag.momentos : [],
            quando: Date.now()
        };

        this._audioDiagMomentsExpanded = false;
        body.innerHTML = this._audioDiagResultInner(data);

        // Redesenho da timeline pelo caminho que o arquivo já usa.
        if (this.renderer) this.renderer.requestRedraw();
    }

    attachAdjustmentsListeners(container, clipId) {
        const clip = STATE.activeTimelineCuts.find(c => c.id === clipId);
        if (!clip) return;

        const fps = TIMELINE_STATE.fps || 24;
        const clipStartFrame = clip.timelineStartFrame !== undefined ? clip.timelineStartFrame : Math.round((clip.timeline_start || 0) * fps);
        const relTimeS = Math.max(0, (TIMELINE_STATE.playheadFrame - clipStartFrame) / fps);

        // ── Botões de Ação de Keyframes (Toggle Stopwatch, Add/Remove Diamond, Prev/Next) ──
        container.querySelectorAll("button[data-kf-action]").forEach(btn => {
            btn.onclick = (e) => {
                e.stopPropagation();
                const action = btn.dataset.kfAction;
                const prop = btn.dataset.prop;
                TIMELINE_HISTORY.begin();

                if (action === "toggle") {
                    const cuts = [...STATE.activeTimelineCuts];
                    const targetClip = cuts.find(c => c.id === clipId);
                    if (targetClip) {
                        let currentVal = 0;
                        if (prop === "scale") {
                            const tf = (targetClip.effects || []).find(ef => ef.type === "transform");
                            currentVal = tf && tf.scale !== undefined ? tf.scale : 1.0;
                        } else if (prop === "opacity") {
                            const tf = (targetClip.effects || []).find(ef => ef.type === "transform");
                            currentVal = tf && tf.opacity !== undefined ? tf.opacity : 1.0;
                        } else if (prop === "x" || prop === "y" || prop === "rotation") {
                            const tf = (targetClip.effects || []).find(ef => ef.type === "transform");
                            currentVal = tf && tf[prop] !== undefined ? tf[prop] : 0;
                        } else if (targetClip[prop] !== undefined) {
                            currentVal = targetClip[prop];
                        }
                        toggleKeyframing(targetClip, prop, currentVal, relTimeS);
                        STATE.activeTimelineCuts = cuts;
                        TIMELINE_HISTORY.commit();
                        this.renderAdjustmentsPanel(targetClip);
                        if (this.renderer) this.renderer.requestRedraw();
                    }
                } else if (action === "diamond") {
                    const cuts = [...STATE.activeTimelineCuts];
                    const targetClip = cuts.find(c => c.id === clipId);
                    if (targetClip) {
                        const atKf = getKeyframeAt(targetClip, prop, relTimeS);
                        if (atKf) {
                            removeKeyframe(targetClip, prop, relTimeS);
                        } else {
                            let currentVal = evaluateClipProperty(targetClip, prop, relTimeS, null);
                            if (currentVal === null) {
                                if (prop === "scale" || prop === "opacity") currentVal = 1.0;
                                else currentVal = targetClip[prop] !== undefined ? targetClip[prop] : 0;
                            }
                            addOrUpdateKeyframe(targetClip, prop, relTimeS, currentVal, "linear");
                        }
                        STATE.activeTimelineCuts = cuts;
                        TIMELINE_HISTORY.commit();
                        this.renderAdjustmentsPanel(targetClip);
                        if (this.renderer) this.renderer.requestRedraw();
                    }
                } else if (action === "prev") {
                    const prevTime = getPrevKeyframeTime(clip, prop, relTimeS);
                    if (prevTime !== null) {
                        const targetFrame = clipStartFrame + Math.round(prevTime * fps);
                        TIMELINE_STATE.setPlayheadFrame(targetFrame);
                    }
                } else if (action === "next") {
                    const nextTime = getNextKeyframeTime(clip, prop, relTimeS);
                    if (nextTime !== null) {
                        const targetFrame = clipStartFrame + Math.round(nextTime * fps);
                        TIMELINE_STATE.setPlayheadFrame(targetFrame);
                    }
                }
            };
        });

        // ── Dropdowns de Curva Easing de Keyframes ──
        container.querySelectorAll("select[data-kf-easing-prop]").forEach(sel => {
            sel.onchange = (e) => {
                e.stopPropagation();
                const prop = sel.dataset.kfEasingProp;
                const cuts = [...STATE.activeTimelineCuts];
                const targetClip = cuts.find(c => c.id === clipId);
                if (targetClip) {
                    const atKf = getKeyframeAt(targetClip, prop, relTimeS);
                    if (atKf) {
                        atKf.easing = sel.value;
                        STATE.activeTimelineCuts = cuts;
                        TIMELINE_HISTORY.commit();
                        if (this.renderer) this.renderer.requestRedraw();
                    }
                }
            };
        });

        // ── Propriedades de Tipografia & Texto ──
        container.querySelectorAll("[data-text-prop]").forEach(input => {
            const prop = input.dataset.textProp;
            const eventName = (input.tagName === "TEXTAREA" || input.tagName === "INPUT") ? "input" : "change";

            if (prop === "textCategory") {
                // Categoria muda funcionamento (bloco de legenda) e visual (preset da categoria).
                input.addEventListener("change", () => {
                    const cuts = [...STATE.activeTimelineCuts];
                    const idx = cuts.findIndex(c => c.id === clipId);
                    if (idx < 0) return;
                    TIMELINE_HISTORY.begin();
                    const novo = aplicarCategoriaTexto(cuts[idx], input.value);
                    cuts[idx] = novo;
                    STATE.activeTimelineCuts = cuts;
                    TIMELINE_HISTORY.commit();
                    if (novo.fontFamily) ensureFontLoaded(novo.fontFamily, novo.fontStyle);
                    STATE.emit("timelineCutsUpdated", cuts);
                    this.renderAdjustmentsPanel(novo);
                    if (this.renderer) this.renderer.requestRedraw();
                });
                return;
            }

            input.addEventListener(eventName, () => {
                TIMELINE_HISTORY.begin();
                const cuts = [...STATE.activeTimelineCuts];
                const targetClip = cuts.find(c => c.id === clipId);
                if (targetClip) {
                    let val = input.value;
                    if (input.type === "range" || input.type === "number") {
                        val = parseFloat(val);
                        const disp = input.nextElementSibling;
                        if (disp && disp.classList.contains("value-disp")) {
                            disp.textContent = `${val}px`;
                        }
                    }
                    if (prop === "text" && targetClip.text !== val && targetClip.legenda) {
                        targetClip.legenda = { ...targetClip.legenda, editada: true };
                    }
                    targetClip[prop] = val;

                    if (hasKeyframes(targetClip, prop)) {
                        addOrUpdateKeyframe(targetClip, prop, relTimeS, val, "linear");
                    }

                    STATE.activeTimelineCuts = cuts;
                    if (this.renderer) this.renderer.requestRedraw();
                }
            });

            if (eventName === "input") {
                input.addEventListener("change", () => {
                    TIMELINE_HISTORY.commit();
                });
            }
        });

        container.querySelectorAll("button[data-text-align]").forEach(btn => {
            btn.onclick = () => {
                const align = btn.dataset.textAlign;
                TIMELINE_HISTORY.begin();
                const cuts = [...STATE.activeTimelineCuts];
                const targetClip = cuts.find(c => c.id === clipId);
                if (targetClip) {
                    targetClip.alignment = align;
                    STATE.activeTimelineCuts = cuts;
                    TIMELINE_HISTORY.commit();
                    this.renderAdjustmentsPanel(targetClip);
                    if (this.renderer) this.renderer.requestRedraw();
                }
            };
        });

        // ── Controles de Fundo (Modo, Opacidade e Cor) ──
        const selectBgMode = container.querySelector("select[data-text-bg-mode]");
        if (selectBgMode) {
            selectBgMode.onchange = () => {
                const mode = selectBgMode.value;
                TIMELINE_HISTORY.begin();
                const cuts = [...STATE.activeTimelineCuts];
                const targetClip = cuts.find(c => c.id === clipId);
                if (targetClip) {
                    targetClip.bgMode = mode;
                    if (mode === "transparent") {
                        targetClip.backgroundColor = "transparent";
                    } else if (mode === "glass_dark") {
                        targetClip.backgroundColor = "rgba(10, 8, 16, 0.75)";
                    } else if (mode === "glass_light") {
                        targetClip.backgroundColor = "rgba(255, 255, 255, 0.25)";
                    } else if (mode === "solid") {
                        const hex = targetClip.bgColorHex || "#000000";
                        targetClip.backgroundColor = hex;
                    }
                    STATE.activeTimelineCuts = cuts;
                    TIMELINE_HISTORY.commit();
                    this.renderAdjustmentsPanel(targetClip);
                    if (this.renderer) this.renderer.requestRedraw();
                }
            };
        }

        const inputBgOpacity = container.querySelector("input[data-text-bg-opacity]");
        if (inputBgOpacity) {
            inputBgOpacity.oninput = () => {
                const pct = parseInt(inputBgOpacity.value);
                const disp = inputBgOpacity.nextElementSibling;
                if (disp && disp.classList.contains("value-disp")) {
                    disp.textContent = `${pct}%`;
                }
                const cuts = [...STATE.activeTimelineCuts];
                const targetClip = cuts.find(c => c.id === clipId);
                if (targetClip) {
                    const alpha = pct / 100;
                    let hex = targetClip.bgColorHex || "#000000";
                    if (typeof targetClip.backgroundColor === "string" && targetClip.backgroundColor.startsWith("#")) {
                        hex = targetClip.backgroundColor;
                    }
                    let clean = hex.replace("#", "");
                    if (clean.length === 3) clean = clean.split("").map(c => c + c).join("");
                    const r = parseInt(clean.slice(0, 2), 16) || 0;
                    const g = parseInt(clean.slice(2, 4), 16) || 0;
                    const b = parseInt(clean.slice(4, 6), 16) || 0;
                    targetClip.backgroundColor = `rgba(${r}, ${g}, ${b}, ${alpha})`;
                    targetClip.bgMode = alpha >= 0.98 ? "solid" : "glass_dark";
                    STATE.activeTimelineCuts = cuts;
                    if (this.renderer) this.renderer.requestRedraw();
                }
            };
            inputBgOpacity.onchange = () => {
                TIMELINE_HISTORY.commit();
            };
        }

        const inputBgColor = container.querySelector("input[data-text-bg-color]");
        if (inputBgColor) {
            inputBgColor.oninput = () => {
                const hex = inputBgColor.value;
                const cuts = [...STATE.activeTimelineCuts];
                const targetClip = cuts.find(c => c.id === clipId);
                if (targetClip) {
                    targetClip.bgColorHex = hex;
                    let clean = hex.replace("#", "");
                    if (clean.length === 3) clean = clean.split("").map(c => c + c).join("");
                    const r = parseInt(clean.slice(0, 2), 16) || 0;
                    const g = parseInt(clean.slice(2, 4), 16) || 0;
                    const b = parseInt(clean.slice(4, 6), 16) || 0;

                    let alpha = 0.75;
                    if (typeof targetClip.backgroundColor === "string" && targetClip.backgroundColor.startsWith("rgba")) {
                        const m = targetClip.backgroundColor.match(/rgba?\(\d+,\s*\d+,\s*\d+,\s*([\d.]+)\)/);
                        if (m) alpha = parseFloat(m[1]);
                    } else if (targetClip.bgMode === "solid") {
                        alpha = 1.0;
                    }
                    targetClip.backgroundColor = alpha >= 0.98 ? hex : `rgba(${r}, ${g}, ${b}, ${alpha})`;
                    STATE.activeTimelineCuts = cuts;
                    if (this.renderer) this.renderer.requestRedraw();
                }
            };
            inputBgColor.onchange = () => {
                TIMELINE_HISTORY.commit();
            };
        }

        // ── Botões de Abertura do Catálogo de Fontes & Brand Kit ──
        const btnOpenFontCat = container.querySelector("#btn-open-font-catalog");
        if (btnOpenFontCat) {
            btnOpenFontCat.onclick = () => {
                FONT_MODAL.open(clipId, "catalog");
            };
        }

        const btnOpenBrandKit = container.querySelector("#btn-open-brandkit-modal");
        if (btnOpenBrandKit) {
            btnOpenBrandKit.onclick = () => {
                FONT_MODAL.open(clipId, "brandkit");
            };
        }

        // Diagnóstico de áudio (somente leitura: não cria efeito no clipe e não dispara autosave)
        const diagRunBtn = container.querySelector("#adj-audio-diag-run");
        if (diagRunBtn) {
            diagRunBtn.onclick = async (e) => {
                e.stopPropagation();
                await this.runAudioDiagnosis(container, clipId);
            };
        }

        // Controles de Lote / Sincronização da Mídia
        const btnToggleSync = container.querySelector("#btn-toggle-sync-media-cuts");
        if (btnToggleSync) {
            btnToggleSync.onclick = () => {
                this.syncMediaCutsMode = !this.syncMediaCutsMode;
                this.renderAdjustmentsPanel(clip);
                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    let mediaName = "mídia";
                    if (clip.type === "photo") {
                        const p = STATE.allPhotos.find(ph => String(ph.id) === String(clip.photo_id));
                        mediaName = p ? (p.title || p.filename) : "foto";
                    } else {
                        const v = STATE.allVideos.find(vd => String(vd.id) === String(clip.video_id));
                        mediaName = v ? (v.title || v.filename) : "vídeo";
                    }
                    if (this.syncMediaCutsMode) {
                        window.showToast(`Sincronização ativada: ajustando todos os ${totalMediaCuts} cortes de "${mediaName}" simultaneamente.`, "info");
                    } else {
                        window.showToast("Sincronização desativada: ajustando apenas o corte selecionado.", "info");
                    }
                }
            };
        }

        const btnPropagate = container.querySelector("#btn-propagate-media-cuts");
        if (btnPropagate) {
            btnPropagate.onclick = () => {
                this.propagateAdjustmentsToAllMediaCuts(clip.id);
            };
        }

        // Momentos de estouro: clique leva o playhead até o instante da fonte;
        // "Ver mais/Ver menos" expande a lista sem redesenhar o painel inteiro.
        const diagBody = container.querySelector("#adj-audio-diag-body");
        if (diagBody) {
            diagBody.onclick = (e) => {
                const jump = e.target.closest(".adj-diag-jump");
                if (jump) {
                    const clipAlvo = STATE.activeTimelineCuts.find(c => c.id === clipId);
                    const destino = this._audioDiagSourceToTimelineFrame(clipAlvo, parseFloat(jump.dataset.time));
                    if (destino !== null) {
                        this.updatePlayhead(destino);
                        if (this.renderer) this.renderer.requestRedraw();
                    }
                    return;
                }
                if (e.target.closest(".adj-diag-more")) {
                    this._audioDiagMomentsExpanded = !this._audioDiagMomentsExpanded;
                    const liveBody = container.querySelector("#adj-audio-diag-body");
                    if (liveBody && this._audioDiagLastData) {
                        liveBody.innerHTML = this._audioDiagResultInner(this._audioDiagLastData, this._audioDiagMomentsExpanded);
                        this._montarIconesExplica(container).catch((err) => console.error("[timeline] falha ao montar os ícones de explicação:", err));
                    }
                }
            };
        }

        // Fades
        const fi = container.querySelector("#adj-fadein");
        const fo = container.querySelector("#adj-fadeout");
        const fic = container.querySelector("#adj-fadein-curve");
        const foc = container.querySelector("#adj-fadeout-curve");
        if (fi) {
            fi.oninput = () => {
                const val = parseFloat(fi.value) || 0;
                fi.setAttribute("data-tooltip", `Fade In: ${val}s`);
            };
            fi.onchange = () => {
                const val = parseFloat(fi.value) || 0;
                fi.setAttribute("data-tooltip", `Fade In: ${val}s`);
                const curve = fic ? fic.value : "linear";
                this.setClipFade(clipId, "in", val, curve);
                if (this.renderer) this.renderer.requestRedraw();
            };
        }
        if (fo) {
            fo.oninput = () => {
                const val = parseFloat(fo.value) || 0;
                fo.setAttribute("data-tooltip", `Fade Out: ${val}s`);
            };
            fo.onchange = () => {
                const val = parseFloat(fo.value) || 0;
                fo.setAttribute("data-tooltip", `Fade Out: ${val}s`);
                const curve = foc ? foc.value : "linear";
                this.setClipFade(clipId, "out", val, curve);
                if (this.renderer) this.renderer.requestRedraw();
            };
        }
        if (fic) {
            fic.onchange = () => {
                const curve = fic.value;
                this.setClipFadeCurve(clipId, "in", curve, 0);
                if (this.renderer) this.renderer.requestRedraw();
            };
        }
        if (foc) {
            foc.onchange = () => {
                const curve = foc.value;
                this.setClipFadeCurve(clipId, "out", curve, 0);
                if (this.renderer) this.renderer.requestRedraw();
            };
        }

        // Stepper flat buttons para fades (apenas traços sem box depois do 's')
        container.querySelectorAll(".btn-fade-step").forEach(btn => {
            btn.onclick = (e) => {
                e.stopPropagation();
                const targetId = btn.dataset.target;
                const dir = btn.dataset.dir;
                const input = container.querySelector(`#${targetId}`);
                if (!input) return;

                let cur = parseFloat(input.value) || 0;
                if (dir === "up") {
                    cur = Math.round((cur + 0.1) * 10) / 10;
                } else {
                    cur = Math.max(0, Math.round((cur - 0.1) * 10) / 10);
                }
                input.value = cur;
                const tooltipText = `${targetId === "adj-fadein" ? "Fade In" : "Fade Out"}: ${cur}s`;
                input.setAttribute("data-tooltip", tooltipText);
                
                const side = targetId === "adj-fadein" ? "in" : "out";
                const curveSelect = side === "in" ? fic : foc;
                const curve = curveSelect ? curveSelect.value : "linear";
                this.setClipFade(clipId, side, cur, curve);
                if (this.renderer) this.renderer.requestRedraw();
            };
        });

        // Enquadramento (fit/fill)
        container.querySelectorAll(".nle-select-btn").forEach(btn => {
            btn.onclick = () => {
                const action = btn.dataset.action;
                const [kind, val] = action.split(":");
                if (kind === "fit") {
                    this.setClipFit(clipId, val);
                }
            };
        });

        // Presets Ken Burns
        const kbSelect = container.querySelector("#adj-kb-preset");
        if (kbSelect) {
            kbSelect.onchange = () => {
                this.setClipKenBurns(clipId, kbSelect.value);
            };
        }

        // Transformações (Geometria)
        const propLabels = { x: "Posição X", y: "Posição Y", scale: "Escala", rotation: "Rotação", opacity: "Opacidade" };
        container.querySelectorAll("input[data-prop]").forEach(slider => {
            const prop = slider.dataset.prop;
            const disp = slider.nextElementSibling;
            const defaults = { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100 };

            slider.oninput = () => {
                TIMELINE_HISTORY.begin();
                let rawVal = parseFloat(slider.value);
                let val = rawVal;
                let activeGuides = [];

                const cuts = [...STATE.activeTimelineCuts];
                const targetClip = cuts.find(c => c.id === clipId);
                const currentEffects = (targetClip && targetClip.effects) ? targetClip.effects : [];
                const currentTf = currentEffects.find(e => e.type === "transform") || {};
                const currentCrop = currentEffects.find(e => e.type === "crop") || {};
                const scaleVal = currentTf.scale !== undefined ? currentTf.scale : 1.0;
                const pp = (window.player && window.player.programPlayer) ? window.player.programPlayer : null;

                if (prop === "x" && pp && typeof pp.calculateTransformSnap === "function") {
                    const snap = pp.calculateTransformSnap(rawVal, currentTf.y || 0, scaleVal, currentCrop);
                    if (snap.guides && snap.guides.length > 0 && snap.guides.some(g => g === "left" || g === "right" || g === "center-x")) {
                        val = snap.x;
                        slider.value = val;
                        activeGuides = snap.guides.filter(g => g === "left" || g === "right" || g === "center-x");
                    }
                } else if (prop === "y" && pp && typeof pp.calculateTransformSnap === "function") {
                    const snap = pp.calculateTransformSnap(currentTf.x || 0, rawVal, scaleVal, currentCrop);
                    if (snap.guides && snap.guides.length > 0 && snap.guides.some(g => g === "top" || g === "bottom" || g === "center-y")) {
                        val = snap.y;
                        slider.value = val;
                        activeGuides = snap.guides.filter(g => g === "top" || g === "bottom" || g === "center-y");
                    }
                } else if (prop === "scale") {
                    if (Math.abs(rawVal - 100) <= 2) {
                        val = 100;
                        slider.value = 100;
                        activeGuides = ["left", "right", "top", "bottom"];
                    }
                    val = val / 100;
                } else if (prop === "opacity") {
                    val = val / 100;
                }

                if (pp && typeof pp.showSnapGuides === "function") {
                    pp.showSnapGuides(activeGuides);
                }

                const dispText = slider.value + (prop === "rotation" ? "°" : "%");
                if (disp) {
                    disp.textContent = dispText;
                }
                const tooltipText = `${propLabels[prop] || prop}: ${dispText}`;
                slider.setAttribute("data-tooltip", tooltipText);
                const globalTooltip = slider.ownerDocument.getElementById("global-tooltip");
                if (globalTooltip && globalTooltip.classList.contains("visible")) {
                    globalTooltip.textContent = tooltipText;
                }

                // Mutação rápida sem Undo/Redo no meio do arrasto para feedback em tempo real
                const targetCuts = this.syncMediaCutsMode ? this._getSameMediaVideoCuts(clip, cuts) : [targetClip].filter(Boolean);
                targetCuts.forEach(tc => {
                    tc.effects = tc.effects ? tc.effects.map(e => ({ ...e })) : [];
                    let tf = tc.effects.find(e => e.type === "transform");
                    if (!tf) {
                        tf = { type: "transform", scale: 1.0, x: 0, y: 0, rotation: 0, opacity: 1.0 };
                        tc.effects.push(tf);
                    }
                    tf[prop] = val;
                    if (hasKeyframes(tc, prop)) {
                        addOrUpdateKeyframe(tc, prop, relTimeS, val, "linear");
                    }
                });
                STATE.activeTimelineCuts = cuts;
                if (window.player?.programPlayer?.syncVideoToPlayhead) {
                    window.player.programPlayer.syncVideoToPlayhead();
                } else if (window.player?.syncVideoToPlayhead) {
                    window.player.syncVideoToPlayhead();
                }
                if (this.renderer) this.renderer.requestRedraw();
            };

            slider.onchange = () => {
                let val = parseFloat(slider.value);
                if (prop === "scale") val = val / 100;
                else if (prop === "opacity") val = val / 100;
                this.setClipTransform(clipId, prop, val);
                const cuts = [...STATE.activeTimelineCuts];
                const targetClip = cuts.find(c => c.id === clipId);
                if (targetClip && hasKeyframes(targetClip, prop)) {
                    addOrUpdateKeyframe(targetClip, prop, relTimeS, val, "linear");
                    STATE.activeTimelineCuts = cuts;
                    if (this.renderer) this.renderer.requestRedraw();
                }
                TIMELINE_HISTORY.commit();
                const pp = (window.player && window.player.programPlayer) ? window.player.programPlayer : null;
                if (pp && typeof pp.hideSnapGuides === "function") {
                    setTimeout(() => pp.hideSnapGuides(), 250);
                }
            };

            const endSliderSnap = () => {
                const pp = (window.player && window.player.programPlayer) ? window.player.programPlayer : null;
                if (pp && typeof pp.hideSnapGuides === "function") {
                    setTimeout(() => pp.hideSnapGuides(), 200);
                }
            };
            slider.addEventListener("pointerup", endSliderSnap);
            slider.addEventListener("mouseup", endSliderSnap);

            slider.addEventListener("dblclick", () => {
                const defVal = defaults[prop] !== undefined ? defaults[prop] : 0;
                slider.value = defVal;
                const dispText = defVal + (prop === "rotation" ? "°" : "%");
                if (disp) {
                    disp.textContent = dispText;
                }
                slider.setAttribute("data-tooltip", `${propLabels[prop] || prop}: ${dispText}`);
                let val = parseFloat(defVal);
                if (prop === "scale") val = val / 100;
                else if (prop === "opacity") val = val / 100;
                this.setClipTransform(clipId, prop, val);

                const pp = (window.player && window.player.programPlayer) ? window.player.programPlayer : null;
                if (pp && typeof pp.showSnapGuides === "function") {
                    if (prop === "x") pp.showSnapGuides(["center-x"]);
                    else if (prop === "y") pp.showSnapGuides(["center-y"]);
                    else if (prop === "scale") pp.showSnapGuides(["left", "right", "top", "bottom"]);
                    setTimeout(() => pp.hideSnapGuides(), 450);
                }
            });
        });

        // Modo de Mesclagem
        const blendModeSelect = container.querySelector("#adj-blend-mode");
        if (blendModeSelect) {
            blendModeSelect.onchange = () => {
                const mode = blendModeSelect.value || "normal";
                this.setClipBlendMode(clipId, mode);
                const cuts = [...STATE.activeTimelineCuts];
                const targetCuts = this.syncMediaCutsMode ? this._getSameMediaVideoCuts(clip, cuts) : [cuts.find(c => c.id === clipId)].filter(Boolean);
                targetCuts.forEach(tc => {
                    tc.blend_mode = mode;
                    tc.blendMode = mode;
                    let tf = (tc.effects || []).find(e => e.type === "transform");
                    if (!tf) {
                        tf = { type: "transform", scale: 1.0, x: 0, y: 0, rotation: 0, opacity: 1.0 };
                        if (!tc.effects) tc.effects = [];
                        tc.effects.push(tf);
                    }
                    tf.blend_mode = mode;
                    tf.blendMode = mode;
                });
                STATE.activeTimelineCuts = cuts;
                if (window.player?.programPlayer?.syncVideoToPlayhead) {
                    window.player.programPlayer.syncVideoToPlayhead();
                } else if (window.player?.syncVideoToPlayhead) {
                    window.player.syncVideoToPlayhead();
                }
                if (this.renderer) this.renderer.requestRedraw();
                TIMELINE_HISTORY.commit();
            };
        }

        // Recorte (Crop)
        const cropLabels = { left: "Recorte Esquerda", right: "Recorte Direita", top: "Recorte Topo", bottom: "Recorte Base" };
        container.querySelectorAll("input[data-crop]").forEach(slider => {
            const prop = slider.dataset.crop;
            const disp = slider.nextElementSibling;

            const applyPairClampFromDom = (rawValue) => {
                const oppKey = _CROP_OPPOSITE[prop];
                const oppSlider = oppKey ? container.querySelector(`input[data-crop="${oppKey}"]`) : null;
                const oppDomVal = oppSlider ? parseFloat(oppSlider.value) : 0;
                const targetCutNow = (STATE.activeTimelineCuts || []).find(c => c.id === clipId);
                const cropNow = (targetCutNow?.effects || []).find(e => e.type === "crop") || {};
                const pairState = {
                    ...cropNow,
                    ...(oppKey ? { [oppKey]: Number.isFinite(oppDomVal) ? oppDomVal : (cropNow[oppKey] || 0) } : {})
                };
                return clampCropPair(pairState, prop, rawValue);
            };

            slider.oninput = () => {
                TIMELINE_HISTORY.begin();
                const val = applyPairClampFromDom(parseFloat(slider.value));
                if (parseFloat(slider.value) !== val) {
                    slider.value = String(val);
                }

                const dispText = val + "%";
                if (disp) {
                    disp.textContent = dispText;
                }
                const tooltipText = `${cropLabels[prop] || prop}: ${dispText}`;
                slider.setAttribute("data-tooltip", tooltipText);
                const globalTooltip = slider.ownerDocument.getElementById("global-tooltip");
                if (globalTooltip && globalTooltip.classList.contains("visible")) {
                    globalTooltip.textContent = tooltipText;
                }

                const cuts = [...STATE.activeTimelineCuts];
                const targetClip = cuts.find(c => c.id === clipId);
                const targetCuts = this.syncMediaCutsMode ? this._getSameMediaVideoCuts(clip, cuts) : [targetClip].filter(Boolean);
                targetCuts.forEach(tc => {
                    tc.effects = tc.effects ? tc.effects.map(e => ({ ...e })) : [];
                    let crop = tc.effects.find(e => e.type === "crop");
                    if (!crop) {
                        crop = { type: "crop", top: 0, right: 0, bottom: 0, left: 0 };
                        tc.effects.push(crop);
                    }
                    crop[prop] = clampCropPair(crop, prop, val);
                });
                STATE.activeTimelineCuts = cuts;
                if (window.player?.programPlayer?.syncVideoToPlayhead) {
                    window.player.programPlayer.syncVideoToPlayhead();
                } else if (window.player?.syncVideoToPlayhead) {
                    window.player.syncVideoToPlayhead();
                }
                if (this.renderer && typeof this.renderer.requestRedraw === "function") {
                    this.renderer.requestRedraw();
                }
            };

            slider.onchange = () => {
                const val = applyPairClampFromDom(parseFloat(slider.value));
                if (parseFloat(slider.value) !== val) {
                    slider.value = String(val);
                    if (disp) disp.textContent = val + "%";
                    slider.setAttribute("data-tooltip", `${cropLabels[prop] || prop}: ${val}%`);
                }
                this.setClipCrop(clipId, prop, val);
                TIMELINE_HISTORY.commit();
            };

            slider.addEventListener("dblclick", () => {
                const defVal = 0;
                slider.value = defVal;
                if (disp) {
                    disp.textContent = defVal + "%";
                }
                slider.setAttribute("data-tooltip", `${cropLabels[prop] || prop}: ${defVal}%`);
                this.setClipCrop(clipId, prop, defVal);
            });
        });

        // Efeitos de Cor
        const colorLabels = { brightness: "Brilho", contrast: "Contraste", saturation: "Saturação", hue: "Matiz", sepia: "Sépia", grayscale: "Cinzas", blur: "Desfoque" };
        container.querySelectorAll("input[data-color]").forEach(slider => {
            const prop = slider.dataset.color;
            const disp = slider.nextElementSibling;
            const colorDefaults = {
                brightness: 0,
                contrast: 0,
                saturation: 100,
                hue: 0,
                sepia: 0,
                grayscale: 0,
                blur: 0
            };

            slider.oninput = () => {
                TIMELINE_HISTORY.begin();
                const val = parseFloat(slider.value);
                const dispText = slider.value + (prop === "blur" ? "px" : prop === "hue" ? "°" : "%");
                if (disp) {
                    disp.textContent = dispText;
                }
                const tooltipText = `${colorLabels[prop] || prop}: ${dispText}`;
                slider.setAttribute("data-tooltip", tooltipText);
                const globalTooltip = slider.ownerDocument.getElementById("global-tooltip");
                if (globalTooltip && globalTooltip.classList.contains("visible")) {
                    globalTooltip.textContent = tooltipText;
                }

                const cuts = [...STATE.activeTimelineCuts];
                const targetClip = cuts.find(c => c.id === clipId);
                const targetCuts = this.syncMediaCutsMode ? this._getSameMediaVideoCuts(clip, cuts) : [targetClip].filter(Boolean);
                targetCuts.forEach(tc => {
                    tc.effects = tc.effects ? tc.effects.map(e => ({ ...e })) : [];
                    let col = tc.effects.find(e => e.type === "color");
                    if (!col) {
                        col = { type: "color", brightness: 0, contrast: 0, saturation: 100, hue: 0, sepia: 0, grayscale: 0, blur: 0 };
                        tc.effects.push(col);
                    }
                    col[prop] = val;
                });
                STATE.activeTimelineCuts = cuts;
                if (window.player?.programPlayer?.syncVideoToPlayhead) {
                    window.player.programPlayer.syncVideoToPlayhead();
                } else if (window.player?.syncVideoToPlayhead) {
                    window.player.syncVideoToPlayhead();
                }
                if (this.renderer && typeof this.renderer.requestRedraw === "function") {
                    this.renderer.requestRedraw();
                }
            };

            slider.onchange = () => {
                const val = parseFloat(slider.value);
                this.setClipColor(clipId, prop, val);
                TIMELINE_HISTORY.commit();
            };

            slider.addEventListener("dblclick", () => {
                const defVal = colorDefaults[prop] !== undefined ? colorDefaults[prop] : 0;
                slider.value = defVal;
                const dispText = defVal + (prop === "blur" ? "px" : prop === "hue" ? "°" : "%");
                if (disp) {
                    disp.textContent = dispText;
                }
                slider.setAttribute("data-tooltip", `${colorLabels[prop] || prop}: ${dispText}`);
                this.setClipColor(clipId, prop, defVal);
            });
        });

        // Ajustes de Áudio AO VIVO (Etapa 2): mesmo ciclo das seções acima - grava em
        // clip.effects (o autosave dispara por "timelineCutsUpdated", caminho de sempre) -
        // e ainda chama o player para aplicar no elemento que está tocando (contrato E2).
        const aoVivoTargetClipId = () => {
            const isAudio = TIMELINE_STATE.trackKindOf(clip.track) === "audio";
            if (!isAudio && clip.type === "video" && clip.link_id) {
                const partner = STATE.activeTimelineCuts.find(c => c.link_id === clip.link_id && TIMELINE_STATE.trackKindOf(c.track) === "audio");
                if (partner) return partner.id;
            }
            return clipId;
        };
        const aoVivoGrupo = (datasetKey, rotulos, tipo) => {
            container.querySelectorAll(`input[data-${datasetKey}]`).forEach(slider => {
                const prop = slider.dataset[datasetKey];
                const disp = slider.nextElementSibling;
                const inteiro = prop === "hpf" || prop === "gate_db" || prop === "comp_thresh_db";

                const refletir = (val) => {
                    const dispText = this._formatarValorAudioAoVivo(prop, val);
                    if (disp) disp.textContent = dispText;
                    const tooltipText = `${rotulos[prop] || prop}: ${dispText}`;
                    slider.setAttribute("data-tooltip", tooltipText);
                    const globalTooltip = slider.ownerDocument.getElementById("global-tooltip");
                    if (globalTooltip && globalTooltip.classList.contains("visible")) {
                        globalTooltip.textContent = tooltipText;
                    }
                };

                const lerVal = () => {
                    let val = parseFloat(slider.value);
                    if (inteiro) val = Math.round(val);
                    return val;
                };

                const gravar = (val) => {
                    if (tipo === "audio_eq") this.setClipAudioEq(aoVivoTargetClipId(), prop, val);
                    else this.setClipAudioDynamics(aoVivoTargetClipId(), prop, val);
                };

                slider.oninput = () => {
                    TIMELINE_HISTORY.begin();
                    const val = lerVal();
                    refletir(val);

                    // Mutação rápida sem Undo/Redo no meio do arrasto (padrão das seções vizinhas)
                    const cuts = [...STATE.activeTimelineCuts];
                    const targetCuts = this.syncMediaCutsMode
                        ? this._getSameMediaAudioCuts(clip, cuts)
                        : [cuts.find(c => c.id === aoVivoTargetClipId())].filter(Boolean);

                    targetCuts.forEach(tc => {
                        tc.effects = tc.effects ? tc.effects.map(e => ({ ...e })) : [];
                        const i = tc.effects.findIndex(e => e.type === tipo);
                        const novo = this._construirEfeitoAudioAoVivo(i >= 0 ? tc.effects[i] : null, tipo, prop, val);
                        if (i >= 0) tc.effects[i] = novo; else tc.effects.push(novo);
                        this._notificarPlayerAudioAoVivo(tc);
                    });
                    STATE.activeTimelineCuts = cuts;
                };

                slider.onchange = () => {
                    gravar(lerVal());
                    TIMELINE_HISTORY.commit();
                };

                slider.addEventListener("dblclick", () => {
                    const defVal = this._audioAoVivoDefaults(tipo)[prop];
                    slider.value = defVal;
                    refletir(defVal);
                    gravar(defVal);
                });
            });
        };
        aoVivoGrupo("aeq", { hpf: "Corte de Graves (HPF)", low: "Graves", mid: "Médios", high: "Agudos" }, "audio_eq");
        aoVivoGrupo("adyn", { gate_db: "Gate", comp_ratio: "Razão", comp_thresh_db: "Limiar", makeup_db: "Ganho (Makeup)" }, "audio_dynamics");

        // Volume de Áudio
        const volSlider = container.querySelector("#adj-volume-slider");
        if (volSlider) {
            const disp = container.querySelector(".audio-vol-disp");
            // Clipe de vídeo ajusta o áudio vinculado a ele.
            const alvoVolumeId = () => {
                if (TIMELINE_STATE.trackKindOf(clip.track) !== "audio" && clip.type === "video" && clip.link_id) {
                    const partner = STATE.activeTimelineCuts.find(c => c.link_id === clip.link_id && TIMELINE_STATE.trackKindOf(c.track) === "audio");
                    if (partner) return partner.id;
                }
                return clipId;
            };
            const refletirVolume = (nivel) => {
                volSlider.value = nivelParaCurso(nivel);
                volSlider.setAttribute("aria-valuetext", formatarNivelDb(nivel));
                if (disp) {
                    disp.textContent = formatarNivelDb(nivel);
                    disp.classList.toggle("is-reforco", nivel > 1);
                }
                const dica = dicaVolume(nivel);
                volSlider.setAttribute("data-tooltip", dica);
                const globalTooltip = volSlider.ownerDocument.getElementById("global-tooltip");
                if (globalTooltip && globalTooltip.classList.contains("visible")) {
                    globalTooltip.textContent = dica;
                }
            };
            let nivelAtual = null; // valor exato em edição: o curso do slider arredonda
            const aplicarAoVivo = (val) => {
                TIMELINE_HISTORY.begin();
                nivelAtual = val;
                refletirVolume(val);

                const cuts = [...STATE.activeTimelineCuts];
                const alvoId = alvoVolumeId();
                const targetCuts = this.syncMediaCutsMode
                    ? this._getSameMediaAudioCuts(clip, cuts)
                    : [cuts.find(c => c.id === alvoId)].filter(Boolean);

                targetCuts.forEach(tc => {
                    tc.effects = tc.effects ? tc.effects.map(e => ({ ...e })) : [];
                    let vol = tc.effects.find(e => e.type === "volume");
                    if (!vol) {
                        vol = { type: "volume", level: 1.0 };
                        tc.effects.push(vol);
                    }
                    vol.level = val;
                    this._notificarPlayerAudioAoVivo(tc);
                });
                STATE.activeTimelineCuts = cuts;
            };
            const gravarVolume = () => {
                if (nivelAtual === null) return;
                const val = nivelAtual;
                nivelAtual = null;
                this.setClipVolume(alvoVolumeId(), val);
                TIMELINE_HISTORY.commit();
            };

            volSlider.oninput = () => aplicarAoVivo(cursoParaNivel(volSlider.value));
            volSlider.onchange = gravarVolume;

            // Teclado (Tab até o controle): setas andam 0,5 dB, com Shift 0,1 dB, e alcançam a
            // faixa em que o arraste gruda em 0 dB.
            volSlider.onkeydown = (e) => {
                if (e.key === "Shift") {
                    e.stopPropagation(); // o atalho global tiraria o foco do slider
                    return;
                }
                const sentido = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
                if (!sentido || e.ctrlKey || e.altKey || e.metaKey) return;
                e.preventDefault();
                e.stopPropagation();
                const base = nivelAtual !== null ? nivelAtual
                    : nivelVolumeClipe((STATE.activeTimelineCuts.find(c => c.id === alvoVolumeId()) || {}).effects);
                aplicarAoVivo(somarDb(base, sentido * (e.shiftKey ? 0.1 : 0.5)));
            };
            volSlider.onkeyup = (e) => {
                if (nivelAtual === null || !e.key.startsWith("Arrow")) return;
                gravarVolume();
                // Gravar redesenha o painel: devolve o foco para a próxima tecla.
                (container.querySelector("#adj-volume-slider") || volSlider).focus();
            };
            volSlider.onblur = gravarVolume;

            volSlider.addEventListener("dblclick", () => {
                nivelAtual = null;
                refletirVolume(1.0);
                this.setClipVolume(alvoVolumeId(), 1.0);
            });
        }

        const resolverTargetAudioId = () => {
            const cur = (STATE.activeTimelineCuts || []).find(c => c.id === clipId);
            if (!cur) return null;
            if (TIMELINE_STATE.trackKindOf(cur.track) === "audio") return cur.id;
            if (cur.type === "video" && cur.link_id) {
                const partner = (STATE.activeTimelineCuts || []).find(c => c.link_id === cur.link_id && TIMELINE_STATE.trackKindOf(c.track) === "audio");
                if (partner) return partner.id;
            }
            return cur.id;
        };

        const btnVolKf = container.querySelector("#btn-vol-kf-diamond");
        if (btnVolKf) {
            btnVolKf.onclick = (e) => {
                e.stopPropagation();
                const targetId = resolverTargetAudioId();
                if (!targetId) return;
                const targetCur = (STATE.activeTimelineCuts || []).find(c => c.id === targetId);
                if (!targetCur) return;
                const tStart = targetCur.timelineStartFrame !== undefined ? targetCur.timelineStartFrame : Math.round((targetCur.timeline_start || 0) * fps);
                const tRelS = Math.max(0, (TIMELINE_STATE.playheadFrame - tStart) / fps);
                TIMELINE_HISTORY.record(() => {
                    const cuts = [...(STATE.activeTimelineCuts || [])];
                    const tc = cuts.find(c => c.id === targetId);
                    if (!tc) return;
                    const atKf = getKeyframeAt(tc, "volume", tRelS);
                    if (atKf) {
                        removeKeyframe(tc, "volume", tRelS);
                        if (tc.keyframes && Array.isArray(tc.keyframes.volume) && tc.keyframes.volume.length === 0) {
                            delete tc.keyframes.volume;
                        }
                    } else {
                        const valAtual = amostrar(tc.keyframes && tc.keyframes.volume, tRelS, 1.0);
                        addOrUpdateKeyframe(tc, "volume", tRelS, valAtual, "linear");
                        tc.keyframes.volume = normalizar(tc.keyframes.volume);
                    }
                    STATE.activeTimelineCuts = cuts;
                    this._notificarPlayerAudioAoVivo(tc);
                });
                const pp = this._playerAudioAoVivo();
                if (pp && typeof pp.syncAudioTracks === "function") {
                    try { pp.syncAudioTracks(STATE.activeTimelineCuts || [], TIMELINE_STATE.playheadFrame || 0); } catch (_) {}
                }
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
            };
        }

        const executarAcaoAudioAuto = async (btn, acaoFn, toastSucesso) => {
            const targetId = resolverTargetAudioId();
            if (!targetId) return;
            const iconEl = typeof btn.querySelector === "function" ? btn.querySelector("i") : null;
            const origIconClass = iconEl ? iconEl.className : null;
            if (btn.classList) btn.classList.add("btn-thumb-click-pulse");
            if (iconEl) iconEl.className = "fa-solid fa-circle-notch fa-spin";
            btn.disabled = true;
            try {
                const ok = await acaoFn(targetId);
                if (ok && typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast(toastSucesso, "success");
                }
            } finally {
                if (iconEl && origIconClass !== null) iconEl.className = origIconClass;
                if (btn.classList) btn.classList.remove("btn-thumb-click-pulse");
                btn.disabled = false;
            }
        };

        const btnDucking = container.querySelector("#btn-audio-ducking");
        if (btnDucking) {
            btnDucking.onclick = async (e) => {
                e.stopPropagation();
                await executarAcaoAudioAuto(
                    btnDucking,
                    (targetId) => this._aplicarDuckingAudio(clipId, targetId),
                    "Ducking aplicado na faixa de volume"
                );
            };
        }

        const btnNivelador = container.querySelector("#btn-audio-nivelador");
        if (btnNivelador) {
            btnNivelador.onclick = async (e) => {
                e.stopPropagation();
                await executarAcaoAudioAuto(
                    btnNivelador,
                    (targetId) => this._aplicarNiveladorAudio(clipId, targetId),
                    "Nivelamento de falas aplicado"
                );
            };
        }

        const btnLimparVol = container.querySelector("#btn-audio-limpar-volume");
        if (btnLimparVol) {
            btnLimparVol.onclick = (e) => {
                e.stopPropagation();
                const targetId = resolverTargetAudioId();
                if (targetId) this._limparFaixaAudio(targetId, "volume");
            };
        }

        const btnLimparNiv = container.querySelector("#btn-audio-limpar-nivelador");
        if (btnLimparNiv) {
            btnLimparNiv.onclick = (e) => {
                e.stopPropagation();
                const targetId = resolverTargetAudioId();
                if (targetId) this._limparFaixaAudio(targetId, "volume_nivelador");
            };
        }



        // Explicações (i): delegação única por painel (ver _ligarDelegacaoExplica).
        this._ligarDelegacaoExplica(container);

        // TRATAMENTO RENDERIZADO (Etapa 3, Tipo B; contratos F1-F4). Os controles só
        // existem quando o painel desenhou as seções de áudio; daqui pra baixo é null-safe.
        this._ligarControlesAudioRender(container, clip);

        // Ouvintes de Bypass (Ativar/Desativar Efeito)
        container.querySelectorAll(".btn-adj-bypass").forEach(btn => {
            btn.onclick = () => {
                const section = btn.dataset.section;
                TIMELINE_HISTORY.begin();

                const isAudioSection = section === "volume" || section === "audio_eq" || section === "audio_dynamics";
                const isAudioTrack = TIMELINE_STATE.trackKindOf(clip.track) === "audio";
                const targetKind = isAudioSection ? "audio" : (section === "fades" ? (isAudioTrack ? "audio" : "video") : "video");

                let targetClipId = clipId;
                if (isAudioSection && !isAudioTrack && clip.type === "video" && clip.link_id) {
                    const partner = STATE.activeTimelineCuts.find(c => c.link_id === clip.link_id && TIMELINE_STATE.trackKindOf(c.track) === "audio");
                    if (partner) targetClipId = partner.id;
                }

                const cuts = [...STATE.activeTimelineCuts];
                const targetCuts = this.syncMediaCutsMode ? this._getSameMediaCutsByKind(clip, targetKind, cuts) : [cuts.find(c => c.id === targetClipId)].filter(Boolean);

                targetCuts.forEach(targetClip => {
                    targetClip.effects = targetClip.effects ? targetClip.effects.map(e => ({ ...e })) : [];
                    if (section === "transform") {
                        let tf = targetClip.effects.find(e => e.type === "transform");
                        if (!tf) {
                            tf = { type: "transform", scale: 1.0, x: 0, y: 0, rotation: 0, opacity: 1.0 };
                            targetClip.effects.push(tf);
                        }
                        tf.disabled = !tf.disabled;
                    } else if (section === "crop") {
                        let crop = targetClip.effects.find(e => e.type === "crop");
                        if (!crop) {
                            crop = { type: "crop", top: 0, right: 0, bottom: 0, left: 0 };
                            targetClip.effects.push(crop);
                        }
                        crop.disabled = !crop.disabled;
                    } else if (section === "color") {
                        let col = targetClip.effects.find(e => e.type === "color");
                        if (!col) {
                            col = { type: "color", brightness: 0, contrast: 0, saturation: 100, hue: 0, sepia: 0, grayscale: 0, blur: 0 };
                            targetClip.effects.push(col);
                        }
                        col.disabled = !col.disabled;
                    } else if (section === "volume") {
                        let vol = targetClip.effects.find(e => e.type === "volume");
                        if (!vol) {
                            vol = { type: "volume", level: 1.0 };
                            targetClip.effects.push(vol);
                        }
                        vol.disabled = !vol.disabled;
                    } else if (section === "audio_eq") {
                        let eq = targetClip.effects.find(e => e.type === "audio_eq");
                        if (!eq) {
                            eq = this._audioAoVivoDefaults("audio_eq");
                            targetClip.effects.push(eq);
                        }
                        eq.disabled = !eq.disabled;
                    } else if (section === "audio_dynamics") {
                        let dyn = targetClip.effects.find(e => e.type === "audio_dynamics");
                        if (!dyn) {
                            dyn = this._audioAoVivoDefaults("audio_dynamics");
                            targetClip.effects.push(dyn);
                        }
                        dyn.disabled = !dyn.disabled;
                    } else if (section === "fades") {
                        const fades = targetClip.effects.filter(e => e.type === "crossfade");
                        fades.forEach(f => { f.disabled = !f.disabled; });
                    }
                    if (section === "audio_eq" || section === "audio_dynamics" || section === "volume") {
                        this._notificarPlayerAudioAoVivo(targetClip);
                    }
                });

                STATE.activeTimelineCuts = cuts;
                this.refreshClipInspector();
                TIMELINE_HISTORY.commit();
            };
        });

        // Ouvintes de Reset (Redefinir Padrão)
        container.querySelectorAll(".btn-adj-reset").forEach(btn => {
            btn.onclick = () => {
                const section = btn.dataset.section;
                TIMELINE_HISTORY.begin();

                const isAudioSection = section === "volume" || section === "audio_eq" || section === "audio_dynamics";
                const isAudioTrack = TIMELINE_STATE.trackKindOf(clip.track) === "audio";
                const targetKind = isAudioSection ? "audio" : (section === "fades" ? (isAudioTrack ? "audio" : "video") : "video");

                let targetClipId = clipId;
                if (isAudioSection && !isAudioTrack && clip.type === "video" && clip.link_id) {
                    const partner = STATE.activeTimelineCuts.find(c => c.link_id === clip.link_id && TIMELINE_STATE.trackKindOf(c.track) === "audio");
                    if (partner) targetClipId = partner.id;
                }

                const cuts = [...STATE.activeTimelineCuts];
                const targetCuts = this.syncMediaCutsMode ? this._getSameMediaCutsByKind(clip, targetKind, cuts) : [cuts.find(c => c.id === targetClipId)].filter(Boolean);

                targetCuts.forEach(targetClip => {
                    targetClip.effects = targetClip.effects ? targetClip.effects.map(e => ({ ...e })) : [];
                    if (section === "transform") {
                        targetClip.effects = targetClip.effects.filter(e => e.type !== "transform");
                        targetClip.effects.push({ type: "transform", scale: 1.0, x: 0, y: 0, rotation: 0, opacity: 1.0, blend_mode: "normal" });
                        targetClip.blend_mode = "normal";
                        targetClip.blendMode = "normal";
                    } else if (section === "crop") {
                        targetClip.effects = targetClip.effects.filter(e => e.type !== "crop");
                        targetClip.effects.push({ type: "crop", top: 0, right: 0, bottom: 0, left: 0 });
                    } else if (section === "color") {
                        targetClip.effects = targetClip.effects.filter(e => e.type !== "color");
                        targetClip.effects.push({ type: "color", brightness: 0, contrast: 0, saturation: 100, hue: 0, sepia: 0, grayscale: 0, blur: 0 });
                    } else if (section === "volume") {
                        targetClip.effects = targetClip.effects.filter(e => e.type !== "volume");
                        targetClip.effects.push({ type: "volume", level: 1.0 });
                    } else if (section === "audio_eq") {
                        targetClip.effects = targetClip.effects.filter(e => e.type !== "audio_eq");
                        targetClip.effects.push(this._audioAoVivoDefaults("audio_eq"));
                    } else if (section === "audio_dynamics") {
                        targetClip.effects = targetClip.effects.filter(e => e.type !== "audio_dynamics");
                        targetClip.effects.push(this._audioAoVivoDefaults("audio_dynamics"));
                    } else if (section === "fades") {
                        targetClip.effects = targetClip.effects.filter(e => e.type !== "crossfade");
                    }
                    if (section === "audio_eq" || section === "audio_dynamics" || section === "volume") {
                        this._notificarPlayerAudioAoVivo(targetClip);
                    }
                });

                STATE.activeTimelineCuts = cuts;
                this.refreshClipInspector();
                TIMELINE_HISTORY.commit();
            };
        });
    }

    onWheel(e) {
        e.preventDefault();

        const rect = this.canvas.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
        const rulerH = this.renderer ? (this.renderer.rulerHeight || 30) : 30;
        const isOverRuler = mouseY < rulerH;

        if (e.altKey) {
            // Alt + roda do mouse: mesmo funcionamento que setas para cima e para baixo (pulos entre cortes/pontos de edição)
            window.activeFocusedPlayer = "program";

            let deltaY = e.deltaY;
            if (e.deltaMode === 1) deltaY *= 33; // DOM_DELTA_LINE
            else if (e.deltaMode === 2) deltaY *= 400; // DOM_DELTA_PAGE

            this._altWheelAccum = (this._altWheelAccum || 0) + deltaY;
            clearTimeout(this._altWheelTimer);
            this._altWheelTimer = setTimeout(() => {
                this._altWheelAccum = 0;
            }, 200);

            const THRESHOLD = 25;
            if (Math.abs(this._altWheelAccum) >= THRESHOLD) {
                const isUp = this._altWheelAccum < 0;
                this._altWheelAccum = 0;

                const pp = (window.player && window.player.programPlayer) ? window.player.programPlayer : null;
                if (pp) {
                    pp.pause();
                }

                let targetFrame;
                if (isUp) {
                    // Scroll p/ cima (ArrowUp): mover agulha para o corte anterior
                    targetFrame = TIMELINE_STATE.moveToPrevEditPoint();
                } else {
                    // Scroll p/ baixo (ArrowDown): mover agulha para o próximo corte
                    targetFrame = TIMELINE_STATE.moveToNextEditPoint();
                }

                if (typeof this.ensureFrameVisible === "function" && targetFrame !== undefined) {
                    this.ensureFrameVisible(targetFrame);
                }
            }
        } else if (e.ctrlKey || isOverRuler) {
            // Zoom horizontal centralizado no mouse (acionado por Ctrl + Roda ou Roda diretamente sobre a Régua da Timeline)
            const zoomFactor = e.deltaY < 0 ? 1.15 : 0.85;

            const minZ = TIMELINE_STATE.minZoom || 0.01;
            const maxZ = TIMELINE_STATE.maxZoom || 80.0;
            const oldZoom = TIMELINE_STATE.zoom;
            const newZoom = Math.max(minZ, Math.min(maxZ, oldZoom * zoomFactor));

            const mouseFrame = TIMELINE_STATE.scrollLeftFrame + (mouseX / oldZoom);
            const newScrollLeft = mouseFrame - (mouseX / newZoom);

            TIMELINE_STATE.setZoom(newZoom);
            TIMELINE_STATE.setScrollLeftFrame(newScrollLeft);
            if (this.renderer) this.renderer.requestRedraw();
        } else if (e.shiftKey) {
            // Verifica se o cursor está em hover sobre o cabeçalho de uma pista específica
            let targetEl = e.target && e.target.nodeType === 1 ? e.target : e.target?.parentElement;
            let trackHeader = targetEl?.closest?.(".timeline-header-track");
            if (!trackHeader && e.clientX !== undefined && e.clientY !== undefined) {
                const doc = this.canvas?.ownerDocument || document;
                if (typeof doc.elementFromPoint === "function") {
                    const elUnderPoint = doc.elementFromPoint(e.clientX, e.clientY);
                    trackHeader = elUnderPoint?.closest?.(".timeline-header-track");
                }
            }

            const trackId = trackHeader?.dataset?.trackId;
            const hoveredTrack = trackId ? TIMELINE_STATE.getTrack(trackId) : null;

            if (hoveredTrack && !hoveredTrack.hidden) {
                // Redimensionamento individual da altura daquela pista específica
                let normDelta = e.deltaY;
                if (e.deltaMode === 1) normDelta *= 30;
                else if (e.deltaMode === 2) normDelta *= 300;

                let deltaH = 0;
                if (Math.abs(normDelta) >= 30) {
                    const steps = Math.max(1, Math.min(5, Math.round(Math.abs(normDelta) / 100)));
                    deltaH = (normDelta < 0 ? 1 : -1) * (steps * 8);
                    this._trackWheelAccum = 0;
                } else {
                    this._trackWheelAccum = (this._trackWheelAccum || 0) + normDelta;
                    clearTimeout(this._trackWheelTimer);
                    this._trackWheelTimer = setTimeout(() => { this._trackWheelAccum = 0; }, 150);
                    if (Math.abs(this._trackWheelAccum) >= 25) {
                        deltaH = this._trackWheelAccum < 0 ? 8 : -8;
                        this._trackWheelAccum = 0;
                    }
                }

                if (deltaH !== 0) {
                    const currentH = TIMELINE_STATE.trackHeight(hoveredTrack);
                    const newH = Math.min(240, Math.max(22, currentH + deltaH));
                    if (newH !== currentH) {
                        TIMELINE_STATE.setTrackHeight(trackId, newH);
                    }
                }
            } else {
                // Shift + roda fora de um cabeçalho de pista (ex: sobre o canvas da timeline ou régua) = Zoom vertical global de todas as pistas
                const currentScale = TIMELINE_STATE.trackHeightScale || 1.0;
                const delta = e.deltaY < 0 ? 0.05 : -0.05;
                const newScale = Math.min(1.7, Math.max(0.5, Math.round((currentScale + delta) * 100) / 100));
                TIMELINE_STATE.setTrackHeightScale(newScale);
            }
        } else {
            // Roda simples:
            const targetEl = e.target && e.target.nodeType === 1 ? e.target : e.target?.parentElement;
            const isOverHeaders = !!(targetEl?.closest?.("#timeline-headers-sidebar"));
            const viewportH = (this.renderer.height || 200) - (this.renderer.rulerHeight || 30);
            const overflow = TIMELINE_STATE.totalTracksHeight() > viewportH;

            if (isOverHeaders) {
                // No cabeçalho de pistas, roda simples faz unicamente scroll vertical das faixas (nunca scroll horizontal de frames)
                if (overflow || TIMELINE_STATE.scrollTop > 0) {
                    TIMELINE_STATE.setScrollTop(TIMELINE_STATE.scrollTop + e.deltaY * 0.5, viewportH);
                }
            } else if ((overflow || TIMELINE_STATE.scrollTop > 0) && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                // No canvas: scroll vertical se houver overflow vertical prioritário
                TIMELINE_STATE.setScrollTop(TIMELINE_STATE.scrollTop + e.deltaY * 0.5, viewportH);
            } else {
                // Scroll horizontal de frames da timeline
                const deltaFrames = (e.deltaX || e.deltaY) / TIMELINE_STATE.zoom;
                TIMELINE_STATE.setScrollLeftFrame(TIMELINE_STATE.scrollLeftFrame + deltaFrames);
            }
        }
    }

    /**
     * A tecla é de quem está sob o cursor? Hoje só a de girar mídia (R, Shift+R, Alt+R), que a galeria
     * e o monitor Source tratam quando o mouse está sobre uma mídia (window._galleryController.activeItem).
     * A condição espelha a de library.js: sem Ctrl nem Meta.
     */
    teclaPertenceAoCursor(e) {
        const galeria = (typeof window !== "undefined") ? window._galleryController : null;
        if (!galeria || !galeria.activeItem) return false;
        if (e.ctrlKey || e.metaKey) return false;
        return e.code === "KeyR" || e.key === "r" || e.key === "R" || KEYMAP_SERVICE.matches(e, "tools.rotate_media");
    }

    onKeyDown(e) {
        // Ignora atalhos se o usuário estiver digitando em campos de formulário de texto
        // Usa o documento do evento (janela popout tem document próprio) e checa também o próprio alvo.
        const evDoc = e?.target?.ownerDocument || document;
        const activeEl = evDoc.activeElement;
        const activeTag = activeEl?.tagName;
        const isTextField = (el) => !!el && (
            (el.tagName === "INPUT" && el.type !== "range") ||
            el.tagName === "TEXTAREA" ||
            el.tagName === "SELECT" ||
            el.isContentEditable
        );
        const isTextInput = isTextField(activeEl) || isTextField(e?.target);
        if (isTextInput) {
            return;
        }
        if (activeTag === "INPUT" && activeEl.type === "range") {
            try { activeEl.blur(); } catch (_) {}
        }
        if (activeTag === "BUTTON") {
            try { activeEl.blur(); } catch (_) {}
        }

        // O cursor manda: com o mouse sobre a galeria ou o monitor Source, R (e Shift+R) giram a mídia
        // (library.js). A timeline não age na mesma tecla: no perfil Padrão o R também é Ripple Delete.
        if (this.teclaPertenceAoCursor(e)) return;

        // Se houver modal aberto na aplicação, trata atalhos contextuais ou ignora atalhos da timeline
        if (window.isAnyModalOpen && window.isAnyModalOpen()) {
            const popup = this.canvas ? this.canvas.ownerDocument.querySelector("#timeline-alternatives-popup") : document.querySelector("#timeline-alternatives-popup");
            if (e.key === "Escape" && popup && popup.style.display === "flex") {
                this.hideAlternativesPopup();
                e.preventDefault();
                return;
            }
            const modalMarker = this.canvas ? this.canvas.ownerDocument.getElementById("modal-edit-marker") : document.getElementById("modal-edit-marker");
            if (modalMarker && modalMarker.style.display !== "none") {
                if (e.key === "Escape") {
                    modalMarker.style.display = "none";
                    e.preventDefault();
                    return;
                }
                if (KEYMAP_SERVICE.matches(e, "history.undo")) {
                    modalMarker.style.display = "none";
                    TIMELINE_HISTORY.undo();
                    e.preventDefault();
                    return;
                }
                if (KEYMAP_SERVICE.matches(e, "history.redo")) {
                    modalMarker.style.display = "none";
                    TIMELINE_HISTORY.redo();
                    e.preventDefault();
                    return;
                }
            }
            return;
        }

        if (e.key === "Control" || e.key === "Meta" || e.key === "Shift" || e.key === "Alt") {
            this.refreshAudioFaixaModifierState(e);
        }

        // Travar / Destravar Todas as Pistas (Ctrl+Alt+Shift+L)
        if (KEYMAP_SERVICE.matches(e, "timeline.toggle_all_tracks_lock")) {
            e.preventDefault();
            e.stopPropagation();
            const res = TIMELINE_STATE.toggleAllTracksLock();
            if (res && typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast(
                    res.locked ? "Todas as pistas travadas com cadeado" : "Todas as pistas destravadas",
                    res.locked ? "warning" : "info"
                );
            }
            this.refreshClipInspector();
            if (this.renderer) this.renderer.requestRedraw();
            return;
        }

        // Travar / Destravar Pista Ativa (Track Lock — Shift+L)
        if (KEYMAP_SERVICE.matches(e, "timeline.toggle_track_lock")) {
            e.preventDefault();
            e.stopPropagation();
            const res = TIMELINE_STATE.toggleActiveTrackLock();
            if (res && typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast(
                    res.locked ? `Pista ${res.trackId} travada com cadeado` : `Pista ${res.trackId} destravada`,
                    res.locked ? "warning" : "info"
                );
            }
            this.refreshClipInspector();
            if (this.renderer) this.renderer.requestRedraw();
            return;
        }

        // Gerar Legendas da Sequência (Alt+Shift+C)
        if (KEYMAP_SERVICE.matches(e, "legendas.gerar")) {
            e.preventDefault();
            e.stopPropagation();
            if (typeof window !== "undefined" && window.LEGENDAS_UI && typeof window.LEGENDAS_UI.open === "function") {
                window.LEGENDAS_UI.open();
            }
            return;
        }

        // Alternar Margens de Segurança & Guias no Player (Ctrl+Shift+G)
        if (KEYMAP_SERVICE.matches(e, "timeline.toggle_safe_margins")) {
            e.preventDefault();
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
            return;
        }

        // Alternar Ciclicamente Máscara de Proporção no Player (Ctrl+Alt+G)
        if (KEYMAP_SERVICE.matches(e, "timeline.cycle_aspect_mask")) {
            e.preventDefault();
            e.stopPropagation();
            const res = TIMELINE_STATE.cycleSafeMarginsAspectMask();
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                const maskKey = res?.config?.aspectMask || "none";
                window.showToast(`Máscara de Proporção: ${maskKey === "none" ? "Sem Máscara" : maskKey}`, "info");
            }
            return;
        }

        // Ir para Timecode / Navegação Numérica (Ctrl+G / Ctrl+P)
        if (KEYMAP_SERVICE.matches(e, "navigation.goto_timecode")) {
            e.preventDefault();
            e.stopPropagation();
            if (window.player && window.player.programPlayer) {
                window.player.programPlayer.activateTimecodeInput("timeline");
            }
            return;
        }

        // ── TASK 25 (ESTÁGIO 2D): MÚLTIPLAS ABAS DE SEQUÊNCIA & CLIPBOARD ENTRE ABAS ──
        // Salvar Sequência Ativa (Ctrl+S)
        if (KEYMAP_SERVICE.matches(e, "timeline.save_sequence")) {
            e.preventDefault();
            e.stopPropagation();
            if (window.sequenceTabsManager && typeof window.sequenceTabsManager.saveSequenceToDb === "function") {
                window.sequenceTabsManager.saveSequenceToDb(null, { promptName: false, forceNew: false });
            } else if (window.panelsManager && typeof window.panelsManager.saveActiveTimeline === "function") {
                window.panelsManager.saveActiveTimeline();
            }
            return;
        }

        // Nova Aba de Sequência (Ctrl+Alt+N)
        if (KEYMAP_SERVICE.matches(e, "timeline.new_sequence")) {
            e.preventDefault();
            e.stopPropagation();
            if (window.sequenceTabsManager && typeof window.sequenceTabsManager.createNewSequence === "function") {
                window.sequenceTabsManager.createNewSequence({ activate: true, persist: true });
            } else if (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER) {
                SEQUENCE_MANAGER.createSequence({ activate: true });
            }
            return;
        }

        // Fechar Aba de Sequência Ativa (Ctrl+Alt+W)
        if (KEYMAP_SERVICE.matches(e, "timeline.close_sequence_tab")) {
            e.preventDefault();
            e.stopPropagation();
            const activeId = SEQUENCE_MANAGER?.getActiveSequenceId?.();
            if (activeId && window.sequenceTabsManager && typeof window.sequenceTabsManager.closeTab === "function") {
                window.sequenceTabsManager.closeTab(activeId);
            }
            return;
        }

        // Aba de Sequência Anterior / Próxima (Ctrl+Alt+[ / ] ou Alt+PageUp / PageDown)
        if (KEYMAP_SERVICE.matches(e, "timeline.prev_sequence_tab")) {
            e.preventDefault();
            e.stopPropagation();
            if (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER) {
                SEQUENCE_MANAGER.prevSequence();
            }
            return;
        }
        if (KEYMAP_SERVICE.matches(e, "timeline.next_sequence_tab")) {
            e.preventDefault();
            e.stopPropagation();
            if (typeof SEQUENCE_MANAGER !== "undefined" && SEQUENCE_MANAGER) {
                SEQUENCE_MANAGER.nextSequence();
            }
            return;
        }

        // Copiar / Recortar / Colar Clipes entre Abas (Ctrl+C / Ctrl+X / Ctrl+V)
        // Preserva seleção nativa de texto fora da timeline (ex.: chat, transcrição, logs).
        const hasNativeTextSelection = () => {
            try {
                const win = (this.canvas && this.canvas.ownerDocument && this.canvas.ownerDocument.defaultView) || window;
                const sel = win?.getSelection?.();
                return Boolean(sel && String(sel.toString() || "").trim().length > 0);
            } catch (_) {
                return false;
            }
        };

        if (KEYMAP_SERVICE.matches(e, "edit.copy_clips")) {
            const hasClipSel = Boolean(TIMELINE_STATE.selectedClipId || (TIMELINE_STATE.selectedClipIds && TIMELINE_STATE.selectedClipIds.size > 0));
            if (hasClipSel && !hasNativeTextSelection()) {
                e.preventDefault();
                e.stopPropagation();
                const res = SEQUENCE_MANAGER.copyClips();
                if (res && res.count > 0 && typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast(`${res.count} clipe${res.count === 1 ? "" : "s"} copiado${res.count === 1 ? "" : "s"} (pronto para colar em qualquer aba).`, "info");
                }
                return;
            }
        }

        if (KEYMAP_SERVICE.matches(e, "edit.cut_clips")) {
            const hasClipSel = Boolean(TIMELINE_STATE.selectedClipId || (TIMELINE_STATE.selectedClipIds && TIMELINE_STATE.selectedClipIds.size > 0));
            if (hasClipSel && !hasNativeTextSelection()) {
                e.preventDefault();
                e.stopPropagation();
                const res = SEQUENCE_MANAGER.cutClips();
                if (res && res.count > 0) {
                    this.refreshClipInspector();
                    if (this.renderer) this.renderer.requestRedraw();
                    if (typeof window !== "undefined" && typeof window.showToast === "function") {
                        window.showToast(`${res.count} clipe${res.count === 1 ? "" : "s"} recortado${res.count === 1 ? "" : "s"}.`, "info");
                    }
                }
                return;
            }
        }

        if (KEYMAP_SERVICE.matches(e, "edit.paste_clips")) {
            const hasClipboard = Boolean(SEQUENCE_MANAGER?.clipboard?.items?.length > 0);
            if (hasClipboard && !hasNativeTextSelection()) {
                e.preventDefault();
                e.stopPropagation();
                const pasted = SEQUENCE_MANAGER.pasteClips();
                if (pasted && pasted.length > 0) {
                    this.refreshClipInspector();
                    if (this.renderer) this.renderer.requestRedraw();
                    if (typeof window !== "undefined" && typeof window.showToast === "function") {
                        window.showToast(`${pasted.length} clipe${pasted.length === 1 ? "" : "s"} colado${pasted.length === 1 ? "" : "s"} na agulha.`, "success");
                    }
                }
                return;
            }
        }

        // Fechar popup de alternativas ou desmarcar seleções com a tecla 'Escape'
        if (KEYMAP_SERVICE.matches(e, "tools.escape") || e.key === "Escape") {
            const popup = this.canvas ? this.canvas.ownerDocument.querySelector("#timeline-alternatives-popup") : document.querySelector("#timeline-alternatives-popup");
            if (popup && popup.style.display === "flex") {
                this.hideAlternativesPopup();
                e.preventDefault();
                return;
            }
            if (this.dragState === "marquee") {
                this.dragState = null;
                this.marqueeState = null;
                this.marqueeCandidate = null;
                if (this.renderer) {
                    this.renderer.marqueeBox = null;
                    this.renderer.requestRedraw();
                }
                e.preventDefault();
                return;
            }
            if (this.dragState === "slip") {
                this.hideSlipTooltip();
                if (this.draggedClipId && this.dragStartInFrame !== undefined) {
                    const cuts = [...STATE.activeTimelineCuts];
                    const clip = cuts.find(c => c.id === this.draggedClipId);
                    if (clip) {
                        const fps = TIMELINE_STATE.fps || 24;
                        clip.inFrame = this.dragStartInFrame;
                        clip.outFrame = this.dragStartOutFrame;
                        clip.in = clip.inFrame / fps;
                        TIMELINE_STATE.sincronizarOutDoClipe(clip);
                        if (clip.link_id && this.dragPartnerStartInFrame !== null) {
                            const partner = cuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
                            if (partner) {
                                partner.inFrame = this.dragPartnerStartInFrame;
                                partner.outFrame = this.dragPartnerStartOutFrame;
                                partner.in = partner.inFrame / fps;
                                TIMELINE_STATE.sincronizarOutDoClipe(partner);
                                const videoCut = (TIMELINE_STATE.trackKindOf(clip.track) === "video") ? clip : partner;
                                const audioCut = (TIMELINE_STATE.trackKindOf(clip.track) === "audio") ? clip : partner;
                                if (videoCut && audioCut) {
                                    audioCut.syncOffset = (audioCut.timelineStartFrame - audioCut.inFrame) - (videoCut.timelineStartFrame - videoCut.inFrame);
                                }
                            }
                        }
                        STATE.activeTimelineCuts = cuts;
                    }
                }
                TIMELINE_HISTORY.pending = null;
                this.dragState = null;
                this.draggedClipId = null;
                if (this.renderer) this.renderer.requestRedraw();
                this.refreshClipInspector();
                e.preventDefault();
                return;
            }
            if (this.dragState === "slide") {
                this.hideSlideTooltip();
                if (window.player) window.player.hide2UpPreview();
                if (this.dragSlideBase && this.draggedClipId) {
                    const cuts = [...STATE.activeTimelineCuts];
                    const clip = cuts.find(c => c.id === this.draggedClipId);
                    const left = cuts.find(c => c.id === this.dragSlideBase.leftClipId);
                    const right = cuts.find(c => c.id === this.dragSlideBase.rightClipId);
                    const fps = TIMELINE_STATE.fps || 24;
                    if (clip) {
                        clip.timelineStartFrame = this.dragSlideBase.clipStart;
                        clip.timeline_start = clip.timelineStartFrame / fps;
                    }
                    if (left) {
                        left.outFrame = this.dragSlideBase.leftOut;
                        left.inFrame = this.dragSlideBase.leftIn;
                        left.timelineStartFrame = this.dragSlideBase.leftStart;
                        left.in = left.inFrame / fps;
                        TIMELINE_STATE.sincronizarOutDoClipe(left);
                        left.timeline_start = left.timelineStartFrame / fps;
                    }
                    if (right) {
                        right.inFrame = this.dragSlideBase.rightIn;
                        right.outFrame = this.dragSlideBase.rightOut;
                        right.timelineStartFrame = this.dragSlideBase.rightStart;
                        right.in = right.inFrame / fps;
                        TIMELINE_STATE.sincronizarOutDoClipe(right);
                        right.timeline_start = right.timelineStartFrame / fps;
                    }
                    if (this.dragSlideBase.partnerClipId) {
                        const pClip = cuts.find(c => c.id === this.dragSlideBase.partnerClipId);
                        const pLeft = cuts.find(c => c.id === this.dragSlideBase.partnerLeftClipId);
                        const pRight = cuts.find(c => c.id === this.dragSlideBase.partnerRightClipId);
                        if (pClip) {
                            pClip.timelineStartFrame = this.dragSlideBase.partnerClipStart;
                            pClip.timeline_start = pClip.timelineStartFrame / fps;
                        }
                        if (pLeft) {
                            pLeft.outFrame = this.dragSlideBase.partnerLeftOut;
                            pLeft.inFrame = this.dragSlideBase.partnerLeftIn;
                            pLeft.timelineStartFrame = this.dragSlideBase.partnerLeftStart;
                            pLeft.in = pLeft.inFrame / fps;
                            TIMELINE_STATE.sincronizarOutDoClipe(pLeft);
                            pLeft.timeline_start = pLeft.timelineStartFrame / fps;
                        }
                        if (pRight) {
                            pRight.inFrame = this.dragSlideBase.partnerRightIn;
                            pRight.outFrame = this.dragSlideBase.partnerRightOut;
                            pRight.timelineStartFrame = this.dragSlideBase.partnerRightStart;
                            pRight.in = pRight.inFrame / fps;
                            TIMELINE_STATE.sincronizarOutDoClipe(pRight);
                            pRight.timeline_start = pRight.timelineStartFrame / fps;
                        }
                    }
                    STATE.activeTimelineCuts = cuts;
                }
                TIMELINE_HISTORY.pending = null;
                this.dragState = null;
                this.draggedClipId = null;
                this.dragSlideBase = null;
                if (this.renderer) this.renderer.requestRedraw();
                this.refreshClipInspector();
                e.preventDefault();
                return;
            }
            if (this.dragState === "rate-stretch-right" || this.dragState === "rate-stretch-left") {
                this.hideRateStretchTooltip();
                if (this.draggedClipId && this.dragStartClipFrame !== undefined) {
                    const cuts = [...STATE.activeTimelineCuts];
                    const clip = cuts.find(c => c.id === this.draggedClipId);
                    if (clip) {
                        const fps = TIMELINE_STATE.fps || 24;
                        clip.speed = this.dragStartSpeed;
                        clip.timelineStartFrame = this.dragStartClipFrame;
                        clip.timeline_start = this.dragStartClipFrame / fps;
                        clip.inFrame = this.dragStartInFrame;
                        clip.outFrame = this.dragStartOutFrame;
                        TIMELINE_STATE.sincronizarOutDoClipe(clip);
                        if (clip.link_id && this.dragPartnerClipId) {
                            const partner = cuts.find(c => c.id === this.dragPartnerClipId);
                            if (partner) {
                                partner.speed = this.dragStartSpeed;
                                partner.timelineStartFrame = this.dragPartnerStartClipFrame;
                                partner.timeline_start = this.dragPartnerStartClipFrame / fps;
                                partner.inFrame = this.dragPartnerStartInFrame;
                                partner.outFrame = this.dragPartnerStartOutFrame;
                                TIMELINE_STATE.sincronizarOutDoClipe(partner);
                            }
                        }
                        STATE.activeTimelineCuts = cuts;
                    }
                }
                TIMELINE_HISTORY.pending = null;
                this.dragState = null;
                this.draggedClipId = null;
                this.currentDragRateStretch = null;
                if (this.renderer) {
                    this.renderer.activeSnapFrame = null;
                    this.renderer.requestRedraw();
                }
                this.refreshClipInspector();
                e.preventDefault();
                return;
            }
            if (this.dragState === "rolling") {
                this.hideRollingTooltip();
                if (window.player) window.player.hide2UpPreview();
                if (this.dragRollingBase) {
                    const cuts = [...STATE.activeTimelineCuts];
                    const left = cuts.find(c => c.id === this.dragRollingBase.leftClipId);
                    const right = cuts.find(c => c.id === this.dragRollingBase.rightClipId);
                    const fps = TIMELINE_STATE.fps || 24;
                    if (left) {
                        left.outFrame = this.dragRollingBase.leftOut;
                        left.inFrame = this.dragRollingBase.leftIn;
                        left.timelineStartFrame = this.dragRollingBase.leftStart;
                        left.in = left.inFrame / fps;
                        TIMELINE_STATE.sincronizarOutDoClipe(left);
                        left.timeline_start = left.timelineStartFrame / fps;
                    }
                    if (right) {
                        right.inFrame = this.dragRollingBase.rightIn;
                        right.outFrame = this.dragRollingBase.rightOut;
                        right.timelineStartFrame = this.dragRollingBase.rightStart;
                        right.in = right.inFrame / fps;
                        TIMELINE_STATE.sincronizarOutDoClipe(right);
                        right.timeline_start = right.timelineStartFrame / fps;
                    }
                    if (this.dragRollingBase.partnerLeftClipId && this.dragRollingBase.partnerRightClipId) {
                        const pLeft = cuts.find(c => c.id === this.dragRollingBase.partnerLeftClipId);
                        const pRight = cuts.find(c => c.id === this.dragRollingBase.partnerRightClipId);
                        if (pLeft) {
                            pLeft.outFrame = this.dragRollingBase.partnerLeftOut;
                            pLeft.inFrame = this.dragRollingBase.partnerLeftIn;
                            pLeft.timelineStartFrame = this.dragRollingBase.partnerLeftStart;
                            pLeft.in = pLeft.inFrame / fps;
                            TIMELINE_STATE.sincronizarOutDoClipe(pLeft);
                            pLeft.timeline_start = pLeft.timelineStartFrame / fps;
                        }
                        if (pRight) {
                            pRight.inFrame = this.dragRollingBase.partnerRightIn;
                            pRight.outFrame = this.dragRollingBase.partnerRightOut;
                            pRight.timelineStartFrame = this.dragRollingBase.partnerRightStart;
                            pRight.in = pRight.inFrame / fps;
                            TIMELINE_STATE.sincronizarOutDoClipe(pRight);
                            pRight.timeline_start = pRight.timelineStartFrame / fps;
                        }
                    }
                    STATE.activeTimelineCuts = cuts;
                    TIMELINE_STATE.restaurarFusoesDoRolling(this.dragRollingBase);
                }
                TIMELINE_HISTORY.pending = null;
                this.dragState = null;
                this.dragRollingBase = null;
                if (this.renderer) {
                    this.renderer.rollingGuide = null;
                    this.renderer.requestRedraw();
                }
                this.refreshClipInspector();
                e.preventDefault();
                return;
            }
            if (this.dragState === "scrub") {
                this.dragState = null;
                if (this.canvas) this.canvas.style.cursor = "default";
                e.preventDefault();
                return;
            }
            if (this.dragState === "drag-clip") {
                if (window.player) window.player.hide2UpPreview();
                if (this.dragOriginalCuts) {
                    STATE.activeTimelineCuts = JSON.parse(JSON.stringify(this.dragOriginalCuts));
                }
                this.dragState = null;
                this.draggedClipId = null;
                this.currentDragMode = null;
                this.dragOriginalCuts = null;
                this.simulatedOverwriteResult = null;
                this.simulatedRippleResult = null;
                this.dragHasMoved = false;
                this.dragDirection = 0;
                this.dragLastMouseX = null;
                this.dragHoppedPastClips = new Set();
                TIMELINE_HISTORY.pending = null;
                if (this.renderer) {
                    this.renderer.activeSnapFrame = null;
                    this.renderer.dropIndicator = null;
                    this.renderer.requestRedraw();
                }
                this.refreshClipInspector();
                e.preventDefault();
                return;
            }
            let hadSelection = false;
            if (TIMELINE_STATE.activeTool && TIMELINE_STATE.activeTool !== "select") {
                TIMELINE_STATE.setTool("select");
                if (this.canvas) this.canvas.style.cursor = "default";
                hadSelection = true;
            }
            if (TIMELINE_STATE.selectedClipIds && TIMELINE_STATE.selectedClipIds.size > 0) {
                TIMELINE_STATE.clearClipSelection();
                hadSelection = true;
            }
            if (TIMELINE_STATE.selectedMarkerIds && TIMELINE_STATE.selectedMarkerIds.size > 0) {
                TIMELINE_STATE.clearSelectedMarkers();
                hadSelection = true;
            }
            if (TIMELINE_STATE.selectedGap) {
                TIMELINE_STATE.clearSelectedGap();
                hadSelection = true;
            }
            if (hadSelection) {
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
                e.preventDefault();
                return;
            }
        }

        const selectedId = TIMELINE_STATE.selectedClipId;
        const cuts = [...STATE.activeTimelineCuts];

        // ── MARCADORES (Próximo, Anterior, Criar/Editar) ──────────────────────
        if (KEYMAP_SERVICE.matches(e, "markers.next")) {
            if (window.activeFocusedPlayer !== "source") {
                e.preventDefault();
                const nextM = TIMELINE_STATE.getNextMarker(TIMELINE_STATE.playheadFrame);
                if (nextM) this.updatePlayhead(nextM.frame);
                return;
            }
        }
        if (KEYMAP_SERVICE.matches(e, "markers.prev")) {
            if (window.activeFocusedPlayer !== "source") {
                e.preventDefault();
                const prevM = TIMELINE_STATE.getPrevMarker(TIMELINE_STATE.playheadFrame);
                if (prevM) this.updatePlayhead(prevM.frame);
                return;
            }
        }
        if (KEYMAP_SERVICE.matches(e, "markers.add_edit")) {
            if (window.activeFocusedPlayer !== "source") {
                e.preventDefault();
                const playhead = TIMELINE_STATE.playheadFrame;
                const modal = this.canvas ? this.canvas.ownerDocument.getElementById("modal-edit-marker") : document.getElementById("modal-edit-marker");
                if (modal && modal.style.display !== "none") {
                    const btnSave = modal.querySelector("#btn-marker-save");
                    if (btnSave) btnSave.click();
                }
                const existing = TIMELINE_STATE.getMarkerAtFrame(playhead, 3);
                if (existing) {
                    this.openMarkerEditModal(existing);
                } else {
                    const newMarker = TIMELINE_STATE.addMarker({ frame: playhead });
                    this.openMarkerEditModal(newMarker);
                }
                return;
            }
        }

        // Alternância e cursores dinâmicos para ferramentas de faixa e lâmina
        if (e.key === "Shift") {
            if (TIMELINE_STATE.activeTool === "track-forward" || TIMELINE_STATE.activeTool === "track-backward") {
                if (this.canvas && !this.dragState) {
                    this.canvas.style.cursor = this.getTrackSelectCursor(TIMELINE_STATE.activeTool, true);
                }
            } else if (TIMELINE_STATE.activeTool === "blade") {
                if (this.canvas && !this.dragState) {
                    this.canvas.style.cursor = this.getBladeCursor(true);
                }
                if (this.renderer && this.renderer.bladeGuide) {
                    this.renderer.bladeGuide.allTracks = true;
                    this.renderer.requestRedraw();
                }
            }
        }

        // Toggle do popup de alternativas de IA
        if (KEYMAP_SERVICE.matches(e, "ai.toggle_alternatives")) {
            if (window.activeFocusedPlayer !== "source") {
                const popup = this.canvas.ownerDocument.querySelector("#timeline-alternatives-popup");
                if (popup && popup.style.display === "flex") {
                    this.hideAlternativesPopup();
                    e.preventDefault();
                    return;
                } else if (selectedId) {
                    const clip = cuts.find(c => c.id === selectedId);
                    if (clip && clip.origin === "ai" && clip.alternatives && clip.alternatives.length > 0) {
                        this.showAlternativesPopup(clip);
                        e.preventDefault();
                        return;
                    }
                }
            }
        }

        // Ripple Trim Head (Q no CapIAu/Premiere)
        if (KEYMAP_SERVICE.matches(e, "edit.ripple_trim_head")) {
            const ok = TIMELINE_STATE.rippleTrimToPlayhead("head");
            if (ok) {
                if (!this.avisarRipple("Aparado do início até a agulha") && typeof window.showToast === "function") {
                    window.showToast("Aparado do início até a agulha", "info");
                }
                if (this.renderer) this.renderer.requestRedraw();
                this.refreshClipInspector();
            }
            e.preventDefault();
            return;
        }

        // Ripple Trim Tail (W no CapIAu/Premiere)
        if (KEYMAP_SERVICE.matches(e, "edit.ripple_trim_tail")) {
            const ok = TIMELINE_STATE.rippleTrimToPlayhead("tail");
            if (ok) {
                if (!this.avisarRipple("Aparado da agulha até o fim") && typeof window.showToast === "function") {
                    window.showToast("Aparado da agulha até o fim", "info");
                }
                if (this.renderer) this.renderer.requestRedraw();
                this.refreshClipInspector();
            }
            e.preventDefault();
            return;
        }

        // Ferramenta Seleção (V no CapIAu/Premiere, S no Kdenlive, A no DaVinci/FinalCut)
        if (KEYMAP_SERVICE.matches(e, "tools.select")) {
            TIMELINE_STATE.setTool("select");
            if (typeof window.showToast === "function") {
                window.showToast("Ferramenta de Seleção", "info");
            }
            if (this.canvas) this.canvas.style.cursor = "default";
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        // Ferramenta Seleção por Caixa / Retângulo (Marquee - Shift+V no CapIAu/Premiere, Shift+S no Kdenlive, Shift+A no DaVinci/FinalCut)
        if (KEYMAP_SERVICE.matches(e, "tools.marquee")) {
            TIMELINE_STATE.setTool("marquee");
            if (typeof window.showToast === "function") {
                window.showToast("Ferramenta Seleção por Caixa / Retângulo (Marquee)", "info");
            }
            if (this.canvas) this.canvas.style.cursor = "crosshair";
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        // Ferramenta Lâmina / Gilete (C no CapIAu/Premiere/Kdenlive, B no DaVinci/FinalCut)
        if (KEYMAP_SERVICE.matches(e, "tools.blade")) {
            TIMELINE_STATE.setTool("blade");
            if (typeof window.showToast === "function") {
                window.showToast(this.comTecla("Ferramenta Lâmina / Gilete", "tools.blade"), "info");
            }
            if (this.canvas) this.canvas.style.cursor = this.getBladeCursor(e.shiftKey);
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        // Lâmina Global na Agulha (Shift+C / Ctrl+Shift+K)
        if (KEYMAP_SERVICE.matches(e, "tools.blade_global")) {
            const playhead = TIMELINE_STATE.playheadFrame || 0;
            const cuts = TIMELINE_STATE.splitAllTracksAtFrame(playhead);
            if (cuts && cuts.length > 0) {
                if (typeof window.showToast === "function") {
                    window.showToast(`Lâmina Global: ${cuts.length} pistas divididas na agulha`, "info");
                }
                if (this.renderer) this.renderer.requestRedraw();
                this.refreshClipInspector();
            }
            e.preventDefault();
            return;
        }

        // Ferramenta Slip (deslizar conteúdo interno)
        if (KEYMAP_SERVICE.matches(e, "tools.slip")) {
            TIMELINE_STATE.setTool("slip");
            if (typeof window.showToast === "function") {
                window.showToast(this.comTecla("Slip: deslizar o conteúdo interno do plano", "tools.slip"), "info");
            }
            if (this.canvas) this.canvas.style.cursor = this.getSlipCursor();
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        // Ferramenta Slide (deslizar posição na timeline)
        if (KEYMAP_SERVICE.matches(e, "tools.slide")) {
            TIMELINE_STATE.setTool("slide");
            if (typeof window.showToast === "function") {
                window.showToast(this.comTecla("Slide: deslizar o plano na timeline", "tools.slide"), "info");
            }
            if (this.canvas) this.canvas.style.cursor = this.getSlideCursor();
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        // Ferramenta Corte Contínuo Adjacente / Rolling Edit (N)
        if (KEYMAP_SERVICE.matches(e, "tools.rolling")) {
            if (TIMELINE_STATE.selectedGhostClipId) {
                TIMELINE_STATE.rejectGhostSuggestion(TIMELINE_STATE.selectedGhostClipId);
                TIMELINE_STATE.selectedGhostClipId = null;
                e.preventDefault();
                return;
            }
            TIMELINE_STATE.setTool("rolling");
            if (typeof window.showToast === "function") {
                window.showToast(this.comTecla("Rolling: mover o corte entre dois planos", "tools.rolling"), "info");
            }
            if (this.canvas) this.canvas.style.cursor = "default";
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        // Ferramenta Rate Stretch (esticar / comprimir a velocidade)
        if (KEYMAP_SERVICE.matches(e, "tools.rate_stretch")) {
            TIMELINE_STATE.setTool("rate-stretch");
            if (typeof window.showToast === "function") {
                window.showToast(this.comTecla("Rate Stretch: esticar ou comprimir a velocidade do plano", "tools.rate_stretch"), "info");
            }
            if (this.canvas) this.canvas.style.cursor = this.getRateStretchCursor("right");
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        // Selecionar Faixa para Frente
        if (KEYMAP_SERVICE.matches(e, "tools.track_forward")) {
            TIMELINE_STATE.setTool("track-forward");
            if (typeof window.showToast === "function") {
                window.showToast("Ferramenta: Selecionar Faixa para Frente", "info");
            }
            if (this.canvas) {
                this.canvas.style.cursor = this.getTrackSelectCursor(TIMELINE_STATE.activeTool, false);
            }
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        // Selecionar Faixa para Trás
        if (KEYMAP_SERVICE.matches(e, "tools.track_backward")) {
            TIMELINE_STATE.setTool("track-backward");
            if (typeof window.showToast === "function") {
                window.showToast("Ferramenta: Selecionar Faixa para Trás", "info");
            }
            if (this.canvas) {
                this.canvas.style.cursor = this.getTrackSelectCursor(TIMELINE_STATE.activeTool, true);
            }
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        // Snapping magnético global
        if (KEYMAP_SERVICE.matches(e, "tools.snapping")) {
            const enabled = TIMELINE_STATE.toggleSnapping();
            if (typeof window.showToast === "function") {
                window.showToast(`Snapping ${enabled ? 'Ativado' : 'Desativado'}`, "info");
            }
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        // Ferramenta Mão / Pan (H)
        if (KEYMAP_SERVICE.matches(e, "tools.hand")) {
            TIMELINE_STATE.setTool("hand");
            if (typeof window.showToast === "function") {
                window.showToast(this.comTecla("Ferramenta Mão / Pan", "tools.hand"), "info");
            }
            if (this.canvas) this.canvas.style.cursor = "grab";
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        // Ferramenta Zoom / Lupa (em perfis NLE onde Z não é Split)
        if (KEYMAP_SERVICE.matches(e, "tools.zoom")) {
            TIMELINE_STATE.setTool("zoom");
            if (typeof window.showToast === "function") {
                window.showToast("Ferramenta Zoom / Lupa", "info");
            }
            if (this.canvas) this.canvas.style.cursor = "zoom-in";
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        // Undo / Redo
        if (KEYMAP_SERVICE.matches(e, "history.redo")) {
            e.preventDefault();
            TIMELINE_HISTORY.redo();
            return;
        }
        if (KEYMAP_SERVICE.matches(e, "history.undo")) {
            e.preventDefault();
            TIMELINE_HISTORY.undo();
            return;
        }

        // Crossfade de Áudio de Junção com Potência Constante (Ctrl+Shift+D)
        if (KEYMAP_SERVICE.matches(e, "edit.apply_audio_crossfade") || (e.ctrlKey && e.shiftKey && (e.key === "D" || e.key === "d"))) {
            e.preventDefault();
            const res = TIMELINE_STATE.addAudioCrossfade();
            if (res) {
                if (typeof window.showToast === "function") {
                    const msg = res.type === "edge_fade"
                        ? `Fade de Áudio (Potência Constante) aplicado (${res.side === "in" ? "Início" : "Fim"})`
                        : "Crossfade de Áudio (Potência Constante) aplicado na emenda";
                    window.showToast(msg, "success");
                }
                if (this.renderer) this.renderer.requestRedraw();
                this.refreshClipInspector();
            } else {
                if (typeof window.showToast === "function") {
                    window.showToast("Nenhuma emenda ou clipe de áudio elegível para crossfade", "warning");
                }
            }
            return;
        }

        // Transição de Vídeo de Junção (Ctrl+D)
        if (KEYMAP_SERVICE.matches(e, "edit.apply_video_transition") || (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === "D" || e.key === "d"))) {
            e.preventDefault();
            const res = TIMELINE_STATE.addVideoTransition();
            if (res) {
                if (typeof window.showToast === "function") {
                    const aviso = TIMELINE_STATE.descreverFusaoAplicada(res.transition, "Transição de Vídeo (Cross Dissolve) aplicada na emenda");
                    window.showToast(aviso.text, aviso.level);
                }
                if (this.renderer) this.renderer.requestRedraw();
                this.refreshClipInspector();
            } else {
                if (typeof window.showToast === "function") {
                    window.showToast("Nenhuma emenda ou clipe de vídeo elegível para transição", "warning");
                }
            }
            return;
        }

        // Split / Dividir clipe no Playhead (E ou Z no CapIAu, Ctrl+K no Premiere)
        // Se Alt estiver pressionado, faz split individual desunindo a parte direita para J/L-Cut
        // Funciona instantaneamente mesmo sem clipe selecionado (corta clipe sob a agulha)
        if (KEYMAP_SERVICE.matches(e, "edit.split")) {
            const splitLinked = !e.altKey;
            const res = TIMELINE_STATE.splitAtPlayhead(splitLinked);
            if (res) {
                if (typeof window.showToast === "function") {
                    const msg = !splitLinked 
                        ? "Dividir no Playhead (Alt+Corte): pista individual (J/L-Cut)"
                        : "Dividir no Playhead (E / Z)";
                    window.showToast(msg, "info");
                }
                if (this.renderer) this.renderer.requestRedraw();
                this.refreshClipInspector();
            } else {
                if (typeof window.showToast === "function") {
                    window.showToast("Nenhum clipe sob a agulha para dividir", "warning");
                }
            }
            e.preventDefault();
            return;
        }

        // Selecionar Clipe sob a Agulha (D no CapIAu / Premiere)
        if (KEYMAP_SERVICE.matches(e, "edit.select_clip_at_playhead")) {
            const hit = TIMELINE_STATE.getClipAtPlayhead();
            if (hit) {
                TIMELINE_STATE.selectClip(hit.id);
                if (typeof window.showToast === "function") {
                    window.showToast("Clipe selecionado sob a agulha", "info");
                }
                if (this.renderer) this.renderer.requestRedraw();
                this.refreshClipInspector();
            } else {
                if (typeof window.showToast === "function") {
                    window.showToast("Nenhum clipe sob a agulha para selecionar", "warning");
                }
            }
            e.preventDefault();
            return;
        }

        // Multi-Seleção sob a Agulha (Shift+D: seleciona todos sob o playhead e adiciona à seleção)
        if (KEYMAP_SERVICE.matches(e, "edit.select_clips_multi")) {
            const hits = TIMELINE_STATE.getAllClipsAtPlayhead();
            if (hits.length > 0) {
                const idsToAdd = new Set();
                const cuts = STATE.activeTimelineCuts || [];
                hits.forEach(h => {
                    idsToAdd.add(h.id);
                    if (h.link_id) {
                        const partner = cuts.find(c => c.link_id === h.link_id && c.id !== h.id);
                        if (partner) idsToAdd.add(partner.id);
                    }
                });
                TIMELINE_STATE.addClipsToSelection(Array.from(idsToAdd));
                if (typeof window.showToast === "function") {
                    const count = TIMELINE_STATE.selectedClipIds ? TIMELINE_STATE.selectedClipIds.size : idsToAdd.size;
                    window.showToast(`${count} clipe(s) selecionado(s) na agulha`, "info");
                }
                if (this.renderer) this.renderer.requestRedraw();
                this.refreshClipInspector();
            } else {
                if (typeof window.showToast === "function") {
                    window.showToast("Nenhum clipe sob a agulha para selecionar", "warning");
                }
            }
            e.preventDefault();
            return;
        }

        // Ativar / Desativar Clipe (F no CapIAu / DaVinci D)
        if (KEYMAP_SERVICE.matches(e, "edit.toggle_clip_disable")) {
            const res = TIMELINE_STATE.toggleClipDisabled();
            if (res) {
                if (typeof window.showToast === "function") {
                    const statusMsg = res.newState ? "Clipe desativado (Muted / Bypass)" : "Clipe ativado";
                    window.showToast(statusMsg, "info");
                }
                if (this.renderer) this.renderer.requestRedraw();
                this.refreshClipInspector();
            } else {
                if (typeof window.showToast === "function") {
                    window.showToast("Nenhum clipe selecionado ou sob a agulha", "warning");
                }
            }
            e.preventDefault();
            return;
        }

        // Alternar 'Selection Follows Playhead'
        if (KEYMAP_SERVICE.matches(e, "timeline.toggle_selection_follows_playhead")) {
            const active = TIMELINE_STATE.toggleSelectionFollowsPlayhead();
            if (typeof this.updateFollowButton === "function") {
                this.updateFollowButton();
            }
            if (typeof window.showToast === "function") {
                window.showToast(active ? "Seleção Acompanha a Agulha: Ativada" : "Seleção Acompanha a Agulha: Desativada", "info");
            }
            if (this.renderer) this.renderer.requestRedraw();
            this.refreshClipInspector();
            e.preventDefault();
            return;
        }

        // Alternar 'Timeline Follows Playhead' (Auto-Scroll)
        if (KEYMAP_SERVICE.matches(e, "timeline.toggle_follow_playhead")) {
            const active = TIMELINE_STATE.toggleFollowPlayhead();
            if (typeof this.updateFollowPlayheadButton === "function") {
                this.updateFollowPlayheadButton();
            }
            if (typeof window.showToast === "function") {
                window.showToast(active ? "Timeline Segue a Agulha: Ativada" : "Timeline Segue a Agulha: Desativada", "info");
            }
            e.preventDefault();
            return;
        }

        // Desvincular / Vincular Par A/V (Ctrl+L / U)
        if (KEYMAP_SERVICE.matches(e, "edit.unlink_av")) {
            if (selectedId) {
                const clip = cuts.find(c => c.id === selectedId);
                if (clip) {
                    if (clip.link_id) {
                        TIMELINE_HISTORY.record(() => {
                            const linkId = clip.link_id;
                            cuts.forEach(c => { if (c.link_id === linkId) c.link_id = null; });
                            STATE.activeTimelineCuts = cuts;
                        });
                        if (typeof window.showToast === "function") {
                            window.showToast("Áudio/Vídeo Desvinculados", "info");
                        }
                        if (this.renderer) this.renderer.requestRedraw();
                        e.preventDefault();
                        return;
                    } else {
                        // Tenta vincular com clipe parceiro selecionado ou da mesma mídia
                        const selectedIds = Array.from(TIMELINE_STATE.selectedClipIds || []);
                        const clipKind = TIMELINE_STATE.trackKindOf(clip.track);
                        const oppositeKind = clipKind === "video" ? "audio" : "video";
                        const partnerToLink = cuts.find(c => {
                            if (!c || c.id === clip.id) return false;
                            const isSelected = selectedIds.includes(c.id);
                            const isOpposite = TIMELINE_STATE.trackKindOf(c.track) === oppositeKind;
                            return isOpposite && (isSelected || c.video_id === clip.video_id);
                        });
                        if (partnerToLink) {
                            this.linkClips(clip.id, partnerToLink.id);
                            e.preventDefault();
                            return;
                        }
                    }
                }
            }
        }

        // Aceitar / Rejeitar sugestões de IA
        if (KEYMAP_SERVICE.matches(e, "ai.accept_ghost")) {
            if (TIMELINE_STATE.selectedGhostClipId) {
                TIMELINE_STATE.acceptGhostSuggestion(TIMELINE_STATE.selectedGhostClipId);
                TIMELINE_STATE.selectedGhostClipId = null;
                e.preventDefault();
                return;
            }
        }
        if (KEYMAP_SERVICE.matches(e, "ai.reject_ghost")) {
            if (TIMELINE_STATE.selectedGhostClipId) {
                TIMELINE_STATE.rejectGhostSuggestion(TIMELINE_STATE.selectedGhostClipId);
                TIMELINE_STATE.selectedGhostClipId = null;
                e.preventDefault();
                return;
            }
        }

        // Ajustar Sequência na Tela (Zoom to Fit: \ no Premiere/CapIAu, Shift+Z no Resolve/FinalCut, Ctrl+Shift+Espaço no Kdenlive)
        if (KEYMAP_SERVICE.matches(e, "timeline.zoom_fit")) {
            const viewportW = (this.renderer && this.renderer.width > 0) ? this.renderer.width : (this.canvas ? this.canvas.clientWidth : 1000);
            TIMELINE_STATE.zoomToFit(viewportW);
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        // Restaurar Zoom Padrão (1:1 / 0.5 px/f: . no Kdenlive/CapIAu, Ctrl+1 no Premiere, Shift+1 no Resolve/FinalCut)
        if (KEYMAP_SERVICE.matches(e, "timeline.zoom_reset")) {
            TIMELINE_STATE.setZoom(0.5);
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        // Atalhos de Zoom da Timeline (+ / = para aproximar; - para afastar)
        const isZoomInKey = KEYMAP_SERVICE.matches(e, "timeline.zoom_in") ||
            ((e.key === "+" || e.key === "=" || e.code === "NumpadAdd" || e.code === "Equal") && !e.ctrlKey && !e.altKey && !e.metaKey);
        const isZoomOutKey = KEYMAP_SERVICE.matches(e, "timeline.zoom_out") ||
            ((e.key === "-" || e.key === "_" || e.code === "NumpadSubtract" || e.code === "Minus") && !e.ctrlKey && !e.altKey && !e.metaKey);

        if (isZoomInKey || isZoomOutKey) {
            const zoomFactor = isZoomInKey ? 1.3 : (1 / 1.3);
            const minZ = TIMELINE_STATE.minZoom || 0.01;
            const maxZ = TIMELINE_STATE.maxZoom || 80.0;
            const oldZoom = TIMELINE_STATE.zoom;
            const newZoom = Math.max(minZ, Math.min(maxZ, oldZoom * zoomFactor));

            const canvasW = (this.renderer && this.renderer.width > 0) ? this.renderer.width : (this.canvas ? this.canvas.clientWidth : 1000);
            const playheadF = TIMELINE_STATE.playheadFrame || 0;
            const playheadScreenX = (playheadF - TIMELINE_STATE.scrollLeftFrame) * oldZoom;
            const targetScreenX = (playheadScreenX >= 0 && playheadScreenX <= canvasW) ? playheadScreenX : (canvasW / 2);

            const newScrollLeft = playheadF - (targetScreenX / newZoom);
            TIMELINE_STATE.setZoom(newZoom);
            TIMELINE_STATE.setScrollLeftFrame(newScrollLeft);
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        // Deletes (Apagar ponto de automação de volume, clipe selecionado, marcadores, gap ou ripple delete)
        if ((e.key === "Delete" || e.key === "Backspace") && this.faixaControlador && this.faixaControlador.onKeyDown(e)) {
            STATE.emit("timelineCutsUpdated", STATE.activeTimelineCuts);
            this.refreshClipInspector();
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }
        const hasMarkers = TIMELINE_STATE.selectedMarkerIds && TIMELINE_STATE.selectedMarkerIds.size > 0;
        const hasClips = (TIMELINE_STATE.selectedClipIds && TIMELINE_STATE.selectedClipIds.size > 0) || !!selectedId;
        const isDeleteKey = e.key === "Delete" || e.key === "Backspace";

        // Se uma transição de corte estiver selecionada, deleta apenas a transição
        if (TIMELINE_STATE.selectedTransitionId && (isDeleteKey || KEYMAP_SERVICE.matches(e, "edit.lift_delete") || KEYMAP_SERVICE.matches(e, "edit.ripple_delete"))) {
            TIMELINE_STATE.removeTransition(TIMELINE_STATE.selectedTransitionId);
            TIMELINE_STATE.selectedTransitionId = null;
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        if (hasMarkers && isDeleteKey) {
            TIMELINE_STATE.removeSelectedMarkers();
            if (!hasClips) {
                if (this.renderer) this.renderer.requestRedraw();
                e.preventDefault();
                return;
            }
        }

        if (TIMELINE_STATE.selectedGap && (e.key === "Delete" || e.key === "Backspace" || KEYMAP_SERVICE.matches(e, "edit.lift_delete") || KEYMAP_SERVICE.matches(e, "edit.ripple_delete"))) {
            const gap = TIMELINE_STATE.selectedGap;
            const res = TIMELINE_STATE.rippleDeleteGap(gap.trackId, gap.startFrame, gap.durationFrames);
            if (res && res.blocked) {
                if (typeof window.showToast === "function") window.showToast("Ripple Delete bloqueado: áudio vinculado não possui espaço para avançar sem dessincronizar", "warning");
            } else if (res && !res.fullyClosed) {
                if (typeof window.showToast === "function") window.showToast(`Ripple Delete: espaço fechado parcialmente (${res.actualDelta} frames) para manter sincronia`, "info");
            }
            if (this.renderer) this.renderer.requestRedraw();
            e.preventDefault();
            return;
        }

        if (KEYMAP_SERVICE.matches(e, "edit.delete_single_stream")) {
            if (selectedId) {
                const clip = cuts.find(c => c.id === selectedId);
                if (clip && clip.link_id) {
                    const linkId = clip.link_id;
                    cuts.forEach(c => { if (c.link_id === linkId) c.link_id = null; });
                }
                TIMELINE_STATE.liftDeleteClip(selectedId);
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
                e.preventDefault();
                return;
            }
        }

        if (KEYMAP_SERVICE.matches(e, "edit.ripple_delete")) {
            if (TIMELINE_STATE.selectedGap) {
                const gap = TIMELINE_STATE.selectedGap;
                const res = TIMELINE_STATE.rippleDeleteGap(gap.trackId, gap.startFrame, gap.durationFrames);
                if (res && res.blocked) {
                    if (typeof window.showToast === "function") window.showToast("Ripple Delete bloqueado: áudio vinculado não possui espaço para avançar sem dessincronizar", "warning");
                } else if (res && !res.fullyClosed) {
                    if (typeof window.showToast === "function") window.showToast(`Ripple Delete: espaço fechado parcialmente (${res.actualDelta} frames) para manter sincronia`, "info");
                }
                if (this.renderer) this.renderer.requestRedraw();
                e.preventDefault();
                return;
            } else if (TIMELINE_STATE.selectedClipIds && TIMELINE_STATE.selectedClipIds.size > 0) {
                TIMELINE_STATE.rippleDeleteSelectedClips();
                this.avisarRipple("Ripple Delete");
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
                e.preventDefault();
                return;
            } else if (selectedId) {
                TIMELINE_STATE.rippleDeleteClip(selectedId);
                this.avisarRipple("Ripple Delete");
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
                e.preventDefault();
                return;
            } else {
                // Auto-target sob a agulha: gap ou clipe
                const gapAtPlayhead = TIMELINE_STATE.getGapAtPlayhead();
                if (gapAtPlayhead) {
                    const res = TIMELINE_STATE.rippleDeleteGap(gapAtPlayhead.trackId, gapAtPlayhead.startFrame, gapAtPlayhead.durationFrames);
                    if (res && res.blocked) {
                        if (typeof window.showToast === "function") window.showToast("Ripple Delete bloqueado: áudio vinculado não possui espaço para avançar sem dessincronizar", "warning");
                    } else if (res && !res.fullyClosed) {
                        if (typeof window.showToast === "function") window.showToast(`Ripple Delete: espaço fechado parcialmente (${res.actualDelta} frames) para manter sincronia`, "info");
                    } else {
                        if (typeof window.showToast === "function") {
                            window.showToast("Ripple Delete no espaço vazio (Gap)", "info");
                        }
                    }
                    if (this.renderer) this.renderer.requestRedraw();
                    e.preventDefault();
                    return;
                }
                const clipAtPlayhead = TIMELINE_STATE.getClipAtPlayhead();
                if (clipAtPlayhead) {
                    TIMELINE_STATE.rippleDeleteClip(clipAtPlayhead.id);
                    if (!this.avisarRipple("Ripple Delete") && typeof window.showToast === "function") {
                        window.showToast("Ripple Delete no clipe sob a agulha", "info");
                    }
                    this.refreshClipInspector();
                    if (this.renderer) this.renderer.requestRedraw();
                    e.preventDefault();
                    return;
                }
            }
        }

        if (KEYMAP_SERVICE.matches(e, "edit.lift_delete")) {
            if (TIMELINE_STATE.selectedClipIds && TIMELINE_STATE.selectedClipIds.size > 0) {
                TIMELINE_STATE.liftDeleteSelectedClips();
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
                e.preventDefault();
                return;
            } else if (selectedId) {
                TIMELINE_STATE.liftDeleteClip(selectedId);
                this.refreshClipInspector();
                if (this.renderer) this.renderer.requestRedraw();
                e.preventDefault();
                return;
            } else {
                // Auto-target sob a agulha
                const clipAtPlayhead = TIMELINE_STATE.getClipAtPlayhead();
                if (clipAtPlayhead) {
                    TIMELINE_STATE.liftDeleteClip(clipAtPlayhead.id);
                    if (typeof window.showToast === "function") {
                        window.showToast("Lift Delete no clipe sob a agulha (mantido gap)", "info");
                    }
                    this.refreshClipInspector();
                    if (this.renderer) this.renderer.requestRedraw();
                    e.preventDefault();
                    return;
                }
            }
        }

        // Trims & Nudge de Clipes
        if (KEYMAP_SERVICE.matches(e, "edit.trim_in_nudge_left")) {
            if (selectedId) {
                this.nudgeTrim(selectedId, "left", -1);
                e.preventDefault();
                return;
            }
        }
        if (KEYMAP_SERVICE.matches(e, "edit.trim_in_nudge_right")) {
            if (selectedId) {
                this.nudgeTrim(selectedId, "left", 1);
                e.preventDefault();
                return;
            }
        }
        if (KEYMAP_SERVICE.matches(e, "edit.trim_out_nudge_left")) {
            if (selectedId) {
                this.nudgeTrim(selectedId, "right", -1);
                e.preventDefault();
                return;
            }
        }
        if (KEYMAP_SERVICE.matches(e, "edit.trim_out_nudge_right")) {
            if (selectedId) {
                this.nudgeTrim(selectedId, "right", 1);
                e.preventDefault();
                return;
            }
        }

        if (KEYMAP_SERVICE.matches(e, "edit.nudge_left")) {
            if (TIMELINE_STATE.selectedClipIds && TIMELINE_STATE.selectedClipIds.size > 1) {
                TIMELINE_STATE.nudgeSelectedClips(-1);
                if (this.renderer) this.renderer.requestRedraw();
                e.preventDefault();
                return;
            } else if (selectedId) {
                // O Alt é a própria tecla do atalho (Alt + seta): o par vinculado (vídeo e som) anda junto.
                this.nudgeSelection(selectedId, -1, true);
                e.preventDefault();
                return;
            }
        }

        if (KEYMAP_SERVICE.matches(e, "edit.nudge_right")) {
            if (TIMELINE_STATE.selectedClipIds && TIMELINE_STATE.selectedClipIds.size > 1) {
                TIMELINE_STATE.nudgeSelectedClips(1);
                if (this.renderer) this.renderer.requestRedraw();
                e.preventDefault();
                return;
            } else if (selectedId) {
                this.nudgeSelection(selectedId, 1, true);
                e.preventDefault();
                return;
            }
        }

        // A seta sozinha anda a agulha um quadro, com ou sem plano escolhido (o player só cuida do caso
        // sem plano escolhido). Fica DEPOIS dos atalhos de empurrar: quem personalizou "empurrar" para a seta
        // sozinha continua valendo.
        if (!e.defaultPrevented && window.activeFocusedPlayer !== "source") {
            const passo = KEYMAP_SERVICE.matches(e, "playback.step_prev") ? -1
                : (KEYMAP_SERVICE.matches(e, "playback.step_next") ? 1 : 0);
            if (passo !== 0) {
                this.andarAgulhaUmQuadro(passo);
                e.preventDefault();
                return;
            }
        }
    }

    /** Anda a agulha do programa `passo` quadros (pausando), igual ao botão de quadro do player. */
    andarAgulhaUmQuadro(passo) {
        if (window.player && typeof window.player.stepFrame === "function") {
            window.player.stepFrame(passo);
            return;
        }
        const maxDur = TIMELINE_STATE.getDurationFrames ? TIMELINE_STATE.getDurationFrames() : Infinity;
        const novo = Math.max(0, Math.min(maxDur, (TIMELINE_STATE.playheadFrame || 0) + passo));
        TIMELINE_STATE.setPlayheadFrame(novo);
    }

    onKeyUp(e) {
        if (e.key === "Control" || e.key === "Meta" || e.key === "Shift" || e.key === "Alt") {
            this.refreshAudioFaixaModifierState(e);
        }
        if (e.key === "Shift") {
            if (this.canvas && !this.dragState) {
                if (TIMELINE_STATE.activeTool === "track-forward" || TIMELINE_STATE.activeTool === "track-backward") {
                    this.canvas.style.cursor = this.getTrackSelectCursor(TIMELINE_STATE.activeTool, false);
                } else if (TIMELINE_STATE.activeTool === "blade") {
                    this.canvas.style.cursor = this.getBladeCursor(false);
                    if (this.renderer && this.renderer.bladeGuide) {
                        this.renderer.bladeGuide.allTracks = false;
                        this.renderer.requestRedraw();
                    }
                }
            }
        }
    }

    // --- MÉTODOS AUXILIARES DE EDICAO ---

    /**
     * Atualiza cursor e badge de modo na borracha de volume quando Ctrl/Shift/Alt
     * são pressionados ou soltos sem precisar mover o mouse.
     */
    refreshAudioFaixaModifierState(e) {
        if (!this.faixaControlador) return;
        if (this.dragState === "audio-vol-kf") {
            const mudou = typeof this.faixaControlador.atualizarModificadoresArraste === "function"
                ? this.faixaControlador.atualizarModificadoresArraste(e)
                : false;
            if (this.canvas) {
                const axis = this.faixaControlador.estado?.dragging?.modos?.lockedAxis;
                this.canvas.style.cursor = axis === "x" ? "ew-resize" : (axis === "y" ? "ns-resize" : "move");
            }
            if (mudou && this.renderer) this.renderer.requestRedraw();
            return;
        }
        if (!this.dragState && TIMELINE_STATE.activeTool === "select" && this._lastHoverCanvasPos && this.canvas) {
            const { x, y, frame, track } = this._lastHoverCanvasPos;
            const hit = track ? this.findClipAt(frame, track, y) : null;
            if (hit && hit.type === "clip") {
                const fadeZone = this.checkFadeZone(x, y, hit.data, false);
                const trimHit = this.getTrimHit(x, track);
                if (!fadeZone && !trimHit) {
                    const faixaHover = this.faixaControlador.onMouseMove(e, { clip: hit.data, x, y });
                    if (faixaHover && faixaHover.hoverMudou && this.renderer) this.renderer.requestRedraw();
                    if (faixaHover && faixaHover.hit && faixaHover.hit.tipo === "ponto") {
                        this.canvas.style.cursor = "pointer";
                    } else if (faixaHover && faixaHover.addPointMode) {
                        this.canvas.style.cursor = CURSOR_VOLUME_ADD_POINT;
                    } else if (faixaHover && faixaHover.hit && faixaHover.hit.tipo === "linha") {
                        this.canvas.style.cursor = "ns-resize";
                    } else {
                        this.canvas.style.cursor = "grab";
                    }
                }
            }
        }
    }

    /**
     * Garante que o frame informado esteja visível no viewport da timeline, ajustando o scroll horizontal se necessário.
     */
    ensureFrameVisible(frame) {
        if (!this.canvas) return;
        const zoom = TIMELINE_STATE.zoom || 1;
        const visibleWidth = this.canvas.clientWidth || this.canvas.width || 800;
        const visibleFrames = visibleWidth / zoom;
        const scrollLeft = TIMELINE_STATE.scrollLeftFrame || 0;

        if (frame < scrollLeft) {
            TIMELINE_STATE.setScrollLeftFrame(Math.max(0, frame - 15));
        } else if (frame > scrollLeft + visibleFrames - 15) {
            TIMELINE_STATE.setScrollLeftFrame(Math.max(0, Math.round(frame - visibleFrames * 0.5)));
        }
        if (this.renderer) {
            this.renderer.requestRedraw();
        }
    }

    updatePlayhead(frame) {
        TIMELINE_STATE.setPlayheadFrame(frame);
    }

    /**
     * Abre no monitor da fonte a mídia do plano. Com `arrastando` (slip e slide, a cada movimento
     * do mouse), não reabre o vídeo que já está aberto: reabrir busca de novo transcrição, visão e
     * rostos, e as miniaturas da pista ficavam atrás dessas buscas. O clique reabre sempre.
     */
    syncPlayerToClip(clip, { arrastando = false } = {}) {
        if (clip && clip.type === "photo") {
            const photo = STATE.allPhotos.find(p => p.id === clip.photo_id);
            if (photo) STATE.activePhoto = photo;
            return;
        }
        const video = STATE.allVideos.find(v => v.id === clip.video_id);
        if (video) {
            if (!arrastando || STATE.activeVideo !== video) STATE.activeVideo = video;
            const player = document.getElementById("source-video");
            if (player) {
                player.currentTime = clip.in;
            }
        }
    }

    /**
     * Resolve a pista alvo para um clipe dentro de uma seleção múltipla que está mudando de pistas.
     * @param {string} origTrack - ID original da pista (ex: 'V1', 'A1').
     * @param {number} trackDelta - Deslocamento vertical (+1 para pista superior/seguinte, -1 para anterior).
     * @returns {string} ID da nova pista ou pista original se atingir os limites ou estiver travada.
     */
    resolveGroupTargetTrack(origTrack, trackDelta) {
        if (!trackDelta) return origTrack;
        const allTracks = TIMELINE_STATE.tracks || [];
        const kind = TIMELINE_STATE.trackKindOf(origTrack);
        const tracksOfKind = allTracks.filter(t => (t.kind || "video") === kind);
        const curIdx = tracksOfKind.findIndex(t => t.id === origTrack);
        if (curIdx === -1) return origTrack;
        const targetIdx = curIdx + trackDelta;
        if (targetIdx >= 0 && targetIdx < tracksOfKind.length) {
            const target = tracksOfKind[targetIdx];
            if (!target.locked) return target.id;
        }
        return origTrack;
    }

    /**
     * Calcula o frame inicial travado (clamped) de um clipe para garantir que ele
     * NUNCA entre dentro de outro clipe na mesma pista (Bloqueio Físico NLE).
     * Inclui histerese direcional (directional latch) para garantir que após pular um obstáculo,
     * o clipe não oscile nem pisque na posição inicial até que o usuário reverta a direção do mouse.
     * @param {string} trackId - ID da pista.
     * @param {number} desiredStart - Ponto desejado de início em frames.
     * @param {number} duration - Duração do clipe em frames.
     * @param {string[]} [ignoredClipIds=[]] - Clipes ignorados.
     * @returns {number} Frame inicial ajustado respeitando as barreiras sólidas.
     */
    calculateClampedStart(trackId, desiredStart, duration, ignoredClipIds = []) {
        const gaps = TIMELINE_STATE.getTrackGaps(trackId, ignoredClipIds, true);
        const cuts = (STATE.activeTimelineCuts || [])
            .filter(c => c.track === trackId && !ignoredClipIds.includes(c.id))
            .sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));

        if (!cuts.length) {
            return Math.max(0, desiredStart);
        }

        let effectiveStart = desiredStart;

        // 1. Aplica histerese direcional (latch) para obstáculos já ultrapassados (evita oscilação/flicker)
        if (this.dragHoppedPastClips && this.dragHoppedPastClips.size > 0) {
            for (const c of cuts) {
                if (this.dragHoppedPastClips.has(c.id)) {
                    const cStart = c.timelineStartFrame || 0;
                    const cEnd = cStart + (c.outFrame - c.inFrame);
                    const cCenter = (cStart + cEnd) / 2;
                    const curCenter = effectiveStart + duration / 2;

                    if (this.dragDirection >= 0) {
                        // Continuando para a direita: não permite recuar para antes do obstáculo
                        if (effectiveStart < cEnd) {
                            effectiveStart = cEnd;
                        }
                    } else if (this.dragDirection < 0) {
                        // Mudou de direção para a esquerda: se puxar além do centro de volta, libera o latch
                        if (curCenter < cCenter) {
                            this.dragHoppedPastClips.delete(c.id);
                        } else if (effectiveStart < cEnd) {
                            effectiveStart = cEnd;
                        }
                    }
                }
            }
        }

        const desiredCenter = effectiveStart + duration / 2;

        // 2. Verifica se cai perfeitamente dentro de um gap que acomoda a duração
        for (const g of gaps) {
            if (g.durationFrames >= duration) {
                if (effectiveStart >= g.startFrame && effectiveStart + duration <= g.endFrame) {
                    return effectiveStart;
                }
                if (desiredCenter >= g.startFrame && desiredCenter <= g.endFrame) {
                    return Math.max(g.startFrame, Math.min(g.endFrame - duration, effectiveStart));
                }
            }
        }

        // 3. Se colidindo com um clipe: decide entre esquerda ou pulo para direita
        for (let i = 0; i < cuts.length; i++) {
            const c = cuts[i];
            const cStart = c.timelineStartFrame || 0;
            const cEnd = cStart + (c.outFrame - c.inFrame);
            const cCenter = (cStart + cEnd) / 2;

            if (effectiveStart < cEnd && (effectiveStart + duration) > cStart) {
                if (desiredCenter >= cCenter) {
                    // Pulo magnético para a direita
                    if (this.dragHoppedPastClips) this.dragHoppedPastClips.add(c.id);
                    const candidate = gaps.find(g => g.startFrame >= cEnd && g.durationFrames >= duration);
                    if (candidate) {
                        return Math.min(candidate.endFrame - duration, Math.max(candidate.startFrame, cEnd));
                    }
                    return cEnd;
                } else {
                    // Trava sólida à esquerda do obstáculo
                    const candidate = [...gaps].reverse().find(g => g.endFrame <= cStart && g.durationFrames >= duration);
                    if (candidate) {
                        return Math.min(candidate.endFrame - duration, Math.max(candidate.startFrame, cStart - duration));
                    }
                    return Math.max(0, cStart - duration);
                }
            }
        }

        const fittingGaps = gaps.filter(g => g.durationFrames >= duration);
        if (!fittingGaps.length) return Math.max(0, effectiveStart);

        let bestGap = fittingGaps[0];
        let minDistance = Infinity;
        for (const g of fittingGaps) {
            const dist = Math.abs(effectiveStart - g.startFrame);
            if (dist < minDistance) {
                minDistance = dist;
                bestGap = g;
            }
        }
        return Math.max(bestGap.startFrame, Math.min(bestGap.endFrame - duration, effectiveStart));
    }

    moveClip(clipId, targetStartFrame, targetTrack, modeOrInsert = null, moveLinked = true) {
        const cuts = [...STATE.activeTimelineCuts];
        const clip = cuts.find(c => c.id === clipId);
        if (!clip) return;
        const originTrack = TIMELINE_STATE.getTrack(clip.track);
        if (originTrack && originTrack.locked) return;

        let effectiveMode = TIMELINE_STATE.dragCollisionMode || "clamp";
        if (typeof modeOrInsert === "string") {
            effectiveMode = modeOrInsert;
        } else if (modeOrInsert === true) {
            effectiveMode = "ripple";
        }

        const clipKind = TIMELINE_STATE.trackKindOf(clip.track);

        // Trilha final do clipe: precisa ser do mesmo tipo (vídeo com vídeo, áudio com áudio) e não travada
        let finalTrackId = clip.track;
        if (targetTrack && targetTrack !== clip.track) {
            const t = TIMELINE_STATE.getTrack(targetTrack);
            if (t && !t.locked && (t.kind || "video") === clipKind) {
                finalTrackId = targetTrack;
            }
        }
        const finalTrack = TIMELINE_STATE.getTrack(finalTrackId);
        if (finalTrack && finalTrack.locked) return;

        const duration = clip.outFrame - clip.inFrame;
        const fps = TIMELINE_STATE.fps || 24;

        if (clipKind === "video" && finalTrackId !== clip.track) {
            clip.track = finalTrackId;
            if (moveLinked && clip.link_id) {
                const partnerAudio = cuts.find(c => c.id !== clip.id && c.link_id === clip.link_id &&
                    TIMELINE_STATE.trackKindOf(c.track) === "audio");
                if (partnerAudio && !(TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(partnerAudio.track))) {
                    const newAudioTrack = TIMELINE_STATE.pairedAudioTrackId(finalTrackId);
                    if (newAudioTrack) partnerAudio.track = newAudioTrack;
                }
            }
        } else {
            clip.track = finalTrackId;
        }

        const rawPartner = (moveLinked && clip.link_id)
            ? cuts.find(c => c.id !== clip.id && c.link_id === clip.link_id)
            : null;
        const partner = (rawPartner && !(TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(rawPartner.track)))
            ? rawPartner
            : null;

        // Preserva o offset relativo existente de J-cut / L-cut entre os parceiros
        const partnerOffset = partner
            ? ((partner.timelineStartFrame || 0) - (clip.timelineStartFrame || 0))
            : 0;

        let finalStart = Math.max(0, targetStartFrame);

        if (effectiveMode === "clamp") {
            const ignored = [clip.id];
            if (partner) ignored.push(partner.id);

            finalStart = this.calculateClampedStart(clip.track, finalStart, duration, ignored);

            if (partner) {
                const partnerDur = partner.outFrame - partner.inFrame;
                const targetPartnerStart = Math.max(0, finalStart + partnerOffset);
                const clampedPartnerStart = this.calculateClampedStart(partner.track, targetPartnerStart, partnerDur, ignored);
                if (clampedPartnerStart !== targetPartnerStart) {
                    finalStart = Math.max(0, clampedPartnerStart - partnerOffset);
                    finalStart = this.calculateClampedStart(clip.track, finalStart, duration, ignored);
                }
            }
        }

        clip.timelineStartFrame = finalStart;
        clip.timeline_start = finalStart / fps;

        if (partner) {
            const finalPartnerStart = Math.max(0, finalStart + partnerOffset);
            partner.timelineStartFrame = finalPartnerStart;
            partner.timeline_start = finalPartnerStart / fps;

            const videoCut = (TIMELINE_STATE.trackKindOf(clip.track) === "video") ? clip : partner;
            const audioCut = (TIMELINE_STATE.trackKindOf(clip.track) === "audio") ? clip : partner;
            if (videoCut && audioCut) {
                audioCut.syncOffset = (audioCut.timelineStartFrame - audioCut.inFrame) - (videoCut.timelineStartFrame - videoCut.inFrame);
            }
        } else if (clip.link_id) {
            // Movimento independente (Alt): parceiro permaneceu estático e syncOffset é recalculado
            const other = cuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
            if (other) {
                const videoCut = (TIMELINE_STATE.trackKindOf(clip.track) === "video") ? clip : other;
                const audioCut = (TIMELINE_STATE.trackKindOf(clip.track) === "audio") ? clip : other;
                if (videoCut && audioCut) {
                    audioCut.syncOffset = (audioCut.timelineStartFrame - audioCut.inFrame) - (videoCut.timelineStartFrame - videoCut.inFrame);
                }
            }
        }

        STATE.activeTimelineCuts = cuts;
        return finalStart;
    }

    /**
     * Mostra o aviso de um ripple que deixou vão (ou que não andou). Sem vão, não mostra nada.
     * Usa o relatório que a operação deixou em TIMELINE_STATE.lastRippleReport.
     * @param {string} rotulo - Nome da operação para o começo da frase.
     * @returns {{level: string, text: string}|null} O aviso mostrado, ou null se fechou tudo.
     */
    avisarRipple(rotulo = "Ripple", relatorio = TIMELINE_STATE.lastRippleReport) {
        const aviso = TIMELINE_STATE.describeRippleReport(relatorio, rotulo);
        if (aviso && typeof window !== "undefined" && typeof window.showToast === "function") {
            window.showToast(aviso.text, aviso.level);
        }
        return aviso;
    }

    /**
     * Foto da posição de todos os planos no começo do arraste da borda. O Ctrl + arrastar empurra e puxa
     * os planos que vêm depois; sem voltar a esta foto a cada movimento do mouse, os deslocamentos se somam.
     */
    capturarBaseDoTrim() {
        this.dragTrimBaseline = new Map((STATE.activeTimelineCuts || []).map(c => [c.id, {
            start: c.timelineStartFrame, ts: c.timeline_start, syncOffset: c.syncOffset
        }]));
    }

    /**
     * Devolve todos os planos (menos o que está sendo arrastado e o par vinculado dele, que são refeitos
     * a partir dos valores do começo do arraste) à posição do começo do arraste.
     */
    restaurarBaseDoTrim() {
        const base = this.dragTrimBaseline;
        if (!base || !this.dragState) return;
        for (const c of (STATE.activeTimelineCuts || [])) {
            if (c.id === this.draggedClipId || c.id === this.dragPartnerClipId) continue;
            const b = base.get(c.id);
            if (!b) continue;
            c.timelineStartFrame = b.start;
            c.timeline_start = b.ts;
            if (b.syncOffset === undefined) delete c.syncOffset; else c.syncOffset = b.syncOffset;
        }
    }

    trimClipLeft(clipId, deltaFrames, isRipple = false, trimLinked = true) {
        TIMELINE_STATE.lastRippleReport = null;
        this.restaurarBaseDoTrim?.();
        const cuts = [...STATE.activeTimelineCuts];
        const clip = cuts.find(c => c.id === clipId);
        if (!clip || (TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(clip.track))) return;

        const fps = TIMELINE_STATE.fps || 24;
        const ignored = [clip.id];
        let partner = null;
        if (trimLinked && clip.link_id) {
            const rawPartner = cuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
            if (rawPartner && !(TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(rawPartner.track))) {
                partner = rawPartner;
                ignored.push(partner.id);
            }
        }

        const baseStart = (this.dragStartClipFrame !== null && this.dragStartClipFrame !== undefined) ? this.dragStartClipFrame : (clip.timelineStartFrame || 0);
        const baseIn = (this.dragStartInFrame !== null && this.dragStartInFrame !== undefined) ? this.dragStartInFrame : (clip.inFrame || 0);
        // Com velocidade o outFrame anda junto com a cabeça (outFrame - inFrame = duração);
        // a base do arraste é a referência fixa. Fora de arraste, o valor atual.
        const emArraste = !!this.dragState;
        const baseOut = (emArraste && this.dragStartOutFrame !== null && this.dragStartOutFrame !== undefined) ? this.dragStartOutFrame : (clip.outFrame || 0);

        const partnerBaseStart = (this.dragPartnerStartClipFrame !== null && this.dragPartnerStartClipFrame !== undefined) ? this.dragPartnerStartClipFrame : (partner ? partner.timelineStartFrame || 0 : null);
        const partnerBaseIn = (this.dragPartnerStartInFrame !== null && this.dragPartnerStartInFrame !== undefined) ? this.dragPartnerStartInFrame : (partner ? partner.inFrame || 0 : null);
        const partnerBaseOut = partner
            ? ((emArraste && this.dragPartnerStartOutFrame !== null && this.dragPartnerStartOutFrame !== undefined) ? this.dragPartnerStartOutFrame : (partner.outFrame || 0))
            : null;

        // Barreira física sólida contra vizinho anterior na pista (Bloqueio Físico NLE)
        const neighbors = TIMELINE_STATE.getTrackClipNeighbors(clip.track, baseStart, ignored);
        let minDeltaFromNeighbor = neighbors.prevEnd - baseStart;
        let pNeighbors = null;
        if (partner && partnerBaseStart !== null) {
            pNeighbors = TIMELINE_STATE.getTrackClipNeighbors(partner.track, partnerBaseStart, ignored);
            const pDeltaFromNeighbor = pNeighbors.prevEnd - partnerBaseStart;
            minDeltaFromNeighbor = Math.max(minDeltaFromNeighbor, pDeltaFromNeighbor);
        }
        // Com Ctrl (ripple) o plano não anda para trás: o começo fica onde está e o que vem depois é empurrado.
        // O vizinho anterior não barra.
        if (isRipple) minDeltaFromNeighbor = -Infinity;

        // Clamping à mídia interna (inFrame não pode ser menor que 0, ou subclip_in_frame com hard boundaries)
        const clipMinIn = (clip.hard_boundaries && clip.is_subclip && clip.subclip_in_frame !== undefined)
            ? clip.subclip_in_frame : 0;
        // (folga em frames de TIMELINE: com velocidade a fonte anda delta * speed)
        let minDeltaFromMedia = -TIMELINE_STATE.folgaCabecaFrames(clip, baseIn, baseOut, clipMinIn);
        if (partner && partnerBaseIn !== null) {
            const partnerMinIn = (partner.hard_boundaries && partner.is_subclip && partner.subclip_in_frame !== undefined)
                ? partner.subclip_in_frame : 0;
            minDeltaFromMedia = Math.max(minDeltaFromMedia,
                -TIMELINE_STATE.folgaCabecaFrames(partner, partnerBaseIn, partnerBaseOut, partnerMinIn));
        }

        const minDelta = Math.max(minDeltaFromMedia, minDeltaFromNeighbor);

        // Clamping ao encolher: clipe deve ter pelo menos 1 frame de duração
        let maxDelta = (baseOut - 1) - baseIn;
        if (partner && partnerBaseIn !== null) {
            const pMaxDelta = (partnerBaseOut - 1) - partnerBaseIn;
            maxDelta = Math.min(maxDelta, pMaxDelta);
        }

        let actualDelta = Math.min(maxDelta, Math.max(minDelta, deltaFrames));

        // Esticando em ripple: não passa do que as outras pistas conseguem empurrar sem se sobrepor
        const baseEndLeft = baseStart + (baseOut - baseIn);
        if (isRipple && actualDelta < 0) {
            const cap = TIMELINE_STATE.rippleOpenCapacity(cuts, TIMELINE_STATE.getRipplePistas([clip.track, partner && partner.track]), baseEndLeft, [], { stayIds: ignored });
            if (cap < -actualDelta) actualDelta = -cap;
        }

        const targetStart = isRipple ? baseStart : Math.max(neighbors.prevEnd, baseStart + actualDelta);

        if (emArraste && this.dragStartKeyframes !== undefined) {
            clip.keyframes = this.dragStartKeyframes ? JSON.parse(JSON.stringify(this.dragStartKeyframes)) : {};
        }
        TIMELINE_STATE.aplicarCabeca(clip, baseIn, baseOut, actualDelta);
        clip.timelineStartFrame = targetStart;
        clip.timeline_start = targetStart / fps;

        if (partner && partnerBaseIn !== null && partnerBaseStart !== null) {
            const partnerMinStart = pNeighbors ? pNeighbors.prevEnd : 0;
            const partnerTargetStart = isRipple ? partnerBaseStart : Math.max(partnerMinStart, partnerBaseStart + actualDelta);
            if (emArraste && this.dragPartnerStartKeyframes !== undefined) {
                partner.keyframes = this.dragPartnerStartKeyframes ? JSON.parse(JSON.stringify(this.dragPartnerStartKeyframes)) : {};
            }
            TIMELINE_STATE.aplicarCabeca(partner, partnerBaseIn, partnerBaseOut, actualDelta);
            partner.timelineStartFrame = partnerTargetStart;
            partner.timeline_start = partnerTargetStart / fps;

            const videoCut = (TIMELINE_STATE.trackKindOf(clip.track) === "video") ? clip : partner;
            const audioCut = (TIMELINE_STATE.trackKindOf(clip.track) === "audio") ? clip : partner;
            if (videoCut && audioCut) {
                audioCut.syncOffset = (audioCut.timelineStartFrame - audioCut.inFrame) - (videoCut.timelineStartFrame - videoCut.inFrame);
            }
        } else if (clip.link_id) {
            // Trim independente com Alt (J/L Cut): parceiro permanece estático e syncOffset é recalculado
            const other = cuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
            if (other) {
                const videoCut = (TIMELINE_STATE.trackKindOf(clip.track) === "video") ? clip : other;
                const audioCut = (TIMELINE_STATE.trackKindOf(clip.track) === "audio") ? clip : other;
                if (videoCut && audioCut) {
                    audioCut.syncOffset = (audioCut.timelineStartFrame - audioCut.inFrame) - (videoCut.timelineStartFrame - videoCut.inFrame);
                }
            }
        }

        if (isRipple && actualDelta !== 0) {
            // O plano muda de tamanho, o começo dele fica. Tudo o que vinha depois do fim ANTIGO anda junto:
            // para a esquerda se encolheu (fecha o vão, com as paredes e o aviso do applyRippleShift),
            // para a direita se esticou. O plano e o par dele ficam parados e valem como parede.
            const syncTracks = TIMELINE_STATE.getRipplePistas([clip.track, partner && partner.track]);
            const durNova = clip.outFrame - clip.inFrame;
            const mudanca = (baseOut - baseIn) - durNova; // positivo: encolheu
            if (mudanca > 0) {
                const gapByTrack = { [clip.track]: mudanca };
                if (partner) gapByTrack[partner.track] = Math.max(gapByTrack[partner.track] || 0, mudanca);
                TIMELINE_STATE.applyRippleShift(cuts, syncTracks, baseEndLeft, mudanca, [], { stayIds: ignored, gapByTrack });
            } else if (mudanca < 0) {
                TIMELINE_STATE.applyRippleOpen(cuts, syncTracks, baseEndLeft, -mudanca, [], { stayIds: ignored });
            }
        }

        STATE.activeTimelineCuts = cuts;
    }

    trimClipRight(clipId, deltaFrames, isRipple = false, trimLinked = true) {
        TIMELINE_STATE.lastRippleReport = null;
        this.restaurarBaseDoTrim?.();
        const cuts = [...STATE.activeTimelineCuts];
        const clip = cuts.find(c => c.id === clipId);
        if (!clip || (TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(clip.track))) return;

        const fps = TIMELINE_STATE.fps || 24;
        const ignored = [clip.id];
        let partner = null;
        if (trimLinked && clip.link_id) {
            const rawPartner = cuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
            if (rawPartner && !(TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(rawPartner.track))) {
                partner = rawPartner;
                ignored.push(partner.id);
            }
        }

        const baseStart = (this.dragStartClipFrame !== null && this.dragStartClipFrame !== undefined) ? this.dragStartClipFrame : (clip.timelineStartFrame || 0);
        const baseOut = (this.dragStartOutFrame !== null && this.dragStartOutFrame !== undefined) ? this.dragStartOutFrame : (clip.outFrame || 0);

        const partnerBaseStart = (this.dragPartnerStartClipFrame !== null && this.dragPartnerStartClipFrame !== undefined) ? this.dragPartnerStartClipFrame : (partner ? partner.timelineStartFrame || 0 : null);
        const partnerBaseOut = (this.dragPartnerStartOutFrame !== null && this.dragPartnerStartOutFrame !== undefined) ? this.dragPartnerStartOutFrame : (partner ? partner.outFrame || 0 : null);

        // Base do inFrame: no reverso a cauda da timeline é o INÍCIO da fonte, então o
        // inFrame anda durante o arraste; as contas usam o do início do arraste.
        const emArraste = !!this.dragState;
        const baseInCauda = (emArraste && this.dragStartInFrame !== null && this.dragStartInFrame !== undefined) ? this.dragStartInFrame : (clip.inFrame || 0);
        const partnerBaseInCauda = partner
            ? ((emArraste && this.dragPartnerStartInFrame !== null && this.dragPartnerStartInFrame !== undefined) ? this.dragPartnerStartInFrame : (partner.inFrame || 0))
            : null;

        const initialEnd = baseStart + (baseOut - baseInCauda);

        // Barreira física sólida contra vizinho posterior na pista (Bloqueio Físico NLE)
        const neighbors = TIMELINE_STATE.getTrackClipNeighbors(clip.track, initialEnd, ignored);
        let maxDeltaFromNeighbor = neighbors.nextStart === Infinity ? Infinity : (neighbors.nextStart - initialEnd);
        if (partner && partnerBaseOut !== null && partnerBaseStart !== null) {
            const partnerInitialEnd = partnerBaseStart + (partnerBaseOut - partnerBaseInCauda);
            const pNeighbors = TIMELINE_STATE.getTrackClipNeighbors(partner.track, partnerInitialEnd, ignored);
            const pDeltaFromNeighbor = pNeighbors.nextStart === Infinity ? Infinity : (pNeighbors.nextStart - partnerInitialEnd);
            maxDeltaFromNeighbor = Math.min(maxDeltaFromNeighbor, pDeltaFromNeighbor);
        }
        // Com Ctrl (ripple) o vizinho seguinte não barra: ele é empurrado.
        if (isRipple) maxDeltaFromNeighbor = Infinity;

        // Clamping à duração real da mídia física (impede estender além do arquivo repetindo frames ou áudio piscando).
        // Folga em frames de TIMELINE: a 2x cada frame de timeline consome 2 da fonte.
        let maxDeltaFromMedia = TIMELINE_STATE.folgaCaudaFrames(clip, baseInCauda, baseOut);
        if (partner && partnerBaseOut !== null) {
            maxDeltaFromMedia = Math.min(maxDeltaFromMedia,
                TIMELINE_STATE.folgaCaudaFrames(partner, partnerBaseInCauda, partnerBaseOut));
        }

        const maxDelta = Math.min(maxDeltaFromNeighbor, maxDeltaFromMedia);

        // Limite inferior ao encolher: clipe deve manter pelo menos 1 frame de duração
        let minDelta = (baseInCauda + 1) - baseOut;
        if (partner && partnerBaseOut !== null) {
            const pMinDelta = (partnerBaseInCauda + 1) - partnerBaseOut;
            minDelta = Math.max(minDelta, pMinDelta);
        }

        let actualDelta = Math.max(minDelta, Math.min(maxDelta, deltaFrames));

        // Esticando em ripple: não passa do que as outras pistas conseguem empurrar sem se sobrepor
        if (isRipple && actualDelta > 0) {
            const cap = TIMELINE_STATE.rippleOpenCapacity(cuts, TIMELINE_STATE.getRipplePistas([clip.track, partner && partner.track]), initialEnd, [], { stayIds: ignored });
            if (cap < actualDelta) actualDelta = cap;
        }

        TIMELINE_STATE.aplicarCauda(clip, baseInCauda, baseOut, actualDelta);

        if (partner && partnerBaseOut !== null) {
            TIMELINE_STATE.aplicarCauda(partner, partnerBaseInCauda, partnerBaseOut, actualDelta);

            const videoCut = (TIMELINE_STATE.trackKindOf(clip.track) === "video") ? clip : partner;
            const audioCut = (TIMELINE_STATE.trackKindOf(clip.track) === "audio") ? clip : partner;
            if (videoCut && audioCut) {
                audioCut.syncOffset = (audioCut.timelineStartFrame - audioCut.inFrame) - (videoCut.timelineStartFrame - videoCut.inFrame);
            }
        } else if (clip.link_id) {
            // Trim independente com Alt (J/L Cut): parceiro permanece estático e syncOffset é recalculado
            const other = cuts.find(c => c.id !== clip.id && c.link_id === clip.link_id);
            if (other) {
                const videoCut = (TIMELINE_STATE.trackKindOf(clip.track) === "video") ? clip : other;
                const audioCut = (TIMELINE_STATE.trackKindOf(clip.track) === "audio") ? clip : other;
                if (videoCut && audioCut) {
                    audioCut.syncOffset = (audioCut.timelineStartFrame - audioCut.inFrame) - (videoCut.timelineStartFrame - videoCut.inFrame);
                }
            }
        }

        if (isRipple && actualDelta !== 0) {
            // O plano muda de tamanho, o começo dele fica. Tudo o que vinha depois do fim ANTIGO anda junto.
            const syncTracks = TIMELINE_STATE.getRipplePistas([clip.track, partner && partner.track]);
            if (actualDelta < 0) {
                const gapByTrack = { [clip.track]: -actualDelta };
                if (partner) gapByTrack[partner.track] = Math.max(gapByTrack[partner.track] || 0, -actualDelta);
                TIMELINE_STATE.applyRippleShift(cuts, syncTracks, initialEnd, -actualDelta, [], { stayIds: ignored, gapByTrack });
            } else {
                TIMELINE_STATE.applyRippleOpen(cuts, syncTracks, initialEnd, actualDelta, [], { stayIds: ignored });
            }
        }

        STATE.activeTimelineCuts = cuts;
    }

    nudgeSelection(clipId, deltaFrames, nudgeLinked = true) {
        if (!clipId) return;
        const cuts = [...STATE.activeTimelineCuts];
        const clip = cuts.find(c => c.id === clipId);
        if (!clip) return;

        const trackObj = TIMELINE_STATE.getTrack(clip.track);
        if (trackObj && trackObj.locked) return;

        TIMELINE_HISTORY.record(() => {
            this.moveClip(clipId, Math.max(0, (clip.timelineStartFrame || 0) + deltaFrames), null, false, nudgeLinked);
        });
    }

    nudgeTrim(clipId, edge, deltaFrames) {
        const cuts = [...STATE.activeTimelineCuts];
        const clip = cuts.find(c => c.id === clipId);
        if (!clip || (TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(clip.track))) return;

        // Aparar com as setas não é arraste: as bases de arraste guardadas na interação (0 desde a criação,
        // ou as do último arraste) não valem. Sem isto o aparo ia para o quadro errado.
        const chaves = ["dragStartClipFrame", "dragStartInFrame", "dragStartOutFrame", "dragPartnerStartClipFrame", "dragPartnerStartInFrame", "dragPartnerStartOutFrame"];
        const guardadas = chaves.map(k => this[k]);
        chaves.forEach(k => { this[k] = null; });
        try {
            TIMELINE_HISTORY.record(() => {
                if (edge === "left") {
                    this.trimClipLeft(clipId, deltaFrames, false);
                } else {
                    this.trimClipRight(clipId, deltaFrames, false);
                }
            });
        } finally {
            chaves.forEach((k, i) => { this[k] = guardadas[i]; });
        }
    }

    /**
     * Re-sincroniza um clipe desvinculado ou com offset em relação ao seu parceiro A/V vinculado.
     * @param {string} clipId - ID do clipe a ser ressincronizado
     * @param {"move"|"slip"} mode - "move" move o clipe na timeline para a posição síncrona; "slip" desliza o inFrame/outFrame mantendo a posição e duração na timeline.
     */
    resyncClip(clipId, mode = "move") {
        const cuts = [...STATE.activeTimelineCuts];
        const clip = cuts.find(c => c.id === clipId);
        if (!clip || !clip.link_id) return;
        if (TIMELINE_STATE.isTrackLocked && TIMELINE_STATE.isTrackLocked(clip.track)) return;

        const syncStatus = getClipSyncStatus(clip, cuts);
        if (!syncStatus || !syncStatus.partner) return;

        const partner = syncStatus.partner;
        const clipKind = TIMELINE_STATE.trackKindOf(clip.track);
        const fps = TIMELINE_STATE.fps || 24;

        TIMELINE_HISTORY.record(() => {
            if (mode === "move") {
                const targetTimelineStart = (partner.timelineStartFrame - partner.inFrame) + clip.inFrame;
                clip.timelineStartFrame = Math.max(0, targetTimelineStart);
                clip.timeline_start = clip.timelineStartFrame / fps;
                const audioCut = clipKind === "audio" ? clip : partner;
                if (audioCut) audioCut.syncOffset = 0;
            } else if (mode === "slip") {
                const duration = clip.outFrame - clip.inFrame;
                const targetIn = clip.timelineStartFrame - (partner.timelineStartFrame - partner.inFrame);
                const targetOut = targetIn + duration;
                const maxFrames = TIMELINE_STATE.getMaxMediaFrames(clip);

                if (targetIn >= 0 && (!Number.isFinite(maxFrames) || TIMELINE_STATE.fimFonteFrames(clip, targetIn, targetOut) <= maxFrames)) {
                    clip.inFrame = targetIn;
                    clip.outFrame = targetOut;
                    clip.in = targetIn / fps;
                    TIMELINE_STATE.sincronizarOutDoClipe(clip);
                    const audioCut = clipKind === "audio" ? clip : partner;
                    if (audioCut) audioCut.syncOffset = 0;
                } else {
                    const targetTimelineStart = (partner.timelineStartFrame - partner.inFrame) + clip.inFrame;
                    clip.timelineStartFrame = Math.max(0, targetTimelineStart);
                    clip.timeline_start = clip.timelineStartFrame / fps;
                    const audioCut = clipKind === "audio" ? clip : partner;
                    if (audioCut) audioCut.syncOffset = 0;
                }
            }
            STATE.activeTimelineCuts = cuts;
        });

        if (typeof window.showToast === "function") {
            window.showToast(`Clipe ${mode === "slip" ? "deslizado" : "movido"} para sincronia perfeita`, "success");
        }
        this.refreshClipInspector();
        if (this.renderer) this.renderer.requestRedraw();
    }

    /**
     * Vincula dois clipes (tipicamente vídeo e áudio) compartilhando um link_id comum.
     * @param {string} clipId1
     * @param {string} clipId2
     */
    linkClips(clipId1, clipId2) {
        if (!clipId1 || !clipId2 || clipId1 === clipId2) return;
        const cuts = [...STATE.activeTimelineCuts];
        const c1 = cuts.find(c => c.id === clipId1);
        const c2 = cuts.find(c => c.id === clipId2);
        if (!c1 || !c2) return;
        if (TIMELINE_STATE.isTrackLocked && (TIMELINE_STATE.isTrackLocked(c1.track) || TIMELINE_STATE.isTrackLocked(c2.track))) return;

        const newLinkId = `link_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        TIMELINE_HISTORY.record(() => {
            c1.link_id = newLinkId;
            c2.link_id = newLinkId;
            const videoCut = (TIMELINE_STATE.trackKindOf(c1.track) === "video") ? c1 : ((TIMELINE_STATE.trackKindOf(c2.track) === "video") ? c2 : null);
            const audioCut = (TIMELINE_STATE.trackKindOf(c1.track) === "audio") ? c1 : ((TIMELINE_STATE.trackKindOf(c2.track) === "audio") ? c2 : null);
            if (videoCut && audioCut) {
                audioCut.syncOffset = (audioCut.timelineStartFrame - audioCut.inFrame) - (videoCut.timelineStartFrame - videoCut.inFrame);
            }
            STATE.activeTimelineCuts = cuts;
        });

        if (typeof window.showToast === "function") {
            window.showToast(this.comTecla("Par Áudio/Vídeo vinculado", "edit.unlink_av"), "success");
        }
        this.refreshClipInspector();
        if (this.renderer) this.renderer.requestRedraw();
    }

    // --- POPUPS E INTERACTION IA CONTEXTUAL ---

    /**
     * Posiciona um popup `position: fixed` próximo ao cursor, sem sair da viewport.
     * Os popups vivem no <body> da janela do canvas: dentro do container da timeline
     * (overflow: hidden) eles eram cortados ao abrir acima das pistas superiores.
     */
    _placeFixedPopup(popup, clientX, clientY, offsetX = 12) {
        const win = this.canvas.ownerDocument.defaultView || window;
        popup.style.visibility = "hidden";
        popup.style.display = "flex";
        const w = popup.offsetWidth || 300;
        const h = popup.offsetHeight || 150;

        let left = clientX + offsetX;
        if (left + w > win.innerWidth - 8) left = Math.max(8, clientX - w - offsetX);

        let top = clientY - h - 12; // preferência: acima do cursor
        if (top < 8) top = Math.min(clientY + 16, win.innerHeight - h - 8);
        top = Math.max(8, Math.min(top, win.innerHeight - h - 8));

        popup.style.left = `${left}px`;
        popup.style.top = `${top}px`;
        popup.style.visibility = "visible";
    }

    showGhostActionsPopup(clientX, clientY, ghost) {
        const doc = this.canvas.ownerDocument;
        let popup = doc.querySelector("#ghost-action-popup");
        if (!popup) {
            popup = doc.createElement("div");
            popup.id = "ghost-action-popup";
            popup.style.cssText = `
                position: fixed;
                background: var(--t-surface-3, rgba(15, 23, 42, 0.95));
                border: 1px solid var(--border-glass);
                border-radius: 8px;
                padding: 10px 14px;
                display: flex;
                flex-direction: column;
                gap: 8px;
                box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.5);
                z-index: 10001;
                font-family: sans-serif;
                min-width: 220px;
                backdrop-filter: blur(8px);
            `;
            doc.body.appendChild(popup);
        }

        popup.innerHTML = `
            <div style="font-size: var(--fs-11); color: var(--accent); font-weight: bold; margin-bottom: var(--sp-2);">SUGESTÃO DE CORTE IA</div>
            <div style="font-size: var(--fs-12); color: #fff; line-height: 1.4; margin-bottom: var(--sp-6);">"${escapeHtml(ghost.reason || '')}"</div>
            <div style="display: flex; gap: var(--sp-8);">
                <button id="btn-popup-accept" class="btn-primary" style="flex: 1; height: 26px; font-size: var(--fs-11); font-weight: bold; padding: 0 var(--sp-10); display: flex; align-items: center; justify-content: center; gap: var(--sp-4); border-radius: 4px;">
                     <i class="fa-solid fa-check"></i> Aceitar (Y)
                </button>
                <button id="btn-popup-reject" class="btn-secondary" style="flex: 1; height: 26px; font-size: var(--fs-11); font-weight: bold; padding: 0 var(--sp-10); display: flex; align-items: center; justify-content: center; gap: var(--sp-4); border-radius: 4px; border-color: var(--t-line-strong, rgba(239, 68, 68, 0.3)); color: #ef4444; background: var(--t-tint-2, rgba(239, 68, 68, 0.08));">
                     <i class="fa-solid fa-xmark"></i> Rejeitar (N)
                </button>
            </div>
        `;

        this._placeFixedPopup(popup, clientX, clientY);

        // Listeners dos botões
        popup.querySelector("#btn-popup-accept").onclick = () => {
            TIMELINE_STATE.acceptGhostSuggestion(ghost.id);
            popup.style.display = "none";
        };
        popup.querySelector("#btn-popup-reject").onclick = () => {
            TIMELINE_STATE.rejectGhostSuggestion(ghost.id);
            popup.style.display = "none";
        };

        // Fecha popup se clicar fora
        const closeHandler = (event) => {
            if (!popup.contains(event.target) && event.target.id !== this.canvas.id) {
                popup.style.display = "none";
                this.canvas.ownerDocument.removeEventListener("mousedown", closeHandler);
            }
        };
        setTimeout(() => this.canvas.ownerDocument.addEventListener("mousedown", closeHandler), 10);
    }

    /**
     * Atualiza a exibição do popup flutuante de preview com o vídeo proxy correspondente.
     */
    updateHoverPreview(clientX, clientY, frame, track) {
        const doc = this.canvas.ownerDocument;
        let previewCard = doc.querySelector("#timeline-preview-card");
        if (!previewCard) {
            previewCard = doc.createElement("div");
            previewCard.id = "timeline-preview-card";
            previewCard.style.cssText = `
                position: fixed;
                width: 200px;
                height: 112px;
                background: #000;
                border: none;
                border-radius: 6px;
                overflow: hidden;
                box-shadow: 0 8px 24px rgba(0, 0, 0, 0.7);
                z-index: 3500;
                display: none;
                flex-direction: column;
                pointer-events: none;
            `;
            previewCard.innerHTML = `<video autoplay muted loop playsinline style="width: 100%; height: 100%; object-fit: cover; background: #000; display: none;"></video><img class="preview-img" style="width: 100%; height: 100%; object-fit: cover; background: #000; display: block;"><div class="preview-info" style="display: none;"></div>`;
            doc.body.appendChild(previewCard);
        }

        // Se hover preview estiver desativado globalmente ou se houver modal aberto, esconde e sai
        const isModalOpen = !!doc.querySelector(".modal-overlay.active, .modal-overlay[style*='display: flex'], .modal-overlay[style*='display: block'], dialog[open]");
        if (TIMELINE_STATE.hoverPreviewEnabled === false || isModalOpen || this.dragState || !track || (track && track.hidden)) {
            this.clearHoverTimer();
            previewCard.style.display = "none";
            const videoEl = previewCard.querySelector("video");
            if (videoEl && !videoEl.paused) { videoEl.pause(); videoEl.src = ""; }
            return;
        }

        const hit = this.findClipAt(frame, track);
        if (hit && hit.type === "clip") {
            const clip = hit.data;

            // Reporta atividade para o editor (heartbeat)
            fetch("/api/editor/heartbeat", { method: "POST" }).catch(() => {});

            // Preview de FOTO: mostra a imagem no card, oculta o vídeo, limpa o timer de vídeo
            if (clip.type === "photo") {
                this.clearHoverTimer();
                const photo = STATE.allPhotos.find(p => p.id === clip.photo_id);
                if (photo) {
                    const imgEl = previewCard.querySelector(".preview-img");
                    const videoEl = previewCard.querySelector("video");
                    const infoEl = previewCard.querySelector(".preview-info");
                    if (videoEl) { videoEl.pause(); videoEl.style.display = "none"; }
                    const src = (photo.proxy_path || photo.filepath || `/originals/${photo.filename}`).replace(/\\/g, "/");
                    if (imgEl) {
                        if (imgEl.src.indexOf(src) === -1) imgEl.src = src;
                        imgEl.style.display = "block";
                    }
                    const durS = clip.out - clip.in;
                    if (infoEl) infoEl.textContent = `${photo.filename} (${durS.toFixed(1)}s)`;
                    this._placeFixedPopup(previewCard, clientX, clientY, 15);
                    return;
                }
            }

            // Preview de VÍDEO
            const video = STATE.allVideos.find(v => String(v.id) === String(clip.video_id));
            if (video) {
                const imgEl = previewCard.querySelector(".preview-img");
                const videoEl = previewCard.querySelector("video");
                const infoEl = previewCard.querySelector(".preview-info");

                const fps = TIMELINE_STATE?.fps || 24;
                const offsetFrames = frame - clip.timelineStartFrame;
                const hoverTime = clip.in + (offsetFrames / fps);

                // Mostra a miniatura estática instantaneamente (baixa resolução inicial)
                const interval = TIMELINE_STATE.globalThumbnailsInterval || 1.0;
                const roundedTime = Math.round(hoverTime / interval) * interval;
                const thumbSrc = `/api/video/${video.id}/thumbnail-at?time=${roundedTime.toFixed(1)}&quality=low`;

                if (imgEl) {
                    imgEl.onerror = () => {
                        imgEl.onerror = null;
                        // Fallback: se a miniatura do segundo exato ainda não existe, usa a vizinha mais próxima ou a capa
                        const closest = window.timelineRenderer?.getClosestLoadedVideoThumb(video.id, roundedTime);
                        if (closest && closest.src && closest.src !== imgEl.src) {
                            imgEl.src = closest.src;
                        } else {
                            const vVersion = video._thumbVersion || video.thumb_version || video.updated_at || "";
                            imgEl.onerror = () => {
                                imgEl.onerror = null;
                                imgEl.style.display = "none";
                            };
                            imgEl.src = `/api/video/${video.id}/thumbnail?v=${vVersion}`;
                        }
                    };
                    if (imgEl.src.indexOf(thumbSrc) === -1) {
                        imgEl.src = thumbSrc;
                        // Upgrade progressivo para HQ após 180ms de repouso no mesmo frame
                        if (window._timelinePreviewHqTimer) clearTimeout(window._timelinePreviewHqTimer);
                        window._timelinePreviewHqTimer = setTimeout(() => {
                            const hqUrl = `/api/video/${video.id}/thumbnail-at?time=${roundedTime.toFixed(1)}&quality=hq`;
                            const pre = new Image();
                            pre.onload = () => {
                                if (imgEl && imgEl.style.display !== "none") {
                                    imgEl.src = hqUrl;
                                }
                            };
                            pre.src = hqUrl;
                        }, 180);
                    }
                    imgEl.style.display = "block";
                }

                const duration = clip.out - clip.in;
                if (infoEl) infoEl.textContent = `${video.filename} (${duration.toFixed(1)}s) @ ${hoverTime.toFixed(1)}s`;

                // Reposiciona o popup
                this._placeFixedPopup(previewCard, clientX, clientY, 15);

                // Gerenciamento de mouse & timer para reprodução do vídeo (3s de tolerância a tremores)
                const dist = Math.hypot(clientX - this.hoverLastX, clientY - this.hoverLastY);
                const clipChanged = this.hoverLastClipId !== clip.id;

                if (clipChanged || dist > 8) {
                    // O mouse se moveu além do limite de microvariações humanas ou mudou de clipe
                    this.clearHoverTimer();
                    this.hoverLastX = clientX;
                    this.hoverLastY = clientY;
                    this.hoverLastTime = hoverTime;
                    this.hoverLastClipId = clip.id;

                    // Oculta o vídeo e exibe a imagem
                    if (videoEl) { videoEl.pause(); videoEl.style.display = "none"; }
                    if (imgEl) imgEl.style.display = "block";

                    // Inicia o timer de 3 segundos para reprodução
                    this.hoverTimer = setTimeout(() => {
                        if (videoEl && imgEl) {
                            imgEl.style.display = "none";
                            videoEl.style.display = "block";

                            const videoSrc = video.proxy_path || video.filepath || `/originals/${video.filename}`;
                            // Começa a tocar a partir do exato ponto do hover até o fim do clipe
                            const targetSrc = `${videoSrc}#t=${hoverTime.toFixed(1)},${clip.out.toFixed(1)}`;
                            const fullTargetSrc = window.location.origin + targetSrc;

                            if (videoEl.src !== fullTargetSrc && !videoEl.src.endsWith(targetSrc)) {
                                videoEl.src = targetSrc;
                                videoEl.load();
                                videoEl.play().catch(() => {});
                            }
                        }
                    }, 3000);
                }

                return;
            }
        }

        // Se não houver clipe sob o cursor, limpa e esconde
        this.clearHoverTimer();
        previewCard.style.display = "none";
        const videoEl = previewCard.querySelector("video");
        if (videoEl && !videoEl.paused) { videoEl.pause(); videoEl.src = ""; }
    }

    clearHoverTimer() {
        if (this.hoverTimer) {
            clearTimeout(this.hoverTimer);
            this.hoverTimer = null;
        }
    }

    /**
     * Esconde o card de preview.
     */
    hideHoverPreview() {
        this.clearHoverTimer();
        const previewCard = this.canvas.ownerDocument.querySelector("#timeline-preview-card");
        if (previewCard) {
            previewCard.style.display = "none";
            const videoEl = previewCard.querySelector("video");
            if (videoEl) {
                videoEl.pause();
                videoEl.src = "";
            }
        }
    }

    /**
     * Exibe o carrossel popup de mídias alternativas como modal com backdrop desfocado.
     */
    showAlternativesPopup(clip) {
        const doc = this.canvas.ownerDocument;
        
        // Criar backdrop se não existir
        let backdrop = doc.querySelector("#timeline-alternatives-backdrop");
        if (!backdrop) {
            backdrop = doc.createElement("div");
            backdrop.id = "timeline-alternatives-backdrop";
            backdrop.style.cssText = `
                position: fixed;
                top: 0;
                left: 0;
                width: 100vw;
                height: 100vh;
                background: rgba(0, 0, 0, 0.7);
                backdrop-filter: blur(5px);
                z-index: 10000;
                display: none;
            `;
            backdrop.addEventListener("click", () => this.hideAlternativesPopup());
            doc.body.appendChild(backdrop);
        }

        // Criar popup se não existir
        let popup = doc.querySelector("#timeline-alternatives-popup");
        if (!popup) {
            popup = doc.createElement("div");
            popup.id = "timeline-alternatives-popup";
            popup.style.cssText = `
                position: fixed;
                top: 50%;
                left: 50%;
                transform: translate(-50%, -50%);
                background: var(--t-surface-3, rgba(15, 23, 42, 0.98));
                border: 1px solid var(--accent);
                border-radius: 12px;
                padding: 20px;
                display: none;
                flex-direction: column;
                gap: 15px;
                box-shadow: 0 20px 50px rgba(0, 0, 0, 0.8);
                z-index: 10001;
                font-family: sans-serif;
                width: 720px;
                max-width: 90vw;
                backdrop-filter: blur(10px);
                color: #fff;
            `;
            doc.body.appendChild(popup);
        }

        if (popup.dataset.clipId === clip.id && popup.style.display === "flex") {
            return;
        }
        popup.dataset.clipId = clip.id;

        // Renderiza lista de alternativas
        let altsHtml = "";
        const activeAlts = (clip.alternatives || []).filter(alt => alt.video_id !== clip.video_id);
        
        activeAlts.forEach((alt, idx) => {
            const video = STATE.allVideos.find(v => v.id === alt.video_id);
            if (!video) return;
            const videoSrc = video.proxy_path || video.filepath || `/originals/${video.filename}`;
            const targetSrc = `${videoSrc}#t=${alt.in_s.toFixed(1)},${alt.out_s.toFixed(1)}`;
            const safeTargetSrc = escapeHtml(targetSrc);
            
            altsHtml += `
                <div class="alt-card" style="background: rgba(255, 255, 255, 0.03); border: 1px solid var(--t-line-weak, rgba(255, 255, 255, 0.08)); border-radius: 8px; padding: var(--sp-12); display: flex; flex-direction: column; gap: var(--sp-8);">
                    <div style="position: relative; border-radius: 6px; overflow: hidden; background: #000; aspect-ratio: 16/9;">
                        <video src="${safeTargetSrc}" autoplay loop muted playsinline style="width: 100%; height: 100%; object-fit: cover;"></video>
                        <div style="position: absolute; top: 8px; left: 8px; font-size: var(--fs-10); font-weight: bold; background: rgba(0,0,0,0.6); padding: var(--sp-2) var(--sp-6); border-radius: 4px; color: #fff;">
                            Candidato #${idx + 1}
                        </div>
                    </div>
                    <div style="font-size: var(--fs-12); color: #e2e8f0; line-height: 1.4; flex-grow: 1; min-height: 36px;">
                        "${escapeHtml(alt.reason || 'Sem justificativa.')}"
                    </div>
                    <div style="font-size: var(--fs-11); color: var(--text-secondary); display: flex; justify-content: space-between; align-items: center; border-top: 1px solid var(--t-line-weak, rgba(255,255,255,0.05)); padding-top: var(--sp-8);">
                        <span>Duração Ideal: ${alt.ideal_duration_s ? alt.ideal_duration_s.toFixed(1) + 's' : 'N/A'}</span>
                        <div style="display: flex; gap: var(--sp-8);">
                            <button class="btn-alt-swap-fixed btn-icon" data-video-id="${alt.video_id}" data-in="${alt.in_s}" data-out="${alt.out_s}" title="Slot Fixo (substitui mantendo a duração atual)" style="width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; font-size: var(--fs-16); background: rgba(255,255,255,0.05); border: 1px solid var(--t-line-strong, rgba(255,255,255,0.15)); border-radius: 6px; color: #fff; cursor: pointer; outline: none; transition: all 0.2s;">
                                <i class="fa-solid fa-arrows-left-right"></i>
                            </button>
                            <button class="btn-alt-swap-ripple btn-icon" data-video-id="${alt.video_id}" data-in="${alt.in_s}" data-out="${alt.out_s}" title="Ripple (aplica duração ideal e empurra os seguintes)" style="width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; font-size: var(--fs-16); background: var(--t-tint-2, color-mix(in srgb, var(--t-accent, rgb(6, 182, 212)) 10%, transparent)); border: 1px solid var(--t-line-strong, color-mix(in srgb, var(--t-accent, rgb(6, 182, 212)) 30%, transparent)); border-radius: 6px; color: var(--accent); cursor: pointer; outline: none; transition: all 0.2s;">
                                <i class="fa-solid fa-angles-right"></i>
                            </button>
                        </div>
                    </div>
                </div>
            `;
        });

        popup.innerHTML = `
            <style>
                .btn-alt-swap-fixed:hover {
                    background: rgba(255,255,255,0.15) !important;
                    border-color: rgba(255,255,255,0.3) !important;
                }
                .btn-alt-swap-ripple:hover {
                    background: rgba(6,182,212,0.25) !important;
                    border-color: rgba(6,182,212,0.6) !important;
                }
                .btn-close-alts:hover {
                    color: #fff !important;
                }
            </style>
            <div style="font-size: var(--fs-14); color: var(--accent); font-weight: bold; display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--t-line-strong, rgba(255,255,255,0.1)); padding-bottom: var(--sp-10);">
                <span><i class="fa-solid fa-wand-magic-sparkles"></i> Opções Alternativas da IA</span>
                <span style="font-size: var(--fs-11); color: var(--text-secondary); cursor: pointer; padding: var(--sp-4);" class="btn-close-alts"><i class="fa-solid fa-xmark"></i></span>
            </div>
            <div style="font-size: var(--fs-11); color: var(--text-muted); margin-top: -5px;">
                Atalho: pressione <kbd style="background: rgba(255,255,255,0.1); padding: var(--sp-2) var(--sp-4); border-radius: 3px; font-family: monospace;">A</kbd> para fechar ou clique fora.
            </div>
            <div style="max-height: 400px; overflow-y: auto; display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: var(--sp-16); padding-right: var(--sp-4); margin-top: var(--sp-10);">
                ${altsHtml || '<div style="grid-column: 1/-1; font-size: var(--fs-12); color: var(--text-secondary); text-align: center; padding: var(--sp-20) 0;">Nenhum clipe alternativo configurado no acervo.</div>'}
            </div>
        `;

        backdrop.style.display = "block";
        popup.style.display = "flex";

        // Listeners dos botões
        popup.querySelector(".btn-close-alts").onclick = () => this.hideAlternativesPopup();

        popup.querySelectorAll(".btn-alt-swap-fixed").forEach(btn => {
            btn.onclick = () => {
                const vid = parseInt(btn.dataset.videoId);
                const inS = parseFloat(btn.dataset.in);
                const outS = parseFloat(btn.dataset.out);
                TIMELINE_STATE.replaceClipWithAlternative(clip.id, vid, inS, outS, false);
                this.hideAlternativesPopup();
            };
        });

        popup.querySelectorAll(".btn-alt-swap-ripple").forEach(btn => {
            btn.onclick = () => {
                const vid = parseInt(btn.dataset.videoId);
                const inS = parseFloat(btn.dataset.in);
                const outS = parseFloat(btn.dataset.out);
                TIMELINE_STATE.replaceClipWithAlternative(clip.id, vid, inS, outS, true);
                this.hideAlternativesPopup();
            };
        });
    }

    /**
     * Oculta o popup flutuante de alternativas.
     */
    hideAlternativesPopup() {
        const doc = this.canvas.ownerDocument;
        const popup = doc.querySelector("#timeline-alternatives-popup");
        const backdrop = doc.querySelector("#timeline-alternatives-backdrop");
        if (popup) {
            popup.style.display = "none";
            // Limpar sources e pausar para economizar recursos
            popup.querySelectorAll("video").forEach(v => {
                v.pause();
                v.src = "";
            });
        }
        if (backdrop) {
            backdrop.style.display = "none";
        }
    }
}
