// tests/autoteste_legenda_sobra_curta.mjs — sobra de fala curta demais para ler (abaixo de 5/6 s).
// Tempos reais da timeline 70 do Making of Monstro ("Teste 4B — Legendas completo").
import assert from "node:assert/strict";
import { projetarPalavras } from "../src/ui/js/legendaProjecao.js";
import { agruparClassico } from "../src/ui/js/legendaAgrupamento.js";
import { avaliarCue } from "../src/ui/js/legendaAvisos.js";

const FPS = 29.97;
const DUR_MIN = 5 / 6;
const tracks = [
    { id: "V1", kind: "video" }, { id: "A1", kind: "audio" }, { id: "A2", kind: "audio" }, { id: "T2", kind: "text" },
];
const regras = { fps: FPS };
const w = (word, s, e, spk) => ({ word, start_time: s, end_time: e, speaker_id: spk, confidence: 0.97 });
const clipe = (id, vid, track, tl, a, b) => ({ id, type: "video", video_id: vid, track, timeline_start: tl, in: a, out: b });
const texto = c => c.linhas.join(" ");
const resumo = cues => JSON.stringify(cues.map(c => [texto(c), +c.ini.toFixed(2), +(c.fim - c.ini).toFixed(2)]));

function gerar(seq, pal, extra = {}) {
    const proj = projetarPalavras(seq, pal);
    const ctx = { cortesVideo: proj.cortesVideo, gcs: proj.gcs };
    const cues = agruparClassico(proj.palavras, { ...regras, ...extra }, ctx);
    return { proj, ctx, cues };
}

function semSobreposicaoNaPista(cues) {
    for (const p of [0, 1]) {
        const l = cues.filter(c => (c.pistaIndice || 0) === p).sort((a, b) => a.ini - b.ini);
        for (let i = 1; i < l.length; i++) assert.ok(l[i].ini >= l[i - 1].fim + 1 / FPS - 1e-6, `pista ${p}: ${resumo([l[i - 1], l[i]])}`);
    }
}

// 1. "que cinema": fim da fala do Felipe (vídeo 8, A2) cortado pela edição em 58 s, com a Luciana
//    (vídeo 554, A1) entrando colada. Antes ficava sozinha com 0,4 s; agora vai junto com a frase
//    anterior da mesma voz, sem atrasar a Luciana.
{
    const tlFe = 57.99466 - 8; // clipe do Felipe termina em ~57,99 s na timeline
    const tlLu = 57.99132;
    const seq = {
        fps: FPS, tracks,
        cuts: [
            clipe("fe_v", 8, "V1", tlFe, 82, 90), clipe("fe_a", 8, "A2", tlFe, 82, 90),
            clipe("lu_v", 554, "V1", tlLu, 650, 653), clipe("lu_a", 554, "A1", tlLu, 650, 653),
        ],
    };
    const D = "Daniel Ator";
    const pal = {
        8: [w("porque", 82.272, 82.547, D), w("eu", 82.547, 82.596, D), w("dizia", 82.596, 82.919, D),
            w("que", 82.919, 82.951, D), w("o", 82.951, 83.016, D), w("teatro", 83.016, 83.372, D),
            w("tá", 83.404, 83.485, D), w("vivo,", 83.485, 84.018, D), w("o", 84.714, 84.778, D),
            w("teatro", 84.778, 85.425, D), w("que", 86.346, 86.507, D), w("se", 86.507, 86.619, D),
            w("você", 86.619, 86.924, D), w("erra", 86.924, 87.196, D), w("ficou", 87.709, 87.982, D),
            w("na", 87.982, 88.142, D), w("mente", 88.142, 88.382, D), w("das", 88.382, 88.495, D),
            w("pessoas,", 88.511, 89.2, D), w("enfim,", 89.248, 89.521, D), w("que", 89.553, 89.713, D),
            w("cinema", 89.713, 90.034, D), w("fica", 90.034, 90.274, D)],
        554: [w("cada", 650.02, 650.18, "B"), w("vez", 650.18, 650.32, "B"), w("mais", 650.32, 650.56, "B"),
              w("rápida,", 650.56, 650.74, "B"), w("inclusive", 650.74, 651.08, "B"), w("com", 651.08, 651.26, "B"),
              w("o", 651.26, 651.34, "B"), w("streaming.", 651.34, 651.9, "B")],
    };
    const { proj, ctx, cues } = gerar(seq, pal);
    assert.ok(cues.every(c => c.fim - c.ini >= DUR_MIN - 1e-3), `legenda abaixo de 5/6 s: ${resumo(cues)}`);
    const comCinema = cues.find(c => texto(c).includes("cinema"));
    assert.ok(comCinema && texto(comCinema).includes("enfim, que cinema"), `"que cinema" devia ir com a frase anterior: ${resumo(cues)}`);
    assert.ok(comCinema.linhas.every(l => l.length <= 42) && comCinema.linhas.length <= 2, "cabe em 42×2");
    assert.ok(comCinema.fim - comCinema.ini <= 7.0 + 1e-6, "dur_max");
    const luciana = cues.find(c => c.video_id === 554);
    assert.ok(Math.abs(luciana.ini - 57.99) < 0.02, `Luciana não pode atrasar: ${resumo(cues)}`);
    semSobreposicaoNaPista(cues);
    // Nenhuma palavra perdida.
    assert.equal(cues.reduce((n, c) => n + c.palavras.length, 0), proj.palavras.length);
    assert.equal(cues.sobrasDescartadas.length, 0);
    // Avisos: sem DUR_CURTA, sem CPS acima do limite na legenda juntada.
    const prox = cues[cues.indexOf(comCinema) + 1] || null;
    const av = avaliarCue(comCinema, prox, regras, ctx).map(a => a.codigo);
    assert.ok(!av.includes("DUR_CURTA") && !av.includes("CPS_ALTO"), `avisos na legenda juntada: ${av}`);
}

// 2. "Por que": começo da pergunta de outra pessoa cortado no último quadro da timeline
//    (vídeo 6, clipe até 32,2 s da fonte). Duas palavras, colada no corte, sem como juntar nem
//    esticar: sai da legenda e fica listada em `sobrasDescartadas`.
{
    const tl = 97.998;
    const seq = { fps: FPS, tracks, cuts: [clipe("ju_v", 6, "V1", tl, 19.5, 32.2), clipe("ju_a", 6, "A1", tl, 19.5, 32.2)] };
    const pal = {
        6: [w("sou", 26.516, 26.694, "B"), w("a", 26.694, 26.872, "B"), w("assistente", 27.017, 27.859, "B"),
            w("da", 27.892, 28.62, "B"), w("diretora", 28.782, 29.284, "B"), w("de", 29.284, 29.364, "B"),
            w("arte.", 29.364, 29.801, "B"), w("Por", 31.67, 31.992, "A"), w("que", 31.992, 32.105, "A"),
            w("vocês", 32.153, 32.781, "A")],
    };
    const { cues } = gerar(seq, pal);
    assert.ok(cues.every(c => c.fim - c.ini >= DUR_MIN - 1e-3), `legenda abaixo de 5/6 s: ${resumo(cues)}`);
    assert.ok(!cues.some(c => texto(c).includes("Por que")), `migalha devia sair: ${resumo(cues)}`);
    assert.deepEqual(cues.sobrasDescartadas.map(s => s.texto), ["Por que"]);
    assert.ok(cues.some(c => texto(c).includes("diretora de arte.")), "a fala inteira continua");

    // Regra desligada: a migalha fica (curta, com aviso DUR_CURTA para a revisão).
    const { cues: mantidas } = gerar(seq, pal, { descartar_migalhas_corte: false });
    assert.ok(mantidas.some(c => texto(c) === "Por que"));
    assert.equal(mantidas.sobrasDescartadas.length, 0);
}

// 3. O encaixe no corte encurtava uma fala curta sozinha ("Sim." com 0,5 s). Com espaço livre,
//    ela estica até o mínimo e atravessa o corte com folga (>= 0,45 s), sem piscar.
{
    const seq = {
        fps: FPS, tracks,
        cuts: [clipe("v1", 1, "V1", 0, 0, 10.55), clipe("v2", 1, "V1", 10.55, 10.55, 20), clipe("a", 1, "A1", 0, 0, 20)],
    };
    const pal = { 1: [w("Sim.", 10.0, 10.3, "A"), w("Depois", 13.0, 13.4, "B"), w("eu", 13.4, 13.6, "B"), w("conto.", 13.6, 14.2, "B")] };
    const { ctx, cues } = gerar(seq, pal);
    const sim = cues.find(c => texto(c) === "Sim.");
    assert.ok(sim, resumo(cues));
    assert.ok(sim.fim - sim.ini >= DUR_MIN - 1e-3, `"Sim." curta: ${resumo(cues)}`);
    const prox = cues[cues.indexOf(sim) + 1] || null;
    const av = avaliarCue(sim, prox, regras, ctx).map(a => a.codigo);
    assert.ok(!av.includes("PISCA_CORTE") && !av.includes("DUR_CURTA"), `avisos: ${av}`);
    semSobreposicaoNaPista(cues);
}

// 4. Juntar não pode estourar 42×2: sobra que não cabe e não encosta em corte fica (curta) em vez
//    de virar legenda de 3 linhas ou sumir.
{
    const seq = { fps: FPS, tracks, cuts: [clipe("a", 2, "A1", 0, 0, 20), clipe("b", 3, "A2", 0, 0, 20)] };
    const frase = "Essa é uma frase bem comprida que ocupa quase todo o espaço das duas linhas,".split(" ");
    const pal = {
        2: [...frase.map((t, i) => w(t, 1.0 + i * 0.28, 1.0 + i * 0.28 + 0.26, "A")),
            w("três", 1.0 + frase.length * 0.28, 1.0 + frase.length * 0.28 + 0.25, "A"),
            w("palavras", 1.0 + frase.length * 0.28 + 0.25, 1.0 + frase.length * 0.28 + 0.5, "A"),
            w("aqui", 1.0 + frase.length * 0.28 + 0.5, 1.0 + frase.length * 0.28 + 0.7, "A")],
        3: [w("Outra", 1.0 + frase.length * 0.28 + 0.75, 6.0, "C"), w("pessoa.", 6.0, 6.8, "C")],
    };
    const { proj, cues } = gerar(seq, pal);
    assert.ok(cues.every(c => c.linhas.length <= 2 && c.linhas.every(l => l.length <= 42)), resumo(cues));
    assert.equal(cues.reduce((n, c) => n + c.palavras.length, 0), proj.palavras.length, "nenhuma palavra some sem corte de imagem");
    semSobreposicaoNaPista(cues);
}

// 5. #9 (T4): resposta completa de 1–2 palavras ("Sim.", "Não!") encostada em corte sem espaço para
//    esticar NÃO é descartada; fala interrompida ("de...") continua sendo descartada; config mapeada.
{
    const { regrasDasConfiguracoes } = await import("../src/ui/js/legendaConfig.js");
    const seq = { fps: FPS, tracks, cuts: [clipe("v1", 1, "V1", 0, 0, 1.5), clipe("a1", 1, "A1", 0, 0, 1.5)] };
    for (const resp of ["Sim.", "Não!"]) {
        const { cues } = gerar(seq, { 1: [w(resp, 1.0, 1.4, "A")] });
        assert.ok(cues.some(c => texto(c) === resp), `resposta completa "${resp}" não deve ser descartada: ${resumo(cues)}`);
        assert.equal(cues.sobrasDescartadas.length, 0);
    }
    const { cues: interrompida } = gerar(seq, { 1: [w("de—", 1.0, 1.4, "A")] });
    assert.equal(interrompida.length, 0, "fala interrompida de 1 palavra (de...) pode ser descartada");
    assert.deepEqual(interrompida.sobrasDescartadas.map(s => s.texto), ["de..."]);

    const cfgOff = regrasDasConfiguracoes({ "legendas.descartar_migalhas_corte": { value: false } });
    assert.equal(cfgOff.classicas.descartar_migalhas_corte, false);
    assert.equal(cfgOff.dialogo.descartarMigalhas, false);
    const cfgDefault = regrasDasConfiguracoes({});
    assert.equal(cfgDefault.classicas.descartar_migalhas_corte, true);
}

console.log("autoteste_legenda_sobra_curta: 5 casos OK");
