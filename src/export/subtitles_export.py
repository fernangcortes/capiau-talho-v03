"""Exportador profissional de legendas e acessibilidade (Estágio 4B / Frente C + legendas-youtube).

Formatos suportados (stdlib pura, zero dependências externas):
- SRT (`.srt`) limpo e acessível (`_CC.srt` / `_LSE.srt` com `[Nome]` e eventos de som)
- WebVTT (`.vtt`) com escapes e opção `por_palavra` (`<HH:MM:SS.mmm>`) no modo dinâmico
- ASS (`.ass`) com `PlayRes` da sequência, `Alignment 2/8`, sem `\\fad` automático e `{\\k<cs>}`
- SRV3 (`.srv3`, YouTube timedtext format 3) com `<wp>` desviando de Libras e GCs e `<pen>`
- DCP SRT (`_DCP24.srt`), SMPTE ST 428-7 (`_SMPTE.xml`) e CineCanvas Interop (`_Interop.xml`)
  com retemporização quadro a quadro (ex.: 23,976 -> 24 fps)
- Relatório de revisão pendente (`_REVISAO.md`, omitindo itens `status == "revisado"`)
"""
from __future__ import annotations

import datetime
import re
import unicodedata
import uuid
from typing import Any, Dict, List, Optional, Sequence, Tuple
from xml.sax.saxutils import escape

from src.legendas.estilo import aplicar_estilo_legenda

IDIOMAS_INTEROP = {"pt": "Portuguese", "en": "English", "es": "Spanish"}


def _aplicar_estilo_texto(
    texto: str,
    regras_estilo: Optional[Sequence[Dict[str, Any]]],
    *,
    escopo: str,
) -> str:
    if regras_estilo is None:
        res, _ = aplicar_estilo_legenda(texto, None, escopo=escopo, somente_automaticas=True)
        return res
    res, _ = aplicar_estilo_legenda(texto, regras_estilo, escopo=escopo, somente_automaticas=False)
    return res


def _estilizar_linha(
    linha: str,
    regras_estilo: Optional[Sequence[Dict[str, Any]]] = None,
) -> str:
    partes = re.split(r"(\s+)", str(linha or ""))
    estilizadas = [
        p if (not p or p.isspace()) else _aplicar_estilo_texto(p, regras_estilo, escopo="palavra")
        for p in partes
    ]
    return _aplicar_estilo_texto("".join(estilizadas), regras_estilo, escopo="cue")


def _format_srt_time(seconds: float) -> str:
    if seconds < 0:
        seconds = 0.0
    total_ms = int(round(seconds * 1000))
    ms = total_ms % 1000
    total_s = total_ms // 1000
    s = total_s % 60
    total_m = total_s // 60
    m = total_m % 60
    h = total_m // 60
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def _format_vtt_time(seconds: float) -> str:
    if seconds < 0:
        seconds = 0.0
    total_ms = int(round(seconds * 1000))
    ms = total_ms % 1000
    total_s = total_ms // 1000
    s = total_s % 60
    total_m = total_s // 60
    m = total_m % 60
    h = total_m // 60
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def _format_ass_time(seconds: float) -> str:
    if seconds < 0:
        seconds = 0.0
    total_cs = int(round(seconds * 100))
    cs = total_cs % 100
    total_s = total_cs // 100
    s = total_s % 60
    total_m = total_s // 60
    m = total_m % 60
    h = total_m // 60
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def _escape_vtt_text(text: str) -> str:
    return (
        str(text)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace("-->", "--&gt;")
    )


def _escape_ass_text(text: Any) -> str:
    """Escapa texto livre para eventos ASS sem disparar tags de override ou quebras `\\N`.

    Ordem crítica: substitui `\\` por `\\` + WORD JOINER (U+2060) ANTES de escapar
    `{` e `}`, preservando `\\{` e `\\}` para o libass e impedindo que `\\N`/`\\n`/`\\h`
    virem quebra de linha ou espaço rígido.
    """
    s = str(text or "").replace("\r", "")
    s = s.replace("\\", "\\\u2060")
    s = s.replace("{", "\\{").replace("}", "\\}")
    return s


def _sanear_fonte_ass(font_family: Any, padrao: str = "Montserrat") -> str:
    """Retorna apenas o primeiro nome de fonte, sem vírgulas/aspas/quebras que corrompam `[V4+ Styles]`."""
    for parte in str(font_family or "").replace("\r", " ").replace("\n", " ").split(","):
        limpa = parte.strip().strip('"').strip("'").strip()
        if limpa:
            return limpa
    return padrao


def _escape_md_cell(value: Any) -> str:
    """Escapa quebras de linha e `|` para células de tabela GFM."""
    s = str(value or "").replace("\r\n", " ").replace("\r", " ").replace("\n", " ")
    return s.replace("|", "\\|").strip()


def _agrupar_palavras_em_linhas(
    clip: Dict[str, Any],
    palavras: List[Dict[str, Any]],
    *,
    incluir_cc: bool = False,
    max_cpl: int = 42,
    regras_estilo: Optional[Sequence[Dict[str, Any]]] = None,
) -> Tuple[str, List[List[Dict[str, Any]]]]:
    """Preserva quebras de linha (`\\n`) e `falante_tag` (com `incluir_cc=True`) no modo dinâmico."""
    main_text = str(clip.get("text") or "").strip()
    linhas_base = [_estilizar_linha(ln.strip(), regras_estilo) for ln in main_text.splitlines() if ln.strip()]
    linhas_base = [ln for ln in linhas_base if ln]
    palavras_estilizadas = [
        {**p, "t": _aplicar_estilo_texto(str(p.get("t", "")), regras_estilo, escopo="palavra")}
        for p in palavras
    ]
    leg = clip.get("legenda") if isinstance(clip.get("legenda"), dict) else {}
    tag = str(leg.get("falante_tag") or "").strip()
    usar_tag = bool(
        incluir_cc
        and tag
        and leg.get("tipo") != "som"
        and linhas_base
        and not linhas_base[0].startswith("[")
    )

    tag_prefixo = ""
    if usar_tag:
        tag_prefixo = tag
        if len(f"{tag} {linhas_base[0]}") <= max_cpl:
            contagens = [len(ln.split()) for ln in linhas_base]
        else:
            tag_sent = tag.replace(" ", "\x00")
            requebradas = _requebrar(f"{tag_sent} {' '.join(linhas_base)}", max_cpl=max_cpl)
            contagens = []
            for idx_ln, ln in enumerate(requebradas):
                toks = ln.split()
                if idx_ln == 0 and toks and toks[0] == tag_sent:
                    toks = toks[1:]
                contagens.append(len(toks))
    else:
        contagens = [len(ln.split()) for ln in linhas_base]

    if not contagens or sum(contagens) != len(palavras_estilizadas):
        return tag_prefixo, [list(palavras_estilizadas)]

    linhas_pal: List[List[Dict[str, Any]]] = []
    pos = 0
    for qtd in contagens:
        linhas_pal.append(list(palavras_estilizadas[pos:pos + qtd]))
        pos += qtd
    return tag_prefixo, linhas_pal


def _format_mmss(seconds: float) -> str:
    s = max(0.0, float(seconds))
    return f"{int(s // 60):02d}:{s % 60:05.2f}"


def _requebrar(texto: str, max_cpl: int = 42) -> List[str]:
    limpo = re.sub(r"\s+", " ", str(texto or "")).strip()
    if len(limpo) <= max_cpl:
        return [limpo] if limpo else [""]
    palavras = limpo.split(" ")
    melhor: Optional[Tuple[int, List[str]]] = None
    for i in range(1, len(palavras)):
        a = " ".join(palavras[:i])
        b = " ".join(palavras[i:])
        if len(a) > max_cpl or len(b) > max_cpl:
            continue
        custo = abs(len(a) - len(b))
        if a and a[-1] in ",.:;?!":
            custo -= 12
        if a.endswith("]"):
            custo += 20
        if melhor is None or custo < melhor[0]:
            melhor = (custo, [a, b])
    if melhor is not None:
        return melhor[1]
    return [limpo]


def _extrair_clipes_e_meta(
    sequence_or_cuts: Any,
    fps_fallback: float = 24.0,
    video_w_fallback: int = 1920,
    video_h_fallback: int = 1080,
) -> Tuple[List[Dict[str, Any]], float, int, int, Dict[str, Dict[str, Any]]]:
    if isinstance(sequence_or_cuts, dict):
        cuts = list(sequence_or_cuts.get("clips") or sequence_or_cuts.get("cuts") or [])
        fps = float(sequence_or_cuts.get("fps") or fps_fallback)
        w = int(sequence_or_cuts.get("width") or video_w_fallback)
        h = int(sequence_or_cuts.get("height") or video_h_fallback)
        tracks = {str(t.get("id")): t for t in (sequence_or_cuts.get("tracks") or []) if isinstance(t, dict)}
    else:
        cuts = list(sequence_or_cuts or [])
        fps = float(fps_fallback)
        w = int(video_w_fallback)
        h = int(video_h_fallback)
        tracks = {}
    return cuts, (fps if fps > 0 else 24.0), w, h, tracks


def selecionar_clipes_legenda(
    sequence_or_cuts: Any,
    *,
    somente_legendas: bool = True,
    incluir_cc: bool = False,
    fps: float = 24.0,
) -> List[Dict[str, Any]]:
    """Seleciona e ordena clipes de texto/legenda ativos (ignora `disabled` e pista `hidden`)."""
    cuts, _, _, _, tracks = _extrair_clipes_e_meta(sequence_or_cuts, fps_fallback=fps)
    ativos: List[Dict[str, Any]] = []
    for c in cuts:
        if not isinstance(c, dict) or c.get("type") != "text" or c.get("disabled"):
            continue
        pista = tracks.get(str(c.get("track", "")))
        if pista and pista.get("hidden"):
            continue
        ativos.append(c)

    com_legenda = [c for c in ativos if isinstance(c.get("legenda"), dict)]
    if somente_legendas and com_legenda:
        base = com_legenda
    else:
        base = ativos

    filtrados: List[Dict[str, Any]] = []
    for c in base:
        leg = c.get("legenda") if isinstance(c.get("legenda"), dict) else {}
        if leg.get("tipo") == "som" and not incluir_cc:
            continue
        filtrados.append(c)

    filtrados.sort(key=lambda c: (float(c.get("timeline_start", 0.0) or 0.0), str(c.get("id", ""))))
    return filtrados


def _janela_clipe(clip: Dict[str, Any]) -> Tuple[float, float]:
    start_s = max(0.0, float(clip.get("timeline_start", 0.0) or 0.0))
    in_s = float(clip.get("in", 0.0) or 0.0)
    out_s = float(clip.get("out", 0.0) or 0.0)
    dur_s = max(0.05, out_s - in_s)
    return start_s, start_s + dur_s


def _linhas_clipe(
    clip: Dict[str, Any],
    *,
    incluir_cc: bool = False,
    max_cpl: int = 42,
    regras_estilo: Optional[Sequence[Dict[str, Any]]] = None,
) -> List[str]:
    main_text = str(clip.get("text", "")).strip()
    sub_text = str(clip.get("subtext", "")).strip()
    full_text = f"{main_text}\n{sub_text}" if (main_text and sub_text) else (main_text or sub_text)
    if not full_text:
        return []
    linhas = [_estilizar_linha(ln.strip(), regras_estilo) for ln in full_text.splitlines() if ln.strip()]
    linhas = [ln for ln in linhas if ln]
    if not linhas:
        return []
    leg = clip.get("legenda") if isinstance(clip.get("legenda"), dict) else {}
    tag = str(leg.get("falante_tag") or "").strip()
    if incluir_cc and tag and leg.get("tipo") != "som" and not linhas[0].startswith("["):
        primeira_com_tag = f"{tag} {linhas[0]}"
        if len(primeira_com_tag) <= max_cpl:
            linhas[0] = primeira_com_tag
        else:
            linhas = _requebrar(f"{tag} {' '.join(linhas)}", max_cpl=max_cpl)
    return linhas


def _color_hex_to_ass(hex_color: str, fallback: str = "&H00FFFFFF") -> str:
    h = str(hex_color or "").strip().lstrip("#")
    if len(h) == 6:
        r, g, b = h[0:2], h[2:4], h[4:6]
        return f"&H00{b.upper()}{g.upper()}{r.upper()}"
    if len(h) == 8:
        r, g, b, a = h[0:2], h[2:4], h[4:6], h[6:8]
        ass_alpha = 255 - int(a, 16)
        return f"&H{ass_alpha:02X}{b.upper()}{g.upper()}{r.upper()}"
    return fallback


def generate_srt(
    sequence_or_cuts: Any,
    fps: float = 24.0,
    *,
    somente_legendas: bool = True,
    incluir_cc: bool = False,
    max_cpl: int = 42,
    regras_estilo: Optional[Sequence[Dict[str, Any]]] = None,
) -> str:
    """Gera conteúdo SRT (limpo ou acessível CC/LSE)."""
    clipes = selecionar_clipes_legenda(
        sequence_or_cuts, somente_legendas=somente_legendas, incluir_cc=incluir_cc, fps=fps
    )
    entries = []
    idx = 1
    for clip in clipes:
        linhas = _linhas_clipe(clip, incluir_cc=incluir_cc, max_cpl=max_cpl, regras_estilo=regras_estilo)
        if not linhas:
            continue
        start_s, end_s = _janela_clipe(clip)
        texto = "\n".join(linhas)
        entries.append(f"{idx}\n{_format_srt_time(start_s)} --> {_format_srt_time(end_s)}\n{texto}\n")
        idx += 1
    return "\n".join(entries)


def _norm_palavra(t: Any) -> str:
    """Forma de comparação: minúsculas, sem acento e sem pontuação (espelho de _normPalavra)."""
    s = unicodedata.normalize("NFD", str(t or ""))
    s = "".join(ch for ch in s if not ("\u0300" <= ch <= "\u036f")).lower()
    return re.sub(r"[^0-9a-z]", "", s)


def _distribuir_por_caracteres(tokens: List[str], ini: float, fim: float) -> List[Dict[str, Any]]:
    pesos = [max(1, len(t)) for t in tokens]
    soma = float(sum(pesos)) or 1.0
    span = max(0.0, fim - ini)
    acc = ini
    saida: List[Dict[str, Any]] = []
    for tok, peso in zip(tokens, pesos):
        d = peso / soma * span
        saida.append({"t": tok, "i": acc, "f": acc + d})
        acc += d
    return saida


_FOLGA_INSERCAO_S = 0.12


def palavras_karaoke_efetivas(clip: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Palavras do karaokê com o TEXTO ATUAL do clipe (espelho exato de
    `palavrasKaraokeEfetivas`/`_temposPalavrasParaTexto` em tituloRender.js).

    Alinha o texto editado às palavras da transcrição pela maior subsequência
    comum (LCS) das formas normalizadas:
    - palavra mantida: tempo original dela (o karaokê segue o ritmo da fala);
    - trecho trocado ("Virgínia" -> "Virshna"): reparte a janela das originais trocadas;
    - palavra apagada: some sem empurrar as outras;
    - palavra inserida: ocupa o silêncio entre as vizinhas ou divide o tempo da vizinha.
    """
    leg = clip.get("legenda") if isinstance(clip.get("legenda"), dict) else {}
    orig_raw = leg.get("palavras") if isinstance(leg.get("palavras"), list) else []
    if not orig_raw:
        return []
    tokens = [t for t in str(clip.get("text") or "").split() if t]
    if not tokens:
        return []
    try:
        dur_s = max(0.1, float(clip.get("out") or 1) - float(clip.get("in") or 0))
    except (TypeError, ValueError):
        dur_s = 1.0

    def _num(v: Any, padrao: float) -> float:
        try:
            return float(v) if v is not None else padrao
        except (TypeError, ValueError):
            return padrao

    orig = []
    for p in orig_raw:
        p = p if isinstance(p, dict) else {}
        i = _num(p.get("i"), 0.0)
        orig.append({"i": i, "f": _num(p.get("f"), i)})
    a = [_norm_palavra((p or {}).get("t") if isinstance(p, dict) else "") for p in orig_raw]
    b = [_norm_palavra(t) for t in tokens]
    n, m = len(a), len(b)
    dp = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n - 1, -1, -1):
        for j in range(m - 1, -1, -1):
            if a[i] and a[i] == b[j]:
                dp[i][j] = dp[i + 1][j + 1] + 1
            else:
                dp[i][j] = max(dp[i + 1][j], dp[i][j + 1])

    # Texto reescrito (menos da metade das palavras reconhecida): coincidências soltas
    # ("é" x "E") distorceriam a linha; reparte a janela da fala inteira por caracteres.
    if 2 * dp[0][0] < m:
        return _distribuir_por_caracteres(tokens, orig[0]["i"], max(orig[0]["i"], orig[-1]["f"]))

    blocos: List[Dict[str, Any]] = []
    i = j = oi = tj = 0

    def fechar_lacuna(ate_i: int, ate_j: int) -> None:
        if ate_i > oi or ate_j > tj:
            blocos.append({"eq": False, "o0": oi, "o1": ate_i, "t0": tj, "t1": ate_j})

    while i < n and j < m:
        if a[i] and a[i] == b[j]:
            fechar_lacuna(i, j)
            blocos.append({"eq": True, "o0": i, "o1": i + 1, "t0": j, "t1": j + 1})
            i += 1
            j += 1
            oi, tj = i, j
        elif dp[i + 1][j] >= dp[i][j + 1]:
            i += 1
        else:
            j += 1
    fechar_lacuna(n, m)

    saida: List[Dict[str, Any]] = []
    tempo_cedido: Optional[Dict[str, Any]] = None
    for k, bl in enumerate(blocos):
        toks = tokens[bl["t0"]:bl["t1"]]
        if not toks:
            continue
        if bl["eq"]:
            o = orig[bl["o0"]]
            saida.append(tempo_cedido or {"t": toks[0], "i": o["i"], "f": o["f"]})
            tempo_cedido = None
            continue
        if bl["o1"] > bl["o0"]:
            saida.extend(_distribuir_por_caracteres(toks, orig[bl["o0"]]["i"], orig[bl["o1"] - 1]["f"]))
            continue
        ant = blocos[k - 1] if k > 0 else None
        prox = blocos[k + 1] if k + 1 < len(blocos) else None
        gap_ini = orig[ant["o0"]]["f"] if ant else 0.0
        gap_fim = orig[prox["o0"]]["i"] if prox else max(gap_ini, dur_s)
        if gap_fim - gap_ini >= _FOLGA_INSERCAO_S * len(toks) or (not ant and not prox):
            saida.extend(_distribuir_por_caracteres(toks, gap_ini, gap_fim))
        elif ant:
            prev = saida.pop()
            saida.extend(_distribuir_por_caracteres([prev["t"], *toks], prev["i"], gap_fim))
        else:
            dist = _distribuir_por_caracteres([*toks, tokens[prox["t0"]]], gap_ini, orig[prox["o0"]]["f"])
            saida.extend(dist[: len(toks)])
            tempo_cedido = dist[-1]
    return saida


def generate_vtt(
    sequence_or_cuts: Any,
    fps: float = 24.0,
    *,
    somente_legendas: bool = True,
    incluir_cc: bool = False,
    por_palavra: bool = False,
    max_cpl: int = 42,
    regras_estilo: Optional[Sequence[Dict[str, Any]]] = None,
) -> str:
    """Gera conteúdo WebVTT com escapes seguros e opção `por_palavra` para karaokê."""
    clipes = selecionar_clipes_legenda(
        sequence_or_cuts, somente_legendas=somente_legendas, incluir_cc=incluir_cc, fps=fps
    )
    vtt_lines = ["WEBVTT\n"]
    idx = 1
    for clip in clipes:
        linhas = _linhas_clipe(clip, incluir_cc=incluir_cc, max_cpl=max_cpl, regras_estilo=regras_estilo)
        if not linhas:
            continue
        start_s, end_s = _janela_clipe(clip)
        leg = clip.get("legenda") if isinstance(clip.get("legenda"), dict) else {}
        palavras = palavras_karaoke_efetivas(clip) if (por_palavra and leg.get("modo") == "dinamica") else None

        if isinstance(palavras, list) and palavras:
            tag_prefixo, linhas_pal = _agrupar_palavras_em_linhas(
                clip, palavras, incluir_cc=incluir_cc, max_cpl=max_cpl, regras_estilo=regras_estilo
            )
            linhas_vtt: List[str] = []
            p_idx = 0
            for idx_ln, lp in enumerate(linhas_pal):
                partes: List[str] = []
                if idx_ln == 0 and tag_prefixo:
                    partes.append(_escape_vtt_text(tag_prefixo))
                for p in lp:
                    t_rel = float(p.get("i", 0.0) or 0.0)
                    w_txt = _escape_vtt_text(p.get("t", ""))
                    if p_idx == 0:
                        partes.append(w_txt)
                    else:
                        partes.append(f"<{_format_vtt_time(start_s + t_rel)}>{w_txt}")
                    p_idx += 1
                if partes:
                    linhas_vtt.append(" ".join(partes))
            sub_text = str(clip.get("subtext") or "").strip()
            if sub_text:
                linhas_vtt.extend(
                    _escape_vtt_text(_estilizar_linha(ln.strip(), regras_estilo))
                    for ln in sub_text.splitlines()
                    if ln.strip()
                )
            texto = "\n".join(linhas_vtt)
        else:
            texto = "\n".join(_escape_vtt_text(ln) for ln in linhas)

        vtt_lines.append(f"{idx}\n{_format_vtt_time(start_s)} --> {_format_vtt_time(end_s)}\n{texto}\n")
        idx += 1
    return "\n".join(vtt_lines)


def generate_ass(
    sequence_or_cuts: Any,
    fps: float = 24.0,
    video_w: int = 1920,
    video_h: int = 1080,
    *,
    somente_legendas: bool = True,
    incluir_cc: bool = False,
    max_cpl: int = 42,
    regras_estilo: Optional[Sequence[Dict[str, Any]]] = None,
) -> str:
    """Gera arquivo ASS sem fade automático, com estilos por preset, Alignment 2/8 e tags `{\\k<cs>}`."""
    _, _, w, h, _ = _extrair_clipes_e_meta(sequence_or_cuts, fps, video_w, video_h)
    clipes = selecionar_clipes_legenda(
        sequence_or_cuts, somente_legendas=somente_legendas, incluir_cc=incluir_cc, fps=fps
    )

    margin_v = max(20, int(round(h * 0.08)))
    styles = {
        "LegendaBase": f"Style: LegendaBase,Inter,44,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,1,2,40,40,{margin_v},1",
        "LegendaTopo": f"Style: LegendaTopo,Inter,44,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,1,8,40,40,{margin_v},1",
        "LegendaDinamica": f"Style: LegendaDinamica,Montserrat,72,&H0015CCFA,&H00FFFFFF,&H00000000,&H80000000,1,0,0,0,100,100,0,0,1,4,1,2,40,40,{margin_v},1",
        "Default": f"Style: Default,Outfit,48,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,2,2,40,40,{margin_v},1",
        "LowerThird": "Style: LowerThird,Cinzel,40,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,1,0,0,0,100,100,1,0,1,1,2,1,120,40,90,1",
        "Chapter": "Style: Chapter,Playfair Display,56,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,1,0,0,0,100,100,2,0,1,1,3,5,40,40,40,1",
        "Quote": "Style: Quote,Cormorant Garamond,46,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,1,0,0,100,100,1,0,1,1,2,5,80,80,40,1",
    }
    variantes_estilo: Dict[Tuple[str, str, int, str, str, int], str] = {
        ("classica", "Inter", 44, "&H00FFFFFF", "&H00FFFFFF", 2): "LegendaBase",
        ("classica", "Inter", 44, "&H00FFFFFF", "&H00FFFFFF", 8): "LegendaTopo",
    }
    contadores_base: Dict[str, int] = {}

    def _registrar_estilo_variante(
        modo_cat: str,
        base_name: str,
        font_name: str,
        font_size: int,
        prim: str,
        sec: str,
        alignment: int,
        bold: int,
        outline: int,
    ) -> str:
        chave = (modo_cat, font_name, font_size, prim, sec, alignment)
        existente = variantes_estilo.get(chave)
        if existente is not None:
            return existente
        n = contadores_base.get(base_name, 0) + 1
        contadores_base[base_name] = n
        if n == 1 and base_name not in ("LegendaBase", "LegendaTopo"):
            nome = base_name
        else:
            suf = n if base_name not in ("LegendaBase", "LegendaTopo") else n + 1
            nome = f"{base_name}_{suf}"
            while nome in styles:
                suf += 1
                nome = f"{base_name}_{suf}"
        styles[nome] = (
            f"Style: {nome},{font_name},{font_size},{prim},{sec},&H00000000,&H80000000,"
            f"{bold},0,0,0,100,100,0,0,1,{outline},1,{alignment},40,40,{margin_v},1"
        )
        variantes_estilo[chave] = nome
        return nome

    events: List[str] = []
    for clip in clipes:
        linhas = _linhas_clipe(clip, incluir_cc=incluir_cc, max_cpl=max_cpl, regras_estilo=regras_estilo)
        if not linhas:
            continue
        start_s, end_s = _janela_clipe(clip)
        dur_cs = max(1, int(round((end_s - start_s) * 100)))
        leg = clip.get("legenda") if isinstance(clip.get("legenda"), dict) else {}
        categoria = clip.get("textCategory", "subtitle")

        if leg:
            alignment = 8 if leg.get("posicao") == "topo" else 2
            if leg.get("modo") == "dinamica":
                cores = leg.get("cores") or {}
                prim = _color_hex_to_ass(cores.get("ativa", "#facc15"), "&H0015CCFA")
                sec = _color_hex_to_ass(cores.get("apagada", "#ffffff"), "&H00FFFFFF")
                font_name = _sanear_fonte_ass(clip.get("fontFamily"), "Montserrat")
                font_size = max(1, int(round(float(clip.get("fontSize") or 72))))
                base_name = "LegendaDinamicaTopo" if alignment == 8 else "LegendaDinamica"
                style_name = _registrar_estilo_variante(
                    "dinamica", base_name, font_name, font_size, prim, sec, alignment, bold=1, outline=4
                )
            else:
                font_name = _sanear_fonte_ass(clip.get("fontFamily"), "Inter")
                font_size = max(1, int(round(float(clip.get("fontSize") or 44))))
                prim = _color_hex_to_ass(clip.get("color", "#ffffff"), "&H00FFFFFF")
                base_name = "LegendaTopo" if alignment == 8 else "LegendaBase"
                style_name = _registrar_estilo_variante(
                    "classica", base_name, font_name, font_size, prim, prim, alignment, bold=0, outline=3
                )
        elif categoria == "lower_third":
            style_name = "LowerThird"
        elif categoria == "chapter":
            style_name = "Chapter"
        elif categoria == "quote":
            style_name = "Quote"
        else:
            style_name = "Default"

        palavras = palavras_karaoke_efetivas(clip) if leg.get("modo") == "dinamica" else None
        if isinstance(palavras, list) and palavras:
            # Soma dos \k garante exatamente dur_cs (±1 cs).
            ks: List[int] = []
            for idx_p, p in enumerate(palavras):
                ini_p = float(p.get("i", 0.0) or 0.0)
                if idx_p + 1 < len(palavras):
                    fim_p = float(palavras[idx_p + 1].get("i", ini_p) or ini_p)
                else:
                    fim_p = max(ini_p, end_s - start_s)
                k_val = max(1, int(round((fim_p - ini_p) * 100)))
                ks.append(k_val)
            diff_cs = dur_cs - sum(ks)
            if ks:
                ks[-1] = max(1, ks[-1] + diff_cs)
            tag_prefixo, linhas_pal = _agrupar_palavras_em_linhas(
                clip, palavras, incluir_cc=incluir_cc, max_cpl=max_cpl, regras_estilo=regras_estilo
            )
            linhas_ass: List[str] = []
            k_idx = 0
            for idx_ln, lp in enumerate(linhas_pal):
                partes: List[str] = []
                if idx_ln == 0 and tag_prefixo:
                    partes.append(_escape_ass_text(tag_prefixo))
                for p in lp:
                    partes.append(f"{{\\k{ks[k_idx]}}}{_escape_ass_text(p.get('t', ''))}")
                    k_idx += 1
                if partes:
                    linhas_ass.append(" ".join(partes))
            sub_text = str(clip.get("subtext") or "").strip()
            if sub_text:
                linhas_ass.extend(
                    _escape_ass_text(_estilizar_linha(ln.strip(), regras_estilo))
                    for ln in sub_text.splitlines()
                    if ln.strip()
                )
            line_content = "\\N".join(linhas_ass)
        else:
            line_content = "\\N".join(_escape_ass_text(ln) for ln in linhas)

        pos_prefix = ""
        if leg and leg.get("posicao") == "dir":
            pos_prefix = f"{{\\pos({int(round(w * 0.42))},{h - margin_v})}}"
        elif leg and leg.get("posicao") == "esq":
            pos_prefix = f"{{\\pos({int(round(w * 0.58))},{h - margin_v})}}"

        events.append(
            f"Dialogue: 0,{_format_ass_time(start_s)},{_format_ass_time(end_s)},{style_name},,0,0,0,,{pos_prefix}{line_content}"
        )

    header = (
        "[Script Info]\n"
        "Title: CapIAu Talho Subtitles\n"
        "ScriptType: v4.00+\n"
        "WrapStyle: 0\n"
        "ScaledBorderAndShadow: yes\n"
        "YCbCr Matrix: TV.709\n"
        f"PlayResX: {w}\n"
        f"PlayResY: {h}\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        + "\n".join(styles.values())
        + "\n\n[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )
    return header + "\n".join(events) + "\n"


def generate_srv3(
    sequence_or_cuts: Any,
    fps: float = 24.0,
    *,
    somente_legendas: bool = True,
    incluir_cc: bool = False,
    cor: str = "#FFFFFF",
    opacidade_tarja: int = 150,
    max_cpl: int = 42,
    regras_estilo: Optional[Sequence[Dict[str, Any]]] = None,
) -> str:
    """Gera timedtext format 3 (.srv3) para YouTube com desvio de Libras e GCs."""
    clipes = selecionar_clipes_legenda(
        sequence_or_cuts, somente_legendas=somente_legendas, incluir_cc=incluir_cc, fps=fps
    )
    wps = {
        "dir": (7, 42, 90),
        "esq": (7, 58, 90),
        "centro": (7, 50, 90),
        "topo": (1, 50, 8),
    }
    ids = {k: i for i, k in enumerate(wps)}
    head = [
        f'<pen id="1" fc="{escape(cor)}" fo="254" bc="#000000" bo="{int(opacidade_tarja)}" et="3" ec="#000000"/>'
    ]
    head += [f'<wp id="{ids[k]}" ap="{a}" ah="{h}" av="{v}"/>' for k, (a, h, v) in wps.items()]
    head += ['<ws id="1" ju="2"/>']

    body = []
    for clip in clipes:
        linhas = _linhas_clipe(clip, incluir_cc=incluir_cc, max_cpl=max_cpl, regras_estilo=regras_estilo)
        if not linhas:
            continue
        start_s, end_s = _janela_clipe(clip)
        leg = clip.get("legenda") if isinstance(clip.get("legenda"), dict) else {}
        pos = str(leg.get("posicao") or "centro")
        if pos not in ids:
            pos = "centro"
        body.append(
            f'<p t="{int(round(start_s * 1000))}" d="{max(1, int(round((end_s - start_s) * 1000)))}" '
            f'wp="{ids[pos]}" ws="1" p="1">{escape(chr(10).join(linhas))}</p>'
        )

    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<timedtext format="3">\n<head>\n'
        + "\n".join(head)
        + "\n</head>\n<body>\n"
        + "\n".join(body)
        + "\n</body>\n</timedtext>\n"
    )


def _blocos_dcp_em_quadros(
    sequence_or_cuts: Any,
    fps_origem: float,
    *,
    somente_legendas: bool = True,
    incluir_cc: bool = False,
    max_cpl: int = 42,
    regras_estilo: Optional[Sequence[Dict[str, Any]]] = None,
) -> List[Tuple[int, int, List[str]]]:
    clipes = selecionar_clipes_legenda(
        sequence_or_cuts, somente_legendas=somente_legendas, incluir_cc=incluir_cc, fps=fps_origem
    )
    blocos: List[Tuple[int, int, List[str]]] = []
    for clip in clipes:
        linhas = _linhas_clipe(clip, incluir_cc=incluir_cc, max_cpl=max_cpl, regras_estilo=regras_estilo)
        if not linhas:
            continue
        start_s, end_s = _janela_clipe(clip)
        q_ini = max(0, int(round(start_s * fps_origem)))
        q_fim = max(q_ini + 1, int(round(end_s * fps_origem)))
        blocos.append((q_ini, q_fim, linhas))
    return blocos


def _dcp_tc(n_quadros: int, fps_destino: int, sub: int) -> str:
    s, f = divmod(max(0, int(n_quadros)), fps_destino)
    h, r = divmod(s, 3600)
    m, s = divmod(r, 60)
    if sub == fps_destino:
        return f"{h:02d}:{m:02d}:{s:02d}:{f:02d}"
    return f"{h:02d}:{m:02d}:{s:02d}:{int(round(f * sub / fps_destino)):03d}"


def _dcp_textos_xml(linhas: Sequence[str], interop: bool) -> str:
    out = []
    for i, ln in enumerate(reversed(linhas)):
        pos = f"{8 + i * 6.5:g}"
        attr = (
            f'VAlign="bottom" VPosition="{pos}"'
            if interop
            else f'Valign="bottom" Vposition="{pos}" Halign="center"'
        )
        out.append(f"        <Text {attr}>{escape(ln)}</Text>")
    return "\n".join(reversed(out))


def generate_dcp_srt(
    sequence_or_cuts: Any,
    fps_origem: float = 24.0,
    fps_destino: int = 24,
    *,
    somente_legendas: bool = True,
    incluir_cc: bool = False,
    max_cpl: int = 42,
    regras_estilo: Optional[Sequence[Dict[str, Any]]] = None,
) -> str:
    """SRT retemporizado quadro a quadro para cinema/DCP (ex.: 23,976 -> 24 fps)."""
    _, fps_seq, _, _, _ = _extrair_clipes_e_meta(sequence_or_cuts, fps_fallback=fps_origem)
    fps_d = max(1, int(fps_destino))
    blocos = _blocos_dcp_em_quadros(
        sequence_or_cuts,
        fps_seq,
        somente_legendas=somente_legendas,
        incluir_cc=incluir_cc,
        max_cpl=max_cpl,
        regras_estilo=regras_estilo,
    )
    return "\n".join(
        f"{i}\n{_format_srt_time(a / fps_d)} --> {_format_srt_time(z / fps_d)}\n" + "\n".join(t) + "\n"
        for i, (a, z, t) in enumerate(blocos, 1)
    )


def generate_smpte_xml(
    sequence_or_cuts: Any,
    titulo: str = "CapIAu Talho",
    idioma: str = "pt-BR",
    fps_origem: float = 24.0,
    fps_destino: int = 24,
    *,
    somente_legendas: bool = True,
    incluir_cc: bool = False,
    max_cpl: int = 42,
    regras_estilo: Optional[Sequence[Dict[str, Any]]] = None,
) -> str:
    """Gera XML SMPTE ST 428-7 para DCP-o-matic."""
    _, fps_seq, _, _, _ = _extrair_clipes_e_meta(sequence_or_cuts, fps_fallback=fps_origem)
    fps_d = max(1, int(fps_destino))
    blocos = _blocos_dcp_em_quadros(
        sequence_or_cuts,
        fps_seq,
        somente_legendas=somente_legendas,
        incluir_cc=incluir_cc,
        max_cpl=max_cpl,
        regras_estilo=regras_estilo,
    )
    subs = "\n".join(
        f'      <Subtitle SpotNumber="{i}" TimeIn="{_dcp_tc(a, fps_d, fps_d)}" TimeOut="{_dcp_tc(z, fps_d, fps_d)}" '
        f'FadeUpTime="00:00:00:00" FadeDownTime="00:00:00:00">\n{_dcp_textos_xml(t, False)}\n      </Subtitle>'
        for i, (a, z, t) in enumerate(blocos, 1)
    )
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<SubtitleReel xmlns="http://www.smpte-ra.org/schemas/428-7/2010/DCST" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <Id>urn:uuid:{uuid.uuid4()}</Id>
  <ContentTitleText>{escape(titulo)}</ContentTitleText>
  <AnnotationText>{escape(titulo)}</AnnotationText>
  <IssueDate>{datetime.datetime.now().replace(microsecond=0).isoformat()}</IssueDate>
  <ReelNumber>1</ReelNumber>
  <Language>{escape(idioma)}</Language>
  <EditRate>{fps_d} 1</EditRate>
  <TimeCodeRate>{fps_d}</TimeCodeRate>
  <StartTime>00:00:00:00</StartTime>
  <LoadFont ID="Font1">urn:uuid:{uuid.uuid4()}</LoadFont>
  <SubtitleList>
    <Font ID="Font1" Size="42" Weight="normal" Color="FFFFFFFF" Effect="border" EffectColor="FF000000">
{subs}
    </Font>
  </SubtitleList>
</SubtitleReel>
"""


def generate_interop_xml(
    sequence_or_cuts: Any,
    titulo: str = "CapIAu Talho",
    idioma: str = "pt-BR",
    fps_origem: float = 24.0,
    fps_destino: int = 24,
    *,
    somente_legendas: bool = True,
    incluir_cc: bool = False,
    max_cpl: int = 42,
    regras_estilo: Optional[Sequence[Dict[str, Any]]] = None,
) -> str:
    """Gera XML CineCanvas (DCP Interop, ticks de 4 ms / 250 por segundo)."""
    _, fps_seq, _, _, _ = _extrair_clipes_e_meta(sequence_or_cuts, fps_fallback=fps_origem)
    fps_d = max(1, int(fps_destino))
    blocos = _blocos_dcp_em_quadros(
        sequence_or_cuts,
        fps_seq,
        somente_legendas=somente_legendas,
        incluir_cc=incluir_cc,
        max_cpl=max_cpl,
        regras_estilo=regras_estilo,
    )
    subs = "\n".join(
        f'      <Subtitle SpotNumber="{i}" TimeIn="{_dcp_tc(a, fps_d, 250)}" TimeOut="{_dcp_tc(z, fps_d, 250)}" '
        f'FadeUpTime="0" FadeDownTime="0">\n{_dcp_textos_xml(t, True)}\n      </Subtitle>'
        for i, (a, z, t) in enumerate(blocos, 1)
    )
    lang_nome = IDIOMAS_INTEROP.get(str(idioma)[:2].lower(), idioma)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<DCSubtitle Version="1.0">
  <SubtitleID>{uuid.uuid4()}</SubtitleID>
  <MovieTitle>{escape(titulo)}</MovieTitle>
  <ReelNumber>1</ReelNumber>
  <Language>{escape(lang_nome)}</Language>
  <LoadFont Id="Font1" URI="font.ttf"/>
  <Font Id="Font1" Size="42" Weight="normal" Color="FFFFFFFF" Effect="border" EffectColor="FF000000">
{subs}
  </Font>
</DCSubtitle>
"""


def generate_revisao_md(
    sequence_or_cuts: Any,
    titulo: str = "Timeline",
    *,
    regras_estilo: Optional[Sequence[Dict[str, Any]]] = None,
) -> str:
    """Gera REVISAO.md listando somente legendas ainda não marcadas como `revisado`."""
    clipes = selecionar_clipes_legenda(sequence_or_cuts, somente_legendas=True, incluir_cc=True)
    grupos: Dict[str, List[str]] = {"ESCUTAR": [], "CONFIRMAR": [], "AJUSTE": []}
    for clip in clipes:
        leg = clip.get("legenda") if isinstance(clip.get("legenda"), dict) else {}
        rev = leg.get("revisao") if isinstance(leg.get("revisao"), dict) else {}
        if rev.get("status") == "revisado":
            continue
        nota = str(rev.get("nota") or "").strip()
        tag = str(rev.get("tag") or "").upper().strip()
        if not nota and not tag:
            continue
        start_s, _ = _janela_clipe(clip)
        texto_raw = str(clip.get("text", ""))
        texto_estilizado = "\n".join(
            _estilizar_linha(ln, regras_estilo) for ln in texto_raw.splitlines()
        )
        texto = _escape_md_cell(texto_estilizado)
        nota_cell = _escape_md_cell(nota or tag)
        linha = f"| {_format_mmss(start_s)} | {texto} | {nota_cell} |"
        if tag == "ESCUTAR" or "ESCUTAR" in nota.upper():
            grupos["ESCUTAR"].append(linha)
        elif tag == "CONFIRMAR" or "CONFIRMAR" in nota.upper():
            grupos["CONFIRMAR"].append(linha)
        else:
            grupos["AJUSTE"].append(linha)

    header = "| Tempo | Legenda | Nota |\n|---|---|---|\n"
    secoes = [
        (nome, chave)
        for nome, chave in (
            ("Ouvir e confirmar o texto", "ESCUTAR"),
            ("Confirmar sons, falantes e sincronia", "CONFIRMAR"),
            ("Ajustes e avisos técnicos", "AJUSTE"),
        )
        if grupos[chave]
    ]
    if not secoes:
        return f"# {titulo} — revisão das legendas\n\nNenhuma pendência: todas as legendas foram revisadas.\n"
    corpo = "\n".join(
        f"## {i}. {nome} ({len(grupos[chave])})\n\n{header}" + "\n".join(grupos[chave]) + "\n"
        for i, (nome, chave) in enumerate(secoes, 1)
    )
    return f"# {titulo} — revisão das legendas\n\nTempos na timeline. Toda correção vale para todos os formatos exportados.\n\n{corpo}"


IDIOMA_RE = re.compile(r"^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$")
FPS_DCP_VALIDOS = (24, 25, 30, 48, 50, 60)


def validar_idioma(idioma: Any) -> str:
    """Código de idioma BCP-47 simples ("pt-BR", "en", "spa"). Ele entra no NOME do
    arquivo exportado: sem esta checagem, `x/../../evil` gravaria fora da pasta."""
    txt = str(idioma or "").strip()
    if not IDIOMA_RE.match(txt):
        raise ValueError(f"Idioma inválido: {idioma!r} (use algo como pt-BR, en ou es).")
    return txt


def fps_dcp_para_sequencia(fps_seq: float) -> int:
    """Cadência DCP mais próxima da sequência (23,976 -> 24; 29,97 -> 30)."""
    try:
        alvo = float(fps_seq or 24.0)
    except (TypeError, ValueError):
        alvo = 24.0
    return min(FPS_DCP_VALIDOS, key=lambda f: (abs(f - alvo), f))


def exportar_formato_legenda(
    sequence: Dict[str, Any],
    export_format: str,
    *,
    titulo: str = "timeline",
    somente_legendas: bool = True,
    incluir_cc: bool = False,
    por_palavra: bool = False,
    fps_destino: Optional[int] = None,
    idioma: str = "pt-BR",
    regras_estilo: Optional[Sequence[Dict[str, Any]]] = None,
) -> Tuple[str, str, str]:
    """Despachante único. Devolve `(conteudo, sufixo_arquivo, media_type)`.

    `fps_destino` ausente = cadência DCP mais próxima da sequência (não 24 fixo: numa
    sequência de 30 fps o tempo do XML escorregaria 25%)."""
    fmt = str(export_format or "").lower().strip()
    idioma = validar_idioma(idioma)
    fps_seq = float(sequence.get("fps") or 24.0)
    fps_destino = int(fps_destino) if fps_destino else fps_dcp_para_sequencia(fps_seq)
    w = int(sequence.get("width") or 1920)
    h = int(sequence.get("height") or 1080)
    cc_sfx = "_CC" if incluir_cc else ""

    if fmt == "srt":
        return (
            generate_srt(
                sequence,
                fps_seq,
                somente_legendas=somente_legendas,
                incluir_cc=incluir_cc,
                regras_estilo=regras_estilo,
            ),
            f"_{idioma}{cc_sfx}.srt",
            "text/plain; charset=utf-8",
        )
    if fmt == "vtt":
        return (
            generate_vtt(
                sequence,
                fps_seq,
                somente_legendas=somente_legendas,
                incluir_cc=incluir_cc,
                por_palavra=por_palavra,
                regras_estilo=regras_estilo,
            ),
            f"_{idioma}{cc_sfx}.vtt",
            "text/vtt; charset=utf-8",
        )
    if fmt == "ass":
        return (
            generate_ass(
                sequence,
                fps_seq,
                w,
                h,
                somente_legendas=somente_legendas,
                incluir_cc=incluir_cc,
                regras_estilo=regras_estilo,
            ),
            f"_{idioma}{cc_sfx}.ass",
            "text/plain; charset=utf-8",
        )
    if fmt == "srv3":
        return (
            generate_srv3(
                sequence,
                fps_seq,
                somente_legendas=somente_legendas,
                incluir_cc=incluir_cc,
                regras_estilo=regras_estilo,
            ),
            f"_{idioma}{cc_sfx}.srv3",
            "application/xml; charset=utf-8",
        )
    if fmt == "dcp_srt":
        return (
            generate_dcp_srt(
                sequence,
                fps_seq,
                fps_destino=fps_destino,
                somente_legendas=somente_legendas,
                incluir_cc=incluir_cc,
                regras_estilo=regras_estilo,
            ),
            f"_{idioma}{cc_sfx}_DCP{int(fps_destino)}.srt",
            "text/plain; charset=utf-8",
        )
    if fmt == "smpte_xml":
        return (
            generate_smpte_xml(
                sequence,
                titulo=titulo,
                idioma=idioma,
                fps_origem=fps_seq,
                fps_destino=fps_destino,
                somente_legendas=somente_legendas,
                incluir_cc=incluir_cc,
                regras_estilo=regras_estilo,
            ),
            f"_{idioma}{cc_sfx}_SMPTE.xml",
            "application/xml; charset=utf-8",
        )
    if fmt == "interop_xml":
        return (
            generate_interop_xml(
                sequence,
                titulo=titulo,
                idioma=idioma,
                fps_origem=fps_seq,
                fps_destino=fps_destino,
                somente_legendas=somente_legendas,
                incluir_cc=incluir_cc,
                regras_estilo=regras_estilo,
            ),
            f"_{idioma}{cc_sfx}_Interop.xml",
            "application/xml; charset=utf-8",
        )
    if fmt == "revisao_md":
        return (
            generate_revisao_md(sequence, titulo=titulo, regras_estilo=regras_estilo),
            "_REVISAO.md",
            "text/markdown; charset=utf-8",
        )
    raise ValueError(f"Formato de legenda inválido: {export_format}")
