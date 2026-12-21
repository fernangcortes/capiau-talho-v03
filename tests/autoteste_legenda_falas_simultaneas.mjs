// tests/autoteste_legenda_falas_simultaneas.mjs — falas rápidas, falantes de vídeos diferentes e
// gente falando junto (pistas de áudio diferentes). Casos tirados da timeline 70 do Making of Monstro.
import assert from "node:assert/strict";
import { projetarPalavras } from "../src/ui/js/legendaProjecao.js";
import { agruparClassico, agruparDinamico } from "../src/ui/js/legendaAgrupamento.js";

const FPS = 29.97;
const tracks = [
    { id: "V1", kind: "video" }, { id: "V2", kind: "video" },
    { id: "A1", kind: "audio" }, { id: "A2", kind: "audio" }, { id: "A3", kind: "audio" },
    { id: "T1", kind: "text" },
];
const w = (word, s, e, spk) => ({ word, start_time: s, end_time: e, speaker_id: spk, confidence: 0.97 });
const audio = (id, vid, track, tl, a, b) => ({ id, type: "video", video_id: vid, track, timeline_start: tl, in: a, out: b });
const regras = { fps: FPS };
const texto = c => c.linhas.join(" ");

// 1. Duas palavras DIFERENTES a menos de 1 quadro uma da outra não são "duplicadas" ("e é isso").
{
    const seq = { fps: FPS, tracks, cuts: [audio("a", 17, "A1", 0, 74, 80)] };
    const pal = { 17: [w("e", 77.51, 77.54, "C"), w("é", 77.54, 78.77, "C"), w("isso,", 78.77, 78.87, "C")] };
    const res = projetarPalavras(seq, pal);
    assert.deepEqual(res.palavras.map(p => p.texto), ["e", "é", "isso,"], "palavra colada à anterior sumia");
}

// 2. A MESMA palavra em A1 e A2 (mesmo vídeo, mesmo instante) continua deduplicada.
{
    const seq = { fps: FPS, tracks, cuts: [audio("a", 8, "A1", 0, 10, 20), audio("b", 8, "A2", 0, 10, 20)] };
    const res = projetarPalavras(seq, { 8: [w("Bom,", 12, 12.3, "D"), w("eu", 12.31, 12.4, "D")] });
    assert.equal(res.palavras.length, 2);
}

// 3. Fala rápida não vira migalha: antes "Vim" (0,03 s) virava legenda sozinha por causa do CPS.
{
    const seq = { fps: FPS, tracks, cuts: [audio("a", 17, "A1", 0, 76, 80)] };
    const frase = ["Vim", "para", "dar", "uma", "consultoria", "para", "Júlia", "e", "é", "isso,", "estamos", "aqui."];
    const ts = [76.08, 76.16, 76.32, 76.41, 76.56, 76.96, 77.2, 77.51, 77.54, 78.77, 79.06, 79.33, 79.58];
    const pal = { 17: frase.map((t, i) => w(t, ts[i], ts[i + 1], "C")) };
    const cues = agruparClassico(projetarPalavras(seq, pal).palavras, regras);
    assert.equal(cues.length, 1, `uma frase de 3,5 s que cabe em 42×2 é UMA legenda: ${JSON.stringify(cues.map(texto))}`);
    assert.ok(cues[0].fim - cues[0].ini >= 1.0);
}

// 4. "Falante B" de dois vídeos diferentes são pessoas diferentes: não se juntam na mesma legenda.
{
    const seq = { fps: FPS, tracks, cuts: [audio("a", 17, "A1", 0, 10, 12), audio("b", 5, "A1", 2, 50, 54)] };
    const pal = {
        17: [w("Achei", 10.5, 10.9, "Falante B"), w("ótimo", 10.9, 11.95, "Falante B")],
        5: [w("Eu", 50.0, 50.2, "Falante B"), w("só", 50.2, 50.5, "Falante B"), w("pensei.", 50.5, 51.2, "Falante B")],
    };
    const cues = agruparClassico(projetarPalavras(seq, pal).palavras, regras);
    assert.ok(cues.every(c => new Set(c.palavras.map(p => p.video_id)).size === 1), `misturou pessoas: ${JSON.stringify(cues.map(texto))}`);
    assert.equal(cues.length, 2);
}

// 5. Gente falando junto (Luciana em A1 × Gabriel em A3): cada legenda é de UMA voz, frases
//    inteiras, e cada voz fica na sua pista enquanto a conversa cruzada durar.
{
    const seq = { fps: FPS, tracks, cuts: [audio("lu", 554, "A1", 0, 100, 112), audio("ga", 12, "A3", 1, 300, 311)] };
    const fala = (vid, spk, t0, palavras, passo = 0.32) => palavras.split(" ").map((t, i) => w(t, t0 + i * passo, t0 + i * passo + passo - 0.02, spk));
    const pal = {
        554: [...fala(554, "B", 100.2, "experimentar isso, isso amplia a minha oportunidade,"),
              ...fala(554, "B", 103.0, "meu espaço criativo, porque tudo que eu sou vem da atriz,"),
              ...fala(554, "B", 106.6, "de uma história de atriz, e, ao mesmo tempo,")],
        12: [...fala(12, "A", 300.3, "legal essa aventura de fazer o Charles."),
             ...fala(12, "A", 302.8, "Ele, num primeiro momento, como eu falei, ele poderia ser só uma cor."),
             ...fala(12, "A", 307.2, "Mas ele foi um grande desafio.")],
    };
    const cues = agruparClassico(projetarPalavras(seq, pal).palavras, regras);
    for (const c of cues) {
        assert.equal(new Set(c.palavras.map(p => p.pista)).size, 1, `legenda misturou duas vozes: "${texto(c)}"`);
        assert.ok(!c.dialogo, `fala simultânea de pistas diferentes não é diálogo com travessão: "${texto(c)}"`);
        assert.ok(c.palavras.length >= 3, `pedaço de frase solto: "${texto(c)}"`);
    }
    const pistaDe = vid => new Set(cues.filter(c => c.video_id === vid).map(c => c.pistaIndice));
    assert.deepEqual([...pistaDe(554)], [0], "Luciana (quem já falava) fica em Legendas");
    assert.deepEqual([...pistaDe(12)], [1], "Gabriel fica em Legendas 2 a conversa toda, sem saltar de pista");
    for (const p of [0, 1]) {
        const l = cues.filter(c => c.pistaIndice === p).sort((a, b) => a.ini - b.ini);
        for (let i = 1; i < l.length; i++) assert.ok(l[i].ini >= l[i - 1].fim - 1e-6, `sobreposição na pista ${p}`);
    }
    // Falando junto, uma não pode cobrir a outra: Legendas 2 no topo, Legendas 1 embaixo.
    assert.ok(cues.filter(c => c.pistaIndice === 1).every(c => c.ancora === "topo" && c.posicao === "topo"), "Legendas 2 no topo");
    assert.ok(cues.filter(c => c.pistaIndice === 0).every(c => c.ancora === "baixo"), "Legendas 1 embaixo");
    // Se Legendas 1 subiu para desviar de um GC, Legendas 2 fica embaixo (nunca as duas no topo).
    const comGc = agruparClassico(projetarPalavras(seq, pal).palavras, regras, { gcs: [[0, 30]] });
    for (const c of comGc.filter(c => c.pistaIndice === 1)) {
        const junto = comGc.filter(o => o.pistaIndice === 0 && o.ini < c.fim && c.ini < o.fim);
        assert.ok(junto.every(o => o.ancora !== c.ancora), `as duas no mesmo lugar: "${texto(c)}"`);
    }
    // Ninguém foi encurtado pela voz da outra pista (antes uma legenda ficava com 0,3 s).
    assert.ok(cues.every(c => c.fim - c.ini >= 0.8), JSON.stringify(cues.map(c => [texto(c), +(c.fim - c.ini).toFixed(2)])));

    // Karaokê: mesma separação por voz.
    const din = agruparDinamico(projetarPalavras(seq, pal).palavras, { fps: FPS });
    for (const c of din) assert.equal(new Set(c.palavras.map(p => p.t)).size >= 1 && c.fluxo !== undefined, true);
    assert.ok(din.every(c => (c.video_id === 12) === (c.pistaIndice === 1)), "karaokê: Gabriel em Legendas 2, Luciana em Legendas");
    assert.ok(din.filter(c => c.pistaIndice === 1).every(c => c.ancora === "topo"), "karaokê: Legendas 2 no topo");
}

// 6. Depois da conversa cruzada, a voz volta para Legendas (pausa >= 1,5 s).
{
    const seq = { fps: FPS, tracks, cuts: [audio("lu", 554, "A1", 0, 100, 104), audio("ga", 12, "A3", 1, 300, 310)] };
    const pal = {
        554: [w("Luciana", 100.0, 100.5, "B"), w("fala", 100.5, 101.0, "B"), w("primeiro", 101.0, 103.9, "B")],
        12: [w("Gabriel", 300.2, 300.6, "A"), w("entra", 300.6, 301.0, "A"), w("junto.", 301.0, 301.6, "A"),
             w("Agora", 306.0, 306.4, "A"), w("sozinho", 306.4, 306.9, "A"), w("aqui.", 306.9, 307.5, "A")],
    };
    const cues = agruparClassico(projetarPalavras(seq, pal).palavras, regras);
    const ga = cues.filter(c => c.video_id === 12).sort((a, b) => a.ini - b.ini);
    assert.equal(ga[0].pistaIndice, 1, "falando junto: Legendas 2");
    assert.equal(ga[ga.length - 1].pistaIndice, 0, "sozinho de novo: volta para Legendas");
}

console.log("autoteste_legenda_falas_simultaneas: 6 casos OK");
