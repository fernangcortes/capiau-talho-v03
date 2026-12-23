// tests/autoteste_legenda_clipes.mjs — Conversão, regeneração preservando editadas e órfãs (E3).
import assert from "node:assert/strict";
import { cuesParaClipes, mesclarRegeneracao } from "../src/ui/js/legendaClipes.js";

const cue = (ini, fim, texto, chave, extra = {}) => ({
    ini, fim, linhas: texto.split("\n"), texto,
    video_id: 551, fonte_ini: ini, fonte_fim: fim,
    falante: "Thiago", min_conf: 0.95, chave,
    posicao: "centro", ancora: "baixo", pistaIndice: 0,
    ...extra,
});

// 1. cuesParaClipes gera bloco legenda sem keyframes de fade
{
    const clipes = cuesParaClipes([
        cue(1.0, 3.0, "Primeira\nlinha", "551:1000:3000"),
        cue(3.2, 5.0, "Segunda", "551:3200:5000", { modo: "dinamica", palavras: [{ t: "Segunda", i: 0, f: 0.8 }] }),
    ], { fps: 24 });
    assert.equal(clipes.length, 2);
    assert.deepEqual(clipes[0].keyframes, {}, "sem fade");
    assert.equal(clipes[0].legenda.palavras, undefined, "clássica não guarda palavras");
    assert.equal(clipes[0].legenda.ancora, "baixo");
    assert.equal(clipes[1].legenda.palavras.length, 1, "dinâmica guarda palavras");
    assert.equal(clipes[1].legenda.cores.ativa, "#facc15");
}

// 2. mesclarRegeneracao preserva editadas, marca órfãs e nunca toca GC sem `legenda`
{
    const atuais = [
        { id: "gc_1", type: "text", textCategory: "lower_third", text: "Thiago Moisés", timeline_start: 0, in: 0, out: 4 },
        { id: "leg_ed", type: "text", text: "Editada!", timeline_start: 1.0, in: 0, out: 2.0, legenda: { v: 1, chave: "551:1000:3000", editada: true, orfa: false } },
        { id: "leg_orfa", type: "text", text: "Fonte sumiu", timeline_start: 10.0, in: 0, out: 2.0, legenda: { v: 1, chave: "551:10000:12000", editada: true, orfa: false } },
        { id: "leg_auto", type: "text", text: "Auto antiga", timeline_start: 4.0, in: 0, out: 2.0, legenda: { v: 1, chave: "551:4000:6000", editada: false, orfa: false } },
    ];
    const novos = cuesParaClipes([
        cue(1.0, 3.0, "Nova versão colidindo", "551:1000:3000"),
        cue(4.0, 6.0, "Nova versão livre", "551:4000:6000"),
    ]);
    const res = mesclarRegeneracao(atuais, novos, "preservar_editadas");
    assert.deepEqual(res.removerIds, ["leg_auto"], "só remove não-editadas e nunca toca gc_1");
    assert.equal(res.adicionar.length, 1, "não adiciona nova onde editada tem mesma chave");
    assert.equal(res.adicionar[0].legenda.chave, "551:4000:6000");
    assert.deepEqual(res.orfasIds, ["leg_orfa"], "marca órfã quando fonte saiu");
}

// 3. modo substituir troca todas as legendas mas ainda preserva gc_1
{
    const atuais = [
        { id: "gc_1", type: "text", text: "GC" },
        { id: "leg_ed", type: "text", text: "Ed", legenda: { v: 1, chave: "1", editada: true } },
    ];
    const res = mesclarRegeneracao(atuais, [], "substituir");
    assert.deepEqual(res.removerIds, ["leg_ed"]);
}

// 4. legenda importada de outro editor nunca sai; a gerada no mesmo idioma não entra em cima dela
{
    const importada = (id, idioma, extra = {}) => ({
        id, type: "text", text: "Vinda do Final Cut", timeline_start: 1, in: 0, out: 2,
        legenda: { fonte: null, chave: "", idioma, editada: true, origem: "importada", ...extra },
    });
    const gerada = { id: "g", type: "text", text: "Gerada", timeline_start: 1, in: 0, out: 2, legenda: { chave: "551:9:9", editada: false } };
    const novos = cuesParaClipes([cue(1.5, 2.5, "Em cima", "551:1:1"), cue(6, 7, "Livre", "551:2:2")], { fps: 24, idioma: "pt-BR" });
    for (const modo of ["preservar_editadas", "substituir"]) {
        for (const editada of [true, false]) {
            const m = mesclarRegeneracao([importada("i", "pt", { editada }), gerada], novos, modo);
            assert.deepEqual(m.removerIds, ["g"], `${modo}: só a gerada sai`);
            assert.deepEqual(m.adicionar.map(c => c.text), ["Livre"], modo);
            assert.equal(m.barradasPorImportada, 1);
            assert.ok(!m.orfasIds.includes("i"), "importada não tem fala de origem, então não fica órfã");
        }
        const outra = mesclarRegeneracao([importada("i", "en"), gerada], novos, modo);
        assert.deepEqual([outra.removerIds, outra.adicionar.length, outra.barradasPorImportada], [["g"], 2, 0], "outro idioma convive");
    }
}

console.log("OK autoteste_legenda_clipes.mjs (4 blocos)");
