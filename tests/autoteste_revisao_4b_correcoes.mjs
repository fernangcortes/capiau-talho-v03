// tests/autoteste_revisao_4b_correcoes.mjs — regressão dos itens 2, 3 e 4 da revisão do 4B.
import assert from "node:assert/strict";
import { estadoTitulo, palavrasKaraokeEfetivas } from "../src/ui/js/tituloRender.js";
import { mesclarRegeneracao, legendaNoEscopo } from "../src/ui/js/legendaClipes.js";

// ---------------------------------------------------------------- item 3
// Karaokê com texto editado de 3 para 4 palavras: a chave de estado precisa seguir os
// tempos redistribuídos (senão player e export nunca acendem a 4ª palavra).
{
    const clip = {
        type: "text", text: "eu sou a Virshna", in: 0, out: 3,
        legenda: { modo: "dinamica", palavras: [
            { t: "eu", i: 0, f: 1 }, { t: "sou", i: 1, f: 2 }, { t: "virginia", i: 2, f: 3 },
        ] },
    };
    const pal = palavrasKaraokeEfetivas(clip);
    assert.equal(pal.length, 4);
    assert.ok(Math.abs(pal[3].f - 3) < 1e-9, "redistribui na mesma janela");
    assert.equal(estadoTitulo(clip, 2.95).palavra, 3, "a 4ª palavra acende no fim");
    const indices = new Set();
    for (let t = 0; t < 3; t += 0.05) indices.add(estadoTitulo(clip, t).palavra);
    assert.deepEqual([...indices].sort(), [0, 1, 2, 3], "cada palavra tem o seu quadro-chave");

    // Mesmo número de palavras: tempos originais.
    const mesma = { ...clip, text: "eu sou Virshna" };
    assert.equal(estadoTitulo(mesma, 2.1).palavra, 2);
    // Título comum: as 7 chaves originais, sem `palavra`.
    assert.equal(Object.keys(estadoTitulo({ type: "text", text: "x", in: 0, out: 1 }, 0)).length, 7);
}

// ---------------------------------------------------------------- item 4
// Regenerar só IN–OUT ou só uma pista não apaga as legendas do resto.
{
    const leg = (id, ini, dur, vid, fIni, editada = false, chave = null) => ({
        id, type: "text", timeline_start: ini, in: 0, out: dur,
        legenda: { v: 1, chave: chave || `${vid}:${fIni}`, editada, orfa: false,
                   fonte: { video_id: vid, ini_s: fIni, fim_s: fIni + dur } },
    });
    const atuais = [
        { id: "gc", type: "text", text: "GC", timeline_start: 0, in: 0, out: 4 },
        leg("a_dentro", 10, 2, 551, 100),
        leg("a_fora", 30, 2, 551, 120),
        leg("ed_fora", 40, 2, 551, 130, true, "ed_fora_ch"),
        leg("b_outro_video", 11, 2, 777, 5),
    ];

    // Só IN–OUT [9, 15]: remove a_dentro e b_outro_video (meio cai na faixa), nada fora.
    const r1 = mesclarRegeneracao(atuais, [], "preservar_editadas", { inOutRange: [9, 15], fontes: null });
    assert.deepEqual(r1.removerIds.sort(), ["a_dentro", "b_outro_video"]);
    assert.deepEqual(r1.orfasIds, [], "editada fora do trecho não vira órfã");

    // Só a pista do vídeo 551, trecho de fonte [95, 125]: não toca o vídeo 777 nem 551@130.
    const r2 = mesclarRegeneracao(atuais, [], "preservar_editadas", { inOutRange: null, fontes: { "551": [[95, 125]] } });
    assert.deepEqual(r2.removerIds.sort(), ["a_dentro", "a_fora"]);
    assert.deepEqual(r2.orfasIds, []);

    // Modo substituir também respeita o escopo.
    const r3 = mesclarRegeneracao(atuais, [], "substituir", { inOutRange: [9, 15], fontes: null });
    assert.deepEqual(r3.removerIds.sort(), ["a_dentro", "b_outro_video"]);

    // Sem escopo: comportamento antigo (regenera tudo, editada sem fonte nova vira órfã).
    const r4 = mesclarRegeneracao(atuais, [], "preservar_editadas");
    assert.deepEqual(r4.removerIds.sort(), ["a_dentro", "a_fora", "b_outro_video"]);
    assert.deepEqual(r4.orfasIds, ["ed_fora"]);

    // Legenda sem fonte nunca entra num escopo por pista.
    assert.equal(legendaNoEscopo({ timeline_start: 0, in: 0, out: 1, legenda: {} }, { fontes: { "1": [[0, 9]] } }), false);
}

// ---------------------------------------------------------------- item 2
// _lerOpcoes() do diálogo "Gerar legendas" não pode lançar ReferenceError.
{
    const valores = {
        "leg-gen-mode": "dinamica", "leg-gen-lang": "pt-BR", "leg-gen-range": "in_out",
        "leg-gen-libras": "", "leg-gen-regen-mode": "substituir",
        "leg-gen-shift-frames": "2", "leg-gen-max-cps": "15",
    };
    const { LegendasUIManager } = await import("../src/ui/js/legendasUI.js");
    const Classe = LegendasUIManager;
    const inst = Object.create(Classe.prototype);
    inst.modal = {
        querySelector: (sel) => {
            const id = sel.replace(/^#/, "");
            return id in valores ? { value: valores[id], checked: true } : null;
        },
        querySelectorAll: () => [{ value: "A1" }],
    };
    const op = inst._lerOpcoes();
    assert.equal(op.regenMode, "substituir");
    assert.equal(op.modo, "dinamica");
    assert.equal(op.faixa, "in_out");
    assert.equal(op.deslocarQuadros, 2);
    assert.equal(op.maxCps, 15);
}

console.log("OK autoteste_revisao_4b_correcoes.mjs (itens 2, 3 e 4)");
