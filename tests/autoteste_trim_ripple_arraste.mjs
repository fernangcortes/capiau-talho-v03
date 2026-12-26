// Autoteste do defeito 7: Ctrl + arrastar a borda de um plano (trim em ripple), nos dois lados.
//
// O que o teste cobra, em várias combinações de pistas:
//   1. o resultado depende só de onde o mouse foi solto (caminho com vários movimentos, ida e volta);
//   2. nenhum plano fica por cima de outro, nem sobra vão em V1 quando todas as pistas conseguem andar;
//   3. encurtando ou esticando, com o vizinho encostado, o vizinho anda junto (não barra);
//   4. se uma pista segura o fechamento, o relatório diz qual (mesmas regras do ripple);
//   5. soltar o mouse no ponto de partida devolve tudo como estava.
//
// Executa em Node.js: node tests/autoteste_trim_ripple_arraste.mjs
// Contra outra cópia do código: TALHO_JS=/caminho/src/ui/js node tests/autoteste_trim_ripple_arraste.mjs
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
    body: { appendChild: () => {} }
};

const aqui = path.dirname(fileURLToPath(import.meta.url));
const jsDir = process.env.TALHO_JS || path.resolve(aqui, "..", "src", "ui", "js");
const imp = (f) => import(pathToFileURL(path.join(jsDir, f)).href);
const { STATE } = await imp("state.js");
const { TIMELINE_STATE } = await imp("timelineState.js");
const { CapiauTimelineInteraction } = await imp("timelineInteraction.js");

console.log("=== CTRL + ARRASTAR A BORDA (RIPPLE TRIM) ===");
const i = new CapiauTimelineInteraction({ rulerHeight: 30, requestRedraw: () => {} }, null);

const dur = (c) => c.outFrame - c.inFrame;
const fim = (c) => c.timelineStartFrame + dur(c);
const porId = (cuts, id) => cuts.find((c) => c.id === id);
const foto = (cuts) => JSON.stringify([...cuts].sort((a, b) => a.id.localeCompare(b.id))
    .map((c) => [c.id, c.track, c.timelineStartFrame, c.inFrame, c.outFrame, c.link_id, c.syncOffset ?? 0]));
function mk(id, track, start, ini, fimF, extra = {}) {
    return { id, track, type: "video", video_id: 1, timelineStartFrame: start, timeline_start: start / 30,
        inFrame: ini, outFrame: fimF, in: ini / 30, out: fimF / 30, link_id: null, mediaDurationFrames: 300, ...extra };
}

/**
 * V1: p1 (0-90), p2 (90-180, com 50 quadros de sobra na cabeça), p3 (180-270), p4 (270-360).
 * V2: b1 (200-260).  A1: som vinculado a cada plano (opcional).  A2: música (opcional).
 */
function montar(cfg = {}) {
    const cuts = [
        mk("p1", "V1", 0, 0, 90), mk("p2", "V1", 90, 50, 140), mk("p3", "V1", 180, 0, 90), mk("p4", "V1", 270, 0, 90)
    ];
    if (cfg.som) {
        ["p1", "p2", "p3", "p4"].forEach((id, k) => {
            const v = porId(cuts, id); v.link_id = "L" + (k + 1);
            cuts.push(mk("a" + (k + 1), "A1", v.timelineStartFrame, v.inFrame, v.outFrame, { link_id: "L" + (k + 1) }));
        });
    }
    if (cfg.v2) cuts.push(mk("b1", "V2", 200, 0, 60));
    if (cfg.musica === "longa") cuts.push(mk("m", "A2", 0, 0, 400, { mediaDurationFrames: 1000 }));
    if (cfg.musica === "duas") { cuts.push(mk("m1", "A2", 0, 0, 200, { mediaDurationFrames: 1000 })); cuts.push(mk("m2", "A2", 200, 0, 200, { mediaDurationFrames: 1000 })); }
    TIMELINE_STATE.fps = 30;
    STATE.activeTimelineCuts = cuts;
    const t = (id) => TIMELINE_STATE.tracks.find((x) => x.id === id);
    ["V1", "V2", "A1", "A2", "T1"].forEach((id) => { t(id).locked = false; t(id).syncLocked = true; });
    if (cfg.syncV2 === false) t("V2").syncLocked = false;
    if (cfg.lockV2) t("V2").locked = true;
    if (cfg.syncA2 === false) t("A2").syncLocked = false;
    return cuts;
}

/** Começa o arraste da borda do p2 (ou de outro), como o mouse down faz. */
function comecar(id, lado, { alt = false } = {}) {
    const clip = porId(STATE.activeTimelineCuts, id);
    const par = clip.link_id ? STATE.activeTimelineCuts.find((c) => c.id !== id && c.link_id === clip.link_id) : null;
    i.draggedClipId = id;
    i.dragStartClipFrame = clip.timelineStartFrame;
    i.dragStartInFrame = clip.inFrame;
    i.dragStartOutFrame = clip.outFrame;
    i.dragStartKeyframes = null;
    i.dragTrimLinked = !alt && !!par;
    i.dragPartnerClipId = par ? par.id : null;
    i.dragPartnerStartClipFrame = par ? par.timelineStartFrame : null;
    i.dragPartnerStartInFrame = par ? par.inFrame : null;
    i.dragPartnerStartOutFrame = par ? par.outFrame : null;
    i.dragPartnerStartKeyframes = null;
    i.dragState = lado === "left" ? "trim-left" : "trim-right";
    i.capturarBaseDoTrim?.(); // no código antigo não existe: o arraste acumula
}
/** Um movimento do mouse (com Ctrl): o mesmo que o mouse move faz (volta à base, calcula, aplica). */
function mover(id, lado, delta, ripple = true) {
    i.restaurarBaseDoTrim?.();
    if (lado === "left") i.trimClipLeft(id, delta, ripple, i.dragTrimLinked);
    else i.trimClipRight(id, delta, ripple, i.dragTrimLinked);
}
function soltar() {
    i.dragState = null; i.draggedClipId = null; i.dragTrimBaseline = null;
    i.dragPartnerClipId = null; i.dragPartnerStartClipFrame = null; i.dragPartnerStartInFrame = null; i.dragPartnerStartOutFrame = null;
}

function semSobreposicao(cuts) {
    const por = {};
    cuts.forEach((c) => (por[c.track] = por[c.track] || []).push(c));
    for (const [pista, lista] of Object.entries(por)) {
        lista.sort((a, b) => a.timelineStartFrame - b.timelineStartFrame);
        for (let k = 1; k < lista.length; k++) {
            if (fim(lista[k - 1]) > lista[k].timelineStartFrame) return `sobreposição em ${pista}: ${lista[k - 1].id} (${lista[k - 1].timelineStartFrame}-${fim(lista[k - 1])}) × ${lista[k].id} (${lista[k].timelineStartFrame}-${fim(lista[k])})`;
        }
    }
    return null;
}

let falhas = 0, verificados = 0;
const vistos = new Map();
function falha(ctx, msg) {
    falhas++;
    vistos.set(msg, (vistos.get(msg) || 0) + 1);
    if (vistos.get(msg) <= 2) console.log(`  ✘ ${ctx}: ${msg}`);
}

const combinacoes = [];
for (const som of [false, true]) for (const v2 of [false, true]) for (const musica of ["nenhuma", "longa", "duas"])
    combinacoes.push({ som, v2, musica });
combinacoes.push({ som: true, v2: true, musica: "longa", syncV2: false });
combinacoes.push({ som: true, v2: true, musica: "duas", lockV2: true });
combinacoes.push({ som: false, v2: true, musica: "duas", syncA2: false });

// caminhos do mouse para um mesmo ponto final: o resultado tem que ser igual
const caminhos = (final) => [
    [final],
    [7, -23, 41, final],
    [final + 30, -18, final],
    [12, 55, -40, 3, final],
];

for (const cfg of combinacoes) {
    for (const lado of ["left", "right"]) {
        const finais = [-60, -45, -30, -10, -1, 0, 1, 10, 25, 45, 80];
        for (const final of finais) {
            const resultados = [];
            for (const caminho of caminhos(final)) {
                montar(cfg);
                comecar("p2", lado);
                caminho.forEach((d) => mover("p2", lado, d));
                resultados.push(foto(STATE.activeTimelineCuts));
                const so = semSobreposicao(STATE.activeTimelineCuts);
                verificados++;
                if (so) falha(`${lado} ${final} ${JSON.stringify(cfg)} [${caminho}]`, so);
                soltar();
            }
            resultados.forEach((r, k) => {
                if (r !== resultados[0]) falha(`${lado} ${final} ${JSON.stringify(cfg)}`, `resultado depende do caminho do mouse (caminho ${k})`);
            });

            // sem vão em V1: quando todas as pistas conseguem andar, p3 encosta no fim de p2
            montar(cfg); comecar("p2", lado); mover("p2", lado, final);
            const c = STATE.activeTimelineCuts;
            const rel = TIMELINE_STATE.lastRippleReport;
            const vao = porId(c, "p3").timelineStartFrame - fim(porId(c, "p2"));
            verificados++;
            if (vao > 0 && (!rel || rel.fullyClosed)) falha(`${lado} ${final} ${JSON.stringify(cfg)}`, `sobrou vão de ${vao} em V1 sem aviso`);
            if (vao < 0) falha(`${lado} ${final} ${JSON.stringify(cfg)}`, `p3 ficou ${-vao} quadros por cima de p2`);
            if (vao > 0 && rel && !(rel.heldTracks && rel.heldTracks.length)) falha(`${lado} ${final} ${JSON.stringify(cfg)}`, "aviso sem a pista que segurou");
            soltar();
        }

        // ida e volta: vai longe e volta ao ponto de partida => tudo como estava
        montar(cfg);
        const antes = foto(STATE.activeTimelineCuts);
        comecar("p2", lado);
        [35, 70, -50, 20, 0].forEach((d) => mover("p2", lado, d));
        verificados++;
        if (foto(STATE.activeTimelineCuts) !== antes) falha(`ida e volta ${lado} ${JSON.stringify(cfg)}`, "voltar ao ponto de partida não devolveu a montagem");
        soltar();
    }
}

function caso(nome, fn) {
    try { fn(); console.log(`  ✔ ${nome}`); }
    catch (e) { falhas++; console.log(`  ✘ ${nome}\n      ${e.message.split("\n").slice(0, 3).join("\n      ")}`); }
}

caso("7: borda esquerda encurtando: o seguinte sobe até encostar e o aparado não é coberto", () => {
    montar({ v2: true });
    comecar("p2", "left"); mover("p2", "left", 24);
    const c = STATE.activeTimelineCuts;
    assert.equal(porId(c, "p2").timelineStartFrame, 90, "o começo do plano fica onde estava");
    assert.equal(fim(porId(c, "p2")), 156);
    assert.equal(porId(c, "p3").timelineStartFrame, 156);
    assert.equal(porId(c, "p4").timelineStartFrame, 246);
    assert.equal(porId(c, "b1").timelineStartFrame, 176, "a outra pista com Sync Lock acompanha");
    assert.equal(semSobreposicao(c), null);
    soltar();
});

caso("7: borda esquerda esticando com o vizinho encostado: o vizinho é empurrado", () => {
    montar({ v2: true });
    comecar("p2", "left"); mover("p2", "left", -30);
    const c = STATE.activeTimelineCuts;
    assert.equal(porId(c, "p2").inFrame, 20, "mostra 30 quadros a mais da cabeça");
    assert.equal(fim(porId(c, "p2")), 210);
    assert.equal(porId(c, "p3").timelineStartFrame, 210);
    assert.equal(porId(c, "b1").timelineStartFrame, 230);
    soltar();
});

caso("7: vários movimentos do mouse não acumulam deslocamento", () => {
    montar({ v2: true });
    comecar("p2", "right");
    [-10, -20, -5, 15, -16].forEach((d) => mover("p2", "right", d));
    const c = STATE.activeTimelineCuts;
    assert.equal(fim(porId(c, "p2")), 164, "termina em 180 - 16");
    assert.equal(porId(c, "p3").timelineStartFrame, 164, "o seguinte vai para 164, não para 192");
    assert.equal(porId(c, "b1").timelineStartFrame, 184);
    soltar();
});

caso("7: borda direita esticando empurra tudo que vem depois", () => {
    montar({ som: true, v2: true, musica: "nenhuma" });
    comecar("p2", "right"); mover("p2", "right", 40);
    const c = STATE.activeTimelineCuts;
    assert.equal(fim(porId(c, "p2")), 220);
    assert.equal(fim(porId(c, "a2")), 220, "o som vinculado cresce junto");
    assert.equal(porId(c, "p3").timelineStartFrame, 220);
    assert.equal(porId(c, "a3").timelineStartFrame, 220);
    assert.equal(porId(c, "b1").timelineStartFrame, 240);
    soltar();
});

caso("7: pista com Sync Lock desligado e pista travada ficam paradas", () => {
    montar({ v2: true, syncV2: false });
    comecar("p2", "right"); mover("p2", "right", 40);
    assert.equal(porId(STATE.activeTimelineCuts, "b1").timelineStartFrame, 200);
    soltar();
    montar({ v2: true, lockV2: true });
    comecar("p2", "left"); mover("p2", "left", 20);
    assert.equal(porId(STATE.activeTimelineCuts, "b1").timelineStartFrame, 200);
    soltar();
});

caso("7: música com dois sons encostados segura o fechamento e o aviso diz qual pista", () => {
    montar({ musica: "duas" });
    comecar("p2", "right"); mover("p2", "right", -30);
    const rel = TIMELINE_STATE.lastRippleReport;
    assert.ok(rel && !rel.fullyClosed, "tem relatório de vão");
    assert.deepEqual(rel.heldTracks, ["A2"]);
    assert.equal(rel.actualDelta, 0);
    assert.equal(rel.remaining, 30);
    assert.equal(semSobreposicao(STATE.activeTimelineCuts), null);
    soltar();
});

caso("7: sem Ctrl o trim não mexe nos outros planos (comportamento de antes)", () => {
    montar({ v2: true });
    comecar("p2", "right"); mover("p2", "right", -30, false);
    const c = STATE.activeTimelineCuts;
    assert.equal(fim(porId(c, "p2")), 150);
    assert.equal(porId(c, "p3").timelineStartFrame, 180);
    assert.equal(porId(c, "b1").timelineStartFrame, 200);
    soltar();
});

console.log(`\n  ${verificados} verificações.`);
if (falhas > 0) { console.log(`\n✘ ${falhas} falha(s).`); process.exit(1); }
console.log("\n🎉 CTRL + ARRASTAR A BORDA: TUDO PASSOU.");
