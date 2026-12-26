// Possíveis problemas da sequência: a lista "Para conferir" do Índice.
//
// Dois tipos de item:
// - calculado: imagem parada na fusão. Sai da conta feita agora sobre a timeline (congelamentoDaFusao).
// - acontecimento: vão que sobrou porque uma pista segurou, e fusão encurtada pelo rolling. O motivo não dá para
//   calcular depois, então fica guardado em `sequencia.avisos` na hora em que acontece.
//
// O acontecimento só aparece enquanto ainda for verdade (o vão continua aberto, a fusão continua curta).
// `sequencia.avisos` entra no Ctrl+Z; `sequencia.avisosVistos` não, porque marcar como visto não é edição.
import { STATE } from "./state.js";

export const MAX_AVISOS = 200;
export const TIPOS_AVISO = Object.freeze({
    IMAGEM_PARADA: "imagem_parada",
    VAO: "vao_segurado",
    FUSAO_ENCURTADA: "fusao_encurtada"
});

const ACOES = {
    apagar: "Sobrou depois de apagar com ripple.",
    aparar: "Sobrou depois de aparar até a agulha.",
    borda: "Sobrou depois de arrastar a borda do plano.",
    fechar_vao: "O Talho não conseguiu fechar este espaço.",
    extrair: "Sobrou depois de extrair o trecho entre In e Out."
};

const quadros = (n) => `${n} ${n === 1 ? "quadro" : "quadros"}`;
const inicioDe = (c) => c.timelineStartFrame || 0;
const duracaoDe = (c) => Math.max(0, (c.outFrame || 0) - (c.inFrame || 0));
const fimDe = (c) => inicioDe(c) + duracaoDe(c);
const cortesDe = (seq) => (Array.isArray(seq?.cuts) ? seq.cuts : []);
const metades = (tr) => {
    const padrao = Math.round((tr.durationFrames || 24) / 2);
    return [tr.halfAFrames ?? padrao, tr.halfBFrames ?? padrao];
};
const ehSom = (seq, pista) => (typeof seq?.trackKindOf === "function" ? seq.trackKindOf(pista) === "audio" : /^A\d/.test(String(pista)));

function nomeDoPlano(cut) {
    let nome = cut?.name || cut?.label || cut?.title;
    if (!nome && cut) {
        const lista = cut.type === "photo" ? STATE?.allPhotos : STATE?.allVideos;
        const id = cut.type === "photo" ? cut.photo_id : cut.video_id;
        const midia = (Array.isArray(lista) ? lista : []).find(m => m && String(m.id) === String(id));
        nome = midia && (midia.title || midia.filename);
    }
    if (!nome) return "o plano";
    nome = String(nome);
    return `“${nome.length > 32 ? `${nome.slice(0, 31)}…` : nome}”`;
}

const maiuscula = (t) => t.charAt(0).toUpperCase() + t.slice(1);

// ── Guardar os acontecimentos ───────────────────────────────────────────

/**
 * O espaço vazio logo antes de um plano, na pista dele; null se o plano sumiu ou não há espaço.
 * `folga` é o espaço que já existia antes da edição: ele não é problema e fica de fora.
 */
function vaoAntesDe(cuts, clipId, folga = 0) {
    const c = cuts.find(x => String(x.id) === String(clipId));
    if (!c) return null;
    let de = 0;
    cuts.forEach(o => {
        if (o !== c && o.track === c.track && inicioDe(o) <= inicioDe(c)) de = Math.max(de, fimDe(o));
    });
    de += folga;
    const ate = inicioDe(c);
    return ate > de ? { pista: c.track, de, ate } : null;
}

function aindaVale(seq, aviso) {
    if (aviso.tipo === TIPOS_AVISO.VAO) {
        return (aviso.proximos || []).some(p => vaoAntesDe(cortesDe(seq), p.clipId, p.folga));
    }
    if (aviso.tipo === TIPOS_AVISO.FUSAO_ENCURTADA) {
        const tr = (seq.transitions || []).find(t => t.id === aviso.fusaoId);
        if (!tr) return false;
        const [a, b] = metades(tr);
        return a + b === aviso.para;
    }
    return false;
}

function avisosDoRipple(seq, relatorio, quando) {
    const cuts = cortesDe(seq);
    // Imagem e som do mesmo plano deixam o mesmo vão em duas pistas: é um item só.
    const porPonto = new Map();
    (relatorio?.sobras || []).forEach(s => {
        const proximo = cuts.find(c => c.id === s.proximo);
        const vazio = proximo && vaoAntesDe(cuts, s.proximo);
        if (!vazio) return;
        const ponto = inicioDe(proximo);
        if (!porPonto.has(ponto)) porPonto.set(ponto, []);
        porPonto.get(ponto).push({ ...s, folga: Math.max(0, vazio.ate - vazio.de - s.frames) });
    });
    return Array.from(porPonto.values()).map(lista => {
        const sobras = [...lista].sort((x, y) => Number(ehSom(seq, x.track)) - Number(ehSom(seq, y.track)));
        return {
            id: `vao:${sobras[0].proximo}`,
            tipo: TIPOS_AVISO.VAO,
            quando,
            acao: sobras[0].acao || "borda",
            proximos: sobras.map(s => ({ clipId: s.proximo, folga: s.folga })),
            seguraram: sobras[0].seguraram || [],
            paredes: sobras[0].paredes || []
        };
    });
}

function avisosDoRolling(seq, fusoes, quando) {
    const cuts = cortesDe(seq);
    return (fusoes || []).filter(f => f.encurtada).map(f => {
        const tr = (seq.transitions || []).find(t => t.id === f.id);
        if (!tr) return null;
        const id = `encurtada:${f.id}`;
        const antes = f.de[0] + f.de[1];
        // Encurtada de novo: conta desde o tamanho que a pessoa tinha escolhido.
        const anterior = (seq.avisos || []).find(a => a.id === id && a.para === antes);
        const a = cuts.find(c => c.id === tr.clipAId);
        const b = cuts.find(c => c.id === tr.clipBId);
        const curto = a && b ? (duracaoDe(a) < duracaoDe(b) ? a : b) : null;
        const cabeNoPlano = curto && duracaoDe(curto) - 4 > Math.max(f.para[0], f.para[1]);
        return {
            id,
            tipo: TIPOS_AVISO.FUSAO_ENCURTADA,
            quando,
            fusaoId: f.id,
            de: anterior ? anterior.de : antes,
            para: f.para[0] + f.para[1],
            planoCurto: curto && !cabeNoPlano ? curto.id : null
        };
    }).filter(Boolean);
}

/**
 * Fim de uma edição: guarda o que o ripple e o rolling deixaram para trás. Chamado por TimelineHistory.commit,
 * então um arraste com muitos movimentos do mouse gera no máximo um item.
 * @returns {boolean} true se a lista mudou.
 */
export function registrarAcontecimentos(seq) {
    if (!seq) return false;
    const relatorio = seq.lastRippleReport || null;
    const fusoes = seq._fusoesDoRolling || null;
    const relatorioNovo = relatorio && relatorio !== seq._relatorioRegistrado;
    seq._relatorioRegistrado = relatorio;
    seq._fusoesDoRolling = null;
    if (!relatorioNovo && !fusoes) return false;

    const quando = new Date().toISOString();
    const novos = [
        ...(relatorioNovo ? avisosDoRipple(seq, relatorio, quando) : []),
        ...avisosDoRolling(seq, fusoes, quando)
    ].filter(a => aindaVale(seq, a));
    if (novos.length === 0) return false;

    const ids = new Set(novos.map(a => a.id));
    const antigos = (seq.avisos || []).filter(a => !ids.has(a.id) && aindaVale(seq, a));
    seq.avisos = [...antigos, ...novos].slice(-MAX_AVISOS);
    // Aconteceu de novo: volta para a lista mesmo que o anterior já tivesse sido visto.
    const vistos = { ...(seq.avisosVistos || {}) };
    ids.forEach(id => delete vistos[id]);
    seq.avisosVistos = vistos;
    return true;
}

// ── Ler a lista ─────────────────────────────────────────────────────────

function porqueParou(motivo, cut, lado) {
    if (motivo === "limites") return "Os limites do trecho estão travados.";
    if (motivo === "invertido") return "O plano está invertido.";
    if (cut?.reverse) return "O arquivo não tem mais imagem nessa ponta.";
    return `O arquivo não tem imagem ${lado === "b" ? "antes" : "depois"} desse ponto.`;
}

function itemImagemParada(seq, tr) {
    if (tr.kind !== "video" || typeof seq.congelamentoDaFusao !== "function") return null;
    const cuts = cortesDe(seq);
    const planoA = cuts.find(c => c.id === tr.clipAId);
    const planoB = cuts.find(c => c.id === tr.clipBId);
    if (!planoA || !planoB || planoA.disabled || planoB.disabled) return null;
    const { a, b } = seq.congelamentoDaFusao(tr);
    if (!a && !b) return null;

    const corte = tr.cutFrame ?? fimDe(planoA);
    const [meioA, meioB] = metades(tr);
    const trechos = [];
    const frases = [];
    const porques = [];
    if (b) {
        trechos.push({ pista: tr.track, de: corte - meioA, ate: corte - meioA + b.frames, rotulo: `${quadros(b.frames)} ${b.frames === 1 ? "parado" : "parados"}` });
        frases.push(`${maiuscula(nomeDoPlano(planoB))} fica parado por ${quadros(b.frames)} no começo da fusão.`);
        porques.push(porqueParou(b.motivo, planoB, "b"));
    }
    if (a) {
        trechos.push({ pista: tr.track, de: corte + meioB - a.frames, ate: corte + meioB, rotulo: `${quadros(a.frames)} ${a.frames === 1 ? "parado" : "parados"}` });
        frases.push(`${maiuscula(nomeDoPlano(planoA))} fica parado por ${quadros(a.frames)} no fim da fusão.`);
        porques.push(porqueParou(a.motivo, planoA, "a"));
    }
    return {
        chave: `parada:${tr.id}`,
        assinatura: `${a ? a.frames : 0}/${b ? b.frames : 0}`,
        tipo: TIPOS_AVISO.IMAGEM_PARADA,
        origem: "calculado",
        titulo: "Imagem parada na fusão",
        frase: frases.map((f, i) => `${f} ${porques[i]}`).join(" "),
        quadros: (a ? a.frames : 0) + (b ? b.frames : 0),
        trechos
    };
}

function itemVao(seq, aviso) {
    const cuts = cortesDe(seq);
    const vaos = (aviso.proximos || []).map(p => vaoAntesDe(cuts, p.clipId, p.folga)).filter(Boolean);
    if (vaos.length === 0) return null;
    const tamanho = vaos[0].ate - vaos[0].de;
    const seguraram = aviso.seguraram || [];
    const quem = seguraram.length === 0 ? ""
        : (seguraram.length === 1
            ? ` A pista ${seguraram[0]} segurou as outras, para não perder a sincronia.`
            : ` As pistas ${seguraram.join(", ")} seguraram as outras, para não perder a sincronia.`);
    const paredes = (aviso.paredes || []).map(p => {
        const c = cuts.find(x => x.id === p.clipId);
        return c ? { pista: c.track, de: inicioDe(c), ate: fimDe(c), rotulo: ehSom(seq, c.track) ? "este som segurou" : "este plano segurou", parede: true } : null;
    }).filter(Boolean);
    return {
        chave: aviso.id,
        assinatura: String(tamanho),
        tipo: TIPOS_AVISO.VAO,
        origem: "acontecimento",
        quando: aviso.quando || null,
        titulo: `Vão de ${quadros(tamanho)}`,
        frase: `${ACOES[aviso.acao] || ACOES.borda}${quem}`,
        quadros: tamanho,
        seguraram,
        trechos: [...vaos.map((v, i) => ({ ...v, rotulo: i === 0 ? `vão de ${quadros(tamanho)}` : "" })), ...paredes]
    };
}

function itemFusaoEncurtada(seq, aviso) {
    const tr = (seq.transitions || []).find(t => t.id === aviso.fusaoId);
    const cuts = cortesDe(seq);
    const planoA = cuts.find(c => c.id === tr.clipAId);
    if (!planoA) return null;
    const [meioA, meioB] = metades(tr);
    const corte = tr.cutFrame ?? fimDe(planoA);
    const curto = cuts.find(c => c.id === aviso.planoCurto);
    const porque = curto
        ? `${maiuscula(nomeDoPlano(curto))} ficou curto para ela.`
        : "Faltou espaço ao lado dela.";
    return {
        chave: aviso.id,
        assinatura: String(aviso.para),
        tipo: TIPOS_AVISO.FUSAO_ENCURTADA,
        origem: "acontecimento",
        quando: aviso.quando || null,
        titulo: tr.kind === "audio" ? "Fusão de som encurtada" : "Fusão encurtada",
        frase: `De ${aviso.de} para ${quadros(aviso.para)}, quando a emenda foi arrastada. ${porque}`,
        quadros: aviso.para,
        trechos: [{ pista: tr.track, de: corte - meioA, ate: corte + meioB, rotulo: `fusão com ${quadros(aviso.para)}` }]
    };
}

/**
 * Todos os itens da lista, em ordem de timeline. Não muda nada na sequência.
 * @returns {Array<{chave, tipo, origem, titulo, frase, quadros, pista, inicio, fim, trechos, visto, quando?}>}
 */
export function listarAvisos(seq) {
    if (!seq) return [];
    const itens = [
        ...(seq.transitions || []).map(tr => itemImagemParada(seq, tr)),
        ...(seq.avisos || []).filter(a => aindaVale(seq, a))
            .map(a => (a.tipo === TIPOS_AVISO.VAO ? itemVao(seq, a) : itemFusaoEncurtada(seq, a)))
    ].filter(Boolean);
    const vistos = seq.avisosVistos || {};
    itens.forEach(item => {
        const principais = item.trechos.filter(t => !t.parede);
        item.pista = principais[0].pista;
        item.inicio = Math.max(0, Math.min(...principais.map(t => t.de)));
        item.fim = Math.max(...principais.map(t => t.ate));
        item.visto = vistos[item.chave] === item.assinatura;
    });
    return itens.sort((x, y) => x.inicio - y.inicio || x.chave.localeCompare(y.chave));
}

/** Quantos itens ainda faltam conferir. */
export function contarAvisosPendentes(seq) {
    return listarAvisos(seq).filter(i => !i.visto).length;
}

/**
 * Marca (ou reabre) um item. O visto vale para o tamanho atual do problema: se ele mudar, o item volta à lista.
 * Não é edição: não entra no Ctrl+Z e não deixa a sequência "não salva".
 */
export function marcarAvisoVisto(seq, chave, visto = true) {
    const itens = listarAvisos(seq);
    const item = itens.find(i => i.chave === chave);
    if (!item) return false;
    const vivos = new Set(itens.map(i => i.chave));
    const vistos = {};
    Object.entries(seq.avisosVistos || {}).forEach(([k, v]) => { if (vivos.has(k)) vistos[k] = v; });
    if (visto) vistos[chave] = item.assinatura;
    else delete vistos[chave];
    seq.avisosVistos = vistos;
    if (typeof seq._emit === "function") seq._emit("timelineAvisosChanged", seq.id);
    return true;
}

/** "hoje, 21:40", "ontem, 09:15" ou "24/12, 21:40". */
export function textoQuando(iso, agora = new Date()) {
    const d = iso ? new Date(iso) : null;
    if (!d || Number.isNaN(d.getTime())) return "";
    const doisDigitos = (n) => String(n).padStart(2, "0");
    const hora = `${doisDigitos(d.getHours())}:${doisDigitos(d.getMinutes())}`;
    const dia = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const dias = Math.round((dia(agora) - dia(d)) / 86400000);
    if (dias === 0) return `hoje, ${hora}`;
    if (dias === 1) return `ontem, ${hora}`;
    return `${doisDigitos(d.getDate())}/${doisDigitos(d.getMonth() + 1)}, ${hora}`;
}
