// Lógica pura dos painéis Abrir e Importar timeline (sem DOM nem rede; testada em Node).

const RE_EXPORT = /\(export \d{4}-\d{2}-\d{2}/i;
const DESC_EXPORT = "versão salva pelo painel de exportação";

export function escapar(txt) {
    return String(txt ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** Compara sem acento nem caixa: "versao" acha "Versão". */
export function semAcento(txt) {
    return String(txt ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** Data do banco (UTC, "AAAA-MM-DD HH:MM:SS") em milissegundos. */
export function dataDoBanco(ts) {
    if (!ts) return 0;
    const t = String(ts);
    const ms = Date.parse(t.includes("T") ? t : `${t.replace(" ", "T")}Z`);
    return Number.isFinite(ms) ? ms : 0;
}

/** "hoje 14:20", "ontem 09:05" ou "19/12/2026 19:04", no fuso do computador. */
export function formatarData(ms, agora = Date.now()) {
    if (!ms) return "";
    const d = new Date(ms);
    const p = n => String(n).padStart(2, "0");
    const hora = `${p(d.getHours())}:${p(d.getMinutes())}`;
    const dia = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const dias = Math.round((dia(new Date(agora)) - dia(d)) / 86400000);
    if (dias === 0) return `hoje ${hora}`;
    if (dias === 1) return `ontem ${hora}`;
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${hora}`;
}

export function formatarDuracao(s) {
    const t = Math.max(0, Math.round(Number(s) || 0));
    const p = n => String(n).padStart(2, "0");
    const h = Math.floor(t / 3600);
    return h ? `${h}:${p(Math.floor(t / 60) % 60)}:${p(t % 60)}` : `${p(Math.floor(t / 60))}:${p(t % 60)}`;
}

export function plural(n, um, varios) {
    return `${n} ${n === 1 ? um : varios}`;
}

/** Em qual aba do painel a timeline aparece: "clone", "export" ou "edicao". */
export function tipoDaTimeline(t) {
    if (t.kind === "ai_clone") return "clone";
    if (RE_EXPORT.test(t.name || "") || semAcento(t.description).startsWith(semAcento(DESC_EXPORT))) return "export";
    return "edicao";
}

const ORDENS = {
    recentes: (a, b) => b.ms - a.ms || b.id - a.id,
    nome: (a, b) => a.name.localeCompare(b.name, "pt-BR", { numeric: true, sensitivity: "base" }) || b.ms - a.ms,
    duracao: (a, b) => b.duracao_s - a.duracao_s || b.ms - a.ms,
};

/**
 * Monta a lista do painel Abrir. A busca vale para tudo; sem busca, `aba` filtra.
 * Timelines de mesmo nome viram um grupo (a primeira da ordem representa o grupo).
 */
export function montarLista(timelines, { busca = "", aba = "edicao", ordem = "recentes" } = {}) {
    const termos = semAcento(busca).split(/\s+/).filter(Boolean);
    const itens = (timelines || []).map(t => ({
        ...t,
        name: t.name || `Sequência ${t.id}`,
        ms: dataDoBanco(t.updated_at) || dataDoBanco(t.created_at),
        tipo: tipoDaTimeline(t),
        duracao_s: Number(t.duracao_s) || 0,
    }));
    const contagem = { edicao: 0, export: 0, clone: 0 };
    itens.forEach(t => { contagem[t.tipo] += 1; });

    const visiveis = itens
        .filter(t => termos.length ? termos.every(x => semAcento(t.name).includes(x)) : t.tipo === aba)
        .sort(ORDENS[ordem] || ORDENS.recentes);
    const grupos = new Map();
    visiveis.forEach(t => {
        const chave = `${t.tipo}|${semAcento(t.name).trim()}`;
        if (!grupos.has(chave)) grupos.set(chave, { chave, nome: t.name, tipo: t.tipo, itens: [] });
        grupos.get(chave).itens.push(t);
    });
    return { grupos: [...grupos.values()], contagem, total: itens.length };
}

const CLASSE_BLOCO = { offline: " falta", conferir: " conferir", texto: " texto" };

/** Miniatura das pistas (dados de timeline_resumo.py: blocos em milésimos da duração). */
export function htmlMiniatura(miniatura, { rotulos = false } = {}) {
    const pistas = Array.isArray(miniatura) ? miniatura : [];
    return pistas.map(p => {
        const blocos = (p.blocos || []).map(([a, b, estado]) =>
            `<i class="tl-bloco${CLASSE_BLOCO[estado] || ""}" style="left:${(Number(a) / 10).toFixed(1)}%;width:${((Number(b) - Number(a)) / 10).toFixed(1)}%"></i>`
        ).join("");
        return `<div class="tl-pista${p.kind === "audio" ? " audio" : ""}">${rotulos ? `<span>${escapar(p.id)}</span>` : ""}<div>${blocos}</div></div>`;
    }).join("");
}

/** Situação de uma mídia na conferência: "falta", "conferir" ou "ok", com o texto da linha. */
export function situacaoDaMidia(m) {
    if (m.estado === "ausente") return { grupo: "falta", texto: "Não está no projeto" };
    if (m.estado === "ambiguo") return { grupo: "falta", texto: "Mais de um arquivo com este nome" };
    if (m.fora_da_duracao > 0) return { grupo: "conferir", texto: "O trecho passa do fim do arquivo" };
    if (m.estado === "nome") return { grupo: "conferir", texto: "Mesmo nome, outra pasta" };
    if (m.estado === "outro_projeto") return { grupo: "conferir", texto: "Achado em outro projeto" };
    return { grupo: "ok", texto: m.estado === "escolhida" ? "Escolhido por você" : "Mesmo arquivo" };
}

/** O que a importação traz e o que perde, em frases curtas. */
export function frasesDoConteudo(contagem = {}) {
    const vem = ["Cortes e pistas"];
    const fora = [];
    if (contagem.transicoes) vem.push(plural(contagem.transicoes, "transição", "transições"));
    if (contagem.efeitos_convertidos) vem.push(plural(contagem.efeitos_convertidos, "fade ou volume", "fades e volumes"));
    if (contagem.titulos) vem.push(plural(contagem.titulos, "título", "títulos"));
    if (contagem.marcadores) vem.push(plural(contagem.marcadores, "marcador", "marcadores"));
    if (contagem.sequencias_abertas) vem.push(plural(contagem.sequencias_abertas, "sequência aninhada aberta em clipes", "sequências aninhadas abertas em clipes"));
    if (contagem.sequencias_vazias) fora.push(plural(contagem.sequencias_vazias, "sequência aninhada veio vazia e fica como espaço", "sequências aninhadas vieram vazias e ficam como espaço"));
    if (contagem.transicoes_convertidas) fora.push(`${plural(contagem.transicoes_convertidas, "transição vira", "transições viram")} dissolução`);
    if (contagem.volume_limitado) fora.push(plural(contagem.volume_limitado, "volume acima do máximo do Talho fica no máximo", "volumes acima do máximo do Talho ficam no máximo"));
    if (contagem.efeitos_ignorados) fora.push(plural(contagem.efeitos_ignorados, "efeito fica de fora", "efeitos ficam de fora"));
    if (contagem.titulos_sem_texto) fora.push(plural(contagem.titulos_sem_texto,
        "título veio sem o texto: entra desligado, no lugar certo, para você escrever",
        "títulos vieram sem o texto: entram desligados, no lugar certo, para você escrever"));
    if (contagem.titulos_ignorados) fora.push(plural(contagem.titulos_ignorados,
        "fundo, ajuste ou gerador sem texto fica de fora", "fundos, ajustes ou geradores sem texto ficam de fora"));
    if (contagem.legendas_ignoradas) fora.push(plural(contagem.legendas_ignoradas, "legenda fica de fora", "legendas ficam de fora"));
    return { vem, fora };
}

/** Mídias do projeto parecidas com o nome procurado, as melhores primeiro. */
export function sugerirMidias(busca, midias, limite = 8) {
    const alvo = semAcento(busca).replace(/\.[a-z0-9]{2,4}$/, "").trim();
    if (!alvo) return midias.slice(0, limite);
    const partes = alvo.split(/[^a-z0-9]+/).filter(p => p.length > 1);
    return midias
        .map(m => {
            const nome = semAcento(`${m.nome} ${m.titulo || ""}`);
            let pontos = nome.startsWith(alvo) ? 100 : (nome.includes(alvo) ? 60 : 0);
            partes.forEach(p => { if (nome.includes(p)) pontos += 5 + p.length; });
            return { m, pontos };
        })
        .filter(x => x.pontos > 0)
        .sort((a, b) => b.pontos - a.pontos || a.m.nome.localeCompare(b.m.nome, "pt-BR", { numeric: true }))
        .slice(0, limite)
        .map(x => x.m);
}
