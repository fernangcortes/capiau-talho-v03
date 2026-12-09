// Edicao interativa e desenho de faixas de automacao de volume na timeline (CapIAu-Talho).
// Logica isolada para manter hooks minimos em timelineInteraction.js e timelineRenderer.js.

import {
    PISO_DB,
    amostrar,
    normalizar,
    ganhoParaDb,
    dbParaGanho,
} from "./automacaoFaixa.js";
import { themeColor } from "./themeTokens.js";

export const RAIO_NO_FAIXA = 7;
export const TOLERANCIA_LINHA_FAIXA = 5;
export const PASSO_DB_ARRASTE = 0.5;
export const PASSO_DB_FINO = 0.1;
export const FATOR_VELOCIDADE_FINO_Y = 0.20;
export const FATOR_VELOCIDADE_FINO_X = 0.25;
const LIMIAR_TRAVA_EIXO_PX = 4;

const EPS_TEMPO = 1e-6;

function _clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
}

function _clipDurS(cut, fps) {
    const fpsVal = Number(fps) > 0 ? Number(fps) : 24;
    const durFrames = (cut?.outFrame || 0) - (cut?.inFrame || 0);
    if (durFrames > 0) return durFrames / fpsVal;
    const durSec = Number(cut?.duration_s ?? cut?.duration);
    return Number.isFinite(durSec) && durSec > 0 ? durSec : 0;
}

function _clipStartFrame(cut, fps) {
    const fpsVal = Number(fps) > 0 ? Number(fps) : 24;
    if (cut && cut.timelineStartFrame !== undefined && cut.timelineStartFrame !== null) {
        return Number(cut.timelineStartFrame) || 0;
    }
    return Math.round(((cut && cut.timeline_start) || 0) * fpsVal);
}

/**
 * Geometria vertical util da faixa de volume dentro do bloco do clipe.
 * 0 dB fica a ~80% da altura util (20% abaixo do topo util), preservando espaco
 * para o rotulo do clipe e alcas de fade sem colisao.
 */
export function faixaGeometriaVertical(clipY, clipHeight) {
    const padBase = Math.min(6, Math.max(2, Math.floor(clipHeight * 0.08)));
    const padTopo = clipHeight >= 44 ? Math.min(18, Math.floor(clipHeight * 0.30)) : padBase;
    const yTopo = clipY + padTopo;
    const yBase = clipY + clipHeight - padBase;
    const alturaUtil = Math.max(4, yBase - yTopo);
    const yZeroDb = yBase - 0.80 * alturaUtil;
    return { yTopo, yBase, alturaUtil, yZeroDb };
}

/** Converte ganho linear [0, 1] para coordenada Y no clipe (eixo dB: -60..0 dB, 0 dB a ~80%). */
export function ganhoParaY(ganho, clipY, clipHeight) {
    const { yBase, yZeroDb } = faixaGeometriaVertical(clipY, clipHeight);
    const g = Number.isFinite(ganho) ? _clamp(ganho, 0.0, 1.0) : 1.0;
    if (g <= 1e-6) return yBase;
    const db = _clamp(ganhoParaDb(g), PISO_DB, 0.0);
    const frac = (db - PISO_DB) / (0.0 - PISO_DB);
    return yBase - frac * (yBase - yZeroDb);
}

/**
 * Converte coordenada Y no clipe para ganho linear [0, 1] usando eixo em dB (-60..0 dB).
 * Aceita opcoes.passoDb (ex.: 0.5) ou numero direto para quantizacao durante arraste.
 */
export function yParaGanho(y, clipY, clipHeight, opcoes = {}) {
    const { yBase, yZeroDb } = faixaGeometriaVertical(clipY, clipHeight);
    const span = Math.max(1e-6, yBase - yZeroDb);
    const frac = _clamp((yBase - y) / span, 0.0, 1.0);
    if (frac <= 0.0) return 0.0;

    let db = PISO_DB + frac * (0.0 - PISO_DB);
    const passoDb = typeof opcoes === "number"
        ? opcoes
        : (opcoes && Number.isFinite(opcoes.passoDb) ? opcoes.passoDb : 0);
    if (passoDb > 0) {
        db = Math.round(db / passoDb) * passoDb;
        db = _clamp(db, PISO_DB, 0.0);
    }
    if (db <= PISO_DB + 1e-9 && y >= yBase - 0.5) return 0.0;
    return _clamp(dbParaGanho(db), 0.0, 1.0);
}

function _formatarDb(ganho, casas = 1) {
    const g = Number(ganho);
    if (!Number.isFinite(g) || g <= 1e-6) return "-∞ dB";
    const db = Math.max(PISO_DB, Math.min(0.0, ganhoParaDb(g)));
    const dec = Math.max(0, Math.min(2, Number(casas) || 1));
    const limiarZero = dec >= 2 ? 0.005 : 0.05;
    const txt = (Math.abs(db) < limiarZero ? 0 : db).toFixed(dec);
    return `${txt} dB`;
}

function _rotuloModoArraste(modos) {
    if (!modos || typeof modos !== "object") return "";
    const tags = [];
    if (modos.fine) tags.push("Fino");
    if (modos.lockedAxis === "y") tags.push("Só dB");
    else if (modos.lockedAxis === "x") tags.push("Só Tempo");
    if (modos.free) tags.push("Livre");
    return tags.length > 0 ? ` · ${tags.join(" · ")}` : "";
}

/**
 * Desenha a pilula flutuante de leitura dB / modo de arraste na camada superior da timeline
 * (sem recorte de clipe), respeitando os limites uteis do viewport.
 */
export function desenharPilulaFaixaVolume(ctx, pilula, viewport = null) {
    if (!ctx || !pilula || !pilula.texto) return;
    const texto = String(pilula.texto);
    const clipRect = pilula.clipRect || { x: 0, y: 0, w: 400, h: 100 };

    ctx.save();
    ctx.font = "600 10px 'Outfit', 'Inter', monospace";
    const textW = ctx.measureText ? (ctx.measureText(texto).width || texto.length * 6) : texto.length * 6;
    const padX = 6;
    const boxW = Math.ceil(textW + padX * 2);
    const boxH = 18;

    const minX = viewport && Number.isFinite(viewport.width) ? 6 : clipRect.x + 2;
    const maxX = viewport && Number.isFinite(viewport.width)
        ? Math.max(minX, viewport.width - boxW - 6)
        : Math.max(minX, clipRect.x + clipRect.w - boxW - 2);
    const minY = viewport && Number.isFinite(viewport.rulerHeight)
        ? viewport.rulerHeight + 4
        : clipRect.y + 2;
    const maxY = viewport && Number.isFinite(viewport.height)
        ? Math.max(minY, viewport.height - boxH - 6)
        : Math.max(minY, clipRect.y + clipRect.h - boxH - 2);

    let rx = pilula.px + 10;
    if (rx + boxW > maxX + 2 && pilula.px - boxW - 10 >= minX) {
        rx = pilula.px - boxW - 10;
    }
    rx = _clamp(rx, minX, maxX);

    let ry = pilula.py - boxH - 8;
    if (ry < minY) {
        ry = _clamp(pilula.py + 10, minY, maxY);
    } else {
        ry = _clamp(ry, minY, maxY);
    }

    ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
    ctx.shadowBlur = 6;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 2;

    ctx.fillStyle = themeColor("surface-0", "rgba(12, 14, 20, 0.96)");
    ctx.strokeStyle = pilula.isFine ? "rgba(56, 189, 248, 0.92)" : "rgba(250, 204, 21, 0.90)";
    ctx.lineWidth = 1;
    if (typeof ctx.roundRect === "function") {
        ctx.beginPath();
        ctx.roundRect(rx, ry, boxW, boxH, 3);
        ctx.fill();
        ctx.shadowColor = "transparent";
        ctx.stroke();
    } else {
        ctx.fillRect(rx, ry, boxW, boxH);
        ctx.shadowColor = "transparent";
        ctx.strokeRect(rx, ry, boxW, boxH);
    }

    ctx.fillStyle = "#fef08a";
    ctx.textBaseline = "middle";
    ctx.fillText(texto, rx + padX, ry + boxH / 2);
    ctx.restore();
}

function _construirVerticesVisiveis(pontos, startX, width, clipY, clipHeight, clipDurS) {
    const norm = normalizar(pontos);
    if (!norm.length || clipDurS <= 0) return { norm, vertices: [], nos: [] };

    const xDe = (t) => startX + _clamp(t / clipDurS, 0, 1) * width;
    const yDe = (v) => ganhoParaY(v, clipY, clipHeight);

    const vInicio = amostrar(norm, 0.0, 1.0);
    const vertices = [{ x: startX, y: yDe(vInicio), t: 0.0, value: vInicio }];
    const nos = [];

    let ultimoValor = vInicio;
    let ultimoEasing = norm[0].time_offset_s <= EPS_TEMPO ? (norm[0].easing || "linear") : "linear";

    for (let i = 0; i < norm.length; i++) {
        const p = norm[i];
        if (p.time_offset_s < -EPS_TEMPO || p.time_offset_s > clipDurS + EPS_TEMPO) continue;
        const tClamped = _clamp(p.time_offset_s, 0, clipDurS);
        const px = xDe(tClamped);
        const py = yDe(p.value);
        nos.push({ index: i, ponto: p, px, py, t: tClamped });

        if (tClamped > EPS_TEMPO) {
            if (ultimoEasing === "hold") {
                vertices.push({ x: px, y: yDe(ultimoValor), t: tClamped, value: ultimoValor });
            }
            vertices.push({ x: px, y: py, t: tClamped, value: p.value });
        } else {
            vertices[0] = { x: startX, y: py, t: 0.0, value: p.value };
        }
        ultimoValor = p.value;
        ultimoEasing = p.easing || "linear";
    }

    const vFim = amostrar(norm, clipDurS, 1.0);
    const yFim = yDe(vFim);
    const xFim = startX + width;
    const ult = vertices[vertices.length - 1];
    if (!ult || Math.abs(ult.x - xFim) > 0.25 || Math.abs(ult.y - yFim) > 0.25) {
        if (ultimoEasing === "hold") {
            vertices.push({ x: xFim, y: yDe(ultimoValor), t: clipDurS, value: ultimoValor });
        }
        vertices.push({ x: xFim, y: yFim, t: clipDurS, value: vFim });
    }

    return { norm, vertices, nos };
}

function _distanciaPontoSegmento(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-9) return Math.hypot(px - x1, py - y1);
    const t = _clamp(((px - x1) * dx + (py - y1) * dy) / lenSq, 0, 1);
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/**
 * Desenha a linha de automacao de volume, nos editaveis e curva de referencia
 * do nivelador (quando presente) sobre a waveform de um clipe de audio.
 */
export function desenharFaixaVolume(ctx, cut, startX, clipY, width, clipHeight, fps = 24, estadoInteracao = null, overlayQueue = null) {
    if (!ctx || !cut || width <= 4 || clipHeight < 14) return;
    const clipDurS = _clipDurS(cut, fps);
    if (clipDurS <= 0) return;

    const kfNiv = cut.keyframes && Array.isArray(cut.keyframes.volume_nivelador) ? cut.keyframes.volume_nivelador : null;
    const kfVol = cut.keyframes && Array.isArray(cut.keyframes.volume) ? cut.keyframes.volume : null;

    const estado = estadoInteracao || {};
    const clipIdStr = String(cut.id);
    const isClipHovered = estado.hoveredClipId !== null && estado.hoveredClipId !== undefined && String(estado.hoveredClipId) === clipIdStr;
    const isClipActive = estado.activeClipId !== null && estado.activeClipId !== undefined && String(estado.activeClipId) === clipIdStr;
    const isLineHovered = estado.hoveredLineClipId !== null && estado.hoveredLineClipId !== undefined && String(estado.hoveredLineClipId) === clipIdStr;
    const isCtrlAddHover = estado.ctrlAddHoverClipId !== null && estado.ctrlAddHoverClipId !== undefined && String(estado.ctrlAddHoverClipId) === clipIdStr;

    ctx.save();
    ctx.beginPath();
    ctx.rect(startX - 5, clipY, width + 10, clipHeight);
    ctx.clip();

    // 1. Curva tracejada sutil de referencia do nivelador (nao sobrescreve volume)
    if (kfNiv && kfNiv.length > 0) {
        const { vertices: vNiv } = _construirVerticesVisiveis(kfNiv, startX, width, clipY, clipHeight, clipDurS);
        if (vNiv.length >= 2) {
            ctx.save();
            ctx.beginPath();
            ctx.setLineDash([4, 3]);
            ctx.strokeStyle = "rgba(56, 189, 248, 0.58)";
            ctx.lineWidth = 1.25;
            ctx.moveTo(vNiv[0].x, vNiv[0].y);
            for (let i = 1; i < vNiv.length; i++) {
                ctx.lineTo(vNiv[i].x, vNiv[i].y);
            }
            ctx.stroke();
            ctx.restore();
        }
    }

    // 2. Linha de borracha editavel de cut.keyframes.volume (ou guia sutil em 0 dB quando hovered)
    if (kfVol && kfVol.length > 0) {
        const { vertices, nos } = _construirVerticesVisiveis(kfVol, startX, width, clipY, clipHeight, clipDurS);
        if (vertices.length >= 2) {
            ctx.save();
            ctx.beginPath();
            ctx.strokeStyle = isLineHovered || isClipActive || isCtrlAddHover
                ? "rgba(253, 224, 71, 0.98)"
                : "rgba(250, 204, 21, 0.9)";
            ctx.lineWidth = isLineHovered || isCtrlAddHover ? 2.2 : 1.6;
            ctx.moveTo(vertices[0].x, vertices[0].y);
            for (let i = 1; i < vertices.length; i++) {
                ctx.lineTo(vertices[i].x, vertices[i].y);
            }
            ctx.stroke();
            ctx.restore();
        }

        let rotuloPendente = null;
        for (const no of nos) {
            const isHovered = isClipHovered && estado.hoveredPointIndex === no.index;
            const isSelected = isClipActive && estado.selectedPointIndex === no.index;
            const isDragging = Boolean(estado.dragging && String(estado.dragging.clipId) === clipIdStr && estado.dragging.pointIndex === no.index);
            const destaque = isHovered || isSelected || isDragging;
            const raio = destaque ? 4.8 : 3.4;

            ctx.save();
            ctx.beginPath();
            ctx.arc(no.px, no.py, raio, 0, Math.PI * 2);
            ctx.fillStyle = isSelected || isDragging ? "#ffffff" : "#fef08a";
            ctx.fill();
            ctx.lineWidth = destaque ? 1.8 : 1.2;
            ctx.strokeStyle = isSelected || isDragging ? "#f59e0b" : "#0f172a";
            ctx.stroke();
            ctx.restore();

            if (destaque) {
                rotuloPendente = { no, isDragging };
            }
        }

        if (rotuloPendente) {
            const { no, isDragging } = rotuloPendente;
            const modos = isDragging && estado.dragging ? estado.dragging.modos : null;
            const isFree = Boolean(isDragging && modos && modos.free);
            const isFine = Boolean(isDragging && modos && modos.fine);
            const lockedAxis = isDragging && modos ? (modos.lockedAxis || null) : null;
            const texto = _formatarDb(no.ponto.value, isFree ? 2 : 1) + (isDragging ? _rotuloModoArraste(modos) : "");
            const pilula = {
                tipo: "faixa-volume-db",
                texto,
                px: no.px,
                py: no.py,
                clipRect: { x: startX, y: clipY, w: width, h: clipHeight },
                isDragging,
                isFine,
                lockedAxis,
            };
            if (Array.isArray(overlayQueue)) {
                overlayQueue.push(pilula);
            } else {
                desenharPilulaFaixaVolume(ctx, pilula, null);
            }
        }
    } else if (isClipHovered || estado.showGuideWhenEmpty || isCtrlAddHover) {
        const yZero = ganhoParaY(1.0, clipY, clipHeight);
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = isCtrlAddHover ? "rgba(250, 204, 21, 0.65)" : "rgba(250, 204, 21, 0.32)";
        ctx.lineWidth = isCtrlAddHover ? 1.4 : 1;
        ctx.moveTo(startX + 2, yZero);
        ctx.lineTo(startX + width - 2, yZero);
        ctx.stroke();
        ctx.restore();
    }

    ctx.restore();
}

/**
 * Detecta hit sobre no editavel (raio 7 px) ou segmento da linha de automacao (<= 5 px).
 * Retorna null quando nao ha pontos em cut.keyframes.volume.
 */
export function hitTestFaixaVolume(x, y, cut, geom, fps = 24) {
    if (!cut || !geom) return null;
    const { startX, clipY, width, clipHeight } = geom;
    if (!(width > 2) || clipHeight < 14) return null;
    if (x < startX - RAIO_NO_FAIXA || x > startX + width + RAIO_NO_FAIXA ||
        y < clipY - 4 || y > clipY + clipHeight + 4) {
        return null;
    }

    const kfVol = cut.keyframes && Array.isArray(cut.keyframes.volume) ? cut.keyframes.volume : null;
    if (!kfVol || kfVol.length === 0) return null;

    const clipDurS = _clipDurS(cut, fps);
    if (clipDurS <= 0) return null;

    const { norm, vertices, nos } = _construirVerticesVisiveis(kfVol, startX, width, clipY, clipHeight, clipDurS);

    // 1. Prioriza nos editaveis (raio 7 px)
    let melhorNo = null;
    let melhorDistNo = RAIO_NO_FAIXA + 1e-6;
    for (const no of nos) {
        const d = Math.hypot(x - no.px, y - no.py);
        if (d <= melhorDistNo) {
            melhorDistNo = d;
            melhorNo = no;
        }
    }
    if (melhorNo) {
        return {
            tipo: "ponto",
            index: melhorNo.index,
            ponto: melhorNo.ponto,
            px: melhorNo.px,
            py: melhorNo.py,
            timeOffsetS: melhorNo.ponto.time_offset_s,
            value: melhorNo.ponto.value,
            dist: melhorDistNo,
        };
    }

    // 2. Segmentos da linha (distancia <= 5 px)
    let minSegDist = TOLERANCIA_LINHA_FAIXA + 1e-6;
    let acertouLinha = false;
    for (let i = 0; i < vertices.length - 1; i++) {
        const a = vertices[i];
        const b = vertices[i + 1];
        const d = _distanciaPontoSegmento(x, y, a.x, a.y, b.x, b.y);
        if (d <= minSegDist) {
            minSegDist = d;
            acertouLinha = true;
        }
    }
    if (acertouLinha) {
        const t = _clamp((x - startX) / Math.max(1, width), 0, 1) * clipDurS;
        const val = amostrar(norm, t, 1.0);
        return {
            tipo: "linha",
            timeOffsetS: Math.round(t * 1e6) / 1e6,
            value: val,
            dist: minSegDist,
        };
    }

    return null;
}

function _snapshotClipeVoz(c, fps = 24) {
    const fpsVal = Number(fps) > 0 ? Number(fps) : 24;
    const startFrame = _clipStartFrame(c, fpsVal);
    const inFrame = c.inFrame !== undefined && c.inFrame !== null ? Math.round(c.inFrame) : Math.round((c.in || 0) * fpsVal);
    const outFrame = c.outFrame !== undefined && c.outFrame !== null ? Math.round(c.outFrame) : Math.round((c.out || 0) * fpsVal);
    const inSec = c.in !== undefined && c.in !== null ? Number(c.in) : inFrame / fpsVal;
    const outSec = c.out !== undefined && c.out !== null ? Number(c.out) : outFrame / fpsVal;
    const speed = (typeof c.speed === "number" && Number.isFinite(c.speed) && c.speed > 0) ? c.speed : 1.0;
    return {
        id: String(c.id),
        video_id: c.parent_video_id ?? c.video_id ?? null,
        track: c.track ?? null,
        timelineStartFrame: startFrame,
        inFrame,
        outFrame,
        in: Math.round(inSec * 1e6) / 1e6,
        out: Math.round(outSec * 1e6) / 1e6,
        speed: Math.round(speed * 1e6) / 1e6,
        reverse: Boolean(c.reverse),
        disabled: Boolean(c.disabled),
    };
}

/** Gera resumo deterministico dos clipes de voz usados no ducking para deteccao de desatualizacao. */
export function resumoFontesDucking(voiceCuts = [], fps = 24) {
    if (!Array.isArray(voiceCuts)) return [];
    return voiceCuts
        .filter(c => c && c.id !== undefined && c.id !== null)
        .map(c => _snapshotClipeVoz(c, fps))
        .sort((a, b) => a.id.localeCompare(b.id));
}

function _snapDiverge(gravado, atual, fps) {
    if (!atual || atual.disabled || atual.reverse) return true;
    const snapAtual = _snapshotClipeVoz(atual, fps);
    if (gravado.timelineStartFrame !== undefined && gravado.timelineStartFrame !== null) {
        if (Math.round(gravado.timelineStartFrame) !== snapAtual.timelineStartFrame) return true;
    } else if (gravado.timeline_start !== undefined && gravado.timeline_start !== null) {
        if (Math.abs(Number(gravado.timeline_start) - snapAtual.timelineStartFrame / (Number(fps) || 24)) > 1e-4) return true;
    }
    if (gravado.inFrame !== undefined && gravado.inFrame !== null && Math.round(gravado.inFrame) !== snapAtual.inFrame) return true;
    if (gravado.outFrame !== undefined && gravado.outFrame !== null && Math.round(gravado.outFrame) !== snapAtual.outFrame) return true;
    if (gravado.in !== undefined && gravado.in !== null && Math.abs(Number(gravado.in) - snapAtual.in) > 1e-4) return true;
    if (gravado.out !== undefined && gravado.out !== null && Math.abs(Number(gravado.out) - snapAtual.out) > 1e-4) return true;
    const speedGrav = (typeof gravado.speed === "number" && gravado.speed > 0) ? gravado.speed : 1.0;
    if (Math.abs(speedGrav - snapAtual.speed) > 1e-4) return true;
    if (Boolean(gravado.reverse) !== snapAtual.reverse) return true;
    return false;
}

/**
 * Retorna true quando a automacao de ducking do clipe foi gerada sobre clipes de voz
 * que mudaram de posicao, in/out, velocidade, reverso ou foram removidos/desativados.
 */
export function duckingEstaDesatualizado(cut, allCuts = [], fps = 24) {
    const meta = cut && cut.keyframes_meta && cut.keyframes_meta.volume;
    if (!meta || meta.origem !== "ducking") return false;
    const cortes = Array.isArray(allCuts) ? allCuts : [];
    const mapa = new Map(cortes.map(c => [String(c.id), c]));

    const snapshots = Array.isArray(meta.fontes_snapshot)
        ? meta.fontes_snapshot
        : (Array.isArray(meta.fontes) && meta.fontes.some(f => f && typeof f === "object") ? meta.fontes : null);

    if (snapshots) {
        for (const snap of snapshots) {
            if (!snap || snap.id === undefined || snap.id === null) continue;
            const atual = mapa.get(String(snap.id));
            if (_snapDiverge(snap, atual, fps)) return true;
        }
        return false;
    }

    if (Array.isArray(meta.fontes)) {
        for (const id of meta.fontes) {
            const atual = mapa.get(String(id));
            if (!atual || atual.disabled || atual.reverse) return true;
        }
    }
    return false;
}

/**
 * Cria controlador isolado de edicao da faixa de volume na timeline.
 * Retorna os ganchos minimos usados por timelineInteraction.js e testes em Node.
 */
export function criarControladorFaixaTimeline(deps = {}) {
    const getCuts = deps.getCuts || (() => []);
    const getFps = deps.getFps || (() => 24);
    const isTrackLocked = deps.isTrackLocked || (() => false);
    const trackKindOf = deps.trackKindOf || (() => "audio");
    const getClipGeom = deps.getClipGeom || (() => null);
    const getActiveTool = deps.getActiveTool || (() => "select");
    const getSelectedClipId = deps.getSelectedClipId || (() => null);
    const snapFrame = deps.snapFrame || null;
    const isSnapEnabled = deps.isSnapEnabled || (() => false);
    const history = deps.history || { begin() {}, commit() {}, record(fn) { fn(); } };
    const onUpdate = deps.onUpdate || (() => {});
    const setActiveSnapFrame = deps.setActiveSnapFrame || (() => {});

    const estado = {
        hoveredClipId: null,
        hoveredPointIndex: -1,
        hoveredLineClipId: null,
        ctrlAddHoverClipId: null,
        activeClipId: null,
        selectedPointIndex: -1,
        dragging: null,
    };

    function _clipeElegivel(clip) {
        if (!clip || clip.disabled) return false;
        if (trackKindOf(clip.track) !== "audio") return false;
        if (isTrackLocked(clip.track)) return false;
        return true;
    }

    function _acharIndicePonto(pontos, tempoAlvo, valorAlvo) {
        if (!pontos.length) return -1;
        let melhorIdx = 0;
        let melhorDist = Infinity;
        for (let i = 0; i < pontos.length; i++) {
            const dt = Math.abs(pontos[i].time_offset_s - tempoAlvo);
            const dv = Math.abs(pontos[i].value - valorAlvo);
            const d = dt * 1000 + dv;
            if (d < melhorDist) {
                melhorDist = d;
                melhorIdx = i;
            }
        }
        return melhorIdx;
    }

    function limparHover() {
        const mudou = estado.hoveredClipId !== null ||
            estado.hoveredPointIndex !== -1 ||
            estado.hoveredLineClipId !== null ||
            estado.ctrlAddHoverClipId !== null;
        estado.hoveredClipId = null;
        estado.hoveredPointIndex = -1;
        estado.hoveredLineClipId = null;
        estado.ctrlAddHoverClipId = null;
        return mudou;
    }

    function limparSelecao() {
        const mudou = estado.activeClipId !== null || estado.selectedPointIndex !== -1;
        estado.activeClipId = null;
        estado.selectedPointIndex = -1;
        return mudou;
    }

    function onMouseDown(e, contexto = {}) {
        if (e && e.button !== undefined && e.button !== 0) return false;
        if (getActiveTool() !== "select") return false;

        const clip = contexto.clip;
        if (!_clipeElegivel(clip)) return false;

        const fps = getFps() || 24;
        const geom = contexto.geom || getClipGeom(clip);
        if (!geom || !(geom.width > 2) || geom.clipHeight < 14) return false;

        const x = Number(contexto.x);
        const y = Number(contexto.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return false;

        const hasVol = !!(clip.keyframes && Array.isArray(clip.keyframes.volume) && clip.keyframes.volume.length > 0);
        const hit = hasVol ? hitTestFaixaVolume(x, y, clip, geom, fps) : null;
        const isCtrl = !!(e && (e.ctrlKey || e.metaKey));
        const isShift = !!(e && e.shiftKey);
        const isAlt = !!(e && e.altKey);
        if (!hit && !isCtrl) return false;

        const clipDurS = _clipDurS(clip, fps);
        if (clipDurS <= 0) return false;

        history.begin();

        if (!clip.keyframes || typeof clip.keyframes !== "object") {
            clip.keyframes = {};
        }
        let pontos = Array.isArray(clip.keyframes.volume) ? normalizar(clip.keyframes.volume) : [];
        let pointIndex = -1;

        if (hit && hit.tipo === "ponto") {
            pointIndex = hit.index;
            clip.keyframes.volume = pontos;
        } else {
            const relTimeS = _clamp((x - geom.startX) / Math.max(1, geom.width), 0, 1) * clipDurS;
            const novoValor = (!isCtrl && hit && hit.tipo === "linha")
                ? _clamp(hit.value, 0, 1)
                : yParaGanho(y, geom.clipY, geom.clipHeight, { passoDb: isAlt ? 0 : PASSO_DB_ARRASTE });
            const tArred = Math.round(relTimeS * 1e6) / 1e6;
            pontos = normalizar([...pontos, { time_offset_s: tArred, value: novoValor, easing: "linear" }]);
            clip.keyframes.volume = pontos;
            pointIndex = _acharIndicePonto(pontos, tArred, novoValor);
        }

        const pontoAtual = clip.keyframes.volume[pointIndex];
        const startPx = geom.startX + _clamp((pontoAtual?.time_offset_s ?? 0) / clipDurS, 0, 1) * geom.width;
        const startPy = ganhoParaY(pontoAtual?.value ?? 1.0, geom.clipY, geom.clipHeight);

        estado.activeClipId = clip.id;
        estado.selectedPointIndex = pointIndex;
        estado.hoveredClipId = clip.id;
        estado.hoveredPointIndex = pointIndex;
        estado.ctrlAddHoverClipId = null;
        estado.dragging = {
            clipId: clip.id,
            pointIndex,
            clipDurS,
            lastRawX: x,
            lastRawY: y,
            virtualX: startPx,
            virtualY: startPy,
            usedFine: false,
            shiftAnchor: null,
            modos: {
                fine: isCtrl,
                shift: isShift,
                free: isAlt,
                lockedAxis: null,
            },
        };

        onUpdate(clip, { fase: "down", pointIndex });
        return { handled: true, dragState: "audio-vol-kf", clipId: clip.id, pointIndex };
    }

    function onMouseMove(e, contexto = {}) {
        const fps = getFps() || 24;

        if (estado.dragging) {
            const drag = estado.dragging;
            const cuts = getCuts() || [];
            const clip = cuts.find(c => String(c.id) === String(drag.clipId));
            if (!clip || !_clipeElegivel(clip) || !clip.keyframes || !Array.isArray(clip.keyframes.volume)) {
                estado.dragging = null;
                setActiveSnapFrame(null);
                return false;
            }
            const geom = contexto.geom || getClipGeom(clip);
            if (!geom || !(geom.width > 2)) return false;

            const x = Number(contexto.x);
            const y = Number(contexto.y);
            const clipDurS = _clipDurS(clip, fps);
            const clipStartF = _clipStartFrame(clip, fps);
            const isCtrl = !!(e && (e.ctrlKey || e.metaKey));
            const isShift = !!(e && e.shiftKey);
            const isAlt = !!(e && e.altKey);

            const dx = Number.isFinite(drag.lastRawX) ? (x - drag.lastRawX) : 0;
            const dy = Number.isFinite(drag.lastRawY) ? (y - drag.lastRawY) : 0;
            drag.lastRawX = x;
            drag.lastRawY = y;

            if (isCtrl) {
                drag.virtualX += dx * FATOR_VELOCIDADE_FINO_X;
                drag.virtualY += dy * FATOR_VELOCIDADE_FINO_Y;
                drag.usedFine = true;
            } else if (drag.usedFine) {
                drag.virtualX += dx;
                drag.virtualY += dy;
            } else {
                drag.virtualX = x;
                drag.virtualY = y;
            }

            const { yBase, yZeroDb } = faixaGeometriaVertical(geom.clipY, geom.clipHeight);
            drag.virtualX = _clamp(drag.virtualX, geom.startX, geom.startX + geom.width);
            drag.virtualY = _clamp(drag.virtualY, yZeroDb, yBase);

            const atual = normalizar(clip.keyframes.volume);
            const idx = _clamp(drag.pointIndex, 0, Math.max(0, atual.length - 1));
            const pontoAntes = atual[idx] || { time_offset_s: 0, value: 1.0 };

            let lockedAxis = null;
            if (isShift) {
                if (!drag.shiftAnchor) {
                    drag.shiftAnchor = {
                        rawX: x - dx,
                        rawY: y - dy,
                        timeS: pontoAntes.time_offset_s,
                        value: pontoAntes.value,
                        lockedAxis: null,
                    };
                }
                if (!drag.shiftAnchor.lockedAxis) {
                    const adx = Math.abs(x - drag.shiftAnchor.rawX);
                    const ady = Math.abs(y - drag.shiftAnchor.rawY);
                    if (Math.max(adx, ady) >= LIMIAR_TRAVA_EIXO_PX) {
                        drag.shiftAnchor.lockedAxis = ady >= adx ? "y" : "x";
                    }
                }
                lockedAxis = drag.shiftAnchor.lockedAxis || "y";
            } else {
                drag.shiftAnchor = null;
            }

            const passoDb = isAlt ? 0 : (isCtrl ? PASSO_DB_FINO : PASSO_DB_ARRASTE);

            let relS;
            let snapGuide = null;
            let novoValor;

            if (lockedAxis === "y" && drag.shiftAnchor) {
                relS = drag.shiftAnchor.timeS;
                novoValor = yParaGanho(drag.virtualY, geom.clipY, geom.clipHeight, { passoDb });
            } else {
                const rawRelS = _clamp((drag.virtualX - geom.startX) / Math.max(1, geom.width), 0, 1) * clipDurS;
                relS = rawRelS;
                if (isSnapEnabled() && !isAlt && typeof snapFrame === "function") {
                    const rawFrame = Math.round(clipStartF + rawRelS * fps);
                    const snapped = snapFrame(rawFrame, 8, [clip.id]);
                    if (snapped !== rawFrame) {
                        const candRelS = (snapped - clipStartF) / fps;
                        if (candRelS >= 0 && candRelS <= clipDurS) {
                            relS = candRelS;
                            snapGuide = snapped;
                        }
                    }
                }
                novoValor = (lockedAxis === "x" && drag.shiftAnchor)
                    ? drag.shiftAnchor.value
                    : yParaGanho(drag.virtualY, geom.clipY, geom.clipHeight, { passoDb });
            }

            setActiveSnapFrame(snapGuide);
            drag.modos = {
                fine: isCtrl,
                shift: isShift,
                free: isAlt,
                lockedAxis,
            };

            const tArred = Math.round(relS * 1e6) / 1e6;
            if (atual.length > 0) {
                atual[idx] = { ...atual[idx], time_offset_s: tArred, value: novoValor };
            } else {
                atual.push({ time_offset_s: tArred, value: novoValor, easing: "linear" });
            }
            const norm = normalizar(atual);
            clip.keyframes.volume = norm;

            const novoIdx = _acharIndicePonto(norm, tArred, novoValor);
            drag.pointIndex = novoIdx;
            estado.selectedPointIndex = novoIdx;
            estado.hoveredClipId = clip.id;
            estado.hoveredPointIndex = novoIdx;

            onUpdate(clip, { fase: "move", pointIndex: novoIdx, modos: drag.modos });
            return { handled: true, clipId: clip.id, pointIndex: novoIdx, modos: drag.modos };
        }

        // Hover passivo (sem drag ativo)
        if (getActiveTool() !== "select") {
            return limparHover() ? { hoverMudou: true, hit: null, overGuideLine: false, addPointMode: false } : null;
        }
        const clip = contexto.clip;
        if (!_clipeElegivel(clip)) {
            return limparHover() ? { hoverMudou: true, hit: null, overGuideLine: false, addPointMode: false } : null;
        }
        const geom = contexto.geom || getClipGeom(clip);
        const x = Number(contexto.x);
        const y = Number(contexto.y);
        const coordsValidas = Boolean(geom && Number.isFinite(x) && Number.isFinite(y));
        const hit = coordsValidas ? hitTestFaixaVolume(x, y, clip, geom, fps) : null;

        const hasVol = Boolean(clip.keyframes && Array.isArray(clip.keyframes.volume) && clip.keyframes.volume.length > 0);
        let overGuideLine = false;
        if (!hasVol && coordsValidas && geom.width > 2 && geom.clipHeight >= 14 &&
            x >= geom.startX && x <= geom.startX + geom.width) {
            const yZero = ganhoParaY(1.0, geom.clipY, geom.clipHeight);
            overGuideLine = Math.abs(y - yZero) <= TOLERANCIA_LINHA_FAIXA + 3;
        }

        const isCtrl = Boolean(e && (e.ctrlKey || e.metaKey));
        const addPointMode = Boolean(isCtrl && ((hit && hit.tipo === "linha") || overGuideLine));

        const nextClipId = clip.id;
        const nextPtIdx = hit && hit.tipo === "ponto" ? hit.index : -1;
        const nextLineId = hit && hit.tipo === "linha" ? clip.id : null;
        const nextCtrlAddId = addPointMode ? clip.id : null;
        const mudou = String(estado.hoveredClipId ?? "") !== String(nextClipId ?? "") ||
                      estado.hoveredPointIndex !== nextPtIdx ||
                      String(estado.hoveredLineClipId ?? "") !== String(nextLineId ?? "") ||
                      String(estado.ctrlAddHoverClipId ?? "") !== String(nextCtrlAddId ?? "");

        estado.hoveredClipId = nextClipId;
        estado.hoveredPointIndex = nextPtIdx;
        estado.hoveredLineClipId = nextLineId;
        estado.ctrlAddHoverClipId = nextCtrlAddId;

        return { hoverMudou: mudou, hit, overGuideLine, addPointMode };
    }

    function atualizarModificadoresArraste(e) {
        if (!estado.dragging) return false;
        const drag = estado.dragging;
        const isCtrl = !!(e && (e.ctrlKey || e.metaKey));
        const isShift = !!(e && e.shiftKey);
        const isAlt = !!(e && e.altKey);

        let lockedAxis = drag.modos ? drag.modos.lockedAxis : null;
        if (!isShift) {
            drag.shiftAnchor = null;
            lockedAxis = null;
        }

        const prev = drag.modos || {};
        const mudou = Boolean(prev.fine) !== isCtrl ||
            Boolean(prev.shift) !== isShift ||
            Boolean(prev.free) !== isAlt ||
            (prev.lockedAxis || null) !== (lockedAxis || null);

        drag.modos = {
            fine: isCtrl,
            shift: isShift,
            free: isAlt,
            lockedAxis,
        };
        return mudou;
    }

    function onMouseUp() {
        if (!estado.dragging) return false;
        const clipId = estado.dragging.clipId;
        estado.dragging = null;
        setActiveSnapFrame(null);
        history.commit();
        const clip = (getCuts() || []).find(c => String(c.id) === String(clipId)) || null;
        onUpdate(clip, { fase: "up" });
        return true;
    }

    function _removerPonto(clip, index) {
        if (!clip || !clip.keyframes || !Array.isArray(clip.keyframes.volume)) return false;
        const norm = normalizar(clip.keyframes.volume);
        if (index < 0 || index >= norm.length) return false;
        history.record(() => {
            norm.splice(index, 1);
            if (norm.length === 0) {
                delete clip.keyframes.volume;
            } else {
                clip.keyframes.volume = normalizar(norm);
            }
            estado.selectedPointIndex = -1;
            estado.hoveredPointIndex = -1;
        });
        onUpdate(clip, { fase: "remove" });
        return true;
    }

    function onDoubleClick(e, contexto = {}) {
        const clip = contexto.clip;
        if (!_clipeElegivel(clip)) return false;
        const fps = getFps() || 24;
        const geom = contexto.geom || getClipGeom(clip);
        if (!geom) return false;
        const hit = hitTestFaixaVolume(Number(contexto.x), Number(contexto.y), clip, geom, fps);
        if (!hit || hit.tipo !== "ponto") return false;
        return _removerPonto(clip, hit.index);
    }

    function onKeyDown(e) {
        if (!e || (e.key !== "Delete" && e.key !== "Backspace")) return false;
        if (estado.activeClipId === null || estado.activeClipId === undefined || estado.selectedPointIndex < 0) {
            return false;
        }
        const selId = getSelectedClipId();
        if (selId !== null && selId !== undefined && String(selId) !== String(estado.activeClipId)) {
            return false;
        }
        const clip = (getCuts() || []).find(c => String(c.id) === String(estado.activeClipId));
        if (!_clipeElegivel(clip)) return false;
        return _removerPonto(clip, estado.selectedPointIndex);
    }

    return {
        estado,
        onMouseDown,
        onMouseMove,
        onMouseUp,
        onDoubleClick,
        onKeyDown,
        atualizarModificadoresArraste,
        limparHover,
        limparSelecao,
    };
}
