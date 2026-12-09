// Autoteste Task 19 (2B.1) — Medidor de Nivel de Audio Estereo em Tempo Real (VU / Peak Meter)
// Valida funcoes puras de audioCadeia.js e integracao com ProgramPlayer em player.js.
// Roda em Node ESM puro: node tests/autoteste_audio_meter.mjs

import assert from "node:assert/strict";

// ───────────────────── 1. Polyfills globais + DOM simulado antes de importar player.js ─────────────────────
const domElementos = new Map();

function criarElementoDom(id) {
    const listeners = new Map();
    const attrs = new Map();
    const classes = new Set();
    const styleObj = {
        setProperty(k, v) { this[k] = String(v); },
        getPropertyValue(k) { return this[k] || ""; },
    };
    const el = {
        id: id || "",
        style: styleObj,
        dataset: {},
        innerHTML: "",
        textContent: "",
        paused: true,
        muted: false,
        volume: 1.0,
        currentTime: 0,
        playbackRate: 1.0,
        readyState: 4,
        seeking: false,
        classList: {
            add(c) { classes.add(c); },
            remove(c) { classes.delete(c); },
            toggle(c, force) {
                if (force === undefined) {
                    if (classes.has(c)) { classes.delete(c); return false; }
                    classes.add(c);
                    return true;
                }
                if (force) { classes.add(c); return true; }
                classes.delete(c);
                return false;
            },
            contains(c) { return classes.has(c); },
        },
        setAttribute(k, v) {
            const val = String(v);
            attrs.set(k, val);
            this[k] = val;
        },
        getAttribute(k) {
            return attrs.has(k) ? attrs.get(k) : null;
        },
        removeAttribute(k) {
            attrs.delete(k);
            delete this[k];
        },
        addEventListener(tipo, fn) {
            if (!listeners.has(tipo)) listeners.set(tipo, []);
            listeners.get(tipo).push(fn);
        },
        removeEventListener(tipo, fn) {
            const arr = listeners.get(tipo);
            if (!arr) return;
            const i = arr.indexOf(fn);
            if (i >= 0) arr.splice(i, 1);
        },
        click() {
            const arr = listeners.get("click") || [];
            const evt = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} };
            for (const fn of arr.slice()) fn(evt);
        },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        appendChild() {},
        remove() {},
        focus() {},
        play: async () => {},
        pause() { this.paused = true; },
        load() {},
    };
    return el;
}

for (const id of [
    "program-player-panel",
    "program-audio-meter-resizer",
    "program-audio-meter",
    "program-audio-meter-fill-l",
    "program-audio-meter-fill-r",
    "program-audio-meter-peak-l",
    "program-audio-meter-peak-r",
    "program-audio-meter-clip",
    "reopen-program-audio-meter",
]) {
    domElementos.set(id, criarElementoDom(id));
}

class FakeNo {
    constructor(papel) {
        this.papel = papel || "no";
        this.connections = [];
        this.gain = { value: 0 };
        this.frequency = { value: 0 };
        this.Q = { value: 0 };
        this.threshold = { value: 0 };
        this.ratio = { value: 0 };
        this.channelCount = 2;
        this.channelCountMode = "max";
        this.channelInterpretation = "speakers";
    }
    connect(dest, outIdx = 0) {
        this.connections.push({ dest, outIdx });
        return dest;
    }
    disconnect() {
        this.connections.length = 0;
    }
}

class FakeAnalyser extends FakeNo {
    constructor(papel, leitorAmostras) {
        super(papel);
        this.fftSize = 2048;
        this.smoothingTimeConstant = 0.8;
        this._leitorAmostras = leitorAmostras;
    }
    getFloatTimeDomainData(buf) {
        const fonte = this._leitorAmostras();
        buf.fill(0);
        if (fonte) {
            const n = Math.min(buf.length, fonte.length);
            for (let i = 0; i < n; i++) buf[i] = fonte[i];
        }
    }
}

class FakeAudioWorkletNode extends FakeNo {
    constructor(ctx, name) {
        super(`worklet:${name}`);
        this._params = new Map([["threshold", { value: -45 }]]);
        this.parameters = { get: (k) => this._params.get(k) };
    }
}

class FakeContextoAnalisador {
    constructor() {
        this.state = "running";
        this.destination = new FakeNo("destination");
        this.fontesCriadas = new Map();
        this.analysers = [];
        this.splitters = [];
        this.gains = [];
        this._amostrasL = new Float32Array(2048);
        this._amostrasR = new Float32Array(2048);
        this.audioWorklet = { addModule: () => Promise.resolve(true) };
        FakeContextoAnalisador.ultimaInstancia = this;
    }
    setAmostras(amostrasL, amostrasR) {
        this._amostrasL = amostrasL instanceof Float32Array ? amostrasL : new Float32Array(amostrasL || []);
        this._amostrasR = amostrasR instanceof Float32Array ? amostrasR : new Float32Array(amostrasR || []);
    }
    resume() { this.state = "running"; return Promise.resolve(); }
    createGain() {
        const g = new FakeNo("gain");
        this.gains.push(g);
        return g;
    }
    createBiquadFilter() { return new FakeNo("biquad"); }
    createDynamicsCompressor() { return new FakeNo("comp"); }
    createChannelSplitter(n = 2) {
        const s = new FakeNo(`splitter(${n})`);
        s.numberOfOutputs = n;
        this.splitters.push(s);
        return s;
    }
    createAnalyser() {
        const idx = this.analysers.length;
        const a = new FakeAnalyser(
            idx === 0 ? "analyserL" : "analyserR",
            () => (idx === 0 ? this._amostrasL : this._amostrasR)
        );
        this.analysers.push(a);
        return a;
    }
    createMediaElementSource(el) {
        this.fontesCriadas.set(el, (this.fontesCriadas.get(el) || 0) + 1);
        return new FakeNo("mediaSource");
    }
}
FakeContextoAnalisador.ultimaInstancia = null;

globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
};
globalThis.localStorage = {
    _data: {},
    getItem(k) { return Object.prototype.hasOwnProperty.call(this._data, k) ? this._data[k] : null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; },
    clear() { this._data = {}; },
};
globalThis.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
globalThis.AudioContext = FakeContextoAnalisador;
globalThis.webkitAudioContext = FakeContextoAnalisador;
globalThis.AudioWorkletNode = FakeAudioWorkletNode;
globalThis.document = {
    defaultView: globalThis,
    getElementById: (id) => domElementos.get(id) || null,
    createElement: (tag) => criarElementoDom(tag),
    querySelector: (sel) => (sel && sel.startsWith("#") ? (domElementos.get(sel.slice(1)) || null) : null),
    querySelectorAll: () => [],
    body: { appendChild() {}, removeChild() {} },
    addEventListener: () => {},
    removeEventListener: () => {},
};

// ───────────────────── 2. Importacoes da aplicacao ─────────────────────
const {
    amplitudeParaDb,
    dbParaPercentualMedidor,
    calcularPicoAmostras,
    criarBarramentoMedidor,
    lerNiveisMedidor,
} = await import("../src/ui/js/audioCadeia.js");

// ───────────────────── 3. Bateria 1: Funcoes puras do medidor em audioCadeia.js ─────────────────────
{
    // amplitudeParaDb
    assert.strictEqual(amplitudeParaDb(0), -Infinity);
    assert.strictEqual(amplitudeParaDb(1e-7), -Infinity);
    assert.strictEqual(amplitudeParaDb(-0.5), -Infinity);
    assert.strictEqual(amplitudeParaDb(NaN), -Infinity);
    assert.strictEqual(amplitudeParaDb(Infinity), -Infinity);
    assert.strictEqual(amplitudeParaDb(1.0), 0);
    assert.ok(Math.abs(amplitudeParaDb(0.5) - (-6.020599913279624)) < 1e-4, "0.5 deve dar ~ -6.0206 dBFS");
    assert.ok(Math.abs(amplitudeParaDb(0.25) - (-12.041199826559248)) < 1e-4, "0.25 deve dar ~ -12.0412 dBFS");
    assert.ok(Math.abs(amplitudeParaDb(0.12589254) - (-18.0)) < 1e-4, "0.12589254 deve dar ~ -18.0 dBFS");
    assert.ok(Math.abs(amplitudeParaDb(0.001) - (-60.0)) < 1e-6, "0.001 deve dar -60.0 dBFS");

    // dbParaPercentualMedidor
    assert.strictEqual(dbParaPercentualMedidor(-Infinity), 0);
    assert.strictEqual(dbParaPercentualMedidor(-90), 0);
    assert.strictEqual(dbParaPercentualMedidor(-60), 0);
    assert.strictEqual(dbParaPercentualMedidor(-30), 50);
    assert.strictEqual(dbParaPercentualMedidor(-18), 70);
    assert.strictEqual(dbParaPercentualMedidor(-6), 90);
    assert.strictEqual(dbParaPercentualMedidor(0), 100);
    assert.strictEqual(dbParaPercentualMedidor(3), 100);

    // calcularPicoAmostras
    assert.strictEqual(calcularPicoAmostras(null), 0);
    assert.strictEqual(calcularPicoAmostras(new Float32Array(0)), 0);
    assert.strictEqual(calcularPicoAmostras(new Float32Array([0.1, -0.75, 0.5])), 0.75);
    assert.ok(Math.abs(calcularPicoAmostras(new Float32Array([-0.2, 0.85, -0.4])) - 0.85) < 1e-6);
    assert.strictEqual(calcularPicoAmostras(new Uint8Array([128, 128, 128])), 0);
    assert.ok(Math.abs(calcularPicoAmostras(new Uint8Array([128, 255, 128])) - (127 / 128)) < 1e-9);
    assert.strictEqual(calcularPicoAmostras(new Uint8Array([128, 0, 200])), 1.0);

    // criarBarramentoMedidor + lerNiveisMedidor
    const ctx = new FakeContextoAnalisador();
    const medidor = criarBarramentoMedidor(ctx, 1024);
    assert.ok(medidor, "criarBarramentoMedidor deve retornar objeto valido");
    assert.strictEqual(medidor.entrada.channelCount, 2);
    assert.strictEqual(medidor.entrada.channelCountMode, "explicit");
    assert.strictEqual(medidor.entrada.channelInterpretation, "speakers");
    assert.ok(medidor.entrada.connections.some(c => c.dest === ctx.destination));
    assert.ok(medidor.entrada.connections.some(c => c.dest === medidor.splitter));
    assert.ok(medidor.splitter.connections.some(c => c.dest === medidor.analyserL && c.outIdx === 0));
    assert.ok(medidor.splitter.connections.some(c => c.dest === medidor.analyserR && c.outIdx === 1));

    // Separacao L/R independente sem clipping
    ctx.setAmostras(new Float32Array([0.5, -0.25]), new Float32Array([0.0316227766, 0.01]));
    const niv1 = lerNiveisMedidor(medidor);
    assert.ok(Math.abs(niv1.peakL - 0.5) < 1e-6);
    assert.ok(Math.abs(niv1.peakR - 0.0316227766) < 1e-6);
    assert.ok(Math.abs(niv1.dbL - (-6.0206)) < 1e-3);
    assert.ok(Math.abs(niv1.dbR - (-30.0)) < 1e-3);
    assert.strictEqual(niv1.clippedL, false);
    assert.strictEqual(niv1.clippedR, false);
    assert.strictEqual(niv1.clipped, false);

    // Clipping >= -0.1 dBFS em canal independente (R clipa, L nao)
    const ampClip = Math.pow(10, -0.09 / 20);
    ctx.setAmostras(new Float32Array([0.5]), new Float32Array([ampClip]));
    const niv2 = lerNiveisMedidor(medidor);
    assert.strictEqual(niv2.clippedL, false);
    assert.strictEqual(niv2.clippedR, true);
    assert.strictEqual(niv2.clipped, true);

    // Retorno null seguro quando createAnalyser ou createChannelSplitter estao ausentes
    assert.strictEqual(criarBarramentoMedidor(null), null);
    assert.strictEqual(
        criarBarramentoMedidor({ createGain: () => new FakeNo(), createChannelSplitter: () => new FakeNo() }),
        null
    );
    assert.strictEqual(
        criarBarramentoMedidor({ createGain: () => new FakeNo(), createAnalyser: () => new FakeNo() }),
        null
    );
    const vazio = lerNiveisMedidor(null);
    assert.strictEqual(vazio.dbL, -Infinity);
    assert.strictEqual(vazio.clipped, false);
}

console.log("  ok - Funcoes puras de audioCadeia.js (dBFS, %, picos, barramento estereo e null-safety)");

// ───────────────────── 4. Bateria 2: Integracao com ProgramPlayer ─────────────────────
const { ProgramPlayer } = await import("../src/ui/js/player.js");

{
    const player = new ProgramPlayer();
    const elMidia = criarElementoDom("audio-track-1");

    // 4a. createMediaElementSource chamado EXATAMENTE 1 vez ao alternar sem efeitos <-> com efeitos
    assert.strictEqual(
        typeof player.rotearParaMedidorAoVivo,
        "function",
        "ProgramPlayer deve expor rotearParaMedidorAoVivo(el)"
    );
    const roteadoSemEfeitos = player.rotearParaMedidorAoVivo(elMidia);
    assert.strictEqual(roteadoSemEfeitos, true, "rotearParaMedidorAoVivo deve retornar true em contexto running");

    const ctx = FakeContextoAnalisador.ultimaInstancia;
    assert.ok(ctx, "AudioContext deve ter sido criado");
    assert.strictEqual(ctx.fontesCriadas.get(elMidia), 1, "createMediaElementSource deve ser chamado 1 vez no roteamento direto");

    const roteadoComEfeitos = player.aplicarAudioAoVivo(elMidia, [
        { type: "audio_eq", hpf: 80, low: 2, mid: -1, high: 3 },
        { type: "audio_dynamics", gate_db: -45, comp_ratio: 4, comp_thresh_db: -18, makeup_db: 2 },
    ]);
    assert.strictEqual(roteadoComEfeitos, true, "aplicarAudioAoVivo deve retornar true");
    assert.strictEqual(ctx.fontesCriadas.get(elMidia), 1, "createMediaElementSource NAO pode ser chamado novamente ao aplicar efeitos");

    // Volta para clipe sem efeitos
    player.rotearParaMedidorAoVivo(elMidia);
    assert.strictEqual(ctx.fontesCriadas.get(elMidia), 1, "createMediaElementSource segue com exatamente 1 chamada apos voltar para bypass");

    // 4b. Amostras assimetricas com isPlaying = true -> updateAudioMeterUI()
    assert.strictEqual(typeof player.updateAudioMeterUI, "function", "ProgramPlayer deve expor updateAudioMeterUI()");
    assert.strictEqual(typeof player.resetAudioMeterClip, "function", "ProgramPlayer deve expor resetAudioMeterClip()");

    const fillL = domElementos.get("program-audio-meter-fill-l");
    const fillR = domElementos.get("program-audio-meter-fill-r");
    const peakL = domElementos.get("program-audio-meter-peak-l");
    const peakR = domElementos.get("program-audio-meter-peak-r");
    const clipEl = domElementos.get("program-audio-meter-clip");

    const ampL = 0.5;
    const ampR = Math.pow(10, -30 / 20); // ~0.0316227766 -> -30 dBFS / 50%
    ctx.setAmostras(new Float32Array([ampL, -0.25]), new Float32Array([ampR, -0.01]));
    player.isPlaying = true;
    player.updateAudioMeterUI();

    const pctLEsperado = dbParaPercentualMedidor(amplitudeParaDb(ampL)); // ~89.97%
    const pctREsperado = dbParaPercentualMedidor(amplitudeParaDb(ampR)); // 50%

    assert.ok(typeof fillL.style.clipPath === "string" && fillL.style.clipPath.includes("inset("), "fillL.style.clipPath deve usar inset(...)");
    assert.ok(typeof fillR.style.clipPath === "string" && fillR.style.clipPath.includes("inset("), "fillR.style.clipPath deve usar inset(...)");

    const topInsetL = Number.parseFloat(fillL.style.clipPath.replace(/^inset\(/, ""));
    const topInsetR = Number.parseFloat(fillR.style.clipPath.replace(/^inset\(/, ""));
    assert.ok(Math.abs((100 - topInsetL) - pctLEsperado) < 1.5, `clipPath L deve refletir ~${pctLEsperado.toFixed(1)}%, obteve ${fillL.style.clipPath}`);
    assert.ok(Math.abs((100 - topInsetR) - pctREsperado) < 1.5, `clipPath R deve refletir ~${pctREsperado.toFixed(1)}%, obteve ${fillR.style.clipPath}`);

    assert.ok(Math.abs(Number(fillL.dataset.pct) - pctLEsperado) < 1.5, `dataset.pct L inesperado: ${fillL.dataset.pct}`);
    assert.ok(Math.abs(Number(fillR.dataset.pct) - pctREsperado) < 1.5, `dataset.pct R inesperado: ${fillR.dataset.pct}`);
    assert.ok(Math.abs(Number(fillL.dataset.db) - (-6.0206)) < 0.5, `dataset.db L inesperado: ${fillL.dataset.db}`);
    assert.ok(Math.abs(Number(fillR.dataset.db) - (-30.0)) < 0.5, `dataset.db R inesperado: ${fillR.dataset.db}`);

    const peakBottomL = Number.parseFloat(peakL.style.bottom);
    const peakBottomR = Number.parseFloat(peakR.style.bottom);
    assert.ok(Math.abs(peakBottomL - pctLEsperado) < 1.5, `peak-l style.bottom deve acompanhar L (~90%), obteve ${peakL.style.bottom}`);
    assert.ok(Math.abs(peakBottomR - pctREsperado) < 1.5, `peak-r style.bottom deve acompanhar R (~50%), obteve ${peakR.style.bottom}`);
    assert.strictEqual(clipEl.classList.contains("clipped"), false, "Sem pico 0 dBFS nao deve acender .clipped");

    // 4c. Pico 1.0 (0 dBFS) acende .clipped e aria-pressed === "true"
    ctx.setAmostras(new Float32Array([1.0]), new Float32Array([ampR]));
    player.updateAudioMeterUI();
    assert.strictEqual(clipEl.classList.contains("clipped"), true, "Pico 1.0 deve acender .clipped");
    assert.strictEqual(clipEl.getAttribute("aria-pressed"), "true", "Pico 1.0 deve definir aria-pressed='true'");

    // pause() zera as barras (inset(100% 0 0 0)) mantendo .clipped aceso
    player.pause();
    assert.strictEqual(fillL.style.clipPath, "inset(100% 0 0 0)", "pause() deve zerar fill-l");
    assert.strictEqual(fillR.style.clipPath, "inset(100% 0 0 0)", "pause() deve zerar fill-r");
    assert.strictEqual(clipEl.classList.contains("clipped"), true, "pause() deve manter .clipped aceso");
    assert.strictEqual(clipEl.getAttribute("aria-pressed"), "true", "pause() deve manter aria-pressed='true'");

    // Clicar em #program-audio-meter-clip limpa .clipped e aria-pressed === "false"
    clipEl.click();
    assert.strictEqual(clipEl.classList.contains("clipped"), false, "Clique no clip deve limpar .clipped");
    assert.strictEqual(clipEl.getAttribute("aria-pressed"), "false", "Clique no clip deve definir aria-pressed='false'");

    // Tambem valida chamada direta a resetAudioMeterClip()
    ctx.setAmostras(new Float32Array([0.1]), new Float32Array([1.0]));
    player.isPlaying = true;
    player.updateAudioMeterUI();
    assert.strictEqual(clipEl.classList.contains("clipped"), true);
    player.resetAudioMeterClip();
    assert.strictEqual(clipEl.classList.contains("clipped"), false, "resetAudioMeterClip() deve limpar .clipped");
    assert.strictEqual(clipEl.getAttribute("aria-pressed"), "false", "resetAudioMeterClip() deve definir aria-pressed='false'");

    // 4d. Layout interativo: largura padrao 26px (sem .show-scale), expansao para 58px (.show-scale) e retracao
    const meterEl = domElementos.get("program-audio-meter");
    const resizerEl = domElementos.get("program-audio-meter-resizer");
    const restoreEl = domElementos.get("reopen-program-audio-meter");
    const panelEl = domElementos.get("program-player-panel");

    assert.strictEqual(meterEl.style.width, "26px", "Largura padrao do medidor deve ser 26px");
    assert.strictEqual(meterEl.classList.contains("show-scale"), false, "Escala dB deve iniciar oculta por padrao");
    assert.strictEqual(panelEl.style.getPropertyValue("--program-meter-offset"), "30px", "Offset inicial deve ser 30px (26 + 4)");

    player.setAudioMeterWidth(58);
    assert.strictEqual(meterEl.style.width, "58px", "Largura deve atualizar para 58px");
    assert.strictEqual(meterEl.classList.contains("show-scale"), true, "Escala dB deve aparecer quando largura >= 42px");
    assert.strictEqual(panelEl.style.getPropertyValue("--program-meter-offset"), "62px", "Offset deve acompanhar largura (58 + 4)");

    player.setAudioMeterWidth(26);
    assert.strictEqual(meterEl.classList.contains("show-scale"), false, "Escala dB deve ocultar novamente abaixo de 42px");

    player.setAudioMeterCollapsed(true);
    assert.strictEqual(meterEl.classList.contains("collapsed"), true, "Medidor deve receber .collapsed ao recolher");
    assert.strictEqual(resizerEl.classList.contains("collapsed"), true, "Resizer deve receber .collapsed ao recolher");
    assert.strictEqual(restoreEl.style.display, "block", "Linha restauradora deve aparecer ao recolher");
    assert.strictEqual(panelEl.style.getPropertyValue("--program-meter-offset"), "4px", "Offset recolhido deve ser 4px");

    restoreEl.click();
    assert.strictEqual(meterEl.classList.contains("collapsed"), false, "Clique na linha restauradora deve reabrir o medidor");
    assert.strictEqual(restoreEl.style.display, "none", "Linha restauradora deve sumir ao expandir");
    assert.strictEqual(meterEl.style.width, "26px", "Reabrir deve preservar a largura configurada");
}

console.log("autoteste_audio_meter.mjs: funcoes puras + integracao ProgramPlayer + layout retratil OK");
process.exit(0);
