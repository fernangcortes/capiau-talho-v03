/**
 * Faixa "Preparar nomes" da aba Docs: põe elenco e equipe no projeto ANTES da transcrição.
 * Créditos colados (ou um documento da aba) viram uma lista; a pessoa confere e grava. Abre
 * dentro da aba, empurrando os documentos. Servidor: src/services/elenco.py. Sem IA e sem custo.
 */
import { STATE } from "./state.js";
import { CapIAuAPI } from "./api.js";
import { CREDITS_NORMALIZER, isLikelyRole, toTitleCaseName } from "./creditsNormalizer.js";
import { showConfirmModal } from "./dialogs.js";
import { getActiveQuerySelector } from "./workspaceManager.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const chave = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const limpo = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const avisar = (texto, tipo = "info") => { if (window.showToast) window.showToast(texto, tipo); };
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

const EMPRESA = /\b(associados|advogados|ltda|filmes|studios?|estúdios?|produtora|fórum|casa|escritório|universidade|secretaria|hotel|restaurante|clínica|contabilidade)(?![a-zà-ú])/i;

/** "Karin" e "Detetive Carlos" são personagens; "Advogada" e "Figuração (Casa de Chá)" são só funções. */
export function nomeDePersonagem(texto) {
    const t = limpo(texto);
    if (!t || /^(figuraç|locaç|produção$|geral$|elenco$)/i.test(t) || t.split(" ").length > 4) return "";
    return t.split(" ").some(p => p.length > 2 && /^[A-ZÀ-Ú]/.test(p) && !isLikelyRole(p)) ? t : "";
}

/** Resultado de CREDITS_NORMALIZER.extractCreditsFromText → itens para conferir no servidor. */
export function itensDosCreditos(lidos) {
    const semSecoes = lidos.every(c => c.section === "Geral");
    return lidos.map(c => {
        const papeis = c.allRoles || [c.role];
        const doElenco = /elenco|cast/i.test(c.section || "");
        const personagem = doElenco || semSecoes ? nomeDePersonagem(papeis[0]) : "";
        const resto = papeis.filter((p, i) => !(personagem && i === 0) && !/^(geral|elenco|produção)$/i.test(p));
        const funcao = [doElenco || personagem ? "Elenco" : "", ...resto.slice(0, 3)].filter(Boolean).join("; ");
        return { nome: c.name, funcao: funcao || limpo(papeis[0]), personagem };
    });
}

/** Linha do servidor → linha da tela, já com o que vem marcado. */
export function prepararLinha(l) {
    const p = l.personagem || {};
    const jaTem = l.cadastro || {};
    const acrescenta = (!jaTem.funcao && l.funcao) || (p.nome && chave(jaTem.personagem) !== chave(p.nome));
    return {
        situacao: l.situacao, candidatos: l.candidatos || [], cadastro: l.cadastro, rejeitado: Boolean(l.rejeitado),
        nomeCreditos: l.nome, nome: l.nome, funcao: l.funcao || "", apelidos: (l.apelidos || []).join(", "),
        personagem: p.nome || "", noRoteiro: p.no_roteiro || null, atorAtual: p.ator_atual || null, usarRoteiro: false,
        escolha: l.situacao === "grafia" ? "creditos" : null, candidato: null, aberta: false,
        marcado: l.situacao === "grafia" || (l.situacao === "novo" && !l.rejeitado && !EMPRESA.test(l.nome)) || (l.situacao === "igual" && Boolean(acrescenta)),
    };
}

const temEscolha = (l) => (l.situacao === "grafia" || l.situacao === "duvida") && !l.candidatos.length;

/** O que será gravado. Dúvida sem resposta fica de fora e é contada em `pendentes`. */
export function montarPedido(linhas) {
    const pedidos = new Map();
    let pendentes = 0;
    const incluir = (l) => {
        if (pedidos.has(l)) return pedidos.get(l);
        const deLa = l.cadastro && l.escolha !== "outra" ? [l.cadastro.nome] : [];
        const personagem = limpo(l.usarRoteiro && l.noRoteiro ? l.noRoteiro : l.personagem);
        const p = {
            nome: limpo(l.nome), eram: deLa.filter(n => n !== limpo(l.nome)), funcao: limpo(l.funcao),
            apelidos: l.apelidos.split(",").map(limpo).filter(Boolean), personagem,
            personagem_era: l.noRoteiro && !l.usarRoteiro && personagem ? l.noRoteiro : null,
        };
        pedidos.set(l, p);
        return p;
    };
    for (const l of linhas) {
        if (l.candidatos.length && l.candidato === null) { pendentes += 1; continue; }
        if (temEscolha(l) && !l.escolha) { pendentes += 1; continue; }
        if (l.candidatos.length && l.candidato !== "outra") {
            const alvo = linhas.find(x => x !== l && x.nomeCreditos === l.candidato && !x.candidatos.length);
            if (!alvo) { pendentes += 1; continue; }
            const p = incluir(alvo);
            p.eram.push(l.cadastro.nome);
            p.apelidos.push(...l.apelidos.split(",").map(limpo).filter(a => a && !p.apelidos.includes(a)));
            continue;
        }
        if (l.marcado && limpo(l.nome)) incluir(l);
    }
    return { pessoas: [...pedidos.values()], pendentes };
}

/** Frase sobre os nomes na janela de transcrição; `nomes` vem de elenco.nomes_para_transcrever. */
export function textoDosNomes(nomes) {
    if (!nomes) return "";
    const n = nomes.no_projeto;
    if (!n) return "Nomes: nenhum cadastrado. O transcritor vai ouvir nomes de pessoas e personagens sem saber como se escrevem.";
    const lista = plural(n, "nome do projeto", "nomes do projeto");
    if (!nomes.ligado) return `Nomes: nenhum será ensinado, porque "Ensinar os nomes do projeto ao transcritor" está desligado em Configurações. A grafia de ${lista} é conferida depois, sem custo.`;
    if (!nomes.recebe) return `Nomes: ${nomes.motor} não recebe nomes. A grafia de ${lista} é conferida depois, sem custo.`;
    if (nomes.ensinados < n) return `Nomes: ${nomes.ensinados} de ${n} serão ensinados ao transcritor (é o que cabe em ${nomes.motor}). O resto é conferido depois, sem custo.`;
    return `Nomes: ${plural(n, "será ensinado", "serão ensinados")} ao transcritor (pessoas, apelidos e personagens).`;
}

const semNomesLiberado = new Set(); // projetos em que a pessoa já escolheu transcrever assim mesmo

/** Antes de transcrever um vídeo só: true = pode seguir. Sem nenhum nome no projeto, oferece prepará-los. */
export async function conferirNomesAntes(depois) {
    const projeto = STATE.currentProjectId;
    let nomes;
    try { nomes = await CapIAuAPI.fetchTranscriberNames(projeto); } catch (_) { return true; } // aviso nunca impede de transcrever
    if (nomes.no_projeto || semNomesLiberado.has(projeto)) {
        avisar(textoDosNomes(nomes));
        return true;
    }
    const r = await showConfirmModal({
        title: "Transcrever sem nomes?",
        message: textoDosNomes(nomes) + "\n\nPara ensinar, basta colar os créditos do filme ou digitar os nomes.",
        confirmText: "Transcrever assim", extraText: "Preparar nomes", danger: false,
    });
    if (r === "extra") abrirPreparoDeNomes(depois);
    else if (r) semNomesLiberado.add(projeto);
    return r === true;
}

let painel = null;
/** Abre a faixa. `depois` = {rotulo, acao}: o botão que aparece quando os nomes estiverem gravados. */
export function abrirPreparoDeNomes(depois = null) {
    getActiveQuerySelector('[data-tab="tab-docs"]')?.click();
    painel?.abrir(depois);
}

class ElencoPainel {
    constructor(botao, faixa) {
        this.botao = botao;
        this.faixa = faixa;
        this.zerar();
        botao.addEventListener("click", () => (this.aberta ? this.fechar() : this.abrir()));
        faixa.addEventListener("click", (e) => this.aoClicar(e));
        faixa.addEventListener("input", (e) => this.aoEditar(e));
        faixa.addEventListener("change", (e) => this.aoEscolher(e));
        STATE.on("projectChanged", () => { this.zerar(); if (this.aberta) this.abrir(); });
    }

    zerar() {
        this.linhas = [];
        this.docs = [];
        this.texto = "";
        this.doc = "";
        this.estado = "";
        this.semAtor = 0;
        this.depois = null;
        this.gravou = false;
        this.projeto = null;
    }

    get aberta() { return this.faixa.style.display !== "none"; }
    $(seletor) { return this.faixa.querySelector(seletor); }

    fechar() {
        this.faixa.style.display = "none";
        this.botao.classList.remove("toggle-on");
        this.botao.setAttribute("aria-expanded", "false");
    }

    async abrir(depois = null) {
        this.faixa.style.display = "flex";
        this.botao.classList.add("toggle-on");
        this.botao.setAttribute("aria-expanded", "true");
        if (depois) this.depois = depois;
        const projeto = STATE.currentProjectId;
        if (this.projeto !== projeto) { // reabrir não perde o que já foi conferido
            this.projeto = projeto;
            await this.carregar([]);
        } else this.desenhar();
        this.faixa.scrollIntoView?.({ block: "nearest" });
    }

    async carregar(itens) {
        const projeto = this.projeto;
        try {
            const [r, docs] = await Promise.all([CapIAuAPI.checkCast(projeto, itens), CapIAuAPI.fetchDocuments(projeto).catch(() => [])]);
            if (projeto !== this.projeto) return;
            this.linhas = r.linhas.map(prepararLinha);
            this.semAtor = r.personagens_sem_ator;
            const deCreditos = (d) => (/cr[eé]dit|ficha|elenco|equipe/i.test(d.filename) ? 0 : d.doc_type === "script" ? 2 : 1);
            this.docs = [...docs].sort((a, b) => deCreditos(a) - deCreditos(b));
        } catch (e) {
            this.estado = "Não deu para ler o cadastro: " + e.message;
        }
        this.desenhar();
    }

    async lerTexto() {
        const itens = itensDosCreditos(CREDITS_NORMALIZER.extractCreditsFromText(this.texto));
        this.gravou = false;
        this.estado = itens.length ? `${plural(itens.length, "nome lido", "nomes lidos")}. Confira antes de gravar.`
            : "Nenhum nome encontrado. Use uma linha por função, como: Direção — Nome Sobrenome.";
        await this.carregar(itens);
    }

    async adicionar() {
        const campo = this.$('[data-campo="novo"]');
        const nome = limpo(campo.value);
        if (!nome) { campo.focus(); return; }
        const certo = nome === nome.toLowerCase() || nome === nome.toUpperCase() ? toTitleCaseName(nome) : nome;
        const repetida = this.linhas.find(l => chave(l.nome) === chave(certo));
        if (repetida) {
            repetida.aberta = true;
            this.estado = `${repetida.nome} já está na lista.`;
            this.desenhar();
            return;
        }
        try {
            const r = await CapIAuAPI.checkCast(this.projeto, [{ nome: certo }]);
            const nova = prepararLinha(r.linhas.find(l => l.nome === certo && !l.candidatos.length) || r.linhas[0]);
            nova.aberta = true;
            nova.digitado = true;
            if (nova.situacao === "novo") nova.marcado = true;
            // Se é alguém do cadastro com outra grafia, a linha antiga dá lugar à escolha entre as duas
            this.linhas = [nova, ...this.linhas.filter(l => !nova.cadastro || l.cadastro?.nome !== nova.cadastro.nome)];
            this.estado = nova.situacao === "novo" ? "" : `${certo} parece alguém já cadastrado. Confira.`;
        } catch (e) {
            this.estado = "Não deu para conferir o nome: " + e.message;
        }
        this.desenhar();
        const outro = this.$('[data-campo="novo"]');
        if (outro) outro.focus();
    }

    async gravar() {
        const { pessoas, pendentes } = montarPedido(this.linhas);
        if (!pessoas.length) return;
        const botao = this.$('[data-acao="gravar"]');
        if (botao) { botao.disabled = true; botao.textContent = "Gravando..."; }
        try {
            const r = await CapIAuAPI.saveCast(this.projeto, pessoas);
            const partes = [r.criadas && plural(r.criadas, "pessoa nova", "pessoas novas"), r.renomeadas && plural(r.renomeadas, "nome corrigido", "nomes corrigidos"),
                r.personagens && plural(r.personagens, "personagem", "personagens")].filter(Boolean);
            this.estado = [`Gravado${partes.length ? ": " + partes.join(", ") : ""}.`, textoDosNomes(r.nomes), ...r.avisos,
                pendentes ? `${plural(pendentes, "dúvida ficou", "dúvidas ficaram")} sem resposta e não mudou nada.` : ""].filter(Boolean).join("\n");
            this.gravou = true;
            STATE.emit("elencoAtualizado", this.projeto);
            // Com dúvida em aberto os créditos continuam na lista, para responder depois
            await this.carregar(pendentes && this.texto ? itensDosCreditos(CREDITS_NORMALIZER.extractCreditsFromText(this.texto)) : []);
        } catch (e) {
            this.estado = "Não deu para gravar: " + e.message;
            this.desenhar();
        }
    }

    // ── Eventos ──

    linhaDe(el) { return this.linhas[Number(el.closest("[data-i]")?.dataset.i)]; }

    aoClicar(e) {
        const alvo = e.target.closest("[data-acao]");
        if (!alvo || alvo.type === "checkbox" || alvo.type === "radio") return;
        const acao = alvo.dataset.acao;
        if (acao === "ler") this.lerTexto();
        else if (acao === "adicionar") this.adicionar();
        else if (acao === "gravar") this.gravar();
        else if (acao === "fechar") this.fechar();
        else if (acao === "depois") { const d = this.depois; this.depois = null; this.desenhar(); (d?.acao || (() => window.libraryInstance?.triggerTranscribeAll()))(); }
        else if (acao === "abrir") { const l = this.linhaDe(alvo); l.aberta = !l.aberta; this.desenhar(); }
    }

    aoEditar(e) {
        const campo = e.target.dataset.campo;
        if (campo === "texto") { this.texto = e.target.value; this.$('[data-acao="ler"]').disabled = !this.texto.trim(); return; }
        const l = this.linhaDe(e.target);
        if (!l || !campo) return;
        l[campo] = e.target.value;
        if (!temEscolha(l) && !l.marcado) {
            l.marcado = true;
            const caixa = e.target.closest("[data-i]").querySelector('[data-acao="marcar"]');
            if (caixa) caixa.checked = true;
        }
        this.atualizarRodape();
    }

    aoEscolher(e) {
        const { acao, campo } = e.target.dataset;
        if (campo === "documento") {
            const doc = this.docs.find(d => String(d.id) === e.target.value);
            this.doc = e.target.value;
            if (doc) { this.texto = doc.content || ""; this.desenhar(); }
            return;
        }
        if (acao === "todos") {
            this.linhas.filter(l => l.situacao === "novo").forEach(l => { l.marcado = e.target.checked; });
            this.desenhar();
            return;
        }
        const l = this.linhaDe(e.target);
        if (!l || !acao) return;
        if (acao === "marcar") { l.marcado = e.target.checked; this.atualizarRodape(); return; }
        if (acao === "escolha") {
            l.escolha = e.target.value;
            l.marcado = true;
            l.nome = l.escolha === "cadastro" ? l.cadastro.nome : l.nomeCreditos;
            l.apelidos = l.escolha === "outra" ? "" : (l.cadastro.apelidos || []).join(", ");
        } else if (acao === "candidato") l.candidato = e.target.value || null;
        else if (acao === "roteiro") l.usarRoteiro = e.target.value === "roteiro";
        this.desenhar();
    }

    // ── Desenho ──

    atualizarRodape() {
        const botao = this.$('[data-acao="gravar"]');
        const { pessoas, pendentes } = montarPedido(this.linhas);
        if (botao) {
            botao.disabled = !pessoas.length;
            botao.hidden = !pessoas.length && this.gravou;
            botao.textContent = pessoas.length ? `Gravar ${plural(pessoas.length, "nome", "nomes")}` : "Nada para gravar";
        }
        const nota = this.$(".elenco-pendentes");
        if (nota) nota.textContent = pendentes ? `${plural(pendentes, "dúvida", "dúvidas")} sem resposta: ${pendentes === 1 ? "fica" : "ficam"} de fora.` : "";
    }

    desenhar() {
        const rolagem = this.faixa.closest(".sidebar-content, .scrollable");
        const topo = rolagem?.scrollTop;
        const cadastroAberto = this.$("details")?.open;
        const conferir = this.linhas.filter(l => temEscolha(l) || l.candidatos.length);
        const novos = this.linhas.filter(l => l.situacao === "novo");
        const ja = this.linhas.filter(l => !conferir.includes(l) && l.situacao !== "novo");
        const depois = this.depois?.rotulo || "Transcrever pendentes";
        this.faixa.innerHTML = `
            <section>
                <label class="elenco-titulo" for="elenco-texto">1. Créditos ou lista de nomes</label>
                ${this.docs.length ? `<select data-campo="documento" aria-label="Usar um documento já enviado">
                    <option value="">Usar um documento já enviado...</option>
                    ${this.docs.map(d => `<option value="${d.id}" ${String(d.id) === this.doc ? "selected" : ""}>${esc(d.filename)}</option>`).join("")}</select>` : ""}
                <textarea id="elenco-texto" data-campo="texto" rows="2" spellcheck="false" placeholder="Cole aqui. Exemplo:&#10;Karin — NOME DA ATRIZ&#10;Direção: Nome Sobrenome">${esc(this.texto)}</textarea>
                <div class="elenco-acoes">
                    <button class="btn-secondary" data-acao="ler" ${this.texto.trim() ? "" : "disabled"}>Ler nomes</button>
                    <span class="elenco-nota">Lido neste computador, sem custo.</span>
                </div>
            </section>
            <section>
                <label class="elenco-titulo" for="elenco-novo">2. Conferir</label>
                <form class="elenco-acoes" onsubmit="return false">
                    <input id="elenco-novo" type="text" data-campo="novo" placeholder="Adicionar alguém à mão" autocomplete="off">
                    <button class="btn-secondary" data-acao="adicionar">Adicionar</button>
                </form>
                ${conferir.length ? `<h4>Mesma pessoa? (${conferir.length})</h4>${conferir.map(l => this.desenharLinha(l)).join("")}` : ""}
                ${novos.length ? `<h4><label><input type="checkbox" data-acao="todos" ${novos.every(l => l.marcado) ? "checked" : ""}> Novos (${novos.length})</label></h4>${novos.map(l => this.desenharLinha(l)).join("")}` : ""}
                ${ja.length ? `<details ${cadastroAberto || ja.some(l => l.aberta) || !(conferir.length || novos.length || this.gravou) ? "open" : ""}><summary>Já no cadastro (${ja.length})</summary>${ja.map(l => this.desenharLinha(l)).join("")}</details>` : ""}
                ${this.linhas.length ? "" : `<p class="elenco-nota">Ninguém cadastrado ainda.</p>`}
                ${this.semAtor ? `<p class="elenco-nota">${plural(this.semAtor, "personagem do roteiro sem ator também será ensinada", "personagens do roteiro sem ator também serão ensinadas")}. Para tirar alguma, use Entidades do Projeto.</p>` : ""}
            </section>
            <div class="elenco-rodape">
                ${this.estado ? `<p class="elenco-estado" role="status">${esc(this.estado)}</p>` : ""}
                <span class="elenco-pendentes elenco-nota"></span>
                <div class="elenco-acoes">
                    <button class="btn-primary" data-acao="gravar"></button>
                    ${this.gravou ? `<button class="btn-primary" data-acao="depois"><i class="fa-solid fa-microphone-lines"></i> 3. ${esc(depois)}</button>` : ""}
                    <button class="btn-secondary" data-acao="fechar">Fechar</button>
                </div>
            </div>`;
        const todos = this.$('[data-acao="todos"]');
        if (todos) todos.indeterminate = !todos.checked && novos.some(l => l.marcado);
        this.atualizarRodape();
        if (rolagem) rolagem.scrollTop = topo;
    }

    desenharLinha(l) {
        const i = this.linhas.indexOf(l);
        const radio = (acao, valor, marcado, texto, origem) => `<label class="elenco-opcao ${marcado ? "escolhida" : ""}">
            <input type="radio" name="elenco-${acao}-${i}" data-acao="${acao}" value="${valor}" ${marcado ? "checked" : ""}>
            <span>${esc(texto)}${origem ? `<small>${esc(origem)}</small>` : ""}</span></label>`;
        const campo = (nome, rotulo, dica = "") => `<label>${rotulo}<input type="text" data-campo="${nome}" value="${esc(l[nome])}" placeholder="${dica}" autocomplete="off"></label>`;
        let corpo = "";
        if (l.candidatos.length) {
            corpo = `<div class="elenco-topo"><strong>${esc(l.cadastro.nome)}</strong><small>no cadastro</small></div>
                <select data-acao="candidato" aria-label="Quem é ${esc(l.cadastro.nome)}">
                    <option value="">Quem é nos créditos?</option>
                    ${l.candidatos.map(c => `<option value="${esc(c)}" ${l.candidato === c ? "selected" : ""}>É ${esc(c)}</option>`).join("")}
                    <option value="outra" ${l.candidato === "outra" ? "selected" : ""}>É outra pessoa, deixar como está</option>
                </select>`;
        } else if (temEscolha(l)) {
            corpo = `<div class="elenco-par">
                    ${radio("escolha", "creditos", l.escolha === "creditos", l.nomeCreditos, l.digitado ? "você digitou" : "créditos")}
                    ${radio("escolha", "cadastro", l.escolha === "cadastro", l.cadastro.nome, "cadastro")}
                </div>${radio("escolha", "outra", l.escolha === "outra", "São duas pessoas", "")}`;
        } else {
            corpo = `<div class="elenco-topo"><input type="checkbox" data-acao="marcar" aria-label="Gravar ${esc(l.nome)}" ${l.marcado ? "checked" : ""}>
                <input type="text" class="elenco-nome" data-campo="nome" value="${esc(l.nome)}" aria-label="Nome" autocomplete="off"></div>`;
        }
        const troca = l.cadastro && !(temEscolha(l) && !l.escolha) && l.escolha !== "outra" && !l.candidatos.length && limpo(l.nome) !== l.cadastro.nome ? `Ao gravar, "${l.cadastro.nome}" vira "${limpo(l.nome)}" também nos rostos, falas e descrições.`
            : l.candidato && l.candidato !== "outra" ? `Ao gravar, "${l.cadastro.nome}" é juntado a "${l.candidato}". Isso não se desfaz.` : "";
        const resumo = [l.funcao, l.personagem && `faz ${l.personagem}`, l.apelidos && `apelidos: ${l.apelidos}`, l.rejeitado && "rejeitado antes em Entidades",
            l.cadastro?.status === "suggested" && "sugestão ainda não confirmada"].filter(Boolean).join(" · ");
        const trocaDeAtor = l.atorAtual && l.personagem && chave(l.atorAtual) !== chave(l.nome) && l.atorAtual !== l.cadastro?.nome ? `Hoje ${l.personagem} está ligada a ${l.atorAtual}.` : "";
        return `<div class="elenco-linha" data-i="${i}">
            ${corpo}
            ${l.candidatos.length ? "" : `<button class="elenco-resumo" data-acao="abrir" aria-expanded="${l.aberta}" title="Função, personagem e apelidos"><i class="fa-solid fa-chevron-${l.aberta ? "down" : "right"}"></i> ${esc(resumo || "função, personagem, apelidos")}</button>`}
            ${l.aberta && !l.candidatos.length ? `<div class="elenco-campos">${campo("funcao", "Função")}${campo("personagem", "Personagem")}${campo("apelidos", "Apelidos", "Suzy, Su")}</div>` : ""}
            ${l.noRoteiro && l.personagem ? `<div class="elenco-par">${radio("roteiro", "creditos", !l.usarRoteiro, l.personagem, "personagem, nos créditos")}${radio("roteiro", "roteiro", l.usarRoteiro, l.noRoteiro, "personagem, no roteiro")}</div>` : ""}
            ${[troca, trocaDeAtor].filter(Boolean).map(t => `<p class="elenco-nota">${esc(t)}</p>`).join("")}
        </div>`;
    }
}

export function initElencoPainel() {
    const botao = document.getElementById("btn-preparar-nomes");
    const faixa = document.getElementById("elenco-faixa");
    if (!botao || !faixa) return null;
    painel = new ElencoPainel(botao, faixa);

    // "Transcrever Vídeo Atual" mora em panels.js. O ouvinte de captura roda antes do dele, no próprio
    // botão (que muda de janela junto com o painel), e repete o clique quando estiver liberado.
    const transcrever = document.getElementById("btn-transcribe-now");
    let liberado = false;
    transcrever?.addEventListener("click", async (e) => {
        if (liberado || !STATE.activeVideo) return;
        e.stopImmediatePropagation();
        const nome = STATE.activeVideo.filename;
        const repetir = () => { liberado = true; try { transcrever.click(); } finally { liberado = false; } };
        if (await conferirNomesAntes({ rotulo: `Transcrever ${nome}`, acao: () => transcrever.click() })) repetir();
    }, true);
    return painel;
}
