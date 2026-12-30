// legendaAgrupamento.js — Agrupamento clássico (documentário/cinema) e dinâmico (karaokê).
//
// Atribuição de licença (Apache-2.0):
// Parte das regras e constantes de agrupamento dinâmico/karaokê e de tamanho adaptativo
// (`fitTextFontSize`) foram adaptadas de HyperFrames (copyright HeyGen, Apache-2.0).
// Nenhum código TypeScript original foi copiado; arquivo reescrito em JS puro para o CapIAu-Talho.
//
// Regras de sincronia clássica, snap a cortes, emenda <0,5 s, diálogo com travessão e desvio
// de GC/Libras seguem o padrão profissional da skill `legendas-youtube` (streaming/cinema PT-BR).

export const REGRAS_CLASSICAS_PADRAO = Object.freeze({
    cpl: 42,
    linhas: 2,
    cps: 17,
    cps_en: 20,
    dur_min: 5 / 6,
    dur_max: 7.0,
    gap_quadros: 2,
    pre_roll_quadros: 1,
    pos_roll_s: 0.35,
    conforto_cps: 15,
    emenda_buraco_s: 0.5,
    pausa_dura_s: 0.8,
    snap_cortes: true,
    desviar_gcs: true,
    libras_padrao: null,
    libras_zonas: [],
    dialogo_travessao: true,
    sobreposicao_modo: "travessao_ou_pista2",
    incluir_falante_tag: true,
    descartar_migalhas_corte: true,
    deslocar_quadros: 0,
    idioma: "pt-BR",
    fps: 24,
});

export const REGRAS_DINAMICAS_PADRAO = Object.freeze({
    max_palavras: 4,
    linhas: 2,
    pausa_s: 0.15,
    avanco_s: 0.05,
    buffer_fim_s: 0.30,
    tam_base: 72,
    tam_min: 52,
    passo_tam: 2,
    largura_max_px: 1400,
    inicio_min_s: 0.1,
    desviar_gcs: true,
    libras_padrao: null,
    libras_zonas: [],
    deslocar_quadros: 0,
    idioma: "pt-BR",
    fps: 24,
});

/** Tabela linguística PT-BR para evitar quebras ruins de linha. */
export const REGRAS_PTBR = Object.freeze({
    artigos: new Set(["o", "a", "os", "as", "um", "uma", "uns", "umas"]),
    preposicoes: new Set([
        "de", "do", "da", "dos", "das", "em", "no", "na", "nos", "nas",
        "por", "pelo", "pela", "pelos", "pelas", "para", "pra", "pro", "com",
        "sem", "sob", "sobre", "entre", "até", "após", "ante", "contra", "desde",
        "ao", "à", "aos", "às", "num", "numa", "nuns", "numas", "dum", "duma",
    ]),
    conjuncoes: new Set([
        "e", "ou", "mas", "porém", "contudo", "entretanto", "todavia", "porque",
        "pois", "que", "se", "quando", "embora", "enquanto", "como", "nem", "senão",
        "logo", "portanto", "então", "já", "caso", "conforme",
    ]),
    auxiliares: new Set([
        "é", "era", "foi", "será", "são", "eram", "foram", "seria", "ser", "sido",
        "está", "estava", "esteve", "estão", "estavam", "estar", "estou", "tá", "tava",
        "tem", "tinha", "teve", "têm", "tinham", "ter", "tido", "tenho",
        "há", "havia", "houve", "haver", "he",
        "vai", "ia", "foi", "vão", "iam", "ir", "vou",
        "pode", "podia", "pôde", "podem", "podiam", "poder", "posso",
        "deve", "devia", "devem", "deviam", "dever",
        "quer", "queria", "querem", "queriam", "querer", "quero",
        "faz", "fazia", "fez", "fazem", "fazer",
        "não", "nunca", "muito", "mais", "menos", "bem", "mal",
    ]),
});

const _PONTUACAO_SOLTA = /^[.,!?;:…]+$/;
const _PONTUACAO_FIM_FRASE = /[.?!…]$/;
const _PONTUACAO_PAUSA = /[,;:]$/;
const _SIMBOLO_RUIDO = /^[♪♫\uFFFD\s]+$/;

function _limparPalavraComparacao(t) {
    return String(t || "")
        .toLowerCase()
        .replace(/^["'“”‘’([{\-–—]+|["'“”‘’)\]}.,!?;:…]+$/g, "");
}

function _ehCapitalizadaMeio(palavra, idx) {
    if (idx === 0) return false;
    const limpa = String(palavra || "").replace(/^["'“”(\[]+/, "");
    return /^[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ]/.test(limpa);
}

/**
 * Regras de estilo da legenda PT-BR aplicadas à legenda (nunca à transcrição).
 * Espelha exatamente as regras automáticas padrão de `src/legendas/regras_estilo.json`.
 */
export const REGRAS_ESTILO_LEGENDA = Object.freeze([
    // Fala interrompida: o ASR marca "uma coisa de—"; na legenda brasileira, reticências.
    Object.freeze({
        id: "travessao_final_reticencias",
        de: /[—–]+$/u,
        para: "...",
        escopo: "palavra",
        nivel: "automatica",
        ativo: true,
    }),
    Object.freeze({
        id: "reticencias_quatro_pontos",
        de: /\.{4,}/gu,
        para: "...",
        escopo: "palavra",
        nivel: "automatica",
        ativo: true,
    }),
    Object.freeze({
        id: "espaco_antes_pontuacao",
        de: /\s+([,.;:!?])/gu,
        para: "$1",
        escopo: "cue",
        nivel: "automatica",
        ativo: true,
    }),
    Object.freeze({
        id: "espacos_multiplos",
        de: /[ \t]{2,}/gu,
        para: " ",
        escopo: "cue",
        nivel: "automatica",
        ativo: true,
    }),
]);

const _FLAGS_JS_VALIDAS = new Set(["g", "i", "m", "s", "u", "v", "y", "d"]);

/**
 * Converte lista JSON `{ id, de, flags, para, escopo, nivel, ativo, ativo_padrao }`
 * em regras JS aplicáveis com `RegExp` seguro (ignora regexes inválidas).
 */
export function compilarRegrasEstilo(listaJson) {
    if (!Array.isArray(listaJson)) return [];
    const saida = [];
    for (const r of listaJson) {
        if (!r || typeof r !== "object" || !r.de) continue;
        const escopo = r.escopo || "palavra";
        const nivel = r.nivel || "automatica";
        const ativo = r.ativo !== undefined
            ? Boolean(r.ativo)
            : (r.ativo_padrao !== undefined ? Boolean(r.ativo_padrao) : true);
        const para = String(r.para ?? "");
        let regex = null;
        if (r.de instanceof RegExp) {
            regex = r.de;
        } else {
            const rawFlags = String(r.flags ?? "");
            const seen = new Set();
            let flagsLimpos = "";
            for (const ch of rawFlags) {
                if (_FLAGS_JS_VALIDAS.has(ch) && !seen.has(ch)) {
                    seen.add(ch);
                    flagsLimpos += ch;
                }
            }
            if (escopo === "cue" && rawFlags.includes("g") && !seen.has("g")) {
                flagsLimpos += "g";
            }
            try {
                regex = new RegExp(String(r.de), flagsLimpos);
            } catch {
                continue;
            }
        }
        saida.push({
            id: String(r.id || ""),
            de: regex,
            para,
            escopo,
            nivel,
            ativo,
        });
    }
    return saida;
}

function _resolverRegrasEstilo(regrasEstilo) {
    if (regrasEstilo == null) return REGRAS_ESTILO_LEGENDA;
    if (!Array.isArray(regrasEstilo)) return REGRAS_ESTILO_LEGENDA;
    if (regrasEstilo.some(r => r && typeof r.de === "string")) {
        return compilarRegrasEstilo(regrasEstilo);
    }
    return regrasEstilo;
}

/** Aplica regras de estilo ao texto de uma palavra ou cue. */
export function aplicarEstiloLegenda(texto, regras = REGRAS_ESTILO_LEGENDA, opcoes = {}) {
    let t = String(texto ?? "");
    const lista = regras == null ? REGRAS_ESTILO_LEGENDA : regras;
    const escopoFiltro = opcoes?.escopo ?? null;
    for (const r of lista) {
        if (!r || r.ativo === false) continue;
        if (escopoFiltro) {
            const escopoRegra = r.escopo || "palavra";
            if (escopoRegra !== escopoFiltro) continue;
        }
        let regex = r.de;
        if (!(regex instanceof RegExp)) {
            if (!regex) continue;
            try {
                regex = new RegExp(String(regex), String(r.flags ?? ""));
            } catch {
                continue;
            }
        }
        t = t.replace(regex, r.para ?? "");
    }
    return t;
}

/** Remove tokens vazios/ruído (♪, ) e cola pontuação solta na palavra anterior. */
export function limparEColarPontuacao(palavras, regrasEstilo = REGRAS_ESTILO_LEGENDA) {
    const regrasComp = _resolverRegrasEstilo(regrasEstilo);
    const saida = [];
    for (const w of palavras || []) {
        const txt = aplicarEstiloLegenda(String(w?.texto ?? w?.word ?? "").trim(), regrasComp, { escopo: "palavra" });
        if (!txt || _SIMBOLO_RUIDO.test(txt)) continue;
        if (_PONTUACAO_SOLTA.test(txt) && saida.length > 0) {
            const ant = saida[saida.length - 1];
            ant.texto = `${ant.texto}${txt}`;
            ant.fim = Math.max(ant.fim, Number(w.fim ?? w.end_time ?? ant.fim));
            ant.fonte_fim = Math.max(ant.fonte_fim ?? ant.fim, Number(w.fonte_fim ?? w.end_time ?? ant.fim));
            continue;
        }
        saida.push({ ...w, texto: txt });
    }
    return saida;
}

function _juntarTexto(palavras) {
    return palavras.map(p => p.texto).join(" ").trim();
}

function _custoQuebra(esqPal, dirPal, idxQuebra) {
    const a = esqPal[esqPal.length - 1];
    const b = dirPal[0];
    const aClean = _limparPalavraComparacao(a);
    const bClean = _limparPalavraComparacao(b);
    let score = 0;

    // Bônus forte: quebra após pontuação ou antes de conjunção.
    if (_PONTUACAO_FIM_FRASE.test(a)) score += 60;
    else if (_PONTUACAO_PAUSA.test(a)) score += 40;
    if (REGRAS_PTBR.conjuncoes.has(bClean)) score += 28;

    // Penalidades fortes: nunca quebrar vínculos sintáticos / [Nome] / nomes próprios.
    if (/^\[[^\]]+\]$/.test(a)) score -= 120;
    if (REGRAS_PTBR.artigos.has(aClean)) score -= 90;
    if (REGRAS_PTBR.preposicoes.has(aClean)) score -= 85;
    if (REGRAS_PTBR.auxiliares.has(aClean)) score -= 70;
    if (_ehCapitalizadaMeio(a, idxQuebra) && _ehCapitalizadaMeio(b, idxQuebra + 1) && !/[.,!?;:]$/.test(a)) {
        score -= 75;
    }

    // Preferência por pirâmide (linha de baixo >= linha de cima) e equilíbrio.
    const lenA = esqPal.join(" ").length;
    const lenB = dirPal.join(" ").length;
    const diff = Math.abs(lenA - lenB);
    score += lenB >= lenA ? 10 : -5;
    score -= diff * 0.6;
    if (aClean.length <= 2 && !_PONTUACAO_PAUSA.test(a) && !_PONTUACAO_FIM_FRASE.test(a)) score -= 15;
    if (dirPal.length === 1 && bClean.length <= 3) score -= 20;

    return score;
}

/** Palavra sozinha numa das duas linhas ("Bom," / "uma pincelada na minha história de ator.").
 *  Pesa mais que o bônus de quebrar na vírgula (+40) e o desequilíbrio entre as linhas, então
 *  só sobra quando é a única quebra que cabe em 42. Fica fora de `_custoQuebra` porque
 *  `_escolherMelhorCorte` usa aquela função com uma palavra de cada lado. */
const PENALIDADE_ORFA = 60;

/**
 * Quebra `texto` em até `maxLinhas` de no máximo `maxCpl` caracteres.
 * Evita deixar uma palavra sozinha numa linha (órfã) sempre que houver outra quebra que caiba.
 * Devolve array de linhas ou `null` se não couber.
 */
export function quebrarLinhas(texto, maxCpl = 42, maxLinhas = 2) {
    const limpo = String(texto || "").replace(/\s+/g, " ").trim();
    if (!limpo) return [""];
    if (limpo.length <= maxCpl) return [limpo];
    if (maxLinhas <= 1) return null;

    const pal = limpo.split(" ");
    let melhor = null;
    for (let i = 1; i < pal.length; i++) {
        const l1 = pal.slice(0, i).join(" ");
        const l2 = pal.slice(i).join(" ");
        if (l1.length > maxCpl || l2.length > maxCpl) continue;
        let score = _custoQuebra(pal.slice(0, i), pal.slice(i), i - 1);
        if (i === 1 || i === pal.length - 1) score -= PENALIDADE_ORFA;
        if (!melhor || score > melhor.score) {
            melhor = { score, linhas: [l1, l2] };
        }
    }
    return melhor ? melhor.linhas : null;
}

/** Formata "[Nome]" a partir de um `speaker_id` cru. */
export function formatarTagFalante(falante) {
    const nome = String(falante || "").trim();
    if (!nome || nome === "Desconhecido" || nome === "Falante") return "";
    if (nome.startsWith("[") && nome.endsWith("]")) return nome;
    return `[${nome}]`;
}

function _resolverPosicao(ini, fim, regras, contexto) {
    const gcs = Array.isArray(contexto?.gcs) ? contexto.gcs : [];
    if (regras.desviar_gcs !== false) {
        const tocaGc = gcs.some(([gIni, gFim]) => (gIni - 0.2) < fim && ini < (gFim + 0.2));
        if (tocaGc) return { posicao: "topo", ancora: "topo" };
    }
    const mid = (ini + fim) * 0.5;
    const zonas = Array.isArray(regras.libras_zonas) ? regras.libras_zonas : [];
    for (const z of zonas) {
        if (Array.isArray(z) && z.length >= 3 && mid >= Number(z[0]) && mid < Number(z[1])) {
            const lado = z[2];
            if (lado === "dir" || lado === "esq") return { posicao: lado, ancora: "baixo" };
            return { posicao: "centro", ancora: "baixo" };
        }
    }
    const padrao = regras.libras_padrao;
    if (padrao === "dir" || padrao === "esq") return { posicao: padrao, ancora: "baixo" };
    return { posicao: "centro", ancora: "baixo" };
}

function _escolherMelhorCorte(cur) {
    if (cur.length <= 2) return cur.length;
    const inicioBusca = Math.max(1, cur.length - 3);
    let melhorK = cur.length;
    let melhorScore = -Infinity;
    for (let k = inicioBusca; k <= cur.length; k++) {
        if (k === cur.length) {
            const ult = cur[cur.length - 1].texto;
            let sc = 0;
            if (_PONTUACAO_FIM_FRASE.test(ult)) sc = 50;
            else if (_PONTUACAO_PAUSA.test(ult)) sc = 25;
            else sc = 5;
            if (sc > melhorScore) { melhorScore = sc; melhorK = k; }
            continue;
        }
        const a = cur[k - 1].texto;
        const b = cur[k].texto;
        const sc = _custoQuebra([a], [b], k - 1);
        if (sc > melhorScore) { melhorScore = sc; melhorK = k; }
    }
    return melhorK;
}

/** Quem fala. "Falante B" é rótulo POR VÍDEO (falante_chave = "vid|rótulo"): em duas
 *  entrevistas são pessoas diferentes e não podem virar a mesma legenda/diálogo. */
function _quem(x) {
    return x?.falante_chave ?? x?.falante;
}

/**
 * Fluxos de voz = pista de áudio de origem. Pistas diferentes tocando ao mesmo tempo são
 * pessoas falando junto: cada fluxo é agrupado SOZINHO (frases inteiras) e só no fim as
 * legendas que colidem descem para "Legendas 2". Numa fila única as palavras dos dois se
 * intercalavam por tempo e viravam "diálogos" de uma palavra de cada lado.
 */
function _separarFluxos(palavras) {
    const fluxos = new Map();
    for (const w of palavras || []) {
        const k = w?.pista ?? "_";
        if (!fluxos.has(k)) fluxos.set(k, []);
        fluxos.get(k).push(w);
    }
    return [...fluxos.values()];
}

/**
 * Distribui cues (já ordenados por início) entre Legendas (0) e Legendas 2 (1).
 * Vai para a 2 só quem colide com a 1. Uma voz que já está na 2 CONTINUA nela enquanto
 * a conversa cruzada durar (pausa < 1,5 s), em vez de saltar de pista a cada frase e
 * encurtar a legenda da outra pessoa.
 */
function _distribuirPistas(cues, fimDe) {
    const fimPista = [0, 0];
    const ultima = new Map(); // fluxo -> { pista, fimFala }
    for (const c of cues) {
        const livre = p => !(c.ini < fimPista[p] - 1e-4 && c.ini_fala < fimPista[p] - 0.05);
        const ant = ultima.get(c.fluxo ?? "_");
        let pista;
        if (c.pistaIndice === 1) pista = 1; // sobreposição dentro do mesmo áudio (travessão não coube)
        else if (ant && ant.pista === 1 && livre(1) && c.ini_fala - ant.fimFala < 1.5) pista = 1;
        else pista = livre(0) ? 0 : 1;
        c.pistaIndice = pista;
        fimPista[pista] = Math.max(fimPista[pista], fimDe(c));
        ultima.set(c.fluxo ?? "_", { pista, fimFala: c.fim_fala });
    }
}

/**
 * Legendas 2 = outra pessoa falando AO MESMO TEMPO: desenhada no mesmo lugar, uma cobriria a
 * outra. Fica no lado oposto ao da legenda de Legendas 1 que está na tela junto (normalmente o
 * topo; se a de Legendas 1 já subiu para desviar de um GC, a de Legendas 2 fica embaixo).
 */
function _posicionarPista2(cues) {
    const p1 = cues.filter(c => (c.pistaIndice || 0) === 0);
    for (const c of cues) {
        if (c.pistaIndice !== 1) continue;
        const junto = p1.filter(o => o.ini < c.fim && c.ini < o.fim);
        if (junto.some(o => o.ancora === "topo")) {
            c.posicao = "centro";
            c.ancora = "baixo";
        } else {
            c.posicao = "topo";
            c.ancora = "topo";
        }
    }
}

function _construirCueDePalavras(pals, regras, linhasForcadas = null, extras = {}) {
    const fps = Number(regras.fps) || 24;
    const txt = linhasForcadas ? linhasForcadas.join("\n") : _juntarTexto(pals);
    const linhas = linhasForcadas || quebrarLinhas(txt, regras.cpl, regras.linhas) || [txt];
    const first = pals[0];
    const last = pals[pals.length - 1];
    const minConf = pals.reduce((acc, w) => Math.min(acc, Number.isFinite(w.conf) ? w.conf : 1.0), 1.0);
    const overlapping = pals.some(w => Boolean(w.overlapping));
    const suspeitas = [...new Set(pals.flatMap(w => Array.isArray(w.suspeitas) ? w.suspeitas : []))];
    const iniSug = pals.find(w => Number.isFinite(w.inicio_sugerido_tl))?.inicio_sugerido_tl;

    return {
        linhas,
        texto: linhas.join("\n"),
        palavras: pals,
        ini_fala: first.ini,
        fim_fala: last.fim,
        ini: first.ini,
        fim: last.fim,
        falante: first.falante,
        falante_chave: _quem(first),
        fluxo: first.pista ?? "_",
        falante_tag: extras.falante_tag ?? "",
        video_id: first.video_id,
        fonte_ini: first.fonte_ini ?? first.ini,
        fonte_fim: last.fonte_fim ?? last.fim,
        min_conf: minConf,
        overlapping,
        suspeitas,
        inicio_sugerido_tl: iniSug ?? null,
        pistaIndice: extras.pistaIndice ?? 0,
        dialogo: Boolean(extras.dialogo),
        tipo: extras.tipo || "fala",
        modo: "classica",
        chave: `${first.video_id ?? 0}:${Math.round((first.fonte_ini ?? first.ini) * 1000)}:${Math.round((last.fonte_fim ?? last.fim) * 1000)}`,
        _fps: fps,
    };
}

function _quantizar(t, fps) {
    return Math.round(t * fps) / fps;
}

function _aplicarTemposECortes(cues, regras, contexto) {
    const fps = Number(regras.fps) || 24;
    const F = 1 / fps;
    const gap = Math.max(1, Number(regras.gap_quadros) || 2) * F;
    const preRoll = (Number(regras.pre_roll_quadros) ?? 1) * F;
    const posRoll = Number.isFinite(regras.pos_roll_s) ? Number(regras.pos_roll_s) : 0.35;
    const conforto = Number(regras.conforto_cps) || 15;
    const emenda = Number.isFinite(regras.emenda_buraco_s) ? Number(regras.emenda_buraco_s) : 0.5;
    const durMin = Number.isFinite(regras.dur_min) ? Number(regras.dur_min) : 5 / 6;
    const durMax = Number.isFinite(regras.dur_max) ? Number(regras.dur_max) : 7.0;
    const desloc = (Number(regras.deslocar_quadros) || 0) * F;
    const cortes = (regras.snap_cortes !== false && Array.isArray(contexto?.cortesVideo)) ? contexto.cortesVideo : [];

    // Passo 1: entrada (pre-roll 1q + snap ao corte de vídeo).
    for (const c of cues) {
        let s = Math.max(0, c.ini_fala - preRoll + desloc);
        for (const corte of cortes) {
            if (s - 0.30 <= corte && corte <= s + 0.32) {
                s = corte;
                break;
            }
        }
        c.ini = Math.max(0, _quantizar(s, fps));
    }

    // Ordena por início antes de calcular saídas/emendas/pistas.
    cues.sort((a, b) => a.ini - b.ini || a.ini_fala - b.ini_fala);

    // Passo 2: particiona por pista (0 = Legendas, 1 = Legendas 2) se houver colisão.
    _distribuirPistas(cues, c => c.fim_fala);

    // Passo 3: saída, emenda (<0,5 s) e snap de saída por pista independente.
    for (const pIdx of [0, 1]) {
        const lista = cues.filter(c => c.pistaIndice === pIdx);
        for (let i = 0; i < lista.length; i++) {
            const c = lista[i];
            const prox = lista[i + 1] || null;
            const proxIni = prox ? prox.ini : 1e9;
            const chars = c.linhas.reduce((s, ln) => s + ln.length, 0) + Math.max(0, c.linhas.length - 1);

            let e = Math.max(c.fim_fala + posRoll + desloc, c.ini + Math.max(durMin, chars / conforto));
            e = Math.min(e, c.ini + durMax, proxIni - gap);

            if (prox && proxIni - e > 0 && proxIni - e < emenda) {
                e = Math.min(proxIni - gap, c.ini + durMax);
            }
            for (const corte of cortes) {
                if (e - 0.45 <= corte && corte <= e + 0.50 && corte >= c.fim_fala - 0.05 && corte <= proxIni) {
                    e = corte - gap;
                    break;
                }
            }
            // Garante mínimo sem invadir o próximo cue.
            if (e < c.ini + F) e = c.ini + F;
            if (prox && e > proxIni - gap && proxIni - gap > c.ini + F) {
                e = proxIni - gap;
            }
            c.fim = _quantizar(Math.min(e, c.ini + durMax), fps);
            if (c.fim <= c.ini) c.fim = _quantizar(c.ini + F, fps);

            const pos = _resolverPosicao(c.ini, c.fim, regras, contexto);
            c.posicao = pos.posicao;
            c.ancora = pos.ancora;
        }
    }

    // Passo 4: sobras curtas demais para ler (abaixo de dur_min).
    const descartadas = _resolverSobrasCurtas(cues, regras, contexto, { fps, F, gap, durMin, durMax, cortes });

    _posicionarPista2(cues);
    Object.defineProperty(cues, "sobrasDescartadas", { value: descartadas, enumerable: false });
    return cues;
}

// Mesmo limite de erro do CPS_ALTO em legendaAvisos.js: juntar nunca pode passar dele.
const _CPS_LIMITE_DURO = 20;
// Distância máxima (s) entre a fala e um corte de imagem para a sobra contar como "cortada pela edição".
const _ENCOSTA_NO_CORTE_S = 0.2;
const _PESO_REVISAO = { ESCUTAR: 2, CONFIRMAR: 1 };

function _charsLinhas(linhas) {
    return linhas.reduce((s, ln) => s + ln.length, 0) + Math.max(0, linhas.length - 1);
}

/** Mesma voz falando sem pausa longa: mesmo fluxo (pista de áudio), mesma pessoa, mesmo vídeo. */
function _mesmaVozContinua(a, b, regras) {
    if (a.dialogo || b.dialogo) return false;
    if ((a.fluxo ?? "_") !== (b.fluxo ?? "_")) return false;
    if (_quem(a) !== _quem(b)) return false;
    if (String(a.video_id ?? "") !== String(b.video_id ?? "")) return false;
    return (b.ini_fala - a.fim_fala) < regras.pausa_dura_s;
}

/**
 * Fim que deixa a legenda na tela pelo menos `durMin` sem passar de `limite`. Se cair logo depois
 * de um corte de imagem (piscaria, PISCA_CORTE), vai até 0,45 s depois do corte. `null` = não cabe.
 */
function _fimEsticado(c, o, limite) {
    let e = c.ini + o.durMin;
    for (const corte of o.cortes) {
        if (corte > c.ini + 0.04 && corte < e && e - corte < 0.45) e = corte + 0.45;
    }
    e = Math.ceil(e * o.fps - 1e-6) / o.fps;
    return e <= limite + 1e-6 ? e : null;
}

/** Junta duas legendas consecutivas da mesma voz (a antes de b) se couber em 42×2, dur_max e CPS. */
function _juntarCues(a, b, regras, contexto, o) {
    const pals = [...a.palavras, ...b.palavras];
    const txt = _juntarTexto(pals);
    const linhas = quebrarLinhas(txt, regras.cpl, regras.linhas);
    if (!linhas) return null;
    const ini = a.ini;
    const fim = b.fim;
    const dur = fim - ini;
    if (dur > o.durMax + 1e-6 || dur < o.durMin - 1e-3) return null;
    if (_charsLinhas(linhas) / dur > _CPS_LIMITE_DURO) return null;

    const m = _construirCueDePalavras(pals, regras, linhas, {
        falante_tag: a.falante_tag,
        pistaIndice: a.pistaIndice,
    });
    m.ini = ini;
    m.fim = fim;
    const revA = a.revisao || { status: "pendente", tag: "", nota: "" };
    const revB = b.revisao || { status: "pendente", tag: "", nota: "" };
    m.revisao = (_PESO_REVISAO[revB.tag] || 0) > (_PESO_REVISAO[revA.tag] || 0) ? revB : revA;
    const pos = _resolverPosicao(m.ini, m.fim, regras, contexto);
    m.posicao = pos.posicao;
    m.ancora = pos.ancora;
    return m;
}

/**
 * Legenda que ficou abaixo da duração mínima (5/6 s) porque a próxima entra colada ou porque o
 * encaixe no corte a encurtou — típico do fim de fala cortado pela edição ("que cinema", 0,4 s).
 * Escada, do que menos mexe no texto para o que mais mexe:
 *   1. esticar a saída até o mínimo, sem invadir a próxima legenda da pista nem passar do fim da imagem;
 *   2. juntar à legenda anterior da MESMA voz, se couber em 42×2, dur_max e 20 cps;
 *   3. descartar só a migalha de 1–2 palavras encostada num corte de imagem (`descartar_migalhas_corte`);
 *   4. senão, esticar até onde der (fica o aviso DUR_CURTA para a revisão).
 * Devolve as sobras descartadas, para a interface avisar.
 */
function _resolverSobrasCurtas(cues, regras, contexto, o) {
    const descartadas = [];
    const todosCortes = Array.isArray(contexto?.cortesVideo) ? contexto.cortesVideo : [];
    const fimImagem = todosCortes.length > 0 ? Math.max(...todosCortes) : Infinity;
    const curta = c => (c.fim - c.ini) < o.durMin - 1e-3;
    const trocar = (velho, novo) => { cues[cues.indexOf(velho)] = novo; };
    const tirar = c => { cues.splice(cues.indexOf(c), 1); };

    for (const pIdx of [0, 1]) {
        const lista = cues.filter(c => c.pistaIndice === pIdx);
        for (let i = 0; i < lista.length; i++) {
            const c = lista[i];
            if (!curta(c)) continue;
            const ant = lista[i - 1] || null;
            const prox = lista[i + 1] || null;
            const limite = Math.min(prox ? prox.ini - o.gap : Infinity, c.ini < fimImagem ? fimImagem : Infinity);

            // 1. Esticar.
            const e = _fimEsticado(c, o, limite);
            if (e !== null) {
                c.fim = e;
                const pos = _resolverPosicao(c.ini, c.fim, regras, contexto);
                c.posicao = pos.posicao;
                c.ancora = pos.ancora;
                continue;
            }

            // 2. Juntar à anterior da mesma voz. (A seguinte da mesma voz, colada, nunca chega aqui:
            //    pausa < pausa_dura_s não fecha a frase no agrupamento, então seriam uma legenda só.)
            const comAnt = ant && _mesmaVozContinua(ant, c, regras) ? _juntarCues(ant, c, regras, contexto, o) : null;
            if (comAnt) {
                trocar(ant, comAnt);
                tirar(c);
                lista.splice(i - 1, 2, comAnt);
                i -= 1;
                continue;
            }

            // 3. Migalha cortada pela edição.
            const encosta = todosCortes.some(k =>
                Math.abs(k - c.fim_fala) <= _ENCOSTA_NO_CORTE_S || Math.abs(k - c.ini_fala) <= _ENCOSTA_NO_CORTE_S);
            const txtFim = c.linhas.join(" ").trim();
            const fraseCompleta = /[.!?]['"»”)\]]*$/.test(txtFim) && !/(\.\.\.|…)['"»”)\]]*$/.test(txtFim);
            if (regras.descartar_migalhas_corte !== false && !fraseCompleta && c.palavras.length <= 2 && encosta) {
                descartadas.push({
                    texto: c.linhas.join(" "),
                    ini_fala: c.ini_fala,
                    fim_fala: c.fim_fala,
                    video_id: c.video_id,
                    pistaIndice: c.pistaIndice,
                });
                tirar(c);
                lista.splice(i, 1);
                i -= 1;
                continue;
            }

            // 4. Esticar até onde der, sem atravessar corte de imagem.
            const ateOnde = Math.floor(Math.min(c.ini + o.durMin, limite) * o.fps + 1e-6) / o.fps;
            if (ateOnde > c.fim && !o.cortes.some(k => k > c.fim && k < ateOnde)) c.fim = ateOnde;
        }
    }
    return descartadas;
}

/**
 * Agrupamento clássico para documentário/cinema (42×2, 17 cps, 5/6–7 s, snap a cortes,
 * diálogo com travessão em sobreposição/troca curta, fallback em pista 2).
 */
export function agruparClassico(palavrasBrutas, regrasIn = {}, contexto = {}) {
    const idioma = String(regrasIn.idioma || REGRAS_CLASSICAS_PADRAO.idioma);
    const cpsPadrao = idioma.toLowerCase().startsWith("en") ? 20 : 17;
    const regras = {
        ...REGRAS_CLASSICAS_PADRAO,
        cps: cpsPadrao,
        ...regrasIn,
        idioma,
    };
    const regrasEstilo = _resolverRegrasEstilo(regras.regras_estilo);

    const cues = [];
    for (const fluxo of _separarFluxos(palavrasBrutas)) {
        cues.push(..._agruparFluxoClassico(fluxo, regras, idioma, regrasEstilo));
    }
    if (cues.length === 0) return [];
    // Devolve as legendas; `.sobrasDescartadas` (não enumerável) lista migalhas tiradas (passo 4).
    const resultado = _aplicarTemposECortes(cues, regras, contexto);
    for (const c of resultado) {
        c.linhas = c.linhas.map(ln => aplicarEstiloLegenda(ln, regrasEstilo, { escopo: "cue" }));
        c.texto = c.linhas.join("\n");
    }
    return resultado;
}

/** Agrupa UM fluxo de voz (uma pista de áudio): frases, diálogo com travessão e tags. */
function _agruparFluxoClassico(palavrasBrutas, regras, idioma, regrasEstilo = REGRAS_ESTILO_LEGENDA) {
    const pals = limparEColarPontuacao(palavrasBrutas, regrasEstilo);
    if (pals.length === 0) return [];

    const brutos = [];
    let cur = [];

    const fecharAtual = () => {
        if (cur.length === 0) return;
        const txt = _juntarTexto(cur);
        const linhas = quebrarLinhas(txt, regras.cpl, regras.linhas) || [txt];
        brutos.push(_construirCueDePalavras(cur, regras, linhas));
        cur = [];
    };

    for (let i = 0; i < pals.length; i++) {
        const w = pals[i];
        if (cur.length > 0) {
            const ult = cur[cur.length - 1];
            const pausa = w.ini - ult.fim;
            if (_quem(w) !== _quem(ult) || pausa >= regras.pausa_dura_s) {
                fecharAtual();
            }
        }

        const cand = [...cur, w];
        const candTxt = _juntarTexto(cand);
        const linhasCand = quebrarLinhas(candTxt, regras.cpl, regras.linhas);
        const durCand = (w.fim + regras.pos_roll_s) - (cand[0].ini - regras.pre_roll_quadros / regras.fps);

        // Corta por espaço (42×2) e duração máxima. Velocidade de leitura (CPS) NÃO corta:
        // fala rápida continua rápida em pedaços menores, que só viravam migalhas ilegíveis
        // ("Vim" com 0,03 s). CPS alto vira aviso CPS_ALTO para a revisão condensar o texto.
        if (cur.length > 0 && (linhasCand === null || durCand > regras.dur_max)) {
            const k = _escolherMelhorCorte(cur);
            const bloco = cur.slice(0, k);
            const resto = cur.slice(k);
            if (bloco.length > 0) {
                const bTxt = _juntarTexto(bloco);
                brutos.push(_construirCueDePalavras(bloco, regras, quebrarLinhas(bTxt, regras.cpl, regras.linhas) || [bTxt]));
            }
            cur = [...resto, w];
            // Segurança contra palavra isolada gigante ou resto + w estourando
            if (cur.length > 1 && quebrarLinhas(_juntarTexto(cur), regras.cpl, regras.linhas) === null) {
                const primeiro = cur.slice(0, -1);
                const pTxt = _juntarTexto(primeiro);
                brutos.push(_construirCueDePalavras(primeiro, regras, quebrarLinhas(pTxt, regras.cpl, regras.linhas) || [pTxt]));
                cur = [w];
            }
        } else {
            cur = cand;
        }

        const durAtual = cur[cur.length - 1].fim - cur[0].ini;
        const lenAtual = _juntarTexto(cur).length;
        if (_PONTUACAO_FIM_FRASE.test(w.texto) && durAtual >= 1.0) {
            fecharAtual();
        } else if (_PONTUACAO_PAUSA.test(w.texto) && lenAtual >= 0.6 * regras.cpl * regras.linhas && durAtual >= 1.5) {
            fecharAtual();
        }
    }
    fecharAtual();

    // Diálogo com travessão quando duas falas consecutivas se sobrepõem ou são troca curta.
    const prefixoTravessao = idioma.toLowerCase().startsWith("es") ? "-" : "- ";
    const combinados = [];
    for (let i = 0; i < brutos.length; i++) {
        const a = brutos[i];
        const b = brutos[i + 1];
        const querTravessao = regras.dialogo_travessao !== false && regras.sobreposicao_modo !== "pista2";
        // Travessão é para duas pessoas na MESMA cena: entre vídeos diferentes (corte de uma
        // entrevista para outra) a fala da segunda apareceria com a primeira ainda na tela.
        const mesmaCena = String(a?.video_id ?? "") === String(b?.video_id ?? "");
        if (b && querTravessao && mesmaCena && _quem(a) !== _quem(b)) {
            const gapAB = b.ini_fala - a.fim_fala;
            const sobrepoe = gapAB < 0.05 || a.overlapping || b.overlapping;
            const trocaCurta = gapAB < 0.45 && (a.fim_fala - a.ini_fala) < 1.8 && (b.fim_fala - b.ini_fala) < 1.8;
            if (sobrepoe || trocaCurta) {
                const l1 = `${prefixoTravessao}${a.linhas.join(" ")}`;
                const l2 = `${prefixoTravessao}${b.linhas.join(" ")}`;
                const durJunto = b.fim_fala - a.ini_fala;
                if (l1.length <= regras.cpl && l2.length <= regras.cpl && durJunto <= regras.dur_max) {
                    combinados.push(_construirCueDePalavras([...a.palavras, ...b.palavras], regras, [l1, l2], { dialogo: true }));
                    i += 1;
                    continue;
                }
                if (sobrepoe) {
                    b.pistaIndice = 1;
                }
            }
        }
        combinados.push(a);
    }

    // Tag de falante CC/LSE apenas quando muda quem fala.
    let ultimoFalante = null;
    for (const c of combinados) {
        if (regras.incluir_falante_tag !== false && !c.dialogo) {
            if (_quem(c) !== ultimoFalante) {
                c.falante_tag = formatarTagFalante(c.falante);
                ultimoFalante = _quem(c);
            } else {
                c.falante_tag = "";
            }
        } else if (c.dialogo) {
            ultimoFalante = null;
        }

        // Classificação inicial de revisão (workflow `legendas-youtube`: ESCUTAR / CONFIRMAR).
        const temSuspeitaSync = c.suspeitas.includes("INICIO_ADIANTADO") || c.suspeitas.includes("FIM_SUSPEITO");
        if (c.min_conf < 0.6 || c.overlapping) {
            const motivos = [];
            if (c.min_conf < 0.6) motivos.push(`confiança baixa (${c.min_conf.toFixed(2)})`);
            if (c.overlapping) motivos.push("fala sobreposta");
            c.revisao = { status: "pendente", tag: "ESCUTAR", nota: `Ouvir trecho: ${motivos.join(", ")}.` };
        } else if (temSuspeitaSync) {
            const notas = [];
            if (c.suspeitas.includes("INICIO_ADIANTADO")) {
                notas.push(Number.isFinite(c.inicio_sugerido_tl)
                    ? `início possivelmente adiantado (sugestão ${c.inicio_sugerido_tl.toFixed(2)} s)`
                    : "início possivelmente adiantado");
            }
            if (c.suspeitas.includes("FIM_SUSPEITO")) notas.push("fim de palavra esticado");
            c.revisao = { status: "pendente", tag: "CONFIRMAR", nota: `Sincronia: ${notas.join("; ")}.` };
        } else {
            c.revisao = { status: "pendente", tag: "", nota: "" };
        }
    }

    return combinados;
}

/**
 * Agrupamento dinâmico / karaokê por palavra (adaptado das regras do HyperFrames).
 * Associa palavras estritamente por índice (nunca comparando strings).
 *
 * @param {Array} palavrasBrutas
 * @param {object} regrasIn
 * @param {(texto: string, tamPx: number) => number} [medirTexto] função injetada (Canvas measureText em browser ou heurística em Node)
 * @param {object} [contexto]
 */
export function agruparDinamico(palavrasBrutas, regrasIn = {}, medirTexto = null, contexto = {}) {
    const regras = { ...REGRAS_DINAMICAS_PADRAO, ...regrasIn };
    const regrasEstilo = _resolverRegrasEstilo(regras.regras_estilo);
    const fps = Number(regras.fps) || 24;
    const F = 1 / fps;
    // Um fluxo de voz por pista de áudio (ver _separarFluxos): falas simultâneas não se misturam.
    const fluxosPals = _separarFluxos(palavrasBrutas).map(f => limparEColarPontuacao(f, regrasEstilo)).filter(f => f.length > 0);
    if (fluxosPals.length === 0) return [];

    const medir = typeof medirTexto === "function"
        ? medirTexto
        : (txt, tam) => String(txt || "").length * tam * 0.56;

    const cabeDuasLinhas = (grupo, tam) => {
        const txt = grupo.map(p => p.texto).join(" ");
        if (medir(txt, tam) <= regras.largura_max_px) return true;
        if (regras.linhas <= 1) return false;
        for (let k = 1; k < grupo.length; k++) {
            const l1 = grupo.slice(0, k).map(p => p.texto).join(" ");
            const l2 = grupo.slice(k).map(p => p.texto).join(" ");
            if (medir(l1, tam) <= regras.largura_max_px && medir(l2, tam) <= regras.largura_max_px) {
                return true;
            }
        }
        return false;
    };

    const quebrarVisual = (grupo, tam) => {
        const txt = grupo.map(p => p.texto).join(" ");
        if (medir(txt, tam) <= regras.largura_max_px || grupo.length === 1) return [txt];
        let melhor = null;
        for (let k = 1; k < grupo.length; k++) {
            const l1 = grupo.slice(0, k).map(p => p.texto).join(" ");
            const l2 = grupo.slice(k).map(p => p.texto).join(" ");
            const w1 = medir(l1, tam);
            const w2 = medir(l2, tam);
            if (w1 <= regras.largura_max_px && w2 <= regras.largura_max_px) {
                const diff = Math.abs(w1 - w2);
                if (!melhor || diff < melhor.diff) melhor = { diff, linhas: [l1, l2] };
            }
        }
        if (melhor) return melhor.linhas;
        const meio = Math.ceil(grupo.length / 2);
        return [grupo.slice(0, meio).map(p => p.texto).join(" "), grupo.slice(meio).map(p => p.texto).join(" ")];
    };

    const cues = [];
    for (const pals of fluxosPals) {
    const grupos = [];
    let g = [];
    for (let i = 0; i < pals.length; i++) {
        const w = pals[i];
        if (g.length > 0 && (
            g.length + 1 > regras.max_palavras ||
            _quem(w) !== _quem(g[g.length - 1]) ||
            !cabeDuasLinhas([...g, w], regras.tam_base)
        )) {
            grupos.push(g);
            g = [];
        }
        g.push(w);
        const prox = pals[i + 1];
        const pausaProx = prox ? prox.ini - w.fim : Infinity;
        if (
            g.length >= regras.max_palavras ||
            !prox ||
            /[,.:!?…]$/.test(w.texto) ||
            pausaProx >= regras.pausa_s ||
            _quem(prox) !== _quem(w)
        ) {
            grupos.push(g);
            g = [];
        }
    }
    if (g.length > 0) grupos.push(g);

    const desloc = (Number(regras.deslocar_quadros) || 0) * F;
    for (let gi = 0; gi < grupos.length; gi++) {
        const grp = grupos[gi];
        const proxGrp = grupos[gi + 1];
        const iniRaw = Math.max(regras.inicio_min_s, grp[0].ini - regras.avanco_s + desloc);
        const proxIniRaw = proxGrp ? Math.max(regras.inicio_min_s, proxGrp[0].ini - regras.avanco_s + desloc) : 1e9;
        const fimRaw = Math.min(grp[grp.length - 1].fim + regras.buffer_fim_s + desloc, proxIniRaw - F);

        const ini = Math.max(Math.ceil(regras.inicio_min_s * fps) / fps, _quantizar(iniRaw, fps));
        const fim = _quantizar(Math.max(ini + F, fimRaw), fps);

        // fitTextFontSize (72 -> 52, passo 2)
        let tam = regras.tam_min;
        for (let s = regras.tam_base; s >= regras.tam_min; s -= regras.passo_tam) {
            if (cabeDuasLinhas(grp, s)) { tam = s; break; }
        }
        const linhas = quebrarVisual(grp, tam).map(ln => aplicarEstiloLegenda(ln, regrasEstilo, { escopo: "cue" }));
        const first = grp[0];
        const last = grp[grp.length - 1];
        const pos = _resolverPosicao(ini, fim, regras, contexto);
        const minConf = grp.reduce((acc, w) => Math.min(acc, Number.isFinite(w.conf) ? w.conf : 1.0), 1.0);

        cues.push({
            linhas,
            texto: linhas.join("\n"),
            ini,
            fim,
            ini_fala: first.ini,
            fim_fala: last.fim,
            fontSize: tam,
            modo: "dinamica",
            tipo: "fala",
            posicao: pos.posicao,
            ancora: pos.ancora,
            falante: first.falante,
            falante_chave: _quem(first),
            fluxo: first.pista ?? "_",
            falante_tag: "",
            video_id: first.video_id,
            fonte_ini: first.fonte_ini ?? first.ini,
            fonte_fim: last.fonte_fim ?? last.fim,
            min_conf: minConf,
            overlapping: grp.some(w => Boolean(w.overlapping)),
            suspeitas: [...new Set(grp.flatMap(w => Array.isArray(w.suspeitas) ? w.suspeitas : []))],
            pistaIndice: 0,
            dialogo: false,
            chave: `${first.video_id ?? 0}:${Math.round((first.fonte_ini ?? first.ini) * 1000)}:${Math.round((last.fonte_fim ?? last.fim) * 1000)}`,
            palavras: grp.map(w => ({
                t: w.texto,
                i: Number(Math.max(0, w.ini - ini).toFixed(3)),
                f: Number(Math.max(0, w.fim - ini).toFixed(3)),
            })),
            cores: { ativa: "#facc15", apagada: "#ffffffb3" },
            revisao: minConf < 0.6
                ? { status: "pendente", tag: "ESCUTAR", nota: `confiança baixa (${minConf.toFixed(2)})` }
                : { status: "pendente", tag: "", nota: "" },
        });
    }
    }

    // Falas simultâneas (fluxos diferentes) que colidem no tempo descem para Legendas 2.
    cues.sort((a, b) => a.ini - b.ini || a.ini_fala - b.ini_fala);
    _distribuirPistas(cues, c => c.fim);
    _posicionarPista2(cues);
    return cues;
}
