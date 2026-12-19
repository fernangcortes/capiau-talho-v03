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

/** Redistribui tempos proporcionalmente aos caracteres quando o texto foi editado. */
function _temposPalavrasParaTexto(tokens, palavrasOrig, durS) {
    if (!Array.isArray(palavrasOrig) || palavrasOrig.length === 0) return [];
    if (tokens.length === palavrasOrig.length) return palavrasOrig;
    const pesos = tokens.map(t => Math.max(1, t.length));
    const soma = pesos.reduce((a, b) => a + b, 0) || 1;
    const ini0 = Number(palavrasOrig[0]?.i ?? 0);
    const fimN = Number(palavrasOrig[palavrasOrig.length - 1]?.f ?? durS);
    const span = Math.max(0.1, fimN - ini0);
    let acc = ini0;
    return tokens.map((t, idx) => {
        const d = (pesos[idx] / soma) * span;
        const item = { t, i: acc, f: acc + d };
        acc += d;
        return item;
    });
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
    const ancora = leg?.ancora || null;
    const posicao = leg?.posicao || null;
    let leftCss = `calc(50% + ${st.x}%)`;
    let topCss = `calc(50% + ${st.y}%)`;
    let translateY = "-50%";

    if (leg) {
        if (posicao === "dir") leftCss = `calc(42% + ${st.x}%)`;
        else if (posicao === "esq") leftCss = `calc(58% + ${st.x}%)`;
        if (posicao === "topo") {
            leftCss = `calc(50% + ${st.x}%)`;
            topCss = "8%";
            translateY = "0%";
        } else if (ancora === "baixo") {
            translateY = "-100%";
        } else if (ancora === "topo") {
            translateY = "0%";
        }
    }

    el.style.left = leftCss;
    el.style.top = topCss;
    el.style.transform = `translate(-50%, ${translateY}) scale(${st.scale}) rotate(${st.rotation}deg)`;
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
