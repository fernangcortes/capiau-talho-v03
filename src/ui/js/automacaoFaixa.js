// Adaptado de HyperFrames, Copyright 2026 HeyGen, Inc., Apache-2.0; portado de TypeScript para JS
// Contrato unico de automacao de faixas (volume / volume_nivelador) no CapIAu-Talho.
// 100% livre de DOM para rodar no browser, no player e em Node ESM.

export const AUTOMACAO_VERSAO = 1;
export const MAX_PONTOS_FAIXA = 256;
export const VOLUME_MIN = 0.0;
export const VOLUME_MAX = 1.0;
export const EASINGS_VALIDOS = Object.freeze(["linear", "hold"]);
export const PISO_DB = -60.0;

const EPS_TEMPO = 1e-9;

/** Converte ganho linear em dBFS; valores <= 1e-6 retornam -Infinity. */
export function ganhoParaDb(ganho) {
    if (typeof ganho !== "number" || !Number.isFinite(ganho) || ganho <= 1e-6) {
        return -Infinity;
    }
    return 20.0 * Math.log10(ganho);
}

/** Converte dBFS para ganho linear; valores <= -120 ou nao finitos retornam 0. */
export function dbParaGanho(db) {
    if (typeof db !== "number" || !Number.isFinite(db) || db <= -120.0) {
        return 0.0;
    }
    return Math.pow(10.0, db / 20.0);
}

function _clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
}

function _arredTempo(t) {
    return Math.round(t * 1e9) / 1e9;
}

function _valorDbLimitado(ganho, pisoDb = PISO_DB) {
    const db = ganhoParaDb(ganho);
    return Number.isFinite(db) ? Math.max(pisoDb, db) : pisoDb;
}

function _erroVerticalDb(p, a, b, pisoDb = PISO_DB) {
    const tA = a.time_offset_s;
    const tB = b.time_offset_s;
    const dbA = _valorDbLimitado(a.value, pisoDb);
    const dbB = _valorDbLimitado(b.value, pisoDb);
    const dbP = _valorDbLimitado(p.value, pisoDb);
    const dt = tB - tA;
    if (dt <= EPS_TEMPO) return Math.abs(dbP - dbA);
    if (a.easing === "hold") {
        const esperado = p.time_offset_s >= tB - EPS_TEMPO ? dbB : dbA;
        return Math.abs(dbP - esperado);
    }
    const frac = (p.time_offset_s - tA) / dt;
    const esperado = dbA + (dbB - dbA) * frac;
    return Math.abs(dbP - esperado);
}

function _douglasPeuckerDb(pontos, toleranciaDb, pisoDb = PISO_DB) {
    const n = pontos.length;
    if (n <= 2) return pontos.map(p => ({ ...p }));
    const manter = new Uint8Array(n);
    manter[0] = 1;
    manter[n - 1] = 1;
    const pilha = [[0, n - 1]];

    while (pilha.length > 0) {
        const [ini, fim] = pilha.pop();
        if (fim - ini <= 1) continue;
        let maxErr = -1.0;
        let maxIdx = -1;
        for (let i = ini + 1; i < fim; i++) {
            const err = _erroVerticalDb(pontos[i], pontos[ini], pontos[fim], pisoDb);
            if (err > maxErr) {
                maxErr = err;
                maxIdx = i;
            }
        }
        if (maxIdx !== -1 && maxErr > toleranciaDb) {
            manter[maxIdx] = 1;
            pilha.push([ini, maxIdx], [maxIdx, fim]);
        }
    }

    const out = [];
    for (let i = 0; i < n; i++) {
        if (manter[i]) out.push({ ...pontos[i] });
    }
    return out;
}

/**
 * Simplifica uma lista ja ordenada de pontos usando Douglas-Peucker no eixo dB,
 * preservando o primeiro e o ultimo ponto e respeitando maxPontos.
 */
export function simplificar(pontos, toleranciaDb = 0.3, maxPontos = MAX_PONTOS_FAIXA) {
    if (!Array.isArray(pontos) || pontos.length <= 2) {
        return Array.isArray(pontos) ? pontos.map(p => ({ ...p })) : [];
    }
    const limite = Math.max(2, Number(maxPontos) || MAX_PONTOS_FAIXA);
    let tol = Math.max(0.0, Number(toleranciaDb) || 0.0);
    let atual = _douglasPeuckerDb(pontos, tol);

    let iter = 0;
    while (atual.length > limite && iter < 24) {
        tol = tol > 0 ? tol * 1.5 : 0.05;
        atual = _douglasPeuckerDb(pontos, tol);
        iter++;
    }

    if (atual.length > limite) {
        const reduzido = [atual[0]];
        const passo = (atual.length - 1) / (limite - 1);
        for (let k = 1; k < limite - 1; k++) {
            reduzido.push({ ...atual[Math.round(k * passo)] });
        }
        reduzido.push({ ...atual[atual.length - 1] });
        return reduzido;
    }
    return atual;
}

/**
 * Normaliza pontos de automacao e devolve metadados de saneamento para preflight/testes.
 */
export function normalizarComInfo(pontos, opcoes = {}) {
    const min = Number.isFinite(opcoes.min) ? opcoes.min : VOLUME_MIN;
    const max = Number.isFinite(opcoes.max) ? opcoes.max : VOLUME_MAX;
    const maxPontos = Number.isFinite(opcoes.maxPontos) ? Math.max(2, opcoes.maxPontos) : MAX_PONTOS_FAIXA;
    const toleranciaDb = Number.isFinite(opcoes.toleranciaDb) ? opcoes.toleranciaDb : 0.3;

    if (!Array.isArray(pontos) || pontos.length === 0) {
        return { pontos: [], acimaDoTeto: false, reduzida: false, easingSubstituido: false };
    }

    let acimaDoTeto = false;
    let easingSubstituido = false;
    const brutos = [];

    for (let i = 0; i < pontos.length; i++) {
        const p = pontos[i];
        if (!p || typeof p !== "object") continue;
        const tRaw = p.time_offset_s !== undefined ? p.time_offset_s : p.time;
        const tNum = Number(tRaw);
        const vNum = Number(p.value);
        if (!Number.isFinite(tNum) || !Number.isFinite(vNum)) continue;
        if (vNum > max + 1e-12) acimaDoTeto = true;

        const rawEasing = p.easing !== undefined && p.easing !== null ? String(p.easing) : "linear";
        let easing = rawEasing;
        if (rawEasing !== "linear" && rawEasing !== "hold") {
            easing = "linear";
            easingSubstituido = true;
        }

        brutos.push({
            time_offset_s: _arredTempo(Math.max(0.0, tNum)),
            value: _clamp(vNum, min, max),
            easing,
            _idx: i,
        });
    }

    if (brutos.length === 0) {
        return { pontos: [], acimaDoTeto, reduzida: false, easingSubstituido };
    }

    brutos.sort((a, b) => (a.time_offset_s - b.time_offset_s) || (a._idx - b._idx));

    const colapsados = [];
    for (const item of brutos) {
        const limpo = {
            time_offset_s: item.time_offset_s,
            value: item.value,
            easing: item.easing,
        };
        if (colapsados.length > 0 && Math.abs(limpo.time_offset_s - colapsados[colapsados.length - 1].time_offset_s) <= EPS_TEMPO) {
            colapsados[colapsados.length - 1] = limpo;
        } else {
            colapsados.push(limpo);
        }
    }

    let reduzida = false;
    let final = colapsados;
    if (colapsados.length > maxPontos) {
        final = simplificar(colapsados, toleranciaDb, maxPontos);
        reduzida = true;
    }

    return { pontos: final, acimaDoTeto, reduzida, easingSubstituido };
}

/** Normaliza pontos de automacao retornando apenas a lista canonica [{time_offset_s, value, easing}]. */
export function normalizar(pontos, opcoes = {}) {
    return normalizarComInfo(pontos, opcoes).pontos;
}

function _encontrarIndiceIntervalo(pontos, t) {
    let lo = 0;
    let hi = pontos.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (pontos[mid].time_offset_s <= t) {
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return Math.max(0, Math.min(pontos.length - 2, hi));
}

/** Amostra o valor da faixa no tempo local t (segundos), com hold nas pontas e busca binaria. */
export function amostrar(pontos, t, padrao = 1.0) {
    if (!Array.isArray(pontos) || pontos.length === 0) return padrao;
    const tempo = Number.isFinite(t) ? t : 0.0;
    const first = pontos[0];
    if (tempo <= first.time_offset_s) return first.value;
    const last = pontos[pontos.length - 1];
    if (tempo >= last.time_offset_s) return last.value;

    const i = _encontrarIndiceIntervalo(pontos, tempo);
    const k0 = pontos[i];
    const k1 = pontos[i + 1];
    const dt = k1.time_offset_s - k0.time_offset_s;
    if (dt <= EPS_TEMPO) return k1.value;
    if (k0.easing === "hold") return k0.value;

    const frac = (tempo - k0.time_offset_s) / dt;
    return k0.value + (k1.value - k0.value) * frac;
}

/** Produto das faixas volume e volume_nivelador de um clipe no tempo local (s). */
export function amostrarClipVolume(cut, localTimeS) {
    if (!cut || !cut.keyframes) return 1.0;
    const kfVol = cut.keyframes.volume;
    const kfNiv = cut.keyframes.volume_nivelador;
    const hasVol = Array.isArray(kfVol) && kfVol.length > 0;
    const hasNiv = Array.isArray(kfNiv) && kfNiv.length > 0;
    if (!hasVol && !hasNiv) return 1.0;
    let g = 1.0;
    if (hasVol) g *= amostrar(kfVol, localTimeS, 1.0);
    if (hasNiv) g *= amostrar(kfNiv, localTimeS, 1.0);
    return Number.isFinite(g) ? _clamp(g, VOLUME_MIN, VOLUME_MAX) : 1.0;
}

function _easingNoTempo(pontos, t) {
    if (!pontos.length) return "linear";
    if (t < pontos[0].time_offset_s) return "linear";
    if (t >= pontos[pontos.length - 1].time_offset_s) return pontos[pontos.length - 1].easing || "linear";
    const i = _encontrarIndiceIntervalo(pontos, t);
    return pontos[i].easing || "linear";
}

/**
 * Desloca todos os pontos da faixa por deltaS segundos.
 * Para trim de cabeca (deltaS < 0), insere ponto de fronteira em t=0 com o valor interpolado.
 */
export function deslocar(pontos, deltaS, opcoes = {}) {
    const norm = normalizar(pontos, opcoes);
    if (norm.length === 0) return [];
    const delta = Number(deltaS) || 0.0;
    if (Math.abs(delta) <= 1e-12) return norm.map(p => ({ ...p }));

    if (delta > 0) {
        return normalizar(
            norm.map(p => ({ ...p, time_offset_s: _arredTempo(p.time_offset_s + delta) })),
            opcoes
        );
    }

    const corte = -delta;
    const valCorte = amostrar(norm, corte);
    const easingCorte = _easingNoTempo(norm, corte);
    const saida = [{ time_offset_s: 0.0, value: valCorte, easing: easingCorte }];
    for (const p of norm) {
        if (p.time_offset_s > corte + EPS_TEMPO) {
            saida.push({
                time_offset_s: _arredTempo(p.time_offset_s - corte),
                value: p.value,
                easing: p.easing,
            });
        }
    }
    return normalizar(saida, opcoes);
}

/**
 * Divide uma faixa no instante local tauS (segundos), preservando o valor interpolado
 * nas bordas de esquerda e direita.
 */
export function dividir(pontos, tauS, opcoes = {}) {
    const norm = normalizar(pontos, opcoes);
    if (norm.length === 0) return { esquerda: [], direita: [] };
    const tau = Math.max(0.0, Number(tauS) || 0.0);
    const valTau = amostrar(norm, tau);
    const easingTau = _easingNoTempo(norm, tau);

    const esq = [];
    for (const p of norm) {
        if (p.time_offset_s < tau - EPS_TEMPO) {
            esq.push({ ...p });
        }
    }
    esq.push({ time_offset_s: _arredTempo(tau), value: valTau, easing: "linear" });

    const dir = [{ time_offset_s: 0.0, value: valTau, easing: easingTau }];
    for (const p of norm) {
        if (p.time_offset_s > tau + EPS_TEMPO) {
            dir.push({
                time_offset_s: _arredTempo(p.time_offset_s - tau),
                value: p.value,
                easing: p.easing,
            });
        }
    }

    return {
        esquerda: normalizar(esq, opcoes),
        direita: normalizar(dir, opcoes),
    };
}
