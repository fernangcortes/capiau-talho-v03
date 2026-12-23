/**
 * Busca por palavras exatas na fala: decide quando a consulta pede isso e escreve o
 * resumo e os destaques. A busca em si é do backend (src/search/fala_exata.py).
 */

const ASPAS = /["“”«»][^"“”«»]+["“”«»]/g;

/** A consulta é só frases entre aspas (`"som foi" "câmera foi"`)? */
export function pedeBuscaExata(consulta) {
    const texto = String(consulta ?? "");
    if (!texto.match(ASPAS)) return false;
    return /^[\s,]*(?:ou[\s,]*)*$/i.test(texto.replace(ASPAS, " "));
}

const plural = (n, um, varios) => `${n.toLocaleString("pt-BR")} ${n === 1 ? um : varios}`;

/** Ex.: `39 trechos em 33 vídeos`, avisando quando a lista mostrada foi cortada. */
export function resumoExata({ total = 0, total_videos = 0, mostrados = total } = {}) {
    if (!total) return "Ninguém disse essas palavras";
    const resumo = `${plural(total, "trecho", "trechos")} em ${plural(total_videos, "vídeo", "vídeos")}`;
    return mostrados < total ? `${resumo} · mostrando os primeiros ${mostrados.toLocaleString("pt-BR")}` : resumo;
}

/** HTML do texto com os trechos [início, fim] marcados; `escapar` protege todo o resto. */
export function destacarExata(texto, destaques, escapar) {
    let html = "";
    let pos = 0;
    for (const [ini, fim] of destaques || []) {
        html += `${escapar(texto.slice(pos, ini))}<mark class="search-highlight">${escapar(texto.slice(ini, fim))}</mark>`;
        pos = fim;
    }
    return html + escapar(texto.slice(pos));
}
