// tests/autoteste_legenda_agrupamento.mjs — Propriedades (1000 fluxos), regras e golden PT-BR (E1/E6).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { agruparClassico, agruparDinamico, quebrarLinhas } from "../src/ui/js/legendaAgrupamento.js";
import { avaliarCue } from "../src/ui/js/legendaAvisos.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 1. Quebra PT-BR não separa artigo+substantivo / preposição / [Nome]
{
    const l = quebrarLinhas("Eu cheguei aqui em 1982 e nunca mais saí da casa", 30, 2);
    assert.ok(l && l.length === 2);
    assert.ok(l[0].length <= 30 && l[1].length <= 30);
    assert.ok(!/\b(da|de|do|o|a|um|uma)$/i.test(l[0]), `não deveria terminar linha 1 em artigo/preposição: "${l[0]}"`);
}

// 2. Snap a corte de vídeo, emenda <0,5 s e desvio de GC ao topo
{
    const pal = [
        { texto: "Bom", ini: 2.05, fim: 2.40, falante: "A", conf: 0.99, video_id: 1, fonte_ini: 2.05, fonte_fim: 2.40 },
        { texto: "dia.", ini: 2.41, fim: 3.10, falante: "A", conf: 0.99, video_id: 1, fonte_ini: 2.41, fonte_fim: 3.10 },
        { texto: "Tudo", ini: 4.10, fim: 4.50, falante: "A", conf: 0.99, video_id: 1, fonte_ini: 4.10, fonte_fim: 4.50 },
        { texto: "bem?", ini: 4.51, fim: 5.00, falante: "A", conf: 0.99, video_id: 1, fonte_ini: 4.51, fonte_fim: 5.00 },
    ];
    const cues = agruparClassico(pal, { fps: 24, snap_cortes: true, desviar_gcs: true }, { cortesVideo: [2.0], gcs: [[3.9, 6.0]] });
    assert.ok(cues.length === 2);
    assert.ok(Math.abs(cues[0].ini - 2.0) < 1e-3, `snap entrada esperado 2.0, obteve ${cues[0].ini}`);
    assert.equal(cues[1].posicao, "topo", "GC no intervalo deve jogar legenda para o topo");
    assert.equal(cues[1].ancora, "topo");
    const gap = cues[1].ini - cues[0].fim;
    assert.ok(gap >= (2 / 24) - 0.002, `gap >= 2 quadros (${gap})`);
}

// 3. Zona de Libras (dir -> 42%, esq -> 58%)
{
    const pal = [{ texto: "Acessibilidade.", ini: 1.0, fim: 2.0, falante: "A", conf: 0.95, video_id: 1, fonte_ini: 1, fonte_fim: 2 }];
    const cDir = agruparClassico(pal, { libras_padrao: "dir" });
    const cEsq = agruparClassico(pal, { libras_padrao: "esq" });
    assert.equal(cDir[0].posicao, "dir");
    assert.equal(cEsq[0].posicao, "esq");
}

// 4. Diálogo com travessão em falas sobrepostas / troca curta
{
    const pal = [
        { texto: "Oi,", ini: 1.0, fim: 1.3, falante: "Bee", conf: 0.99, video_id: 1, fonte_ini: 1.0, fonte_fim: 1.3, overlapping: true },
        { texto: "tudo", ini: 1.31, fim: 1.5, falante: "Bee", conf: 0.99, video_id: 1, fonte_ini: 1.31, fonte_fim: 1.5, overlapping: true },
        { texto: "bem?", ini: 1.51, fim: 1.8, falante: "Bee", conf: 0.99, video_id: 1, fonte_ini: 1.51, fonte_fim: 1.8, overlapping: true },
        { texto: "Tudo", ini: 1.75, fim: 2.0, falante: "Nina", conf: 0.99, video_id: 1, fonte_ini: 1.75, fonte_fim: 2.0, overlapping: true },
        { texto: "ótimo!", ini: 2.01, fim: 2.4, falante: "Nina", conf: 0.99, video_id: 1, fonte_ini: 2.01, fonte_fim: 2.4, overlapping: true },
    ];
    const cues = agruparClassico(pal, { dialogo_travessao: true });
    assert.equal(cues.length, 1);
    assert.equal(cues[0].dialogo, true);
    assert.deepEqual(cues[0].linhas, ["- Oi, tudo bem?", "- Tudo ótimo!"]);
}

// 5. Fallback para Legendas 2 quando sobreposição longa não cabe em travessão
{
    const longoA = "Explicando processo da maquiagem especial no set".split(" "); // > 40 chars
    const longoB = "Enquanto equipe posicionava refletores maiores".split(" ");    // > 40 chars
    const pal = [
        ...longoA.map((t, i) => ({ texto: t, ini: 1.0 + i * 0.45, fim: 1.0 + i * 0.45 + 0.40, falante: "A", conf: 0.9, video_id: 1, fonte_ini: 1.0 + i * 0.45, fonte_fim: 1.0 + i * 0.45 + 0.40, overlapping: true })),
        ...longoB.map((t, i) => ({ texto: t, ini: 3.6 + i * 0.45, fim: 3.6 + i * 0.45 + 0.40, falante: "B", conf: 0.9, video_id: 1, fonte_ini: 3.6 + i * 0.45, fonte_fim: 3.6 + i * 0.45 + 0.40, overlapping: true })),
    ];
    const cues = agruparClassico(pal, { dialogo_travessao: true });
    assert.ok(cues.some(c => c.pistaIndice === 1), `sobreposição longa deve ir para pista 2 (Legendas 2): ${JSON.stringify(cues.map(c => ({ p: c.pistaIndice, d: c.dialogo, l: c.linhas })))}`);
}

// 6. Propriedades em 1 000 fluxos aleatórios com semente fixa
{
    let seed = 4219;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };
    const vocab = ["eu", "acho", "que", "o", "filme", "foi", "feito", "com", "muita", "dedicação,", "mas", "também", "teve", "desafios.", "a", "equipe", "trabalhou", "bastante!"];
    for (let trial = 0; trial < 1000; trial++) {
        const n = 5 + Math.floor(rnd() * 35);
        let t = rnd() * 5;
        const pals = [];
        for (let i = 0; i < n; i++) {
            const dur = 0.14 + rnd() * 0.35;
            pals.push({
                texto: vocab[Math.floor(rnd() * vocab.length)],
                ini: t,
                fim: t + dur,
                falante: rnd() > 0.85 ? "B" : "A",
                conf: 0.9,
                video_id: 1,
                fonte_ini: t,
                fonte_fim: t + dur,
            });
            t += dur + (rnd() > 0.85 ? 0.9 : rnd() * 0.12);
        }
        const cues = agruparClassico(pals, { fps: 24 });
        const totalPalavrasSaida = cues.reduce((s, c) => s + c.palavras.length, 0);
        assert.equal(totalPalavrasSaida, pals.length, `conservação falhou no trial ${trial}`);
        for (let pIdx = 0; pIdx < 2; pIdx++) {
            const lista = cues.filter(c => c.pistaIndice === pIdx);
            for (let i = 0; i < lista.length; i++) {
                const c = lista[i];
                const prox = lista[i + 1] || null;
                assert.ok(c.linhas.length <= 2, `>2 linhas no trial ${trial}`);
                for (const ln of c.linhas) assert.ok(ln.length <= 42, `linha >42 no trial ${trial}: ${ln}`);
                assert.ok(c.fim - c.ini <= 7.05, `dur >7s no trial ${trial}`);
                if (prox) assert.ok(prox.ini - c.fim >= (2 / 24) - 0.005, `gap <2q no trial ${trial}`);
                const avs = avaliarCue(c, prox, { fps: 24 });
                const cps = (c.texto.length) / Math.max(0.01, c.fim - c.ini);
                if (cps > 17.5) assert.ok(avs.some(a => a.codigo === "CPS_ALTO"), `CPS ${cps.toFixed(1)} sem aviso`);
            }
        }
    }
}

// 7. Golden PT-BR com 3 trechos reais de Making of Monstro (videos 551, 17, 8)
{
    const fixturePath = path.join(__dirname, "fixtures", "legendas_golden_ptbr.json");
    const raw = JSON.parse(fs.readFileSync(fixturePath, "utf-8"));
    for (const [vid, words] of Object.entries(raw)) {
        const pals = words.map(w => ({
            texto: w.word,
            ini: w.start_time,
            fim: Math.max(w.start_time, w.end_time),
            falante: w.speaker_id || "Falante",
            conf: w.confidence ?? 1.0,
            video_id: Number(vid),
            fonte_ini: w.start_time,
            fonte_fim: Math.max(w.start_time, w.end_time),
        }));
        const cues = agruparClassico(pals, { fps: 24 });
        assert.ok(cues.length >= 2, `golden vídeo ${vid} deve gerar >=2 legendas`);
        for (const c of cues) {
            assert.ok(c.linhas.length <= 2, `golden ${vid} <=2 linhas`);
            assert.ok(c.texto.trim().length > 0, `golden ${vid} não vazio`);
        }
    }
}

// 8. Agrupamento dinâmico (karaokê) — até 4 palavras, sem sobreposição, início >= 0.1 s
{
    const pals = [
        { texto: "Eu", ini: 0.0, fim: 0.2, falante: "A", conf: 1, video_id: 1, fonte_ini: 0, fonte_fim: 0.2 },
        { texto: "fui", ini: 0.21, fim: 0.4, falante: "A", conf: 1, video_id: 1, fonte_ini: 0.21, fonte_fim: 0.4 },
        { texto: "ao", ini: 0.41, fim: 0.5, falante: "A", conf: 1, video_id: 1, fonte_ini: 0.41, fonte_fim: 0.5 },
        { texto: "cinema", ini: 0.51, fim: 0.9, falante: "A", conf: 1, video_id: 1, fonte_ini: 0.51, fonte_fim: 0.9 },
        { texto: "ontem.", ini: 0.95, fim: 1.4, falante: "A", conf: 1, video_id: 1, fonte_ini: 0.95, fonte_fim: 1.4 },
    ];
    const cues = agruparDinamico(pals, { fps: 24 });
    assert.equal(cues.length, 2);
    assert.ok(cues[0].ini >= 0.1 - 1e-3, "primeira legenda nunca começa em 0 s");
    assert.equal(cues[0].palavras.length, 4);
    assert.equal(cues[1].palavras.length, 1);
    assert.ok(cues[0].fim <= cues[1].ini);
    assert.ok(cues[0].fontSize >= 52 && cues[0].fontSize <= 72);
}

console.log("OK autoteste_legenda_agrupamento.mjs (1000 fluxos + golden PT-BR + dinâmico)");
