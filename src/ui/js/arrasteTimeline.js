// arrasteTimeline.js — Arrastar mídia, falas e palavras para a timeline.
//
// Duas metades:
//   1. decidirEntrada(): pura. Conforme o lugar em que o trecho está sendo solto, diz como ele entra.
//      A prévia desenhada e a soltura usam a mesma decisão: o que aparece é o que acontece.
//   2. O trecho "na mão": o cartão discreto que acompanha o mouse até a timeline, e as origens do arraste.

import { STATE } from "./state.js";

/** Largura (px) da fresta que se abre na prévia de "Empurrar". */
export const FRESTA_PX = 64;
const BORDA_PX = 14;      // perto da emenda: empurra
const IMA_FIM_PX = 24;    // logo depois de um clipe: cola nele
const FAIXA_CIMA = 0.35;  // parte de cima do clipe: vai para a pista de cima

const fimDe = (c) => (c.timelineStartFrame || 0) + (c.outFrame - c.inFrame);

/** A pista está vazia nesse intervalo? */
export function pistaLivre(cortes, pistaId, inicio, duracao) {
    return !cortes.some(c => c.track === pistaId && (c.timelineStartFrame || 0) < inicio + duracao && fimDe(c) > inicio);
}

/**
 * Decide como o trecho entra, pelo lugar do cursor:
 *   perto de uma emenda ........ empurrar (abre espaço ali)
 *   sobre um clipe ............. sobrescrever
 *   na parte de cima do clipe .. por cima, na pista livre mais próxima (ou numa nova)
 *   num espaço vazio ........... encaixar; logo depois de um clipe, cola nele
 *   numa pista de áudio ........ entra só o som
 * Ctrl (empurrar), Shift (sobrescrever) e o modo escolhido na barra valem em qualquer lugar.
 *
 * @param {object} p
 * @param {number} p.quadro cursor, em quadros da timeline
 * @param {number} p.duracao duração do trecho, em quadros
 * @param {number} p.yRel altura do cursor dentro da pista (0 = topo, 1 = base)
 * @param {string} p.pista pista sob o cursor (vídeo; ou áudio, quando soSom)
 * @param {boolean} p.soSom soltar só o som
 * @param {boolean} p.temSom o trecho leva som junto da imagem
 * @param {string|null} p.pistaSom pista de áudio preferida
 * @param {Array} p.cortes clipes da timeline
 * @param {Array} p.pistas pistas, de cima para baixo
 * @param {number} p.zoom pixels por quadro
 * @param {"empurrar"|"sobrescrever"|null} p.forcado
 * @param {(quadro:number)=>number} [p.iman] encaixe magnético do início do trecho
 * @param {object|null} [p.anterior] decisão do instante anterior (a fresta aberta não foge do cursor)
 */
export function decidirEntrada({
    quadro, duracao, yRel = 0.5, pista, soSom = false, temSom = true, pistaSom = null,
    cortes = [], pistas = [], zoom = 1, forcado = null, iman = (q) => q, anterior = null
}) {
    const px = (n) => n / zoom;
    const cursor = Math.max(0, Math.round(quadro));
    const magnetico = Math.max(0, Math.round(iman(cursor)));
    const daPista = cortes
        .filter(c => c.track === pista)
        .sort((a, b) => (a.timelineStartFrame || 0) - (b.timelineStartFrame || 0));

    const entrada = (modo, inicio, extra = {}) => {
        const r = {
            modo, quadro: Math.max(0, Math.round(inicio)), duracao, soSom,
            pistaVideo: soSom ? null : pista,
            pistaAudio: soSom ? pista : (temSom ? pistaSom : null),
            novaVideo: false, novaAudio: false, porCima: false, cola: false, somCoberto: [], ...extra
        };
        if (modo === "sobrescrever" && !soSom && r.pistaAudio) {
            // O som do plano coberto sai junto com a imagem, mesmo que esteja em outra pista de áudio.
            const vinculos = new Set(daPista
                .filter(c => c.link_id && (c.timelineStartFrame || 0) < r.quadro + duracao && fimDe(c) > r.quadro)
                .map(c => c.link_id));
            r.somCoberto = [...new Set(cortes
                .filter(c => vinculos.has(c.link_id) && c.track !== pista && c.track !== r.pistaAudio)
                .map(c => c.track))];
        }
        // Sem empurrar nem sobrescrever, o som também não pode cair em cima de outro som.
        if (modo === "encaixar" && !r.novaAudio && r.pistaAudio && !pistaLivre(cortes, r.pistaAudio, r.quadro, duracao)) {
            const livre = outraPista("audio", r.pistaAudio, r.quadro, false);
            r.pistaAudio = livre;
            r.novaAudio = !livre;
        }
        return r;
    };

    /** Pista livre mais próxima do mesmo tipo: acima (vídeo) ou abaixo (áudio); com qualquerLado, em todas. */
    const outraPista = (tipo, deId, inicio, soDoLado) => {
        const lista = pistas.filter(t => t.kind === tipo);
        const aqui = lista.findIndex(t => t.id === deId);
        const acima = lista.slice(0, Math.max(0, aqui)).reverse();
        const abaixo = lista.slice(aqui + 1);
        const ordem = tipo === "video" ? (soDoLado ? acima : [...acima, ...abaixo]) : (soDoLado ? abaixo : [...abaixo, ...acima]);
        return ordem.find(t => !t.locked && !t.hidden && pistaLivre(cortes, t.id, inicio, duracao))?.id || null;
    };

    if (forcado) return entrada(forcado, magnetico);

    if (anterior && anterior.modo === "empurrar" && !anterior.forcado
        && (anterior.soSom ? anterior.pistaAudio : anterior.pistaVideo) === pista
        && cursor >= anterior.quadro - px(BORDA_PX) && cursor <= anterior.quadro + px(FRESTA_PX)) {
        return entrada("empurrar", anterior.quadro);
    }

    const sob = daPista.find(c => cursor >= (c.timelineStartFrame || 0) && cursor < fimDe(c));
    if (sob) {
        const ini = sob.timelineStartFrame || 0;
        const fim = fimDe(sob);
        const borda = Math.min(px(BORDA_PX), (fim - ini) / 4);
        if (cursor - ini <= borda) return entrada("empurrar", ini);
        if (fim - cursor <= borda) {
            return pistaLivre(cortes, pista, fim, duracao) ? entrada("encaixar", fim, { cola: true }) : entrada("empurrar", fim);
        }
        const beirada = soSom ? yRel > 1 - FAIXA_CIMA : yRel < FAIXA_CIMA;
        if (beirada) {
            const livre = outraPista(soSom ? "audio" : "video", pista, magnetico, true);
            const nova = !livre;
            return entrada("encaixar", magnetico, soSom
                ? { porCima: true, pistaAudio: livre, novaAudio: nova }
                : { porCima: true, pistaVideo: livre, novaVideo: nova });
        }
        return entrada("sobrescrever", magnetico);
    }

    const antes = daPista.filter(c => fimDe(c) <= cursor).pop();
    const depois = daPista.find(c => (c.timelineStartFrame || 0) > cursor);
    const g0 = antes ? fimDe(antes) : 0;
    const g1 = depois ? depois.timelineStartFrame : Infinity;
    if (g1 - g0 < duracao) return entrada("empurrar", cursor - g0 <= g1 - cursor ? g0 : g1);
    let inicio = Math.min(Math.max(magnetico, g0), g1 - duracao);
    if (inicio - g0 <= px(IMA_FIM_PX)) inicio = g0;
    return entrada("encaixar", inicio, { cola: inicio === g0 && g0 > 0 });
}

/** O que a etiqueta da prévia diz: o jeito de entrar e, quando não é óbvio, em que pista. */
export function rotuloEntrada(e) {
    if (e.porCima) {
        const alvo = e.soSom ? e.pistaAudio : e.pistaVideo;
        return `${e.soSom ? "Em outra pista" : "Por cima"}: ${alvo || "pista nova"}`;
    }
    const nome = { empurrar: "Empurrar", sobrescrever: "Sobrescrever", encaixar: e.cola ? "Na sequência" : "Encaixar" }[e.modo];
    const som = e.soSom ? "só o som" : (e.novaAudio ? "som em pista nova" : "");
    return som ? `${nome}, ${som}` : nome;
}

// ── Origens do arraste ──────────────────────────────────────────────

/** Descrição de um trecho de vídeo (fala, palavras, resultado da Busca) para STATE.activeDragMedia. */
export function midiaDeFala({ videoId, inicio, fim, texto = "", falante = null, pistaAudio = "A1", simultanea = false }) {
    const ini = Number(inicio) || 0;
    const duracao = Math.max(0.1, (Number(fim) || 0) - ini);
    return {
        type: "video", fala: true, id: videoId, title: String(texto || "").trim(), falante,
        inTime: ini, outTime: ini + duracao, duration: duracao, effectiveDuration: duracao,
        pistaAudio: pistaAudio || "A1", simultanea: !!simultanea
    };
}

/** Começa o arraste levando a mídia. Trecho de vídeo não usa o tipo da biblioteca: pasta não aceita fala. */
function iniciar(e, midia) {
    STATE.activeDragMedia = midia;
    e.dataTransfer.setData(midia.fala ? "application/x-capiau-fala" : "application/x-capiau-media", JSON.stringify(midia));
    e.dataTransfer.effectAllowed = "copy";
}

/** Torna um cartão arrastável para a timeline. `criarMidia` só roda quando o arraste começa. */
export function arrastavelParaTimeline(el, criarMidia) {
    el.draggable = true;
    el.addEventListener("dragstart", (e) => {
        e.stopPropagation();
        iniciar(e, criarMidia());
        vestirTrecho(e);
    });
    el.addEventListener("dragend", () => { STATE.activeDragMedia = null; });
}

/**
 * Falas da transcrição. Pelo tempo, pelo nome ou pelo ícone, o arraste começa na hora. Pelo texto, é
 * preciso segurar um instante, porque arrastar direto continua selecionando palavras; e, com palavras
 * já selecionadas, o arraste leva só elas.
 */
const SEGURAR_MS = 260;

export function ligarArrasteDeFalas(feed, criarMidia) {
    if (!feed || typeof feed.addEventListener !== "function") return;
    let bolha = null, relogio = null, origem = null;

    const soltar = () => {
        clearTimeout(relogio);
        relogio = null;
        if (bolha) {
            bolha.draggable = false;
            bolha.classList.remove("na-mao");
        }
        bolha = null;
    };
    const armar = (b) => {
        b.draggable = true;
        b.classList.add("na-mao");
    };

    feed.addEventListener("mousedown", (e) => {
        soltar();
        const b = e.button === 0 ? e.target.closest?.(".transcript-bubble") : null;
        if (!b || b.classList.contains("scissors-active")) return;
        const botao = e.target.closest("button");
        if (botao && !botao.classList.contains("insert-timeline-btn")) return;
        const palavra = e.target.closest(".word-span");
        if (palavra && palavrasSelecionadas(b).includes(palavra)) return; // o navegador já arrasta a seleção
        bolha = b;
        if (!e.target.closest(".bubble-text")) {
            armar(b);
            return;
        }
        origem = { x: e.clientX, y: e.clientY };
        relogio = setTimeout(() => armar(b), SEGURAR_MS);
    });
    feed.addEventListener("mousemove", (e) => {
        if (relogio && Math.hypot(e.clientX - origem.x, e.clientY - origem.y) > 4) {
            clearTimeout(relogio); // já está selecionando palavras
            relogio = null;
        }
    });
    feed.ownerDocument.addEventListener("mouseup", soltar);

    feed.addEventListener("dragstart", (e) => {
        const no = e.target.nodeType === 1 ? e.target : e.target.parentElement;
        const b = no?.closest?.(".transcript-bubble");
        if (!b) return;
        const palavras = b === bolha ? [] : palavrasSelecionadas(b);
        const trecho = palavras.length ? {
            inicio: Number(palavras[0].dataset.start),
            fim: Number(palavras[palavras.length - 1].dataset.end),
            texto: palavras.map(p => p.textContent).join(" ")
        } : null;
        const midia = criarMidia(b, trecho);
        if (!midia) {
            e.preventDefault();
            return;
        }
        b.classList.add("na-mao");
        bolha = b;
        e.stopPropagation();
        iniciar(e, midia);
        vestirTrecho(e);
    });
    feed.addEventListener("dragend", () => {
        STATE.activeDragMedia = null;
        soltar();
    });
}

function palavrasSelecionadas(bolha) {
    const sel = bolha.ownerDocument.defaultView?.getSelection?.();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return [];
    return [...bolha.querySelectorAll(".word-span")].filter(p => sel.containsNode(p, true));
}

// ── O trecho na mão ─────────────────────────────────────────────────

/** Veste também os arrastes da biblioteca e da galeria, que já preenchem STATE.activeDragMedia. */
export function instalarTrechoNaMao(doc = document) {
    doc.addEventListener("dragstart", (e) => {
        if (STATE.activeDragMedia && e.dataTransfer) vestirTrecho(e);
    });
}

/** Troca a imagem padrão do navegador por um cartão discreto que segue o mouse e some sobre a timeline. */
function vestirTrecho(e) {
    const midia = STATE.activeDragMedia;
    const doc = e.target.ownerDocument || document;
    if (!midia || typeof e.dataTransfer.setDragImage !== "function") return;

    const vazio = doc.createElement("canvas");
    vazio.width = vazio.height = 1;
    e.dataTransfer.setDragImage(vazio, 0, 0);

    const cartao = doc.createElement("div");
    cartao.className = "trecho-na-mao";
    const miniatura = !midia.fala && e.target.querySelector?.("img")?.src;
    if (miniatura) {
        const img = doc.createElement("img");
        img.src = miniatura;
        cartao.appendChild(img);
    }
    const texto = doc.createElement("span");
    texto.className = "trecho-texto";
    texto.textContent = midia.title || midia.name || midia.filename || "Trecho";
    const tempo = doc.createElement("span");
    tempo.className = "trecho-tempo";
    const segundos = Number(midia.effectiveDuration || midia.duration || 5);
    tempo.textContent = `${segundos.toFixed(1).replace(".", ",")} s`;
    cartao.append(texto, tempo);
    doc.body.appendChild(cartao);

    const win = doc.defaultView;
    const parado = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let alvo = { x: e.clientX, y: e.clientY };
    let pos = { ...alvo };
    let quadro = null;
    const animar = () => {
        const dx = alvo.x - pos.x;
        const dy = alvo.y - pos.y;
        const passo = parado ? 1 : 0.38;
        pos = { x: pos.x + dx * passo, y: pos.y + dy * passo };
        const giro = parado ? 0 : Math.max(-2.5, Math.min(2.5, dx * 0.08));
        cartao.style.transform = `translate(${pos.x + 12}px, ${pos.y + 10}px) rotate(${giro}deg)`;
        quadro = Math.abs(dx) + Math.abs(dy) > 0.3 ? win.requestAnimationFrame(animar) : null;
    };
    const mover = (ev) => {
        alvo = { x: ev.clientX, y: ev.clientY };
        cartao.classList.toggle("na-timeline", ev.target?.id === "timeline-canvas");
        cartao.classList.remove("fora");
        if (quadro === null) quadro = win.requestAnimationFrame(animar);
    };
    const sair = (ev) => { if (!ev.relatedTarget) cartao.classList.add("fora"); };
    const fim = () => {
        doc.removeEventListener("dragover", mover, true);
        doc.removeEventListener("dragleave", sair, true);
        doc.removeEventListener("dragend", fim, true);
        doc.removeEventListener("drop", fim, true);
        if (quadro !== null) win.cancelAnimationFrame(quadro);
        cartao.remove();
    };
    doc.addEventListener("dragover", mover, true);
    doc.addEventListener("dragleave", sair, true);
    doc.addEventListener("dragend", fim, true);
    doc.addEventListener("drop", fim, true);
    animar();
}
