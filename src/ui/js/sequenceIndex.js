// Índice de Sequência (Sequence Index — Estágio 2A)
// Painel tabular somente-leitura sobre a fachada TIMELINE_STATE:
// lista clipes, mídias offline, flash frames (<= 5 frames), transições,
// trilhas mutadas / clipes desativados, dessincronia A/V e marcadores,
// com busca/filtros combinados, salto direto ao corte e exportação CSV.
//
// Onda I (2A.2): QC mecânico (micro-gaps, through edits, frames duplicados,
// mismatch FPS/RES, FORA DO PROJETO), seleção múltipla + ações em lote numa
// única transação TIMELINE_HISTORY (1 Ctrl+Z), marcadores To-Do, revisão de
// títulos por teclado, somatório de duração e colunas configuráveis.

import { STATE } from "./state.js";
import {
    TIMELINE_STATE,
    framesToTimecode,
    getClipSyncStatus,
    resolveClipColorLabel,
    CLIP_COLOR_LABELS
} from "./timelineState.js";
import { contarAvisosPendentes, listarAvisos, marcarAvisoVisto, textoQuando } from "./avisosSequencia.js";
import { avaliarCue, metricasCue } from "./legendaAvisos.js";
import { extrairContextoVisual } from "./legendaProjecao.js";

export const FLASH_FRAME_MAX_FRAMES = 5;
export const MICRO_GAP_MAX_FRAMES = FLASH_FRAME_MAX_FRAMES;
export const SEQ_INDEX_COLUMNS_STORAGE_KEY = "capiau.sequenceIndex.columns.v1";
export const SEQ_INDEX_DEFAULT_COLUMNS = Object.freeze({
    source: true,
    notes: true,
    color: true,
    thumb: false
});

// Chaves posicionais ignoradas ao comparar dois cortes candidatos a through edit:
// tudo o mais (efeitos, cor, volume, transformações...) precisa ser idêntico.
const THROUGH_EDIT_IGNORED_KEYS = new Set([
    "id", "name", "link_id", "syncOffset",
    "timelineStartFrame", "timeline_start", "inFrame", "outFrame", "in", "out"
]);

const TRANSITION_LABELS = {
    video_cross_dissolve: "Cross Dissolve",
    cross_dissolve: "Cross Dissolve",
    video_dip_black: "Dip to Black",
    dip_to_black: "Dip to Black",
    video_dip_white: "Dip to White",
    dip_to_white: "Dip to White",
    audio_crossfade: "Crossfade Áudio",
    constant_power: "Potência Constante",
    linear_crossfade: "Crossfade Linear"
};

const TYPE_SORT_PRIORITY = {
    clip: 0,
    transition: 1,
    marker: 2,
    gap: 3
};

function parseFps(value) {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
    const str = String(value).trim();
    const frac = str.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
    if (frac) {
        const den = Number(frac[2]);
        return den > 0 ? Number(frac[1]) / den : null;
    }
    const n = parseFloat(str);
    return Number.isFinite(n) && n > 0 ? n : null;
}

function parseResolution(video) {
    if (!video) return null;
    const w = Number(video.width);
    const h = Number(video.height);
    if (w > 0 && h > 0) return { width: w, height: h };
    const m = String(video.resolution || "").match(/(\d+)\s*[x×]\s*(\d+)/i);
    if (!m) return null;
    const rw = Number(m[1]);
    const rh = Number(m[2]);
    return rw > 0 && rh > 0 ? { width: rw, height: rh } : null;
}

function formatFps(fps) {
    return Number.isInteger(fps) ? String(fps) : fps.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

/**
 * Compara mídia × sequência: FPS diferente (tolerância 0,01) ou proporção de tela
 * diferente (ex.: tomada vertical numa sequência 16:9). Resolução maior com a mesma
 * proporção (4K numa sequência HD) é fluxo normal de conformação e não acende alerta.
 */
export function detectTechnicalMismatch(video, sequence = {}) {
    const result = { fps: false, resolution: false, videoFps: null, videoWidth: null, videoHeight: null };
    if (!video) return result;
    const seqFps = parseFps(sequence.fps);
    const vFps = parseFps(video.fps);
    if (seqFps && vFps && Math.abs(seqFps - vFps) > 0.01) {
        result.fps = true;
        result.videoFps = vFps;
    }
    const res = parseResolution(video);
    const seqW = Number(sequence.width);
    const seqH = Number(sequence.height);
    if (res && seqW > 0 && seqH > 0) {
        const seqAspect = seqW / seqH;
        const vAspect = res.width / res.height;
        if (Math.abs(vAspect - seqAspect) / seqAspect > 0.01) {
            result.resolution = true;
            result.videoWidth = res.width;
            result.videoHeight = res.height;
        }
    }
    return result;
}

// Perfis log de câmera (src/color/deteccao.py PERFIS_CONHECIDOS): sem LUT técnica
// (Frente G3, ainda não aplicada) o plano aparece lavado na tela e no arquivo.
const LOG_PROFILES = new Set(["log", "slog3", "logc3", "logc4", "vlog", "nlog", "clog2", "clog3", "redlogfilm"]);
const HDR_TRANSFERS = { "arib-std-b67": "HLG", "smpte2084": "PQ" };

function parseInputTransform(raw) {
    if (!raw) return null;
    if (typeof raw === "object") return raw;
    try { const v = JSON.parse(raw); return v && typeof v === "object" ? v : { tipo: "invalido" }; }
    catch { return { tipo: "invalido" }; }
}

/**
 * Estado da cor técnica da mídia (Estágio 4A, gancho 4A-idx). Puro: só lê a
 * linha do catálogo (/api/videos já traz `cor_estado_proxy` calculado pelo
 * servidor com o mesmo src/color/transformacao.py do render).
 * Devolve null (nada a dizer) ou {kind, text, tone, action, tooltip}.
 */
export function detectColorStatus(video) {
    if (!video) return null;
    const perfil = String(video.color_profile || "").toLowerCase();
    const transfer = String(video.color_transfer || "").toLowerCase();
    const hdr = perfil === "hlg" ? "HLG" : perfil === "pq" ? "PQ" : (HDR_TRANSFERS[transfer] || null);
    const pedido = parseInputTransform(video.input_transform);
    if (hdr) {
        const estado = String(video.cor_estado_proxy || "");
        if (pedido && pedido.tipo === "nenhum") {
            const extra = estado === "desatualizado"
                ? " A prévia ainda mostra o proxy convertido anteriormente até ser refeito."
                : "";
            return { kind: "cor", text: "HDR SEM CONVERSÃO", tone: "amber", action: "cor-hdr-ligar",
                     tooltip: `Mídia ${hdr} com a conversão para SDR desligada: a tela e o arquivo mostram o HDR cru (lavado ou estourado).${extra}` };
        }
        if (estado === "cru" || estado === "desatualizado") {
            return { kind: "cor", text: "HDR→SDR · PROXY ANTIGO", tone: "amber", action: "cor-regenerar",
                     tooltip: `Mídia ${hdr}: o arquivo final já sai convertido, mas a prévia ainda usa um proxy feito antes da conversão. Refaça o proxy para a tela bater com o arquivo.` };
        }
        return { kind: "cor", text: "HDR→SDR", tone: "info", action: "cor-hdr-desligar",
                 tooltip: `Mídia ${hdr} convertida para SDR Rec.709 na prévia e no arquivo final.` };
    }
    if (LOG_PROFILES.has(perfil) && !(pedido && pedido.tipo === "lut")) {
        return { kind: "cor", text: "LOG SEM COR", tone: "amber", action: null,
                 tooltip: "Gravação em perfil log sem LUT técnica: aparece lavada na tela e no arquivo final." };
    }
    return null;
}

/**
 * Diagnóstico de legenda (Estágio 4B, gancho 4B-idx): avalia CPS, quebras 42×2,
 * pisca perto de corte, posição topo/GC, CC/som e status de revisão (ESCUTAR/CONFIRMAR/REVISADO).
 */
export function detectSubtitleStatus(cut, nextSubtitleCut = null, fps = 24, contexto = {}) {
    if (!cut || cut.type !== "text" || !cut.legenda) return null;
    const leg = cut.legenda;
    const safeFps = Number.isFinite(Number(fps)) && Number(fps) > 0 ? Number(fps) : 24;
    const ini = Number.isFinite(cut.timelineStartFrame) ? cut.timelineStartFrame / safeFps : Number(cut.timeline_start || 0);
    const dur = (Number.isFinite(cut.outFrame) && Number.isFinite(cut.inFrame) && cut.outFrame > cut.inFrame)
        ? (cut.outFrame - cut.inFrame) / safeFps
        : Math.max(0, Number(cut.out || 0) - Number(cut.in || 0));
    const cue = {
        ini,
        fim: ini + dur,
        texto: cut.text || "",
        falante_tag: leg.falante_tag || "",
        nomes_suspeitos: Array.isArray(leg.nomes_suspeitos) ? leg.nomes_suspeitos : [],
    };
    let proxCue = null;
    if (nextSubtitleCut && nextSubtitleCut.track === cut.track) {
        const pIni = Number.isFinite(nextSubtitleCut.timelineStartFrame)
            ? nextSubtitleCut.timelineStartFrame / safeFps
            : Number(nextSubtitleCut.timeline_start || 0);
        proxCue = { ini: pIni };
    }
    // modo vai junto: no karaokê os blocos são colados de propósito (ver avaliarCue).
    const regras = { ...(leg.regras || {}), modo: leg.modo || "classica", fps: safeFps };
    // contexto.cortesVideo: sem ele o selo "PISCA CORTE" nunca aparecia no índice.
    const avisos = avaliarCue(cue, proxCue, regras, contexto || {});
    const m = metricasCue(cue);
    const rev = leg.revisao || {};
    const statusRev = rev.status === "revisado" ? "revisado" : "pendente";
    const tagRev = String(rev.tag || "").toUpperCase();
    const badges = [];

    // Karaokê acompanha a fala palavra a palavra: ritmo de leitura não se aplica.
    if (regras.modo !== "dinamica" && m.cps > (regras.cps || 17) + 0.5) {
        badges.push({ kind: "subtitle", text: `CPS ${m.cps.toFixed(1)}`, tone: m.cps > 20 ? "rose" : "amber" });
    }
    if (avisos.some(a => a.codigo === "CPL" || a.codigo === "LINHAS")) {
        badges.push({ kind: "subtitle", text: `>${regras.cpl || 42}×${regras.linhas || 2}`, tone: "rose" });
    }
    if (avisos.some(a => a.codigo === "PISCA_CORTE")) {
        badges.push({ kind: "subtitle", text: "PISCA CORTE", tone: "amber" });
    }
    if (avisos.some(a => a.codigo === "NOME_SUSPEITO")) {
        badges.push({ kind: "subtitle", text: "NOME SUSPEITO", tone: "amber", tooltip: avisos.find(a => a.codigo === "NOME_SUSPEITO")?.mensagem || "Possível erro de nome próprio na legenda" });
    }
    if (leg.posicao === "topo") badges.push({ kind: "subtitle", text: "TOPO/GC", tone: "info" });
    if (leg.tipo === "som") badges.push({ kind: "subtitle", text: "CC/SOM", tone: "info" });
    if (leg.orfa) badges.push({ kind: "subtitle", text: "ÓRFÃ", tone: "rose" });

    if (statusRev === "revisado") {
        badges.push({ kind: "subtitle", text: "REVISADO", tone: "info", action: "subtitle-review-toggle", tooltip: "Clique para voltar para pendente (Ctrl+Z desfaz)" });
    } else if (tagRev === "ESCUTAR") {
        badges.push({ kind: "subtitle", text: "ESCUTAR", tone: "rose", action: "subtitle-review-toggle", tooltip: "Clique para marcar como revisado (Ctrl+Z desfaz)" });
    } else if (tagRev === "CONFIRMAR") {
        badges.push({ kind: "subtitle", text: "CONFIRMAR", tone: "amber", action: "subtitle-review-toggle", tooltip: "Clique para marcar como revisado (Ctrl+Z desfaz)" });
    }

    const temAlerta = avisos.length > 0 || Boolean(leg.orfa) || (statusRev !== "revisado" && (tagRev === "ESCUTAR" || tagRev === "CONFIRMAR"));
    return {
        isSubtitle: true,
        statusRev,
        tagRev,
        cps: m.cps,
        avisos,
        badges,
        hasAlert: temAlerta,
        nota: rev.nota || avisos.map(a => a.mensagem).join(" · "),
    };
}

/**
 * Alterna o status de revisão (`revisado` / `pendente`) de um clipe de legenda numa transação de Undo.
 */
export function markSubtitleReviewed(cutId, status = "revisado") {
    const idStr = String(cutId);
    const getCuts = () => (typeof TIMELINE_STATE._getCuts === "function"
        ? (TIMELINE_STATE._getCuts() || [])
        : (Array.isArray(STATE.activeTimelineCuts) ? STATE.activeTimelineCuts : []));
    const cuts = getCuts();
    const target = cuts.find(c => String(c?.id) === idStr && c?.legenda);
    if (!target) return false;
    const nextStatus = status === "pendente" ? "pendente" : "revisado";
    const curStatus = target.legenda?.revisao?.status === "revisado" ? "revisado" : "pendente";
    if (curStatus === nextStatus) return true;
    const apply = () => {
        const atual = getCuts();
        const updated = atual.map(c => {
            if (String(c?.id) !== idStr || !c?.legenda) return c;
            return {
                ...c,
                legenda: {
                    ...c.legenda,
                    revisao: { ...(c.legenda.revisao || {}), status: nextStatus },
                },
            };
        });
        if (typeof TIMELINE_STATE._setCuts === "function") {
            TIMELINE_STATE._setCuts(updated);
        } else {
            STATE.activeTimelineCuts = updated;
        }
    };
    if (TIMELINE_STATE.history && typeof TIMELINE_STATE.history.record === "function") {
        TIMELINE_STATE.history.record(apply);
    } else {
        apply();
    }
    return true;
}

function formatShortSeconds(sec) {
    const total = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = String(m).padStart(2, "0");
    const ss = String(s).padStart(2, "0");
    return h > 0 ? `${String(h).padStart(2, "0")}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Fala sobreposta (Estágio 4C, gancho 4C-idx): cruza a janela de fonte do clipe
 * com ``video.overlapping_speech`` (proveniente de ``dialogue_utterance.is_overlapping = 1``).
 */
export function detectOverlappingSpeech(cut, video, fps = 24) {
    if (!cut || !video || !Array.isArray(video.overlapping_speech) || !video.overlapping_speech.length) {
        return null;
    }
    if (
        cut.is_freeze === true ||
        cut.type === "text" ||
        cut.type === "photo" ||
        cut.kind === "adjustment" ||
        cut.kind === "color_matte"
    ) {
        return null;
    }
    const safeFps = Number.isFinite(Number(fps)) && Number(fps) > 0 ? Number(fps) : 24;
    const hasIn = cut.in !== undefined && cut.in !== null && cut.in !== "" && Number.isFinite(Number(cut.in));
    const hasOut = cut.out !== undefined && cut.out !== null && cut.out !== "" && Number.isFinite(Number(cut.out));
    const hasInFrame = cut.inFrame !== undefined && cut.inFrame !== null && Number.isFinite(Number(cut.inFrame));
    const hasOutFrame = cut.outFrame !== undefined && cut.outFrame !== null && Number.isFinite(Number(cut.outFrame));

    const srcInS = hasIn
        ? Number(cut.in)
        : (hasInFrame ? Number(cut.inFrame) / safeFps : NaN);

    let srcOutS = NaN;
    if (hasOut) {
        srcOutS = Number(cut.out);
    } else if (
        cut.source_duration_frames !== undefined &&
        cut.source_duration_frames !== null &&
        Number.isFinite(Number(cut.source_duration_frames)) &&
        Number.isFinite(srcInS)
    ) {
        srcOutS = srcInS + Number(cut.source_duration_frames) / safeFps;
    } else if (hasOutFrame && Number.isFinite(srcInS)) {
        const inF = hasInFrame ? Number(cut.inFrame) : srcInS * safeFps;
        const rawSpd = Number(cut.speed);
        const spd = (Number.isFinite(rawSpd) && rawSpd !== 0) ? Math.abs(rawSpd) : 1.0;
        srcOutS = srcInS + ((Number(cut.outFrame) - inF) * spd) / safeFps;
    }

    if (!Number.isFinite(srcInS) || !Number.isFinite(srcOutS) || srcOutS <= srcInS) {
        return null;
    }
    const projected = [];
    for (const seg of video.overlapping_speech) {
        if (!seg) continue;
        const s0 = Number(seg.start_s);
        const s1 = Number(seg.end_s);
        if (!Number.isFinite(s0) || !Number.isFinite(s1) || s1 <= s0) continue;
        const start = Math.max(srcInS, s0);
        const end = Math.min(srcOutS, s1);
        if (end - start >= 0.05) {
            projected.push({ start, end });
        }
    }
    if (!projected.length) return null;
    projected.sort((a, b) => a.start - b.start || a.end - b.end);
    const merged = [];
    for (const seg of projected) {
        const prev = merged[merged.length - 1];
        if (prev && seg.start <= prev.end + 0.05) {
            prev.end = Math.max(prev.end, seg.end);
        } else {
            merged.push({ start: seg.start, end: seg.end });
        }
    }
    const count = merged.length;
    const rangesText = merged.slice(0, 3)
        .map(m => `${formatShortSeconds(m.start)}–${formatShortSeconds(m.end)}`)
        .join(", ") + (count > 3 ? "…" : "");
    return {
        kind: "overlap",
        text: "FALA SOBREPOSTA",
        tone: "amber",
        count,
        ranges: merged,
        tooltip: `${count} ${count === 1 ? "trecho com vozes sobrepostas" : "trechos com vozes sobrepostas"} dentro deste corte (${rangesText}).`
    };
}

function cutSignatureForThroughEdit(cut) {
    const keys = Object.keys(cut || {})
        .filter(k => !THROUGH_EDIT_IGNORED_KEYS.has(k) && !k.startsWith("_"))
        .sort();
    const obj = {};
    for (const k of keys) {
        const v = cut[k];
        obj[k] = v === undefined ? null : v;
    }
    return JSON.stringify(obj);
}

function cutFrames(cut, fps) {
    const inFrame = cut.inFrame !== undefined && cut.inFrame !== null
        ? Math.round(Number(cut.inFrame) || 0)
        : Math.round((Number(cut.in) || 0) * fps);
    const outFrame = cut.outFrame !== undefined && cut.outFrame !== null
        ? Math.round(Number(cut.outFrame) || 0)
        : Math.round((Number(cut.out) || 0) * fps);
    const start = cut.timelineStartFrame !== undefined && cut.timelineStartFrame !== null
        ? Math.max(0, Math.round(Number(cut.timelineStartFrame) || 0))
        : Math.max(0, Math.round((Number(cut.timeline_start) || 0) * fps));
    return { inFrame, outFrame, start, end: start + Math.max(0, outFrame - inFrame) };
}

/**
 * Through edit ("corte inútil"): dois clipes contíguos na mesma pista, mesma mídia,
 * continuidade exata de fonte (a.outFrame === b.inFrame), sem transição no ponto e
 * com todos os demais atributos idênticos. Unir não altera nenhum quadro exibido.
 */
export function isThroughEditPair(a, b, transitions = [], fps = 24) {
    if (!a || !b || a.id === b.id) return false;
    if ((a.track || "V1") !== (b.track || "V1")) return false;
    if (a.type === "text" || a.type === "photo" || a.kind === "adjustment" || a.kind === "color_matte") return false;
    if (a.video_id === null || a.video_id === undefined || a.video_id === "") return false;
    if (String(a.video_id) !== String(b.video_id)) return false;
    if (a.reverse || b.reverse || a.is_freeze || b.is_freeze) return false;
    const fa = cutFrames(a, fps);
    const fb = cutFrames(b, fps);
    if (fa.end !== fb.start) return false;
    if (fa.outFrame !== fb.inFrame) return false;
    const trackId = a.track || "V1";
    const hasTransition = (transitions || []).some(t => t && (
        (String(t.clipAId) === String(a.id) && String(t.clipBId) === String(b.id)) ||
        ((t.track || "V1") === trackId && Math.round(Number(t.cutFrame)) === fa.end)
    ));
    if (hasTransition) return false;
    return cutSignatureForThroughEdit(a) === cutSignatureForThroughEdit(b);
}

/**
 * Detector puro de through edits sobre a lista de cortes.
 * Retorna [{ aId, bId, trackId, cutFrame }].
 */
export function findThroughEdits(cuts = [], transitions = [], fps = 24) {
    const byTrack = new Map();
    for (const c of cuts || []) {
        if (!c) continue;
        const tid = c.track || "V1";
        if (!byTrack.has(tid)) byTrack.set(tid, []);
        byTrack.get(tid).push(c);
    }
    const pairs = [];
    for (const [trackId, list] of byTrack) {
        const sorted = [...list].sort((x, y) => cutFrames(x, fps).start - cutFrames(y, fps).start);
        for (let i = 0; i + 1 < sorted.length; i++) {
            const a = sorted[i];
            const b = sorted[i + 1];
            if (isThroughEditPair(a, b, transitions, fps)) {
                pairs.push({ aId: String(a.id), bId: String(b.id), trackId, cutFrame: cutFrames(a, fps).end });
            }
        }
    }
    return pairs;
}

/**
 * Detector puro de micro-gaps (0 < gap <= MICRO_GAP_MAX_FRAMES) por pista.
 * Vizinho de legenda não conta: o respiro entre legendas é proposital (`gap_quadros`)
 * e fechá-lo em ripple tiraria o texto do sincronismo com a fala.
 * Retorna [{ trackId, startFrame, endFrame, durationFrames, prevClipId, nextClipId }].
 */
export function findMicroGaps(cuts = [], fps = 24, maxFrames = MICRO_GAP_MAX_FRAMES) {
    const byTrack = new Map();
    for (const c of cuts || []) {
        if (!c) continue;
        const tid = c.track || "V1";
        if (!byTrack.has(tid)) byTrack.set(tid, []);
        byTrack.get(tid).push(c);
    }
    const gaps = [];
    for (const [trackId, list] of byTrack) {
        const sorted = [...list].sort((x, y) => cutFrames(x, fps).start - cutFrames(y, fps).start);
        let cursor = null;
        let prevId = null;
        let prevLegenda = false;
        for (const c of sorted) {
            const f = cutFrames(c, fps);
            const ehLegenda = c.type === "text" && Boolean(c.legenda);
            if (cursor !== null && !prevLegenda && !ehLegenda) {
                const gap = f.start - cursor;
                if (gap > 0 && gap <= maxFrames) {
                    gaps.push({
                        trackId,
                        startFrame: cursor,
                        endFrame: f.start,
                        durationFrames: gap,
                        prevClipId: prevId,
                        nextClipId: String(c.id)
                    });
                }
            }
            if (cursor === null || f.end >= cursor) {
                cursor = f.end;
                prevId = String(c.id);
                prevLegenda = ehLegenda;
            }
        }
    }
    return gaps;
}

/**
 * Detector puro de frames duplicados: duas ou mais ocorrências VISUAIS da mesma mídia
 * cujos intervalos de fonte [in, out) se sobrepõem. Áudio vinculado (link_id V+A) não
 * conta como repetição — só o plano de imagem.
 * Retorna Map<clipId, [{ clipId, timelineInFrame, overlapFrames }]> com as outras ocorrências.
 */
export function findDuplicateFrames(cuts = [], fps = 24, trackKindOf = null) {
    const visual = [];
    for (const c of cuts || []) {
        if (!c) continue;
        if (c.type === "audio" || c.type === "text" || c.type === "photo") continue;
        if (c.kind === "adjustment" || c.kind === "color_matte") continue;
        const kind = typeof trackKindOf === "function" ? trackKindOf(c.track) : resolveKindFallback(c.track, c.type);
        if (kind !== "video") continue;
        if (c.video_id === null || c.video_id === undefined || c.video_id === "") continue;
        visual.push({ cut: c, f: cutFrames(c, fps) });
    }
    const byVideo = new Map();
    for (const item of visual) {
        const key = String(item.cut.video_id);
        if (!byVideo.has(key)) byVideo.set(key, []);
        byVideo.get(key).push(item);
    }
    const result = new Map();
    for (const list of byVideo.values()) {
        if (list.length < 2) continue;
        for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) {
                const a = list[i];
                const b = list[j];
                const overlap = Math.min(a.f.outFrame, b.f.outFrame) - Math.max(a.f.inFrame, b.f.inFrame);
                if (overlap <= 0) continue;
                const aId = String(a.cut.id);
                const bId = String(b.cut.id);
                if (!result.has(aId)) result.set(aId, []);
                if (!result.has(bId)) result.set(bId, []);
                result.get(aId).push({ clipId: bId, timelineInFrame: b.f.start, overlapFrames: overlap });
                result.get(bId).push({ clipId: aId, timelineInFrame: a.f.start, overlapFrames: overlap });
            }
        }
    }
    return result;
}

function normalizeText(value) {
    return String(value ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim();
}

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function csvEscape(value) {
    const str = value === null || value === undefined ? "" : String(value);
    if (/[",\r\n]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

function sanitizeFilenameSlug(name) {
    const clean = normalizeText(name || "sequencia")
        .replace(/[^a-z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "");
    return clean || "sequencia";
}

function resolveKindFallback(trackId, cutType = null) {
    const idUpper = String(trackId || "").toUpperCase();
    if (cutType === "audio" || idUpper.startsWith("A")) return "audio";
    if (cutType === "text" || idUpper.startsWith("T")) return "text";
    if (idUpper === "AI") return "ai";
    return "video";
}

function formatTransitionLabel(tr) {
    if (!tr) return "Transição";
    if (tr.name) return String(tr.name);
    const key = String(tr.type || "").toLowerCase();
    return TRANSITION_LABELS[key] || (tr.type ? String(tr.type) : "Transição");
}

/**
 * Determina se um clipe aponta para uma mídia ausente/offline.
 * Clipes sintéticos (texto, camada de ajuste, cor sólida) nunca são offline.
 */
export function isCutOffline(cut, mediaCatalog = STATE) {
    if (!cut || typeof cut !== "object") return false;
    if (cut.type === "text" || cut.kind === "adjustment" || cut.kind === "color_matte") {
        return false;
    }
    if (
        cut.offline === true ||
        cut.is_offline === true ||
        cut.source_available === false ||
        cut.media_missing === true
    ) {
        return true;
    }

    if (cut.type === "photo") {
        if (cut.photo_id === null || cut.photo_id === undefined || cut.photo_id === "") {
            return true;
        }
        const photos = Array.isArray(mediaCatalog?.allPhotos) ? mediaCatalog.allPhotos : [];
        if (photos.length > 0) {
            const photo = photos.find(p => p && String(p.id) === String(cut.photo_id));
            if (!photo) return true;
            if (photo.offline === true || photo.source_available === false || photo.missing === true) {
                return true;
            }
        }
        return false;
    }

    const hasVideoId = cut.video_id !== null && cut.video_id !== undefined && cut.video_id !== "";
    const hasParentId = cut.parent_video_id !== null && cut.parent_video_id !== undefined && cut.parent_video_id !== "";
    if (!hasVideoId && !hasParentId) {
        return true;
    }

    const videos = Array.isArray(mediaCatalog?.allVideos) ? mediaCatalog.allVideos : [];
    if (videos.length > 0) {
        const video = (hasVideoId ? videos.find(v => v && String(v.id) === String(cut.video_id)) : null)
            || (hasParentId ? videos.find(v => v && String(v.id) === String(cut.parent_video_id)) : null);
        if (!video) return true;
        if (
            video.offline === true ||
            video.source_available === false ||
            video.missing === true ||
            video.proxy_status === "missing"
        ) {
            return true;
        }
    }

    return false;
}

/**
 * Constrói as linhas normalizadas do Índice de Sequência a partir de TIMELINE_STATE (somente leitura).
 */
export function buildSequenceIndexRows(timelineState = TIMELINE_STATE, mediaCatalog = STATE) {
    if (!timelineState) return [];

    const fps = Number(timelineState.fps) > 0 ? Number(timelineState.fps) : 24;
    const tracks = Array.isArray(timelineState.tracks) ? timelineState.tracks : [];
    const cuts = Array.isArray(timelineState.cuts)
        ? timelineState.cuts
        : (Array.isArray(mediaCatalog?.activeTimelineCuts) ? mediaCatalog.activeTimelineCuts : []);
    const transitions = Array.isArray(timelineState.transitions) ? timelineState.transitions : [];
    const markers = typeof timelineState.getMarkersSorted === "function"
        ? timelineState.getMarkersSorted()
        : (Array.isArray(timelineState.markers) ? [...timelineState.markers] : []);

    const trackMap = new Map();
    const trackOrderMap = new Map();
    tracks.forEach((tr, idx) => {
        if (!tr || !tr.id) return;
        trackMap.set(tr.id, tr);
        trackOrderMap.set(tr.id, idx);
    });

    const resolveTrackKind = (trackId, cutType = null) => {
        const t = trackMap.get(trackId);
        if (t && t.kind) return t.kind;
        if (typeof timelineState.trackKindOf === "function") {
            return timelineState.trackKindOf(trackId);
        }
        return resolveKindFallback(trackId, cutType);
    };

    const syncSeqAdapter = typeof timelineState.trackKindOf === "function"
        ? timelineState
        : {
            tracks,
            cuts,
            trackKindOf: (tid) => resolveTrackKind(tid)
        };

    const videos = Array.isArray(mediaCatalog?.allVideos) ? mediaCatalog.allVideos : [];
    const photos = Array.isArray(mediaCatalog?.allPhotos) ? mediaCatalog.allPhotos : [];
    const videoById = new Map();
    videos.forEach(v => {
        if (v && v.id !== undefined && v.id !== null) videoById.set(String(v.id), v);
    });
    const photoById = new Map();
    photos.forEach(p => {
        if (p && p.id !== undefined && p.id !== null) photoById.set(String(p.id), p);
    });

    const cutById = new Map();
    const cutNameById = new Map();
    const subsByTrack = new Map();
    for (const c of cuts) {
        if (c && c.type === "text" && c.legenda) {
            const tid = c.track || "V1";
            if (!subsByTrack.has(tid)) subsByTrack.set(tid, []);
            subsByTrack.get(tid).push(c);
        }
    }
    const nextSubtitleByCut = new Map();
    const inicioS = (c) => (Number.isFinite(c.timelineStartFrame)
        ? c.timelineStartFrame / fps
        : Number(c.timeline_start || 0));
    for (const list of subsByTrack.values()) {
        // A "próxima" legenda é a próxima NO TEMPO, não no array (que segue a ordem de criação).
        list.sort((a, b) => inicioS(a) - inicioS(b));
        for (let i = 0; i + 1 < list.length; i++) {
            nextSubtitleByCut.set(list[i], list[i + 1]);
        }
    }
    // Cortes de vídeo para o aviso PISCA_CORTE: calculados uma vez e só se houver legenda.
    let _ctxLeg = null;
    const contextoLegendas = () => {
        if (!_ctxLeg) {
            _ctxLeg = extrairContextoVisual(
                { fps, tracks, cuts, muteHiddenTracksPlayback: timelineState.muteHiddenTracksPlayback },
            );
        }
        return _ctxLeg;
    };
    const rows = [];

    // 1. Clipes
    for (const cut of cuts) {
        if (!cut) continue;

        const inFrame = cut.inFrame !== undefined && cut.inFrame !== null
            ? Math.round(Number(cut.inFrame) || 0)
            : Math.round((Number(cut.in) || 0) * fps);
        const outFrame = cut.outFrame !== undefined && cut.outFrame !== null
            ? Math.round(Number(cut.outFrame) || 0)
            : Math.round((Number(cut.out) || 0) * fps);
        const durationFrames = Math.max(0, outFrame - inFrame);

        const timelineInFrame = cut.timelineStartFrame !== undefined && cut.timelineStartFrame !== null
            ? Math.max(0, Math.round(Number(cut.timelineStartFrame) || 0))
            : Math.max(0, Math.round((Number(cut.timeline_start) || 0) * fps));
        const timelineOutFrame = timelineInFrame + durationFrames;

        const trackId = cut.track || "V1";
        const trackObj = trackMap.get(trackId) || null;
        const trackName = trackObj?.name || trackId;
        const trackKind = resolveTrackKind(trackId, cut.type);

        let mediaKind = "video";
        if (cut.kind === "adjustment") mediaKind = "adjustment";
        else if (cut.kind === "color_matte") mediaKind = "color_matte";
        else if (cut.type === "text" || trackKind === "text") mediaKind = "text";
        else if (cut.type === "photo") mediaKind = "photo";
        else if (trackKind === "audio" || cut.type === "audio") mediaKind = "audio";

        const video = (mediaKind === "video" || mediaKind === "audio")
            ? (videoById.get(String(cut.video_id)) || (cut.parent_video_id ? videoById.get(String(cut.parent_video_id)) : null))
            : null;
        const photo = mediaKind === "photo" ? photoById.get(String(cut.photo_id)) : null;

        let name;
        if (mediaKind === "text") {
            name = cut.text || cut.name || "Texto";
        } else if (mediaKind === "adjustment") {
            name = cut.name || "Camada de Ajuste";
        } else if (mediaKind === "color_matte") {
            name = cut.name || cut.color_name || "Cor Sólida";
        } else if (mediaKind === "photo") {
            name = cut.name || photo?.title || photo?.filename || (cut.photo_id != null ? `Foto ${cut.photo_id}` : "Foto");
        } else {
            name = cut.name || video?.title || video?.filename || (cut.video_id != null ? `Vídeo ${cut.video_id}` : "Clipe");
        }

        const isSyntheticOrStill = mediaKind === "text" || mediaKind === "adjustment" || mediaKind === "color_matte" || mediaKind === "photo";
        let sourceInFrame = null;
        let sourceOutFrame = null;
        let sourceInTc = "—";
        let sourceOutTc = "—";
        if (!isSyntheticOrStill) {
            sourceInFrame = typeof cut.in === "number" && Number.isFinite(cut.in) ? Math.round(cut.in * fps) : inFrame;
            sourceOutFrame = typeof cut.out === "number" && Number.isFinite(cut.out) ? Math.round(cut.out * fps) : outFrame;
            sourceInTc = framesToTimecode(sourceInFrame, fps);
            sourceOutTc = framesToTimecode(sourceOutFrame, fps);
        }

        const colorLabel = resolveClipColorLabel(cut.colorLabel ?? cut.color_label);
        const colorHex = colorLabel ? colorLabel.hex : (mediaKind === "color_matte" && cut.color ? cut.color : null);

        const speed = typeof cut.speed === "number" && Number.isFinite(cut.speed) ? cut.speed : 1.0;
        const reverse = Boolean(cut.reverse);
        const isFreeze = Boolean(cut.is_freeze);

        const offline = isCutOffline(cut, mediaCatalog);
        const flashFrame = durationFrames >= 1 && durationFrames <= FLASH_FRAME_MAX_FRAMES;
        const mutedTrack = Boolean(trackObj && (trackObj.muted || trackObj.hidden));
        const disabledClip = cut.disabled === true;
        const mutedOrDisabled = mutedTrack || disabledClip;
        const syncInfo = getClipSyncStatus(cut, cuts, syncSeqAdapter);
        const outOfSync = Boolean(syncInfo && syncInfo.offset !== 0);
        const syncOffsetFrames = syncInfo ? syncInfo.offset : 0;
        const syncText = syncInfo ? syncInfo.text : "";
        const foraDoProjeto = Boolean(video && Number(video.fora_do_projeto || 0));
        const mismatch = mediaKind === "video" && !offline
            ? detectTechnicalMismatch(video, { fps, width: timelineState.width, height: timelineState.height })
            : { fps: false, resolution: false };
        const technicalMismatch = Boolean(mismatch.fps || mismatch.resolution);
        const colorStatus = mediaKind === "video" && !offline ? detectColorStatus(video) : null;
        const colorAlert = Boolean(colorStatus && colorStatus.tone === "amber");
        const overlapStatus = (mediaKind === "video" || mediaKind === "audio") && !offline
            ? detectOverlappingSpeech(cut, video, fps)
            : null;
        const overlappingSpeech = Boolean(overlapStatus);
        const nextSubCut = cut.legenda ? (nextSubtitleByCut.get(cut) || null) : null;
        const subtitleStatus = cut.legenda ? detectSubtitleStatus(cut, nextSubCut, fps, contextoLegendas()) : null;
        const isSubtitle = Boolean(subtitleStatus);
        const subtitleAlert = Boolean(subtitleStatus && subtitleStatus.hasAlert);
        const hasAlert = offline || flashFrame || mutedOrDisabled || outOfSync || foraDoProjeto || technicalMismatch || colorAlert || overlappingSpeech || subtitleAlert;

        const badges = [];
        if (offline) badges.push({ kind: "offline", text: "OFFLINE", tone: "rose" });
        if (foraDoProjeto) badges.push({ kind: "fora", text: "FORA DO PROJETO", tone: "rose" });
        if (mismatch.fps) badges.push({ kind: "mismatch", text: `FPS ${formatFps(mismatch.videoFps)}`, tone: "amber" });
        if (mismatch.resolution) badges.push({ kind: "mismatch", text: `RES ${mismatch.videoWidth}×${mismatch.videoHeight}`, tone: "amber" });
        if (colorStatus) badges.push({ kind: colorStatus.kind, text: colorStatus.text, tone: colorStatus.tone, tooltip: colorStatus.tooltip });
        if (overlapStatus) badges.push({ kind: overlapStatus.kind, text: overlapStatus.text, tone: overlapStatus.tone, tooltip: overlapStatus.tooltip });
        if (subtitleStatus) {
            for (const sb of subtitleStatus.badges) badges.push(sb);
        }
        if (flashFrame) badges.push({ kind: "flash", text: `FLASH ${durationFrames}f`, tone: "amber" });
        if (mutedTrack) badges.push({ kind: "muted", text: trackObj?.hidden ? "OCULTA" : "MUTADO", tone: "amber" });
        if (disabledClip) badges.push({ kind: "disabled", text: "DESAT.", tone: "amber" });
        if (outOfSync) badges.push({ kind: "sync", text: `SYNC ${syncText}f`, tone: "rose" });
        if (isFreeze) badges.push({ kind: "freeze", text: "FREEZE", tone: "info" });
        if (Math.abs(speed - 1.0) > 0.001) badges.push({ kind: "speed", text: `${Math.round(speed * 100)}%`, tone: "info" });
        if (reverse) badges.push({ kind: "reverse", text: "REV", tone: "info" });

        const noteParts = [];
        if (mediaKind === "text" && cut.subtext) noteParts.push(String(cut.subtext));
        if (isFreeze) noteParts.push("Quadro congelado");
        if (Math.abs(speed - 1.0) > 0.001) noteParts.push(`Velocidade ${Math.round(speed * 100)}%`);
        if (reverse) noteParts.push("Reverso");
        if (outOfSync) noteParts.push(`Dessincronia A/V (${syncText}f)`);
        if (mismatch.fps) noteParts.push(`Mídia a ${formatFps(mismatch.videoFps)} fps numa sequência a ${formatFps(fps)} fps`);
        if (mismatch.resolution) noteParts.push(`Proporção ${mismatch.videoWidth}×${mismatch.videoHeight} difere da sequência`);
        if (overlapStatus) noteParts.push(overlapStatus.tooltip);
        if (subtitleStatus && subtitleStatus.nota) noteParts.push(subtitleStatus.nota);

        const cutIdStr = String(cut.id);
        cutById.set(cutIdStr, cut);
        cutNameById.set(cutIdStr, name);

        rows.push({
            index: 0,
            id: `clip:${cutIdStr}`,
            targetId: cutIdStr,
            entryType: "clip",
            typeLabel: "Clipe",
            trackId,
            trackName,
            trackKind,
            mediaKind,
            name,
            timelineInFrame,
            timelineOutFrame,
            durationFrames,
            timelineInTc: framesToTimecode(timelineInFrame, fps),
            timelineOutTc: framesToTimecode(timelineOutFrame, fps),
            durationTc: framesToTimecode(durationFrames, fps),
            sourceInFrame,
            sourceOutFrame,
            sourceInTc,
            sourceOutTc,
            colorLabel,
            colorHex,
            colorName: colorLabel?.name || "",
            speed,
            reverse,
            isFreeze,
            linkId: cut.link_id || null,
            videoId: video ? video.id : (cut.video_id ?? null),
            flags: {
                offline,
                flashFrame,
                mutedTrack,
                disabledClip,
                mutedOrDisabled,
                outOfSync,
                syncOffsetFrames,
                syncText,
                foraDoProjeto,
                technicalMismatch,
                fpsMismatch: Boolean(mismatch.fps),
                resolutionMismatch: Boolean(mismatch.resolution),
                colorAlert,
                overlappingSpeech,
                isSubtitle,
                subtitleAlert,
                throughEdit: false,
                duplicate: false,
                hasAlert
            },
            colorStatus,
            subtitleStatus,
            badges,
            notes: noteParts.join(" · "),
            _noteParts: noteParts
        });
    }

    const clipRowById = new Map();
    rows.forEach(r => { if (r.entryType === "clip") clipRowById.set(r.targetId, r); });

    // 1b. Through edits (CORTE INÚTIL) — badge no clipe B (o da direita do corte)
    const throughEdits = findThroughEdits(cuts, transitions, fps);
    for (const pair of throughEdits) {
        const rowB = clipRowById.get(pair.bId);
        const rowA = clipRowById.get(pair.aId);
        if (!rowB) continue;
        rowB.flags.throughEdit = true;
        rowB.flags.hasAlert = true;
        rowB.throughEdit = { aId: pair.aId, bId: pair.bId, cutFrame: pair.cutFrame };
        rowB.badges.push({ kind: "through", text: "CORTE INÚTIL", tone: "amber" });
        rowB._noteParts.push(`Continua ${rowA ? rowA.name : "o clipe anterior"} sem mudança de quadro`);
    }

    // 1c. Frames duplicados (DUPLICADO)
    const duplicates = findDuplicateFrames(cuts, fps, (tid) => resolveTrackKind(tid));
    for (const [clipId, others] of duplicates) {
        const row = clipRowById.get(clipId);
        if (!row) continue;
        row.flags.duplicate = true;
        row.flags.hasAlert = true;
        row.duplicateOf = others.map(o => o.clipId);
        row.badges.push({ kind: "duplicate", text: "DUPLICADO", tone: "amber" });
        const tcs = [...others]
            .sort((x, y) => x.timelineInFrame - y.timelineInFrame)
            .map(o => framesToTimecode(o.timelineInFrame, fps));
        row._noteParts.push(`Mesmo trecho também em ${tcs.join(", ")}`);
    }

    rows.forEach(r => {
        if (r._noteParts) {
            r.notes = r._noteParts.join(" · ");
            delete r._noteParts;
        }
    });

    // 1d. Micro-gaps (GAP Nf) — linhas sintéticas entre dois clipes da mesma pista
    for (const gap of findMicroGaps(cuts, fps)) {
        const trackObj = trackMap.get(gap.trackId) || null;
        const trackKind = resolveTrackKind(gap.trackId);
        if (trackKind === "ai") continue;
        const prevName = gap.prevClipId ? cutNameById.get(gap.prevClipId) : null;
        const nextName = gap.nextClipId ? cutNameById.get(gap.nextClipId) : null;
        rows.push({
            index: 0,
            id: `gap:${gap.trackId}:${gap.startFrame}`,
            targetId: `${gap.trackId}:${gap.startFrame}`,
            entryType: "gap",
            typeLabel: "Gap",
            trackId: gap.trackId,
            trackName: trackObj?.name || gap.trackId,
            trackKind,
            mediaKind: "gap",
            name: `Micro-gap de ${gap.durationFrames} ${gap.durationFrames === 1 ? "quadro" : "quadros"}`,
            gap,
            timelineInFrame: gap.startFrame,
            timelineOutFrame: gap.endFrame,
            durationFrames: gap.durationFrames,
            timelineInTc: framesToTimecode(gap.startFrame, fps),
            timelineOutTc: framesToTimecode(gap.endFrame, fps),
            durationTc: framesToTimecode(gap.durationFrames, fps),
            sourceInFrame: null,
            sourceOutFrame: null,
            sourceInTc: "—",
            sourceOutTc: "—",
            colorLabel: null,
            colorHex: null,
            colorName: "",
            speed: 1.0,
            reverse: false,
            isFreeze: false,
            linkId: null,
            flags: {
                offline: false,
                flashFrame: false,
                mutedTrack: false,
                disabledClip: false,
                mutedOrDisabled: false,
                outOfSync: false,
                syncOffsetFrames: 0,
                syncText: "",
                microGap: true,
                hasAlert: true
            },
            badges: [{ kind: "gap", text: `GAP ${gap.durationFrames}f`, tone: "amber" }],
            notes: `${prevName || "?"} → ${nextName || "?"}`
        });
    }

    // 2. Transições
    for (const tr of transitions) {
        if (!tr) continue;
        const cutFrame = Math.max(0, Math.round(Number(tr.cutFrame) || 0));
        const rawDur = Number(tr.durationFrames);
        const halfA = Number.isFinite(Number(tr.halfAFrames))
            ? Math.max(0, Math.round(Number(tr.halfAFrames)))
            : Math.floor((Number.isFinite(rawDur) ? rawDur : 0) / 2);
        const halfB = Number.isFinite(Number(tr.halfBFrames))
            ? Math.max(0, Math.round(Number(tr.halfBFrames)))
            : Math.ceil((Number.isFinite(rawDur) ? rawDur : 0) / 2);
        const durationFrames = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur) : (halfA + halfB);
        const timelineInFrame = Math.max(0, cutFrame - halfA);
        const timelineOutFrame = timelineInFrame + durationFrames;

        const trackId = tr.track || "V1";
        const trackObj = trackMap.get(trackId) || null;
        const trackName = trackObj?.name || trackId;
        const trackKind = resolveTrackKind(trackId, tr.kind);
        const mutedTrack = Boolean(trackObj && (trackObj.muted || trackObj.hidden));
        const mutedOrDisabled = mutedTrack;
        const hasAlert = mutedOrDisabled;

        const badges = [];
        if (mutedTrack) badges.push({ kind: "muted", text: trackObj?.hidden ? "OCULTA" : "MUTADO", tone: "amber" });

        const clipAName = tr.clipAId != null ? cutNameById.get(String(tr.clipAId)) : null;
        const clipBName = tr.clipBId != null ? cutNameById.get(String(tr.clipBId)) : null;
        const noteParts = [`Corte em ${framesToTimecode(cutFrame, fps)}`];
        if (clipAName || clipBName) {
            noteParts.push(`${clipAName || "?"} → ${clipBName || "?"}`);
        }
        if (tr.curve) noteParts.push(`curva ${tr.curve}`);

        const trIdStr = String(tr.id);
        rows.push({
            index: 0,
            id: `transition:${trIdStr}`,
            targetId: trIdStr,
            entryType: "transition",
            typeLabel: "Transição",
            trackId,
            trackName,
            trackKind,
            mediaKind: tr.kind === "audio" ? "audio_transition" : "video_transition",
            name: formatTransitionLabel(tr),
            cutFrame,
            timelineInFrame,
            timelineOutFrame,
            durationFrames,
            timelineInTc: framesToTimecode(timelineInFrame, fps),
            timelineOutTc: framesToTimecode(timelineOutFrame, fps),
            durationTc: framesToTimecode(durationFrames, fps),
            sourceInFrame: null,
            sourceOutFrame: null,
            sourceInTc: "—",
            sourceOutTc: "—",
            colorLabel: null,
            colorHex: null,
            colorName: "",
            speed: 1.0,
            reverse: false,
            isFreeze: false,
            flags: {
                offline: false,
                flashFrame: false,
                mutedTrack,
                disabledClip: false,
                mutedOrDisabled,
                outOfSync: false,
                syncOffsetFrames: 0,
                syncText: "",
                hasAlert
            },
            badges,
            notes: noteParts.join(" · ")
        });
    }

    // 3. Marcadores
    for (const m of markers) {
        if (!m) continue;
        const frame = Math.max(0, Math.round(Number(m.frame) || 0));
        const linkedCut = m.clipId ? cutById.get(String(m.clipId)) : null;
        const trackId = linkedCut?.track || "RÉGUA";
        const trackName = linkedCut ? (trackMap.get(linkedCut.track)?.name || linkedCut.track) : "Régua";
        const colorHex = m.color || "#06b6d4";
        const colorLabel = resolveClipColorLabel(colorHex);
        const comment = m.comment ? String(m.comment) : "";
        const linkedClipName = linkedCut ? cutNameById.get(String(linkedCut.id)) : "";
        const noteParts = [];
        if (comment) noteParts.push(comment);
        if (linkedClipName) noteParts.push(`Clipe: ${linkedClipName}`);

        const markerIdStr = String(m.id);
        const frameTc = framesToTimecode(frame, fps);
        const isTodo = m.kind === "todo";
        const todoCompleted = isTodo && Boolean(m.completed);
        const todoPending = isTodo && !todoCompleted;
        const markerBadges = [];
        if (todoPending) markerBadges.push({ kind: "todo", text: "TO-DO", tone: "amber" });
        if (todoCompleted) markerBadges.push({ kind: "todo-done", text: "FEITO", tone: "info" });

        rows.push({
            index: 0,
            id: `marker:${markerIdStr}`,
            targetId: markerIdStr,
            entryType: "marker",
            typeLabel: isTodo ? "To-Do" : "Marcador",
            markerKind: isTodo ? "todo" : "standard",
            completed: todoCompleted,
            clipId: m.clipId || null,
            trackId,
            trackName,
            trackKind: "marker",
            mediaKind: linkedCut ? "clip_marker" : "ruler_marker",
            name: m.label || m.name || "Marcador",
            timelineInFrame: frame,
            timelineOutFrame: frame,
            durationFrames: 0,
            timelineInTc: frameTc,
            timelineOutTc: frameTc,
            durationTc: "00:00:00:00",
            sourceInFrame: null,
            sourceOutFrame: null,
            sourceInTc: "—",
            sourceOutTc: "—",
            colorLabel,
            colorHex,
            colorName: colorLabel?.name || colorHex,
            comment,
            speed: 1.0,
            reverse: false,
            isFreeze: false,
            flags: {
                offline: false,
                flashFrame: false,
                mutedTrack: false,
                disabledClip: false,
                mutedOrDisabled: false,
                outOfSync: false,
                syncOffsetFrames: 0,
                syncText: "",
                todo: isTodo,
                todoPending,
                hasAlert: false
            },
            badges: markerBadges,
            notes: noteParts.join(" · ")
        });
    }

    rows.sort((a, b) => {
        if (a.timelineInFrame !== b.timelineInFrame) {
            return a.timelineInFrame - b.timelineInFrame;
        }
        const pa = TYPE_SORT_PRIORITY[a.entryType] ?? 9;
        const pb = TYPE_SORT_PRIORITY[b.entryType] ?? 9;
        if (pa !== pb) return pa - pb;
        const ta = trackOrderMap.has(a.trackId) ? trackOrderMap.get(a.trackId) : 999;
        const tb = trackOrderMap.has(b.trackId) ? trackOrderMap.get(b.trackId) : 999;
        if (ta !== tb) return ta - tb;
        return String(a.name).localeCompare(String(b.name));
    });

    rows.forEach((row, idx) => {
        row.index = idx + 1;
    });

    return rows;
}

/**
 * Calcula contadores agregados das linhas do Índice de Sequência.
 */
export function computeSequenceIndexSummary(rows = []) {
    const summary = {
        total: 0,
        clips: 0,
        transitions: 0,
        markers: 0,
        alerts: 0,
        offline: 0,
        flashFrames: 0,
        muted: 0,
        outOfSync: 0,
        gaps: 0,
        throughEdits: 0,
        duplicates: 0,
        mismatch: 0,
        foraDoProjeto: 0,
        todoPending: 0,
        todoTotal: 0,
        titles: 0,
        subtitles: 0,
        subtitleAlerts: 0
    };

    for (const row of rows || []) {
        if (!row) continue;
        summary.total += 1;
        if (row.entryType === "clip") summary.clips += 1;
        else if (row.entryType === "transition") summary.transitions += 1;
        else if (row.entryType === "marker") summary.markers += 1;
        else if (row.entryType === "gap") summary.gaps += 1;
        if (row.entryType === "clip" && row.mediaKind === "text") summary.titles += 1;

        const flags = row.flags || {};
        if (flags.isSubtitle) summary.subtitles += 1;
        if (flags.subtitleAlert) summary.subtitleAlerts += 1;
        if (flags.hasAlert) summary.alerts += 1;
        if (flags.offline) summary.offline += 1;
        if (flags.flashFrame) summary.flashFrames += 1;
        if (flags.mutedOrDisabled) summary.muted += 1;
        if (flags.outOfSync) summary.outOfSync += 1;
        if (flags.throughEdit) summary.throughEdits += 1;
        if (flags.duplicate) summary.duplicates += 1;
        if (flags.technicalMismatch) summary.mismatch += 1;
        if (flags.foraDoProjeto) summary.foraDoProjeto += 1;
        if (flags.todo) summary.todoTotal += 1;
        if (flags.todoPending) summary.todoPending += 1;
    }

    return summary;
}

/**
 * Duração líquida dos clipes das linhas informadas: V1+A1 vinculados pelo mesmo
 * link_id contam uma única vez (a maior das durações do grupo).
 * Gaps, transições e marcadores não entram na soma.
 */
export function computeFilteredDuration(rows = [], fps = 24) {
    const byLink = new Map();
    let frames = 0;
    let clips = 0;
    for (const row of rows || []) {
        if (!row || row.entryType !== "clip") continue;
        clips += 1;
        const dur = Math.max(0, Number(row.durationFrames) || 0);
        if (row.linkId) {
            const prev = byLink.get(row.linkId) || 0;
            if (dur > prev) {
                frames += dur - prev;
                byLink.set(row.linkId, dur);
            }
        } else {
            frames += dur;
        }
    }
    const safeFps = Number(fps) > 0 ? Number(fps) : 24;
    return { frames, clips, timecode: framesToTimecode(frames, safeFps) };
}

/**
 * Filtra as linhas por categoria/diagnóstico, pista, rótulo de cor e busca textual.
 */
export function filterSequenceIndexRows(
    rows = [],
    { query = "", filter = "all", trackFilter = "all", colorFilter = "all" } = {}
) {
    const normQuery = normalizeText(query);
    const activeFilter = filter || "all";
    const activeTrack = trackFilter || "all";
    const activeColor = colorFilter || "all";

    return (rows || []).filter(row => {
        if (!row) return false;
        const flags = row.flags || {};

        if (activeFilter === "clips" && row.entryType !== "clip") return false;
        if (activeFilter === "transitions" && row.entryType !== "transition") return false;
        if (activeFilter === "markers" && row.entryType !== "marker") return false;
        if (activeFilter === "alerts" && !flags.hasAlert) return false;
        if (activeFilter === "offline" && !flags.offline) return false;
        if (activeFilter === "flash" && !flags.flashFrame) return false;
        if (activeFilter === "muted" && !flags.mutedOrDisabled) return false;
        if (activeFilter === "sync" && !flags.outOfSync) return false;
        if (activeFilter === "gaps" && row.entryType !== "gap") return false;
        if (activeFilter === "through" && !flags.throughEdit) return false;
        if (activeFilter === "duplicates" && !flags.duplicate) return false;
        if (activeFilter === "mismatch" && !flags.technicalMismatch) return false;
        if (activeFilter === "fora" && !flags.foraDoProjeto) return false;
        if (activeFilter === "todo" && !flags.todoPending) return false;
        if (activeFilter === "titles" && !(row.entryType === "clip" && row.mediaKind === "text")) return false;
        if (activeFilter === "subtitles" && !flags.isSubtitle) return false;
        if (activeFilter === "subtitle_alerts" && !flags.subtitleAlert) return false;

        if (activeTrack !== "all" && row.trackId !== activeTrack) return false;

        if (activeColor !== "all") {
            const rowColorId = row.colorLabel?.id || null;
            if (activeColor === "none") {
                if (rowColorId || row.colorHex) return false;
            } else if (rowColorId !== activeColor) {
                return false;
            }
        }

        if (normQuery) {
            const badgeText = (row.badges || []).map(b => b.text).join(" ");
            const haystack = normalizeText([
                row.name,
                row.typeLabel,
                row.trackId,
                row.trackName,
                row.timelineInTc,
                row.timelineOutTc,
                row.durationTc,
                row.sourceInTc,
                row.sourceOutTc,
                row.colorName,
                row.comment,
                row.notes,
                badgeText
            ].join(" "));
            if (!haystack.includes(normQuery)) return false;
        }

        return true;
    });
}

/**
 * Gera string CSV UTF-8 (com BOM) das linhas do Índice de Sequência.
 */
export function exportSequenceIndexToCSV(rows = [], sequenceMeta = {}) {
    const header = [
        "#",
        "Tipo",
        "Pista",
        "Nome",
        "Timeline IN",
        "Timeline OUT",
        "Duracao",
        "Frames",
        "Fonte IN",
        "Fonte OUT",
        "Cor",
        "Status",
        "Notas"
    ];

    const lines = [header.map(csvEscape).join(",")];
    for (const row of rows || []) {
        if (!row) continue;
        const badgeTexts = (row.badges || []).map(b => b.text);
        const status = badgeTexts.length > 0 ? badgeTexts.join(" | ") : "OK";
        const color = row.colorLabel?.name || row.colorHex || "";
        const cols = [
            row.index ?? "",
            row.typeLabel || row.entryType || "",
            row.trackId || "",
            row.name || "",
            row.timelineInTc || "",
            row.timelineOutTc || "",
            row.durationTc || "",
            row.durationFrames ?? 0,
            row.sourceInTc || "—",
            row.sourceOutTc || "—",
            color,
            status,
            row.notes || ""
        ];
        lines.push(cols.map(csvEscape).join(","));
    }

    return `\uFEFF${lines.join("\r\n")}`;
}

/**
 * Itens da lista "Para conferir" no mesmo formato das outras linhas (busca, pista, teclado, salto e CSV).
 */
export function buildAvisoRows(timelineState = TIMELINE_STATE) {
    const fps = Number(timelineState?.fps) > 0 ? Number(timelineState.fps) : 24;
    return listarAvisos(timelineState).map((item, i) => {
        const pista = (timelineState.tracks || []).find(t => t.id === item.pista);
        return {
            index: i + 1,
            id: `aviso:${item.chave}`,
            targetId: item.chave,
            entryType: "aviso",
            typeLabel: "Para conferir",
            trackId: item.pista,
            trackName: pista?.name || item.pista,
            trackKind: pista?.kind || resolveKindFallback(item.pista),
            name: item.titulo,
            timelineInFrame: item.inicio,
            timelineOutFrame: item.fim,
            durationFrames: item.fim - item.inicio,
            timelineInTc: framesToTimecode(item.inicio, fps),
            timelineOutTc: framesToTimecode(item.fim, fps),
            durationTc: framesToTimecode(item.fim - item.inicio, fps),
            flags: {},
            badges: [{ kind: "aviso", text: item.visto ? "VISTO" : "CONFERIR", tone: item.visto ? "info" : "amber" }],
            notes: item.frase,
            aviso: item
        };
    });
}

/**
 * Move o playhead para a linha escolhida e seleciona o item correspondente na timeline.
 */
export function jumpToSequenceIndexRow(row, timelineState = TIMELINE_STATE, options = {}) {
    if (!row || !timelineState) return false;

    const targetFrame = (row.entryType === "transition" && Number.isFinite(Number(row.cutFrame)))
        ? Math.max(0, Math.round(Number(row.cutFrame)))
        : Math.max(0, Math.round(Number(row.timelineInFrame) || 0));

    if (typeof timelineState.setPlayheadFrame === "function") {
        timelineState.setPlayheadFrame(targetFrame);
    } else {
        timelineState.playheadFrame = targetFrame;
    }

    if (row.entryType === "clip") {
        if (typeof timelineState.selectClip === "function") {
            timelineState.selectClip(row.targetId, false);
        }
    } else if (row.entryType === "marker") {
        if (typeof timelineState.selectMarker === "function") {
            timelineState.selectMarker(row.targetId, false);
        }
    } else if (row.entryType === "transition") {
        timelineState.selectedTransitionId = row.targetId;
        if (typeof timelineState._emit === "function") {
            timelineState._emit("timelineTransitionsChanged", timelineState.transitions || []);
        }
    } else if (row.entryType === "gap" && row.gap) {
        if (typeof timelineState.selectGap === "function") {
            timelineState.selectGap({
                trackId: row.gap.trackId,
                startFrame: row.gap.startFrame,
                endFrame: row.gap.endFrame,
                durationFrames: row.gap.durationFrames
            });
        }
    }

    const interaction = options.interaction || (typeof window !== "undefined"
        ? (window.timelineInteraction || window.panelsManager?.timelineInteraction || window.TIMELINE_INTERACTION)
        : null);
    if (interaction && typeof interaction.ensureFrameVisible === "function") {
        // Problema com começo e fim: mostra o fim primeiro, para o trecho inteiro caber na tela quando der
        if (row.entryType === "aviso") interaction.ensureFrameVisible(row.timelineOutFrame);
        interaction.ensureFrameVisible(targetFrame);
    }

    const renderer = options.renderer || interaction?.renderer || (typeof window !== "undefined"
        ? (window.TIMELINE_RENDERER || window.TIMELINE_INTERACTION?.renderer)
        : null);
    if (row.entryType === "clip" && renderer && typeof renderer.flashMatchOccurrences === "function") {
        renderer.flashMatchOccurrences([row.targetId], 1200);
    } else if (row.entryType === "aviso" && renderer && typeof renderer.marcarTrechos === "function") {
        renderer.mostrarPistas(row.aviso.trechos.map(t => t.pista));
        renderer.marcarTrechos(row.aviso.trechos);
    } else if (renderer && typeof renderer.requestRedraw === "function") {
        renderer.requestRedraw();
    }

    return true;
}

// ── AÇÕES EM LOTE (Onda I / 2A.2) ───────────────────────────────────────
// Toda ação abaixo roda numa única transação do histórico da sequência
// (TIMELINE_HISTORY.record): um único Ctrl+Z desfaz a operação inteira.

function resolveHistory(timelineState) {
    if (timelineState && timelineState.history && typeof timelineState.history.record === "function") {
        return timelineState.history;
    }
    if (typeof window !== "undefined" && window.TIMELINE_HISTORY && typeof window.TIMELINE_HISTORY.record === "function") {
        return window.TIMELINE_HISTORY;
    }
    return null;
}

export function runSequenceIndexBatch(timelineState, fn) {
    const history = resolveHistory(timelineState);
    let result;
    if (history) {
        history.record(() => { result = fn(); });
    } else {
        result = fn();
    }
    return result;
}

function isLocked(timelineState, trackId) {
    return typeof timelineState.isTrackLocked === "function" && timelineState.isTrackLocked(trackId);
}

function cutStartFrames(cuts, id, fps) {
    const c = cuts.find(x => String(x.id) === String(id));
    return c ? cutFrames(c, fps).start : 0;
}

/**
 * Une pares de through edits. `pairs` = [{ aId, bId }] (na ordem da timeline).
 * Cadeias A|B|C viram um clipe só; o áudio vinculado que também for through edit é unido junto.
 * Marcadores presos ao clipe B passam para A com o offset recalculado.
 */
export function joinThroughEdits(timelineState = TIMELINE_STATE, pairs = []) {
    if (!timelineState || !Array.isArray(pairs) || pairs.length === 0) return { joined: 0 };
    const fps = Number(timelineState.fps) > 0 ? Number(timelineState.fps) : 24;
    let joined = 0;

    runSequenceIndexBatch(timelineState, () => {
        const alias = new Map();
        const resolve = (id) => {
            let cur = String(id);
            const seen = new Set();
            while (alias.has(cur) && !seen.has(cur)) { seen.add(cur); cur = alias.get(cur); }
            return cur;
        };
        const sorted = [...pairs].sort((p, q) => cutStartFrames(timelineState.cuts || [], p.bId, fps) - cutStartFrames(timelineState.cuts || [], q.bId, fps));

        for (const pair of sorted) {
            const cuts = [...(timelineState.cuts || [])];
            const aId = resolve(pair.aId);
            const bId = resolve(pair.bId);
            const a = cuts.find(c => String(c.id) === aId);
            const b = cuts.find(c => String(c.id) === bId);
            if (!a || !b) continue;
            if (isLocked(timelineState, a.track)) continue;
            if (!isThroughEditPair(a, b, timelineState.transitions || [], fps)) continue;

            const mergeInto = (left, right) => {
                const fl = cutFrames(left, fps);
                const fr = cutFrames(right, fps);
                left.outFrame = fr.outFrame;
                if (typeof right.out === "number" && Number.isFinite(right.out)) left.out = right.out;
                const idx = cuts.findIndex(c => c === right);
                if (idx !== -1) cuts.splice(idx, 1);
                alias.set(String(right.id), String(left.id));
                const shift = fr.start - fl.start;
                (timelineState.markers || []).forEach(m => {
                    if (m && m.clipId !== null && m.clipId !== undefined && String(m.clipId) === String(right.id)) {
                        m.clipId = left.id;
                        m.offsetFrame = Math.max(0, Math.round((Number(m.offsetFrame) || 0) + shift));
                    }
                });
                (timelineState.transitions || []).forEach(t => {
                    if (t && String(t.clipAId) === String(right.id)) t.clipAId = left.id;
                    if (t && String(t.clipBId) === String(right.id)) t.clipBId = left.id;
                });
            };

            // Par vinculado (V+A): une junto se também for through edit e estiver destravado
            const partnerA = a.link_id ? cuts.find(c => c !== a && c.link_id === a.link_id) : null;
            const partnerB = b.link_id ? cuts.find(c => c !== b && c.link_id === b.link_id) : null;
            const joinPartners = partnerA && partnerB
                && !isLocked(timelineState, partnerA.track)
                && isThroughEditPair(partnerA, partnerB, timelineState.transitions || [], fps);

            mergeInto(a, b);
            if (joinPartners) mergeInto(partnerA, partnerB);

            if (timelineState.selectedClipIds && typeof timelineState.selectedClipIds.delete === "function") {
                timelineState.selectedClipIds.delete(b.id);
                if (joinPartners) timelineState.selectedClipIds.delete(partnerB.id);
            }
            if (String(timelineState.selectedClipId) === String(b.id)) timelineState.selectedClipId = a.id;

            timelineState.setCuts(cuts);
            joined += 1;
        }
        if (joined > 0 && typeof timelineState._emit === "function") {
            timelineState._emit("timelineMarkersChanged", timelineState.markers);
        }
    });

    return { joined };
}

/** Fecha micro-gaps em ripple (respeitando Sync Lock e pistas travadas), do fim para o começo. */
export function closeMicroGaps(timelineState = TIMELINE_STATE, gaps = []) {
    if (!timelineState || typeof timelineState.rippleDeleteGap !== "function") return { closed: 0 };
    const list = (gaps || [])
        .filter(g => g && g.trackId && Number(g.durationFrames) > 0)
        .sort((x, y) => y.startFrame - x.startFrame);
    let closed = 0;
    runSequenceIndexBatch(timelineState, () => {
        for (const g of list) {
            if (isLocked(timelineState, g.trackId)) continue;
            const res = timelineState.rippleDeleteGap(g.trackId, g.startFrame, g.durationFrames);
            if (res && (res.actualDelta > 0 || res.fullyClosed)) closed += 1;
        }
    });
    return { closed };
}

/** Remove flash frames em ripple (fecha o buraco), do fim para o começo. */
export function removeFlashFrames(timelineState = TIMELINE_STATE, clipIds = []) {
    if (!timelineState || typeof timelineState.rippleDeleteClip !== "function") return { removed: 0 };
    const fps = Number(timelineState.fps) > 0 ? Number(timelineState.fps) : 24;
    const ids = [...new Set((clipIds || []).map(String))]
        .sort((x, y) => cutStartFrames(timelineState.cuts || [], y, fps) - cutStartFrames(timelineState.cuts || [], x, fps));
    let removed = 0;
    runSequenceIndexBatch(timelineState, () => {
        for (const id of ids) {
            const cut = (timelineState.cuts || []).find(c => String(c.id) === id);
            if (!cut) continue;
            const dur = cutFrames(cut, fps);
            const len = dur.outFrame - dur.inFrame;
            if (len < 1 || len > FLASH_FRAME_MAX_FRAMES) continue;
            if (timelineState.rippleDeleteClip(cut.id)) removed += 1;
        }
    });
    return { removed };
}

/** Remove clipes da timeline em lift (deixa o espaço), incluindo o par vinculado destravado. */
export function removeClipsFromTimeline(timelineState = TIMELINE_STATE, clipIds = []) {
    if (!timelineState || typeof timelineState.liftDeleteClip !== "function") return { removed: 0 };
    const ids = [...new Set((clipIds || []).map(String))];
    let removed = 0;
    runSequenceIndexBatch(timelineState, () => {
        for (const id of ids) {
            const cut = (timelineState.cuts || []).find(c => String(c.id) === id);
            if (!cut) continue;
            if (timelineState.liftDeleteClip(cut.id)) removed += 1;
        }
    });
    return { removed };
}

/** Desativa/ativa clipes (e o par vinculado destravado) com estado explícito, sem toggle duplo. */
export function setClipsDisabled(timelineState = TIMELINE_STATE, clipIds = [], disabled = true) {
    if (!timelineState) return { updated: 0 };
    const idSet = new Set((clipIds || []).map(String));
    let updated = 0;
    runSequenceIndexBatch(timelineState, () => {
        const cuts = [...(timelineState.cuts || [])];
        const linkIds = new Set();
        cuts.forEach(c => {
            if (c && idSet.has(String(c.id)) && c.link_id) linkIds.add(c.link_id);
        });
        cuts.forEach(c => {
            if (!c) return;
            const hit = idSet.has(String(c.id)) || (c.link_id && linkIds.has(c.link_id));
            if (!hit || isLocked(timelineState, c.track)) return;
            if (Boolean(c.disabled) !== Boolean(disabled)) {
                c.disabled = Boolean(disabled);
                updated += 1;
            }
        });
        if (updated > 0) timelineState.setCuts(cuts);
    });
    return { updated };
}

/** Aplica rótulo de cor em lote (null/"none" limpa). */
export function applyColorLabelToClips(timelineState = TIMELINE_STATE, clipIds = [], colorCode = null) {
    if (!timelineState || typeof timelineState.setClipColorLabel !== "function") return { updated: 0 };
    const ids = [...new Set((clipIds || []).map(String))];
    if (ids.length === 0) return { updated: 0 };
    let res = { updated: 0 };
    runSequenceIndexBatch(timelineState, () => {
        res = timelineState.setClipColorLabel(ids, colorCode) || res;
    });
    return res;
}

/** Remove marcadores em lote. */
export function removeMarkers(timelineState = TIMELINE_STATE, markerIds = []) {
    if (!timelineState || typeof timelineState.removeMarker !== "function") return { removed: 0 };
    let removed = 0;
    runSequenceIndexBatch(timelineState, () => {
        for (const id of new Set((markerIds || []).map(String))) {
            if (timelineState.removeMarker(id)) removed += 1;
        }
    });
    return { removed };
}

/** Cria um marcador To-Do (ou converte o marcador existente no mesmo ponto) numa única transação. */
export function addTodoMarker(timelineState = TIMELINE_STATE, { frame = null, label = "", comment = "" } = {}) {
    if (!timelineState || typeof timelineState.addMarker !== "function") return null;
    const f = Number.isFinite(Number(frame)) && frame !== null ? Number(frame) : (Number(timelineState.playheadFrame) || 0);
    let marker = null;
    runSequenceIndexBatch(timelineState, () => {
        const pendingCount = (timelineState.markers || []).filter(m => m && m.kind === "todo").length + 1;
        marker = timelineState.addMarker({
            frame: f,
            label: label || `To-Do ${pendingCount}`,
            comment,
            color: "#f59e0b",
            kind: "todo",
            completed: false
        });
        if (marker && marker.kind !== "todo" && typeof timelineState.updateMarker === "function") {
            marker = timelineState.updateMarker(marker.id, { kind: "todo", completed: false });
        }
    });
    return marker;
}

/** Marca/desmarca um To-Do como concluído. */
export function setTodoCompleted(timelineState = TIMELINE_STATE, markerId, completed = true) {
    if (!timelineState || typeof timelineState.updateMarker !== "function") return null;
    const marker = typeof timelineState.getMarker === "function" ? timelineState.getMarker(markerId) : null;
    if (!marker || marker.kind !== "todo") return null;
    return timelineState.updateMarker(markerId, { completed: Boolean(completed) });
}

/** Próximo To-Do pendente depois do frame informado (com volta ao início). */
export function findNextPendingTodo(rows = [], fromFrame = 0) {
    const pending = (rows || [])
        .filter(r => r && r.entryType === "marker" && r.flags?.todoPending)
        .sort((a, b) => a.timelineInFrame - b.timelineInFrame);
    if (pending.length === 0) return null;
    return pending.find(r => r.timelineInFrame > fromFrame) || pending[0];
}

/** Carrega as colunas visíveis (localStorage, com fallback seguro). */
export function loadSequenceIndexColumns(storage = (typeof localStorage !== "undefined" ? localStorage : null)) {
    const cols = { ...SEQ_INDEX_DEFAULT_COLUMNS };
    try {
        const raw = storage ? storage.getItem(SEQ_INDEX_COLUMNS_STORAGE_KEY) : null;
        if (raw) {
            const parsed = JSON.parse(raw);
            for (const key of Object.keys(cols)) {
                if (typeof parsed?.[key] === "boolean") cols[key] = parsed[key];
            }
        }
    } catch (_) { /* armazenamento indisponível ou corrompido: usa o padrão */ }
    return cols;
}

export function saveSequenceIndexColumns(cols, storage = (typeof localStorage !== "undefined" ? localStorage : null)) {
    try {
        if (storage) storage.setItem(SEQ_INDEX_COLUMNS_STORAGE_KEY, JSON.stringify(cols));
    } catch (_) { /* ignora */ }
}

const FILTER_DEFS = [
    { id: "all", label: "Todos", countKey: "total" },
    { id: "conferir", label: "Para conferir", countKey: "conferir", alertChip: true, hideWhenZero: true },
    { id: "clips", label: "Clipes", countKey: "clips" },
    { id: "transitions", label: "Transições", countKey: "transitions" },
    { id: "markers", label: "Marcadores", countKey: "markers" },
    { id: "titles", label: "Títulos", countKey: "titles", hideWhenZero: true },
    { id: "subtitles", label: "Legendas", countKey: "subtitles", hideWhenZero: true },
    { id: "subtitle_alerts", label: "Leg. c/ aviso", countKey: "subtitleAlerts", alertChip: true, hideWhenZero: true },
    { id: "todo", label: "To-Do", countKey: "todoPending", alertChip: true, hideWhenZero: true },
    { id: "alerts", label: "Alertas", countKey: "alerts", alertChip: true },
    { id: "offline", label: "Offline", countKey: "offline", alertChip: true },
    { id: "flash", label: "Flash ≤5f", countKey: "flashFrames", alertChip: true },
    { id: "gaps", label: "Gaps ≤5f", countKey: "gaps", alertChip: true, hideWhenZero: true },
    { id: "through", label: "Corte inútil", countKey: "throughEdits", alertChip: true, hideWhenZero: true },
    { id: "duplicates", label: "Duplicados", countKey: "duplicates", alertChip: true, hideWhenZero: true },
    { id: "mismatch", label: "FPS/RES", countKey: "mismatch", alertChip: true, hideWhenZero: true },
    { id: "fora", label: "Fora do projeto", countKey: "foraDoProjeto", alertChip: true, hideWhenZero: true },
    { id: "muted", label: "Mutados", countKey: "muted", alertChip: true },
    { id: "sync", label: "Sync A/V", countKey: "outOfSync", alertChip: true }
];

// Filtros em que a barra de lote aparece mesmo sem seleção (ação vale para todos os filtrados)
const BATCH_FILTERS = new Set(["flash", "gaps", "through", "todo"]);

const COLUMN_DEFS = [
    { id: "source", label: "Fonte IN/OUT", hint: "painel ≥ 560px" },
    { id: "notes", label: "Notas" },
    { id: "color", label: "Cor" },
    { id: "thumb", label: "Miniatura", hint: "painel ≥ 420px" }
];

function isCheckableRow(row) {
    return Boolean(row) && (row.entryType === "clip" || row.entryType === "marker" || row.entryType === "gap");
}

export class SequenceIndex {
    constructor(containerId = "sequence-index-container") {
        this.containerId = containerId;
        this.container = typeof document !== "undefined" ? document.getElementById(containerId) : null;
        this.query = "";
        this.filter = "all";
        this.trackFilter = "all";
        this.colorFilter = "all";
        this.followPlayhead = true;
        this.selectedRowId = null;
        this.columns = loadSequenceIndexColumns();
        this._checkedGapIds = new Set();
        this._avisoRows = [];
        this._vistosAbertos = false;
        this._anchorRowId = null;
        this._allRows = [];
        this._filteredRows = [];
        this._summary = computeSequenceIndexSummary([]);
        this._rafPending = false;
        this._dirty = true;
        this._listenersBound = false;

        if (this.container) {
            this._bindDom();
            this._bindStateEvents();
            this._syncFollowButton();
            this._applyColumnClasses();
            this.render();
            this._atualizarContador();
        }
    }

    _el(selector) {
        return this.container ? this.container.querySelector(selector) : null;
    }

    isVisible() {
        if (!this.container || !this.container.isConnected) return false;
        const doc = this.container.ownerDocument || (typeof document !== "undefined" ? document : null);
        const win = doc?.defaultView;
        if (win && typeof win.getComputedStyle === "function") {
            return win.getComputedStyle(this.container).display !== "none";
        }
        return this.container.style.display !== "none";
    }

    _toast(message, type = "success") {
        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            window.showToast(message, type);
        }
    }

    _bindDom() {
        const searchInput = this._el("#seq-index-search");
        const clearSearchBtn = this._el("#btn-seq-index-clear-search");
        const trackSelect = this._el("#seq-index-track-filter");
        const colorSelect = this._el("#seq-index-color-filter");
        const chipsBox = this._el("#seq-index-filter-chips");
        const followBtn = this._el("#btn-seq-index-follow");
        const refreshBtn = this._el("#btn-seq-index-refresh");
        const exportCsvBtn = this._el("#btn-seq-index-export-csv");
        const addTodoBtn = this._el("#btn-seq-index-add-todo");
        const columnsBtn = this._el("#btn-seq-index-columns");
        const columnsPopover = this._el("#seq-index-columns-popover");
        const batchBar = this._el("#seq-index-batch-bar");
        const tableWrapper = this._el("#seq-index-table-wrapper");

        if (colorSelect && colorSelect.options.length <= 2) {
            colorSelect.innerHTML = [
                `<option value="all">Todas as cores</option>`,
                `<option value="none">Sem cor</option>`,
                ...CLIP_COLOR_LABELS.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`)
            ].join("");
        }

        if (searchInput) {
            ["keydown", "keyup", "keypress"].forEach(evtName => {
                searchInput.addEventListener(evtName, (e) => {
                    e.stopPropagation();
                    if (evtName === "keydown" && e.key === "Escape") {
                        if (searchInput.value) {
                            searchInput.value = "";
                            this.query = "";
                            this._syncClearSearchBtn();
                            this.render();
                        } else {
                            searchInput.blur();
                        }
                    }
                });
            });
            searchInput.addEventListener("input", () => {
                this.query = searchInput.value || "";
                this._syncClearSearchBtn();
                this.render();
            });
        }

        if (clearSearchBtn) {
            clearSearchBtn.addEventListener("click", () => {
                this.query = "";
                if (searchInput) searchInput.value = "";
                this._syncClearSearchBtn();
                this.render();
            });
        }

        if (trackSelect) {
            trackSelect.addEventListener("change", () => {
                this.trackFilter = trackSelect.value || "all";
                this.render();
            });
        }

        if (colorSelect) {
            colorSelect.addEventListener("change", () => {
                this.colorFilter = colorSelect.value || "all";
                this.render();
            });
        }

        if (chipsBox) {
            chipsBox.addEventListener("click", (e) => {
                const chip = e.target.closest("[data-seq-filter]");
                if (!chip) return;
                this.filter = chip.dataset.seqFilter || "all";
                this.render();
            });
        }

        if (followBtn) {
            followBtn.addEventListener("click", () => {
                this.followPlayhead = !this.followPlayhead;
                this._syncFollowButton();
                if (this.followPlayhead) {
                    this.updatePlayheadHighlight(TIMELINE_STATE.playheadFrame || 0, { scroll: true });
                }
            });
        }

        if (refreshBtn) {
            refreshBtn.addEventListener("click", () => {
                this.render({ force: true });
            });
        }

        if (exportCsvBtn) {
            exportCsvBtn.addEventListener("click", () => {
                this.downloadCSV();
            });
        }

        if (addTodoBtn) {
            addTodoBtn.addEventListener("click", () => {
                const marker = addTodoMarker(TIMELINE_STATE, { frame: TIMELINE_STATE.playheadFrame || 0 });
                if (marker) {
                    this.render({ force: true });
                    this._toast(`To-Do criado em ${framesToTimecode(marker.frame, Number(TIMELINE_STATE.fps) || 24)}`);
                }
            });
        }

        if (columnsBtn && columnsPopover) {
            columnsBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                const open = columnsPopover.hidden;
                if (open) this._renderColumnsPopover();
                columnsPopover.hidden = !open;
                columnsBtn.classList.toggle("toggle-on", open);
            });
            columnsPopover.addEventListener("change", (e) => {
                const input = e.target.closest("input[data-seq-col]");
                if (!input) return;
                this.setColumnVisible(input.dataset.seqCol, input.checked);
            });
            columnsPopover.addEventListener("click", (e) => e.stopPropagation());
            const doc = this.container.ownerDocument || document;
            doc.addEventListener("click", () => {
                if (!columnsPopover.hidden) {
                    columnsPopover.hidden = true;
                    columnsBtn.classList.remove("toggle-on");
                }
            });
        }

        if (batchBar) {
            batchBar.addEventListener("click", (e) => {
                const btn = e.target.closest("[data-seq-batch]");
                if (!btn) return;
                this.runBatchAction(btn.dataset.seqBatch);
            });
            batchBar.addEventListener("change", (e) => {
                const sel = e.target.closest("select[data-seq-batch-color]");
                if (!sel || !sel.value) return;
                this.runBatchAction("color", sel.value);
                sel.value = "";
            });
        }

        if (tableWrapper) {
            if (!tableWrapper.hasAttribute("tabindex")) tableWrapper.setAttribute("tabindex", "0");

            tableWrapper.addEventListener("click", (e) => {
                const actionBtn = e.target.closest("[data-seq-row-action]");
                const tr = e.target.closest("tr.seq-index-row");
                if (e.target.closest("[data-seq-vistos]")) {
                    this._vistosAbertos = !this._vistosAbertos;
                    this.render({ force: true });
                    return;
                }
                if (!tr) return;
                const row = this._findRow(tr.dataset.rowId);
                if (!row) return;

                if (actionBtn) {
                    e.stopPropagation();
                    this.runRowAction(row, actionBtn.dataset.seqRowAction);
                    return;
                }

                const checkbox = e.target.closest("input.seq-index-check");
                if (checkbox || e.ctrlKey || e.metaKey) {
                    if (checkbox) e.stopPropagation();
                    this.toggleRowChecked(row);
                    this._anchorRowId = row.id;
                    return;
                }
                if (e.shiftKey && this._anchorRowId) {
                    this.selectRowRange(this._anchorRowId, row.id);
                    return;
                }

                this._checkedGapIds.clear();
                this._anchorRowId = row.id;
                this.selectedRowId = row.id;
                this._jumpTo(row);
                this._syncSelectionClasses();
                this._renderBatchBar();
            });

            tableWrapper.addEventListener("dblclick", (e) => {
                const tr = e.target.closest("tr.seq-index-row");
                if (!tr) return;
                const row = this._findRow(tr.dataset.rowId);
                if (row) this.openRowEditor(row);
            });

            tableWrapper.addEventListener("keydown", (e) => this._onTableKeydown(e));
        }
    }

    _onTableKeydown(e) {
        const target = e.target;
        if (target && (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA")) {
            if (!(target.classList && target.classList.contains("seq-index-check"))) return;
        }
        const key = e.key;
        if (key === "ArrowDown" || key === "ArrowUp") {
            e.preventDefault();
            e.stopPropagation();
            this.moveSelection(key === "ArrowDown" ? 1 : -1);
        } else if (key === "Enter") {
            const row = this._findRow(this.selectedRowId);
            if (row) {
                e.preventDefault();
                e.stopPropagation();
                this.openRowEditor(row);
            }
        } else if ((key === "t" || key === "T") && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            this.jumpToNextTodo();
        } else if (key === " " || key === "Spacebar") {
            const row = this._findRow(this.selectedRowId);
            if (row && row.entryType === "marker" && row.flags?.todo) {
                e.preventDefault();
                e.stopPropagation();
                setTodoCompleted(TIMELINE_STATE, row.targetId, !row.completed);
                this.render({ force: true });
            } else if (row && row.entryType === "aviso") {
                e.preventDefault();
                e.stopPropagation();
                this.runRowAction(row, "aviso-visto");
            }
        }
    }

    /** Salta para a linha sem deixar o eco de seleção da timeline trocar a linha ativa. */
    _jumpTo(row) {
        this._jumping = true;
        try {
            jumpToSequenceIndexRow(row, TIMELINE_STATE);
        } finally {
            this._jumping = false;
        }
    }

    _findRow(rowId) {
        if (!rowId) return null;
        return this._filteredRows.find(r => r.id === rowId) || this._allRows.find(r => r.id === rowId) || null;
    }

    _rawClipId(targetId) {
        const cut = (TIMELINE_STATE?.cuts || []).find(c => c && String(c.id) === String(targetId));
        return cut ? cut.id : targetId;
    }

    _selectionSnapshot() {
        const clipIds = new Set();
        const sel = TIMELINE_STATE?.selectedClipIds;
        if (sel && typeof sel.forEach === "function") sel.forEach(id => clipIds.add(String(id)));
        else if (TIMELINE_STATE?.selectedClipId) clipIds.add(String(TIMELINE_STATE.selectedClipId));
        const markerIds = new Set();
        const ms = TIMELINE_STATE?.selectedMarkerIds;
        if (ms && typeof ms.forEach === "function") ms.forEach(id => markerIds.add(String(id)));
        return { clipIds, markerIds };
    }

    isRowChecked(row, snapshot = null) {
        if (!isCheckableRow(row)) return false;
        const snap = snapshot || this._selectionSnapshot();
        if (row.entryType === "clip") return snap.clipIds.has(row.targetId);
        if (row.entryType === "marker") return snap.markerIds.has(row.targetId);
        return this._checkedGapIds.has(row.id);
    }

    getCheckedRows() {
        const snap = this._selectionSnapshot();
        return this._allRows.filter(r => this.isRowChecked(r, snap));
    }

    toggleRowChecked(row) {
        if (!isCheckableRow(row)) return;
        const snap = this._selectionSnapshot();
        const checked = this.isRowChecked(row, snap);
        if (row.entryType === "clip") {
            const ids = [...snap.clipIds].filter(id => id !== row.targetId);
            if (!checked) ids.push(row.targetId);
            TIMELINE_STATE.selectClips(ids.map(id => this._rawClipId(id)));
        } else if (row.entryType === "marker") {
            TIMELINE_STATE.selectMarker(row.targetId, true);
        } else if (checked) {
            this._checkedGapIds.delete(row.id);
        } else {
            this._checkedGapIds.add(row.id);
        }
        this.selectedRowId = row.id;
        this._syncSelectionClasses();
        this._renderBatchBar();
    }

    selectRowRange(fromRowId, toRowId) {
        const list = this._filteredRows;
        const i0 = list.findIndex(r => r.id === fromRowId);
        const i1 = list.findIndex(r => r.id === toRowId);
        if (i0 === -1 || i1 === -1) return;
        const [a, b] = i0 <= i1 ? [i0, i1] : [i1, i0];
        const range = list.slice(a, b + 1).filter(isCheckableRow);
        const clipIds = range.filter(r => r.entryType === "clip").map(r => this._rawClipId(r.targetId));
        TIMELINE_STATE.selectClips(clipIds);
        if (typeof TIMELINE_STATE.clearSelectedMarkers === "function") TIMELINE_STATE.clearSelectedMarkers();
        range.filter(r => r.entryType === "marker").forEach(r => TIMELINE_STATE.selectMarker(r.targetId, true));
        this._checkedGapIds = new Set(range.filter(r => r.entryType === "gap").map(r => r.id));
        this.selectedRowId = toRowId;
        this._syncSelectionClasses();
        this._renderBatchBar();
    }

    clearChecked() {
        if (typeof TIMELINE_STATE.clearClipSelection === "function") TIMELINE_STATE.clearClipSelection();
        if (typeof TIMELINE_STATE.clearSelectedMarkers === "function") TIMELINE_STATE.clearSelectedMarkers();
        this._checkedGapIds.clear();
        this._syncSelectionClasses();
        this._renderBatchBar();
    }

    moveSelection(delta) {
        const list = this._filteredRows;
        if (list.length === 0) return null;
        let idx = list.findIndex(r => r.id === this.selectedRowId);
        idx = idx === -1 ? (delta > 0 ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, idx + delta));
        const row = list[idx];
        this.selectedRowId = row.id;
        this._anchorRowId = row.id;
        this._checkedGapIds.clear();
        this._jumpTo(row);
        this._syncSelectionClasses();
        this._renderBatchBar();
        const wrapper = this._el("#seq-index-table-wrapper");
        const tr = wrapper ? wrapper.querySelector(`tr[data-row-id="${CSS.escape ? CSS.escape(row.id) : row.id}"]`) : null;
        if (tr && typeof tr.scrollIntoView === "function") tr.scrollIntoView({ block: "nearest" });
        return row;
    }

    jumpToNextTodo() {
        const row = findNextPendingTodo(this._allRows, Number(TIMELINE_STATE?.playheadFrame) || 0);
        if (!row) {
            this._toast("Nenhum To-Do pendente", "info");
            return null;
        }
        this.selectedRowId = row.id;
        this._jumpTo(row);
        this._syncSelectionClasses();
        return row;
    }

    openRowEditor(row) {
        if (!row) return;
        this._jumpTo(row);
        this.selectedRowId = row.id;
        this._syncSelectionClasses();
        if (row.entryType === "clip" && row.mediaKind === "text" && typeof window !== "undefined" && typeof window.expandInspectorPanel === "function") {
            window.expandInspectorPanel();
        }
    }

    setColumnVisible(colId, visible) {
        if (!Object.prototype.hasOwnProperty.call(SEQ_INDEX_DEFAULT_COLUMNS, colId)) return;
        this.columns = { ...this.columns, [colId]: Boolean(visible) };
        saveSequenceIndexColumns(this.columns);
        this._applyColumnClasses();
        this._renderTable();
    }

    _applyColumnClasses() {
        if (!this.container) return;
        this.container.classList.toggle("seq-hide-source", !this.columns.source);
        this.container.classList.toggle("seq-hide-notes", !this.columns.notes);
        this.container.classList.toggle("seq-hide-color", !this.columns.color);
        this.container.classList.toggle("seq-show-thumb", Boolean(this.columns.thumb));
    }

    _renderColumnsPopover() {
        const pop = this._el("#seq-index-columns-popover");
        if (!pop) return;
        pop.innerHTML = `<div class="seq-index-popover-title">Colunas</div>` + COLUMN_DEFS.map(def => `
            <label class="seq-index-popover-item">
                <input type="checkbox" data-seq-col="${escapeHtml(def.id)}" ${this.columns[def.id] ? "checked" : ""}>
                <span>${escapeHtml(def.label)}${def.hint ? ` <small class="seq-index-popover-hint">${escapeHtml(def.hint)}</small>` : ""}</span>
            </label>`).join("");
    }

    // ── Ações de linha e de lote ───────────────────────────────────────

    runRowAction(row, action) {
        if (!row) return null;
        let res = null;
        if (action === "close-gap" && row.gap) {
            res = closeMicroGaps(TIMELINE_STATE, [row.gap]);
            this._toast(res.closed > 0 ? "Gap fechado" : "Gap não pôde ser fechado (pista travada?)", res.closed > 0 ? "success" : "warning");
        } else if (action === "join-through" && row.throughEdit) {
            res = joinThroughEdits(TIMELINE_STATE, [row.throughEdit]);
            this._toast(res.joined > 0 ? "Corte unido" : "Corte não pôde ser unido", res.joined > 0 ? "success" : "warning");
        } else if (action === "toggle-todo" && row.flags?.todo) {
            res = setTodoCompleted(TIMELINE_STATE, row.targetId, !row.completed);
        } else if (action === "aviso-visto" && row.aviso) {
            res = marcarAvisoVisto(TIMELINE_STATE, row.targetId, !row.aviso.visto);
        } else if (action === "subtitle-review-toggle" && row.entryType === "clip" && row.flags?.isSubtitle) {
            const nextStatus = row.subtitleStatus?.statusRev === "revisado" ? "pendente" : "revisado";
            res = markSubtitleReviewed(row.targetId, nextStatus);
            if (res) {
                this._toast(
                    nextStatus === "revisado"
                        ? "Legenda marcada como revisada · Ctrl+Z desfaz"
                        : "Legenda marcada como pendente · Ctrl+Z desfaz",
                    nextStatus === "revisado" ? "success" : "info"
                );
            }
        } else if (String(action || "").startsWith("cor-") && row.videoId != null) {
            this._runColorAction(row.videoId, action);
            return null;
        }
        this._checkedGapIds.clear();
        this.render({ force: true });
        return res;
    }

    async _runColorAction(videoId, action) {
        // Estágio 4A: liga/desliga HDR->SDR por mídia e refaz SÓ o proxy desta mídia.
        // Import tardio: o módulo segue puro para os autotestes em Node.
        const { CapIAuAPI } = await import("./api.js");
        const atualizarCatalogo = (dados) => {
            const v = (STATE.allVideos || []).find(x => Number(x.id) === Number(videoId));
            if (!v || !dados) return;
            v.input_transform = dados.pedido ? JSON.stringify(dados.pedido) : null;
            v.cor_estado_proxy = dados.estado_proxy;
        };
        try {
            if (action === "cor-regenerar") {
                const r = await CapIAuAPI.request(`/api/video/${encodeURIComponent(videoId)}/proxy/regenerar`, { method: "POST" });
                this._toast("Refazendo o proxy desta mídia (acompanhe em Tarefas). A prévia muda quando terminar.", "info");
                atualizarCatalogo(r?.estado);
            } else {
                const modo = action === "cor-hdr-desligar" ? "nenhum" : "auto";
                const r = await CapIAuAPI.request(`/api/video/${encodeURIComponent(videoId)}/cor/transformacao`, {
                    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modo })
                });
                atualizarCatalogo(r);
                this._toast(modo === "nenhum" ? "Conversão HDR→SDR desligada nesta mídia" : "Conversão HDR→SDR ligada nesta mídia", "success");
            }
        } catch (err) {
            let msg = String(err?.message || err);
            try { msg = JSON.parse(msg).detail || msg; } catch { /* texto puro */ }
            this._toast(msg, "warning");
        }
        this.render({ force: true });
    }

    _getBatchTargets() {
        const checked = this.getCheckedRows();
        if (checked.length >= 2) return { rows: checked, scope: "selected" };
        if (BATCH_FILTERS.has(this.filter) && this._filteredRows.length > 0) {
            return { rows: this._filteredRows.filter(isCheckableRow), scope: "filtered" };
        }
        return { rows: checked, scope: "selected" };
    }

    runBatchAction(action, value = null) {
        const { rows } = this._getBatchTargets();
        const clipRows = rows.filter(r => r.entryType === "clip");
        const clipIds = clipRows.map(r => this._rawClipId(r.targetId));
        const markerRows = rows.filter(r => r.entryType === "marker");
        let message = "";

        if (action === "color") {
            const code = value === "none" ? null : value;
            const res = applyColorLabelToClips(TIMELINE_STATE, clipIds, code);
            message = `Cor aplicada a ${res.updated} ${res.updated === 1 ? "clipe" : "clipes"}`;
        } else if (action === "disable" || action === "enable") {
            const res = setClipsDisabled(TIMELINE_STATE, clipIds, action === "disable");
            message = `${res.updated} ${res.updated === 1 ? "clipe" : "clipes"} ${action === "disable" ? "desativado(s)" : "ativado(s)"}`;
        } else if (action === "remove") {
            let removedClips = 0;
            let removedMarkers = 0;
            runSequenceIndexBatch(TIMELINE_STATE, () => {
                removedClips = removeClipsFromTimeline(TIMELINE_STATE, clipIds).removed;
                removedMarkers = removeMarkers(TIMELINE_STATE, markerRows.map(r => r.targetId)).removed;
            });
            message = `Removidos: ${removedClips} clipe(s), ${removedMarkers} marcador(es)`;
        } else if (action === "remove-flash") {
            const ids = clipRows.filter(r => r.flags?.flashFrame).map(r => this._rawClipId(r.targetId));
            const res = removeFlashFrames(TIMELINE_STATE, ids);
            message = `${res.removed} flash frame(s) removido(s) em ripple`;
        } else if (action === "join-through") {
            const pairs = clipRows.filter(r => r.throughEdit).map(r => r.throughEdit);
            const res = joinThroughEdits(TIMELINE_STATE, pairs);
            message = `${res.joined} corte(s) inútil(eis) unido(s)`;
        } else if (action === "close-gaps") {
            const gaps = rows.filter(r => r.entryType === "gap" && r.gap).map(r => r.gap);
            const res = closeMicroGaps(TIMELINE_STATE, gaps);
            message = `${res.closed} gap(s) fechado(s)`;
        } else if (action === "todo-done" || action === "todo-open") {
            const todos = markerRows.filter(r => r.flags?.todo);
            runSequenceIndexBatch(TIMELINE_STATE, () => {
                todos.forEach(r => setTodoCompleted(TIMELINE_STATE, r.targetId, action === "todo-done"));
            });
            message = `${todos.length} To-Do(s) ${action === "todo-done" ? "concluído(s)" : "reaberto(s)"}`;
        } else if (action === "clear") {
            this.clearChecked();
            return;
        } else {
            return;
        }

        this._checkedGapIds.clear();
        this.render({ force: true });
        if (message) this._toast(`${message} · Ctrl+Z desfaz`);
    }

    _renderBatchBar() {
        const bar = this._el("#seq-index-batch-bar");
        if (!bar) return;
        const { rows, scope } = this._getBatchTargets();
        const show = this.filter !== "conferir" && ((scope === "selected" && rows.length >= 2) || (scope === "filtered" && rows.length > 0));
        if (!show) {
            bar.hidden = true;
            bar.innerHTML = "";
            return;
        }
        const clipRows = rows.filter(r => r.entryType === "clip");
        const flashCount = clipRows.filter(r => r.flags?.flashFrame).length;
        const throughCount = clipRows.filter(r => r.throughEdit).length;
        const gapCount = rows.filter(r => r.entryType === "gap").length;
        const todoRows = rows.filter(r => r.entryType === "marker" && r.flags?.todo);
        const markerCount = rows.filter(r => r.entryType === "marker").length;
        const allDisabled = clipRows.length > 0 && clipRows.every(r => r.flags?.disabledClip);

        const btn = (action, icon, label, tooltip) =>
            `<button type="button" class="seq-index-batch-btn" data-seq-batch="${action}" data-tooltip="${escapeHtml(tooltip)}"><i class="fa-solid ${icon}"></i><span>${escapeHtml(label)}</span></button>`;

        const parts = [];
        parts.push(`<span class="seq-index-batch-count">${rows.length} ${scope === "filtered" ? "filtrados" : "selecionados"}</span>`);
        if (clipRows.length > 0) {
            parts.push(`<select class="nle-select seq-index-batch-color" data-seq-batch-color data-tooltip="Aplicar rótulo de cor aos clipes">
                <option value="">Cor…</option>
                <option value="none">Sem cor</option>
                ${CLIP_COLOR_LABELS.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join("")}
            </select>`);
            parts.push(allDisabled
                ? btn("enable", "fa-eye", "Ativar", "Reativar os clipes (e áudio vinculado)")
                : btn("disable", "fa-eye-slash", "Desativar", "Desativar os clipes (e áudio vinculado)"));
        }
        if (flashCount > 0) parts.push(btn("remove-flash", "fa-bolt", `Flash (${flashCount})`, "Remover flash frames em ripple, fechando o buraco"));
        if (throughCount > 0) parts.push(btn("join-through", "fa-link", `Unir (${throughCount})`, "Unir cortes inúteis (through edits)"));
        if (gapCount > 0) parts.push(btn("close-gaps", "fa-compress", `Gaps (${gapCount})`, "Fechar micro-gaps em ripple"));
        if (todoRows.length > 0) {
            const anyPending = todoRows.some(r => !r.completed);
            parts.push(anyPending
                ? btn("todo-done", "fa-square-check", "Concluir", "Marcar To-Dos como concluídos")
                : btn("todo-open", "fa-square", "Reabrir", "Reabrir To-Dos"));
        }
        if (clipRows.length > 0 || markerCount > 0) parts.push(btn("remove", "fa-trash-can", "Remover", "Remover da timeline (lift, mantém o espaço)"));
        if (scope === "selected") parts.push(btn("clear", "fa-xmark", "", "Limpar seleção"));

        bar.innerHTML = parts.join("");
        bar.hidden = false;
    }

    _bindStateEvents() {
        if (this._listenersBound || typeof STATE === "undefined" || !STATE || typeof STATE.on !== "function") {
            return;
        }
        this._listenersBound = true;

        const schedule = () => this.scheduleRefresh();
        [
            "timelineCutsUpdated",
            "timelineTracksChanged",
            "timelineMarkersChanged",
            "timelineTransitionsChanged",
            "timelineAvisosChanged",
            "timelineFpsChanged",
            "timelinePropertiesChanged",
            "timelineRestored",
            "activeSequenceChanged",
            "videosUpdated",
            "photosUpdated"
        ].forEach(evt => STATE.on(evt, schedule));

        STATE.on("timelineSelectionChanged", (selectedClipId) => {
            // Salto disparado pelo próprio Índice (ex.: To-Do/marcador sobre um clipe):
            // a timeline seleciona o clipe sob a agulha, mas a linha ativa continua a escolhida.
            if (selectedClipId && !this._jumping) {
                this.selectedRowId = `clip:${String(selectedClipId)}`;
            }
            this._syncSelectionClasses();
            this._renderBatchBar();
        });

        STATE.on("timelinePlayheadChanged", (frame) => {
            if (!this.isVisible()) return;
            this.updatePlayheadHighlight(frame, { scroll: this.followPlayhead });
        });

        STATE.on("rightTabChanged", (tab) => {
            if (tab === "index") {
                this.render({ force: true });
            }
        });
    }

    _syncClearSearchBtn() {
        const btn = this._el("#btn-seq-index-clear-search");
        if (btn) {
            btn.style.display = this.query ? "inline-flex" : "none";
        }
    }

    _syncFollowButton() {
        const btn = this._el("#btn-seq-index-follow");
        if (btn) {
            btn.classList.toggle("toggle-on", Boolean(this.followPlayhead));
        }
    }

    scheduleRefresh() {
        this._dirty = true;
        this._agendarContador();
        if (!this.isVisible()) return;
        if (this._rafPending) return;
        this._rafPending = true;
        const scheduleFn = typeof requestAnimationFrame === "function"
            ? requestAnimationFrame
            : (cb) => setTimeout(cb, 16);
        scheduleFn(() => {
            this._rafPending = false;
            if (this.isVisible()) {
                this.render({ force: true });
            }
        });
    }

    /** O número no ícone vale mesmo com o Índice fechado. Espera a edição assentar para não pesar no arraste. */
    _agendarContador() {
        clearTimeout(this._contadorTimer);
        this._contadorTimer = setTimeout(() => this._atualizarContador(), 200);
        this._contadorTimer?.unref?.(); // em Node (autotestes) não segura o processo
    }

    _atualizarContador(total = contarAvisosPendentes(TIMELINE_STATE)) {
        if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
        document.querySelectorAll('.tab-btn[data-right-tab="index"], .tab-btn[data-guest-tab="index"]').forEach(btn => {
            let num = btn.querySelector(".seq-index-tab-count");
            if (total === 0) {
                num?.remove();
                return;
            }
            if (!num) {
                num = document.createElement("span");
                num.className = "seq-index-tab-count";
                btn.appendChild(num);
            }
            num.textContent = total > 99 ? "99+" : String(total);
            num.setAttribute("aria-label", `${total} para conferir`);
        });
    }

    onPopoutReady(_win) {
        this.render({ force: true });
    }

    _syncTrackSelectOptions() {
        const trackSelect = this._el("#seq-index-track-filter");
        if (!trackSelect) return;

        const tracks = Array.isArray(TIMELINE_STATE?.tracks) ? TIMELINE_STATE.tracks : [];
        const options = [{ value: "all", label: "Todas as pistas" }];
        const seen = new Set(["all"]);

        for (const tr of tracks) {
            if (!tr || !tr.id || seen.has(tr.id)) continue;
            seen.add(tr.id);
            options.push({
                value: tr.id,
                label: tr.name && tr.name !== tr.id ? `${tr.id} · ${tr.name}` : tr.id
            });
        }

        const hasRulerMarker = this._allRows.some(r => r.trackId === "RÉGUA");
        if (hasRulerMarker && !seen.has("RÉGUA")) {
            seen.add("RÉGUA");
            options.push({ value: "RÉGUA", label: "RÉGUA · Marcadores" });
        }

        for (const row of this._allRows) {
            if (row.trackId && !seen.has(row.trackId)) {
                seen.add(row.trackId);
                options.push({ value: row.trackId, label: row.trackId });
            }
        }

        if (!seen.has(this.trackFilter)) {
            this.trackFilter = "all";
        }

        const signature = options.map(o => `${o.value}:${o.label}`).join("|");
        if (trackSelect.dataset.optionsSig !== signature) {
            trackSelect.innerHTML = options
                .map(o => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`)
                .join("");
            trackSelect.dataset.optionsSig = signature;
        }
        trackSelect.value = this.trackFilter;
    }

    _renderFilterChips() {
        const chipsBox = this._el("#seq-index-filter-chips");
        if (!chipsBox) return;

        chipsBox.innerHTML = FILTER_DEFS.map(def => {
            const count = this._summary[def.countKey] ?? 0;
            const isActive = this.filter === def.id;
            const soVistos = def.id === "conferir" && this._avisoRows.length > 0;
            if (def.hideWhenZero && count === 0 && !isActive && !soVistos) return "";
            const hasAlertCount = Boolean(def.alertChip && count > 0);
            const cls = [
                "seq-index-chip",
                isActive ? "is-active" : "",
                hasAlertCount ? "has-alerts" : ""
            ].filter(Boolean).join(" ");
            return `<button type="button" class="${cls}" data-seq-filter="${escapeHtml(def.id)}">
                <span>${escapeHtml(def.label)}</span>
                <span class="seq-index-chip-count">${count}</span>
            </button>`;
        }).join("");
    }

    _renderMetaBar() {
        const metaEl = this._el("#seq-index-meta-bar");
        if (!metaEl) return;
        if (this.filter === "conferir") {
            const vistos = this._avisoRows.filter(r => r.aviso.visto).length;
            metaEl.innerHTML = `<span class="seq-index-meta-counts">${this._summary.conferir} para conferir · ${vistos} ${vistos === 1 ? "visto" : "vistos"}</span>`;
            return;
        }
        const seqName = TIMELINE_STATE?.name || "Sequência Principal";
        const fps = Number(TIMELINE_STATE?.fps) || 24;
        const shown = this._filteredRows.length;
        const total = this._allRows.length;
        const alerts = this._summary.alerts;
        const dur = computeFilteredDuration(this._filteredRows, fps);

        metaEl.innerHTML = `
            <span class="seq-index-meta-seq" data-tooltip="${escapeHtml(seqName)}">${escapeHtml(seqName)} · ${fps} fps</span>
            <span class="seq-index-meta-counts">${shown} de ${total} ${total === 1 ? "item" : "itens"}${dur.clips > 0 ? ` · <span class="seq-index-meta-dur" data-tooltip="Duração líquida dos clipes filtrados (V+A vinculados contam uma vez)">Σ ${escapeHtml(dur.timecode)}</span>` : ""}${alerts > 0 ? ` · <span class="seq-index-meta-alert">${alerts} ${alerts === 1 ? "alerta" : "alertas"}</span>` : ""}</span>
        `;
    }

    _buildRowTooltip(row) {
        const parts = [
            `#${row.index} ${row.typeLabel}: ${row.name}`,
            `Pista: ${row.trackId} (${row.trackName})`,
            `Timeline: ${row.timelineInTc} → ${row.timelineOutTc} (${row.durationTc}, ${row.durationFrames}f)`
        ];
        if (row.sourceInTc && row.sourceInTc !== "—") {
            parts.push(`Fonte: ${row.sourceInTc} → ${row.sourceOutTc}`);
        }
        if (row.colorName) {
            parts.push(`Cor: ${row.colorName}`);
        }
        if (row.badges && row.badges.length > 0) {
            parts.push(`Status: ${row.badges.map(b => b.text).join(", ")}`);
        }
        if (row.notes) {
            parts.push(row.notes);
        }
        parts.push("Clique: saltar · Ctrl/Shift+clique: selecionar vários");
        return parts.join(" | ");
    }

    _renderRowActions(row) {
        if (row.entryType === "gap") {
            return `<button type="button" class="seq-index-row-action" data-seq-row-action="close-gap" data-tooltip="Fechar gap em ripple"><i class="fa-solid fa-compress"></i> Fechar</button>`;
        }
        if (row.entryType === "clip" && row.throughEdit) {
            return `<button type="button" class="seq-index-row-action" data-seq-row-action="join-through" data-tooltip="Unir com o clipe anterior (sem mudança de quadro)"><i class="fa-solid fa-link"></i> Unir</button>`;
        }
        const cor = row.entryType === "clip" ? row.colorStatus : null;
        if (cor && cor.action === "cor-regenerar") {
            return `<button type="button" class="seq-index-row-action" data-seq-row-action="cor-regenerar" data-tooltip="${escapeHtml(cor.tooltip)}"><i class="fa-solid fa-rotate"></i> Refazer proxy</button>`;
        }
        if (cor && cor.action === "cor-hdr-ligar") {
            return `<button type="button" class="seq-index-row-action" data-seq-row-action="cor-hdr-ligar" data-tooltip="${escapeHtml(cor.tooltip)} Clique para voltar a converter."><i class="fa-solid fa-sun"></i> Converter</button>`;
        }
        if (cor && cor.action === "cor-hdr-desligar") {
            return `<button type="button" class="seq-index-row-action" data-seq-row-action="cor-hdr-desligar" data-tooltip="${escapeHtml(cor.tooltip)} Clique para desligar a conversão desta mídia."><i class="fa-solid fa-power-off"></i></button>`;
        }
        return "";
    }

    _renderThumb(row, fps) {
        if (!this.columns.thumb) return "";
        let inner = "";
        if (row.entryType === "clip" && (row.mediaKind === "video" || row.mediaKind === "audio") && row.videoId !== null && row.videoId !== undefined && !row.flags?.offline) {
            const sec = Math.max(0, (Number(row.sourceInFrame) || 0) / fps).toFixed(3);
            inner = `<img class="seq-index-thumb" src="/api/video/${encodeURIComponent(row.videoId)}/thumbnail-at?time=${sec}&quality=low" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'">`;
        }
        return `<td class="col-thumb">${inner}</td>`;
    }

    _renderTable() {
        const wrapper = this._el("#seq-index-table-wrapper");
        if (!wrapper) return;

        if (this.filter === "conferir") {
            this._renderConferir(wrapper);
            return;
        }

        if (this._allRows.length === 0) {
            wrapper.innerHTML = `
                <div class="empty-state seq-index-empty">
                    <i class="fa-solid fa-table-list"></i>
                    <p>Nenhum clipe, transição ou marcador na sequência atual.</p>
                </div>`;
            return;
        }

        if (this._filteredRows.length === 0) {
            wrapper.innerHTML = `
                <div class="empty-state seq-index-empty">
                    <i class="fa-solid fa-filter-circle-xmark"></i>
                    <p>Nenhum item corresponde aos filtros aplicados.</p>
                </div>`;
            return;
        }

        const fps = Number(TIMELINE_STATE?.fps) || 24;
        const playhead = Number(TIMELINE_STATE?.playheadFrame) || 0;
        const selectedTransId = TIMELINE_STATE?.selectedTransitionId ? String(TIMELINE_STATE.selectedTransitionId) : null;
        const snap = this._selectionSnapshot();

        const rowsHtml = this._filteredRows.map(row => {
            const checked = this.isRowChecked(row, snap);
            const isSelected = (
                row.id === this.selectedRowId ||
                checked ||
                (row.entryType === "transition" && selectedTransId && row.targetId === selectedTransId)
            );
            const atPlayhead = this._isFrameOnRow(playhead, row);
            const rowClasses = [
                "seq-index-row",
                `kind-${row.entryType}`,
                row.flags?.hasAlert ? "has-alert" : "",
                row.flags?.todoPending ? "is-todo-pending" : "",
                row.completed ? "is-todo-done" : "",
                isSelected ? "is-selected" : "",
                checked ? "is-checked" : "",
                atPlayhead ? "is-at-playhead" : ""
            ].filter(Boolean).join(" ");

            const swatchHtml = row.colorHex
                ? `<span class="seq-index-swatch" style="background-color: ${escapeHtml(row.colorHex)};"></span>`
                : `<span class="seq-index-swatch is-empty"></span>`;

            const checkHtml = isCheckableRow(row)
                ? `<input type="checkbox" class="seq-index-check" tabindex="-1" ${checked ? "checked" : ""} aria-label="Selecionar item ${row.index}">`
                : "";

            const trackToneClass = `track-${row.trackKind || "video"}`;
            let typeIcon;
            if (row.entryType === "marker") {
                typeIcon = row.flags?.todo
                    ? `<button type="button" class="seq-index-todo-toggle" data-seq-row-action="toggle-todo" data-tooltip="${row.completed ? "Reabrir To-Do" : "Concluir To-Do (Espaço)"}"><i class="fa-${row.completed ? "solid fa-square-check" : "regular fa-square"}"></i></button>`
                    : `<i class="fa-solid fa-bookmark seq-index-kind-icon"></i>`;
            } else if (row.entryType === "gap") {
                typeIcon = `<i class="fa-solid fa-arrows-left-right-to-line seq-index-kind-icon"></i>`;
            } else if (row.entryType === "transition") {
                typeIcon = `<i class="fa-solid fa-wand-sparkles seq-index-kind-icon"></i>`;
            } else if (row.mediaKind === "photo") {
                typeIcon = `<i class="fa-regular fa-image seq-index-kind-icon"></i>`;
            } else if (row.mediaKind === "text") {
                typeIcon = `<i class="fa-solid fa-font seq-index-kind-icon"></i>`;
            } else if (row.mediaKind === "audio") {
                typeIcon = `<i class="fa-solid fa-volume-high seq-index-kind-icon"></i>`;
            } else {
                typeIcon = `<i class="fa-solid fa-film seq-index-kind-icon"></i>`;
            }

            const badgesHtml = (row.badges || []).map(b => {
                const cls = `seq-index-badge is-${escapeHtml(b.kind)} tone-${escapeHtml(b.tone)}${b.action ? " is-clickable" : ""}`;
                const tip = b.tooltip ? ` data-tooltip="${escapeHtml(b.tooltip)}"` : "";
                if (b.action) {
                    return `<button type="button" class="${cls}" data-seq-row-action="${escapeHtml(b.action)}"${tip}>${escapeHtml(b.text)}</button>`;
                }
                return `<span class="${cls}"${tip}>${escapeHtml(b.text)}</span>`;
            }).join("");

            const notesHtml = row.notes
                ? `<span class="seq-index-notes">${escapeHtml(row.notes)}</span>`
                : "";

            const actionsHtml = this._renderRowActions(row);

            const durLabel = row.entryType === "marker"
                ? "0f"
                : `${row.durationFrames}f`;

            return `
                <tr class="${rowClasses}"
                    data-row-id="${escapeHtml(row.id)}"
                    data-entry-type="${escapeHtml(row.entryType)}"
                    data-in-frame="${row.timelineInFrame}"
                    data-out-frame="${row.timelineOutFrame}"
                    data-cut-frame="${row.cutFrame ?? row.timelineInFrame}"
                    data-tooltip="${escapeHtml(this._buildRowTooltip(row))}">
                    <td class="col-idx"><div class="seq-index-idx-cell">${checkHtml}${swatchHtml}<span>${row.index}</span></div></td>
                    ${this._renderThumb(row, fps)}
                    <td class="col-track"><span class="seq-index-track-pill ${trackToneClass}">${escapeHtml(row.trackId)}</span></td>
                    <td class="col-name">
                        <div class="seq-index-item-main">
                            ${typeIcon}
                            <span class="seq-index-item-title">${escapeHtml(row.name)}</span>
                        </div>
                        ${(badgesHtml || notesHtml || actionsHtml) ? `<div class="seq-index-item-sub">${badgesHtml}${actionsHtml}${notesHtml}</div>` : ""}
                    </td>
                    <td class="col-in"><span class="seq-index-tc">${escapeHtml(row.timelineInTc)}</span></td>
                    <td class="col-out"><span class="seq-index-tc">${escapeHtml(row.timelineOutTc)}</span></td>
                    <td class="col-dur">
                        <span class="seq-index-tc">${escapeHtml(row.durationTc)}</span>
                        <span class="seq-index-frames">${escapeHtml(durLabel)}</span>
                    </td>
                    <td class="col-source"><span class="seq-index-tc">${escapeHtml(row.sourceInTc)} → ${escapeHtml(row.sourceOutTc)}</span></td>
                </tr>`;
        }).join("");

        wrapper.innerHTML = `
            <table class="seq-index-table">
                <thead>
                    <tr>
                        <th class="col-idx">#</th>
                        ${this.columns.thumb ? `<th class="col-thumb"></th>` : ""}
                        <th class="col-track">Pista</th>
                        <th class="col-name">Item</th>
                        <th class="col-in">IN</th>
                        <th class="col-out">OUT</th>
                        <th class="col-dur">Duração</th>
                        <th class="col-source">Fonte</th>
                    </tr>
                </thead>
                <tbody>${rowsHtml}</tbody>
            </table>`;
    }

    /** Lista "Para conferir": um item por problema, com a frase inteira; os vistos ficam recolhidos no fim. */
    _renderConferir(wrapper) {
        const casam = this._avisosFiltrados();
        const vistos = casam.filter(r => r.aviso.visto);
        const pendentes = casam.filter(r => !r.aviso.visto);
        const playhead = Number(TIMELINE_STATE?.playheadFrame) || 0;
        const linha = (row) => {
            const visto = row.aviso.visto;
            const quando = textoQuando(row.aviso.quando);
            const classes = [
                "seq-index-row", "kind-aviso",
                visto ? "is-visto" : "",
                row.id === this.selectedRowId ? "is-selected" : "",
                this._isFrameOnRow(playhead, row) ? "is-at-playhead" : ""
            ].filter(Boolean).join(" ");
            return `
                <tr class="${classes}"
                    data-row-id="${escapeHtml(row.id)}"
                    data-entry-type="aviso"
                    data-in-frame="${row.timelineInFrame}"
                    data-out-frame="${row.timelineOutFrame}">
                    <td>
                        <div class="seq-index-aviso-topo">
                            <span class="seq-index-track-pill track-${escapeHtml(row.trackKind || "video")}">${escapeHtml(row.trackId)}</span>
                            <span class="seq-index-item-title">${escapeHtml(row.name)}</span>
                            <span class="seq-index-tc">${escapeHtml(row.timelineInTc)}</span>
                            <button type="button" class="seq-index-row-action" data-seq-row-action="aviso-visto" aria-label="${visto ? "Voltar para a lista" : "Marcar como visto"}" data-tooltip="${visto ? "Voltar para a lista" : "Marcar como visto (Espaço)"}"><i class="fa-solid ${visto ? "fa-rotate-left" : "fa-check"}"></i></button>
                        </div>
                        <div class="seq-index-aviso-frase">${escapeHtml(row.notes)}</div>
                        ${quando ? `<div class="seq-index-aviso-quando">${escapeHtml(quando)}</div>` : ""}
                    </td>
                </tr>`;
        };
        const vazio = casam.length === 0 && this._avisoRows.length > 0
            ? "Nenhum item corresponde à busca ou à pista escolhida."
            : "Nada para conferir.";
        const partes = [];
        if (pendentes.length === 0) {
            partes.push(`<div class="empty-state seq-index-empty"><i class="fa-solid fa-circle-check"></i><p>${vazio}</p></div>`);
        }
        const linhas = pendentes.map(linha);
        if (vistos.length > 0) {
            linhas.push(`<tr class="seq-index-vistos"><td><button type="button" data-seq-vistos aria-expanded="${this._vistosAbertos}"><i class="fa-solid fa-chevron-${this._vistosAbertos ? "down" : "right"}"></i> Vistos (${vistos.length})</button></td></tr>`);
            if (this._vistosAbertos) linhas.push(...vistos.map(linha));
        }
        if (linhas.length > 0) partes.push(`<table class="seq-index-table is-conferir"><tbody>${linhas.join("")}</tbody></table>`);
        wrapper.innerHTML = partes.join("");
    }

    _avisosFiltrados() {
        return filterSequenceIndexRows(this._avisoRows, {
            query: this.query,
            trackFilter: this.trackFilter,
            colorFilter: this.colorFilter
        });
    }

    _isFrameOnRow(frame, row) {
        const f = Number(frame) || 0;
        if (row.entryType === "marker") {
            return f === row.timelineInFrame;
        }
        if (row.entryType === "transition") {
            return f >= row.timelineInFrame && f <= Math.max(row.timelineInFrame, row.timelineOutFrame);
        }
        return f >= row.timelineInFrame && f < Math.max(row.timelineInFrame + 1, row.timelineOutFrame);
    }

    _syncSelectionClasses() {
        const wrapper = this._el("#seq-index-table-wrapper");
        if (!wrapper) return;
        const selectedTransId = TIMELINE_STATE?.selectedTransitionId ? String(TIMELINE_STATE.selectedTransitionId) : null;
        const snap = this._selectionSnapshot();

        wrapper.querySelectorAll("tr.seq-index-row").forEach(tr => {
            const rowId = tr.dataset.rowId || "";
            const row = this._findRow(rowId);
            const checked = row ? this.isRowChecked(row, snap) : false;
            const [entryType, ...rest] = rowId.split(":");
            const targetId = rest.join(":");
            const active = (
                rowId === this.selectedRowId ||
                checked ||
                (entryType === "transition" && selectedTransId && targetId === selectedTransId)
            );
            tr.classList.toggle("is-selected", Boolean(active));
            tr.classList.toggle("is-checked", Boolean(checked));
            const box = tr.querySelector("input.seq-index-check");
            if (box) box.checked = Boolean(checked);
        });
    }

    updatePlayheadHighlight(frame, { scroll = false } = {}) {
        const wrapper = this._el("#seq-index-table-wrapper");
        if (!wrapper) return;
        const f = Number(frame) || 0;
        let firstActive = null;

        wrapper.querySelectorAll("tr.seq-index-row").forEach(tr => {
            const entryType = tr.dataset.entryType || "clip";
            const inF = Number(tr.dataset.inFrame) || 0;
            const outF = Number(tr.dataset.outFrame) || 0;
            let active = false;
            if (entryType === "marker") active = f === inF;
            else if (entryType === "transition") active = f >= inF && f <= Math.max(inF, outF);
            else active = f >= inF && f < Math.max(inF + 1, outF);

            tr.classList.toggle("is-at-playhead", active);
            if (active && !firstActive) firstActive = tr;
        });

        if (scroll && firstActive && typeof firstActive.scrollIntoView === "function") {
            firstActive.scrollIntoView({ block: "nearest" });
        }
    }

    render({ force = false } = {}) {
        if (!this.container) return;
        if (!force && !this.isVisible() && !this._dirty) return;

        this._allRows = buildSequenceIndexRows(TIMELINE_STATE, STATE);
        this._summary = computeSequenceIndexSummary(this._allRows);
        this._avisoRows = buildAvisoRows(TIMELINE_STATE);
        this._summary.conferir = this._avisoRows.filter(r => !r.aviso.visto).length;
        this._atualizarContador(this._summary.conferir);
        const liveGapIds = new Set(this._allRows.filter(r => r.entryType === "gap").map(r => r.id));
        this._checkedGapIds.forEach(id => { if (!liveGapIds.has(id)) this._checkedGapIds.delete(id); });
        this._syncTrackSelectOptions();
        if (this.filter === "conferir") {
            // Na ordem da tela: pendentes primeiro e, se abertos, os vistos
            const casam = this._avisosFiltrados();
            this._filteredRows = [
                ...casam.filter(r => !r.aviso.visto),
                ...(this._vistosAbertos ? casam.filter(r => r.aviso.visto) : [])
            ];
        } else {
            this._filteredRows = filterSequenceIndexRows(this._allRows, {
                query: this.query,
                filter: this.filter,
                trackFilter: this.trackFilter,
                colorFilter: this.colorFilter
            });
        }
        this._renderFilterChips();
        this._renderMetaBar();
        this._renderTable();
        this._renderBatchBar();
        this._dirty = false;
    }

    downloadCSV() {
        const rows = this._filteredRows.length > 0 || this.query || this.filter !== "all" || this.trackFilter !== "all" || this.colorFilter !== "all"
            ? this._filteredRows
            : this._allRows;
        const seqName = TIMELINE_STATE?.name || "Sequência Principal";
        const csvText = exportSequenceIndexToCSV(rows, { name: seqName, fps: TIMELINE_STATE?.fps || 24 });

        if (typeof Blob !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
            const doc = this.container?.ownerDocument || (typeof document !== "undefined" ? document : null);
            if (doc && doc.body) {
                const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
                const url = URL.createObjectURL(blob);
                const link = doc.createElement("a");
                const stamp = new Date().toISOString().slice(0, 10);
                link.href = url;
                link.download = `indice_${sanitizeFilenameSlug(seqName)}_${stamp}.csv`;
                link.style.display = "none";
                doc.body.appendChild(link);
                link.click();
                link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            }
        }

        this._toast(`CSV exportado (${rows.length} ${rows.length === 1 ? "item" : "itens"})`);
        return csvText;
    }
}

export function initSequenceIndex() {
    const instance = new SequenceIndex();
    if (typeof window !== "undefined") {
        window.SEQUENCE_INDEX = instance;
    }
    return instance;
}
