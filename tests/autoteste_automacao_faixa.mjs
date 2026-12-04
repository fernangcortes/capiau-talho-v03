// Autoteste F0 (2B): valida automacaoFaixa.js + keyframeEngine.js (fast path de audio)
// e gera tests/dados/automacao_ouro.json (1000 pontos deterministicos) para o pytest.
// Roda em Node ESM puro: node tests/autoteste_automacao_faixa.mjs

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    AUTOMACAO_VERSAO,
    MAX_PONTOS_FAIXA,
    amostrar,
    amostrarClipVolume,
    dbParaGanho,
    deslocar,
    dividir,
    ganhoParaDb,
    normalizar,
    normalizarComInfo,
    simplificar,
} from "../src/ui/js/automacaoFaixa.js";

import {
    addOrUpdateKeyframe,
    evaluateClipProperty,
    evaluateKeyframes,
    toggleKeyframing,
} from "../src/ui/js/keyframeEngine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const raiz = path.resolve(__dirname, "..");

function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a |= 0;
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const rng = mulberry32(20261101);

// 1. Validacoes basicas de automacaoFaixa.js
assert.equal(AUTOMACAO_VERSAO, 1);
assert.equal(MAX_PONTOS_FAIXA, 256);
assert.equal(ganhoParaDb(0), -Infinity);
assert.equal(dbParaGanho(-120), 0);
assert.ok(Math.abs(dbParaGanho(-12) - Math.pow(10, -12 / 20)) < 1e-12);

const infoClamp = normalizarComInfo([
    { time_offset_s: 3.0, value: 0.25, easing: "hold" },
    { time_offset_s: 0.5, value: 1.4, easing: "easeOutQuad" },
    { time_offset_s: 0.5, value: 0.9, easing: "spring" },
    { time_offset_s: -1.0, value: -0.2, easing: "linear" },
]);
assert.equal(infoClamp.acimaDoTeto, true);
assert.equal(infoClamp.easingSubstituido, true);
assert.equal(infoClamp.reduzida, false);
assert.deepEqual(infoClamp.pontos, [
    { time_offset_s: 0.0, value: 0.0, easing: "linear" },
    { time_offset_s: 0.5, value: 0.9, easing: "linear" },
    { time_offset_s: 3.0, value: 0.25, easing: "hold" },
]);

// Teto de 256 pontos
const pontosDensos = [];
for (let i = 0; i < 400; i++) {
    pontosDensos.push({
        time_offset_s: i * 0.05,
        value: 0.2 + 0.7 * Math.abs(Math.sin(i * 0.13)),
        easing: i % 17 === 0 ? "hold" : "linear",
    });
}
const infoDensa = normalizarComInfo(pontosDensos);
assert.equal(infoDensa.reduzida, true);
assert.ok(infoDensa.pontos.length <= 256);

// 2. Validacoes do fast path em keyframeEngine.js
const faixaAudio = normalizar([
    { time_offset_s: 0.5, value: 1.0, easing: "linear" },
    { time_offset_s: 2.0, value: 0.25, easing: "hold" },
    { time_offset_s: 4.0, value: 0.8, easing: "linear" },
    { time_offset_s: 6.0, value: 0.4, easing: "linear" },
]);

const clipAudio = {
    volume: 1.0,
    keyframes: {
        volume: faixaAudio.map(p => ({ ...p })),
        volume_nivelador: [
            { time_offset_s: 0.0, value: 0.9, easing: "linear" },
            { time_offset_s: 3.0, value: 0.5, easing: "linear" },
        ],
        opacity: [
            { time_offset_s: 0.0, value: 0.0, easing: "easeOutQuad" },
            { time_offset_s: 2.0, value: 1.0, easing: "linear" },
        ],
        color: [
            { time_offset_s: 0.0, value: "#000000", easing: "linear" },
            { time_offset_s: 2.0, value: "#ffffff", easing: "linear" },
        ],
    },
};

for (const t of [0.0, 0.5, 1.25, 2.0, 3.1, 4.0, 5.0, 6.0, 8.0]) {
    assert.ok(
        Math.abs(evaluateClipProperty(clipAudio, "volume", t, 1.0) - amostrar(faixaAudio, t, 1.0)) < 1e-12,
        `volume diverge em t=${t}`
    );
    assert.ok(
        Math.abs(
            evaluateClipProperty(clipAudio, "volume_nivelador", t, 1.0) -
            amostrar(clipAudio.keyframes.volume_nivelador, t, 1.0)
        ) < 1e-12,
        `volume_nivelador diverge em t=${t}`
    );
}

// Easing invalido (easeOutQuad) em volume deve ser restringido a linear
const clipEasingInvalido = {
    keyframes: {
        volume: [
            { time_offset_s: 0.0, value: 0.0, easing: "easeOutQuad" },
            { time_offset_s: 2.0, value: 1.0, easing: "linear" },
        ],
    },
};
assert.ok(Math.abs(evaluateClipProperty(clipEasingInvalido, "volume", 1.0, 1.0) - 0.5) < 1e-12);

// Faixa desordenada nao falha e nao muta array original
const rawUnsorted = [
    { time_offset_s: 2.0, value: 0.2, easing: "linear" },
    { time_offset_s: 0.0, value: 0.8, easing: "linear" },
];
const snapshotRaw = JSON.stringify(rawUnsorted);
assert.ok(
    Math.abs(evaluateClipProperty({ keyframes: { volume: rawUnsorted } }, "volume", 1.0, 1.0) - 0.5) < 1e-12
);
assert.equal(JSON.stringify(rawUnsorted), snapshotRaw);

// Outras propriedades preservam 100% do easing original (easeOutQuad em opacity: t=0.5 -> 0.75)
assert.ok(Math.abs(evaluateClipProperty(clipAudio, "opacity", 1.0, 1.0) - 0.75) < 1e-12);
assert.equal(evaluateClipProperty(clipAudio, "color", 1.0, "#000000"), "#808080");
assert.ok(Math.abs(evaluateKeyframes(clipAudio.keyframes.opacity, 1.0, 1.0) - 0.75) < 1e-12);

// addOrUpdateKeyframe e toggleKeyframing em volume restringem easing a linear/hold
const clipMut = { volume: 0.75 };
toggleKeyframing(clipMut, "volume", 0.75, 1.0);
assert.equal(clipMut.keyframes.volume[0].easing, "linear");
addOrUpdateKeyframe(clipMut, "volume", 2.0, 0.3, "easeOutQuad");
assert.equal(clipMut.keyframes.volume[1].easing, "linear");
addOrUpdateKeyframe(clipMut, "volume", 3.0, 0.5, "hold");
assert.equal(clipMut.keyframes.volume[2].easing, "hold");

// amostrarClipVolume
assert.ok(
    Math.abs(
        amostrarClipVolume(clipAudio, 1.5) -
        amostrar(clipAudio.keyframes.volume, 1.5) * amostrar(clipAudio.keyframes.volume_nivelador, 1.5)
    ) < 1e-12
);

// 3. Gera tabela ouro deterministica (1000 pontos aleatorios) para paridade JS x Python
const faixaOuro = normalizar([
    { time_offset_s: 0.4, value: 1.0, easing: "linear" },
    { time_offset_s: 0.55, value: 0.251188643, easing: "linear" },
    { time_offset_s: 2.0, value: 0.251188643, easing: "hold" },
    { time_offset_s: 3.1, value: 0.65, easing: "linear" },
    { time_offset_s: 4.5, value: 0.12, easing: "hold" },
    { time_offset_s: 6.2, value: 0.92, easing: "linear" },
    { time_offset_s: 8.8, value: 0.35, easing: "linear" },
    { time_offset_s: 11.5, value: 1.0, easing: "linear" },
]);

const amostrarCasos = [];
for (let i = 0; i < 1000; i++) {
    const t = Math.round((rng() * 14.0 - 1.0) * 1e6) / 1e6; // [-1.0, 13.0]
    amostrarCasos.push({
        t,
        esperado: amostrar(faixaOuro, t, 1.0),
    });
}

const deslocarCasos = [-2.5, -1.0, -0.4, 0.0, 0.75, 3.2].map(delta_s => ({
    delta_s,
    esperado: deslocar(faixaOuro, delta_s),
}));

const dividirCasos = [0.2, 0.5, 2.0, 2.5, 4.5, 7.0, 12.0].map(tau_s => ({
    tau_s,
    ...dividir(faixaOuro, tau_s),
}));

const dadosDir = path.join(raiz, "tests", "dados");
mkdirSync(dadosDir, { recursive: true });
const ouroPath = path.join(dadosDir, "automacao_ouro.json");
writeFileSync(
    ouroPath,
    JSON.stringify(
        {
            versao: AUTOMACAO_VERSAO,
            seed: 20261101,
            faixa: faixaOuro,
            amostrar_casos: amostrarCasos,
            deslocar_casos: deslocarCasos,
            dividir_casos: dividirCasos,
        },
        null,
        2
    ),
    "utf-8"
);

console.log(
    `[OK] autoteste_automacao_faixa: ${amostrarCasos.length} amostras, ` +
    `${deslocarCasos.length} deslocamentos, ${dividirCasos.length} divisoes gravados em ${ouroPath}`
);
