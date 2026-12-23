// tituloRender.js — monta o elemento visual de um título (clipe de texto).
//
// Ponto ÚNICO usado pelo preview (playerTextOverlay) e pelo render do arquivo
// (render_titulos.html, fotografada por um navegador headless). Se os dois lados
// montassem o título cada um do seu jeito, o arquivo exportado divergiria da tela
// no primeiro detalhe de CSS.
//
// Unidades: tamanhos (fonte, espaçamento, padding, raio, sombras) são PIXELS DO QUADRO
// da sequência (1920×1080 por padrão), como em qualquer NLE. `escala` converte para o
// tamanho em que o quadro está sendo mostrado: 1 no render; largura do monitor ÷ largura
// da sequência no preview. Posição e largura máxima já são relativas (%).
import { evaluateClipTransform, evaluateClipProperty } from "./keyframeEngine.js";

/** Índice cumulativo da palavra ativa no modo dinâmico (karaokê). */
export function indicePalavraAtiva(clip, relTimeS) {
    const palavras = clip?.legenda?.palavras;
    if (!Array.isArray(palavras) || palavras.length === 0) return -1;
    const t = Number(relTimeS) || 0;
    let ativo = 0;
    for (let j = 0; j < palavras.length; j++) {
        if (Number(palavras[j]?.i ?? 0) <= t + 1e-6) ativo = j;
        else break;
    }
    return ativo;
}

/** Forma de comparação: minúsculas, sem acento e sem pontuação ("Cunha," == "cunha"). */
function _normPalavra(t) {
    return String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .toLowerCase().replace(/[^0-9a-z]/g, "");
}

/** Espalha `tokens` em [ini, fim] proporcionalmente ao número de caracteres. */
function _distribuirPorCaracteres(tokens, ini, fim) {
    const pesos = tokens.map(t => Math.max(1, t.length));
    const soma = pesos.reduce((a, b) => a + b, 0) || 1;
    const span = Math.max(0, fim - ini);
    let acc = ini;
    return tokens.map((t, idx) => {
        const d = (pesos[idx] / soma) * span;
        const item = { t, i: acc, f: acc + d };
        acc += d;
        return item;
    });
}

/** Folga mínima (s por palavra) para uma palavra inserida ocupar o silêncio entre duas falas. */
const _FOLGA_INSERCAO_S = 0.12;

/**
 * Tempos das palavras do texto EDITADO a partir das palavras da transcrição.
 * Alinha as duas listas pela maior subsequência comum (LCS) das formas normalizadas:
 * - palavra mantida → tempo original dela (o karaokê continua no ritmo da fala);
 * - trecho trocado ("Virgínia" → "Virshna") → reparte a janela das palavras originais trocadas;
 * - palavra apagada ("E eu" → "Eu") → some sem empurrar as outras;
 * - palavra inserida → ocupa o silêncio entre as vizinhas, ou divide o tempo da vizinha.
 * Espelho exato de `palavras_karaoke_efetivas` (src/export/subtitles_export.py).
 */
function _temposPalavrasParaTexto(tokens, palavrasOrig, durS) {
    if (!Array.isArray(palavrasOrig) || palavrasOrig.length === 0) return [];
    if (tokens.length === 0) return [];
    const orig = palavrasOrig.map(p => ({ i: Number(p?.i ?? 0) || 0, f: Number(p?.f ?? p?.i ?? 0) || 0 }));
    const a = palavrasOrig.map(p => _normPalavra(p?.t));
    const b = tokens.map(_normPalavra);
    const n = a.length, m = b.length;
    // dp[i][j] = LCS de a[i:] e b[j:]
    const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            dp[i][j] = (a[i] && a[i] === b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
    }
    // Texto reescrito (menos da metade das palavras reconhecida): coincidências soltas
    // ("é" × "E") distorceriam a linha; reparte a janela da fala inteira por caracteres.
    if (2 * dp[0][0] < m) {
        return _distribuirPorCaracteres(tokens, orig[0].i, Math.max(orig[0].i, orig[n - 1].f));
    }
    // Blocos: iguais (1 original ↔ 1 token) e lacunas entre eles.
    const blocos = [];
    let i = 0, j = 0, oi = 0, tj = 0;
    const fecharLacuna = (ate_i, ate_j) => {
        if (ate_i > oi || ate_j > tj) blocos.push({ eq: false, o0: oi, o1: ate_i, t0: tj, t1: ate_j });
    };
    while (i < n && j < m) {
        if (a[i] && a[i] === b[j]) {
            fecharLacuna(i, j);
            blocos.push({ eq: true, o0: i, o1: i + 1, t0: j, t1: j + 1 });
            i++; j++; oi = i; tj = j;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
        else j++;
    }
    fecharLacuna(n, m);

    const saida = [];
    let tempoCedido = null;   // inserção no começo dividiu o tempo com a 1ª palavra mantida
    for (let k = 0; k < blocos.length; k++) {
        const bl = blocos[k];
        const toks = tokens.slice(bl.t0, bl.t1);
        if (toks.length === 0) continue;                     // só apagou palavras
        if (bl.eq) {
            saida.push(tempoCedido || { t: toks[0], i: orig[bl.o0].i, f: orig[bl.o0].f });
            tempoCedido = null;
            continue;
        }
        if (bl.o1 > bl.o0) {                                 // troca: janela das originais trocadas
            saida.push(..._distribuirPorCaracteres(toks, orig[bl.o0].i, orig[bl.o1 - 1].f));
            continue;
        }
        // Inserção pura: entre a vizinha anterior e a seguinte (blocos iguais ou bordas).
        const ant = k > 0 ? blocos[k - 1] : null;
        const prox = k + 1 < blocos.length ? blocos[k + 1] : null;
        const gapIni = ant ? orig[ant.o0].f : 0;
        const gapFim = prox ? orig[prox.o0].i : Math.max(gapIni, Number(durS) || 0);
        if (gapFim - gapIni >= _FOLGA_INSERCAO_S * toks.length || (!ant && !prox)) {
            saida.push(..._distribuirPorCaracteres(toks, gapIni, gapFim));
        } else if (ant) {                                    // divide o tempo da anterior
            const prev = saida.pop();
            saida.push(..._distribuirPorCaracteres([prev.t, ...toks], prev.i, gapFim));
        } else {                                             // no começo: divide com a seguinte
            const dist = _distribuirPorCaracteres([...toks, tokens[prox.t0]], gapIni, orig[prox.o0].f);
            saida.push(...dist.slice(0, toks.length));
            tempoCedido = dist[dist.length - 1];
        }
    }
    return saida;
}

/** Tempos das palavras do karaokê para o texto ATUAL do clipe. Se o usuário editou
 *  o texto e o número de palavras mudou, redistribui os tempos (mesma regra do desenho).
 *  Desenho e chave de estado usam esta mesma função: senão o player e o export
 *  reaproveitam um quadro em que a palavra certa não acende. */
export function palavrasKaraokeEfetivas(clip) {
    const leg = clip?.legenda;
    const palavras = Array.isArray(leg?.palavras) ? leg.palavras : [];
    const tokens = String(clip?.text || "").split(/\s+/).filter(p => p.length > 0);
    const durS = Math.max(0.1, Number(clip?.out || 1) - Number(clip?.in || 0));
    return _temposPalavrasParaTexto(tokens, palavras, durS);
}

/**
 * Onde o título fica no quadro: `left`/`top` (CSS) e o deslocamento vertical da âncora.
 * Legenda com âncora "baixo" tem a BASE do texto no ponto (posX, posY); "topo", o topo;
 * posição "esq"/"dir"/"topo" desloca o bloco. Fonte ÚNICA para o texto e para a caixa de
 * seleção/transformação do player: se divergirem, a caixa não fica justa em volta do texto.
 */
export function geometriaTitulo(clip, x, y) {
    const leg = clip?.legenda || null;
    const ancora = leg?.ancora || null;
    const posicao = leg?.posicao || null;
    let left = `calc(50% + ${x}%)`;
    let top = `calc(50% + ${y}%)`;
    let translateY = "-50%";
    if (leg) {
        if (posicao === "dir") left = `calc(42% + ${x}%)`;
        else if (posicao === "esq") left = `calc(58% + ${x}%)`;
        if (posicao === "topo") {
            left = `calc(50% + ${x}%)`;
            top = `calc(50% + ${y}%)`;
            translateY = "0%";
        } else if (ancora === "baixo") {
            translateY = "-100%";
        } else if (ancora === "topo") {
            translateY = "0%";
        }
    }
    return { left, top, translateY };
}

/** `transform` CSS do título (e da caixa que o envolve) para uma geometria. */
export function transformTitulo(geo, scale, rotation) {
    return `translate(-50%, ${geo.translateY}) scale(${scale}) rotate(${rotation}deg)`;
}

/**
 * `transform` da caixa de seleção que envolve o título SEM escalá-la (a escala entra na
 * largura/altura dela): o centro da caixa = centro do texto já escalado. O texto faz
 * translate(-50%, ty) com ty relativo à altura SEM escala `alturaTexto`; scale/rotate giram em
 * torno do centro dele, que fica (ty% + 50%)·alturaTexto abaixo do ponto (posX, posY).
 */
export function transformCaixaTitulo(geo, alturaTexto, rotation) {
    const fracao = (parseFloat(geo?.translateY) || 0) / 100;          // -0,5 | -1 | 0
    const dy = (fracao + 0.5) * (Number(alturaTexto) || 0);
    return `translate(-50%, -50%) translate(0px, ${dy}px) rotate(${rotation}deg)`;
}

/** Propriedades avaliadas do título num instante (serve também para detectar quadros iguais). */
export function estadoTitulo(clip, relTimeS) {
    const tf = evaluateClipTransform(clip, relTimeS);
    const estado = {
        x: tf.x,
        y: tf.y,
        scale: tf.scale,
        rotation: tf.rotation,
        opacity: tf.opacity,
        fontSize: evaluateClipProperty(clip, "fontSize", relTimeS, clip.fontSize || 36),
        tracking: evaluateClipProperty(clip, "tracking", relTimeS, clip.tracking || 0)
    };
    // INVARIANTE: títulos comuns e legendas clássicas mantêm exatamente as 7 chaves originais.
    if (clip?.legenda?.modo === "dinamica") {
        estado.palavra = indicePalavraAtiva(
            { legenda: { palavras: palavrasKaraokeEfetivas(clip) } }, relTimeS);
    }
    return estado;
}

/** Peso da fonte do título ("100".."900"); sem valor ou inválido = 400 (títulos antigos). */
export function pesoTitulo(clip) {
    const p = String(clip.fontWeight ?? "").trim().toLowerCase();
    if (/^[1-9]00$/.test(p)) return p;
    if (p === "bold") return "700";
    return "400";
}

/** Estilo da fonte do título: "italic" ou "normal". */
export function estiloTitulo(clip) {
    return String(clip.fontStyle || "").trim().toLowerCase() === "italic" ? "italic" : "normal";
}

/** Desfoque do vídeo atrás da caixa (backdrop-filter), em pixels do quadro. O render
 *  do arquivo lê este valor para reproduzir o mesmo desfoque no ffmpeg. */
export const DESFOQUE_CAIXA_PX = 10;

/** O título tem caixa de fundo (com desfoque do vídeo atrás)? */
export function temCaixa(clip) {
    const bg = clip.backgroundColor;
    return !(!bg || bg === "transparent" || bg === "#00000000" || clip.bgMode === "transparent");
}

function _sombraEscalada(sombra, e) {
    // "0 2px 10px rgba(...)" -> px multiplicados pela escala
    return sombra.replace(/(-?\d*\.?\d+)px/g, (_, n) => `${Number(n) * e}px`);
}

/**
 * Cria o elemento do título para o instante `relTimeS` (segundos desde o início do clipe).
 * Sem handlers de interação: quem precisa (o preview) os acrescenta.
 */
export function montarElementoTitulo(doc, clip, relTimeS, escala = 1) {
    const e = (Number.isFinite(escala) && escala > 0) ? escala : 1;
    const st = estadoTitulo(clip, relTimeS);

    const el = doc.createElement("div");
    el.className = "player-text-rendered-item";
    el.dataset.clipId = String(clip.id);

    // Alinhamento horizontal
    const textAlign = clip.alignment || "center";
    const justifyVal = textAlign === "left" ? "flex-start" : (textAlign === "right" ? "flex-end" : "center");

    el.style.position = "absolute";
    const leg = clip.legenda || null;
    const geo = geometriaTitulo(clip, st.x, st.y);
    el.style.left = geo.left;
    el.style.top = geo.top;
    el.style.transform = transformTitulo(geo, st.scale, st.rotation);
    el.style.opacity = st.opacity;
    const tf = (Array.isArray(clip.effects) ? clip.effects : []).find(ef => ef && ef.type === "transform") || {};
    const blendMode = (clip.blend_mode || clip.blendMode || tf.blend_mode || tf.blendMode || "normal").toLowerCase();
    if (blendMode && blendMode !== "normal") {
        el.style.mixBlendMode = blendMode;
    }
    el.style.transformOrigin = "center center";
    el.style.fontFamily = clip.fontFamily ? `"${clip.fontFamily}", sans-serif` : "'Outfit', 'Inter', sans-serif";
    el.style.fontSize = `${st.fontSize * e}px`;
    el.style.fontWeight = pesoTitulo(clip);
    el.style.fontStyle = estiloTitulo(clip);
    el.style.letterSpacing = `${st.tracking * e}px`;
    el.style.color = clip.color || "#ffffff";
    el.style.textAlign = textAlign;
    el.style.display = "flex";
    el.style.flexDirection = "column";
    el.style.alignItems = justifyVal;
    el.style.userSelect = "none";
    el.style.whiteSpace = "pre-wrap";
    el.style.wordBreak = "break-word";
    el.style.maxWidth = "90%";
    // Legenda: a caixa tem a largura do próprio texto, até 90% do quadro. Sem isso o
    // navegador limita a caixa absoluta a (100% − left), metade do quadro no centro, e uma
    // linha de 42 caracteres (~965 px em Inter 600 44 px num quadro de 1920) quebrava de novo
    // (3 linhas na tela e no arquivo). As linhas já vêm prontas do agrupamento (42×2).
    // Título importado (`semQuebra`): no editor de origem ele não quebra perto da borda.
    if (leg || clip.semQuebra) el.style.width = "max-content";
    el.style.lineHeight = String(clip.lineHeight || 1.2);

    const bgVal = clip.backgroundColor;

    if (temCaixa(clip)) {
        const pad = clip.boxPadding !== undefined ? clip.boxPadding : 8;
        const raio = clip.boxBorderRadius !== undefined ? clip.boxBorderRadius : 4;
        el.style.backgroundColor = bgVal;
        el.style.padding = `${pad * e}px ${14 * e}px`;
        el.style.borderRadius = `${raio * e}px`;
        el.style.boxShadow = _sombraEscalada("0 8px 32px rgba(0,0,0,0.5), inset 0 0 0 1px rgba(255,255,255,0.08)", e);
        el.style.backdropFilter = `blur(${DESFOQUE_CAIXA_PX * e}px)`;
        el.style.webkitBackdropFilter = `blur(${DESFOQUE_CAIXA_PX * e}px)`;
        el.style.textShadow = _sombraEscalada("0 1px 4px rgba(0,0,0,0.6)", e);
    } else {
        el.style.backgroundColor = "transparent";
        el.style.padding = "0";
        el.style.borderRadius = "0";
        el.style.boxShadow = "none";
        el.style.backdropFilter = "none";
        el.style.webkitBackdropFilter = "none";
        el.style.textShadow = _sombraEscalada("0 2px 10px rgba(0,0,0,0.95), 0 0 4px rgba(0,0,0,0.9)", e);
    }

    // Contorno opcional (preset de legenda cinematográfica / karaokê)
    const strokeW = Number(clip.strokeWidth || 0);
    if (strokeW > 0) {
        const strokeColor = clip.strokeColor || "#000000";
        el.style.webkitTextStroke = `${strokeW * e}px ${strokeColor}`;
        el.style.paintOrder = "stroke fill";
    }

    // Conteúdo principal e subtexto (Lower Third) ou palavras karaokê (modo dinâmica)
    const mainTextSpan = doc.createElement("span");
    mainTextSpan.className = "text-main-body";
    if (leg && leg.modo === "dinamica") {
        const texto = String(clip.text || "");
        const partes = texto.split(/(\s+)/);
        // st.palavra já vem de palavrasKaraokeEfetivas (estadoTitulo): uma fonte só.
        const ativoIdx = Number.isInteger(st.palavra)
            ? st.palavra
            : indicePalavraAtiva({ legenda: { palavras: palavrasKaraokeEfetivas(clip) } }, relTimeS);
        const corAtiva = leg.cores?.ativa || "#facc15";
        const corApagada = leg.cores?.apagada || "#ffffffb3";
        let wi = 0;
        for (const parte of partes) {
            if (!parte) continue;
            if (/^\s+$/.test(parte)) {
                if (typeof doc.createTextNode === "function") {
                    mainTextSpan.appendChild(doc.createTextNode(parte));
                } else {
                    const sp = doc.createElement("span");
                    sp.textContent = parte;
                    mainTextSpan.appendChild(sp);
                }
            } else {
                const palSpan = doc.createElement("span");
                palSpan.className = "leg-pal";
                palSpan.textContent = parte;
                palSpan.style.color = wi <= ativoIdx ? corAtiva : corApagada;
                mainTextSpan.appendChild(palSpan);
                wi += 1;
            }
        }
    } else {
        mainTextSpan.textContent = clip.text || "";
    }
    el.appendChild(mainTextSpan);

    if (clip.subtext && clip.subtext.trim()) {
        const subSpan = doc.createElement("span");
        subSpan.className = "text-sub-body";
        subSpan.style.fontSize = `${Math.max(12, Math.round(st.fontSize * 0.55)) * e}px`;
        subSpan.style.opacity = "0.88";
        subSpan.style.marginTop = `${4 * e}px`;
        subSpan.style.fontWeight = "400";
        subSpan.textContent = clip.subtext;
        el.appendChild(subSpan);
    }

    return el;
}
