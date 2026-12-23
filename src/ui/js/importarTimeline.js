// Painel Importar timeline: escolher o arquivo, conferir as mídias e só então gravar.
import { STATE } from "./state.js";
import { CapIAuAPI } from "./api.js";
import { resolveTargetContext } from "./dialogs.js";
import {
    escapar, formatarDuracao, frasesDoConteudo, htmlMiniatura, plural, situacaoDaMidia, sugerirMidias,
} from "./timelineCatalogo.js";

const FPS_EDL = [["23.976", "23,976"], ["24", "24"], ["25", "25"], ["29.97", "29,97"], ["30", "30"], ["50", "50"], ["59.94", "59,94"], ["60", "60"]];
const CHAVE_MAX = "capiau_timeline_janela_max";
const ICONE = {
    falta: '<i class="fa-solid fa-link-slash tl-falta"></i>',
    conferir: '<i class="fa-solid fa-triangle-exclamation tl-conferir"></i>',
    ok: '<i class="fa-solid fa-check tl-ok"></i>',
};

export function ehArquivoDeTimeline(arquivo) {
    return /\.(otio|xml|edl|fcpxml|kdenlive)$/i.test(arquivo?.name || "");
}

/** Separa o que foi solto ou escolhido junto: a timeline e as legendas dela (o Kdenlive as grava à parte). */
export function separarArquivos(arquivos) {
    const legendas = arquivos.filter(a => /\.(ass|srt)$/i.test(a?.name || ""));
    const outros = arquivos.filter(a => a && !legendas.includes(a));
    return { arquivo: outros.find(ehArquivoDeTimeline) || outros[0] || null, legendas };
}

/** Janela no padrão do Talho: cabeçalho, corpo e rodapé; Esc e clique fora fecham. */
export function criarJanela(doc, { id, titulo, icone, largura }) {
    if (!doc?.body || doc.getElementById(id)) return null;
    const focoAnterior = doc.activeElement;
    const fundo = doc.createElement("div");
    fundo.className = "modal-overlay active";
    fundo.id = id;
    fundo.innerHTML = `
        <div class="modal-content glassmorphism tl-janela" role="dialog" aria-modal="true" tabindex="-1" aria-label="${escapar(titulo)}" style="max-width:${Number(largura)}px">
            <div class="tl-topo"><i class="fa-solid ${icone}"></i><h2>${escapar(titulo)}</h2><span class="tl-sub"></span><span class="tl-acoes"></span>
                <button type="button" class="tl-btn icone tl-max" aria-label="Maximizar"><i class="fa-solid fa-expand"></i></button>
                <button type="button" class="tl-btn icone tl-fechar" aria-label="Fechar"><i class="fa-solid fa-xmark"></i></button></div>
            <div class="tl-corpo"></div>
            <div class="tl-rodape"></div>
        </div>`;
    const caixa = fundo.firstElementChild;
    const parte = c => caixa.querySelector(c);
    let aoSoltar = null;
    // Na window: a janela aberta decide o Esc antes dos módulos que escutam no document
    const alvoTeclas = doc.defaultView || doc;
    const fechar = () => {
        alvoTeclas.removeEventListener("keydown", tecla, true);
        fundo.remove();
        doc.getElementById("global-tooltip")?.classList.remove("visible");
        focoAnterior?.focus?.();
    };
    const tecla = e => {
        // Uma confirmação aberta por cima cuida das próprias teclas
        if (doc.querySelector("[data-nle-dialog]")) return;
        if (e.key === "Escape" && !e.target.closest?.("[data-esc-local], .tl-nome")) {
            e.preventDefault();
            e.stopPropagation();
            fechar();
        }
    };
    alvoTeclas.addEventListener("keydown", tecla, true);
    // Atalhos do editor (Delete, espaço, setas...) não podem agir na timeline por trás
    caixa.addEventListener("keydown", e => e.stopPropagation());
    fundo.addEventListener("mousedown", e => { if (e.target === fundo) fechar(); });
    parte(".tl-fechar").addEventListener("click", fechar);
    // Maximizar vale para as duas janelas e fica lembrado neste computador
    const maximizar = sim => {
        caixa.classList.toggle("maximizada", sim);
        const b = parte(".tl-max");
        b.setAttribute("aria-label", sim ? "Restaurar" : "Maximizar");
        b.firstElementChild.className = `fa-solid ${sim ? "fa-compress" : "fa-expand"}`;
    };
    const alternar = () => {
        const sim = !caixa.classList.contains("maximizada");
        maximizar(sim);
        try { localStorage.setItem(CHAVE_MAX, sim ? "1" : "0"); } catch (_) { /* sem armazenamento: vale só agora */ }
    };
    try { maximizar(localStorage.getItem(CHAVE_MAX) === "1"); } catch (_) { /* começa no tamanho normal */ }
    parte(".tl-max").addEventListener("click", alternar);
    parte(".tl-topo").addEventListener("dblclick", e => { if (!e.target.closest("button")) alternar(); });
    fundo.addEventListener("dragover", e => { e.preventDefault(); e.stopPropagation(); if (aoSoltar) caixa.classList.add("soltando"); });
    fundo.addEventListener("dragleave", e => { if (!fundo.contains(e.relatedTarget)) caixa.classList.remove("soltando"); });
    fundo.addEventListener("drop", e => {
        e.preventDefault();
        e.stopPropagation();
        caixa.classList.remove("soltando");
        const demais = [...(e.dataTransfer?.files || [])].slice(1);  // depois do evento a lista fica vazia
        if (aoSoltar) arquivoSolto(e.dataTransfer).then(arquivo => arquivo && aoSoltar?.([arquivo, ...demais]));
    });
    doc.body.appendChild(fundo);
    return {
        fundo, caixa, fechar, corpo: parte(".tl-corpo"), rodape: parte(".tl-rodape"), acoes: parte(".tl-acoes"), sub: parte(".tl-sub"),
        aoSoltar(fn) { aoSoltar = fn; },
        /** Trocar o conteúdo apaga o botão focado; sem isto o Esc e o Tab saem da janela. */
        manterFoco() { if (!caixa.contains(doc.activeElement)) caixa.focus({ preventScroll: true }); },
        get aberta() { return fundo.isConnected; },
    };
}

/** O arquivo solto na janela. O Final Cut salva `.fcpxmld`, uma pasta com o Info.fcpxml dentro. */
export function arquivoSolto(transferencia) {
    const arquivo = transferencia?.files?.[0] || null;
    const entrada = transferencia?.items?.[0]?.webkitGetAsEntry?.();
    if (!entrada?.isDirectory || !/\.fcpxmld$/i.test(entrada.name)) return Promise.resolve(arquivo);
    return new Promise(pronto => entrada.getFile("Info.fcpxml", {},
        info => info.file(f => pronto(new File([f], entrada.name.replace(/d$/i, ""))), () => pronto(arquivo)),
        () => pronto(arquivo)));
}

/** Por que o arquivo não serve e, se for o projeto de um editor, como exportar a timeline dele. */
export function motivoDaRecusa(nome) {
    const dica = {
        prproj: "É o projeto do Premiere. Exporte a sequência como Final Cut Pro XML (.xml) e importe esse arquivo.",
        drp: "É o projeto do Resolve. Exporte a timeline como .otio, .fcpxml ou .xml e importe esse arquivo.",
        fcpxmld: "Abra a pasta .fcpxmld e escolha o Info.fcpxml que está dentro dela.",
    }[String(nome).toLowerCase().split(".").pop()];
    return dica || `"${nome}" não é um arquivo de timeline. Use .kdenlive, .otio, .xml, .edl ou .fcpxml.`;
}

export function mensagemDoErro(e) {
    try {
        const d = JSON.parse(e.message)?.detail;
        if (typeof d === "string") return d;
    } catch (_) { /* a mensagem já é texto */ }
    return e?.message || "Falha desconhecida.";
}

function midiasDoProjeto() {
    const deste = m => !m.project_id || String(m.project_id) === String(STATE.currentProjectId);
    const item = (tipo, m) => ({ tipo, id: m.id, nome: m.filename || m.title || `${tipo} ${m.id}`, titulo: m.title || "", duracao: Number(m.duration) || 0 });
    return [
        ...(STATE.allVideos || []).filter(v => !v.is_subclip && deste(v)).map(v => item("video", v)),
        ...(STATE.allPhotos || []).filter(deste).map(p => item("photo", p)),
    ];
}

export function abrirImportacao(anchorEl = null, arquivoInicial = null) {
    const { doc } = resolveTargetContext(anchorEl);
    const projeto = STATE.currentProjectId;
    const janela = criarJanela(doc, { id: "importar-timeline-dialog", titulo: "Importar timeline", icone: "fa-file-import", largura: 720 });
    if (!janela) return;
    const est = { arquivo: null, dados: null, escolhas: {}, filtro: "todas", localizando: null, fps: null, pedido: 0, nome: null, legendas: [] };
    const seletor = doc.createElement("input");
    seletor.type = "file";
    seletor.accept = ".otio,.xml,.edl,.fcpxml,.kdenlive,.ass,.srt";
    seletor.multiple = true;
    seletor.hidden = true;
    janela.caixa.appendChild(seletor);
    seletor.addEventListener("change", () => { if (seletor.files[0]) receber([...seletor.files]); seletor.value = ""; });
    janela.aoSoltar(receber);

    function telaEscolher(erro = "") {
        est.dados = null;
        janela.sub.textContent = "";
        janela.acoes.innerHTML = "";
        janela.corpo.innerHTML = `
            <button type="button" class="tl-soltar" data-acao="escolher">
                <i class="fa-solid fa-file-import"></i>
                <span>Solte o arquivo da timeline aqui ou clique para escolher</span>
                <small>Kdenlive: .kdenlive (com o .ass, se houver legenda) ou .otio · Premiere: .xml · Resolve: .otio, .xml ou .edl · Final Cut: .fcpxml</small>
            </button>
            ${erro ? `<p class="tl-erro" role="alert">${escapar(erro)}</p>` : ""}`;
        janela.rodape.innerHTML = `<span class="tl-dica">Nada é gravado antes de você conferir</span><button type="button" class="tl-btn" data-acao="cancelar">Cancelar</button>`;
        janela.corpo.querySelector("button").focus();
    }

    async function receber(arquivos) {
        const { arquivo, legendas } = separarArquivos(arquivos);
        if (!arquivo && legendas.length) {
            // Legenda solta com o projeto já aberto na conferência: só relê, sem perder as escolhas
            if (!est.dados || !/\.kdenlive$/i.test(est.arquivo.name)) return telaEscolher("A legenda entra junto com o projeto do Kdenlive: solte o .kdenlive e o arquivo de legenda.");
            est.legendas = legendas;
            return analisar();
        }
        if (!ehArquivoDeTimeline(arquivo)) return telaEscolher(motivoDaRecusa(arquivo.name));
        Object.assign(est, { arquivo, legendas: /\.kdenlive$/i.test(arquivo.name) ? legendas : [], dados: null, fps: null, escolhas: {}, filtro: "todas", localizando: null, nome: null });
        janela.corpo.innerHTML = `<p class="tl-vazio"><i class="fa-solid fa-circle-notch fa-spin"></i> Lendo ${escapar(arquivo.name)}…</p>`;
        janela.rodape.innerHTML = `<span class="tl-dica"></span><button type="button" class="tl-btn" data-acao="cancelar">Cancelar</button>`;
        janela.manterFoco();
        await analisar();
    }

    async function analisar() {
        const pedido = ++est.pedido;
        const primeira = !est.dados;
        janela.caixa.classList.toggle("ocupada", !primeira);
        try {
            const dados = await CapIAuAPI.analisarImportacao(projeto, est.arquivo, { escolhas: est.escolhas, edlFps: fpsDoEdl(), legendas: est.legendas });
            if (pedido !== est.pedido || !janela.aberta) return;
            est.dados = dados;
            // Sem escolha ainda: mostra o frame rate que o servidor deduziu do EDL
            if (!est.fps) est.fps = FPS_EDL.map(([v]) => v).sort((a, b) => Math.abs(a - dados.fps) - Math.abs(b - dados.fps))[0];
            if (est.nome === null) est.nome = dados.nome;
            telaConferir();
            janela.manterFoco();
        } catch (e) {
            if (pedido !== est.pedido || !janela.aberta) return;
            if (primeira) telaEscolher(mensagemDoErro(e));
            else window.showToast?.(mensagemDoErro(e), "error");
        } finally {
            if (pedido === est.pedido) janela.caixa.classList.remove("ocupada");
        }
    }

    const fpsDoEdl = () => (/\.edl$/i.test(est.arquivo?.name || "") ? est.fps : null);

    function telaConferir() {
        const d = est.dados;
        const { vem, fora } = frasesDoConteudo(d.contagem);
        if (d.contagem?.ajustes_de_imagem) vem.push(plural(d.contagem.ajustes_de_imagem, "ajuste de posição, zoom, cor ou desfoque", "ajustes de posição, zoom, cor ou desfoque"));
        if (d.contagem?.legendas && !vem.some(t => t.includes("legenda"))) vem.push(plural(d.contagem.legendas, "legenda", "legendas"));
        janela.sub.textContent = est.arquivo.name;
        janela.sub.title = est.arquivo.name;
        janela.acoes.innerHTML = `<button type="button" class="tl-btn" data-acao="escolher">Trocar arquivo</button>`;
        const fps = /\.edl$/i.test(est.arquivo.name)
            ? `<label class="tl-fps" data-tooltip="O EDL não informa o frame rate; escolha o do projeto original"><select class="nle-select" data-el="fps" aria-label="Frame rate do EDL">${FPS_EDL.map(([v, n]) => `<option value="${v}"${v === est.fps ? " selected" : ""}>${n} fps</option>`).join("")}</select></label>`
            : `${String(Math.round(d.fps * 1000) / 1000).replace(".", ",")} fps`;
        janela.corpo.innerHTML = `
            <div class="tl-resumo"><b>${plural(d.clipes, "clipe", "clipes")}</b><span>${plural(d.pistas, "pista", "pistas")} · ${formatarDuracao(d.duracao_s)} · ${d.width} × ${d.height} ·</span> ${fps}</div>
            <div class="tl-mini grande">${htmlMiniatura(d.miniatura, { rotulos: true })}</div>
            <div class="tl-filtros"><span class="tl-chips" data-el="chips"></span></div>
            <div class="tl-lista midias" data-el="midias"></div>
            <div class="tl-conteudo">
                ${vem.map(t => `<span>${ICONE.ok} ${escapar(t)}</span>`).join("")}
                ${fora.map(t => `<span><i class="fa-solid fa-minus tl-conferir"></i> ${escapar(t)}</span>`).join("")}
                ${(d.avisos || []).map(t => `<span><i class="fa-solid fa-circle-info"></i> ${escapar(t)}</span>`).join("")}
            </div>`;
        janela.rodape.innerHTML = `
            <input class="tl-campo tl-nome-novo" data-el="nome" aria-label="Nome da timeline" value="${escapar(est.nome)}">
            <button type="button" class="tl-btn" data-acao="cancelar">Cancelar</button>
            <button type="button" class="tl-btn" data-acao="importar" data-tooltip="Salva no projeto sem trocar de aba">Só importar</button>
            <button type="button" class="tl-btn principal" data-acao="importar-abrir">Importar e abrir</button>`;
        desenharMidias();
    }

    function desenharMidias() {
        const midias = est.dados.midias.map(m => ({ ...m, sit: situacaoDaMidia(m) }));
        const n = { todas: midias.length, falta: 0, conferir: 0, ok: 0 };
        midias.forEach(m => { n[m.sit.grupo] += 1; });
        if (!n[est.filtro]) est.filtro = "todas";
        janela.caixa.querySelector('[data-el="chips"]').innerHTML = [["todas", "Todas"], ["falta", "Faltando"], ["conferir", "Conferir"], ["ok", "Encontradas"]]
            .filter(([k]) => k === "todas" || n[k])
            .map(([k, nome]) => `<button type="button" class="tl-chip${est.filtro === k ? " on" : ""}" data-filtro="${k}">${nome} ${n[k]}</button>`).join("");
        const area = janela.caixa.querySelector('[data-el="midias"]');
        area.innerHTML = midias.filter(m => est.filtro === "todas" || m.sit.grupo === est.filtro).map(m => {
            const i = est.dados.midias.findIndex(x => x.chave === m.chave);
            const destino = m.destino && m.destino.nome !== m.nome ? `${m.sit.texto}: ${m.destino.nome}` : m.sit.texto;
            const dica = [m.caminho && `No arquivo: ${m.caminho}`, m.destino && `No projeto: ${m.destino.caminho}`].filter(Boolean).join("\n");
            return `<div class="tl-midia" title="${escapar(dica)}">${ICONE[m.sit.grupo]}
                <span class="tl-nome">${escapar(m.nome)}</span><span class="tl-data">${plural(m.clipes, "clipe", "clipes")}</span>
                <span class="tl-data tl-corta">${escapar(destino)}</span>
                <button type="button" class="tl-btn" data-localizar="${i}">${m.destino ? "Trocar" : "Localizar"}</button></div>
                ${est.localizando === m.chave ? `<div class="tl-localizar" data-esc-local><div class="tl-filtros">
                    <input type="search" class="tl-campo" data-el="procurar" aria-label="Procurar mídia no projeto" placeholder="Procurar mídia no projeto" autocomplete="off" value="${escapar(m.nome.replace(/\.[^.]+$/, ""))}">
                    ${m.destino ? '<button type="button" class="tl-btn" data-acao="deixar-offline">Deixar offline</button>' : ""}
                    </div><div data-el="achados"></div></div>` : ""}`;
        }).join("") || `<p class="tl-vazio">Este arquivo não usa nenhuma mídia.</p>`;
        const procurar = area.querySelector('[data-el="procurar"]');
        if (procurar) {
            const projetoMidias = midiasDoProjeto();
            const mostrar = () => {
                const achados = sugerirMidias(procurar.value, projetoMidias);
                area.querySelector('[data-el="achados"]').innerHTML = achados.map(a => `
                    <button type="button" class="tl-achado" data-tipo="${a.tipo}" data-id="${Number(a.id)}">
                        <img alt="" loading="lazy" onerror="this.style.visibility='hidden'" src="/api/${a.tipo}/${Number(a.id)}/thumbnail">
                        <span class="tl-corta">${escapar(a.nome)}</span><span class="tl-data">${a.tipo === "video" ? formatarDuracao(a.duracao) : "foto"}</span></button>`).join("")
                    || `<p class="tl-vazio">Nada parecido no projeto. Adicione a mídia à biblioteca e use Religar offline em Abrir timeline.</p>`;
            };
            procurar.addEventListener("input", mostrar);
            procurar.addEventListener("keydown", e => {
                if (e.key === "Escape") { e.preventDefault(); est.localizando = null; desenharMidias(); }
            });
            mostrar();
            procurar.focus();
            procurar.select();
        }
    }

    async function importar(abrir, botao) {
        const original = botao.innerHTML;
        janela.rodape.querySelectorAll("button").forEach(b => { b.disabled = true; });
        botao.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> Importando';
        try {
            const r = await CapIAuAPI.confirmarImportacao(projeto, est.arquivo, { nome: est.nome, escolhas: est.escolhas, edlFps: fpsDoEdl(), legendas: est.legendas });
            window.logManager?.log("Timeline", `Importação de ${est.arquivo.name}: ${r.clips_imported} clipe(s), ${r.tracks} pista(s), ${r.clips_offline} offline.`, "ACTION");
            janela.fechar();
            if (abrir) await window.sequenceTabsManager.openSavedTimeline(r.timeline_id);
            window.showToast?.(`"${r.name}" importada com ${plural(r.clips_imported, "clipe", "clipes")}${r.clips_offline ? `, ${r.clips_offline} offline. Quando a mídia chegar, use Religar offline em Abrir timeline` : ""}.`, r.clips_offline ? "warning" : "success");
        } catch (e) {
            console.error("[ImportarTimeline]", e);
            window.showToast?.(mensagemDoErro(e), "error");
            if (!janela.aberta) return;
            janela.rodape.querySelectorAll("button").forEach(b => { b.disabled = false; });
            botao.innerHTML = original;
        }
    }

    function escolher(valor) {
        est.escolhas[est.localizando] = valor;
        est.localizando = null;
        desenharMidias();
        analisar();
    }

    janela.caixa.addEventListener("click", e => {
        const botao = e.target.closest("button");
        if (!botao || botao.disabled) return;
        const { acao, filtro, localizar, tipo, id } = botao.dataset;
        if (acao === "escolher") seletor.click();
        else if (acao === "cancelar") janela.fechar();
        else if (acao === "importar" || acao === "importar-abrir") importar(acao === "importar-abrir", botao);
        else if (acao === "deixar-offline") escolher(null);
        else if (filtro) { est.filtro = filtro; est.localizando = null; desenharMidias(); }
        else if (localizar !== undefined) {
            const chave = est.dados.midias[Number(localizar)].chave;
            est.localizando = est.localizando === chave ? null : chave;
            desenharMidias();
        } else if (tipo) escolher({ tipo, id: Number(id) });
    });
    janela.caixa.addEventListener("input", e => { if (e.target.dataset.el === "nome") est.nome = e.target.value; });
    janela.caixa.addEventListener("change", e => {
        if (e.target.dataset.el === "fps") { est.fps = e.target.value; analisar(); }
    });

    if (arquivoInicial) receber([arquivoInicial].flat());
    else telaEscolher();
}
