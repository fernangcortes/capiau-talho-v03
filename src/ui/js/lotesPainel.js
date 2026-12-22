/**
 * Faixa "Refazer em lote" da aba Visão: refaz só os quadros que citam um termo e envia resumos
 * em lote. Abre dentro da aba, empurrando a lista. Servidor: src/api/routes/lotes.py.
 */
import { STATE } from "./state.js";
import { CapIAuAPI } from "./api.js";
import { formatTimecode } from "./player.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const NOMES = { quadros: "quadros", resumos: "resumos" };

export function textoDoCusto(usd) {
    if (usd == null) return "custo não calculado para este modelo";
    if (usd < 0.01) return "menos de US$ 0,01";
    return `cerca de US$ ${Number(usd).toFixed(2).replace(".", ",")}`;
}

/** Frase da prévia; exportada para o autoteste. */
export function textoDaPrevia(tipo, previa, { termo = "", todos = false } = {}) {
    if (!previa) return "";
    if (tipo === "quadros") {
        if (!termo.trim()) return "";
        if (!previa.count) return `Nenhum quadro cita "${termo}".`;
        return `${previa.count} ${previa.count === 1 ? "quadro" : "quadros"} em ${previa.videos} ${previa.videos === 1 ? "vídeo" : "vídeos"}, ${textoDoCusto(previa.custo_maximo_usd)}.`;
    }
    if (!previa.count) return todos ? "Nenhum vídeo com fala ou imagem descrita." : "Todos os vídeos analisados já têm resumo.";
    return `${previa.count} ${previa.count === 1 ? "resumo" : "resumos"} com ${previa.modelo}, ${textoDoCusto(previa.custo_maximo_usd)}.`;
}

export function textoDoLote(tipo, lote) {
    const qual = lote.termo ? `${lote.pedidos} ${NOMES[tipo]} que citam "${lote.termo}"` : `${lote.pedidos} ${NOMES[tipo]}`;
    if (!["enviado", "aplicando"].includes(lote.estado)) return `O lote de ${qual} não terminou (${lote.estado}). Nada mudou; você já pode enviar outro.`;
    if (!lote.pronto) return `${qual}: enviado em ${lote.criado}, ainda processando. Pode fechar o Talho.`;
    return `${qual}: pronto. ${lote.aplicados ? `Faltam ${lote.pedidos - lote.aplicados}.` : ""}`.trim();
}

class LotesPainel {
    constructor(botao, faixa) {
        this.botao = botao;
        this.faixa = faixa;
        this.pedidoAtual = {};
        botao.addEventListener("click", () => this.alternar());
        STATE.on("projectChanged", () => { if (this.aberta) this.montar(); });
    }

    get aberta() { return this.faixa.style.display !== "none"; }

    alternar() {
        const abrir = !this.aberta;
        this.faixa.style.display = abrir ? "flex" : "none";
        this.botao.classList.toggle("toggle-on", abrir);
        this.botao.setAttribute("aria-expanded", String(abrir));
        if (abrir) this.montar();
    }

    montar() {
        this.faixa.innerHTML = `
            <section data-lote="quadros">
                <label class="lote-titulo" for="lote-termo">Quadros que citam</label>
                <div class="lote-linha">
                    <input type="text" id="lote-termo" maxlength="80" autocomplete="off" placeholder="ex.: lente 33mm, celular">
                    <input type="text" id="lote-dica" maxlength="400" autocomplete="off" placeholder="Observação para a IA (opcional)" data-tooltip="Só se quiser explicar o engano. A IA usa a observação apenas se combinar com a imagem.">
                </div>
                <div class="lote-estado" role="status"></div>
                <div class="lote-exemplos"></div>
                <div class="lote-acoes"></div>
            </section>
            <section data-lote="resumos">
                <span class="lote-titulo">Resumos dos vídeos</span>
                <label class="lote-opcao"><input type="checkbox" id="lote-todos"> Refazer também os que já existem</label>
                <div class="lote-estado" role="status"></div>
                <div class="lote-acoes"></div>
            </section>`;
        const termo = this.faixa.querySelector("#lote-termo");
        termo.addEventListener("input", () => {
            clearTimeout(this.espera);
            this.espera = setTimeout(() => this.atualizar("quadros"), 450);
        });
        this.faixa.querySelector("#lote-todos").addEventListener("change", () => this.atualizar("resumos"));
        this.atualizar("quadros");
        this.atualizar("resumos");
    }

    opcoes(tipo) {
        return tipo === "quadros"
            ? { termo: this.faixa.querySelector("#lote-termo").value.trim(), dica: this.faixa.querySelector("#lote-dica").value.trim() }
            : { todos: this.faixa.querySelector("#lote-todos").checked };
    }

    rota(tipo, sufixo = "") { return `/api/project/${STATE.currentProjectId}/lote/${tipo}${sufixo}`; }

    async atualizar(tipo) {
        const area = this.faixa.querySelector(`[data-lote="${tipo}"]`);
        if (!area || !STATE.currentProjectId) return;
        const estado = area.querySelector(".lote-estado");
        const acoes = area.querySelector(".lote-acoes");
        const exemplos = area.querySelector(".lote-exemplos");
        const o = this.opcoes(tipo);
        const vez = (this.pedidoAtual[tipo] = (this.pedidoAtual[tipo] || 0) + 1);
        acoes.innerHTML = "";
        if (exemplos) exemplos.innerHTML = "";
        estado.textContent = tipo === "quadros" && !o.termo ? "" : "Contando…";
        let dados;
        try {
            const qs = new URLSearchParams(tipo === "quadros" ? { termo: o.termo } : { todos: o.todos });
            dados = await CapIAuAPI.request(`${this.rota(tipo)}?${qs}`);
        } catch (err) {
            if (vez === this.pedidoAtual[tipo]) estado.textContent = this.motivo(err);
            return;
        }
        if (vez !== this.pedidoAtual[tipo]) return;  // chegou depois de o termo mudar
        if (dados.lote) {
            estado.textContent = textoDoLote(tipo, dados.lote);
            if (["enviado", "aplicando"].includes(dados.lote.estado)) {
                if (dados.lote.pronto) this.acao(acoes, "Aplicar", "fa-check", () => this.aplicar(tipo));
                else this.acao(acoes, "Ver de novo", "fa-arrows-rotate", () => this.atualizar(tipo));
                this.acao(acoes, "Descartar", "fa-xmark", () => this.descartar(tipo));
            }
            return;
        }
        estado.textContent = textoDaPrevia(tipo, dados.previa, o);
        if (exemplos) {
            exemplos.innerHTML = (dados.previa.exemplos || []).map(e => {
                const video = (STATE.allVideos || []).find(v => v.id === e.video_id);
                return `<div class="lote-exemplo"><b>${esc(video ? video.title || video.filename : `Vídeo ${e.video_id}`)}, ${formatTimecode(e.timestamp || 0)}</b> ${esc(e.descricao)}${e.onde ? ` <i>(${esc(e.onde)})</i>` : ""}</div>`;
            }).join("");
        }
        if (dados.previa.count) this.acao(acoes, `Enviar ${dados.previa.count}`, "fa-paper-plane", () => this.enviar(tipo));
    }

    acao(onde, texto, icone, fazer) {
        const b = onde.ownerDocument.createElement("button");
        b.className = "flat-sub-btn violet-btn";
        b.innerHTML = `<i class="fa-solid ${icone}"></i> <span>${esc(texto)}</span>`;
        b.addEventListener("click", async () => {
            onde.querySelectorAll("button").forEach(x => { x.disabled = true; });
            try { await fazer(); } catch (err) {
                this.avisar(this.motivo(err), "error");
                onde.querySelectorAll("button").forEach(x => { x.disabled = false; });
            }
        });
        onde.appendChild(b);
    }

    async enviar(tipo) {
        const r = await CapIAuAPI.request(this.rota(tipo), {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(this.opcoes(tipo)),
        });
        this.avisar(r.count ? `Montando e enviando ${r.count} ${NOMES[tipo]}. Acompanhe na aba de tarefas; nada muda até você aplicar.` : r.message, r.count ? "success" : "info");
        this.travar(tipo, "Enviando… A resposta chega em até 24 h, em geral bem antes.");
    }

    async aplicar(tipo) {
        await CapIAuAPI.request(this.rota(tipo, "/aplicar"), { method: "POST" });
        this.avisar(`Aplicando o lote de ${NOMES[tipo]}. A busca volta sozinha quando terminar.`, "success");
        this.travar(tipo, "Aplicando. Acompanhe na aba de tarefas.");
    }

    async descartar(tipo) {
        await CapIAuAPI.request(this.rota(tipo), { method: "DELETE" });
        this.avisar(`Lote de ${NOMES[tipo]} descartado. O projeto ficou como estava.`);
        await this.atualizar(tipo);
    }

    travar(tipo, texto) {
        const area = this.faixa.querySelector(`[data-lote="${tipo}"]`);
        area.querySelector(".lote-estado").textContent = texto;
        area.querySelector(".lote-acoes").innerHTML = "";
        const exemplos = area.querySelector(".lote-exemplos");
        if (exemplos) exemplos.innerHTML = "";
        this.acao(area.querySelector(".lote-acoes"), "Ver de novo", "fa-arrows-rotate", () => this.atualizar(tipo));
    }

    motivo(err) {
        try { return JSON.parse(err.message).detail || err.message; } catch (_) { return err.message || String(err); }
    }

    avisar(msg, tipo = "info") {
        if (window.logManager) window.logManager.log("VisãoIA", msg, tipo === "error" ? "ERROR" : "ACTION");
        if (window.showToast) window.showToast(msg, tipo, this.botao);
    }
}

export function initLotesPainel() {
    const botao = document.getElementById("btn-lotes");
    const faixa = document.getElementById("lotes-faixa");
    return botao && faixa ? new LotesPainel(botao, faixa) : null;
}
