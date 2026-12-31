// ======================================================================
// Autoteste: falas em uma linha fora do Inspetor (aba Falas, Vocabulário, capítulos e Busca)
// Execução: node tests/autoteste_falas_uma_linha.mjs
// ======================================================================
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tempoCurto } from "../src/ui/js/falasInspetor.js";
import { renderVocabularioBar } from "../src/ui/js/vocabularioUI.js";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ler = (...p) => readFileSync(path.join(raiz, ...p), "utf8");

// 1. Tempo curto: a hora só some quando é zero
assert.equal(tempoCurto("00:01:15:05"), "01:15:05");
assert.equal(tempoCurto("01:05:43:10"), "01:05:43:10", "depois de 1 h a hora continua à vista");

// 2. Vocabulário nasce recolhido e, aberto pelo usuário, continua aberto só naquele vídeo
{
    const suspeita = { start_time: 52.28, end_time: 52.6, antes: "Juliane", depois: "Julianne" };
    const dados = () => ({ aplicadas: [], sugeridas: [suspeita], desfeitas: [] });
    const faixa = () => {
        let clicar;
        return {
            innerHTML: "",
            get aberta() { return /<details class="vocab-bar" open>/.test(this.innerHTML); },
            clicar() { clicar({ currentTarget: { parentElement: { open: this.aberta } } }); },
            querySelectorAll: () => [],
            querySelector: (s) => s === ".vocab-bar-summary" ? { addEventListener: (_, f) => { clicar = f; } } : null
        };
    };
    const desenhar = async (video, el = faixa()) => {
        await renderVocabularioBar(el, video, { dadosPrecarregados: dados() });
        return el;
    };
    const el = await desenhar(5);
    assert.equal(el.aberta, false, "com nome suspeito, ainda nasce recolhido");
    assert.match(el.innerHTML, /1 nome/, "a linha do topo conta os nomes suspeitos");
    el.clicar();
    assert.equal((await desenhar(5, el)).aberta, true, "redesenhar depois de uma decisão não fecha");
    assert.equal((await desenhar(57)).aberta, false, "outro vídeo começa recolhido");
    el.clicar();
    assert.equal((await desenhar(5)).aberta, false, "fechado pelo usuário, continua fechado");
}

// 3. O ícone do botão de inserir existe no Font Awesome gratuito (o anterior era só do pago e sumia)
for (const f of ["panels.js", "main.js", "library.js"]) {
    assert.ok(!ler("src", "ui", "js", f).includes("fa-arrow-down-to-bracket"), `${f} sem ícone que não aparece`);
}

console.log("✅ autoteste_falas_uma_linha: tudo certo");
