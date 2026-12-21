// tests/autoteste_legenda_linhas.mjs — Linhas da legenda clássica: 42×2, sem órfã, sem quebra extra.
// Execução: node tests/autoteste_legenda_linhas.mjs
//
// Bug de 20/12/2026 (timeline 70): "Mas a Amabel eu pensei mais um pouco / nela, / tipo, ..."
// apareceu em 3 linhas. O texto tinha 2 linhas de 42 + 36 caracteres; quem quebrava de novo
// era o DESENHO (caixa absoluta com left:50% só cresce até a borda: 960 px num quadro de 1920).
// A medida real em pixels fica em tests/test_render_legenda_largura.py (navegador de verdade).
import assert from "node:assert/strict";
import { quebrarLinhas, agruparClassico, aplicarEstiloLegenda } from "../src/ui/js/legendaAgrupamento.js";
import { montarElementoTitulo } from "../src/ui/js/tituloRender.js";

let n = 0;
const ok = (msg) => console.log(`✔ Teste ${++n}: ${msg}`);

const umaPalavra = (l) => l.trim().split(/\s+/).length === 1;

// 1. O caso real: 2 linhas de no máximo 42, a de cima com exatamente 42
{
    const txt = "Mas a Amabel eu pensei mais um pouco nela, tipo, porque ela tinha uma coisa de—";
    const l = quebrarLinhas(txt, 42, 2);
    assert.ok(l && l.length === 2, JSON.stringify(l));
    assert.ok(l.every(x => x.length <= 42), JSON.stringify(l));
    assert.ok(!l.some(umaPalavra), `órfã: ${JSON.stringify(l)}`);
    ok(`Amabel em 2 linhas (${l.map(x => x.length).join(" + ")} car.)`);
}

// 2. Órfã real da timeline 70 (29,96 s): "Bom," sozinho na linha de cima
{
    const l = quebrarLinhas("Bom, uma pincelada na minha história de ator.", 42, 2);
    assert.ok(l && l.length === 2, JSON.stringify(l));
    assert.ok(!l.some(umaPalavra), `não deveria deixar palavra sozinha: ${JSON.stringify(l)}`);
    assert.ok(l.every(x => x.length <= 42));
    assert.ok(!/\b(da|de|do|na|no|o|a|um|uma|minha)$/i.test(l[0]), `linha 1 termina em vínculo: "${l[0]}"`);
    ok(`sem órfã: ${JSON.stringify(l)}`);
}

// 3. Propriedade: se existe quebra válida sem palavra sozinha, a escolhida não tem órfã
{
    let s = 20261220;
    const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
    const lexico = ["eu", "ela", "a", "o", "casa", "pensei", "mais", "um", "pouco", "nela,", "tipo,",
        "porque", "tinha", "uma", "coisa", "de", "cinema.", "Amabel", "adolescente", "armário",
        "história", "ator.", "Bom,", "então", "quando", "chegamos", "lá", "sim.", "não,", "gente"];
    let casos = 0;
    for (let k = 0; k < 4000; k++) {
        const pal = [];
        while (pal.join(" ").length < 43 + Math.floor(rnd() * 40)) pal.push(lexico[Math.floor(rnd() * lexico.length)]);
        const txt = pal.join(" ");
        if (txt.length > 84) continue;
        const existeSemOrfa = pal.some((_, i) => i >= 2 && i <= pal.length - 2
            && pal.slice(0, i).join(" ").length <= 42 && pal.slice(i).join(" ").length <= 42);
        const l = quebrarLinhas(txt, 42, 2);
        if (!l) continue;
        assert.ok(l.length <= 2 && l.every(x => x.length <= 42), JSON.stringify(l));
        if (existeSemOrfa) {
            casos++;
            assert.ok(!l.some(umaPalavra), `órfã evitável em "${txt}": ${JSON.stringify(l)}`);
        }
    }
    assert.ok(casos > 1000, `poucos casos (${casos})`);
    ok(`${casos} textos aleatórios: nenhuma órfã quando havia alternativa`);
}

// 4. Agrupamento de ponta a ponta: nenhuma legenda com mais de 2 linhas ou linha > 42
{
    const frase = "Mas a Amabel eu pensei mais um pouco nela, tipo, porque ela tinha uma coisa de cinema que eu nunca tinha visto antes na vida.";
    const pals = frase.split(" ").map((w, i) => ({ texto: w, ini: 84 + i * 0.28, fim: 84 + i * 0.28 + 0.24,
        falante: "Suzana", conf: 1, video_id: 5, fonte_ini: i * 0.28, fonte_fim: i * 0.28 + 0.24 }));
    const cues = agruparClassico(pals, { fps: 24 });
    for (const c of cues) {
        assert.ok(c.linhas.length <= 2, JSON.stringify(c.linhas));
        assert.ok(c.linhas.every(x => x.length <= 42), JSON.stringify(c.linhas));
    }
    ok(`agrupamento: ${cues.length} legendas, todas 42×2`);
}

// 5. Desenho: a caixa da legenda tem a largura do próprio texto (max-content), limitada a 90%
//    do quadro. Sem isso o navegador limita a caixa a (100% − left) = 50% no centro.
{
    const docFalso = { createElement(tag) {
        return { tag, style: {}, dataset: {}, children: [], className: "", textContent: "",
                 appendChild(c) { this.children.push(c); return c; } };
    } };
    const leg = { id: "l", type: "text", text: "Mas a Amabel eu pensei mais um pouco nela,\ntipo, porque ela tinha uma coisa de—",
        fontFamily: "Inter", fontSize: 44, fontWeight: "600", alignment: "center", posX: 0, posY: 42,
        backgroundColor: "transparent", strokeWidth: 3, lineHeight: 1.2,
        legenda: { v: 1, modo: "classica", ancora: "baixo", posicao: "centro" } };
    for (const escala of [1, 0.5, 0.25]) {
        const el = montarElementoTitulo(docFalso, leg, 0, escala);
        assert.equal(el.style.width, "max-content", `escala ${escala}`);
        assert.equal(el.style.maxWidth, "90%");
        assert.equal(el.style.whiteSpace, "pre-wrap");
    }
    // Título comum (sem `legenda`) não muda nesta correção
    const gc = { ...leg, legenda: undefined };
    assert.equal(montarElementoTitulo(docFalso, gc, 0, 1).style.width, undefined);
    ok("caixa da legenda = largura do texto (max-content, até 90%), igual em todas as escalas");
}

// 6. Fala interrompida: travessão final do ASR ("coisa de—") vira reticências na legenda
{
    assert.equal(aplicarEstiloLegenda("de—"), "de...");
    assert.equal(aplicarEstiloLegenda("de–"), "de...");
    assert.equal(aplicarEstiloLegenda("bem-vindo"), "bem-vindo");       // hífen não muda
    assert.equal(aplicarEstiloLegenda("—Oi"), "—Oi");                    // só no fim da palavra
    const mk = (ws, t0) => ws.map((w, i) => ({ texto: w, ini: t0 + i * 0.3, fim: t0 + i * 0.3 + 0.25,
        falante: "Suzana", conf: 1, video_id: 5, fonte_ini: t0 + i * 0.3, fonte_fim: t0 + i * 0.3 + 0.25 }));
    const frase = "Mas a Amabel eu pensei mais um pouco nela, tipo, porque ela tinha uma coisa de—".split(" ");
    const cues = agruparClassico([...mk(frase, 306.7), ...mk("ela era a personificação de algo ruim.".split(" "), 315.3)], { fps: 24 });
    const todas = cues.map(c => c.linhas.join(" / "));
    assert.ok(!todas.some(t => /[—–]/.test(t)), JSON.stringify(todas));
    const alvo = cues.find(c => c.texto.includes("coisa de"));
    assert.ok(alvo && /coisa de\.\.\.$/.test(alvo.linhas[alvo.linhas.length - 1]), JSON.stringify(alvo?.linhas));
    assert.ok(alvo.linhas.every(l => l.length <= 42));
    // travessão solto como palavra separada também vira reticências coladas
    const solto = agruparClassico(mk(["uma", "coisa", "de", "—"], 10), { fps: 24 });
    assert.equal(solto[0].texto.replace(/\n/g, " "), "uma coisa de...");
    ok(`fala interrompida em reticências: ${JSON.stringify(alvo.linhas)}`);
}

console.log(`\n${n} testes de linhas de legenda passaram.`);
