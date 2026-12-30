// tests/autoteste_4g_legendas_vocabulario.mjs — Cobertura UI/helpers do bloco 4G.3/4G.4.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { avaliarCue } from "../src/ui/js/legendaAvisos.js";
import { formatarResumoVocabulario, vincularSuspeitasAoCue } from "../src/ui/js/vocabularioUI.js";

// 1. NOME_SUSPEITO em avaliarCue
{
    const avs = avaliarCue({
        ini: 0,
        fim: 3,
        linhas: ["Oi Tiago"],
        nomes_suspeitos: [{ start_time: 0.5, end_time: 1.0, antes: "Tiago", depois: "Thiago", nivel: "warn", motivo: "grafia" }],
    });
    const hit = avs.find(a => a.codigo === "NOME_SUSPEITO");
    assert.ok(hit, "avaliarCue deve emitir NOME_SUSPEITO");
    assert.equal(hit.nivel, "warn");
    assert.ok(hit.mensagem.includes("Tiago") && hit.mensagem.includes("Thiago"));

    const sem = avaliarCue({ ini: 0, fim: 3, linhas: ["Oi Thiago"], nomes_suspeitos: [] });
    assert.ok(!sem.some(a => a.codigo === "NOME_SUSPEITO"));
}

// 2. formatarResumoVocabulario
{
    const r0 = formatarResumoVocabulario({});
    assert.equal(r0.totalAplicadas, 0);
    assert.equal(r0.totalSugeridas, 0);
    assert.ok(r0.texto.includes("Nenhuma"));

    const r1 = formatarResumoVocabulario({
        aplicadas: [{ id: 1 }, { id: 2 }],
        sugeridas: [{ antes: "a", depois: "b" }],
    });
    assert.equal(r1.totalAplicadas, 2);
    assert.equal(r1.totalSugeridas, 1);
    assert.ok(r1.texto.includes("2 correções aplicadas"));
    assert.ok(r1.texto.includes("1 nome suspeito"));
}

// 3. vincularSuspeitasAoCue
{
    const cue = {
        ini: 10.0,
        fim: 13.0,
        palavras: [
            { video_id: 7, fonte_ini: 1.0, fonte_fim: 1.5, texto: "Oi" },
            { video_id: 7, fonte_ini: 1.5, fonte_fim: 2.0, texto: "Tiago" },
        ],
    };
    const mapa = {
        "7": [
            { start_time: 1.52, end_time: 1.98, antes: "Tiago", depois: "Thiago", nivel: "warn", motivo: "grafia" },
            { start_time: 9.0, end_time: 9.5, antes: "Maria", depois: "Márcia", nivel: "warn", motivo: "grafia" },
        ],
    };
    const linked = vincularSuspeitasAoCue(cue, mapa);
    assert.equal(linked.length, 1);
    assert.equal(linked[0].antes, "Tiago");
    assert.equal(linked[0].video_id, 7);

    // Sem sobreposição / sem vídeo
    assert.deepEqual(vincularSuspeitasAoCue({ palavras: [{ video_id: 9, fonte_ini: 0, fonte_fim: 1 }] }, mapa), []);
}

// 4. api.js tem os 6 métodos de vocabulário e regras de estilo
{
    const apiSrc = readFileSync(new URL("../src/ui/js/api.js", import.meta.url), "utf8");
    for (const metodo of [
        "fetchVocabularioCorrecoesVideo",
        "desfazerCorrecaoVocabulario",
        "decidirNomeSuspeito",
        "confirmarRegraVocabulario",
        "fetchRegrasEstiloLegenda",
        "saveRegrasEstiloLegenda",
    ]) {
        assert.ok(apiSrc.includes(`static ${metodo}(`), `api.js precisa de ${metodo}`);
    }
    assert.ok(apiSrc.includes("/api/vocabulario/video/"));
    assert.ok(apiSrc.includes("/api/vocabulario/decidir"));
    assert.ok(apiSrc.includes("/api/vocabulario/regras/confirmar"));
    assert.ok(apiSrc.includes("/api/vocabulario/regras-estilo"));
}

// 5. vocabularioUI.js e legendasUI.js têm as 4 ações, Desfazer, data-tooltip e zero title= nativo
{
    const vocabSrc = readFileSync(new URL("../src/ui/js/vocabularioUI.js", import.meta.url), "utf8");
    const legSrc = readFileSync(new URL("../src/ui/js/legendasUI.js", import.meta.url), "utf8");
    for (const [nome, src] of [["vocabularioUI.js", vocabSrc], ["legendasUI.js", legSrc]]) {
        for (const acao of ["trocar_aqui", "trocar_todas", "manter", "nao_e_nome"]) {
            assert.ok(src.includes(acao), `${nome} deve conter ação ${acao}`);
        }
        assert.ok(src.includes("Desfazer"), `${nome} deve conter botão Desfazer`);
        assert.ok(src.includes("data-tooltip="), `${nome} deve usar data-tooltip`);
        assert.ok(!/\btitle\s*=/.test(src), `${nome} não deve usar atributo title= nativo`);
        assert.ok(src.includes("propor_regra"), `${nome} deve tratar propor_regra inline`);
    }
    assert.ok(legSrc.includes("compilarRegrasEstilo"), "legendasUI.js deve importar compilarRegrasEstilo");
    assert.ok(legSrc.includes("regras_estilo"), "legendasUI.js deve repassar regras_estilo");
    assert.ok(legSrc.includes("fetchRegrasEstiloLegenda"), "legendasUI.js deve buscar regras de estilo");
    assert.ok(legSrc.includes("vincularSuspeitasAoCue"), "legendasUI.js deve vincular suspeitas aos cues");
}

// 6. entities.js tem opção referencia
{
    const entSrc = readFileSync(new URL("../src/ui/js/entities.js", import.meta.url), "utf8");
    assert.ok(entSrc.includes('value="referencia"'));
    assert.ok(entSrc.includes('referencia: "Referência"'));
}

// 7. index.html tem caixas dentro de #subtitle-generator-modal e styles.css tem bloco 4G
{
    const html = readFileSync(new URL("../src/ui/index.html", import.meta.url), "utf8");
    assert.ok(html.includes('id="leg-gen-vocabulario-box"'));
    assert.ok(html.includes('id="leg-gen-estilo-box"'));
    const css = readFileSync(new URL("../src/ui/styles.css", import.meta.url), "utf8");
    assert.ok(css.includes("/* === 4G: Vocabulário e Nomes Suspeitos === */"));
}

console.log("OK autoteste_4g_legendas_vocabulario.mjs (4G.3/4G.4 UI + helpers)");
