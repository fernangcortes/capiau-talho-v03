// Autoteste do ripple (R, W, Q): invariantes em várias combinações de pistas.
// Cobre os defeitos 3, 4 e 5 de docs/DEFEITOS_DO_TALHO_2026-12-25.md.
//
// Regras que o teste cobra, em toda combinação:
//   1. nenhum plano fica por cima de outro;
//   2. se sobra vão, o relatório (lastRippleReport) diz quanto e qual pista segurou, e o aviso existe;
//      se não sobra vão, não há aviso;
//   3. um Ctrl+Z desfaz a operação inteira;
//   4. planos vinculados (vídeo e som) não perdem a sincronia.
//
// Executa em Node.js: node tests/autoteste_ripple_invariantes.mjs
// Para rodar contra outra cópia do código (por exemplo a de antes do conserto):
//   TALHO_JS=/caminho/src/ui/js node tests/autoteste_ripple_invariantes.mjs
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

console.log("=== INVARIANTES DO RIPPLE (R, W, Q) ===");

let falhas = 0;
let verificados = 0;
const falhasVistas = new Map();
function falha(contexto, msg) {
    falhas++;
    const chave = msg;
    falhasVistas.set(chave, (falhasVistas.get(chave) || 0) + 1);
    if (falhasVistas.get(chave) <= 2) console.log(`  ✘ ${contexto}: ${msg}`);
}

const dur = (c) => c.outFrame - c.inFrame;
const fim = (c) => c.timelineStartFrame + dur(c);
const porId = (cuts, id) => cuts.find((c) => c.id === id);

function mk(id, track, start, duracao, extra = {}) {
    return { id, track, type: "video", video_id: 1, timelineStartFrame: start, timeline_start: start / 30,
        inFrame: 0, outFrame: duracao, in: 0, out: duracao / 30, link_id: null, ...extra };
}

/** Monta o estado de teste. `cfg` liga e desliga as pistas e o material de apoio. */
function cenario(cfg = {}) {
    const s = new CapiauTimelineState();
    s.fps = 30;
    const cuts = [];
    // V1: cinco planos de 90 quadros, encostados (0 a 450)
    for (let i = 0; i < 5; i++) {
        const v = mk(`p${i + 1}`, "V1", i * 90, 90, { link_id: cfg.audioVinculado ? `L${i + 1}` : null });
        cuts.push(v);
        if (cfg.audioVinculado) cuts.push(mk(`a${i + 1}`, "A1", i * 90, 90, { link_id: `L${i + 1}` }));
    }
    if (cfg.musica === "longa") cuts.push(mk("m", "A2", 0, 420));
    if (cfg.musica === "duas") { cuts.push(mk("m1", "A2", 0, 240)); cuts.push(mk("m2", "A2", 240, 180)); }
    if (cfg.v2) { cuts.push(mk("b1", "V2", 100, 60)); cuts.push(mk("b2", "V2", 300, 60)); }
    if (cfg.titulo) cuts.push(mk("t1", "T1", 200, 60));
    STATE.activeTimelineCuts = cuts;
    const trilha = (id) => s.tracks.find((t) => t.id === id);
    if (cfg.syncA2 === false) trilha("A2").syncLocked = false;
    if (cfg.syncV2 === false) trilha("V2").syncLocked = false;
    if (cfg.syncV1 === false) trilha("V1").syncLocked = false;
    if (cfg.lockA2) trilha("A2").locked = true;
    if (cfg.lockV2) trilha("V2").locked = true;
    s.selectedClipIds = new Set();
    s.selectedClipId = null;
    s.selectedTrack = cfg.pistaAtiva === undefined ? null : cfg.pistaAtiva;
    return s;
}

function escolher(s, ids) {
    s.selectedClipIds = new Set(ids);
    s.selectedClipId = ids[0] || null;
}

const foto = (cuts) => JSON.stringify([...cuts].sort((a, b) => a.id.localeCompare(b.id))
    .map((c) => [c.id, c.track, c.timelineStartFrame, c.inFrame, c.outFrame, c.link_id]));

function semSobreposicao(cuts) {
    const porPista = {};
    cuts.forEach((c) => (porPista[c.track] = porPista[c.track] || []).push(c));
    for (const [pista, lista] of Object.entries(porPista)) {
        lista.sort((a, b) => a.timelineStartFrame - b.timelineStartFrame);
        for (let i = 1; i < lista.length; i++) {
            if (fim(lista[i - 1]) > lista[i].timelineStartFrame) {
                return `sobreposição em ${pista}: ${lista[i - 1].id} (${lista[i - 1].timelineStartFrame}-${fim(lista[i - 1])}) × ${lista[i].id} (${lista[i].timelineStartFrame}-${fim(lista[i].timelineStartFrame === undefined ? lista[i] : lista[i])})`;
            }
        }
    }
    return null;
}

/**
 * Oráculo de vão novo. Para cada pista e cada par de planos vizinhos que sobreviveram (ant, X):
 *   vão pretendido = vão original entre eles menos o que foi apagado no meio (o que já era vão continua sendo);
 *   se depois da operação o vão é maior que o pretendido, sobrou vão.
 * O que vem depois do último plano da pista não é vão.
 * Pista com Sync Lock desligado fica fixa no tempo por desenho: não entra na conta,
 * a não ser que seja a pista editada (a que perdeu ou teve plano aparado): essa sempre participa.
 */
function vaosQueSobraram(antes, depois, apagados, s) {
    const sobras = [];
    const pistas = new Set(antes.map((c) => c.track));
    const editadas = new Set(antes.filter((c) => apagados.has(c.id) || (porId(depois, c.id) && dur(porId(depois, c.id)) !== dur(c))).map((c) => c.track));
    pistas.forEach((track) => {
        const objPista = s.tracks.find((p) => p.id === track);
        if (objPista && (objPista.locked || (objPista.syncLocked === false && !editadas.has(track)))) return;
        const doTrack = antes.filter((c) => c.track === track);
        const vivos = doTrack.filter((c) => !apagados.has(c.id)).sort((a, b) => a.timelineStartFrame - b.timelineStartFrame);
        for (let i = 0; i < vivos.length; i++) {
            const ant = i === 0 ? null : vivos[i - 1];
            const x = vivos[i];
            const apagadoNoMeio = doTrack.filter((d) => apagados.has(d.id)
                && d.timelineStartFrame >= (ant ? ant.timelineStartFrame : -1) && fim(d) <= x.timelineStartFrame + 1)
                .reduce((s, d) => s + dur(d), 0);
            const antDepois = ant ? porId(depois, ant.id) : null;
            const aparado = ant ? dur(ant) - dur(antDepois) : 0;
            if (apagadoNoMeio === 0 && aparado === 0) continue;
            const g0 = x.timelineStartFrame - (ant ? fim(ant) : 0);
            const pretendido = Math.max(0, g0 - apagadoNoMeio);
            const xDepois = porId(depois, x.id);
            const real = xDepois.timelineStartFrame - (antDepois ? fim(antDepois) : 0);
            if (real - pretendido > 0) sobras.push({ track, frames: real - pretendido });
        }
    });
    return sobras;
}

function checarComum(nome, s, antes, depois, vaos) {
    verificados++;
    const so = semSobreposicao(depois);
    if (so) falha(nome, so);
    const rel = s.lastRippleReport || null;
    const aviso = s.describeRippleReport ? s.describeRippleReport(rel, "Ripple") : null;
    if (vaos.length > 0) {
        if (!rel) falha(nome, "sobrou vão mas não há relatório (lastRippleReport)");
        else if (!aviso) falha(nome, "sobrou vão mas a tela não avisa");
        else {
            if (!(rel.remaining > 0)) falha(nome, "relatório sem a quantidade que sobrou");
            if (!rel.heldTracks || rel.heldTracks.length === 0) falha(nome, "relatório sem a pista que segurou");
            if (!aviso.text.includes(rel.heldTracks[0] || "?")) falha(nome, "aviso não cita a pista que segurou");
        }
    } else if (aviso) {
        falha(nome, `avisou vão que não existe: ${aviso.text}`);
    }
    // Ctrl+Z desfaz tudo
    s.history.undo();
    if (foto(STATE.activeTimelineCuts) !== foto(antes)) falha(nome, "Ctrl+Z não restaurou tudo");
}

// ── Combinações de pistas ──
const combinacoes = [];
for (const audioVinculado of [false, true])
    for (const musica of ["nenhuma", "longa", "duas"])
        for (const v2 of [false, true])
            for (const titulo of [false, true])
                for (const syncA2 of [true, false])
                    for (const lockA2 of [false, true])
                        combinacoes.push({ audioVinculado, musica, v2, titulo, syncA2, lockA2, syncV2: true });
combinacoes.push({ audioVinculado: true, musica: "longa", v2: true, titulo: true, syncV2: false });
combinacoes.push({ audioVinculado: true, musica: "duas", v2: true, titulo: true, lockV2: true });
console.log(`  ${combinacoes.length} combinações de pistas`);

// ── R com planos escolhidos ──
const escolhas = [["p2"], ["p2", "p4"], ["p2", "p3"], ["p1", "p5"], ["p2", "p3", "p5"], ["p1", "p3", "p5"]];
for (const cfg of combinacoes) {
    for (const ids of escolhas) {
        const s = cenario(cfg);
        escolher(s, ids);
        const antes = JSON.parse(JSON.stringify(STATE.activeTimelineCuts));
        const apagados = new Set(ids);
        ids.forEach((id) => { const c = porId(antes, id); if (c.link_id) antes.filter((x) => x.link_id === c.link_id).forEach((x) => apagados.add(x.id)); });
        s.rippleDeleteSelectedClips();
        const depois = STATE.activeTimelineCuts;
        const vaos = vaosQueSobraram(antes, depois, apagados, s);
        checarComum(`R ${ids.join("+")} ${JSON.stringify(cfg)}`, s, antes, depois, vaos);
    }
}

// ── R num plano só ──
for (const cfg of combinacoes) {
    for (const id of ["p1", "p3", "p5"]) {
        const s = cenario(cfg);
        escolher(s, [id]);
        const antes = JSON.parse(JSON.stringify(STATE.activeTimelineCuts));
        const apagados = new Set([id]);
        const c0 = porId(antes, id);
        if (c0.link_id) antes.filter((x) => x.link_id === c0.link_id).forEach((x) => apagados.add(x.id));
        s.rippleDeleteClip(id);
        const vaos = vaosQueSobraram(antes, STATE.activeTimelineCuts, apagados, s);
        checarComum(`R único ${id} ${JSON.stringify(cfg)}`, s, antes, STATE.activeTimelineCuts, vaos);
    }
}

// ── W e Q: agulha dentro de p2 (135) e de p4 (350), com e sem escolha e pista ativa ──
const escolhasWQ = [
    { rot: "sem escolha, sem pista ativa", ids: [], pista: null },
    { rot: "sem escolha, pista V1", ids: [], pista: "V1" },
    { rot: "sem escolha, pista A2", ids: [], pista: "A2" },
    { rot: "plano escolhido", ids: ["p2"], pista: null },
    { rot: "plano e música (Shift+D)", ids: ["p2", "m"], pista: null },
];
for (const cfg of combinacoes) {
    for (const lado of ["tail", "head"]) {
        for (const agulha of [135, 350]) {
            for (const e of escolhasWQ) {
                const ids = e.ids.map((id) => (id === "p2" && agulha === 350 ? "p4" : id));
                if (ids.includes("m") && cfg.musica !== "longa") continue;
                const s = cenario({ ...cfg, pistaAtiva: e.pista });
                s.playheadFrame = agulha;
                escolher(s, ids);
                const antes = JSON.parse(JSON.stringify(STATE.activeTimelineCuts));
                const ok = s.rippleTrimToPlayhead(lado);
                if (!ok) continue; // nada coberto pela agulha: nada a medir
                const depois = STATE.activeTimelineCuts;
                const vaos = vaosQueSobraram(antes, depois, new Set(), s);
                checarComum(`${lado === "tail" ? "W" : "Q"}@${agulha} ${e.rot} ${JSON.stringify(cfg)}`, s, antes, depois, vaos);
            }
        }
    }
}

// ── Sincronia dos pares vinculados (vídeo e som) depois de R, W e Q ──
{
    const cfg = { audioVinculado: true, musica: "duas", v2: true, titulo: true, syncV2: true };
    const sinc = (cuts) => ["p1", "p2", "p3", "p4", "p5"].map((n) => {
        const v = porId(cuts, n), a = porId(cuts, "a" + n.slice(1));
        return v && a ? (a.timelineStartFrame - a.inFrame) - (v.timelineStartFrame - v.inFrame) : null;
    });
    for (const [rot, op] of [["R p2+p4", (s) => { escolher(s, ["p2", "p4"]); s.rippleDeleteSelectedClips(); }],
        ["W@135", (s) => { s.playheadFrame = 135; escolher(s, ["p2"]); s.rippleTrimToPlayhead("tail"); }],
        ["Q@135", (s) => { s.playheadFrame = 135; escolher(s, ["p2"]); s.rippleTrimToPlayhead("head"); }]]) {
        const s = cenario(cfg);
        const antes = sinc(STATE.activeTimelineCuts);
        op(s);
        const depois = sinc(STATE.activeTimelineCuts);
        depois.forEach((v, i) => { if (v !== null && v !== antes[i]) falha(rot, `par p${i + 1}/a${i + 1} saiu de sincronia (${antes[i]} → ${v})`); });
        verificados++;
    }
}

// ── Casos de bolso, com o resultado esperado em quadros ──
function caso(nome, fn) {
    try { fn(); console.log(`  ✔ ${nome}`); }
    catch (e) { falhas++; console.log(`  ✘ ${nome}\n      ${e.message.split("\n")[0]}`); }
}

caso("3: W com plano e música escolhidos não põe um plano sobre o outro", () => {
    const s = cenario({ musica: "longa" });
    s.playheadFrame = 135;
    escolher(s, ["p2", "m"]);
    s.rippleTrimToPlayhead("tail");
    const c = STATE.activeTimelineCuts;
    assert.equal(semSobreposicao(c), null);
    assert.equal(fim(porId(c, "p2")), 135);
    assert.equal(porId(c, "p3").timelineStartFrame, 135, "o seguinte encosta no aparado");
    assert.equal(fim(porId(c, "m")), 135, "a música foi aparada na agulha");
});

caso("3: W sem nada escolhido e sem pista ativa também não sobrepõe", () => {
    const s = cenario({ musica: "longa" });
    s.playheadFrame = 135;
    s.rippleTrimToPlayhead("tail");
    assert.equal(semSobreposicao(STATE.activeTimelineCuts), null);
});

caso("4: R com o segundo e o quarto de cinco planos fecha os dois vãos", () => {
    const s = cenario({});
    escolher(s, ["p2", "p4"]);
    s.rippleDeleteSelectedClips();
    const c = STATE.activeTimelineCuts;
    assert.deepEqual(["p1", "p3", "p5"].map((id) => porId(c, id).timelineStartFrame), [0, 90, 180]);
    assert.equal(s.lastRippleReport && !s.lastRippleReport.fullyClosed, false, "nada a avisar");
    s.history.undo();
    assert.deepEqual(["p1", "p2", "p3", "p4", "p5"].map((id) => porId(STATE.activeTimelineCuts, id).timelineStartFrame), [0, 90, 180, 270, 360]);
});

caso("4: R com vãos em vídeo e som vinculados (segundo e quarto) fecha os dois", () => {
    const s = cenario({ audioVinculado: true });
    escolher(s, ["p2", "p4"]);
    s.rippleDeleteSelectedClips();
    const c = STATE.activeTimelineCuts;
    assert.deepEqual(["p1", "p3", "p5"].map((id) => porId(c, id).timelineStartFrame), [0, 90, 180]);
    assert.deepEqual(["a1", "a3", "a5"].map((id) => porId(c, id).timelineStartFrame), [0, 90, 180]);
});

caso("5: R num plano com dois sons encostados avisa o vão e a pista que segurou", () => {
    const s = cenario({ musica: "duas" });
    escolher(s, ["p2"]);
    s.rippleDeleteSelectedClips();
    const rel = s.lastRippleReport;
    assert.ok(rel, "tem relatório");
    assert.equal(rel.blocked, true);
    assert.equal(rel.actualDelta, 0);
    assert.deepEqual(rel.heldTracks, ["A2"]);
    assert.equal(rel.remaining, 90);
    const aviso = s.describeRippleReport(rel, "Ripple Delete");
    assert.ok(aviso && aviso.text.includes("A2") && aviso.text.includes("90"), aviso && aviso.text);
    assert.equal(aviso.level, "warning");
});

caso("5: W com dois sons encostados avisa, em vez de mostrar sucesso", () => {
    const s = cenario({ musica: "duas" });
    s.playheadFrame = 135;
    escolher(s, ["p2"]);
    s.rippleTrimToPlayhead("tail");
    const rel = s.lastRippleReport;
    assert.ok(rel && !rel.fullyClosed, "o relatório diz que sobrou vão");
    assert.deepEqual(rel.heldTracks, ["A2"]);
    assert.equal(rel.remaining, 45);
});

caso("5: vão fechado por inteiro não gera aviso", () => {
    const s = cenario({});
    escolher(s, ["p2"]);
    s.rippleDeleteSelectedClips();
    assert.equal(s.describeRippleReport(s.lastRippleReport, "Ripple Delete"), null);
});

caso("5: pista travada não segura ninguém", () => {
    const s = cenario({ musica: "duas", lockA2: true });
    escolher(s, ["p2"]);
    s.rippleDeleteSelectedClips();
    assert.equal(s.lastRippleReport.fullyClosed, true);
    assert.equal(porId(STATE.activeTimelineCuts, "m2").timelineStartFrame, 240, "música travada ficou onde estava");
    assert.equal(porId(STATE.activeTimelineCuts, "p3").timelineStartFrame, 90);
});

caso("5: pista com Sync Lock desligado não segura ninguém", () => {
    const s = cenario({ musica: "duas", syncA2: false });
    escolher(s, ["p2"]);
    s.rippleDeleteSelectedClips();
    assert.equal(s.lastRippleReport.fullyClosed, true);
    assert.equal(porId(STATE.activeTimelineCuts, "m2").timelineStartFrame, 240);
});

// ── Pista editada sempre participa (pendência da revisão): V1 com Sync Lock desligado ──
const posV1 = (ids) => ids.map((id) => porId(STATE.activeTimelineCuts, id).timelineStartFrame);

caso("a: R num plano de V1 com Sync Lock desligado fecha o vão da própria V1", () => {
    const s = cenario({ syncV1: false });
    escolher(s, ["p2"]);
    s.rippleDeleteClip("p2");
    assert.deepEqual(posV1(["p1", "p3", "p4", "p5"]), [0, 90, 180, 270]);
    assert.equal(s.describeRippleReport(s.lastRippleReport, "R"), null);
    s.history.undo();
    assert.deepEqual(posV1(["p1", "p2", "p3", "p4", "p5"]), [0, 90, 180, 270, 360]);
});

caso("a: R com vários planos de V1 (Sync Lock desligado) fecha os dois vãos", () => {
    const s = cenario({ syncV1: false });
    escolher(s, ["p2", "p4"]);
    s.rippleDeleteSelectedClips();
    assert.deepEqual(posV1(["p1", "p3", "p5"]), [0, 90, 180]);
});

caso("a: as outras pistas desligadas continuam paradas (V2 e música)", () => {
    const s = cenario({ syncV1: false, syncV2: false, syncA2: false, v2: true, musica: "duas" });
    escolher(s, ["p2"]);
    s.rippleDeleteClip("p2");
    assert.deepEqual(posV1(["p3", "p4", "p5"]), [90, 180, 270]);
    assert.equal(porId(STATE.activeTimelineCuts, "b2").timelineStartFrame, 300, "V2 desligada parada");
    assert.equal(porId(STATE.activeTimelineCuts, "m2").timelineStartFrame, 240, "música desligada parada");
});

caso("a: W e Q em V1 com Sync Lock desligado puxam o plano seguinte", () => {
    let s = cenario({ syncV1: false });
    s.playheadFrame = 135; escolher(s, ["p2"]);
    s.rippleTrimToPlayhead("tail");
    assert.equal(fim(porId(STATE.activeTimelineCuts, "p2")), 135);
    assert.equal(porId(STATE.activeTimelineCuts, "p3").timelineStartFrame, 135);
    s = cenario({ syncV1: false });
    s.playheadFrame = 135; escolher(s, ["p2"]);
    s.rippleTrimToPlayhead("head");
    assert.equal(porId(STATE.activeTimelineCuts, "p2").timelineStartFrame, 90);
    assert.equal(porId(STATE.activeTimelineCuts, "p3").timelineStartFrame, 90 + 45);
});

caso("a: R de plano com som vinculado, com Sync Lock desligado nas duas pistas", () => {
    const s = cenario({ audioVinculado: true, syncV1: false });
    s.tracks.find((t) => t.id === "A1").syncLocked = false;
    escolher(s, ["p2"]);
    s.rippleDeleteClip("p2");
    assert.deepEqual(posV1(["p3", "a3"]), [90, 90]);
});

console.log(`\n  ${verificados} cenários verificados.`);
if (falhas > 0) {
    console.log(`\n✘ ${falhas} falha(s).`);
    process.exit(1);
}
console.log("\n🎉 RIPPLE: TODAS AS INVARIANTES PASSARAM.");
