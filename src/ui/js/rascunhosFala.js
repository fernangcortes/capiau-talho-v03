// Rascunhos de fala: texto e falante que a pessoa mudou no Inspetor de Mídia e ainda não salvou.
// O editor é refeito a cada recarga (realinhar, salvar outra fala, dividir); aqui eles são
// recolhidos antes e devolvidos à mesma fala depois, para nada digitado sumir sem aviso.
import { normalizarFala } from "./falasInspetor.js";

// A fala pode andar um pouco ao realinhar; além disto, um texto igual é outra fala ("Sim.").
const DESLOCAMENTO_MAX_S = 5;
// Dividir uma fala renomeia as seguintes do mesmo falante: texto igual no mesmo lugar ainda é a mesma fala.
const DESLOCAMENTO_MAX_OUTRO_FALANTE_S = 0.1;

/** Falante que o bloco mostra agora: o da lista ou o nome novo que está sendo digitado. */
export function falanteDoBloco(block) {
    const select = block.querySelector(".sel-dialogue-speaker");
    if (select && select.style.display !== "none") return select.value || "";
    return (block.querySelector(".input-new-speaker")?.value || "").trim();
}

/** O que o bloco tem de diferente do que está salvo: `{ texto, falante }`, com null no que não mudou. */
export function mudancaDaFala(block) {
    const area = block.querySelector(".txt-dialogue-text");
    if (!block._fala || !area) return { texto: null, falante: null };
    const falante = falanteDoBloco(block);
    const mudouFalante = Boolean(falante) && falante !== "_new_" && falante !== String(block._fala.speaker_id);
    return {
        texto: normalizarFala(area.value) !== normalizarFala(area.defaultValue) ? area.value : null,
        falante: mudouFalante ? falante : null
    };
}

/** Lê os blocos do editor e devolve só os que têm mudança não salva. */
export function coletarRascunhosDeFala(container) {
    const rascunhos = [];
    if (!container || typeof container.querySelectorAll !== "function") return rascunhos;
    container.querySelectorAll(".inspector-dialogue-block").forEach(block => {
        const mudanca = mudancaDaFala(block);
        if (mudanca.texto === null && mudanca.falante === null) return;
        const original = block._fala;
        rascunhos.push({
            ...mudanca,
            original: {
                text: original.text,
                speaker_id: original.speaker_id,
                start_time: Number(original.start_time)
            }
        });
    });
    return rascunhos;
}

/** A fala foi para o banco: este passa a ser o texto salvo. O que se digitou depois continua não salvo. */
export function marcarFalaSalva(block, fala) {
    const continuaDigitandoFalante = falanteDoBloco(block) !== fala.speaker_id;
    block._fala = fala;
    const area = block.querySelector(".txt-dialogue-text");
    const digitado = area.value;
    area.defaultValue = fala.text;
    area.value = digitado;
    if (!continuaDigitandoFalante) mostrarFalanteNaLista(block, fala.speaker_id);
}

/** Volta o bloco ao que está salvo. */
export function desfazerFala(block) {
    const area = block.querySelector(".txt-dialogue-text");
    area.value = area.defaultValue;
    mostrarFalanteNaLista(block, block._fala.speaker_id);
}

/** Mostra o falante na lista do bloco (criando a opção, se for nome novo) e esconde o campo de nome novo. */
function mostrarFalanteNaLista(block, falante) {
    const select = block.querySelector(".sel-dialogue-speaker");
    const novo = block.querySelector(".input-new-speaker");
    if (!select) return;
    incluirFalantesNaLista(block, [falante]);
    select.value = falante;
    select.style.display = "";
    if (novo) {
        novo.value = "";
        novo.style.display = "none";
    }
}

/** Acrescenta à lista do bloco os falantes que ainda não estão nela, antes de "Criar Novo Falante". */
export function incluirFalantesNaLista(block, falantes) {
    const select = block.querySelector(".sel-dialogue-speaker");
    const existentes = new Set(Array.from(select.options).map(o => o.value));
    falantes.forEach(nome => {
        if (existentes.has(nome)) return;
        const opcao = select.ownerDocument.createElement("option");
        opcao.value = opcao.textContent = nome;
        select.insertBefore(opcao, select.options[select.options.length - 1] || null);
        existentes.add(nome);
    });
}

/**
 * Casa cada rascunho com a fala recarregada de mesmo texto e falante, a mais próxima no tempo
 * (ou a que está no mesmo lugar e só trocou de falante).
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
            if (porIndice.has(i) || d.text !== r.original.text) return;
            const limite = d.speaker_id === r.original.speaker_id ? DESLOCAMENTO_MAX_S : DESLOCAMENTO_MAX_OUTRO_FALANTE_S;
            const dist = Math.abs(Number(d.start_time) - r.original.start_time);
            if (dist <= limite && dist < menor) {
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
