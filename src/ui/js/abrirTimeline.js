// Painel Abrir timeline: busca, versões agrupadas, miniatura do corte e ações por linha.
import { STATE } from "./state.js";
import { CapIAuAPI } from "./api.js";
import { SEQUENCE_MANAGER } from "./timelineState.js";
import { resolveTargetContext, showConfirmModal } from "./dialogs.js";
import { abrirImportacao, criarJanela, ehArquivoDeTimeline, mensagemDoErro, motivoDaRecusa, separarArquivos } from "./importarTimeline.js";
import { escapar, formatarData, formatarDuracao, htmlMiniatura, montarLista, plural } from "./timelineCatalogo.js";

const ABAS = [["edicao", "Timelines"], ["export", "Cópias de exportação"], ["clone", "Clones de IA"]];
const VAZIO = {
    edicao: "Nenhuma timeline salva neste projeto. Salve com Ctrl+S ou importe um arquivo.",
    export: "Nenhuma cópia de exportação.",
    clone: "Nenhum clone de IA.",
};

export async function abrirPainelTimelines(anchorEl = null) {
    const { doc } = resolveTargetContext(anchorEl);
    const projeto = STATE.currentProjectId;
    const estado = { itens: null, busca: "", aba: "edicao", ordem: "recentes", sel: null, abertos: new Set() };
    const abas = () => window.sequenceTabsManager;
    const avisar = (msg, tipo = "info") => window.showToast && window.showToast(msg, tipo);

    const janela = criarJanela(doc, { id: "abrir-timeline-dialog", titulo: "Abrir timeline", icone: "fa-folder-open", largura: 680 });
    if (!janela) return;
    janela.acoes.innerHTML = `<button type="button" class="tl-btn" data-acao="importar"><i class="fa-solid fa-file-import"></i> Importar arquivo</button>`;
    janela.corpo.innerHTML = `
        <div class="tl-filtros">
            <input type="search" class="tl-campo" data-el="busca" placeholder="Buscar por nome" aria-label="Buscar timeline" autocomplete="off">
            <span data-el="abas" class="tl-chips"></span>
            <select class="nle-select tl-ordem" data-el="ordem" aria-label="Ordenar">
                <option value="recentes">Mais recentes</option><option value="nome">Nome</option><option value="duracao">Mais longas</option>
            </select>
        </div>
        <div class="tl-lista" data-el="lista" role="listbox" aria-label="Timelines salvas" tabindex="0"><p class="tl-vazio">Carregando…</p></div>`;
    janela.rodape.innerHTML = `
        <span class="tl-dica" data-el="dica"></span>
        <button type="button" class="tl-btn" data-acao="religar" hidden><i class="fa-solid fa-link"></i> Religar offline</button>
        <button type="button" class="tl-btn icone" data-acao="renomear" data-tooltip="Renomear (F2)" aria-label="Renomear"><i class="fa-solid fa-pen"></i></button>
        <button type="button" class="tl-btn icone" data-acao="duplicar" data-tooltip="Duplicar" aria-label="Duplicar"><i class="fa-regular fa-clone"></i></button>
        <button type="button" class="tl-btn icone" data-acao="excluir" data-tooltip="Excluir (Delete)" aria-label="Excluir"><i class="fa-regular fa-trash-can"></i></button>
        <button type="button" class="tl-btn principal" data-acao="abrir">Abrir</button>`;
    const el = nome => janela.caixa.querySelector(`[data-el="${nome}"]`);
    const lista = el("lista");
    const selecionada = () => (estado.itens || []).find(t => t.id === estado.sel) || null;

    function linha(t, { grupo = null, filho = false } = {}) {
        const aberta = SEQUENCE_MANAGER.findByDbId(t.id);
        const ativa = aberta && aberta.id === SEQUENCE_MANAGER.getActiveSequenceId();
        const partes = [plural(Number(t.clip_count) || 0, "clipe", "clipes"), formatarDuracao(t.duracao_s)];
        const versoes = grupo
            ? `<button type="button" class="tl-versoes" data-grupo="${escapar(grupo.chave)}" aria-expanded="${estado.abertos.has(grupo.chave)}"><i class="fa-solid fa-chevron-${estado.abertos.has(grupo.chave) ? "down" : "right"}"></i> ${grupo.itens.length} versões</button>` : "";
        return `<div class="tl-linha${filho ? " filho" : ""}${t.id === estado.sel ? " sel" : ""}" role="option" aria-selected="${t.id === estado.sel}" data-id="${Number(t.id)}">
            <div class="tl-mini">${htmlMiniatura(t.miniatura)}</div>
            <div class="tl-info">
                <div class="tl-nome" title="${escapar(t.name)}">${escapar(filho ? formatarData(t.ms) : t.name)}</div>
                <div class="tl-meta">${partes.join(" · ")}${t.offline_count ? ` · <span class="tl-falta">${Number(t.offline_count)} offline</span>` : ""}${versoes}</div>
            </div>
            <span class="tl-data">${filho ? "" : escapar(formatarData(t.ms))}</span>
            <span class="tl-aberta">${ativa ? "Em uso" : (aberta ? "Aberta" : "")}</span>
        </div>`;
    }

    function desenhar() {
        if (!estado.itens) return;
        const { grupos, contagem } = montarLista(estado.itens, estado);
        el("abas").innerHTML = ABAS.filter(([k]) => k === "edicao" || contagem[k]).map(([k, nome]) =>
            `<button type="button" class="tl-chip${!estado.busca && estado.aba === k ? " on" : ""}" data-aba="${k}">${nome} ${contagem[k]}</button>`).join("");
        const ordemIds = [];
        const html = grupos.map(g => {
            const aberto = estado.abertos.has(g.chave);
            const [primeira, ...resto] = g.itens;
            ordemIds.push(primeira.id);
            if (aberto) resto.forEach(t => ordemIds.push(t.id));
            return linha(primeira, { grupo: resto.length ? g : null }) + (aberto ? resto.map(t => linha(t, { filho: true })).join("") : "");
        }).join("");
        if (!ordemIds.includes(estado.sel)) estado.sel = ordemIds[0] ?? null;
        estado.ordemIds = ordemIds;
        lista.innerHTML = html || `<p class="tl-vazio">${estado.busca ? "Nenhuma timeline com esse nome." : VAZIO[estado.aba]}</p>`;
        marcar();
    }

    function marcar(rolar = false) {
        lista.querySelectorAll(".tl-linha").forEach(n => {
            const sim = Number(n.dataset.id) === estado.sel;
            n.classList.toggle("sel", sim);
            n.setAttribute("aria-selected", String(sim));
            if (sim && rolar) n.scrollIntoView({ block: "nearest" });
        });
        const t = selecionada();
        janela.rodape.querySelectorAll("[data-acao]").forEach(b => { b.disabled = !t; });
        janela.rodape.querySelector('[data-acao="religar"]').hidden = !(t && t.offline_count);
        el("dica").textContent = t ? "Duplo clique ou Enter abre em uma aba" : "";
    }

    async function recarregar(sel = estado.sel) {
        try {
            const itens = await CapIAuAPI.fetchTimelines(projeto);
            estado.itens = Array.isArray(itens) ? itens : [];
            estado.sel = sel;
            desenhar();
            marcar(true);
        } catch (e) {
            lista.innerHTML = `<p class="tl-vazio">Não foi possível listar as timelines: ${escapar(mensagemDoErro(e))}</p>`;
        }
    }

    function renomear(t) {
        const nome = lista.querySelector(`.tl-linha[data-id="${t.id}"] .tl-nome`);
        if (!nome || nome.querySelector("input")) return;
        const campo = doc.createElement("input");
        campo.className = "tl-campo";
        campo.value = t.name || "";
        nome.replaceChildren(campo);
        campo.focus();
        campo.select();
        let feito = false;
        const fim = async salvar => {
            if (feito) return;
            feito = true;
            const novo = campo.value.trim();
            if (salvar && novo && novo !== t.name) {
                try {
                    const seq = SEQUENCE_MANAGER.findByDbId(t.id);
                    if (seq && abas()) await abas().renameSequence(seq.id, novo);
                    else await CapIAuAPI.updateTimeline(t.id, { name: novo });
                } catch (e) { avisar(`Não foi possível renomear: ${mensagemDoErro(e)}`, "error"); }
                await recarregar(t.id);
            } else desenhar();
            lista.focus();
        };
        campo.addEventListener("keydown", e => {
            e.stopPropagation();
            if (e.key === "Enter") fim(true);
            else if (e.key === "Escape") { e.preventDefault(); fim(false); }
        });
        campo.addEventListener("click", e => e.stopPropagation());
        campo.addEventListener("dblclick", e => e.stopPropagation());
        campo.addEventListener("blur", () => fim(true));
    }

    const acoes = {
        async abrir(t) {
            await abas().openSavedTimeline(t.id);
            janela.fechar();
        },
        renomear,
        async duplicar(t) {
            const r = await CapIAuAPI.duplicateTimeline(t.id, { name: `${t.name} (cópia)`, kind: "sequence", is_open: false, is_active: false });
            estado.busca = el("busca").value = "";
            estado.aba = "edicao";
            await recarregar(r.timeline_id);
        },
        async excluir(t, botao) {
            const seq = SEQUENCE_MANAGER.findByDbId(t.id);
            if (seq) {
                if (!await abas().deleteSequenceFromDb(seq.id, botao)) return;
            } else {
                const ok = await showConfirmModal({
                    target: botao, title: "Excluir timeline", danger: true, confirmText: "Excluir definitivamente",
                    message: `Excluir "${t.name}", de ${formatarData(t.ms)}, do projeto?\n\nEsta ação não pode ser desfeita.`,
                });
                if (!ok) return;
                await CapIAuAPI.deleteTimeline(t.id);
            }
            const i = estado.ordemIds.indexOf(t.id);
            await recarregar(estado.ordemIds[i + 1] ?? estado.ordemIds[i - 1] ?? null);
        },
        async religar(t) {
            const seq = SEQUENCE_MANAGER.findByDbId(t.id);
            if (seq && seq.isDirty) {
                avisar("Salve esta timeline (Ctrl+S) antes de religar.", "warning");
                return;
            }
            const r = await CapIAuAPI.religarTimeline(t.id);
            if (r.religados && seq) await abas().recarregarDoBanco(t.id);
            avisar(r.religados
                ? `${plural(r.religados, "clipe religado", "clipes religados")}${r.restantes ? `, ${r.restantes} ainda offline` : ""}.`
                : `Mídia ainda não encontrada no projeto: ${r.midias_restantes.slice(0, 3).join(", ")}.`, r.religados ? "success" : "warning");
            await recarregar(t.id);
        },
        importar() {
            janela.fechar();
            abrirImportacao(anchorEl);
        },
    };

    async function executar(nome, botao = null) {
        const t = selecionada();
        if (nome !== "importar" && !t) return;
        if (botao) botao.disabled = true;
        try {
            await acoes[nome](t, botao);
        } catch (e) {
            console.error("[AbrirTimeline]", nome, e);
            avisar(`Não foi possível ${nome}: ${mensagemDoErro(e)}`, "error");
        } finally {
            if (botao && nome !== "importar") marcar();
        }
    }

    janela.caixa.addEventListener("click", e => {
        const botao = e.target.closest("[data-acao]");
        if (botao) return void executar(botao.dataset.acao, botao);
        const chip = e.target.closest("[data-aba]");
        if (chip) {
            estado.aba = chip.dataset.aba;
            estado.busca = el("busca").value = "";
            return desenhar();
        }
        const grupo = e.target.closest("[data-grupo]");
        const alvo = e.target.closest(".tl-linha");
        if (alvo) estado.sel = Number(alvo.dataset.id);
        if (grupo) {
            const k = grupo.dataset.grupo;
            if (!estado.abertos.delete(k)) estado.abertos.add(k);
            return desenhar();
        }
        if (alvo) marcar();
    });
    lista.addEventListener("dblclick", e => {
        if (e.target.closest(".tl-linha") && !e.target.closest("[data-grupo]")) executar("abrir");
    });
    el("busca").addEventListener("input", e => { estado.busca = e.target.value.trim(); desenhar(); });
    el("ordem").addEventListener("change", e => { estado.ordem = e.target.value; desenhar(); });
    janela.caixa.addEventListener("keydown", e => {
        const naBusca = e.target === el("busca");
        if (e.target.matches("select, button") || (e.target.matches("input") && !naBusca)) return;
        const passo = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (passo && estado.ordemIds?.length) {
            const i = estado.ordemIds.indexOf(estado.sel) + passo;
            estado.sel = estado.ordemIds[Math.max(0, Math.min(estado.ordemIds.length - 1, i))];
            marcar(true);
        } else if (e.key === "Enter") executar("abrir");
        else if (e.key === "F2") executar("renomear");
        else if (e.key === "Delete" && !naBusca) executar("excluir", janela.rodape.querySelector('[data-acao="excluir"]'));
        else return;
        e.preventDefault();
    });
    // Soltar um arquivo de timeline aqui leva direto à conferência da importação
    janela.aoSoltar(arquivos => {
        const arquivo = separarArquivos(arquivos).arquivo || arquivos[0];
        if (!ehArquivoDeTimeline(arquivo)) return avisar(motivoDaRecusa(arquivo.name), "warning");
        janela.fechar();
        abrirImportacao(anchorEl, arquivos);
    });

    marcar();
    el("busca").focus();
    await recarregar(SEQUENCE_MANAGER.getActiveSequence()?.dbId ?? null);
}
