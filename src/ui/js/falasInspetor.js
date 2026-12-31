// Edição por teclado das falas do Inspetor de Mídia (aba Legenda): decide o que cada tecla faz
// e em que palavra a divisão cai. Só regra, sem tela nem rede, para poder ser testado no Node.

/** Tempo para a coluna estreita das listas: "00:01:15:05" vira "01:15:05"; depois de 1 h fica inteiro. */
export function tempoCurto(timecode) {
    return timecode.startsWith("00:") ? timecode.slice(3) : timecode;
}

const PONTUACAO_COLADA = [".", ",", "!", "?", ";", ":"];

/** Texto como o banco o devolve: um espaço entre palavras e pontuação solta colada na anterior. */
export function normalizarFala(texto) {
    return String(texto ?? "").trim().replace(/\s+/g, " ").replace(/ ([.,!?;:])(?= |$)/g, "$1");
}

/**
 * O que a tecla pede dentro do texto de uma fala: "salvar" (e ir para a próxima), "dividir",
 * "cancelar", "proxima", "anterior" ou null (a tecla continua sendo do campo de texto).
 */
export function acaoDaTeclaNaFala(e, area) {
    if (e.isComposing) return null;
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.key === "Enter" && !e.shiftKey && !e.altKey) return ctrl ? "dividir" : "salvar";
    if (ctrl || e.shiftKey || e.altKey) return null;
    if (e.key === "Escape") return "cancelar";
    if (area.selectionStart !== area.selectionEnd) return null;
    // As setas primeiro andam dentro do texto; só trocam de fala quando não há mais linha para lá.
    if (e.key === "ArrowDown") return "proxima";
    if (e.key === "ArrowUp") return "anterior";
    return null;
}

/** Palavras da transcrição que formam a fala. */
export function palavrasDaFala(palavras, fala) {
    return (palavras || []).filter(p => p.speaker_id === fala.speaker_id
        && p.start_time >= fala.start_time - 0.001 && p.end_time <= fala.end_time + 0.001);
}

/**
 * Tempo da palavra em que a segunda metade começa ao dividir no cursor. No meio de uma palavra,
 * ela vai inteira para a segunda metade. Devolve null se o cursor está no começo ou no fim, ou
 * se as palavras não formam este texto.
 */
export function tempoDoCursorNaFala(texto, cursor, palavras) {
    const alvo = normalizarFala(String(texto ?? "").slice(0, cursor)).length;
    let montado = "";
    let indice = -1;
    (palavras || []).forEach((p, i) => {
        if (i > 0 && !PONTUACAO_COLADA.includes(p.word)) montado += " ";
        montado += p.word;
        if (indice < 0 && montado.length > alvo) indice = i;
    });
    if (montado !== normalizarFala(texto) || indice <= 0) return null;
    return palavras[indice].start_time;
}
