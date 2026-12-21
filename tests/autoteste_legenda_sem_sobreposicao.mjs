// tests/autoteste_legenda_sem_sobreposicao.mjs
// 4B / teste manual (20/12/2026): "duas caixas de legenda ocupando o mesmo espaço numa pista".
// Invariante de addTextClips: dois clipes NUNCA ocupam o mesmo tempo na mesma pista.
// - a legenda que já estava na pista nunca é mexida;
// - choque pequeno (até 0,25 s): a nova é aparada;
// - choque maior: a nova desce para "Legendas 2", "Legendas 3"…;
// - karaokê (palavras com tempo) nunca tem o início aparado;
// - 1 Ctrl+Z desfaz o lote inteiro, inclusive a pista criada.

import assert from "node:assert/strict";

const storageBacking = {};
globalThis.localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(storageBacking, k) ? storageBacking[k] : null),
    setItem: (k, v) => { storageBacking[k] = String(v); },
    removeItem: (k) => { delete storageBacking[k]; },
    clear: () => { for (const k of Object.keys(storageBacking)) delete storageBacking[k]; }
};
globalThis.window = globalThis;
const toasts = [];
globalThis.showToast = (msg) => toasts.push(msg);

const { STATE } = await import("../src/ui/js/state.js");
const { SEQUENCE_MANAGER, TIMELINE_STATE, TIMELINE_HISTORY } = await import("../src/ui/js/timelineState.js");

let passed = 0;
function ok(msg) { passed += 1; console.log(`  ✔ [${passed}] ${msg}`); }

const FPS = 30;
const endOf = (c) => (c.timelineStartFrame || 0) + ((c.outFrame || 0) - (c.inFrame || 0));
function assertSemSobreposicao(label) {
    const cuts = STATE.activeTimelineCuts;
    for (let i = 0; i < cuts.length; i++) {
        for (let j = i + 1; j < cuts.length; j++) {
            if (cuts[i].track !== cuts[j].track) continue;
            const sobre = cuts[i].timelineStartFrame < endOf(cuts[j]) && cuts[j].timelineStartFrame < endOf(cuts[i]);
            assert.equal(sobre, false, `${label}: ${cuts[i].id} e ${cuts[j].id} se sobrepõem em ${cuts[i].track}`);
        }
    }
}
const pistaPorNome = (nome) => TIMELINE_STATE.getTextTracks().find(t => t.name === nome);
const leg = (id, ini, dur, extra = {}) => ({
    id, type: "text", textCategory: "subtitle", text: id,
    timeline_start: ini, in: 0, out: dur,
    legenda: { v: 1, modo: "classica", editada: false, chave: id, ...extra },
});

function cenario() {
    SEQUENCE_MANAGER.resetToSingleSequence({ id: "leg" });
    TIMELINE_STATE.setFps(FPS);
    TIMELINE_STATE.addTextTrack("Legendas");
    const t1 = pistaPorNome("Legendas").id;
    // Já na pista: legenda fora do escopo (ex.: regenerar só IN–OUT) de 2,0 a 4,0 s
    // e um texto comum do usuário de 10,0 a 12,0 s.
    STATE.activeTimelineCuts = [
        { ...leg("antiga", 0, 0), track: t1, timelineStartFrame: 60, inFrame: 0, outFrame: 60, in: 0, out: 2 },
        { id: "titulo_usuario", type: "text", text: "Título", track: t1,
          timelineStartFrame: 300, inFrame: 0, outFrame: 60, in: 0, out: 2 },
    ];
    toasts.length = 0;
    return t1;
}

console.log("=== AUTOTESTE 4B: legendas nunca se sobrepõem na mesma pista ===\n");

// 1. Choque grande (nova 3,0–5,0 contra antiga 2,0–4,0): desce para "Legendas 2".
let t1 = cenario();
let r = TIMELINE_STATE.addTextClips([leg("nova_meio", 3.0, 2.0)], { trackName: "Legendas" });
assertSemSobreposicao("choque grande");
assert.equal(r[0].track, pistaPorNome("Legendas 2").id);
assert.equal(r[0].timelineStartFrame, 90);
assert.equal(r[0].outFrame, 60, "não encurta quando muda de pista");
const antiga = STATE.activeTimelineCuts.find(c => c.id === "antiga");
assert.deepEqual([antiga.track, antiga.timelineStartFrame, antiga.outFrame], [t1, 60, 60], "a antiga não é mexida");
assert.ok(toasts.some(m => /outra pista/.test(m)), "avisa o usuário");
ok("choque grande vai para Legendas 2 e a legenda antiga fica intacta");

// 2. Choque pequeno no começo (nova começa 3 quadros antes do fim da antiga): apara o início.
cenario();
r = TIMELINE_STATE.addTextClips([leg("nova_cola", 3.9, 2.0)], { trackName: "Legendas" });
assertSemSobreposicao("choque pequeno no início");
assert.equal(r[0].track, t1);
assert.equal(r[0].timelineStartFrame, 120, "começa onde a antiga termina");
assert.equal(r[0].outFrame, 57, "perde só os 3 quadros do choque");
assert.ok(toasts.some(m => /encurtadas/.test(m)));
ok("choque de 3 quadros no início: a nova é aparada e fica na mesma pista");

// 3. Choque pequeno no fim (nova termina 0,2 s dentro do título do usuário): apara o fim.
cenario();
r = TIMELINE_STATE.addTextClips([leg("nova_antes_titulo", 8.2, 2.0)], { trackName: "Legendas" });
assertSemSobreposicao("choque pequeno no fim");
assert.equal(r[0].track, t1);
assert.equal(endOf(r[0]), 300, "termina onde o título começa");
ok("choque de 0,2 s no fim contra texto comum: a nova é aparada antes dele");

// 4. Karaokê com choque no começo: não apara o início (desalinharia as palavras) → outra pista.
cenario();
r = TIMELINE_STATE.addTextClips([leg("karaoke", 3.9, 2.0, {
    modo: "dinamica", palavras: [{ t: "eu", i: 0.0, f: 0.5 }, { t: "sou", i: 0.5, f: 1.0 }],
})], { trackName: "Legendas" });
assertSemSobreposicao("karaokê");
assert.equal(r[0].track, pistaPorNome("Legendas 2").id);
assert.equal(r[0].timelineStartFrame, 117);
ok("karaokê nunca tem o início aparado: desce de pista");

// 5. Lote com várias no mesmo lugar: cada uma acha a sua pista (L1 ocupada → L2 → L3).
cenario();
r = TIMELINE_STATE.addTextClips([
    leg("x1", 2.5, 1.0), leg("x2", 2.5, 1.0), leg("x3", 6.0, 1.0),
], { trackName: "Legendas" });
assertSemSobreposicao("lote empilhado");
assert.deepEqual(r.map(c => TIMELINE_STATE.getTrack(c.track).name), ["Legendas 2", "Legendas 3", "Legendas"]);
ok("três no mesmo trecho: Legendas 2, Legendas 3; a livre fica na Legendas");

// 6. Pista "Legendas 2" travada: pula para a 3.
cenario();
TIMELINE_STATE.addTextTrack("Legendas 2");
TIMELINE_STATE.toggleTrackLock(pistaPorNome("Legendas 2").id);
r = TIMELINE_STATE.addTextClips([leg("nova_meio", 3.0, 2.0)], { trackName: "Legendas" });
assertSemSobreposicao("pista travada");
assert.equal(TIMELINE_STATE.getTrack(r[0].track).name, "Legendas 3");
ok("pista de legendas travada é pulada");

// 7. Um Ctrl+Z desfaz o lote, inclusive a pista criada.
cenario();
const nPistas = TIMELINE_STATE.tracks.length;
TIMELINE_STATE.addTextClips([leg("nova_meio", 3.0, 2.0)], { trackName: "Legendas" });
assert.equal(TIMELINE_STATE.tracks.length, nPistas + 1);
assert.equal(TIMELINE_HISTORY.undo(), true);
assert.equal(STATE.activeTimelineCuts.some(c => c.id === "nova_meio"), false);
assert.equal(TIMELINE_STATE.tracks.length, nPistas, "a Legendas 2 criada também some");
ok("1 Ctrl+Z desfaz o lote e a pista criada");

// 8. #6 (T4): legenda realocada para Legendas 2 vai para o lado oposto da ocupante (topo se a ocupante
//    está na base; base se a ocupante está no topo).
cenario();
r = TIMELINE_STATE.addTextClips([leg("nova_oposta_topo", 3.0, 2.0, { posicao: "centro", ancora: "baixo" })], { trackName: "Legendas" });
assert.equal(r[0].track, pistaPorNome("Legendas 2").id);
assert.equal(r[0].legenda.posicao, "topo");
assert.equal(r[0].legenda.ancora, "topo");
assert.equal(r[0].posY, -42);

cenario();
const antObj = STATE.activeTimelineCuts.find(c => c.id === "antiga");
antObj.legenda = { ...antObj.legenda, posicao: "topo", ancora: "topo" };
r = TIMELINE_STATE.addTextClips([leg("nova_oposta_base", 3.0, 2.0, { posicao: "topo", ancora: "topo" })], { trackName: "Legendas" });
assert.equal(r[0].track, pistaPorNome("Legendas 2").id);
assert.equal(r[0].legenda.posicao, "centro");
assert.equal(r[0].legenda.ancora, "baixo");
assert.equal(r[0].posY, 42);
ok("realocada para Legendas 2 alterna posição para o lado oposto da ocupante");

// 9. #6 (T4): se todas as pistas Legendas 1..9 estiverem travadas, não grava em pista travada.
cenario();
TIMELINE_STATE.toggleTrackLock(pistaPorNome("Legendas").id);
for (let k = 2; k <= 9; k++) {
    TIMELINE_STATE.addTextTrack(`Legendas ${k}`);
    TIMELINE_STATE.toggleTrackLock(pistaPorNome(`Legendas ${k}`).id);
}
const nAntes = STATE.activeTimelineCuts.length;
r = TIMELINE_STATE.addTextClips([leg("nao_inserir", 3.0, 2.0)], { trackName: "Legendas" });
assert.equal(r.length, 0);
assert.equal(STATE.activeTimelineCuts.length, nAntes, "nenhum clipe inserido em pista travada");
assert.ok(toasts.some(m => /pistas travadas/.test(m)), "toast avisa que ficaram de fora por pista travada");
ok("com Legendas 1..9 travadas, nada é inserido em pista travada");

console.log(`\nOK — ${passed} verificações.`);
