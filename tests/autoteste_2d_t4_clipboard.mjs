// tests/autoteste_2d_t4_clipboard.mjs
// Estágio 2D / revisão T4 (Frente A): clipboard entre abas.
// Cobre remapeamento de transitionId, metades órfãs, cross-FPS, mapeamento de pistas sem colisão,
// recorte com parceiro em pista travada e Undo atômico.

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
const { SEQUENCE_MANAGER, TIMELINE_STATE, TIMELINE_HISTORY } = await import("../src/ui/js/timelineState.js");

let passed = 0;
function ok(msg) { passed += 1; console.log(`  ✔ [${passed}] ${msg}`); }

STATE.currentProjectId = 77;
STATE.allVideos = [
    { id: 101, duration: 60, fps: 24, has_audio: true },
    { id: 102, duration: 60, fps: 24, has_audio: true },
];

const effT = (c) => (c.effects || []).filter(e => e.transitionId);
const endOf = (c) => (c.timelineStartFrame || 0) + ((c.outFrame || 0) - (c.inFrame || 0));

// Invariante: cada transitionId de efeito tem exatamente um out e um in e existe em transitions.
function assertTransitionInvariant(label) {
    const trs = TIMELINE_STATE.transitions || [];
    const byId = new Map();
    for (const c of STATE.activeTimelineCuts) {
        for (const e of effT(c)) {
            if (!byId.has(e.transitionId)) byId.set(e.transitionId, { out: 0, in: 0 });
            byId.get(e.transitionId)[e.side] += 1;
        }
    }
    for (const [id, n] of byId) {
        assert.equal(n.out, 1, `${label}: ${id} deve ter 1 efeito out`);
        assert.equal(n.in, 1, `${label}: ${id} deve ter 1 efeito in`);
        assert.ok(trs.some(t => t.id === id), `${label}: ${id} deve existir em seq.transitions`);
    }
}

function assertNoOverlap(label) {
    const cuts = STATE.activeTimelineCuts;
    for (let i = 0; i < cuts.length; i++) {
        for (let j = i + 1; j < cuts.length; j++) {
            if (cuts[i].track !== cuts[j].track) continue;
            const overlap = (cuts[i].timelineStartFrame < endOf(cuts[j])) && (cuts[j].timelineStartFrame < endOf(cuts[i]));
            assert.equal(overlap, false, `${label}: sobreposição em ${cuts[i].track} entre ${cuts[i].id} e ${cuts[j].id}`);
        }
    }
}

function freshJunction(id = "src", fps = 24) {
    SEQUENCE_MANAGER.resetToSingleSequence({ id, fps });
    STATE.activeTimelineCuts = [
        { id: "a", track: "V1", video_id: 101, inFrame: 24, outFrame: 96, timelineStartFrame: 0, in: 1, out: 4 },
        { id: "b", track: "V1", video_id: 102, inFrame: 24, outFrame: 72, timelineStartFrame: 72, in: 1, out: 3 },
    ];
    const r = TIMELINE_STATE.addVideoTransition({ clipAId: "a", clipBId: "b", durationFrames: 12, id: "tr_orig" });
    assert.ok(r && r.transition.id === "tr_orig", "fixture deve criar transição real");
    return r;
}

console.log("=== AUTOTESTE 2D / T4 / Frente A: Clipboard entre abas ===\n");

// 1. Colar na mesma sequência
console.log("1. Colar na mesma sequência...");
freshJunction();
assertTransitionInvariant("pré-colagem");
TIMELINE_STATE.selectClips(["a", "b"]);
SEQUENCE_MANAGER.copyClips();
TIMELINE_STATE.setPlayheadFrame(500);
const p1 = SEQUENCE_MANAGER.pasteClips();
assert.equal(p1.length, 2);
const origA = STATE.activeTimelineCuts.find(c => c.id === "a");
const origB = STATE.activeTimelineCuts.find(c => c.id === "b");
assert.deepEqual(effT(origA).map(e => `${e.side}:${e.transitionId}`), ["out:tr_orig"], "junção original intacta (A)");
assert.deepEqual(effT(origB).map(e => `${e.side}:${e.transitionId}`), ["in:tr_orig"], "junção original intacta (B)");
const ids1 = STATE.activeTimelineCuts.map(c => c.id);
assert.equal(new Set(ids1).size, ids1.length, "ids únicos");
const trIds1 = TIMELINE_STATE.transitions.map(t => t.id);
assert.equal(new Set(trIds1).size, 2);
assert.ok(trIds1.includes("tr_orig"));
assertTransitionInvariant("mesma sequência");
assertNoOverlap("mesma sequência");
ok("Colar na mesma sequência: junção original intacta, ids novos únicos, invariante out/in");

// 2. Colar em outra aba
console.log("\n2. Colar em outra aba...");
freshJunction();
TIMELINE_STATE.selectClips(["a", "b"]);
SEQUENCE_MANAGER.copyClips();
SEQUENCE_MANAGER.createSequence({ id: "dst", activate: true });
TIMELINE_STATE.setPlayheadFrame(10);
const p2 = SEQUENCE_MANAGER.pasteClips();
assert.equal(p2.length, 2);
assert.equal(TIMELINE_STATE.transitions.length, 1);
assert.notEqual(TIMELINE_STATE.transitions[0].id, "tr_orig");
assert.equal(TIMELINE_STATE.transitions[0].clipAId, p2.find(c => c.timelineStartFrame === 10).id);
assertTransitionInvariant("outra aba");
SEQUENCE_MANAGER.setActiveSequence("src");
assert.deepEqual(effT(STATE.activeTimelineCuts.find(c => c.id === "a")).map(e => e.transitionId), ["tr_orig"]);
ok("Colar em outra aba: efeitos apontam para a transição remapeada, origem intacta");

// 3. Seleção parcial do par
console.log("\n3. Seleção parcial do par...");
freshJunction();
TIMELINE_STATE.selectClips(["a"]);
SEQUENCE_MANAGER.copyClips();
TIMELINE_STATE.setPlayheadFrame(500);
const p3 = SEQUENCE_MANAGER.pasteClips();
assert.equal(p3.length, 1);
assert.equal(effT(p3[0]).length, 0, "efeito órfão deve ser removido do clipe colado");
assert.equal(TIMELINE_STATE.transitions.length, 1, "nenhuma transição nova");
assertTransitionInvariant("parcial");
ok("Seleção parcial: metade órfã da transição removida");

// 4. Cross-FPS 24 -> 30 com transição
console.log("\n4. Cross-FPS 24->30 com transição...");
freshJunction();
TIMELINE_STATE.selectClips(["a", "b"]);
SEQUENCE_MANAGER.copyClips();
SEQUENCE_MANAGER.createSequence({ id: "s30", fps: 30, activate: true });
TIMELINE_STATE.setPlayheadFrame(0);
const p4 = SEQUENCE_MANAGER.pasteClips();
assert.equal(p4.length, 2);
const [c4a, c4b] = [...p4].sort((x, y) => x.timelineStartFrame - y.timelineStartFrame);
assert.equal(c4a.timelineStartFrame + (c4a.outFrame - c4a.inFrame), c4b.timelineStartFrame, "clipes contíguos continuam contíguos");
const tr4 = TIMELINE_STATE.transitions[0];
assert.equal(tr4.durationFrames, tr4.halfAFrames + tr4.halfBFrames);
assert.equal(tr4.halfAFrames, 8, "6 frames @24 -> 8 frames @30");
const eOut = effT(c4a)[0];
const eIn = effT(c4b)[0];
assert.equal(eOut.transitionId, tr4.id);
assert.equal(eIn.transitionId, tr4.id);
assert.ok(Math.abs(eOut.duration_s - tr4.halfAFrames / 30) < 1e-9, "duração do efeito out coerente com a transição");
assert.ok(Math.abs(eIn.duration_s - tr4.halfBFrames / 30) < 1e-9, "duração do efeito in coerente com a transição");
assertTransitionInvariant("cross-FPS");
assertNoOverlap("cross-FPS");
ok("Cross-FPS: transição e efeitos remapeados com durações coerentes, sem sobreposição");

// 5. Destino com V2 travada, origem V1 + V2 (camada de ajuste)
console.log("\n5. V2 travada no destino...");
SEQUENCE_MANAGER.resetToSingleSequence({ id: "src5" });
STATE.activeTimelineCuts = [
    { id: "base", track: "V1", video_id: 101, inFrame: 0, outFrame: 96, timelineStartFrame: 0, in: 0, out: 4 },
    { id: "ajuste", track: "V2", kind: "adjustment", video_id: null, inFrame: 0, outFrame: 96, timelineStartFrame: 0, in: 0, out: 4 },
];
TIMELINE_STATE.selectClips(["base", "ajuste"]);
SEQUENCE_MANAGER.copyClips();
SEQUENCE_MANAGER.createSequence({ id: "dst5", activate: true });
TIMELINE_STATE.toggleTrackLock("V2");
TIMELINE_STATE.setPlayheadFrame(0);
const p5 = SEQUENCE_MANAGER.pasteClips();
assert.equal(p5.length, 2);
assert.equal(new Set(p5.map(c => c.track)).size, 2, "duas pistas de origem -> duas pistas de destino");
assert.ok(!p5.some(c => c.track === "V2"), "pista travada não recebe clipes");
const pBase = p5.find(c => c.video_id === 101);
const pAdj = p5.find(c => c.video_id === null);
const order = (id) => TIMELINE_STATE.tracks.findIndex(t => t.id === id);
assert.ok(order(pAdj.track) < order(pBase.track), "camada de ajuste continua acima do clipe base");
assert.ok(pBase.timelineStartFrame === 0 && pAdj.timelineStartFrame === 0, "ambos na posição da agulha (sem deslocar)");
assertNoOverlap("V2 travada");
ok("V2 travada: nenhuma sobreposição, ordem vertical preservada");

// 6. Origem V1 + V3
console.log("\n6. Origem V1 + V3...");
SEQUENCE_MANAGER.resetToSingleSequence({ id: "src6" });
const v3 = TIMELINE_STATE.addVideoTrack();
STATE.activeTimelineCuts = [
    { id: "base6", track: "V1", video_id: 101, inFrame: 0, outFrame: 96, timelineStartFrame: 0, in: 0, out: 4 },
    { id: "top6", track: v3.id, video_id: 102, inFrame: 0, outFrame: 96, timelineStartFrame: 0, in: 0, out: 4 },
];
TIMELINE_STATE.selectClips(["base6", "top6"]);
SEQUENCE_MANAGER.copyClips();
SEQUENCE_MANAGER.createSequence({ id: "dst6", activate: true });
TIMELINE_STATE.setPlayheadFrame(0);
const p6 = SEQUENCE_MANAGER.pasteClips();
assert.equal(new Set(p6.map(c => c.track)).size, 2);
const t6b = p6.find(c => c.video_id === 101);
const t6t = p6.find(c => c.video_id === 102);
assert.equal(t6b.track, "V1", "V1 usa a pista exata");
assert.ok(order(t6t.track) < order(t6b.track), "V3 de origem fica acima de V1 no destino");
assertNoOverlap("V1+V3");
ok("Origem V1+V3: pistas distintas e ordem vertical preservada");

// 7. Recorte com parceiro em pista travada
console.log("\n7. Recorte com parceiro travado...");
SEQUENCE_MANAGER.resetToSingleSequence({ id: "lk" });
STATE.activeTimelineCuts = [
    { id: "v", track: "V1", video_id: 101, inFrame: 0, outFrame: 48, timelineStartFrame: 0, link_id: "L", in: 0, out: 2 },
    { id: "au", track: "A1", video_id: 101, inFrame: 0, outFrame: 48, timelineStartFrame: 0, link_id: "L", in: 0, out: 2 },
];
TIMELINE_STATE.toggleTrackLock("A1");
TIMELINE_STATE.selectClips(["v"]);
const cut = SEQUENCE_MANAGER.cutClips();
assert.equal(cut.count, 1, "clipboard só contém o clipe efetivamente removido");
assert.deepEqual(STATE.activeTimelineCuts.map(c => c.id), ["au"], "parceiro travado permanece");
TIMELINE_STATE.toggleTrackLock("A1");
TIMELINE_STATE.setPlayheadFrame(0);
const p7 = SEQUENCE_MANAGER.pasteClips();
assert.equal(p7.length, 1);
assert.equal(STATE.activeTimelineCuts.filter(c => c.track === "A1").length, 1, "áudio não é duplicado");
assert.ok(!p7[0].link_id, "vínculo sem parceiro é desfeito no clipe colado");
ok("Recorte com parceiro travado: sem duplicação de áudio");

// 8. Undo após colar
console.log("\n8. Undo após colar...");
freshJunction();
TIMELINE_STATE.selectClips(["a", "b"]);
SEQUENCE_MANAGER.copyClips();
TIMELINE_STATE.setPlayheadFrame(500);
const before = JSON.stringify({ c: STATE.activeTimelineCuts, t: TIMELINE_STATE.transitions, tr: TIMELINE_STATE.tracks.map(t => t.id) });
SEQUENCE_MANAGER.pasteClips();
assert.equal(STATE.activeTimelineCuts.length, 4);
assert.equal(TIMELINE_HISTORY.undo(), true);
const after = JSON.stringify({ c: STATE.activeTimelineCuts, t: TIMELINE_STATE.transitions, tr: TIMELINE_STATE.tracks.map(t => t.id) });
assert.equal(STATE.activeTimelineCuts.length, 2);
assert.equal(TIMELINE_STATE.transitions.length, 1);
assert.equal(after, before, "estado restaurado byte a byte");
assertTransitionInvariant("undo");
ok("Undo após colar restaura cortes, transições e pistas");

console.log(`\n🎉 AUTOTESTE 2D/T4 CLIPBOARD CONCLUÍDO (${passed}/${passed})`);
