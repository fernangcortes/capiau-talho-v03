// legendaProjecao.js — Projeção pura de palavras da fonte para a timeline (Estágio 4B / Frente C).
//
// Regras de paridade com o motor de render (src/export/video_render/modelo.py):
// - P3: somente clipes de pistas `kind === "audio"` com `video_id` contribuem com fala.
//       O clipe de vídeo parceiro (`link_id`) NÃO entra na projeção.
// - P4: em sobreposição na mesma pista, vence o primeiro clipe da lista.
// - P7: pistas `hidden` só são ignoradas quando `muteHiddenTracksPlayback` está ativo.
// - Subclipe: resolve a transcrição via `parent_video_id ?? video_id`.
// - Reverso: pula com aviso explícito. `is_freeze`: sem áudio (ignorado).
// - Palavra na borda [in, out]: mantida se >= 50% da duração cair dentro (tolerância 40 ms).
// - Deduplicação entre pistas: (video_id, round(ini_fonte * fps), round(t_tl * fps)) ±1 quadro.
// - Extração nativa do NLE: devolve também `cortesVideo` (fronteiras de pistas de vídeo para
//   snap sem FFmpeg) e `gcs` (intervalos de clipes `lower_third` para desvio automático ao topo).

/** Tolerância de borda (segundos) para considerar que uma palavra pertence ao recorte. */
export const BORDA_TOLERANCIA_S = 0.04;

function _pistaMap(sequencia) {
    const map = new Map();
    const tracks = Array.isArray(sequencia?.tracks) ? sequencia.tracks : [];
    for (const t of tracks) {
        if (t && t.id !== undefined) map.set(String(t.id), t);
    }
    return map;
}

function _fps(sequencia) {
    const f = Number(sequencia?.fps);
    return Number.isFinite(f) && f > 0 ? f : 24;
}

function _inicioTimelineS(clip, fps) {
    if (Number.isFinite(clip.timelineStartFrame)) return clip.timelineStartFrame / fps;
    const ts = Number(clip.timeline_start);
    return Number.isFinite(ts) ? ts : 0;
}

function _duracaoTimelineS(clip, fps, speed) {
    if (Number.isFinite(clip.inFrame) && Number.isFinite(clip.outFrame) && clip.outFrame > clip.inFrame) {
        return (clip.outFrame - clip.inFrame) / fps;
    }
    const inS = Number(clip.in) || 0;
    const outS = Number(clip.out) || 0;
    if (outS > inS) return (outS - inS) / speed;
    return 0;
}

function _speed(clip) {
    const s = Number(clip.speed);
    return Number.isFinite(s) && s > 0 ? s : 1.0;
}

function _inOutFonte(clip, fps, speed) {
    const inS = Number.isFinite(clip.in) ? Number(clip.in) : ((Number(clip.inFrame) || 0) / fps);
    if (Number.isFinite(clip.out) && Number(clip.out) > inS && Math.abs(speed - 1.0) <= 1e-6) {
        return { inS, outS: Number(clip.out) };
    }
    const durTl = _duracaoTimelineS(clip, fps, speed);
    return { inS, outS: inS + durTl * speed };
}

function _clipeVenceP4(clipesOrdenadosPista, tTl, fps, clipeCandidato) {
    for (const c of clipesOrdenadosPista) {
        const ini = _inicioTimelineS(c, fps);
        const fim = ini + _duracaoTimelineS(c, fps, _speed(c));
        if (tTl >= ini - 1e-6 && tTl < fim - 1e-6) {
            return c === clipeCandidato;
        }
    }
    return false;
}

/**
 * Extrai fronteiras de clipes em pistas `kind === "video"` (para snap a cortes de cena)
 * e intervalos `[ini_s, fim_s]` de GCs (`lower_third`) ativos (para desvio ao topo).
 */
export function extrairContextoVisual(sequencia, opcoes = {}) {
    const fps = _fps(sequencia);
    const tracks = _pistaMap(sequencia);
    const cuts = Array.isArray(sequencia?.cuts || sequencia?.clips) ? (sequencia.cuts || sequencia.clips) : [];
    const muteHidden = Boolean(opcoes.muteHiddenTracksPlayback ?? sequencia?.muteHiddenTracksPlayback ?? false);

    const cortesSet = new Set();
    const gcs = [];

    for (const c of cuts) {
        if (!c || c.disabled) continue;
        const pista = tracks.get(String(c.track));
        if (pista && muteHidden && pista.hidden) continue;

        const kindPista = String(pista?.kind || "").toLowerCase();
        const speed = _speed(c);
        const ini = _inicioTimelineS(c, fps);
        const dur = _duracaoTimelineS(c, fps, speed);
        const fim = ini + dur;
        if (dur <= 1e-6) continue;

        if (kindPista === "video" || (!kindPista && c.type === "video")) {
            if (c.kind === "adjustment") continue;
            cortesSet.add(Math.round(ini * fps));
            cortesSet.add(Math.round(fim * fps));
        }

        if (c.type === "text" && !c.legenda) {
            const cat = String(c.textCategory || "").toLowerCase();
            if (cat === "lower_third" || cat === "gc") {
                gcs.push([ini, fim]);
            }
        }
    }

    const cortesVideo = [...cortesSet].sort((a, b) => a - b).map(q => q / fps);
    gcs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return { cortesVideo, gcs };
}

/**
 * Projeta palavras de transcrição da fonte para o eixo de tempo da timeline.
 *
 * @param {object} sequencia `{ fps, tracks, cuts|clips, muteHiddenTracksPlayback? }`
 * @param {Record<string|number, Array>} palavrasPorVideo Mapa video_id -> palavras [{word,start_time,end_time,speaker_id,confidence}]
 * @param {object} [opcoes]
 *   - `trackIds`: lista opcional de ids de pista de áudio permitidas
 *   - `inOutRange`: `[ini_s, fim_s]` opcional da timeline
 *   - `incluirPistasMudas`: se true, inclui pistas com `muted: true`
 *   - `incluirPistasOcultas`: se true, ignora `muteHiddenTracksPlayback`
 *   - `overlapsPorVideo`: mapa opcional video_id -> [{start_s, end_s, speaker_id?}] (Estágio 4C)
 *   - `suspeitasPorVideo`: mapa opcional video_id -> [{indice, motivo, remover_padrao, inicio_sugerido_s?, duracao_s?}]
 *   - `aplicarRemocaoSuspeitas`: se true (padrão), omite palavras com `remover_padrao: true`
 *   - `minOverlapRatio`: padrão 0.5 (50% da duração da palavra dentro de [in, out])
 *   - `toleranciaBordaS`: padrão 0.04 (40 ms)
 */
export function projetarPalavras(sequencia, palavrasPorVideo = {}, opcoes = {}) {
    const fps = _fps(sequencia);
    const tracks = _pistaMap(sequencia);
    const cuts = Array.isArray(sequencia?.cuts || sequencia?.clips) ? (sequencia.cuts || sequencia.clips) : [];
    const trackFilter = Array.isArray(opcoes.trackIds) && opcoes.trackIds.length > 0
        ? new Set(opcoes.trackIds.map(String))
        : null;
    const inOutRange = Array.isArray(opcoes.inOutRange) && opcoes.inOutRange.length === 2
        ? [Number(opcoes.inOutRange[0]), Number(opcoes.inOutRange[1])]
        : null;
    const muteHidden = opcoes.incluirPistasOcultas
        ? false
        : Boolean(opcoes.muteHiddenTracksPlayback ?? sequencia?.muteHiddenTracksPlayback ?? false);
    const minRatio = Number.isFinite(opcoes.minOverlapRatio) ? Number(opcoes.minOverlapRatio) : 0.5;
    const tol = Number.isFinite(opcoes.toleranciaBordaS) ? Number(opcoes.toleranciaBordaS) : BORDA_TOLERANCIA_S;
    const overlapsPorVideo = opcoes.overlapsPorVideo || {};
    const suspeitasPorVideo = opcoes.suspeitasPorVideo || {};
    const aplicarRemocao = opcoes.aplicarRemocaoSuspeitas !== false;

    const avisos = [];
    const { cortesVideo, gcs } = extrairContextoVisual(sequencia, { muteHiddenTracksPlayback: muteHidden });

    // Agrupa clipes de áudio válidos por pista preservando a ordem original (para P4).
    const porPista = new Map();
    for (const c of cuts) {
        if (!c || c.disabled) continue;
        const pista = tracks.get(String(c.track));
        if (!pista || String(pista.kind || "").toLowerCase() !== "audio") continue; // P3
        if (trackFilter && !trackFilter.has(String(pista.id))) continue;
        if (pista.muted && !opcoes.incluirPistasMudas) continue;
        if (pista.hidden && muteHidden) continue;
        if (c.type === "photo" || c.type === "text" || c.kind === "adjustment" || c.kind === "color_matte") continue;

        const vid = c.parent_video_id ?? c.video_id;
        if (vid === null || vid === undefined || vid === "") continue;

        const tid = String(pista.id);
        if (!porPista.has(tid)) porPista.set(tid, []);
        porPista.get(tid).push(c);
    }

    const projetadas = [];
    // Dedupe: a MESMA palavra da transcrição (mesmo vídeo + mesmo índice) chegando por dois
    // clipes no mesmo ponto da timeline (ex.: entrevista em A1 e A2). Antes comparava só o
    // tempo (±1 quadro) e apagava palavras DIFERENTES ditas rápido ("eu fazia" a 50 ms).
    const vistas = new Map(); // "vid|indice" -> [tlIniQ, ...]

    const ehDuplicada = (vid, indice, tlIniQ) => {
        const lista = vistas.get(`${vid}|${indice}`);
        return Boolean(lista && lista.some(q => Math.abs(q - tlIniQ) <= 1));
    };
    const marcarVista = (vid, indice, tlIniQ) => {
        const k = `${vid}|${indice}`;
        if (!vistas.has(k)) vistas.set(k, []);
        vistas.get(k).push(tlIniQ);
    };

    for (const [tid, clipesPista] of porPista.entries()) {
        for (const c of clipesPista) {
            if (c.is_freeze) {
                avisos.push({ codigo: "FREEZE_IGNORADO", clipe_id: c.id, pista: tid, mensagem: `Clipe congelado "${c.id}" ignorado (sem áudio).` });
                continue;
            }
            if (c.reverse) {
                avisos.push({ codigo: "REVERSO_IGNORADO", clipe_id: c.id, pista: tid, mensagem: `Clipe em reverso "${c.id}" ignorado na projeção de legendas.` });
                continue;
            }

            const speed = _speed(c);
            const tlIni = _inicioTimelineS(c, fps);
            const durTl = _duracaoTimelineS(c, fps, speed);
            if (durTl <= 1e-6) continue;
            const { inS, outS } = _inOutFonte(c, fps, speed);

            const vid = c.parent_video_id ?? c.video_id;
            const rawWords = palavrasPorVideo[vid] ?? palavrasPorVideo[String(vid)] ?? [];
            if (!Array.isArray(rawWords) || rawWords.length === 0) {
                avisos.push({ codigo: "SEM_TRANSCRICAO", clipe_id: c.id, video_id: vid, pista: tid, mensagem: `Vídeo ${vid} sem palavras de transcrição.` });
                continue;
            }

            const ovSegs = overlapsPorVideo[vid] ?? overlapsPorVideo[String(vid)] ?? [];
            const suspList = suspeitasPorVideo[vid] ?? suspeitasPorVideo[String(vid)] ?? [];
            const suspPorIndice = new Map();
            for (const s of suspList) {
                if (s && Number.isInteger(s.indice)) {
                    if (!suspPorIndice.has(s.indice)) suspPorIndice.set(s.indice, []);
                    suspPorIndice.get(s.indice).push(s);
                }
            }

            for (let wi = 0; wi < rawWords.length; wi++) {
                const w = rawWords[wi];
                if (!w) continue;
                const susps = suspPorIndice.get(wi) || [];
                if (aplicarRemocao && susps.some(s => s.remover_padrao)) continue;

                const wIni = Number(w.start_time ?? w.start ?? 0);
                const wFim = Math.max(wIni, Number(w.end_time ?? w.end ?? wIni));
                const wDur = wFim - wIni;

                const interIni = Math.max(wIni, inS - tol);
                const interFim = Math.min(wFim, outS + tol);
                if (interFim < interIni) continue;

                const overlapRealIni = Math.max(wIni, inS);
                const overlapRealFim = Math.min(wFim, outS);
                if (wDur > 1e-6) {
                    const dentro = Math.max(0, overlapRealFim - overlapRealIni);
                    const dentroComTol = Math.max(0, interFim - interIni);
                    const ratio = Math.max(dentro / wDur, (dentroComTol >= wDur && dentro > 0) ? 1 : 0);
                    if (dentro <= 0 && wIni < inS - tol) continue;
                    if (dentro <= 0 && wFim > outS + tol) continue;
                    if (ratio < minRatio) continue;
                } else if (wIni < inS - tol || wIni > outS + tol) {
                    continue;
                }

                const srcIniAparado = Math.max(inS, Math.min(outS, wIni));
                const srcFimAparado = Math.max(srcIniAparado, Math.min(outS, wFim));
                const tlWIni = tlIni + (srcIniAparado - inS) / speed;
                const tlWFim = tlIni + (srcFimAparado - inS) / speed;
                const tlMid = (tlWIni + tlWFim) * 0.5;

                // Regra P4: apenas o clipe vencedor naquele ponto médio da pista emite a palavra.
                if (!_clipeVenceP4(clipesPista, tlMid, fps, c)) continue;

                if (inOutRange && (tlWFim < inOutRange[0] || tlWIni > inOutRange[1])) continue;

                const tlIniQ = Math.round(tlWIni * fps);
                if (ehDuplicada(String(vid), wi, tlIniQ)) continue;
                marcarVista(String(vid), wi, tlIniQ);

                const overlapping = ovSegs.some(seg =>
                    Math.min(wFim, Number(seg.end_s)) - Math.max(wIni, Number(seg.start_s)) >= 0.05
                );

                const suspsCodigos = susps.map(s => s.motivo);
                const inicioSug = susps.find(s => Number.isFinite(s.inicio_sugerido_s))?.inicio_sugerido_s;
                const tlInicioSugerido = Number.isFinite(inicioSug)
                    ? tlIni + (Math.max(inS, Math.min(outS, inicioSug)) - inS) / speed
                    : null;

                projetadas.push({
                    texto: String(w.word ?? w.text ?? "").trim(),
                    ini: tlWIni,
                    fim: tlWFim,
                    falante: String(w.speaker_id || "Falante"),
                    // "Falante B" é rótulo POR VÍDEO: em duas entrevistas são pessoas diferentes.
                    falante_chave: `${vid}|${String(w.speaker_id || "Falante")}`,
                    conf: Number.isFinite(Number(w.confidence)) ? Number(w.confidence) : 1.0,
                    video_id: vid,
                    fonte_ini: wIni,
                    fonte_fim: wFim,
                    indice_fonte: wi,
                    clipe_id: c.id,
                    pista: tid,
                    overlapping,
                    suspeitas: suspsCodigos,
                    inicio_sugerido_tl: tlInicioSugerido,
                });
            }
        }
    }

    projetadas.sort((a, b) => a.ini - b.ini || a.fim - b.fim || String(a.video_id).localeCompare(String(b.video_id)));
    return { palavras: projetadas, avisos, cortesVideo, gcs };
}
