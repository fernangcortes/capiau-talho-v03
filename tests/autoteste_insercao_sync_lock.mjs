// Autoteste da Inserção (`,`): empurra toda pista destravada com Sync Lock ligado (defeito 8).
// Cobre também o quadro congelado em ripple, que usa a mesma função, e a sobrescrita (`.`), que não pode mudar.
//
// Executa em Node.js: node tests/autoteste_insercao_sync_lock.mjs
// Contra outra cópia do código: TALHO_JS=/caminho/src/ui/js node tests/autoteste_insercao_sync_lock.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.localStorage = {
    _data: {},
    getItem(k) { return this._data[k] || null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; },
    clear() { this._data = {}; }
};
globalThis.document = {
    defaultView: globalThis,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    createElement: () => ({ style: {}, getContext: () => null }),
    body: { appendChild: () => {}, querySelector: () => null }
};

const aqui = path.dirname(fileURLToPath(import.meta.url));
const jsDir = process.env.TALHO_JS || path.resolve(aqui, "..", "src", "ui", "js");
const { CapiauTimelineState } = await import(pathToFileURL(path.join(jsDir, "timelineState.js")).href);
const { STATE } = await import(pathToFileURL(path.join(jsDir, "state.js")).href);

console.log("=== INSERÇÃO (,) COM SYNC LOCK ===");

const dur = (c) => c.outFrame - c.inFrame;
const fim = (c) => c.timelineStartFrame + dur(c);
const porId = (cuts, id) => cuts.find((c) => c.id === id);
function mk(id, track, start, duracao, extra = {}) {
    return { id, track, type: "video", video_id: 1, timelineStartFrame: start, timeline_start: start / 24,
        inFrame: 0, outFrame: duracao, in: 0, out: duracao / 24, link_id: null, ...extra };
}
const foto = (cuts) => JSON.stringify([...cuts].sort((a, b) => a.id.localeCompare(b.id))
    .map((c) => [c.id, c.track, c.timelineStartFrame, c.inFrame, c.outFrame, c.link_id]));

/**
 * V1/A1: dois planos vinculados (0-100 e 100-200).  V2: b0 (30-90, atravessa o ponto 50) e b1 (120-180).
 * T1: título (150-200).  A2: música (0-200, atravessa o ponto 50).
 */
function montar({ syncV2 = true, syncA2 = true, syncA1 = true, lockV2 = false, lockA2 = false, lockT1 = false } = {}) {
    const s = new CapiauTimelineState();
    s.fps = 24;
    STATE.activeTimelineCuts = [
        mk("p1", "V1", 0, 100, { link_id: "L1" }), mk("a1", "A1", 0, 100, { link_id: "L1" }),
        mk("p2", "V1", 100, 100, { link_id: "L2" }), mk("a2", "A1", 100, 100, { link_id: "L2" }),
        mk("b0", "V2", 30, 60), mk("b1", "V2", 120, 60),
        mk("t1", "T1", 150, 50),
        mk("m", "A2", 0, 200)
    ];
    const t = (id) => s.tracks.find((x) => x.id === id);
    t("V2").syncLocked = syncV2; t("A2").syncLocked = syncA2; t("A1").syncLocked = syncA1;
    t("V2").locked = lockV2; t("A2").locked = lockA2; t("T1").locked = lockT1;
    s.playheadFrame = 50;
    s.selectedTrack = null;
    return s;
}
const inserir = (s, extra = {}, ripple = true) => s.insertSourceClipAtPlayhead({
    id: "vid_novo", type: "video", inFrame: 0, outFrame: 30, targetTrack: "V1", targetAudioTrack: "A1", ...extra
}, ripple);

let falhas = 0;
function caso(nome, fn) {
    try { fn(); console.log(`  ✔ ${nome}`); }
    catch (e) { falhas++; console.log(`  ✘ ${nome}\n      ${e.message.split("\n").slice(0, 3).join("\n      ")}`); }
}
function semSobreposicao(cuts) {
    const por = {};
    cuts.forEach((c) => (por[c.track] = por[c.track] || []).push(c));
    Object.entries(por).forEach(([pista, lista]) => {
        lista.sort((a, b) => a.timelineStartFrame - b.timelineStartFrame);
        for (let i = 1; i < lista.length; i++) assert.ok(fim(lista[i - 1]) <= lista[i].timelineStartFrame, `sobreposição em ${pista}`);
    });
}
const doTrack = (cuts, id) => cuts.filter((c) => c.track === id).sort((a, b) => a.timelineStartFrame - b.timelineStartFrame);

caso("todas as pistas com Sync Lock: V2, T1 e A2 acompanham a inserção", () => {
    const s = montar();
    assert.ok(inserir(s));
    const c = STATE.activeTimelineCuts;
    semSobreposicao(c);
    // V2: b0 atravessava o ponto 50 e foi partido; b1 anda 30
    const v2 = doTrack(c, "V2");
    assert.deepEqual(v2.map((x) => [x.timelineStartFrame, fim(x)]), [[30, 50], [80, 120], [150, 210]]);
    // as duas metades de b0 vêm do mesmo trecho da fonte, sem perder quadro
    assert.equal(v2[0].inFrame, 0); assert.equal(v2[0].outFrame, 20);
    assert.equal(v2[1].inFrame, 20); assert.equal(v2[1].outFrame, 60);
    // T1 anda 30
    assert.deepEqual(doTrack(c, "T1").map((x) => x.timelineStartFrame), [180]);
    // A2: a música é partida no ponto e a metade da direita anda 30
    assert.deepEqual(doTrack(c, "A2").map((x) => [x.timelineStartFrame, fim(x)]), [[0, 50], [80, 230]]);
    // V1: o plano novo está na agulha
    const novo = doTrack(c, "V1").find((x) => x.video_id === "vid_novo");
    assert.equal(novo.timelineStartFrame, 50);
    assert.equal(fim(porId(c, "p2") || doTrack(c, "V1").at(-1)), 230);
});

caso("pista com Sync Lock desligado fica parada no tempo", () => {
    const s = montar({ syncV2: false, syncA2: false });
    inserir(s);
    const c = STATE.activeTimelineCuts;
    assert.deepEqual(doTrack(c, "V2").map((x) => [x.id, x.timelineStartFrame, fim(x)]), [["b0", 30, 90], ["b1", 120, 180]]);
    assert.deepEqual(doTrack(c, "A2").map((x) => [x.id, x.timelineStartFrame, fim(x)]), [["m", 0, 200]]);
    assert.deepEqual(doTrack(c, "T1").map((x) => x.timelineStartFrame), [180], "T1 (Sync Lock ligado) acompanha");
});

caso("pista travada com cadeado fica parada, mesmo com Sync Lock ligado", () => {
    const s = montar({ lockV2: true, lockA2: true, lockT1: true });
    inserir(s);
    const c = STATE.activeTimelineCuts;
    assert.deepEqual(doTrack(c, "V2").map((x) => [x.id, x.timelineStartFrame, fim(x)]), [["b0", 30, 90], ["b1", 120, 180]]);
    assert.deepEqual(doTrack(c, "A2").map((x) => [x.id, x.timelineStartFrame, fim(x)]), [["m", 0, 200]]);
    assert.deepEqual(doTrack(c, "T1").map((x) => [x.id, x.timelineStartFrame]), [["t1", 150]]);
});

caso("só vídeo (sem som): a pista de som com Sync Lock também acompanha", () => {
    const s = montar();
    inserir(s, { streamMode: "v", targetAudioTrack: null });
    const c = STATE.activeTimelineCuts;
    assert.deepEqual(doTrack(c, "A1").map((x) => [x.timelineStartFrame, fim(x)]), [[0, 50], [80, 130], [130, 230]],
        "A1 é partida no ponto e a metade da direita anda 30, como a V1");
    // o vídeo e o som que sobraram juntos continuam em sincronia
    const v = doTrack(c, "V1"), a = doTrack(c, "A1");
    assert.equal(v.filter((x) => x.video_id !== "vid_novo").length, a.length);
});

caso("pares vinculados partidos no ponto mantêm o vínculo entre as duas metades", () => {
    const s = montar();
    inserir(s);
    const c = STATE.activeTimelineCuts;
    const direitaV = doTrack(c, "V1").find((x) => x.timelineStartFrame === 80);
    const direitaA = doTrack(c, "A1").find((x) => x.timelineStartFrame === 80 && x.video_id !== "vid_novo" || (x.timelineStartFrame === 80));
    assert.ok(direitaV && direitaA);
    assert.ok(direitaV.link_id && direitaV.link_id === direitaA.link_id, "metades da direita compartilham um vínculo novo");
    assert.notEqual(direitaV.link_id, "L1");
    assert.equal((direitaV.timelineStartFrame - direitaV.inFrame), (direitaA.timelineStartFrame - direitaA.inFrame), "sincronia mantida");
});

caso("um Ctrl+Z desfaz a inserção inteira, em todas as pistas", () => {
    const s = montar();
    const antes = foto(STATE.activeTimelineCuts);
    inserir(s);
    assert.notEqual(foto(STATE.activeTimelineCuts), antes);
    s.history.undo();
    assert.equal(foto(STATE.activeTimelineCuts), antes);
});

caso("sobrescrever (.) não muda: só mexe nas pistas de destino", () => {
    const s = montar();
    inserir(s, {}, false);
    const c = STATE.activeTimelineCuts;
    assert.deepEqual(doTrack(c, "V2").map((x) => [x.id, x.timelineStartFrame, fim(x)]), [["b0", 30, 90], ["b1", 120, 180]]);
    assert.deepEqual(doTrack(c, "T1").map((x) => [x.id, x.timelineStartFrame]), [["t1", 150]]);
    assert.deepEqual(doTrack(c, "A2").map((x) => [x.id, x.timelineStartFrame, fim(x)]), [["m", 0, 200]]);
    // em V1 o plano novo cobre 50-80 e o resto fica onde estava
    assert.equal(doTrack(c, "V1").find((x) => x.video_id === "vid_novo").timelineStartFrame, 50);
    assert.equal(fim(doTrack(c, "V1").at(-1)), 200);
});

caso("quadro congelado em ripple empurra as outras pistas com Sync Lock", () => {
    const s = montar();
    const f = s.createFreezeFrameCut("p1", 50, 30 / 24, "ripple");
    assert.ok(f, "criou o quadro congelado");
    const c = STATE.activeTimelineCuts;
    semSobreposicao(c);
    assert.deepEqual(doTrack(c, "T1").map((x) => x.timelineStartFrame), [180]);
    assert.deepEqual(doTrack(c, "V2").map((x) => x.timelineStartFrame), [30, 80, 150]);
});

caso("quadro congelado em overwrite não empurra ninguém", () => {
    const s = montar();
    s.createFreezeFrameCut("p1", 50, 30 / 24, "overwrite");
    const c = STATE.activeTimelineCuts;
    assert.deepEqual(doTrack(c, "T1").map((x) => x.timelineStartFrame), [150]);
    assert.deepEqual(doTrack(c, "V2").map((x) => [x.id, x.timelineStartFrame]), [["b0", 30], ["b1", 120]]);
});

caso("transições, efeitos, camadas de ajuste e título saem intactos do deslocamento", () => {
    const s = montar();
    const alvo = porId(STATE.activeTimelineCuts, "b1");
    alvo.effects = [{ type: "crossfade", side: "in", transitionId: "tr_9", duration: 12 }];
    const ajuste = mk("aj", "V2", 190, 40, { kind: "adjustment", effects: [{ type: "color", brightness: 0.1 }] });
    STATE.activeTimelineCuts.push(ajuste);
    const t1 = porId(STATE.activeTimelineCuts, "t1");
    t1.text = "Título"; t1.kind = "title";
    inserir(s);
    const c = STATE.activeTimelineCuts;
    assert.deepEqual(porId(c, "b1").effects, [{ type: "crossfade", side: "in", transitionId: "tr_9", duration: 12 }]);
    assert.equal(porId(c, "b1").timelineStartFrame, 150);
    assert.equal(porId(c, "aj").kind, "adjustment");
    assert.equal(porId(c, "aj").timelineStartFrame, 220);
    assert.deepEqual(porId(c, "aj").effects, [{ type: "color", brightness: 0.1 }]);
    assert.equal(porId(c, "t1").text, "Título");
    assert.equal(porId(c, "t1").timelineStartFrame, 180);
});

// ── Ctrl + soltar da galeria (insertClipWithRipple): a mesma regra da vírgula ──
const soltar = (s, quadro = 50, pista = "V1") => s.insertClipWithRipple({ video_id: "vid_novo", type: "video", inFrame: 0, outFrame: 30 }, quadro, pista);

caso("Ctrl+soltar: plano que atravessa o ponto, na pista de destino e nas outras, é partido (nada sobrepõe)", () => {
    const s = montar();
    soltar(s);
    const c = STATE.activeTimelineCuts;
    semSobreposicao(c);
    assert.deepEqual(doTrack(c, "V2").map((x) => [x.timelineStartFrame, fim(x)]), [[30, 50], [80, 120], [150, 210]]);
    assert.deepEqual(doTrack(c, "A2").map((x) => [x.timelineStartFrame, fim(x)]), [[0, 50], [80, 230]]);
    const v1 = doTrack(c, "V1");
    assert.equal(v1.filter((x) => x.video_id === "vid_novo").length, 1);
    assert.equal(fim(v1.at(-1)), 230);
    assert.deepEqual(doTrack(c, "T1").map((x) => x.timelineStartFrame), [180]);
});

caso("Ctrl+soltar: Sync Lock desligado e pista travada ficam parados; a pista de destino sempre anda", () => {
    const s = montar({ syncV2: false, lockA2: true });
    soltar(s);
    const c = STATE.activeTimelineCuts;
    assert.deepEqual(doTrack(c, "V2").map((x) => [x.id, x.timelineStartFrame]), [["b0", 30], ["b1", 120]]);
    assert.deepEqual(doTrack(c, "A2").map((x) => [x.id, x.timelineStartFrame, fim(x)]), [["m", 0, 200]]);
    semSobreposicao(c);
    // destino com Sync Lock desligado: continua sendo empurrado (é a pista editada)
    const s2 = montar({ syncA1: false });
    soltar(s2);
    semSobreposicao(STATE.activeTimelineCuts);
    assert.equal(fim(doTrack(STATE.activeTimelineCuts, "A1").at(-1)), 230);
});

caso("Ctrl+soltar: um Ctrl+Z desfaz tudo", () => {
    const s = montar();
    const antes = foto(STATE.activeTimelineCuts);
    soltar(s);
    s.history.undo();
    assert.equal(foto(STATE.activeTimelineCuts), antes);
});

if (falhas > 0) { console.log(`\n✘ ${falhas} falha(s).`); process.exit(1); }
console.log("\n🎉 INSERÇÃO COM SYNC LOCK: TUDO PASSOU.");
