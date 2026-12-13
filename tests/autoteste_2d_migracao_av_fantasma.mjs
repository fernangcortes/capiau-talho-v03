// tests/autoteste_2d_migracao_av_fantasma.mjs
// Estágio 2D: recarregar uma aba não pode inventar clipe de áudio.
// Regressão: clipe colado sem o par (link_id: null) e geradores sintéticos (fundo de cor,
// ajuste, texto) ganhavam um áudio na A1 em migrateCutsToAV ao reabrir a timeline.
// Timelines antigas sem a chave link_id continuam sendo migradas para A/V.

import assert from "node:assert/strict";

const storageBacking = {};
globalThis.localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(storageBacking, k) ? storageBacking[k] : null),
    setItem: (k, v) => { storageBacking[k] = String(v); },
    removeItem: (k) => { delete storageBacking[k]; },
    clear: () => { for (const k of Object.keys(storageBacking)) delete storageBacking[k]; }
};
globalThis.window = globalThis;

const { STATE } = await import("../src/ui/js/state.js");
const { TIMELINE_STATE, isSyntheticGeneratorClip } = await import("../src/ui/js/timelineState.js");

let passed = 0;
function ok(msg) { passed += 1; console.log(`  ✔ [${passed}] ${msg}`); }

STATE.currentProjectId = 77;
STATE.allVideos = [{ id: 101, duration: 60, fps: 24, has_audio: true }];

const base = { inFrame: 0, outFrame: 96, timelineStartFrame: 0 };
const audioDe = (res) => res.filter(c => TIMELINE_STATE.trackKindOf(c.track) === "audio");

// 1. Timeline antiga (sem a chave link_id) continua migrando para A/V
{
    const res = TIMELINE_STATE.migrateCutsToAV([{ ...base, id: "velho", track: "V1", video_id: 101 }]);
    assert.equal(audioDe(res).length, 1, "clipe legado sem link_id deve ganhar par de áudio");
    assert.ok(res[0].link_id && res[0].link_id === audioDe(res)[0].link_id, "par legado compartilha link_id");
    ok("timeline antiga sem link_id continua migrando para A/V");
}

// 2. Clipe colado sem o par (link_id: null explícito) não ganha áudio
{
    const res = TIMELINE_STATE.migrateCutsToAV([{ ...base, id: "colado", track: "V1", video_id: 101, link_id: null }]);
    assert.equal(audioDe(res).length, 0, "link_id null explícito = desvinculado de propósito");
    assert.equal(res[0].link_id, null, "link_id null não pode ser reescrito");
    ok("clipe colado sem par (link_id: null) não ganha áudio ao recarregar");
}

// 3. Geradores sintéticos sem a chave link_id não ganham áudio
for (const [rotulo, clip] of [
    ["fundo de cor (kind)", { kind: "color_matte", type: "video", color: "#e8811a" }],
    ["camada de ajuste", { kind: "adjustment", type: "adjustment" }],
    ["texto", { type: "text", kind: "text" }],
    ["foto", { type: "photo", photo_id: 5 }],
    ["fundo pelo id", { id: "cut_matte_1" }],
]) {
    const res = TIMELINE_STATE.migrateCutsToAV([{ ...base, id: "g", track: "V2", ...clip }]);
    assert.ok(isSyntheticGeneratorClip(res[0]), `${rotulo}: deve ser reconhecido como sintético`);
    assert.equal(audioDe(res).length, 0, `${rotulo}: não pode ganhar áudio`);
}
ok("fundo de cor, ajuste, texto e foto não ganham áudio");

// 4. Ida e volta por JSON (como no banco) mantém o resultado
{
    const salvo = JSON.parse(JSON.stringify([
        { ...base, id: "a", track: "V1", kind: "color_matte", color: "#2a6fdb", link_id: "link_x" },
        { ...base, id: "b", track: "V1", video_id: 101, link_id: null, timelineStartFrame: 96 },
    ]));
    const res = TIMELINE_STATE.migrateCutsToAV(salvo);
    assert.equal(res.length, 2, "nenhum clipe novo após recarregar do JSON");
    const denovo = TIMELINE_STATE.migrateCutsToAV(JSON.parse(JSON.stringify(res)));
    assert.equal(denovo.length, 2, "migração é idempotente");
    ok("salvar → recarregar → recarregar de novo não cria clipes");
}

console.log(`\nTODOS OS ${passed} TESTES DE MIGRACAO A/V PASSARAM.`);
