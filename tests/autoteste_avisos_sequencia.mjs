// Autoteste da lista "Para conferir" do Índice (src/ui/js/avisosSequencia.js): cada problema entra, some quando é
// resolvido, acompanha Ctrl+Z e refazer, sobrevive a salvar e reabrir, e o visto vale só para o tamanho visto.
//
// Executa em Node.js: node tests/autoteste_avisos_sequencia.mjs
import assert from "node:assert/strict";

globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.localStorage = { _d: {}, getItem(k) { return this._d[k] || null; }, setItem(k, v) { this._d[k] = String(v); }, removeItem(k) { delete this._d[k]; } };
globalThis.document = {
    defaultView: globalThis, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {}, createElement: () => ({ style: {}, getContext: () => null }), body: { appendChild() {} }
};

const { STATE } = await import("../src/ui/js/state.js");
const { TIMELINE_STATE, TIMELINE_HISTORY, TimelineSequenceState } = await import("../src/ui/js/timelineState.js");
const { CapiauTimelineInteraction } = await import("../src/ui/js/timelineInteraction.js");
const { listarAvisos, contarAvisosPendentes, marcarAvisoVisto, textoQuando, MAX_AVISOS } = await import("../src/ui/js/avisosSequencia.js");
const { buildAvisoRows, exportSequenceIndexToCSV, filterSequenceIndexRows, jumpToSequenceIndexRow } = await import("../src/ui/js/sequenceIndex.js");
const { executeWebMCPTool } = await import("../src/ui/js/webmcp.js");

console.log("=== LISTA \"PARA CONFERIR\" ===");
const T = TIMELINE_STATE;
const fps = 24;
let falhas = 0;
async function caso(nome, fn) {
    try { await fn(); console.log(`  ✔ ${nome}`); }
    catch (e) { falhas++; console.log(`  ✘ ${nome}\n      ${String(e.stack || e).split("\n").slice(0, 10).join("\n      ")}`); }
}
const porId = (id) => STATE.activeTimelineCuts.find(c => c.id === id);
const mk = (id, track, start, ini, fim, extra = {}) => ({
    id, name: id, track, type: track.startsWith("A") ? "audio" : "video", video_id: 1, mediaDurationFrames: 2000,
    timelineStartFrame: start, timeline_start: start / fps, inFrame: ini, outFrame: fim, in: ini / fps, out: fim / fps, link_id: null, ...extra
});
function montar(cortes) {
    T.fps = fps;
    T.setTracks([
        { id: "V2", name: "B-Roll", kind: "video", syncLocked: true }, { id: "V1", name: "Falas", kind: "video", syncLocked: true },
        { id: "A1", name: "Som", kind: "audio", syncLocked: true }, { id: "A2", name: "Música", kind: "audio", syncLocked: true }
    ]);
    T.transitions = [];
    T.avisos = [];
    T.avisosVistos = {};
    T.selectedGap = null;
    T.selectedTrack = "V1";
    T.clearClipSelection();
    STATE.activeTimelineCuts = cortes;
    TIMELINE_HISTORY.clear();
}
/** P (0-72) | Q (72-216) com som vinculado; em A2, um som passa por baixo do corte e outro encosta nele. */
const comParede = () => montar([
    mk("P", "V1", 0, 100, 172, { link_id: "lp" }), mk("aP", "A1", 0, 100, 172, { link_id: "lp" }),
    mk("Q", "V1", 72, 300, 444, { link_id: "lq" }), mk("aQ", "A1", 72, 300, 444, { link_id: "lq" }),
    mk("S1", "A2", 0, 0, 96), mk("S2", "A2", 96, 200, 344)
]);
/** P apagado com ripple e a pista A2 segurando. */
const vao = () => { comParede(); assert.ok(T.rippleDeleteClip("P")); return listarAvisos(T); };

await caso("vão: entra uma vez só (imagem e som são o mesmo vão), diz quem segurou e aponta a parede", () => {
    const itens = vao();
    assert.equal(itens.length, 1);
    const [i] = itens;
    assert.deepEqual([i.tipo, i.origem, i.pista, i.inicio, i.fim, i.quadros], ["vao_segurado", "acontecimento", "V1", 0, 72, 72]);
    assert.deepEqual(i.seguraram, ["A2"]);
    assert.match(i.frase, /apagar com ripple\. A pista A2 segurou as outras/);
    assert.deepEqual(i.trechos.filter(t => !t.parede).map(t => t.pista), ["V1", "A1"]);
    assert.deepEqual(i.trechos.filter(t => t.parede).map(t => [t.pista, t.de, t.ate, t.rotulo]), [["A2", 0, 96, "este som segurou"]]);
});

await caso("vão: Ctrl+Z tira da lista, refazer traz de volta", () => {
    vao();
    assert.ok(TIMELINE_HISTORY.undo());
    assert.equal(listarAvisos(T).length, 0);
    assert.equal(T.avisos.length, 0);
    assert.ok(TIMELINE_HISTORY.redo());
    assert.equal(listarAvisos(T).length, 1);
});

await caso("vão: fechar o espaço tira da lista; o tamanho mostrado é o de agora", () => {
    vao();
    TIMELINE_HISTORY.record(() => { ["Q", "aQ"].forEach(id => { porId(id).timelineStartFrame = 30; }); STATE.activeTimelineCuts = [...STATE.activeTimelineCuts]; });
    assert.equal(listarAvisos(T)[0].quadros, 30);
    TIMELINE_HISTORY.record(() => { ["Q", "aQ"].forEach(id => { porId(id).timelineStartFrame = 0; }); STATE.activeTimelineCuts = [...STATE.activeTimelineCuts]; });
    assert.equal(listarAvisos(T).length, 0);
});

await caso("vão: o espaço que já existia antes do plano apagado fica de fora", () => {
    montar([mk("O", "V1", 0, 0, 40), mk("P", "V1", 200, 100, 172, { link_id: "lp" }), mk("aP", "A1", 200, 100, 172, { link_id: "lp" }),
        mk("Q", "V1", 272, 300, 444, { link_id: "lq" }), mk("aQ", "A1", 272, 300, 444, { link_id: "lq" }),
        mk("S1", "A2", 190, 0, 96), mk("S2", "A2", 286, 200, 344)]);
    T.rippleDeleteClip("P");
    const [i] = listarAvisos(T);
    assert.deepEqual([i.inicio, i.fim, i.quadros], [200, 272, 72]);
    assert.deepEqual(i.trechos.filter(t => !t.parede).map(t => [t.pista, t.de, t.ate]), [["V1", 200, 272], ["A1", 200, 272]]);
    TIMELINE_HISTORY.record(() => { ["Q", "aQ"].forEach(id => { porId(id).timelineStartFrame = 200; }); STATE.activeTimelineCuts = [...STATE.activeTimelineCuts]; });
    assert.equal(listarAvisos(T).length, 0, "fechado o vão da edição, o espaço antigo não é problema");
});

await caso("vão que a pessoa deixou de propósito (Lift, ou plano afastado) não entra", () => {
    comParede();
    T.liftDeleteClip("P");
    assert.equal(listarAvisos(T).length, 0);
});

await caso("ripple que fecha tudo não entra; e uma edição seguinte não repete o relatório antigo", () => {
    montar([mk("P", "V1", 0, 100, 172), mk("Q", "V1", 72, 300, 444)]);
    T.rippleDeleteClip("P");
    assert.equal(listarAvisos(T).length, 0);
    vao();
    T.avisos = [];
    T.addMarker({ frame: 5 });
    assert.equal(T.avisos.length, 0);
});

await caso("fechar um vão clicado que não anda: entra na lista sem criar passo de Ctrl+Z", () => {
    comParede();
    T.liftDeleteClip("P");
    const passos = TIMELINE_HISTORY.undoStack.length;
    const r = T.rippleDeleteGap("V1", 0, 72);
    assert.equal(r.blocked, true);
    assert.equal(listarAvisos(T).length, 1);
    assert.match(listarAvisos(T)[0].frase, /não conseguiu fechar/);
    assert.equal(TIMELINE_HISTORY.undoStack.length, passos);
});

await caso("extrair In–Out: o vão que sobrou entra; o espaço antigo de outra pista, não", () => {
    // A2 sem Sync Lock: o som vinculado (aQ) só anda até encostar no som solto (S)
    montar([mk("P", "V1", 0, 100, 280), mk("Q", "V1", 180, 300, 444, { link_id: "lq" }), mk("X", "V2", 200, 0, 48),
        mk("S", "A2", 130, 0, 50), mk("aQ", "A2", 180, 300, 444, { link_id: "lq" })]);
    T.setTracks(T.tracks.map(t => (t.id === "A2" ? { ...t, syncLocked: false } : t)));
    T.extractRange(100, 120);
    const itens = listarAvisos(T);
    assert.deepEqual(itens.map(i => [i.pista, i.inicio, i.fim, i.seguraram]), [["V1", 100, 120, ["A2"]]]);
    assert.match(itens[0].frase, /extrair o trecho/);
});

await caso("vários vãos num R só: um item para cada", () => {
    montar([mk("a", "V1", 0, 0, 48), mk("b", "V1", 48, 0, 48), mk("c", "V1", 96, 0, 48), mk("d", "V1", 144, 0, 48), mk("e", "V1", 192, 0, 48),
        mk("S1", "A2", 0, 0, 100), mk("S2", "A2", 100, 0, 100), mk("S3", "A2", 200, 0, 100)]);
    T.selectClips(["b", "d"]);
    T.rippleDeleteSelectedClips();
    const itens = listarAvisos(T);
    assert.equal(itens.length, 2, JSON.stringify(itens.map(i => [i.inicio, i.fim])));
    itens.forEach(i => assert.deepEqual(i.seguraram, ["A2"]));
});

await caso("Ctrl + arrastar a borda, com muitos movimentos: um item no máximo, e nenhum se terminar sem vão", () => {
    const inter = new CapiauTimelineInteraction({ rulerHeight: 30, requestRedraw: () => {} }, null);
    const arrasta = (deltas) => {
        comParede();
        TIMELINE_HISTORY.begin();
        Object.assign(inter, {
            dragState: "trim-right", draggedClipId: "P", dragPartnerClipId: "aP", dragTrimLinked: true,
            dragStartClipFrame: 0, dragStartInFrame: 100, dragStartOutFrame: 172, dragStartKeyframes: null,
            dragPartnerStartClipFrame: 0, dragPartnerStartInFrame: 100, dragPartnerStartOutFrame: 172, dragPartnerStartKeyframes: null
        });
        inter.capturarBaseDoTrim();
        deltas.forEach(d => inter.trimClipRight("P", d, true, true));
        TIMELINE_HISTORY.commit();
        inter.dragState = null; inter.dragTrimBaseline = null;
        return listarAvisos(T);
    };
    const itens = arrasta([-5, -12, -30, -24]);
    assert.equal(itens.length, 1);
    assert.equal(itens[0].quadros, 24, "vale onde o mouse foi solto");
    assert.match(itens[0].frase, /arrastar a borda/);
    assert.equal(arrasta([-5, -30, 0]).length, 0);
});

/** A (0-90) | B (90-180), com sobra de mídia; fusão de 15+15. */
function fusao(extraB = {}) {
    montar([mk("A", "V1", 0, 100, 190), mk("B", "V1", 90, 100, 190, extraB)]);
    return T.addVideoTransition({ clipAId: "A", clipBId: "B", trackId: "V1", duration_s: 30 / fps }).transition;
}
const base = () => ({ leftStart: 0, leftIn: 100, leftOut: 190, rightStart: 90, rightIn: 100, rightOut: 190 });

await caso("imagem parada: calculada na hora, com o trecho certo, e some quando a fusão ganha sobra", () => {
    const tr = fusao({ inFrame: 0, outFrame: 90, in: 0, out: 90 / fps });
    const [i] = listarAvisos(T);
    assert.deepEqual([i.tipo, i.origem, i.quadros], ["imagem_parada", "calculado", tr.halfAFrames]);
    assert.deepEqual([i.inicio, i.fim], [90 - tr.halfAFrames, 90]);
    assert.match(i.frase, /“B” fica parado por 15 quadros no começo da fusão\. O arquivo não tem imagem antes desse ponto\./);
    assert.equal(T.avisos.length, 0, "calculado não é guardado");
    porId("B").inFrame = 5; porId("B").outFrame = 95;
    const [j] = listarAvisos(T);
    assert.deepEqual([j.quadros, j.inicio, j.fim], [10, 75, 85]);
    porId("B").inFrame = 100; porId("B").outFrame = 190;
    assert.equal(listarAvisos(T).length, 0);
});

await caso("imagem parada no fim: o trecho é o final da fusão; plano desativado não conta", () => {
    montar([mk("A", "V1", 0, 1905, 1995), mk("B", "V1", 90, 100, 190)]);
    T.addVideoTransition({ clipAId: "A", clipBId: "B", trackId: "V1", duration_s: 30 / fps });
    const [i] = listarAvisos(T);
    assert.deepEqual([i.quadros, i.inicio, i.fim], [10, 95, 105]);
    assert.match(i.frase, /“A” fica parado por 10 quadros no fim da fusão.*depois desse ponto/);
    porId("A").disabled = true;
    assert.equal(listarAvisos(T).length, 0);
});

await caso("fusão encurtada: um item por arraste, conta desde o tamanho original e some se a fusão muda", () => {
    const tr = fusao();
    TIMELINE_HISTORY.begin();
    const b = base();
    [10, 60, 85, 80].forEach(d => T.rollingEdit("A", "B", d, true, b));
    TIMELINE_HISTORY.commit();
    let itens = listarAvisos(T);
    assert.equal(itens.length, 1);
    const agora = tr.halfAFrames + tr.halfBFrames;
    assert.ok(agora < 30);
    assert.match(itens[0].frase, new RegExp(`De 30 para ${agora} quadros, quando a emenda foi arrastada\\. “B” ficou curto`));
    // segundo arraste, no plano já curto: continua contando desde 30
    T.rollingEdit("A", "B", 2, true, { leftStart: 0, leftIn: 100, leftOut: 270, rightStart: 170, rightIn: 180, rightOut: 190 });
    itens = listarAvisos(T);
    assert.equal(itens.length, 1);
    assert.match(itens[0].frase, /^De 30 para/);
    assert.ok(TIMELINE_HISTORY.undo() && TIMELINE_HISTORY.undo());
    assert.equal(listarAvisos(T).length, 0);
    TIMELINE_HISTORY.redo();
    assert.equal(listarAvisos(T).length, 1);
    T.removeTransition(tr.id);
    assert.equal(listarAvisos(T).length, 0);
});

await caso("rolling que vai longe e volta, ou é cancelado com Esc, não deixa item", () => {
    fusao();
    let b = base();
    TIMELINE_HISTORY.begin();
    [85, 10].forEach(d => T.rollingEdit("A", "B", d, true, b));
    TIMELINE_HISTORY.commit();
    assert.equal(listarAvisos(T).length, 0);
    fusao(); b = base();
    TIMELINE_HISTORY.begin();
    T.rollingEdit("A", "B", 85, true, b);
    T.restaurarFusoesDoRolling(b);
    TIMELINE_HISTORY.pending = null;
    T.addMarker({ frame: 1 });
    assert.equal(T.avisos.length, 0);
});

await caso("visto: sai da contagem, não suja a sequência nem entra no Ctrl+Z, e cai se o problema muda", () => {
    const [i] = vao();
    T.markSaved(undefined, { silent: true });
    const passos = TIMELINE_HISTORY.undoStack.length;
    const eventos = [];
    STATE.on("timelineAvisosChanged", (id) => eventos.push(id));
    assert.equal(marcarAvisoVisto(T, i.chave), true);
    assert.equal(contarAvisosPendentes(T), 0);
    assert.equal(listarAvisos(T)[0].visto, true);
    assert.equal(T.isDirty, false);
    assert.equal(TIMELINE_HISTORY.undoStack.length, passos);
    assert.equal(eventos.length, 1);
    porId("Q").timelineStartFrame += 5;
    assert.equal(contarAvisosPendentes(T), 1, "o vão mudou de tamanho");
    porId("Q").timelineStartFrame -= 5;
    marcarAvisoVisto(T, i.chave, false);
    assert.equal(contarAvisosPendentes(T), 1);
    assert.equal(marcarAvisoVisto(T, "vao:nao-existe"), false);
});

await caso("salvar e reabrir (estado da aba) e rascunho local guardam os itens e os vistos", () => {
    const [i] = vao();
    marcarAvisoVisto(T, i.chave);
    const ui = JSON.stringify(T.buildUiStatePayload());
    const cortes = JSON.parse(JSON.stringify(STATE.activeTimelineCuts));
    const nova = new TimelineSequenceState({ id: "reaberta", fps, isolated: true, headless: true });
    nova.setTracks(T.tracks);
    nova.applyUiStatePayload(ui);
    nova.setCuts(cortes, { silent: true });
    assert.deepEqual(listarAvisos(nova).map(x => [x.chave, x.visto, x.quadros]), [[i.chave, true, 72]]);
    const outra = new TimelineSequenceState({ id: "rascunho", fps, isolated: true, headless: true });
    outra.loadSnapshot(JSON.parse(JSON.stringify(T.toSnapshot())), { silent: true });
    assert.deepEqual(listarAvisos(outra).map(x => [x.chave, x.visto]), [[i.chave, true]]);
    const antiga = new TimelineSequenceState({ id: "antiga", fps, isolated: true, headless: true });
    antiga.applyUiStatePayload("{\"markers\":[]}");
    assert.deepEqual(listarAvisos(antiga), []);
});

await caso(`guarda no máximo ${MAX_AVISOS} e descarta os já resolvidos`, () => {
    comParede();
    T.avisos = Array.from({ length: 500 }, (_, n) => ({ id: `vao:x${n}`, tipo: "vao_segurado", proximos: [{ clipId: n < 250 ? "sumiu" : "S1", folga: 0 }] }));
    porId("S1").timelineStartFrame = 10; // espaço vazio antes do S1: esses ainda valem
    porId("S2").timelineStartFrame = 106;
    T.rippleDeleteClip("P");
    assert.equal(T.avisos.length, MAX_AVISOS);
    assert.ok(T.avisos.every(a => a.proximos[0].clipId !== "sumiu"));
    assert.equal(T.avisos.at(-1).acao, "apagar");
});

await caso("linhas do Índice: busca, pista, CSV e clique que leva a agulha e marca o trecho", () => {
    vao();
    const linhas = buildAvisoRows(T);
    assert.equal(filterSequenceIndexRows(linhas, { query: "segurou" }).length, 1);
    assert.equal(filterSequenceIndexRows(linhas, { trackFilter: "V2" }).length, 0);
    assert.match(exportSequenceIndexToCSV(linhas), /Para conferir.*Vão de 72 quadros/);
    T.setPlayheadFrame(150);
    const chamadas = [];
    const renderer = { mostrarPistas: (p) => chamadas.push(["pistas", ...p]), marcarTrechos: (t) => chamadas.push(["marca", t.length]), requestRedraw() {} };
    jumpToSequenceIndexRow(linhas[0], T, { renderer, interaction: { ensureFrameVisible: (f) => chamadas.push(["quadro", f]) } });
    assert.equal(T.playheadFrame, 0);
    assert.deepEqual(chamadas, [["quadro", 72], ["quadro", 0], ["pistas", "V1", "A1", "A2"], ["marca", 3]]);
});

await caso("WebMCP: devolve os pendentes, e os vistos só quando pedidos; não marca nada", async () => {
    const [i] = vao();
    let r = (await executeWebMCPTool("get_sequence_index_alerts", {})).structuredContent;
    assert.deepEqual([r.pendentes, r.vistos, r.itens.length, r.itens[0].tc, r.itens[0].pistas_que_seguraram], [1, 0, 1, "00:00:00:00", ["A2"]]);
    assert.equal(contarAvisosPendentes(T), 1);
    marcarAvisoVisto(T, i.chave);
    r = (await executeWebMCPTool("get_sequence_index_alerts", {})).structuredContent;
    assert.deepEqual([r.pendentes, r.vistos, r.itens.length], [0, 1, 0]);
    r = (await executeWebMCPTool("get_sequence_index_alerts", { include_seen: true })).structuredContent;
    assert.equal(r.itens[0].visto, true);
});

await caso("hora do acontecimento em texto curto", () => {
    const agora = new Date(2026, 11, 25, 22, 0);
    assert.equal(textoQuando(new Date(2026, 11, 25, 21, 40).toISOString(), agora), "hoje, 21:40");
    assert.equal(textoQuando(new Date(2026, 11, 24, 23, 5).toISOString(), agora), "ontem, 23:05");
    assert.equal(textoQuando(new Date(2026, 10, 3, 9, 5).toISOString(), agora), "03/11, 09:05");
    assert.equal(textoQuando(null), "");
});

console.log(falhas ? `\n${falhas} caso(s) falharam` : "\nTudo certo.");
process.exit(falhas ? 1 : 0);
