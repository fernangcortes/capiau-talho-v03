// Módulo compartilhado do grafo WebAudio E2 e barramento de medição estéreo (VU / Peak Meter).
// 100% livre de DOM (nunca acessa window/document) para rodar tanto no player ao vivo
// quanto no OfflineAudioContext de render_audio.html e nos autotestes em Node ESM.

export const CADEIA_AUDIO_VERSAO = 1;

export const LIMITES = Object.freeze({
    HPF_MAX_HZ: 20000,
    EQ_GAIN_MIN_DB: -12,
    EQ_GAIN_MAX_DB: 12,
    GATE_DB_MIN: -90,
    GATE_DB_DESLIGADO: -90,
    COMP_RATIO_MIN: 1,
    COMP_RATIO_MAX: 20,
    COMP_THRESH_MIN_DB: -60,
    COMP_THRESH_MAX_DB: 0,
    MAKEUP_MIN_DB: -12,
    MAKEUP_MAX_DB: 12,
    DEFAULT_GATE_DB: -45,
    DEFAULT_COMP_RATIO: 2.0,
    DEFAULT_COMP_THRESH_DB: -18,
    DEFAULT_MAKEUP_DB: 0,
    LOW_FREQ_HZ: 250,
    MID_FREQ_HZ: 1000,
    MID_Q: 1.0,
    HIGH_FREQ_HZ: 3000,
});

// Maior nível linear do volume de clipe: +15 dB. Único lugar no lado JS; o par em Python é
// NIVEL_MAXIMO_CLIPE em src/export/ir_timeline.py (tests/test_reforco_volume.py exige que batam).
export const NIVEL_MAXIMO_CLIPE = 5.6234;

export const MEDIDOR_DB_MIN = -60;
export const MEDIDOR_DB_MAX = 0;
export const MEDIDOR_LIMIAR_CLIP_DB = -0.1;

/**
 * Normaliza clip.effects para os parâmetros do grafo E2.
 * Retorna null quando não há efeito de áudio ativo (ausente ou disabled: true):
 * efeito desligado = bloco fora da cadeia (bypass), nunca mudo.
 */
export function normalizarEfeitosAudio(efeitos) {
    const lista = Array.isArray(efeitos) ? efeitos : [];
    const num = (v, def) => (typeof v === "number" && Number.isFinite(v)) ? v : def;
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const eq = lista.find(e => e && e.type === "audio_eq") || null;
    const dyn = lista.find(e => e && e.type === "audio_dynamics") || null;
    const eqOn = !!(eq && !eq.disabled);
    const dynOn = !!(dyn && !dyn.disabled);
    if (!eqOn && !dynOn) return null;
    return {
        eqOn,
        dynOn,
        hpfHz: eqOn ? clamp(num(eq.hpf, 0), 0, LIMITES.HPF_MAX_HZ) : 0,
        lowDb: eqOn ? clamp(num(eq.low, 0), LIMITES.EQ_GAIN_MIN_DB, LIMITES.EQ_GAIN_MAX_DB) : 0,
        midDb: eqOn ? clamp(num(eq.mid, 0), LIMITES.EQ_GAIN_MIN_DB, LIMITES.EQ_GAIN_MAX_DB) : 0,
        highDb: eqOn ? clamp(num(eq.high, 0), LIMITES.EQ_GAIN_MIN_DB, LIMITES.EQ_GAIN_MAX_DB) : 0,
        gateDb: dynOn ? clamp(num(dyn.gate_db, LIMITES.DEFAULT_GATE_DB), LIMITES.GATE_DB_MIN, 0) : LIMITES.GATE_DB_DESLIGADO,
        compRatio: dynOn ? clamp(num(dyn.comp_ratio, LIMITES.DEFAULT_COMP_RATIO), LIMITES.COMP_RATIO_MIN, LIMITES.COMP_RATIO_MAX) : 1,
        compThreshDb: dynOn ? clamp(num(dyn.comp_thresh_db, LIMITES.DEFAULT_COMP_THRESH_DB), LIMITES.COMP_THRESH_MIN_DB, LIMITES.COMP_THRESH_MAX_DB) : 0,
        makeupDb: dynOn ? clamp(num(dyn.makeup_db, LIMITES.DEFAULT_MAKEUP_DB), LIMITES.MAKEUP_MIN_DB, LIMITES.MAKEUP_MAX_DB) : 0,
    };
}

/** Nível linear do volume do clipe, em [0, NIVEL_MAXIMO_CLIPE]; sem efeito ou desligado = 1. */
export function nivelVolumeClipe(efeitos) {
    const ef = (Array.isArray(efeitos) ? efeitos : []).find(e => e && e.type === "volume");
    if (!ef || ef.disabled) return 1.0;
    const bruto = ef.level !== undefined ? ef.level : (ef.gain !== undefined ? ef.gain : 1.0);
    if (typeof bruto !== "number" || !Number.isFinite(bruto)) return 1.0;
    return Math.max(0, Math.min(NIVEL_MAXIMO_CLIPE, bruto));
}

/** Parte do volume acima de 0 dB. `el.volume` para em 1; este ganho vai no nó `reforco`. */
export function reforcoDoClipe(efeitos) {
    return Math.max(1.0, nivelVolumeClipe(efeitos));
}

/**
 * Parâmetros da cadeia AO VIVO: os do contrato E2 mais o `reforco` do volume. O render offline
 * usa `normalizarEfeitosAudio`, sem reforço: ali o FFmpeg já aplicou o volume antes da página.
 */
export function normalizarCadeiaAoVivo(efeitos) {
    const p = normalizarEfeitosAudio(efeitos);
    const reforco = reforcoDoClipe(efeitos);
    if (reforco <= 1.0) return p;
    if (p) return { ...p, reforco };
    return {
        eqOn: false, dynOn: false, hpfHz: 0, lowDb: 0, midDb: 0, highDb: 0,
        gateDb: LIMITES.GATE_DB_DESLIGADO, compRatio: 1, compThreshDb: 0, makeupDb: 0,
        reforco,
    };
}

/** true quando a dinâmica está ativa e o gate está acima do piso de desligamento (-90 dB). */
export function precisaGate(p) {
    return !!(p && p.dynOn && p.gateDb > LIMITES.GATE_DB_DESLIGADO);
}

/** Ordem fechada do contrato E2; blocos desligados simplesmente saem da lista. */
export function topologiaCadeia(p, comGate) {
    if (!p) return "fonte>destino";
    const t = ["fonte"];
    if (p.reforco > 1) t.push("reforco");
    if (!p.eqOn && !p.dynOn) return t.concat("destino").join(">");
    if (p.eqOn && p.hpfHz > 0) t.push("hpf");
    if (p.eqOn) t.push("low", "mid", "high");
    if (comGate && precisaGate(p)) t.push("gate");
    if (p.dynOn && p.compRatio > 1) t.push("comp");
    t.push("makeup", "destino");
    return t.join(">");
}

/** Cria os nós comuns do grafo E2 (sem a fonte, que varia entre ao vivo e offline). */
export function criarNosCadeia(ctx) {
    const nos = {};
    nos.hpf = ctx.createBiquadFilter();
    nos.hpf.type = "highpass";
    nos.low = ctx.createBiquadFilter();
    nos.low.type = "lowshelf";
    nos.low.frequency.value = LIMITES.LOW_FREQ_HZ;
    nos.mid = ctx.createBiquadFilter();
    nos.mid.type = "peaking";
    nos.mid.frequency.value = LIMITES.MID_FREQ_HZ;
    nos.mid.Q.value = LIMITES.MID_Q;
    nos.high = ctx.createBiquadFilter();
    nos.high.type = "highshelf";
    nos.high.frequency.value = LIMITES.HIGH_FREQ_HZ;
    nos.comp = ctx.createDynamicsCompressor();
    nos.makeup = ctx.createGain();
    nos.reforco = ctx.createGain();
    return nos;
}

/** Instancia o AudioWorkletNode do gate quando o construtor estiver disponível. */
export function criarGate(ctx, WorkletNodeCtor = globalThis.AudioWorkletNode) {
    if (!ctx || typeof WorkletNodeCtor !== "function") return null;
    return new WorkletNodeCtor(ctx, "capiau-audio-gate");
}

/** Avisa o processador do gate para encerrar. Sem volta: use só ao descartar o grafo do elemento. */
export function encerrarGate(gate) {
    if (gate && gate.port && typeof gate.port.postMessage === "function") gate.port.postMessage("encerrar");
}

/** Carrega o módulo do worklet de gate no AudioContext ou OfflineAudioContext dado. */
export function carregarGate(ctx, url = "js/audioGateWorklet.js") {
    if (!ctx || !ctx.audioWorklet || typeof ctx.audioWorklet.addModule !== "function") {
        return Promise.resolve(false);
    }
    return ctx.audioWorklet.addModule(url);
}

/** Desconecta todos os nós internos do grafo, ignorando nós já desconectados. */
export function desconectarNosCadeia(nos, gate, fonte) {
    const lista = [fonte, nos?.reforco, nos?.hpf, nos?.low, nos?.mid, nos?.high, gate, nos?.comp, nos?.makeup];
    for (let i = 0; i < lista.length; i++) {
        const n = lista[i];
        try {
            if (n && typeof n.disconnect === "function") n.disconnect();
        } catch (_) {
            /* já estava solto */
        }
    }
}

/** Aplica os valores normalizados de EQ, gate, compressor e makeup aos nós do grafo. */
export function aplicarParametros(nos, gate, p) {
    if (!nos || !p) return;
    if (p.reforco > 1) nos.reforco.gain.value = p.reforco;
    if (p.eqOn && p.hpfHz > 0) nos.hpf.frequency.value = p.hpfHz;
    if (p.eqOn) {
        nos.low.gain.value = p.lowDb;
        nos.mid.gain.value = p.midDb;
        nos.high.gain.value = p.highDb;
    }
    if (gate) gate.parameters.get("threshold").value = p.gateDb;
    if (p.dynOn && p.compRatio > 1) {
        nos.comp.threshold.value = p.compThreshDb;
        nos.comp.ratio.value = p.compRatio;
    }
    nos.makeup.gain.value = Math.pow(10, p.makeupDb / 20);
}

/** Desconecta e religa a cadeia na ordem exata da topologia E2 até o destino informado. */
export function ligarCadeia(nos, gate, fonte, destino, topologia) {
    desconectarNosCadeia(nos, gate, fonte);
    const mapa = {
        reforco: nos?.reforco,
        hpf: nos?.hpf,
        low: nos?.low,
        mid: nos?.mid,
        high: nos?.high,
        gate,
        comp: nos?.comp,
        makeup: nos?.makeup,
    };
    const nomes = String(topologia || "fonte>destino").split(">");
    let atual = fonte;
    for (let i = 1; i < nomes.length; i++) {
        const prox = nomes[i] === "destino" ? destino : mapa[nomes[i]];
        atual.connect(prox);
        atual = prox;
    }
    return topologia;
}

/** Converte amplitude linear em dBFS; amplitudes <= 1e-6 retornam -Infinity. */
export function amplitudeParaDb(amp) {
    if (typeof amp !== "number" || !Number.isFinite(amp) || amp <= 1e-6) return -Infinity;
    return 20 * Math.log10(amp);
}

/** Mapeia nível em dBFS (padrão -60..0 dBFS) para percentual linear 0..100%. */
export function dbParaPercentualMedidor(db, minDb = MEDIDOR_DB_MIN, maxDb = MEDIDOR_DB_MAX) {
    if (typeof db !== "number" || Number.isNaN(db) || db <= minDb) return 0;
    if (db >= maxDb) return 100;
    return ((db - minDb) / (maxDb - minDb)) * 100;
}

/** Calcula o pico absoluto de um bloco de amostras Float32Array/Array ou Uint8Array. */
export function calcularPicoAmostras(amostras) {
    if (!amostras || typeof amostras.length !== "number" || amostras.length === 0) return 0;
    const isByte = (typeof Uint8Array !== "undefined" && amostras instanceof Uint8Array);
    let pico = 0;
    for (let i = 0; i < amostras.length; i++) {
        const bruto = amostras[i];
        if (typeof bruto !== "number" || !Number.isFinite(bruto)) continue;
        const val = isByte ? Math.abs((bruto - 128) / 128) : Math.abs(bruto);
        if (val > pico) pico = val;
    }
    return pico;
}

/**
 * Cria um barramento agregador estéreo conectado ao destino do AudioContext e
 * derivado em paralelo para dois AnalyserNodes (L e R), sem duplicar createMediaElementSource.
 * Retorna null quando o contexto não suporta ChannelSplitter/Analyser.
 */
export function criarBarramentoMedidor(ctx, fftSize = 2048) {
    if (
        !ctx ||
        typeof ctx.createGain !== "function" ||
        typeof ctx.createChannelSplitter !== "function" ||
        typeof ctx.createAnalyser !== "function"
    ) {
        return null;
    }
    const entrada = ctx.createGain();
    entrada.gain.value = 1.0;
    try {
        entrada.channelCount = 2;
        entrada.channelCountMode = "explicit";
        entrada.channelInterpretation = "speakers";
    } catch (_) {
        /* mocks parciais podem ignorar propriedades de canal */
    }
    entrada.connect(ctx.destination);

    const splitter = ctx.createChannelSplitter(2);
    const analyserL = ctx.createAnalyser();
    const analyserR = ctx.createAnalyser();
    const tamanho = Math.max(32, Number(fftSize) || 2048);
    analyserL.fftSize = tamanho;
    analyserR.fftSize = tamanho;
    analyserL.smoothingTimeConstant = 0.0;
    analyserR.smoothingTimeConstant = 0.0;

    entrada.connect(splitter);
    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, 1);

    const lenL = analyserL.fftSize || tamanho;
    const lenR = analyserR.fftSize || tamanho;
    const usaFloat = typeof analyserL.getFloatTimeDomainData === "function" &&
        typeof analyserR.getFloatTimeDomainData === "function";
    const bufL = usaFloat ? new Float32Array(lenL) : new Uint8Array(lenL);
    const bufR = usaFloat ? new Float32Array(lenR) : new Uint8Array(lenR);

    return { entrada, splitter, analyserL, analyserR, bufL, bufR };
}

/** Carrega o worklet do limitador do mix (o par ao vivo do `alimiter` do export). */
export function carregarLimitador(ctx, url = "js/audioLimitadorWorklet.js") {
    return carregarGate(ctx, url);
}

/** Instancia o limitador do mix, estéreo como o barramento. Devolve null sem AudioWorklet. */
export function criarLimitador(ctx, WorkletNodeCtor = globalThis.AudioWorkletNode) {
    if (!ctx || typeof WorkletNodeCtor !== "function") return null;
    return new WorkletNodeCtor(ctx, "capiau-audio-limitador", {
        outputChannelCount: [2], channelCount: 2, channelCountMode: "explicit",
    });
}

/**
 * Liga a saída do barramento ao destino, passando pelo limitador quando houver. O medidor lê
 * ANTES dele de propósito: a luz de saturação mostra o que passou de 0 dBFS.
 */
export function ligarSaidaMedidor(medidor, destino, limitador, usarLimitador) {
    medidor.entrada.disconnect();
    if (limitador) limitador.disconnect();
    medidor.entrada.connect(medidor.splitter);
    if (usarLimitador && limitador) {
        medidor.entrada.connect(limitador);
        limitador.connect(destino);
    } else {
        medidor.entrada.connect(destino);
    }
}

/** Lê os picos instantâneos L/R do barramento medidor e converte para dBFS, % e estado de clip. */
export function lerNiveisMedidor(medidor) {
    if (!medidor || !medidor.analyserL || !medidor.analyserR) {
        return {
            peakL: 0, peakR: 0,
            dbL: -Infinity, dbR: -Infinity,
            pctL: 0, pctR: 0,
            clippedL: false, clippedR: false, clipped: false,
        };
    }
    const { analyserL, analyserR, bufL, bufR } = medidor;
    if (typeof analyserL.getFloatTimeDomainData === "function") {
        analyserL.getFloatTimeDomainData(bufL);
    } else if (typeof analyserL.getByteTimeDomainData === "function") {
        analyserL.getByteTimeDomainData(bufL);
    }
    if (typeof analyserR.getFloatTimeDomainData === "function") {
        analyserR.getFloatTimeDomainData(bufR);
    } else if (typeof analyserR.getByteTimeDomainData === "function") {
        analyserR.getByteTimeDomainData(bufR);
    }

    const peakL = calcularPicoAmostras(bufL);
    const peakR = calcularPicoAmostras(bufR);
    const dbL = amplitudeParaDb(peakL);
    const dbR = amplitudeParaDb(peakR);
    const pctL = dbParaPercentualMedidor(dbL);
    const pctR = dbParaPercentualMedidor(dbR);
    const clippedL = dbL >= MEDIDOR_LIMIAR_CLIP_DB || peakL >= 0.999;
    const clippedR = dbR >= MEDIDOR_LIMIAR_CLIP_DB || peakR >= 0.999;

    return {
        peakL,
        peakR,
        dbL,
        dbR,
        pctL,
        pctR,
        clippedL,
        clippedR,
        clipped: clippedL || clippedR,
    };
}
