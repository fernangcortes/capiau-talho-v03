// tests/autoteste_2d_t4_render_cache.mjs
// Estágio 2D / revisão T4 (Frente B): corridas do RenderCacheManager entre abas.
// Cobre: renderRange A->B->A, histórico por aba, projectChanged sem id, bitmaps de snapshot, dispose.

import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const imp = (rel) => import(pathToFileURL(path.join(raiz, rel)).href);

const storageBacking = {};
globalThis.localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(storageBacking, k) ? storageBacking[k] : null),
    setItem: (k, v) => { storageBacking[k] = String(v); },
    removeItem: (k) => { delete storageBacking[k]; },
    clear: () => { for (const k of Object.keys(storageBacking)) delete storageBacking[k]; }
};
globalThis.window = globalThis;

const { STATE } = await imp("src/ui/js/state.js");
const { SEQUENCE_MANAGER } = await imp("src/ui/js/timelineState.js");
const { RenderCacheManager } = await imp("src/ui/js/renderCache.js");

let passed = 0;
function ok(msg) { passed += 1; console.log(`  ✔ [${passed}] ${msg}`); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeBitmap(tag) {
    return { tag, closed: false, closeCount: 0, close() { this.closed = true; this.closeCount += 1; } };
}

// Instância isolada por cenário (o singleton importado só é usado como provider global)
function novoRC(compositeMs = 3) {
    const rc = new RenderCacheManager();
    const stats = { ativos: 0, maxAtivos: 0, bitmaps: [] };
    rc.compositeFrame = async (f) => {
        stats.ativos++;
        stats.maxAtivos = Math.max(stats.maxAtivos, stats.ativos);
        await sleep(compositeMs);
        stats.ativos--;
        const b = fakeBitmap(f);
        stats.bitmaps.push(b);
        return b;
    };
    return { rc, stats };
}

function preparaSequencias() {
    SEQUENCE_MANAGER.resetToSingleSequence({ id: "A" });
    STATE.activeTimelineCuts = [{ id: "x", track: "V1", video_id: 1, inFrame: 0, outFrame: 240, timelineStartFrame: 0, in: 0, out: 10 }];
    SEQUENCE_MANAGER.createSequence({ id: "B", activate: false });
}

console.log("=== AUTOTESTE 2D / T4 Frente B: RenderCache entre abas ===\n");

// 1. A->B->A + segundo render
console.log("1. Corrida A->B->A com novo renderRange...");
{
    preparaSequencias();
    const { rc, stats } = novoRC(5);
    const r1 = rc.renderRange(0, 60, { chunkSize: 1000 });
    await sleep(14);
    SEQUENCE_MANAGER.setActiveSequence("B");
    SEQUENCE_MANAGER.setActiveSequence("A");
    assert.equal(rc._isRendering, false, "troca de aba cancela o render (flag)");
    const r2 = rc.renderRange(100, 160, { chunkSize: 1000 });
    await sleep(30);
    assert.equal(rc._isRendering, true, "segundo render em andamento");
    const [res1, res2] = await Promise.all([r1, r2]);
    assert.equal(stats.maxAtivos, 1, "nunca duas composições simultâneas");
    ok("no máximo 1 composição simultânea");
    assert.equal(res1.cancelled, true, "loop antigo reporta cancelled:true");
    assert.ok(res1.rendered < 61, "loop antigo parou antes de terminar");
    ok(`loop antigo parou (${res1.rendered} quadros) e reporta cancelled:true`);
    assert.equal(res2.cancelled, false);
    assert.equal(res2.rendered, 61);
    ok("segundo render completo (61 quadros, cancelled:false)");
    assert.equal(rc._isRendering, false, "_isRendering false no fim");
    assert.equal(rc._cancelRequested, false, "_cancelRequested limpo no fim");
    ok("flags corretas no fim");
    // quadros do loop antigo não ficam no cache fora do que escreveu antes do cancel; 100..160 presentes
    for (let f = 100; f <= 160; f++) assert.ok(rc.hasFrame(f), `quadro ${f} em cache`);
    assert.ok(!rc.hasFrame(60), "loop antigo não completou até o quadro 60");
    ok("cache contém só o que o loop válido escreveu");
    // todo quadro composto que não está no cache foi fechado (nada vazado)
    const noCache = new Set(); for (const b of rc._frames.values()) noCache.add(b);
    for (const b of stats.bitmaps) {
        if (!noCache.has(b)) assert.ok(b.closed, `bitmap ${b.tag} descartado deve estar fechado`);
    }
    ok("bitmaps compostos e descartados foram fechados");
}

// 2. Histórico da aba correta
console.log("\n2. Histórico por aba...");
{
    preparaSequencias();
    const { rc } = novoRC(5);
    const histA = SEQUENCE_MANAGER.getSequence("A").history;
    const histB = SEQUENCE_MANAGER.getSequence("B").history;
    const pendA0 = histA.undoStack.length, pendB0 = histB.undoStack.length;
    const r = rc.renderRange(0, 20, { chunkSize: 1000 });
    await sleep(3);
    assert.ok(histA.pending, "histórico de A abriu a transação");
    SEQUENCE_MANAGER.setActiveSequence("B");
    const res = await r;
    assert.equal(res.cancelled, true);
    assert.equal(histA.pending, null, "pending de A foi descartado em A");
    assert.equal(histB.pending, null, "histórico de B intocado");
    assert.equal(histB.undoStack.length, pendB0);
    assert.equal(histA.undoStack.length, pendA0);
    ok("render de A cancelado não afeta o histórico de B");

    // render completo em A: commit no histórico de A, mesmo após B ter sido ativada depois?
    SEQUENCE_MANAGER.setActiveSequence("A");
    const res2 = await rc.renderRange(0, 10, { chunkSize: 1000 });
    assert.equal(res2.cancelled, false);
    assert.equal(histA.undoStack.length, pendA0 + 1, "commit entra no histórico de A");
    assert.equal(histB.undoStack.length, pendB0, "B segue sem entradas");
    ok("commit do render vai para o histórico da sequência alvo");
}

// 3. projectChanged
console.log("\n3. projectChanged sem argumento vs. com id novo...");
{
    preparaSequencias();
    STATE.currentProjectId = 5;
    const { rc } = novoRC(1);
    const bA = fakeBitmap("a"), bB = fakeBitmap("b");
    rc._getBucket("A").frames.set(1, bA);
    rc._getBucket("B").frames.set(1, bB);
    STATE.emit("projectChanged");
    assert.equal(bA.closed, false); assert.equal(bB.closed, false);
    assert.equal(rc._getBucket("B").frames.size, 1);
    STATE.emit("projectChanged", null);
    STATE.emit("projectChanged", 5); // mesmo projeto
    assert.equal(rc._getBucket("A").frames.size, 1);
    ok("projectChanged sem id / mesmo id preserva buckets e bitmaps");
    STATE.emit("projectChanged", 6);
    assert.equal(bA.closed, true); assert.equal(bB.closed, true);
    assert.equal(rc._getBucket("A").frames.size, 0);
    assert.equal(rc.getBucketCount(), 1);
    ok("projectChanged com id novo limpa tudo e fecha bitmaps");
    STATE.currentProjectId = 5;
}

// 4. invalidateRange / setFrame vs snapshots
console.log("\n4. Bitmaps compartilhados com snapshots...");
{
    preparaSequencias();
    const { rc } = novoRC(1);
    const b1 = fakeBitmap(1), b2 = fakeBitmap(2);
    rc.setFrame(1, b1); rc.setFrame(2, b2);
    const token = rc.getCurrentToken();
    assert.ok(token);
    rc.invalidateRange(1, 2);
    assert.equal(rc._frames.size, 0);
    assert.equal(b1.closed, false); assert.equal(b2.closed, false);
    rc.restoreSnapshot(token);
    assert.equal(rc._frames.size, 2);
    assert.equal(rc.getFrame(1).closed, false);
    assert.equal(rc.getFrame(2).closed, false);
    ok("invalidateRange + restoreSnapshot devolve bitmaps abertos");

    // setFrame substituindo quadro presente em snapshot
    const b1n = fakeBitmap("1n");
    rc.setFrame(1, b1n);
    assert.equal(b1.closed, false, "antigo ainda no snapshot, não fecha");
    // quadro que só existe no mapa vivo é fechado ao ser invalidado
    const solo = fakeBitmap("solo");
    rc.setFrame(9, solo);
    rc.invalidateRange(9, 9);
    assert.equal(solo.closed, true);
    assert.equal(solo.closeCount, 1);
    ok("setFrame/invalidateRange: fecha só o que ninguém mais referencia");
    // prune libera o snapshot e o que sobrou órfão
    const token2 = rc.getCurrentToken();
    rc.pruneSnapshots(new Set([token2]));
    assert.equal(b1.closed, true, "após descartar o snapshot, o bitmap órfão é fechado");
    ok("pruneSnapshots fecha o órfão depois");
}

// 5. disposeSequence
console.log("\n5. disposeSequence...");
{
    preparaSequencias();
    const { rc } = novoRC(1);
    const a = fakeBitmap("a"), b = fakeBitmap("b"), snapOnly = fakeBitmap("s");
    rc._getBucket("A").frames.set(1, a);
    rc._getBucket("B").frames.set(1, b);
    rc._getBucket("B").snapshots.set("t", new Map([[1, snapOnly], [2, a]])); // a compartilhado com A
    rc.disposeSequence("B");
    assert.equal(b.closed, true);
    assert.equal(snapOnly.closed, true);
    assert.equal(a.closed, false, "bitmap ainda usado por A não é fechado");
    assert.equal(rc._buckets.has("B"), false);
    ok("disposeSequence fecha o que não é usado e preserva o compartilhado");
}

// 6. Troca de aba no meio do render descarta o quadro em voo
console.log("\n6. Quadro em voo na troca de aba...");
{
    preparaSequencias();
    const { rc, stats } = novoRC(25);
    const r = rc.renderRange(0, 30, { chunkSize: 1000 });
    await sleep(10); // dentro do 1o compositeFrame
    assert.equal(stats.ativos, 1);
    SEQUENCE_MANAGER.setActiveSequence("B");
    const res = await r;
    assert.equal(res.cancelled, true);
    assert.equal(res.rendered, 0);
    assert.equal(stats.bitmaps.length, 1);
    assert.equal(stats.bitmaps[0].closed, true, "quadro em voo fechado");
    assert.equal(stats.bitmaps[0].closeCount, 1);
    assert.equal(rc._getBucket("A").frames.size, 0);
    assert.equal(rc._getBucket("B").frames.size, 0);
    ok("quadro em voo descartado e fechado ao trocar de aba");

    // dispose da sequência alvo durante render
    SEQUENCE_MANAGER.setActiveSequence("A");
    const r2 = rc.renderRange(0, 30, { chunkSize: 1000 });
    await sleep(10);
    rc.disposeSequence("A");
    const res2 = await r2;
    assert.equal(res2.cancelled, true);
    assert.equal(rc._isRendering, false);
    ok("disposeSequence durante render cancela o loop");

    // cancelRender + novo render não deixa dois loops
    SEQUENCE_MANAGER.setActiveSequence("A");
    const r3 = rc.renderRange(0, 40, { chunkSize: 1000 });
    await sleep(10);
    rc.cancelRender();
    const r4 = rc.renderRange(0, 5, { chunkSize: 1000 });
    const [res3, res4] = await Promise.all([r3, r4]);
    assert.equal(res3.cancelled, true);
    assert.equal(res4.cancelled, false);
    assert.equal(stats.maxAtivos, 1);
    ok("cancelRender + novo render: loop antigo cancelado, sem composição simultânea");
}

console.log(`\n=== AUTOTESTE 2D T4 RENDER CACHE: ${passed} verificações OK ===`);
process.exit(0);
