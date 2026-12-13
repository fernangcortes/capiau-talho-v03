// tests/autoteste_2d_t4_abas.mjs
// Estágio 2D, correções da revisão T4 (Frente C): save concorrente, rascunho recuperado,
// sync de abas com lista vazia e proteção durante a hidratação.

import assert from "node:assert/strict";

// Polyfills mínimos (Node ESM)
const store = {};
globalThis.localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
    clear: () => { for (const k of Object.keys(store)) delete store[k]; },
};
globalThis.window = globalThis;
globalThis.popoutWindows = {};
globalThis.document = { getElementById: () => null };
const toasts = [];
globalThis.showToast = (msg, kind) => toasts.push({ msg, kind });

const { STATE } = await import("../src/ui/js/state.js");
const { CapIAuAPI } = await import("../src/ui/js/api.js");
const { SEQUENCE_MANAGER } = await import("../src/ui/js/timelineState.js");
const { SequenceTabsManager } = await import("../src/ui/js/sequenceTabs.js");
const { performAutosave } = await import("../src/ui/js/timelineAutosave.js");

let passed = 0;
function ok(msg) { passed += 1; console.log(`  ✔ [${passed}] ${msg}`); }
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
function deferred() {
    let resolve, reject;
    const promise = new Promise((a, b) => { resolve = a; reject = b; });
    return { promise, resolve, reject };
}

// Mock da API (métodos estáticos)
const calls = { save: [], update: [], sync: [], fetch: 0 };
let mocks = {};
CapIAuAPI.saveTimeline = (...a) => { calls.save.push(a); return mocks.save(...a); };
CapIAuAPI.updateTimeline = (...a) => { calls.update.push(a); return mocks.update(...a); };
CapIAuAPI.syncTimelineTabsState = (...a) => { calls.sync.push(a); return Promise.resolve({ ok: true }); };
CapIAuAPI.fetchTimelines = (...a) => { calls.fetch += 1; return mocks.fetch(...a); };
function resetCalls() {
    calls.save.length = 0; calls.update.length = 0; calls.sync.length = 0; calls.fetch = 0;
    toasts.length = 0;
}

console.log("=== AUTOTESTE 2D / T4 (Frente C): abas, save concorrente, hidratação ===\n");

const PID = 77;
STATE.currentProjectId = PID;
const mgr = new SequenceTabsManager();

// ── 1. Edição durante o save mantém a aba suja ───────────────────────────────
console.log("1. Edição durante o request de save...");
{
    localStorage.clear();
    const seq = SEQUENCE_MANAGER.resetToSingleSequence({ id: "s1", name: "A", kind: "edit", dbId: null });
    seq.bumpRevision();
    const gate = deferred();
    mocks.save = async () => { await gate.promise; return { timeline_id: 501, timeline: { updated_at: "2026-01-01 10:00:00" } }; };
    const p = mgr.saveSequenceToDb("s1");
    await delay(5);
    seq.bumpRevision(); // edição durante o await
    gate.resolve();
    const id = await p;
    assert.equal(id, 501);
    assert.equal(seq.dbId, 501);
    assert.equal(seq.isDirty, true, "edição feita durante o save deve manter a aba suja");
    ok("aba editada durante o save continua suja (dbId vinculado)");

    // Sem edição durante o save: fica limpa
    const gate2 = deferred();
    mocks.update = async () => { await gate2.promise; return { timeline: { updated_at: "2026-01-01 10:01:00" } }; };
    const p2 = mgr.saveSequenceToDb("s1");
    gate2.resolve();
    await p2;
    assert.equal(seq.isDirty, false);
    ok("save sem edição concorrente deixa a aba limpa");
}

// ── 2. Dois saves concorrentes numa aba nova ─────────────────────────────────
console.log("2. Dois Ctrl+S seguidos em aba sem dbId...");
{
    resetCalls();
    const seq = SEQUENCE_MANAGER.resetToSingleSequence({ id: "s2", name: "B", kind: "edit", dbId: null });
    seq.bumpRevision();
    const gate = deferred();
    mocks.save = async () => { await gate.promise; return { timeline_id: 600, timeline: {} }; };
    mocks.update = async () => ({ timeline: {} });
    const p1 = mgr.saveSequenceToDb("s2");
    const p2 = mgr.saveSequenceToDb("s2");
    await delay(5);
    seq.bumpRevision(); // ainda suja após o 1º save -> o 2º deve fazer PATCH
    gate.resolve();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(calls.save.length, 1, "exatamente 1 POST");
    assert.ok(calls.update.length <= 1, "no máximo 1 PATCH");
    assert.equal(calls.update.length, 1, "aba suja após o 1º save leva PATCH");
    assert.equal(r1, 600);
    assert.equal(r2, 600);
    ok("1 POST + 1 PATCH, nunca segundo POST");

    // Sem edição: o segundo save concorrente não faz nem PATCH
    resetCalls();
    const seq3 = SEQUENCE_MANAGER.resetToSingleSequence({ id: "s3", name: "C", kind: "edit", dbId: null });
    seq3.bumpRevision();
    const g3 = deferred();
    mocks.save = async () => { await g3.promise; return { timeline_id: 601, timeline: {} }; };
    const q1 = mgr.saveSequenceToDb("s3");
    const q2 = mgr.saveSequenceToDb("s3");
    g3.resolve();
    await Promise.all([q1, q2]);
    assert.equal(calls.save.length, 1);
    assert.equal(calls.update.length, 0);
    ok("save concorrente sem novas edições: 1 POST, 0 PATCH");

    // createNewSequence + Ctrl+S na aba recém-criada
    resetCalls();
    const g4 = deferred();
    mocks.save = async () => { await g4.promise; return { timeline_id: 602, timeline: {} }; };
    const pNew = mgr.createNewSequence({ name: "Nova", activate: true });
    await delay(5);
    const newSeq = SEQUENCE_MANAGER.getActiveSequence();
    const pSave = mgr.saveSequenceToDb(newSeq.id);
    g4.resolve();
    await Promise.all([pNew, pSave]);
    assert.equal(calls.save.length, 1, "createNewSequence + Ctrl+S = 1 POST");
    ok("createNewSequence e Ctrl+S concorrentes: 1 POST");
}

// ── 3. Hidratação com banco mais novo ────────────────────────────────────────
console.log("3. Hidratação: rascunho local sujo com banco mais novo...");
{
    resetCalls();
    localStorage.clear();
    // Gera um backup v2 real: aba db_900 suja, com histórico local
    const seq = SEQUENCE_MANAGER.resetToSingleSequence({ id: "db_900", name: "Doc", kind: "edit", dbId: 900 });
    seq.dbUpdatedAt = "2026-01-01 08:00:00";
    seq.bumpRevision();
    seq.history.undoStack = [{ marker: "LOCAL_UNDO" }];
    seq.updatedAt = "2026-01-01T09:00:00.000Z"; // rascunho anterior ao banco
    assert.equal(seq.isDirty, true);
    performAutosave();
    const raw = JSON.parse(localStorage.getItem(`capiau_timeline_autosave_${PID}`));
    assert.ok(raw.sequences.db_900, "backup contém a aba");
    raw.sequences.db_900.updatedAt = "2026-01-01T09:00:00.000Z";
    raw.sequences.db_900.dbUpdatedAt = "2026-01-01 08:00:00";
    localStorage.setItem(`capiau_timeline_autosave_${PID}`, JSON.stringify(raw));

    mocks.fetch = async () => ([{
        id: 900, name: "Doc", kind: "sequence", is_active: 1,
        updated_at: "2026-01-02 12:00:00", // banco mais novo e base diferente
        sequence: { fps: 24, width: 1920, height: 1080, clips: [], tracks: [] },
    }]);
    const gate = deferred();
    const origFetch = mocks.fetch;
    mocks.fetch = async (...a) => { await gate.promise; return origFetch(...a); };

    const hp = mgr.hydrateProjectTabs(PID);
    await delay(5);
    // Durante a hidratação: nenhuma sync (nem lista vazia)
    await mgr.syncTabsStateToDb();
    assert.equal(calls.sync.length, 0, "sem sync durante a hidratação");
    ok("durante a hidratação nenhum sync é enviado");
    gate.resolve();
    await hp;
    await delay(150);

    const list = SEQUENCE_MANAGER.listSequences();
    const dbTab = list.find((s) => s.dbId === 900);
    const rec = list.find((s) => s.dbId === null);
    assert.ok(dbTab, "aba do banco carregada");
    assert.equal(dbTab.isDirty, false);
    assert.equal(dbTab.history.undoStack.length, 0, "histórico local NÃO anexado ao conteúdo do banco");
    assert.ok(rec, "aba de rascunho recuperado criada");
    assert.match(rec.name, /\(rascunho recuperado\)$/);
    assert.equal(rec.isDirty, true);
    assert.equal(rec.history.undoStack.length, 1, "histórico local fica com o rascunho");
    assert.ok(toasts.some((t) => /rascunho/i.test(t.msg)), "toast avisando");
    ok("banco mais novo: aba db_900 limpa sem Undo local + aba 'rascunho recuperado' suja + toast");

    // Pós-hidratação, sync volta a funcionar
    await mgr.syncTabsStateToDb();
    assert.equal(calls.sync.length, 1);
    assert.deepEqual(calls.sync[0][1], [900]);
    ok("após hidratar, sync envia as abas abertas");
}

// ── 4. Fechar a última aba do banco envia lista vazia ────────────────────────
console.log("4. Sync com lista vazia...");
{
    resetCalls();
    SEQUENCE_MANAGER.resetToSingleSequence({ id: "rascunho", name: "Só local", kind: "edit", dbId: null });
    await mgr.syncTabsStateToDb();
    assert.equal(calls.sync.length, 1, "sync enviado mesmo sem abas no banco");
    assert.deepEqual(calls.sync[0][1], []);
    assert.equal(calls.sync[0][2], null);
    ok("fechar a última aba salva envia open_timeline_ids vazio");

    // Projeto ainda não hidratado: não envia
    resetCalls();
    STATE.currentProjectId = 999;
    await mgr.syncTabsStateToDb();
    assert.equal(calls.sync.length, 0, "projeto não hidratado: sem sync");
    STATE.currentProjectId = PID;
    ok("projeto não hidratado não sincroniza lista vazia");
}

console.log(`\nTODOS OS ${passed} TESTES PASSARAM.`);
process.exit(0);
