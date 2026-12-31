// ======================================================================
// Autoteste: edição de falas na aba Legenda do Inspetor de Mídia
// (teclado, divisão no cursor, marca de não salvo e fila de gravação)
// Execução: node tests/autoteste_falas_inspetor.mjs
// ======================================================================
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { acaoDaTeclaNaFala, normalizarFala, palavrasDaFala, tempoDoCursorNaFala } from "../src/ui/js/falasInspetor.js";
import { casarRascunhosDeFala, mudancaDaFala, marcarFalaSalva, desfazerFala } from "../src/ui/js/rascunhosFala.js";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ler = (...p) => readFileSync(path.join(raiz, ...p), "utf8");

// 1. Teclado: só estas teclas saem do comportamento normal do campo
{
    const area = { selectionStart: 3, selectionEnd: 3, value: "Olá, pessoal" };
    const t = (key, mod = {}) => acaoDaTeclaNaFala({ key, ...mod }, area);
    assert.equal(t("Enter"), "salvar");
    assert.equal(t("Enter", { ctrlKey: true }), "dividir");
    assert.equal(t("Enter", { shiftKey: true }), null);
    assert.equal(t("Enter", { isComposing: true }), null, "acento em composição não salva");
    assert.equal(t("Escape"), "cancelar");
    assert.equal(t("ArrowDown"), "proxima");
    assert.equal(t("ArrowUp"), "anterior");
    assert.equal(t("ArrowDown", { shiftKey: true }), null, "Shift+seta seleciona texto");
    for (const [k, m] of [["z", { ctrlKey: true }], ["s", { ctrlKey: true }], ["Delete", {}], ["a", {}], [" ", {}]]) assert.equal(t(k, m), null);
    area.selectionEnd = 8;
    assert.equal(t("ArrowDown"), null, "com seleção, a seta é do campo");
    console.log("✔ 1 passou: teclado da fala.");
}

// 2. Divisão no cursor
{
    const fala = { speaker_id: "A", start_time: 1, end_time: 3 };
    const palavras = palavrasDaFala([
        { word: "Antes", start_time: 0.2, end_time: 0.9, speaker_id: "A" },
        { word: "Olá", start_time: 1, end_time: 1.4, speaker_id: "A" },
        { word: ",", start_time: 1.4, end_time: 1.4, speaker_id: "A" },
        { word: "Eco", start_time: 1.5, end_time: 1.6, speaker_id: "B" },
        { word: "meu", start_time: 1.8, end_time: 2.1, speaker_id: "A" },
        { word: "amigo.", start_time: 2.2, end_time: 3, speaker_id: "A" }
    ], fala);
    assert.deepEqual(palavras.map(p => p.word), ["Olá", ",", "meu", "amigo."], "só as palavras da fala e do falante");
    const texto = "Olá, meu amigo.";
    const em = c => tempoDoCursorNaFala(texto, c, palavras);
    assert.equal(em(4), 1.8, "logo depois da vírgula");
    assert.equal(em(5), 1.8, "antes de 'meu'");
    assert.equal(em(8), 2.2, "no fim de 'meu'");
    assert.equal(em(11), 2.2, "no meio de 'amigo.' leva a palavra inteira");
    assert.equal(em(0), null);
    assert.equal(em(texto.length), null);
    assert.equal(tempoDoCursorNaFala("  Olá,   meu amigo. ", 9, palavras), 1.8, "espaço sobrando não desloca");
    assert.equal(tempoDoCursorNaFala("Olá, minha amiga.", 5, palavras), null, "texto diferente das palavras não divide");
    assert.equal(normalizarFala("  Olá , meu\n amigo .  "), "Olá, meu amigo.");
    console.log("✔ 2 passou: a divisão cai na palavra do cursor.");
}

// 3. O que conta como não salvo
{
    const opcoes = ["A", "B", "_new_"].map(value => ({ value }));
    const bloco = (text) => {
        const el = {
            ".txt-dialogue-text": { value: text, defaultValue: text },
            ".sel-dialogue-speaker": { value: "A", style: {}, options: opcoes },
            ".input-new-speaker": { value: "", style: { display: "none" } }
        };
        return { _fala: { text, speaker_id: "A", start_time: 1 }, querySelector: s => el[s], el };
    };
    const limpa = { texto: null, falante: null };
    const b = bloco("Ola pessoal");
    const area = b.el[".txt-dialogue-text"];
    assert.deepEqual(mudancaDaFala(b), limpa);
    area.value = "Ola  pessoal ";
    assert.deepEqual(mudancaDaFala(b), limpa, "espaço a mais não é mudança");
    area.value = "Olá, pessoal";
    b.el[".sel-dialogue-speaker"].value = "B";
    assert.deepEqual(mudancaDaFala(b), { texto: "Olá, pessoal", falante: "B" });

    // Continuou digitando enquanto gravava: só o que veio depois segue não salvo.
    area.value = "Olá, pessoal!!";
    marcarFalaSalva(b, { text: "Olá, pessoal", speaker_id: "B", start_time: 1 });
    assert.deepEqual(mudancaDaFala(b), { texto: "Olá, pessoal!!", falante: null });
    desfazerFala(b);
    assert.equal(area.value, "Olá, pessoal");
    assert.deepEqual(mudancaDaFala(b), limpa);

    // Dividir uma fala renomeia as seguintes do mesmo falante: o rascunho delas não pode virar órfão.
    const r = [{ texto: "x", falante: null, original: { text: "Sim.", speaker_id: "A", start_time: 9 } }];
    const fala = (start_time, speaker_id) => ({ text: "Sim.", start_time, speaker_id });
    assert.deepEqual([...casarRascunhosDeFala(r, [fala(9, "A_2")]).porIndice.keys()], [0]);
    assert.equal(casarRascunhosDeFala(r, [fala(10, "B")]).orfaos.length, 1, "outro falante, noutro tempo, é outra fala");
    console.log("✔ 3 passou: marca de não salvo, gravação em andamento e desfazer.");
}

// 4. Fila de gravação: em ordem, uma por vez, e uma recarga só no fim
{
    const fonte = ler("src", "ui", "js", "library.js");
    const corpo = fonte.match(/ {4}_naFilaDeFalas\(video, tarefa\) \{[\s\S]*?\r?\n {4}\}/)[0];
    const Fila = new Function(`return class { ${corpo} async _recarregarAposMudarFala(v) { this.log.push("recarrega " + v.id); } }`)();
    const f = new Fila();
    f.log = [];
    const passo = (nome, ms, r = true) => f._naFilaDeFalas({ id: 7 }, async () => {
        f.log.push("+" + nome);
        await new Promise(ok => setTimeout(ok, ms));
        f.log.push("-" + nome);
        if (r === "erro") throw new Error(nome);
        return r;
    });
    const avisar = console.warn;
    console.warn = () => {};
    const res = await Promise.allSettled([passo("a", 15), passo("b", 1, "erro"), passo("c", 1)]);
    console.warn = avisar;
    assert.deepEqual(f.log, ["+a", "-a", "+b", "-b", "+c", "-c", "recarrega 7"]);
    assert.deepEqual(res.map(r => r.status), ["fulfilled", "rejected", "fulfilled"], "um erro não trava a fila");
    f.log.length = 0;
    await passo("d", 1, false);
    assert.deepEqual(f.log, ["+d", "-d"], "sem mudança não recarrega");
    console.log("✔ 4 passou: fila de gravação.");
}

// 5. Layout: linha sem caixa, altura pelo texto, formato estreito e sem alert() nas falas
{
    const css = ler("src", "ui", "styles.css");
    const js = ler("src", "ui", "js", "library.js");
    assert.ok(/field-sizing: content/.test(css) && /@container \(max-width: 430px\)/.test(css));
    assert.ok(/\.inspector-dialogue-block\.nao-salva \{/.test(css));
    const trecho = js.slice(js.indexOf("_naFilaDeFalas(video, tarefa)"), js.indexOf("async loadInspectorDialogue(video)"));
    assert.ok(trecho.length > 1000 && !/\balert\(/.test(trecho), "avisos das falas não travam a tela");
    console.log("✔ 5 passou: layout e avisos.");
}

console.log("\n=== AUTOTESTE FALAS DO INSPETOR CONCLUÍDO COM SUCESSO ===");
