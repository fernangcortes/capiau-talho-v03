// Rascunhos de fala: texto e falante que a pessoa mudou no Inspetor de Mídia e ainda não salvou.
// O editor é refeito a cada recarga (realinhar, salvar outra fala, dividir); aqui eles são
// recolhidos antes e devolvidos à mesma fala depois, para nada digitado sumir sem aviso.

// A fala pode andar um pouco ao realinhar; além disto, um texto igual é outra fala ("Sim.").
const DESLOCAMENTO_MAX_S = 5;

/** Lê os blocos do editor e devolve só os que têm mudança não salva. */
export function coletarRascunhosDeFala(container) {
    const rascunhos = [];
    if (!container || typeof container.querySelectorAll !== "function") return rascunhos;
    container.querySelectorAll(".inspector-dialogue-block").forEach(block => {
        const original = block._fala;
        const area = block.querySelector(".txt-dialogue-text");
        if (!original || !area || block.dataset.salvo === "1") return;
        const select = block.querySelector(".sel-dialogue-speaker");
        const novo = block.querySelector(".input-new-speaker");
        const falante = select && select.style.display === "none"
            ? (novo?.value || "").trim()
            : (select?.value || "");
        const mudouTexto = area.value !== area.defaultValue;
        const mudouFalante = Boolean(falante) && falante !== "_new_" && falante !== String(original.speaker_id);
        if (!mudouTexto && !mudouFalante) return;
        rascunhos.push({
            texto: mudouTexto ? area.value : null,
            falante: mudouFalante ? falante : null,
            original: {
                text: original.text,
                speaker_id: original.speaker_id,
                start_time: Number(original.start_time)
            }
        });
    });
    return rascunhos;
}

/**
 * Casa cada rascunho com a fala recarregada de mesmo texto e falante, a mais próxima no tempo.
 * Devolve `{ porIndice: Map<índice, rascunho>, orfaos: rascunho[] }`; órfão é o rascunho cuja
 * fala mudou ou sumiu (ex.: foi dividida) e que precisa ser mostrado à parte.
 */
export function casarRascunhosDeFala(rascunhos, dialogues) {
    const porIndice = new Map();
    const orfaos = [];
    for (const r of rascunhos || []) {
        let melhor = -1;
        let menor = Infinity;
        (dialogues || []).forEach((d, i) => {
            if (porIndice.has(i) || d.text !== r.original.text || d.speaker_id !== r.original.speaker_id) return;
            const dist = Math.abs(Number(d.start_time) - r.original.start_time);
            if (dist <= DESLOCAMENTO_MAX_S && dist < menor) {
                menor = dist;
                melhor = i;
            }
        });
        if (melhor >= 0) porIndice.set(melhor, r);
        else orfaos.push(r);
    }
    return { porIndice, orfaos };
}

/** Devolve o rascunho ao bloco recém-criado. */
export function aplicarRascunhoDeFala(block, rascunho) {
    if (!block || !rascunho) return;
    const area = block.querySelector(".txt-dialogue-text");
    if (area && rascunho.texto !== null) area.value = rascunho.texto;
    if (rascunho.falante === null) return;
    const select = block.querySelector(".sel-dialogue-speaker");
    const novo = block.querySelector(".input-new-speaker");
    if (!select) return;
    if (Array.from(select.options).some(o => o.value === rascunho.falante)) {
        select.value = rascunho.falante;
    } else if (novo) {
        select.value = "_new_";
        select.style.display = "none";
        novo.style.display = "block";
        novo.value = rascunho.falante;
    }
}
