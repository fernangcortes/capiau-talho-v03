// creditsNormalizer.js - Central de Ficha Técnica, Extração por IA e Normalização de Nomes e GCs
import { STATE } from "./state.js";
import { TIMELINE_STATE, TIMELINE_HISTORY } from "./timelineState.js";
import { CapIAuAPI } from "./api.js";
import { abrirPreparoDeNomes } from "./elencoPainel.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** "Entrevista_ANA-01" → "entrevista ana 01": palavras inteiras, sem acento nem pontuação. */
const emPalavras = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const contemPalavras = (texto, trecho) => Boolean(trecho) && ` ${texto} `.includes(` ${trecho} `);

/** Linha do cadastro (POST .../elenco/conferir) → pessoa da ficha. Quem é do elenco aparece no GC com a personagem. */
function pessoaDaFicha(l) {
    const personagem = l.personagem?.nome || "";
    const funcao = l.funcao || "";
    const role = personagem ? (/^elenco\b/i.test(funcao) ? funcao.replace(/^elenco\b/i, personagem) : funcao || personagem) : funcao;
    return { name: l.nome, role, variations: l.apelidos || [] };
}

// Helper: Formatação de Nome Próprio (Title Case) com partículas e siglas preservadas
export function toTitleCaseName(name) {
    if (!name) return "";
    const lowerParticles = new Set(["de", "da", "do", "dos", "das", "e", "del", "de la", "van", "von", "di", "du", "san", "la", "le"]);
    const upperAcronyms = new Set(["FX", "DF", "VFX", "I-MAGE", "SENAC", "UEG", "HQ", "GC", "NLE", "AI", "IA", "LLM", "CGI"]);

    let cleaned = String(name).replace(/^[*_~`#\-—–:·•\s]+|[*_~`#\-—–:·•\s]+$/g, '').trim();

    return cleaned.split(/\s+/).map((word, index) => {
        const upperWord = word.toUpperCase();
        if (upperAcronyms.has(upperWord)) return upperWord;

        // Sobrenomes com apóstrofo (ex: Sant'Anna, D'Ávila)
        if (word.includes("'")) {
            return word.split("'").map((part, pIdx) => {
                if (pIdx === 0 && lowerParticles.has(part.toLowerCase())) return part.toLowerCase();
                return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
            }).join("'");
        }

        // Nomes compostos com hífen (ex: Jean-Luc)
        if (word.includes("-")) {
            return word.split("-").map((part) => {
                return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
            }).join("-");
        }

        const lowerWord = word.toLowerCase();
        if (index > 0 && lowerParticles.has(lowerWord)) {
            return lowerWord;
        }

        return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    }).join(" ");
}

// Helper: Formatação e Limpeza de Cargo/Função
export function formatRoleName(role) {
    if (!role) return "Personagem / Entrevistado(a)";
    let cleaned = String(role).replace(/^[*_~`#\-—–:·•\s]+|[*_~`#\-—–:·•\s]+$/g, '').trim();
    if (cleaned.length > 0) {
        cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    }
    return cleaned;
}

// Dicionário cinematográfico para desambiguação heurística
const ROLE_KEYWORDS = [
    "diretor", "diretora", "direção", "roteiro", "roteirista", "produção", "produtor", "produtora",
    "executiva", "elenco", "fotografia", "câmera", "camera", "som", "áudio", "audio", "diálogos", "dialogos",
    "arte", "cenografia", "figurino", "adereços", "aderecos", "maquiagem", "cabelo", "caracterização",
    "caracterizacao", "efeitos", "fx", "vfx", "montagem", "edição", "edicao", "montador", "montadora",
    "color", "grading", "colorista", "foley", "trilha", "música", "musica", "canção", "cancao", "letra",
    "voz", "guitarra", "baixo", "bateria", "teclado", "orquestra", "arranjos", "compositor", "controller",
    "jurídico", "juridico", "advogado", "advogada", "advocacia", "contador", "contabilidade", "motorista",
    "motoristas", "catering", "psicólogo", "psicologa", "making of", "assistente", "ass.", "estagiário",
    "estagiaria", "estagiários", "estagiárias", "coordenação", "coordenacao", "chefe", "contra-regra",
    "dublê", "duble", "policial", "policiais", "detetive", "figuração", "figuracao", "locação", "locacoes",
    "acessibilidade", "libras", "audiodescrição", "áudio-descrição", "legenda", "legendas", "revisão", "distribuição"
];

// Seções institucionais a ignorar (empresas de apoio, copyright, etc.)
const SKIP_SECTION_PATTERNS = [
    /^(apoio|agradecimentos|distribuição|distribuicao|patrocínio|patrocinio|copyright|realização|realizacao|fomento)/i,
    /\b(apoio|agradecimentos|distribuição)\b/i
];

// Linhas institucionais e metadados a ignorar
const IGNORE_LINES_PATTERNS = [
    /^>/,
    /^©/,
    /^transcrito/i,
    /^servem de fonte/i,
    /^uma cultura forte/i,
    /^a realização deste filme/i,
    /^brasília/i,
    /^distribuído por/i,
    /^distribuido por/i,
    /^performada por/i
];

export function isLikelyRole(text) {
    if (!text) return false;
    const lower = text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    return ROLE_KEYWORDS.some(kw => {
        const normKw = kw.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        const regex = new RegExp(`\\b${normKw}\\b`, 'i');
        return regex.test(lower);
    });
}

function isAllUpper(text) {
    const letters = text.replace(/[^A-Za-zÀ-Úà-ú]/g, '');
    if (letters.length < 3) return false;
    return letters === letters.toUpperCase();
}

function expandNames(rawNamesStr) {
    let str = rawNamesStr.trim();
    const rawSegments = str.split(/,\s*|\s+(?:e|&|and)\s+/i).map(n => n.trim()).filter(Boolean);
    const finalNames = [];

    let lastFoundSurname = "";
    for (let i = rawSegments.length - 1; i >= 0; i--) {
        const seg = rawSegments[i].replace(/[*_`]/g, '').trim();
        const words = seg.split(/\s+/);
        if (words.length >= 3) {
            lastFoundSurname = words.slice(1).join(" ");
            finalNames.unshift(seg);
        } else if (words.length === 1 && lastFoundSurname) {
            finalNames.unshift(`${seg} ${lastFoundSurname}`);
        } else {
            if (words.length >= 2) {
                lastFoundSurname = words.slice(1).join(" ");
            } else {
                lastFoundSurname = "";
            }
            finalNames.unshift(seg);
        }
    }

    return finalNames;
}

/** "ELENCO" ou "Direção de fotografia" sozinho numa linha: título de seção sem o "#" do Markdown. */
function isPlainHeading(line) {
    const texto = line.replace(/[*_:]/g, "").trim();
    if (!texto || texto.split(/\s+/).length > 6 || /[—–·•|,\t…]|\s-\s|\s{3,}|\.{3,}|:\s*\S/.test(line)) return false;
    return /^(elenco|cast|equipe|equipe técnica|ficha técnica|apoio|agradecimentos|realização|patrocínio)$/i.test(texto) || isLikelyRole(texto);
}

function findCreditSeparator(item) {
    const dashMatch = item.match(/\s*([—–])\s*/);
    if (dashMatch) {
        return { sep: dashMatch[0], index: item.indexOf(dashMatch[0]) };
    }
    const colonMatch = item.match(/:\s+/);
    if (colonMatch) {
        return { sep: colonMatch[0], index: item.indexOf(colonMatch[0]) };
    }
    const spacedHyphenMatch = item.match(/\s+-\s+/);
    if (spacedHyphenMatch) {
        return { sep: spacedHyphenMatch[0], index: item.indexOf(spacedHyphenMatch[0]) };
    }
    return null;
}

export class CreditsNormalizer {
    constructor() {
        this.isOpen = false;
        this.modalEl = null;
        this.searchQuery = "";
        this.credits = [];
        this.creditsProject = null; // projeto de onde `credits` veio
        this.loadError = "";
        this.loadSeq = 0;
    }

    /** Lê o cadastro ao abrir o app, ao trocar de projeto e depois de gravar em "Preparar nomes". */
    init() {
        STATE.on("projectChanged", () => this.loadOfficialCredits());
        STATE.on("elencoAtualizado", () => this.loadOfficialCredits());
        return this.loadOfficialCredits();
    }

    /** A ficha não guarda lista própria: mostra as pessoas confirmadas do cadastro. Só lê. */
    async loadOfficialCredits() {
        const projeto = STATE.currentProjectId;
        const pedido = ++this.loadSeq;
        let credits = null, erro = "";
        try {
            const { linhas } = await CapIAuAPI.checkCast(projeto);
            credits = linhas.filter(l => l.cadastro?.status === "confirmed").map(pessoaDaFicha)
                .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
        } catch (e) {
            erro = e.message || "sem resposta do servidor";
        }
        if (pedido !== this.loadSeq || projeto !== STATE.currentProjectId) return; // chegou tarde: outro pedido vale
        this.loadError = erro;
        if (credits) {
            this.credits = credits;
            this.creditsProject = projeto;
        }
        if (this.isOpen) this.render();
    }

    getOfficialCredits() {
        return this.creditsProject === STATE.currentProjectId ? this.credits : [];
    }

    /**
     * Pessoa do cadastro citada em um GC ou título, por palavras inteiras ("Tim" não casa com "Último").
     * Se mais de uma pessoa servir, devolve null: quem decide é o usuário.
     */
    findMatchingCredit(query) {
        const texto = emPalavras(typeof query === "string" ? query : "");
        if (!texto) return null;
        const lista = this.getOfficialCredits().map(item => ({ item, nome: emPalavras(item.name) }));
        const unico = (achados) => (achados.length === 1 ? achados[0].item : null);

        // 1. O nome inteiro ou um apelido
        const nomeIgual = lista.filter(p => p.nome === texto);
        if (nomeIgual.length) return unico(nomeIgual);
        const apelidoIgual = lista.filter(p => p.item.variations.some(v => emPalavras(v) === texto));
        if (apelidoIgual.length) return unico(apelidoIgual);

        // 2. O texto cita o nome. "Entrevista Ana Moura" é a Ana Moura, mesmo havendo uma "Ana" no cadastro
        const citados = lista.filter(p => contemPalavras(texto, p.nome));
        if (citados.length) return unico(citados.filter(p => !citados.some(o => o.nome !== p.nome && contemPalavras(o.nome, p.nome))));

        // 3. O texto é uma parte do nome: "Moura" → "Ana Moura"
        return unico(lista.filter(p => contemPalavras(p.nome, texto)));
    }

    /** Corrige nome e função dos GCs. Legendas, capítulos e outros textos ficam como estão. */
    corrigirGCs(clips) {
        let corrigidos = 0;
        clips.forEach(clip => {
            if (clip.type !== "text" || clip.legenda || (clip.textCategory || "lower_third") !== "lower_third") return;
            const match = this.findMatchingCredit(clip.text);
            if (!match || (clip.text === match.name && (!match.role || clip.subtext === match.role))) return;
            clip.text = match.name;
            if (match.role) clip.subtext = match.role;
            corrigidos++;
        });
        return corrigidos;
    }

    /**
     * Extrai e padroniza automaticamente nomes e funções a partir de documentos complexos de cinema/TV.
     */
    extractCreditsFromText(rawText) {
        if (!rawText || typeof rawText !== "string") return [];

        const rawLines = rawText.split(/\r?\n/);
        const sections = [];
        let currentSecTitle = "Geral";
        let currentSecLines = [];

        for (let rawLine of rawLines) {
            const trimmed = rawLine.trim();
            if (!trimmed) {
                if (currentSecLines.length > 0) {
                    currentSecLines.push("\n");
                }
                continue;
            }

            if (trimmed.startsWith("#")) {
                if (currentSecLines.length > 0) {
                    sections.push({ title: currentSecTitle, lines: currentSecLines });
                    currentSecLines = [];
                }
                currentSecTitle = trimmed.replace(/^#+\s*/, '').replace(/[*_]/g, '').trim();
            } else if (isPlainHeading(trimmed)) {
                if (currentSecLines.length > 0) sections.push({ title: currentSecTitle, lines: currentSecLines });
                currentSecLines = [];
                currentSecTitle = trimmed.replace(/[*_:]/g, "").trim();
            } else {
                // Colunas de PDF e pontilhado ("Karin ........ ATRIZ") separam função e nome
                currentSecLines.push(/[—–]/.test(trimmed) ? trimmed : trimmed.replace(/\s*(?:\.{3,}|…+|\t+|\s{3,})\s*/, " — "));
            }
        }
        if (currentSecLines.length > 0) {
            sections.push({ title: currentSecTitle, lines: currentSecLines });
        }

        const results = [];

        for (const section of sections) {
            if (SKIP_SECTION_PATTERNS.some(p => p.test(section.title))) {
                continue;
            }

            let combinedText = "";
            for (let i = 0; i < section.lines.length; i++) {
                const line = section.lines[i];
                if (line === "\n") {
                    combinedText += " · ";
                    continue;
                }
                if (line.endsWith(",") || line.endsWith("·") || line.endsWith("—") || line.endsWith("-") || line.endsWith(":")) {
                    combinedText += line + " ";
                } else {
                    combinedText += line + " · ";
                }
            }

            const rawItems = combinedText.split(/[·•|]/).map(it => it.trim()).filter(Boolean);
            let subContext = "";

            for (let item of rawItems) {
                // "**Acessibilidade** — Libras: NOME": o negrito é o subtítulo e precisa chegar inteiro lá embaixo
                if (!/^\*\*[^*]+\*\*\s*\S/.test(item)) item = item.replace(/^[*_~`]+|[*_~`]+$/g, '').trim();
                if (!item || item.length < 3) continue;

                if (IGNORE_LINES_PATTERNS.some(p => p.test(item))) continue;

                if (/^\*\*[^*]+\*\*$/.test(item) || /^(figuração|figuracao|making of|acessibilidade)$/i.test(item)) {
                    subContext = item.replace(/\*/g, '').trim();
                    continue;
                }

                if (item.startsWith("**") && item.includes("**")) {
                    const boldMatch = item.match(/^\*\*([^*]+)\*\*\s*([—–:\-]|\s)\s*(.*)$/);
                    if (boldMatch) {
                        subContext = boldMatch[1].trim();
                        item = boldMatch[3].trim();
                        if (!item) continue;
                    }
                }

                const sepInfo = findCreditSeparator(item);

                if (sepInfo) {
                    let part1 = item.substring(0, sepInfo.index).trim();
                    let part2 = item.substring(sepInfo.index + sepInfo.sep.length).trim();

                    part1 = part1.replace(/[*_~`]/g, '').trim();
                    part2 = part2.replace(/[*_~`]/g, '').trim();

                    if (!part1 || !part2) continue;

                    let role = "";
                    let namePart = "";

                    const isElenco = /elenco|cast|actores|atores/i.test(section.title);
                    const part1HasRoleKW = isLikelyRole(part1);
                    const part2HasRoleKW = isLikelyRole(part2);
                    const part1IsCaps = isAllUpper(part1);
                    const part2IsCaps = isAllUpper(part2);

                    if (isElenco) {
                        if (part2IsCaps || !part1IsCaps) {
                            role = part1;
                            namePart = part2;
                        } else {
                            namePart = part1;
                            role = part2;
                        }
                    } else {
                        if (part1HasRoleKW && !part2HasRoleKW) {
                            role = part1;
                            namePart = part2;
                        } else if (part2HasRoleKW && !part1HasRoleKW) {
                            role = part2;
                            namePart = part1;
                        } else if (part2IsCaps && !part1IsCaps) {
                            role = part1;
                            namePart = part2;
                        } else if (part1IsCaps && !part2IsCaps) {
                            namePart = part1;
                            role = part2;
                        } else {
                            role = part1;
                            namePart = part2;
                        }
                    }

                    if (subContext) {
                        if (/figuração|figuracao/i.test(subContext) && !role.toLowerCase().includes("figuração")) {
                            role = `Figuração (${role})`;
                        } else if (/canção|musica|trilha/i.test(subContext) && !role.toLowerCase().includes("canção")) {
                            role = `${role} (${subContext})`;
                        } else if (/making of/i.test(subContext) && !role.toLowerCase().includes("making of")) {
                            role = `${role} - Making of`;
                        }
                    }

                    if (/locações|locacoes/i.test(section.title)) {
                        if (part2.includes(":")) {
                            const locSplit = part2.split(":");
                            const locName = locSplit[0].trim();
                            namePart = locSplit.slice(1).join(":").trim();
                            role = `Locação (${locName})`;
                        } else if (part1) {
                            role = `Locação (${part1})`;
                        }
                    }

                    const individualNames = expandNames(namePart);

                    individualNames.forEach(rawN => {
                        const cleanN = toTitleCaseName(rawN);
                        if (cleanN && cleanN.length >= 3 && !isLikelyRole(cleanN) && !IGNORE_LINES_PATTERNS.some(p => p.test(cleanN))) {
                            results.push({
                                id: `cred_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                                name: cleanN,
                                role: formatRoleName(role || section.title),
                                section: section.title,
                                variations: [cleanN.normalize("NFD").replace(/[\u0300-\u036f]/g, "")],
                                notes: `Seção: ${section.title}`,
                                selected: true
                            });
                        }
                    });
                } else {
                    const individualNames = expandNames(item);
                    individualNames.forEach(rawN => {
                        const cleanN = toTitleCaseName(rawN);
                        if (cleanN && cleanN.length >= 3 && !isLikelyRole(cleanN) && !IGNORE_LINES_PATTERNS.some(p => p.test(cleanN))) {
                            let fallbackRole = section.title || "Personagem / Entrevistado(a)";
                            if (/produzido por/i.test(section.title)) {
                                fallbackRole = "Produção";
                            }
                            results.push({
                                id: `cred_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                                name: cleanN,
                                role: formatRoleName(fallbackRole),
                                section: section.title,
                                variations: [cleanN.normalize("NFD").replace(/[\u0300-\u036f]/g, "")],
                                notes: `Seção: ${section.title}`,
                                selected: true
                            });
                        }
                    });
                }
            }
        }

        // Consolidação de funções múltiplas
        const mergedMap = new Map();
        results.forEach(entry => {
            const key = entry.name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            if (!mergedMap.has(key)) {
                mergedMap.set(key, { ...entry, allRoles: [entry.role] });
            } else {
                const existing = mergedMap.get(key);
                if (!existing.allRoles.includes(entry.role)) {
                    existing.allRoles.push(entry.role);
                    if (existing.role === "Produção" || existing.role === "Geral" || existing.role === "Personagem / Entrevistado(a)") {
                        existing.role = entry.role;
                    }
                }
            }
        });

        return Array.from(mergedMap.values()).map(item => ({
            id: item.id,
            name: item.name,
            role: item.role,
            section: item.section,
            allRoles: item.allRoles,
            variations: item.variations,
            notes: item.allRoles.length > 1 ? `Cargos: ${item.allRoles.join(', ')}` : item.notes,
            selected: true
        }));
    }

    /**
     * Gera e dispara download do modelo de regras e formato de créditos para preenchimento.
     */
    downloadCreditTemplate() {
        const templateText = `# MODELO OFICIAL DE CRÉDITOS & FICHA TÉCNICA - CAPIAU TALHO
# Você pode colar rolos de créditos, roteiros com elenco ou preencher por linhas:
# Exemplo 1: Nome Completo — Função ou Cargo
# Exemplo 2: Personagem — ATOR COMPLETO
# Exemplo 3: Função: Nome 1, Nome 2, Nome 3

## Elenco
Daniel — FILIPE LIMA · Karin — YASMIM SANT'ANNA · Advogada — NZINGA PANTA

## Direção e fotografia
Direção e Roteiro — THIAGO MOYSES
Direção de Fotografia — DANIEL MOUTINHO
Primeiro Ass. de Direção — FERNANDO GOMES

## Som
Técnico de Som Direto — BRUNO WAMBIER · Ass. de Som — PAMELA MARTÍNEZ

## Arte e Figurino
Direção de Arte — JÚLIA LIBÂNIO · Figurino — JÚLIA STAVROS
`;
        const blob = new Blob([templateText], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "modelo_ficha_tecnica_capiau.txt";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    openModal() {
        this.isOpen = true;
        this.render();
        this.loadOfficialCredits(); // um rosto nomeado há pouco já aparece
    }

    closeModal() {
        this.isOpen = false;
        if (this.modalEl && this.modalEl.parentNode) {
            this.modalEl.parentNode.removeChild(this.modalEl);
        }
        this.modalEl = null;
    }

    render() {
        if (!this.modalEl) {
            this.modalEl = document.createElement("div");
            this.modalEl.id = "credits-normalizer-modal";
            this.modalEl.className = "nle-modal-overlay";
            this.modalEl.style.cssText = "position: fixed; inset: 0; background: rgba(0,0,0,0.78); backdrop-filter: blur(8px); z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 20px;";
            document.body.appendChild(this.modalEl);
        }

        const credits = this.getOfficialCredits();
        const filtered = credits.filter(c => !this.searchQuery || c.name.toLowerCase().includes(this.searchQuery.toLowerCase()) || (c.role && c.role.toLowerCase().includes(this.searchQuery.toLowerCase())));

        this.modalEl.innerHTML = `
            <div class="nle-modal-container" style="background: var(--bg-glass-active, #181524); border: 1px solid var(--border-glass); border-radius: 8px; width: 920px; max-width: 95vw; height: 680px; max-height: 90vh; display: flex; flex-direction: column; box-shadow: var(--shadow-premium); overflow: hidden;">
                <!-- Header -->
                <div style="padding: var(--sp-14) var(--sp-18); border-bottom: 1px solid var(--border-glass); display: flex; justify-content: space-between; align-items: center; background: rgba(0,0,0,0.2);">
                    <div style="display: flex; align-items: center; gap: var(--sp-10);">
                        <i class="fa-solid fa-address-book" style="color: #f59e0b; font-size: var(--fs-16);"></i>
                        <h2 style="font-size: var(--fs-14); font-weight: 700; color: #fff; margin: 0;">Central de Ficha Técnica & Normalização de Nomes</h2>
                    </div>
                    <button id="btn-close-credits-modal" class="btn-flat-action" style="background: transparent; border: none; color: var(--text-secondary); cursor: pointer; padding: var(--sp-4) var(--sp-8); font-size: var(--fs-14);"><i class="fa-solid fa-xmark"></i></button>
                </div>

                <!-- Info e Ações de Entrada -->
                <div style="padding: var(--sp-12) var(--sp-18); border-bottom: 1px solid var(--border-glass); display: flex; flex-direction: column; gap: var(--sp-10); background: rgba(0,0,0,0.12);">
                    <div style="display: flex; justify-content: space-between; align-items: center; gap: var(--sp-12);">
                        <div style="font-size: var(--fs-11); color: var(--text-secondary); line-height: 1.4;">
                            Estes são os nomes do cadastro do projeto. Eles identificam quem está na agulha e corrigem nomes e cargos nos GCs. Para mudar um nome ou uma função, use <strong>Preparar nomes</strong>.
                        </div>
                        <button id="btn-download-credits-template" class="btn-secondary" style="font-size: var(--fs-11); height: 28px; padding: 0 var(--sp-10); display: flex; align-items: center; gap: var(--sp-6); white-space: nowrap; border: 1px solid var(--border-glass); color: var(--accent); cursor: pointer; border-radius: 4px;">
                            <i class="fa-solid fa-download"></i> Baixar Modelo TXT
                        </button>
                    </div>

                    <!-- Botões de Ingestão -->
                    <div style="display: flex; gap: var(--sp-10); align-items: center;">
                        <div class="search-area glassmorphism" style="flex: 1; display: flex; align-items: center; gap: var(--sp-8); height: 30px; padding: 0 var(--sp-10);">
                            <i class="fa-solid fa-magnifying-glass" style="color: var(--text-muted); font-size: var(--fs-11);"></i>
                            <input type="text" id="credits-search-input" placeholder="Buscar por nome ou cargo oficial..." value="${esc(this.searchQuery)}" style="flex: 1; background: transparent; border: none; outline: none; font-size: var(--fs-11); color: #fff;">
                        </div>

                        <button id="btn-edit-credits" class="btn-primary" style="font-size: var(--fs-11); height: 30px; padding: 0 var(--sp-12); display: flex; align-items: center; gap: var(--sp-6); background: var(--t-tint-3, rgba(245,158,11,0.15)); border: 1px solid var(--t-line-strong, rgba(245,158,11,0.4)); color: #f59e0b; cursor: pointer; border-radius: 4px;">
                            <i class="fa-solid fa-users"></i> Editar em Preparar nomes
                        </button>
                    </div>
                </div>

                <!-- Tabela de Nomes & Cargos -->
                <div style="flex: 1; overflow-y: auto; padding: var(--sp-14) var(--sp-18);">
                    ${filtered.length === 0 ? `
                        <div style="text-align: center; padding: var(--sp-48) var(--sp-20); color: var(--text-muted); font-size: var(--fs-12); display: flex; flex-direction: column; align-items: center; gap: var(--sp-10);">
                            <i class="fa-solid fa-address-book" style="font-size: var(--fs-32); opacity: 0.3;"></i>
                            <div>${this.loadError ? `Não deu para ler o cadastro: ${esc(this.loadError)}` : credits.length ? "Nenhum nome encontrado nesta busca." : "Nenhum nome no cadastro deste projeto."}</div>
                            ${credits.length || this.loadError ? "" : `<div style="font-size: var(--fs-11); color: var(--text-secondary);">Clique em <strong>"Editar em Preparar nomes"</strong> para colar os créditos do filme ou digitar os nomes.</div>`}
                        </div>
                    ` : `
                        <table style="width: 100%; border-collapse: collapse; font-size: var(--fs-12); text-align: left;">
                            <thead>
                                <tr style="border-bottom: 1px solid var(--border-glass); color: var(--text-muted); font-size: var(--fs-10); text-transform: uppercase;">
                                    <th style="padding: var(--sp-8) var(--sp-10); width: 35%;">Nome Completo Oficial</th>
                                    <th style="padding: var(--sp-8) var(--sp-10); width: 40%;">Cargo / Função / Identificação</th>
                                    <th style="padding: var(--sp-8) var(--sp-10); width: 25%;">Apelidos</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${filtered.map(item => `
                                    <tr style="border-bottom: 1px solid var(--t-line-weak, rgba(255,255,255,0.03)); transition: background 0.15s;" onmouseover="this.style.background='rgba(255,255,255,0.02)'" onmouseout="this.style.background='transparent'">
                                        <td style="padding: var(--sp-8) var(--sp-10); font-weight: 600; color: #fff;">
                                            ${esc(item.name)}
                                        </td>
                                        <td style="padding: var(--sp-8) var(--sp-10); color: var(--accent);">
                                            ${esc(item.role) || "--"}
                                        </td>
                                        <td style="padding: var(--sp-8) var(--sp-10); color: var(--text-muted); font-size: var(--fs-10);">
                                            ${esc(item.variations.join(', ')) || '--'}
                                        </td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    `}
                </div>

                <!-- Footer com Ações Globais -->
                <div style="padding: var(--sp-12) var(--sp-18); border-top: 1px solid var(--border-glass); display: flex; justify-content: space-between; align-items: center; background: rgba(0,0,0,0.2);">
                    <span style="font-size: var(--fs-11); color: var(--text-muted);">
                        ${credits.length} pessoa(s) no cadastro
                    </span>
                    <div style="display: flex; gap: var(--sp-8);">
                        <button id="btn-normalize-all-gcs" class="btn-secondary" style="font-size: var(--fs-11); height: 32px; padding: 0 var(--sp-14); border: 1px solid var(--t-line-strong, rgba(245,158,11,0.4)); background: var(--t-tint-2, rgba(245,158,11,0.08)); color: #f59e0b; cursor: pointer; border-radius: 4px; display: flex; align-items: center; gap: var(--sp-6);">
                            <i class="fa-solid fa-wand-magic-sparkles"></i> Validar e Corrigir Todos os GCs da Timeline
                        </button>
                        <button id="btn-save-credits-done" class="btn-primary" style="font-size: var(--fs-11); font-weight: 700; height: 32px; padding: 0 var(--sp-18); border: none; --primary-bg: var(--accent); --primary-ink: #000; cursor: pointer; border-radius: 4px; display: flex; align-items: center; gap: var(--sp-6);">
                            <i class="fa-solid fa-check"></i> Concluir
                        </button>
                    </div>
                </div>
            </div>
        `;

        this.bindEvents();
    }

    bindEvents() {
        if (!this.modalEl) return;

        // Fechar
        const btnClose = this.modalEl.querySelector("#btn-close-credits-modal");
        if (btnClose) btnClose.onclick = () => this.closeModal();

        const btnDone = this.modalEl.querySelector("#btn-save-credits-done");
        if (btnDone) btnDone.onclick = () => this.closeModal();

        // Download template
        const btnTpl = this.modalEl.querySelector("#btn-download-credits-template");
        if (btnTpl) btnTpl.onclick = () => this.downloadCreditTemplate();

        // Busca
        const searchInput = this.modalEl.querySelector("#credits-search-input");
        if (searchInput) {
            searchInput.oninput = (e) => {
                this.searchQuery = e.target.value;
                this.render();
                const fresh = this.modalEl.querySelector("#credits-search-input");
                if (fresh) {
                    fresh.focus();
                    fresh.selectionStart = fresh.selectionEnd = fresh.value.length;
                }
            };
        }

        // Os nomes têm um lugar só para editar: a faixa "Preparar nomes" da aba Docs
        const btnEdit = this.modalEl.querySelector("#btn-edit-credits");
        if (btnEdit) {
            btnEdit.onclick = () => {
                this.closeModal();
                abrirPreparoDeNomes();
            };
        }

        // Normalizar todos os GCs da Timeline
        const btnNormAll = this.modalEl.querySelector("#btn-normalize-all-gcs");
        if (btnNormAll) {
            btnNormAll.onclick = () => {
                TIMELINE_HISTORY.begin();
                const cuts = [...STATE.activeTimelineCuts];
                const correctedCount = this.corrigirGCs(cuts);

                STATE.activeTimelineCuts = cuts;
                TIMELINE_HISTORY.commit();
                STATE.emit("timelineCutsUpdated", cuts);

                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast(`${correctedCount} GC(s) corrigido(s) com os nomes do cadastro.`, "success");
                }
            };
        }
    }
}

export const CREDITS_NORMALIZER = new CreditsNormalizer();

