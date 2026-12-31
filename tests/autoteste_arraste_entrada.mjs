// ======================================================================
// Autoteste: arrastar mídia e falas para a timeline (como o trecho entra conforme o lugar)
// Execução: node tests/autoteste_arraste_entrada.mjs
// ======================================================================
import assert from "node:assert/strict";
import { decidirEntrada, rotuloEntrada, midiaDeFala } from "../src/ui/js/arrasteTimeline.js";

globalThis.window = globalThis;
globalThis.addEventListener = globalThis.removeEventListener = () => {};
globalThis.requestAnimationFrame = () => 0;
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document = {
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {},
    createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} }),
    body: { appendChild() {} }, documentElement: {}
};
globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });
window.showToast = () => {};

const pistas = ["V3", "V2", "V1", "A1", "A2"].map(id => ({ id, kind: id[0] === "V" ? "video" : "audio" }));
const corte = (id, track, ini, dur, extra = {}) => ({ id, type: "video", video_id: 1, track, timelineStartFrame: ini, inFrame: 0, outFrame: dur, in: 0, out: dur / 24, ...extra });
// V1/A1: [100–300) [300–500)      zoom 1: 1 quadro = 1 px
const cortes = [
    corte("a", "V1", 100, 200), corte("aa", "A1", 100, 200),
    corte("b", "V1", 300, 200), corte("ba", "A1", 300, 200)
];
const decidir = (p) => decidirEntrada({ duracao: 50, pista: "V1", pistaSom: "A1", cortes, pistas, zoom: 1, ...p });
const confere = (nome, p, esperado) => {
    const e = decidir(p);
    for (const [k, v] of Object.entries(esperado)) assert.equal(e[k], v, `${nome}: ${k}`);
    return e;
};

// 1. O lugar decide o jeito
confere("começo do clipe", { quadro: 105 }, { modo: "empurrar", quadro: 100 });
confere("emenda, pela esquerda", { quadro: 292 }, { modo: "empurrar", quadro: 300 });
confere("meio do clipe", { quadro: 200 }, { modo: "sobrescrever", quadro: 200, pistaVideo: "V1", pistaAudio: "A1" });
confere("parte de cima", { quadro: 200, yRel: 0.1 }, { modo: "encaixar", porCima: true, pistaVideo: "V2", pistaAudio: "A2" });
confere("depois do último, perto", { quadro: 515 }, { modo: "encaixar", quadro: 500, cola: true });
confere("depois do último, longe", { quadro: 700 }, { modo: "encaixar", quadro: 700, cola: false });
confere("vão que comporta", { quadro: 60 }, { modo: "encaixar", quadro: 50 });
confere("vão curto demais", { quadro: 60, duracao: 150 }, { modo: "empurrar", quadro: 100 });
confere("clipe curto ainda tem meio", { quadro: 110, cortes: [corte("c", "V1", 100, 20)] }, { modo: "sobrescrever" });

// 2. Nada cai em cima de outra coisa: procura pista livre e, sem nenhuma, pede uma nova
{
    const cheio = [...cortes, corte("v2", "V2", 0, 900), corte("v3", "V3", 0, 900), corte("a2", "A2", 0, 900)];
    const e = confere("sem pista livre", { quadro: 200, yRel: 0.1, cortes: cheio }, { novaVideo: true, pistaVideo: null, novaAudio: true });
    assert.equal(rotuloEntrada(e), "Por cima: pista nova");
    confere("som ocupado, imagem livre", { quadro: 700, cortes: [...cortes, corte("m", "A1", 600, 400)] }, { pistaVideo: "V1", pistaAudio: "A2" });
    const travada = pistas.map(t => t.id === "V2" ? { ...t, locked: true } : t);
    confere("pista travada é pulada", { quadro: 200, yRel: 0.1, pistas: travada }, { pistaVideo: "V3" });
}

// 3. Só o som, foto sem som e teclas
confere("sobre pista de áudio", { quadro: 700, pista: "A2", soSom: true }, { soSom: true, pistaVideo: null, pistaAudio: "A2" });
confere("foto não ocupa áudio", { quadro: 700, temSom: false }, { pistaAudio: null });
confere("Ctrl empurra em qualquer lugar", { quadro: 200, forcado: "empurrar" }, { modo: "empurrar", quadro: 200 });
confere("Shift sobrescreve até na emenda", { quadro: 300, forcado: "sobrescrever" }, { modo: "sobrescrever", quadro: 300 });

{
    const cruzado = [corte("a", "V1", 100, 200, { link_id: "l" }), corte("aa", "A3", 100, 200, { link_id: "l" })];
    assert.deepEqual(decidir({ quadro: 200, cortes: cruzado }).somCoberto, ["A3"], "o som do plano coberto sai junto");
    assert.deepEqual(decidir({ quadro: 200, cortes: cruzado, temSom: false }).somCoberto, [], "foto por cima da fala mantém a fala");
}

// 4. A fresta aberta não foge do cursor
{
    const anterior = decidir({ quadro: 300 });
    confere("dentro da fresta", { quadro: 340, anterior }, { modo: "empurrar", quadro: 300 });
    confere("passou da fresta", { quadro: 380, anterior }, { modo: "sobrescrever" });
    confere("outra pista não herda a fresta", { quadro: 340, anterior, pista: "V2" }, { modo: "encaixar" });
}

// 5. Soltar de verdade: um único Ctrl+Z desfaz tudo, inclusive o que foi coberto e a pista criada
{
    const { STATE } = await import("../src/ui/js/state.js");
    const { TIMELINE_STATE, TIMELINE_HISTORY } = await import("../src/ui/js/timelineState.js");
    const { CapiauTimelineInteraction } = await import("../src/ui/js/timelineInteraction.js");
    STATE._allVideos = [{ id: 1, duration: 60 }, { id: 9, duration: 60 }];
    TIMELINE_STATE.fps = 24;
    TIMELINE_STATE.zoom = 1;
    const canvas = { style: {}, ownerDocument: Object.assign(document, { defaultView: globalThis }), addEventListener() {}, removeEventListener() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) };
    const lane = { top: 0, height: 100 };
    const it = new CapiauTimelineInteraction({ canvas, rulerHeight: 0, requestRedraw() {}, getLane: () => lane, getTrackLanes: () => [] });

    const fala = midiaDeFala({ videoId: 9, inicio: 10, fim: 12, texto: "oi", falante: "Ana" });
    const soltar = (quadro, pista, y = 50, extra = {}) => {
        STATE.activeTimelineCuts = structuredClone(cortes.map(c => ({ ...c, link_id: c.timelineStartFrame === 100 ? "l1" : "l2" })));
        TIMELINE_HISTORY.undoStack.length = 0;
        const antes = JSON.stringify(STATE.activeTimelineCuts.map(c => [c.id, c.track, c.timelineStartFrame, c.outFrame - c.inFrame]).sort());
        const nPistas = TIMELINE_STATE.tracks.length;
        it.getCoordinates = () => ({ x: 0, y, frame: quadro, track: pista });
        STATE.activeDragMedia = extra.midia || fala;
        const ev = { preventDefault() {}, clientX: 0, clientY: 0, ...extra.teclas, dataTransfer: { types: [], getData: () => "" } };
        it.boundDragOver(ev);
        it.onDrop(ev);
        const novos = STATE.activeTimelineCuts.filter(c => c.video_id === 9);
        const depois = STATE.activeTimelineCuts.slice();
        for (const t of TIMELINE_STATE.tracks) {
            const l = depois.filter(c => c.track === t.id).sort((a, b) => a.timelineStartFrame - b.timelineStartFrame);
            l.forEach((c, i) => i && assert.ok(l[i - 1].timelineStartFrame + l[i - 1].outFrame - l[i - 1].inFrame <= c.timelineStartFrame, `sobreposição em ${t.id} (${quadro})`));
        }
        assert.equal(TIMELINE_HISTORY.undoStack.length, 1, `um passo só (${quadro}, ${pista})`);
        TIMELINE_HISTORY.undo();
        assert.equal(JSON.stringify(STATE.activeTimelineCuts.map(c => [c.id, c.track, c.timelineStartFrame, c.outFrame - c.inFrame]).sort()), antes, "Ctrl+Z devolve tudo");
        assert.equal(TIMELINE_STATE.tracks.length, nPistas, "Ctrl+Z tira a pista criada");
        return { novos, depois };
    };
    const resumo = (l) => l.map(c => `${c.track}@${c.timelineStartFrame}`).sort().join(" ");

    let r = soltar(300, "V1");
    assert.equal(resumo(r.novos), "A1@300 V1@300");
    assert.equal(r.depois.find(c => c.id === "b").timelineStartFrame, 348, "a emenda abriu 2 s");
    assert.equal(r.novos[0].speaker_id, "Ana");

    r = soltar(180, "V1");
    assert.equal(resumo(r.novos), "A1@180 V1@180");
    const direita = r.depois.filter(c => c.video_id === 1 && c.timelineStartFrame === 228);
    assert.equal(direita.length, 2, "imagem e som cobertos são partidos juntos");
    assert.equal(direita[0].link_id, direita[1].link_id, "e continuam vinculados");

    r = soltar(180, "V1", 5);
    assert.notEqual(r.novos.find(c => c.track[0] === "V").track, "V1", "por cima vai para outra pista");
    r = soltar(700, "A1");
    assert.equal(resumo(r.novos), "A1@700", "sobre o áudio entra só o som");
    r = soltar(700, "V1", 50, { midia: { type: "video", id: 9, title: "clipe", inTime: 1, outTime: 3, effectiveDuration: 2 } });
    assert.equal(resumo(r.novos), "A1@700 V1@700", "clipe da biblioteca segue a mesma regra");
    r = soltar(180, "V1", 50, { teclas: { ctrlKey: true } });
    assert.equal(r.depois.filter(c => c.video_id === 1 && c.track === "V1").length, 3, "Ctrl no meio corta e empurra");
}

console.log("✅ autoteste_arraste_entrada: tudo certo");
