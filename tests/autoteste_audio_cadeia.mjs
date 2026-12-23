// Autoteste E2 (2B.1) — Equivalencia absoluta entre audioCadeia.js e o oraculo congelado de player.js,
// validacao de topologia/parametros/FakeContexto e paridade de constantes MA15 com grafo_audio.py.
// Roda em Node ESM puro: node tests/autoteste_audio_cadeia.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    CADEIA_AUDIO_VERSAO,
    LIMITES,
    normalizarEfeitosAudio,
    precisaGate,
    topologiaCadeia,
    criarNosCadeia,
    aplicarParametros,
    desconectarNosCadeia,
    ligarCadeia,
} from "../src/ui/js/audioCadeia.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const raiz = path.resolve(__dirname, "..");

// ───────────────────── Oráculo congelado literal de player.js (antes da extração) ─────────────────────

function oraculoNormalizar(efeitos) {
    const lista = Array.isArray(efeitos) ? efeitos : [];
    const num = (v, def) => (typeof v === "number" && isFinite(v)) ? v : def;
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const eq = lista.find(e => e && e.type === "audio_eq") || null;
    const dyn = lista.find(e => e && e.type === "audio_dynamics") || null;
    const eqOn = !!(eq && !eq.disabled);
    const dynOn = !!(dyn && !dyn.disabled);
    if (!eqOn && !dynOn) return null;
    return {
        eqOn,
        dynOn,
        hpfHz: eqOn ? clamp(num(eq.hpf, 0), 0, 20000) : 0,
        lowDb: eqOn ? clamp(num(eq.low, 0), -12, 12) : 0,
        midDb: eqOn ? clamp(num(eq.mid, 0), -12, 12) : 0,
        highDb: eqOn ? clamp(num(eq.high, 0), -12, 12) : 0,
        gateDb: dynOn ? clamp(num(dyn.gate_db, -45), -90, 0) : -90,
        compRatio: dynOn ? clamp(num(dyn.comp_ratio, 2.0), 1, 20) : 1,
        compThreshDb: dynOn ? clamp(num(dyn.comp_thresh_db, -18), -60, 0) : 0,
        makeupDb: dynOn ? clamp(num(dyn.makeup_db, 0), -12, 12) : 0
    };
}

function oraculoTopologia(p, comGate) {
    if (!p) return "fonte>destino";
    const t = ["fonte"];
    if (p.eqOn && p.hpfHz > 0) t.push("hpf");       // hpf 0 = desligado
    if (p.eqOn) t.push("low", "mid", "high");
    if (comGate) t.push("gate");                    // gate_db -90 = desligado
    if (p.dynOn && p.compRatio > 1) t.push("comp"); // ratio 1 = compressor transparente
    t.push("makeup", "destino");
    return t.join(">");
}

function oraculoAplicar(g, p) {
    if (!g || !p) return;
    if (p.eqOn && p.hpfHz > 0) g.nos.hpf.frequency.value = p.hpfHz;
    if (p.eqOn) {
        g.nos.low.gain.value = p.lowDb;
        g.nos.mid.gain.value = p.midDb;
        g.nos.high.gain.value = p.highDb;
    }
    if (g.gate) g.gate.parameters.get("threshold").value = p.gateDb;
    if (p.dynOn && p.compRatio > 1) {
        g.nos.comp.threshold.value = p.compThreshDb;
        g.nos.comp.ratio.value = p.compRatio;
    }
    g.nos.makeup.gain.value = Math.pow(10, p.makeupDb / 20);
}

function oraculoDesconectar(g) {
    const nos = [g.nos.fonte, g.nos.hpf, g.nos.low, g.nos.mid, g.nos.high, g.gate, g.nos.comp, g.nos.makeup];
    nos.forEach(n => { try { if (n) n.disconnect(); } catch (_) { /* já estava solto */ } });
}

function oraculoReligar(g, p, comGate) {
    if (!g || !p) {
        if (g) {
            oraculoDesconectar(g);
            g.nos.fonte.connect(g.ctx.destination);
            g.topologia = "fonte>destino";
        }
        return;
    }
    g.p = p;
    const topo = oraculoTopologia(p, comGate);
    if (topo === g.topologia) {
        oraculoAplicar(g, p);
        return;
    }
    oraculoDesconectar(g);
    const mapa = {
        hpf: g.nos.hpf, low: g.nos.low, mid: g.nos.mid, high: g.nos.high,
        gate: g.gate, comp: g.nos.comp, makeup: g.nos.makeup
    };
    const nomes = topo.split(">");
    let atual = g.nos.fonte;
    for (let i = 1; i < nomes.length; i++) {
        const prox = nomes[i] === "destino" ? g.ctx.destination : mapa[nomes[i]];
        atual.connect(prox);
        atual = prox;
    }
    g.topologia = topo;
    oraculoAplicar(g, p);
}

// ───────────────────── Dublês FakeNo / FakeGate / FakeContexto ─────────────────────

class FakeNo {
    constructor(papel, ctx) {
        this.papel = papel;
        this._ctx = ctx;
        this.type = "";
        this.connections = [];
        this.frequency = { value: 0 };
        this.Q = { value: 0 };
        this.gain = { value: 0 };
        this.threshold = { value: 0 };
        this.ratio = { value: 0 };
    }
    connect(destino) {
        this.connections.push(destino);
        if (this._ctx) {
            this._ctx.connectCalls++;
            this._ctx.connectLog.push(`${this.papel}->${destino?.papel || "?"}`);
        }
        return destino;
    }
    disconnect() {
        this.connections.length = 0;
        if (this._ctx) {
            this._ctx.disconnectCalls++;
            this._ctx.disconnectLog.push(this.papel);
        }
    }
}

class FakeGate extends FakeNo {
    constructor(ctx) {
        super("gate", ctx);
        this._params = new Map([["threshold", { value: -45 }]]);
        this.parameters = {
            get: (k) => this._params.get(k),
        };
    }
}

class FakeContexto {
    constructor() {
        this.connectCalls = 0;
        this.disconnectCalls = 0;
        this.connectLog = [];
        this.disconnectLog = [];
        this.destination = new FakeNo("destino", this);
        this._biquads = ["hpf", "low", "mid", "high"];
        this._biquadIdx = 0;
    }
    resetLogs() {
        this.connectCalls = 0;
        this.disconnectCalls = 0;
        this.connectLog.length = 0;
        this.disconnectLog.length = 0;
    }
    createBiquadFilter() {
        const papel = this._biquads[this._biquadIdx++] || `biquad_${this._biquadIdx}`;
        return new FakeNo(papel, this);
    }
    createDynamicsCompressor() {
        return new FakeNo("comp", this);
    }
    createGain() {
        // criarNosCadeia cria primeiro o makeup e depois o reforço (nó só do player ao vivo).
        this._ganhos = (this._ganhos || 0) + 1;
        return new FakeNo(this._ganhos === 1 ? "makeup" : "reforco", this);
    }
}

function criarNosOraculo(ctx) {
    const nos = {};
    nos.hpf = ctx.createBiquadFilter();
    nos.hpf.type = "highpass";
    nos.low = ctx.createBiquadFilter();
    nos.low.type = "lowshelf";
    nos.low.frequency.value = 250;
    nos.mid = ctx.createBiquadFilter();
    nos.mid.type = "peaking";
    nos.mid.frequency.value = 1000;
    nos.mid.Q.value = 1.0;
    nos.high = ctx.createBiquadFilter();
    nos.high.type = "highshelf";
    nos.high.frequency.value = 3000;
    nos.comp = ctx.createDynamicsCompressor();
    nos.makeup = ctx.createGain();
    return nos;
}

// ───────────────────── 1. Geração de >= 300 combinações ─────────────────────

const casosEspeciais = [
    undefined,
    null,
    [],
    "invalido",
    123,
    {},
    [null, undefined, { type: "outro" }],
    [{ type: "audio_eq", disabled: true, hpf: 80, low: 5 }],
    [{ type: "audio_dynamics", disabled: true, gate_db: -40, comp_ratio: 4 }],
    [
        { type: "audio_eq", disabled: true, hpf: 100 },
        { type: "audio_dynamics", disabled: true, makeup_db: 6 }
    ],
    [{ type: "audio_eq", hpf: NaN, low: Infinity, mid: -Infinity, high: "6" }],
    [{ type: "audio_dynamics", gate_db: NaN, comp_ratio: Infinity, comp_thresh_db: "bad", makeup_db: null }],
    [{ type: "audio_eq", hpf: -50, low: -20, mid: 0, high: 20 }],
    [{ type: "audio_eq", hpf: 25000, low: -12, mid: 12, high: 0 }],
    [{ type: "audio_dynamics", gate_db: -95, comp_ratio: 0.5, comp_thresh_db: -80, makeup_db: -18 }],
    [{ type: "audio_dynamics", gate_db: 5, comp_ratio: 30, comp_thresh_db: 6, makeup_db: 18 }],
];

const combinacoes = [];
for (const ef of casosEspeciais) {
    combinacoes.push({ efeitos: ef, comGate: false });
    combinacoes.push({ efeitos: ef, comGate: true });
}

const hpfVals = [0, 80, 25000, NaN, "120"];
const eqBandVals = [-20, 0, 20];
const gateVals = [-90, -45, 5];
const ratioVals = [0.5, 1, 4, 30];
const threshVals = [-80, -18, 6];
const makeupVals = [-12, 0, 12];

// Matriz combinatória cobrindo blocos mistos, parciais e completos (> 350 cenários no total)
let idx = 0;
for (const hpf of hpfVals) {
    for (const eqBand of eqBandVals) {
        for (const gateDb of gateVals) {
            for (const compRatio of ratioVals) {
                const compThresh = threshVals[idx % threshVals.length];
                const makeupDb = makeupVals[(idx >> 1) % makeupVals.length];
                const eqDisabled = (idx % 17 === 0);
                const dynDisabled = (idx % 19 === 0);
                const omitEq = (idx % 23 === 0);
                const omitDyn = (idx % 29 === 0);

                const efeitos = [];
                if (!omitEq) {
                    efeitos.push({
                        type: "audio_eq",
                        disabled: eqDisabled,
                        hpf,
                        low: eqBand,
                        mid: -eqBand / 2,
                        high: eqBand === 0 ? Infinity : eqBand,
                    });
                }
                if (!omitDyn) {
                    efeitos.push({
                        type: "audio_dynamics",
                        disabled: dynDisabled,
                        gate_db: gateDb,
                        comp_ratio: compRatio,
                        comp_thresh_db: compThresh,
                        makeup_db: makeupDb,
                    });
                }
                combinacoes.push({ efeitos, comGate: false });
                combinacoes.push({ efeitos, comGate: true });
                idx++;
            }
        }
    }
}

// Mais combinações diretas garantindo todos os extremos solicitados
for (const comGate of [false, true]) {
    for (const compThresh of threshVals) {
        for (const makeupDb of makeupVals) {
            combinacoes.push({
                comGate,
                efeitos: [
                    { type: "audio_eq", hpf: 80, low: -20, mid: 0, high: 20 },
                    { type: "audio_dynamics", gate_db: -45, comp_ratio: 4, comp_thresh_db: compThresh, makeup_db: makeupDb },
                ],
            });
        }
    }
}

assert.ok(combinacoes.length >= 300, `Esperado >= 300 combinacoes, obtido ${combinacoes.length}`);
assert.strictEqual(CADEIA_AUDIO_VERSAO, 1, "CADEIA_AUDIO_VERSAO deve ser 1");

let totalTestadas = 0;
for (const { efeitos, comGate } of combinacoes) {
    const pMod = normalizarEfeitosAudio(efeitos);
    const pOra = oraculoNormalizar(efeitos);
    assert.deepStrictEqual(pMod, pOra, `Divergencia em normalizarEfeitosAudio no caso #${totalTestadas}`);

    const gateEfetivo = comGate && precisaGate(pMod);
    const topoMod = topologiaCadeia(pMod, gateEfetivo);
    const topoOra = oraculoTopologia(pOra, gateEfetivo);
    assert.strictEqual(topoMod, topoOra, `Divergencia em topologiaCadeia no caso #${totalTestadas}`);

    const ctxMod = new FakeContexto();
    const ctxOra = new FakeContexto();
    const nosMod = criarNosCadeia(ctxMod);
    const nosOra = criarNosOraculo(ctxOra);

    assert.strictEqual(nosMod.hpf.type, nosOra.hpf.type);
    assert.strictEqual(nosMod.low.type, nosOra.low.type);
    assert.strictEqual(nosMod.low.frequency.value, nosOra.low.frequency.value);
    assert.strictEqual(nosMod.mid.type, nosOra.mid.type);
    assert.strictEqual(nosMod.mid.frequency.value, nosOra.mid.frequency.value);
    assert.strictEqual(nosMod.mid.Q.value, nosOra.mid.Q.value);
    assert.strictEqual(nosMod.high.type, nosOra.high.type);
    assert.strictEqual(nosMod.high.frequency.value, nosOra.high.frequency.value);

    const fonteMod = new FakeNo("fonte", ctxMod);
    const fonteOra = new FakeNo("fonte", ctxOra);
    nosOra.fonte = fonteOra;
    const gateMod = gateEfetivo ? new FakeGate(ctxMod) : null;
    const gateOra = gateEfetivo ? new FakeGate(ctxOra) : null;

    ligarCadeia(nosMod, gateMod, fonteMod, ctxMod.destination, topoMod);
    aplicarParametros(nosMod, gateMod, pMod);

    oraculoReligar(
        { nos: nosOra, gate: gateOra, ctx: ctxOra, topologia: "", p: null },
        pOra,
        gateEfetivo
    );

    assert.deepStrictEqual(ctxMod.connectLog, ctxOra.connectLog, `Sequencia de connect divergiu no caso #${totalTestadas}`);
    assert.deepStrictEqual(ctxMod.disconnectLog.filter(n => n !== "reforco"), ctxOra.disconnectLog, `Sequencia de disconnect divergiu no caso #${totalTestadas}`);

    assert.strictEqual(nosMod.hpf.frequency.value, nosOra.hpf.frequency.value);
    assert.strictEqual(nosMod.low.gain.value, nosOra.low.gain.value);
    assert.strictEqual(nosMod.mid.gain.value, nosOra.mid.gain.value);
    assert.strictEqual(nosMod.high.gain.value, nosOra.high.gain.value);
    assert.strictEqual(nosMod.comp.threshold.value, nosOra.comp.threshold.value);
    assert.strictEqual(nosMod.comp.ratio.value, nosOra.comp.ratio.value);
    assert.strictEqual(nosMod.makeup.gain.value, nosOra.makeup.gain.value);
    if (pMod) {
        assert.strictEqual(nosMod.makeup.gain.value, Math.pow(10, pMod.makeupDb / 20));
    }
    if (gateMod && gateOra) {
        assert.strictEqual(
            gateMod.parameters.get("threshold").value,
            gateOra.parameters.get("threshold").value
        );
    }

    totalTestadas++;
}

// ───────────────────── 2. Caminho de mesma topologia (sem desconectar) ─────────────────────
{
    const ctx = new FakeContexto();
    const nos = criarNosCadeia(ctx);
    const fonte = new FakeNo("fonte", ctx);
    const gate = new FakeGate(ctx);

    const p1 = normalizarEfeitosAudio([
        { type: "audio_eq", hpf: 80, low: 2, mid: -3, high: 4 },
        { type: "audio_dynamics", gate_db: -45, comp_ratio: 3, comp_thresh_db: -20, makeup_db: 1 },
    ]);
    const topo1 = topologiaCadeia(p1, precisaGate(p1));
    ligarCadeia(nos, gate, fonte, ctx.destination, topo1);
    aplicarParametros(nos, gate, p1);
    assert.ok(ctx.connectCalls > 0);

    // Nova configuracao com exatamente a mesma topologia: apenas aplicarParametros e chamado
    const p2 = normalizarEfeitosAudio([
        { type: "audio_eq", hpf: 120, low: -5, mid: 6, high: -2 },
        { type: "audio_dynamics", gate_db: -35, comp_ratio: 8, comp_thresh_db: -12, makeup_db: 6 },
    ]);
    const topo2 = topologiaCadeia(p2, precisaGate(p2));
    assert.strictEqual(topo2, topo1, "Topologia deve permanecer identica");

    ctx.resetLogs();
    aplicarParametros(nos, gate, p2);

    assert.strictEqual(ctx.connectCalls, 0, "Mesma topologia nao deve chamar connect()");
    assert.strictEqual(ctx.disconnectCalls, 0, "Mesma topologia nao deve chamar disconnect()");
    assert.strictEqual(nos.hpf.frequency.value, 120);
    assert.strictEqual(nos.low.gain.value, -5);
    assert.strictEqual(nos.mid.gain.value, 6);
    assert.strictEqual(nos.high.gain.value, -2);
    assert.strictEqual(gate.parameters.get("threshold").value, -35);
    assert.strictEqual(nos.comp.threshold.value, -12);
    assert.strictEqual(nos.comp.ratio.value, 8);
    assert.strictEqual(nos.makeup.gain.value, Math.pow(10, 6 / 20));

    // Testa desconectarNosCadeia tolerando no que lanca erro no disconnect()
    nos.mid.disconnect = () => { throw new Error("ja solto"); };
    desconectarNosCadeia(nos, null, fonte);
    assert.ok(ctx.disconnectLog.includes("fonte"));
    assert.ok(ctx.disconnectLog.includes("hpf"));
    assert.ok(ctx.disconnectLog.includes("makeup"));
}

// ───────────────────── 3. Paridade MA15 com src/export/video_render/grafo_audio.py ─────────────────────
{
    const grafoPy = readFileSync(path.join(raiz, "src", "export", "video_render", "grafo_audio.py"), "utf8");
    const constantesEsperadas = [
        "HPF_MAX_HZ",
        "EQ_GAIN_MIN_DB",
        "EQ_GAIN_MAX_DB",
        "GATE_DB_MIN",
        "GATE_DB_DESLIGADO",
        "COMP_RATIO_MIN",
        "COMP_RATIO_MAX",
        "COMP_THRESH_MIN_DB",
        "COMP_THRESH_MAX_DB",
        "MAKEUP_MIN_DB",
        "MAKEUP_MAX_DB",
        "DEFAULT_GATE_DB",
        "DEFAULT_COMP_RATIO",
        "DEFAULT_COMP_THRESH_DB",
        "DEFAULT_MAKEUP_DB",
    ];

    const extraidas = {};
    for (const linha of grafoPy.split(/\r?\n/)) {
        const m = linha.match(/^([A-Z0-9_]+)\s*=\s*([-+]?\d+(?:\.\d+)?)\b/);
        if (m) extraidas[m[1]] = Number(m[2]);
    }

    for (const nome of constantesEsperadas) {
        assert.ok(
            Object.prototype.hasOwnProperty.call(extraidas, nome),
            `Constante ${nome} nao encontrada em grafo_audio.py`
        );
        assert.strictEqual(
            LIMITES[nome],
            extraidas[nome],
            `Deriva MA15 em ${nome}: audioCadeia.LIMITES=${LIMITES[nome]} != grafo_audio.py=${extraidas[nome]}`
        );
    }
}

console.log(`autoteste_audio_cadeia.mjs: ${totalTestadas} combinacoes (>= 300) + mesma topologia + paridade MA15 (15/15) OK`);
