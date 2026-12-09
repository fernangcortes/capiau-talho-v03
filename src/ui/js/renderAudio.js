// renderAudio.js — lado navegador do processamento offline da cadeia de áudio E2.
//
// Usa exatamente o mesmo módulo `audioCadeia.js` do player ao vivo dentro de um
// `OfflineAudioContext(2, totalFrames + latencia, 48000)`, lê o PCM f32le via
// HTTP Range e devolve a fatia mantida via HTTP PUT com `Blob`.
import {
    CADEIA_AUDIO_VERSAO,
    LIMITES,
    normalizarEfeitosAudio,
    precisaGate,
    topologiaCadeia,
    criarNosCadeia,
    criarGate,
    carregarGate,
    aplicarParametros,
    ligarCadeia,
} from "./audioCadeia.js";

const SAMPLE_RATE = 48000;
const LATENCIA_COMPRESSOR_48K = 288;
const PISO_DB = -200.0;

function _rmsParaDb(sumSq, totalAmostras) {
    if (!totalAmostras || sumSq <= 0) return PISO_DB;
    const rms = Math.sqrt(sumSq / totalAmostras);
    if (!Number.isFinite(rms) || rms <= 1e-10) return PISO_DB;
    return 20 * Math.log10(rms);
}

function _peakParaDb(peak) {
    if (!Number.isFinite(peak) || peak <= 1e-10) return PISO_DB;
    return 20 * Math.log10(peak);
}

/**
 * Processa uma janela de áudio PCM f32le através do grafo WebAudio E2 e envia
 * a fatia mantida (já com latência compensada) via PUT de Blob.
 */
async function processar(cfg) {
    const {
        urlEntrada,
        urlSaida,
        byteInicio,
        byteFim,
        canaisEntrada,
        totalFrames,
        manterDe,
        manterAte,
        efeitos,
        compensarLatencia = true,
    } = cfg || {};

    if (!urlEntrada || !urlSaida) {
        throw new Error("urlEntrada e urlSaida são obrigatórios.");
    }

    const fetchOpts = byteInicio != null
        ? { headers: { Range: `bytes=${byteInicio}-${byteFim}` } }
        : undefined;
    const respEntrada = await fetch(urlEntrada, fetchOpts);
    if (!respEntrada.ok && respEntrada.status !== 206) {
        throw new Error(`Falha ao baixar entrada de áudio (HTTP ${respEntrada.status}).`);
    }

    const bufEntrada = await respEntrada.arrayBuffer();
    const canaisIn = Math.max(1, Math.floor(Number(canaisEntrada) || 2));
    const f32In = new Float32Array(bufEntrada);
    const framesDisponiveis = Math.floor(f32In.length / canaisIn);
    const nIn = (totalFrames != null && Number.isFinite(Number(totalFrames)))
        ? Math.max(0, Math.min(framesDisponiveis, Math.floor(Number(totalFrames))))
        : framesDisponiveis;

    if (nIn <= 0) {
        throw new Error("Janela de áudio vazia (totalFrames <= 0).");
    }

    const p = normalizarEfeitosAudio(efeitos);
    const usouComp = !!(p && p.dynOn && p.compRatio > 1);
    const latencia = (compensarLatencia && usouComp) ? LATENCIA_COMPRESSOR_48K : 0;

    const ctx = new OfflineAudioContext(2, nIn + latencia, SAMPLE_RATE);
    const audioBuf = ctx.createBuffer(2, nIn, SAMPLE_RATE);
    const ch0 = audioBuf.getChannelData(0);
    const ch1 = audioBuf.getChannelData(1);

    if (canaisIn === 1) {
        for (let i = 0; i < nIn; i++) {
            const s = f32In[i] || 0;
            ch0[i] = s;
            ch1[i] = s;
        }
    } else {
        for (let i = 0; i < nIn; i++) {
            const base = i * canaisIn;
            ch0[i] = f32In[base] || 0;
            ch1[i] = f32In[base + 1] || 0;
        }
    }

    const manterIni = Math.max(0, Math.min(nIn, Math.floor(Number(manterDe ?? 0))));
    const manterFim = Math.max(manterIni, Math.min(nIn, Math.floor(Number(manterAte ?? nIn))));

    let sumSqIn = 0;
    for (let i = manterIni; i < manterFim; i++) {
        const l = ch0[i];
        const r = ch1[i];
        sumSqIn += l * l + r * r;
    }
    const rmsEntradaDb = _rmsParaDb(sumSqIn, (manterFim - manterIni) * 2);

    const source = ctx.createBufferSource();
    source.buffer = audioBuf;

    let gate = null;
    if (precisaGate(p)) {
        await carregarGate(ctx, "js/audioGateWorklet.js");
        gate = criarGate(ctx);
    }

    const nos = criarNosCadeia(ctx);
    if (p) {
        aplicarParametros(nos, gate, p);
    }
    const topo = topologiaCadeia(p, !!gate);
    ligarCadeia(nos, gate, source, ctx.destination, topo);

    source.start(0);
    const outBuf = await ctx.startRendering();

    const outLen = outBuf.length;
    const iniOut = Math.max(0, Math.min(outLen, manterIni + latencia));
    const fimOut = Math.max(iniOut, Math.min(outLen, manterFim + latencia));
    const nOut = fimOut - iniOut;

    const outL = outBuf.getChannelData(0);
    const outR = outBuf.numberOfChannels > 1 ? outBuf.getChannelData(1) : outL;
    const intercalado = new Float32Array(nOut * 2);

    let sumSqOut = 0;
    let peakOut = 0;
    for (let i = 0; i < nOut; i++) {
        const l = outL[iniOut + i];
        const r = outR[iniOut + i];
        intercalado[i * 2] = l;
        intercalado[i * 2 + 1] = r;
        sumSqOut += l * l + r * r;
        const al = l < 0 ? -l : l;
        const ar = r < 0 ? -r : r;
        if (al > peakOut) peakOut = al;
        if (ar > peakOut) peakOut = ar;
    }

    const rmsSaidaDb = _rmsParaDb(sumSqOut, nOut * 2);
    const peakSaidaDb = _peakParaDb(peakOut);

    // Regra obrigatória (R4/MA9): sempre enviar Blob no PUT (Uint8Array é ~15x mais lento).
    const blob = new Blob([intercalado.buffer], { type: "application/octet-stream" });
    const respSaida = await fetch(urlSaida, { method: "PUT", body: blob });
    if (!respSaida.ok) {
        throw new Error(`Falha ao gravar saída de áudio (HTTP ${respSaida.status}).`);
    }

    return {
        ok: true,
        frames: nOut,
        latencia,
        rmsEntradaDb,
        rmsSaidaDb,
        peakSaidaDb,
        usouGate: !!gate,
        usouComp,
    };
}

window.RENDER_AUDIO = {
    versao: CADEIA_AUDIO_VERSAO,
    limites: LIMITES,
    processar,
};
window.RENDER_AUDIO_PRONTO = true;
