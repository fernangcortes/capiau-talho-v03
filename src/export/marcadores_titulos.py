"""Marcadores e títulos dos outros editores, no formato do contrato de `ir_timeline`.

Aqui ficam as regras de cada editor (cores, tipografia, posição); quem percorre os
arquivos são os leitores `otio_import` e `fcpxml_import`.

Posição: no Talho, `posX`/`posY` são a porcentagem do quadro entre o centro dele e o
CENTRO da caixa do texto, e `fontSize` está em pixels do quadro (ver `tituloRender.js`).
Os outros editores ancoram o texto na linha de base, à esquerda ou no meio; a diferença
é compensada com uma largura estimada, porque a fonte pode nem existir neste computador.
"""
import base64
import json
import re
from typing import Any, Dict, Iterable, List, Optional, Tuple

from src.export.ir_timeline import COR_MARCADOR, marcador, titulo

Quadro = Tuple[int, int]
Texto = Tuple[str, str, Dict[str, Any]]  # texto, subtexto, estilo de `titulo()`

# ── Marcadores ───────────────────────────────────────────────────────────────

# As sete primeiras são as do seletor de cor de marcador do Talho; as demais, o tom mais próximo
# das cores do OTIO e do Resolve.
CORES_MARCADOR = {
    "CYAN": "#06b6d4", "YELLOW": "#eab308", "RED": "#ef4444", "GREEN": "#22c55e",
    "PURPLE": "#a855f7", "ORANGE": "#f97316", "PINK": "#ec4899",
    "BLUE": "#3b82f6", "MAGENTA": "#d946ef", "WHITE": "#f8fafc", "BLACK": "#27272a",
    "FUCHSIA": "#d946ef", "ROSE": "#fb7185", "LAVENDER": "#c4b5fd", "SKY": "#7dd3fc", "MINT": "#6ee7b7",
    "LEMON": "#fde047", "SAND": "#d6b88a", "COCOA": "#92613f", "CREAM": "#fef3c7",
}


def _limpo(texto: Any) -> str:
    """Texto com quebras de linha normais (o Premiere usa só \\r)."""
    return str(texto or "").replace("\r\n", "\n").replace("\r", "\n").strip()


def _cor_do_marcador(m: Dict[str, Any], fcp: Optional[Dict[str, Any]]) -> str:
    if fcp is not None:
        # O adaptador do Premiere pinta todos de vermelho; a cor de verdade vem em pproColor (ABGR).
        try:
            valor = int(fcp.get("pproColor"))
        except (TypeError, ValueError):
            return COR_MARCADOR
        return "#{:02x}{:02x}{:02x}".format(valor & 255, valor >> 8 & 255, valor >> 16 & 255)
    return CORES_MARCADOR.get(str(m.get("color") or "").strip().upper(), COR_MARCADOR)


def marcador_do_otio(m: Dict[str, Any], tempo_s: float) -> Dict[str, Any]:
    """Marker do OTIO, já com o tempo da timeline, no formato da IR."""
    meta = m.get("metadata") or {}
    do_talho = meta.get("capiau")
    if isinstance(do_talho, dict):  # cor exata e tarefa, que o OTIO não representa
        return marcador(tempo_s, _limpo(m.get("name")), _limpo(m.get("comment")), do_talho.get("color") or COR_MARCADOR,
                        do_talho.get("kind") == "todo", bool(do_talho.get("completed")))
    fcp = meta.get("fcp_xml") if isinstance(meta.get("fcp_xml"), dict) else None
    comentario = m.get("comment") or (fcp or {}).get("comment") or (meta.get("Resolve_OTIO") or {}).get("Note")
    return marcador(tempo_s, _limpo(m.get("name")), _limpo(comentario), _cor_do_marcador(m, fcp))


# As cores que o OTIO aceita num marcador.
_CORES_OTIO = ("PINK", "RED", "ORANGE", "YELLOW", "GREEN", "CYAN", "BLUE", "PURPLE", "MAGENTA", "BLACK", "WHITE")


def _rgb(cor: Any) -> Tuple[int, int, int]:
    achado = re.fullmatch(r"#?([0-9a-fA-F]{6})", str(cor or "").strip())
    n = int(achado[1] if achado else COR_MARCADOR[1:], 16)
    return n >> 16, n >> 8 & 255, n & 255


def marcadores_para_otio(ui_state_json: Any, clipes: List[Dict[str, Any]], fps: float) -> List[Dict[str, Any]]:
    """Marcadores salvos pelo editor, prontos para virar `Marker` do OTIO: quadro, nome, comentário, cor e metadados.

    O marcador preso a um clipe acompanha o clipe, como em `getMarkersSorted` (timelineState.js).
    """
    try:
        estado = json.loads(ui_state_json or "{}")
    except (TypeError, ValueError):
        return []
    inicios = {str(c.get("id")): _numero(c.get("timeline_start")) for c in clipes if c.get("id")}
    saida = []
    for m in (estado.get("markers") if isinstance(estado, dict) else None) or []:
        if not isinstance(m, dict):
            continue
        quadro = _numero(m.get("frame"))
        if m.get("clipId") and str(m["clipId"]) in inicios:
            quadro = round(inicios[str(m["clipId"])] * fps) + _numero(m.get("offsetFrame"))
        r, g, b = _rgb(m.get("color"))
        comentario = str(m.get("comment") or "")
        saida.append({
            "quadro": max(0, round(quadro)), "nome": str(m.get("label") or ""), "comentario": comentario,
            "cor": min(_CORES_OTIO, key=lambda n: sum((x - y) ** 2 for x, y in zip(_rgb(CORES_MARCADOR[n]), (r, g, b)))),
            "metadados": {
                "capiau": {"color": f"#{r:02x}{g:02x}{b:02x}", "kind": m.get("kind") or "standard",
                           "completed": bool(m.get("completed"))},
                # Só chegam ao .xml por aqui: o adaptador do Premiere grava nome e tempo, mais este bloco.
                "fcp_xml": {"comment": comentario, "pproColor": str(255 << 24 | b << 16 | g << 8 | r)},
            },
        })
    return sorted(saida, key=lambda m: m["quadro"])


def marcador_do_fcpxml(el: Any, tempo_s: float) -> Dict[str, Any]:
    """`marker` ou `chapter-marker` do Final Cut. O arquivo não traz cor: vale a que o editor mostra."""
    tarefa, concluida = el.get("completed") is not None, el.get("completed") == "1"
    cor = "GREEN" if concluida else "RED" if tarefa else "ORANGE" if el.tag == "chapter-marker" else "BLUE"
    return marcador(tempo_s, _limpo(el.get("value")), _limpo(el.get("note")), CORES_MARCADOR[cor], tarefa, concluida)


def sem_repetidos(marcadores: Iterable[Dict[str, Any]], fps: float) -> List[Dict[str, Any]]:
    """Tira o marcador que o arquivo repete no par vídeo + áudio (mesmo quadro e mesmo texto)."""
    vistos, saida = set(), []
    for m in sorted(marcadores, key=lambda m: m["tempo_s"]):
        chave = (round(m["tempo_s"] * (fps or 24.0)), m["label"], m["comment"])
        if chave not in vistos:
            vistos.add(chave)
            saida.append(m)
    return saida


# ── Tipografia ───────────────────────────────────────────────────────────────

_PESOS = (("extralight", "200"), ("ultralight", "200"), ("semibold", "600"), ("demibold", "600"), ("extrabold", "800"),
          ("ultrabold", "800"), ("thin", "100"), ("light", "300"), ("medium", "500"), ("demi", "600"), ("bold", "700"),
          ("heavy", "800"), ("black", "900"))


def _numero(valor: Any, padrao: float = 0.0) -> float:
    try:
        n = float(valor)
    except (TypeError, ValueError):
        return padrao
    return n if abs(n) < 1e6 else padrao  # descarta também nan e inf


def _peso_e_estilo(face: str) -> Dict[str, str]:
    face = re.sub(r"[\s_-]", "", face or "").lower()
    return {"fontWeight": next((p for nome, p in _PESOS if nome in face), "400"),
            "fontStyle": "italic" if "italic" in face or "oblique" in face else "normal"}


def _familia_postscript(nome: str) -> Dict[str, str]:
    """"MinionPro-BoldIt" → família "Minion Pro", peso 700. O Premiere só grava o nome PostScript."""
    familia, _, face = str(nome or "").partition("-")
    familia = re.sub(r"(PSMT|PS|MT)$", "", familia)
    familia = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", familia).strip()
    estilo = _peso_e_estilo(re.sub(r"It$", "Italic", face))
    return {**({"fontFamily": familia} if familia else {}), **estilo}


def _largura(linha: str, tamanho: float) -> float:
    """Largura aproximada da linha numa fonte sem serifa comum, em pixels."""
    def fator(c: str) -> float:
        if c in " ijlI.,:;'|!()[]":
            return 0.29
        return 0.85 if c in "mwMW@" else 0.65 if c.isupper() else 0.54
    return sum(map(fator, linha)) * tamanho


def _caixa(texto: str, tamanho: float) -> Tuple[float, float]:
    linhas = texto.split("\n")
    return max(_largura(x, tamanho) for x in linhas), len(linhas) * tamanho * 1.2


# ── Premiere e Final Cut 7 (.xml) ────────────────────────────────────────────

def _parametros(efeito: Any) -> List[Dict[str, Any]]:
    """`parameter` do metadado fcp_xml: um só vira dicionário, vários viram lista."""
    itens = efeito.get("parameter") if isinstance(efeito, dict) else None
    return [p for p in (itens if isinstance(itens, list) else [itens]) if isinstance(p, dict)]


def _source_text(valor: Any) -> Dict[str, Any]:
    """Conteúdo do "Source Text" do Premiere: base64 de um JSON em UTF-16. {} se for outro formato."""
    try:
        bruto = base64.b64decode(re.sub(r"\s", "", str(valor or "")))
        dados = json.JSONDecoder().raw_decode(bruto[bruto.index(b"{\x00"):].decode("utf-16-le", "ignore"))[0]
        return dados["mTextParam"]
    except (ValueError, KeyError, TypeError):
        return {}


def _texto_do_grafico(efeito: Dict[str, Any], quadro: Quadro) -> Optional[Texto]:
    """Uma camada de texto do Gráfico Essencial do Premiere (um clipe pode ter várias)."""
    params = _parametros((efeito.get("metadata") or {}).get("fcp_xml"))
    fonte = next((p for p in params if p.get("name") == "Source Text"), None)
    if fonte is None:
        return None  # forma ou imagem
    dados = _source_text(fonte.get("value"))
    folha = dados.get("mStyleSheet") if isinstance(dados.get("mStyleSheet"), dict) else {}
    texto = _limpo(folha["mText"] if "mText" in folha else efeito.get("name"))
    if not texto:
        return None

    def estilo_de(chave: str, padrao: Any = None) -> Any:  # o do primeiro caractere
        valores = (folha.get(chave) or {}).get("mParamValues") or []
        return valores[0][1] if valores else padrao

    def valor_de(*nomes: str) -> str:
        return next((str(p.get("value") or "") for p in params if p.get("name") in nomes), "")

    def simples(padrao: float, *nomes: str) -> float:
        partes = valor_de(*nomes).split(",")
        return _numero(partes[1], padrao) if len(partes) > 1 else padrao

    def ponto(nome: str, padrao: Tuple[float, float]) -> Tuple[float, float]:
        achado = re.search(r",(-?[\d.]+):(-?[\d.]+)", valor_de(nome))
        return (_numero(achado[1]), _numero(achado[2])) if achado else padrao

    largura, altura = quadro
    tamanho = _numero(estilo_de("mFontSize"), 0) or 60.0
    escala = simples(100.0, "Scale", "Vertical Scale") / 100.0 or 1.0
    alinhamento = {0: "left", 1: "right"}.get(dados.get("mAlignment"), "center")
    (x, y), (ax, ay) = ponto("Position", (0.5, 0.5)), ponto("Anchor Point", (0.0, 0.0))
    w, h = _caixa(texto, tamanho)
    caixa_w = _numero(dados.get("mWidth"))
    if caixa_w > 0:  # texto de parágrafo: a origem é o canto de cima da caixa
        cx = {"left": w / 2, "right": caixa_w - w / 2}.get(alinhamento, caixa_w / 2)
        cy = h / 2
    else:  # texto de ponto: a origem é a linha de base da primeira linha
        cx = {"left": w / 2, "right": -w / 2}.get(alinhamento, 0.0)
        cy = h / 2 - 0.9 * tamanho
    estilo = {
        "fontSize": round(tamanho, 1), "alignment": alinhamento, "scale": round(escala, 4),
        "posX": round((x - 0.5 + (cx / largura - ax) * escala) * 100, 2),
        "posY": round((y - 0.5 + (cy / altura - ay) * escala) * 100, 2),
        "rotation": round(simples(0.0, "Rotation"), 2), "opacity": round(simples(100.0, "Opacity") / 100.0, 3),
        **_familia_postscript(estilo_de("mFontName", "")),
    }
    if estilo_de("mFauxBold"):
        estilo["fontWeight"] = "700"
    if estilo_de("mFauxItalic"):
        estilo["fontStyle"] = "italic"
    cor = estilo_de("mFillColor")
    if isinstance(cor, int):
        estilo["color"] = f"#{cor & 0xFFFFFF:06x}"
    if dados.get("mBackFillVisible") is True:
        fundo = dados.get("mBackFillColor") if isinstance(dados.get("mBackFillColor"), int) else 0
        estilo["backgroundColor"] = (f"rgba({fundo >> 16 & 255}, {fundo >> 8 & 255}, {fundo & 255}, "
                                     f"{_numero(dados.get('mBackFillOpacity'), 100) / 100:g})")
        estilo["boxPadding"] = round(_numero(dados.get("mBackFillSize")), 1)
        estilo["boxBorderRadius"] = 0
    return texto, "", estilo


def _texto_do_gerador(meta: Any) -> Optional[Texto]:
    """Gerador de texto do Final Cut 7 (`str`, `fontname`, `fontsize`...), usado também por outros editores."""
    params = {str(p.get("parameterid") or "").lower(): p.get("value") for p in _parametros(meta)}
    textos = [_limpo(v) for k, v in sorted(params.items()) if re.fullmatch(r"(str|text)\d*", k) and isinstance(v, str)]
    textos = [t for t in textos if t]
    if not textos:
        return None
    estilo: Dict[str, Any] = {"posX": 0, "posY": 0, "fontWeight": "400"}
    if params.get("fontname"):
        estilo["fontFamily"] = str(params["fontname"])
    if _numero(params.get("fontsize")) > 0:
        estilo["fontSize"] = _numero(params["fontsize"])
    face = {"2": "bold", "3": "italic", "4": "bolditalic"}.get(str(params.get("fontstyle") or ""), "")
    estilo.update(_peso_e_estilo(face))
    estilo["alignment"] = {"1": "left", "3": "right"}.get(str(params.get("fontalign") or ""), "center")
    cor = params.get("fontcolor")
    if isinstance(cor, dict):
        estilo["color"] = "#" + "".join(f"{max(0, min(255, int(_numero(cor.get(c), 255)))):02x}" for c in ("red", "green", "blue"))
    origem = params.get("origin")
    if isinstance(origem, dict):
        estilo.update(posX=round(_numero(origem.get("horiz")) * 100, 2), posY=round(_numero(origem.get("vert")) * 100, 2))
    return textos[0], "\n".join(textos[1:]), estilo


def gerador_fcp7(clipe: Dict[str, Any]) -> Dict[str, Any]:
    """O inverso de `_texto_do_gerador`: texto do Talho como gerador "Text", para o .xml exportado."""
    r, g, b = _rgb(clipe.get("color") or "#ffffff")
    texto = "\n".join(t for t in (str(clipe.get("text") or ""), str(clipe.get("subtext") or "")) if t)
    parametros = {
        "str": texto, "fontname": str(clipe.get("fontFamily") or "Arial"), "fontsize": f"{_numero(clipe.get('fontSize'), 36):g}",
        "fontstyle": str(1 + (_numero(clipe.get("fontWeight"), 400) >= 600) + 2 * (clipe.get("fontStyle") == "italic")),
        "fontalign": {"left": "1", "right": "3"}.get(str(clipe.get("alignment")), "2"),
        "fontcolor": {"alpha": "255", "red": str(r), "green": str(g), "blue": str(b)},
        "origin": {"horiz": f"{_numero(clipe.get('posX')) / 100:g}", "vert": f"{_numero(clipe.get('posY')) / 100:g}"},
    }
    return {"effecttype": "generator", "mediatype": "video", "effectcategory": "Text",
            "parameter": [{"parameterid": k, "name": k, "value": v} for k, v in parametros.items()]}


# ── Gerador do OTIO → título ─────────────────────────────────────────────────

_RE_TITULO = re.compile(r"(?<![a-zà-ú])(text|texto|title|t[íi]tulo|lower.?third|scroll|caption|legenda|cr[ée]ditos|credits)s?(?![a-zà-ú])", re.I)


def titulos_do_gerador(clip: Dict[str, Any], referencia: Dict[str, Any], quadro: Quadro,
                       track: str, inicio: float, duracao: float) -> List[Dict[str, Any]]:
    """Clipes de texto que saem de um item sem mídia do OTIO; [] quando não é título.

    Sem o texto no arquivo (Text+ do Resolve, título antigo do Premiere) entra um título com o
    nome do clipe, DESLIGADO e com `conferir`: guarda o lugar e a duração sem pôr na imagem
    um texto que ninguém escreveu.
    """
    achados = [_texto_do_grafico(e, quadro) for e in clip.get("effects") or [] if isinstance(e, dict)]
    textos = [a for a in achados if a]
    if not textos:
        gerador = _texto_do_gerador((referencia.get("metadata") or {}).get("fcp_xml"))
        textos = [gerador] if gerador else []
    nome, tipo = str(clip.get("name") or "").strip(), str(referencia.get("generator_kind") or "")
    conferir = not textos
    if conferir:
        if not nome or "color" in tipo.lower() or not _RE_TITULO.search(f"{nome} {tipo}"):
            return []
        textos = [(nome, "", {"posX": 0, "posY": 0})]
    saida = []
    for texto, subtexto, estilo in textos:
        clipe = {**titulo(texto, track, inicio, duracao, subtexto, **estilo), "source_name": nome}
        if conferir:
            clipe["conferir"] = True
        if conferir or clip.get("enabled") is False:
            clipe["disabled"] = True
        saida.append(clipe)
    return saida


# ── Final Cut Pro (.fcpxml) ──────────────────────────────────────────────────

def _par(valor: Optional[str]) -> Optional[Tuple[float, float]]:
    partes = str(valor or "").split()
    return (_numero(partes[0]), _numero(partes[1])) if len(partes) == 2 else None


def texto_do_fcpxml(el: Any, modelo: str, quadro: Quadro) -> Optional[Texto]:
    """Texto e estilo de um `title` do Final Cut; None se ele não tem nada escrito.

    O 2º bloco `text` (cargo, no terço inferior) vira o subtexto. O modelo de título é desenhado
    em 1080 linhas e acompanha o tamanho do quadro; `adjust-transform` usa % da ALTURA, com o
    eixo vertical para cima.
    """
    definicoes = {d.get("id"): d.find("text-style") for d in el.findall("text-style-def")}
    textos: List[str] = []
    atributos: Dict[str, str] = {}
    for bloco in el.findall("text"):
        texto = _limpo("".join(bloco.itertext()))
        if not texto:
            continue
        if not textos:
            trecho = next((s for s in bloco.iter("text-style") if (s.text or "").strip()), None)
            if trecho is not None:
                base = definicoes.get(trecho.get("ref"))
                atributos = {**(base.attrib if base is not None else {}), **trecho.attrib}
        textos.append(texto)
    if not textos:
        return None

    largura, altura = quadro
    fator = altura / 1080.0
    tamanho = (_numero(atributos.get("fontSize")) or 60.0) * fator
    alinhamento = atributos.get("alignment") if atributos.get("alignment") in ("left", "right") else "center"
    estilo: Dict[str, Any] = {
        "fontSize": round(tamanho, 1), "alignment": alinhamento, "posX": 0.0, "posY": 0.0,
        **_peso_e_estilo(atributos.get("fontFace") or ""),
    }
    if atributos.get("font", "").strip(". "):
        estilo["fontFamily"] = atributos["font"]
    if atributos.get("bold") == "1":
        estilo["fontWeight"] = "700"
    if atributos.get("italic") == "1":
        estilo["fontStyle"] = "italic"
    cor = [max(0.0, min(1.0, _numero(c, 1.0))) for c in atributos.get("fontColor", "").split()]
    if len(cor) >= 3:
        estilo["color"] = "#" + "".join(f"{round(c * 255):02x}" for c in cor[:3])
        estilo["opacity"] = round(cor[3], 3) if len(cor) > 3 else 1.0
    if atributos.get("kerning"):
        estilo["tracking"] = round(_numero(atributos["kerning"]) * fator, 2)

    terco = "lower third" in f"{modelo} {el.get('name') or ''}".lower()
    posicao = next((p for p in (_par(x.get("value")) for x in el.findall("param") if x.get("name") == "Position") if p), None)
    if posicao:
        estilo["posX"], estilo["posY"] = posicao[0] * fator / largura * 100, -posicao[1] / 1080.0 * 100
        w, _ = _caixa(textos[0], tamanho)
        estilo["posX"] += {"left": 50.0, "right": -50.0}.get(alinhamento, 0.0) * w / largura
    elif terco:
        estilo["posY"] = 36.0
    estilo["textCategory"] = "lower_third" if terco else "title"
    ajuste = el.find("adjust-transform")
    if ajuste is not None:
        dx, dy = _par(ajuste.get("position")) or (0.0, 0.0)
        estilo["posX"] += dx * altura / largura
        estilo["posY"] -= dy
        estilo["scale"] = round((_par(ajuste.get("scale")) or (1.0, 1.0))[0], 4)
        estilo["rotation"] = round(-_numero(ajuste.get("rotation")), 2)
    opacidade = el.find("adjust-blend")
    if opacidade is not None:
        estilo["opacity"] = round(estilo.get("opacity", 1.0) * _numero(opacidade.get("amount"), 1.0), 3)
    estilo["posX"], estilo["posY"] = round(estilo["posX"], 2) + 0.0, round(estilo["posY"], 2) + 0.0  # +0.0 tira o "-0.0"
    return textos[0], "\n".join(textos[1:]), estilo


# ── Legendas do Final Cut ────────────────────────────────────────────────────

def legenda_do_fcpxml(el: Any, inicio: float, duracao: float, quadro: Quadro) -> Optional[Dict[str, Any]]:
    """Clipe de legenda de um `caption`; None se ele não tem texto.

    Usa o visual padrão das legendas do Talho ("subtitle_documentario" em textPresets.js), não o
    do arquivo. `origem` "importada" impede que gerar legendas de novo a apague: ela não vem de
    uma fala do projeto, então não teria como ser refeita (ver `mesclarRegeneracao`).
    """
    blocos = el.findall("text")
    texto = "\n".join(t for t in (_limpo("".join(b.itertext())) for b in blocos) if t)
    if not texto:
        return None
    topo = blocos[0].get("placement") == "top"
    # role="iTT?captionFormat=ITT.pt-BR": o idioma é o que vem depois do formato
    idioma = re.search(r"captionFormat=[^.]+\.([\w-]+)", el.get("role") or "")
    fator = min(quadro) / 1080.0
    return {
        **titulo(texto, "", inicio, duracao, textCategory="subtitle", fontFamily="Inter", fontSize=round(44 * fator, 1),
                 fontWeight="600", boxPadding=0, boxBorderRadius=0, posX=0, posY=-42 if topo else 42),
        "presetId": "subtitle_documentario", "strokeWidth": round(3 * fator, 1), "strokeColor": "#000000",
        "legenda": {
            "v": 1, "modo": "classica", "tipo": "fala", "ancora": "topo" if topo else "baixo",
            "posicao": "topo" if topo else "centro", "idioma": idioma[1] if idioma else "", "falante_tag": "",
            "fonte": None, "chave": "", "editada": True, "orfa": False, "origem": "importada",
            "revisao": {"status": "pendente", "tag": "", "nota": ""},
        },
    }


# ── Título na timeline ───────────────────────────────────────────────────────

def aplicar_fade(clipe: Dict[str, Any], lado: str, duracao: float) -> None:
    """Dissolução encostada num título: o Talho anima a opacidade do texto por keyframes."""
    fades = clipe.setdefault("_fades", {})
    fades[lado] = duracao
    total, cheio = clipe["out"] - clipe["in"], clipe.get("opacity", 1.0)
    entra, sai = min(fades.get("in", 0.0), total / 2), min(fades.get("out", 0.0), total / 2)
    pontos = []
    if entra > 0:
        pontos += [(0.0, 0.0), (entra, cheio)]
    if sai > 0:
        pontos += [(total - sai, cheio), (total, 0.0)]
    clipe["keyframes"] = {**(clipe.get("keyframes") or {}), "opacity": [
        {"time_offset_s": round(t, 4), "value": v, "easing": "linear"} for t, v in pontos]}


def _fim(c: Dict[str, Any]) -> float:
    return c["timeline_start"] + c["out"] - c["in"]


def separar_titulos(ir: Dict[str, Any]) -> None:
    """Passa para pistas `text` os títulos que o arquivo mistura com vídeo.

    O player só desenha texto que está em pista de texto. As pistas novas ficam no topo e
    recebem os títulos de todas as pistas de vídeo; outra só nasce quando dois se sobrepõem.
    """
    pistas = ir.get("tracks") or []
    ordem = {p["id"]: p["order"] for p in pistas if p["kind"] != "text"}
    soltos = [c for c in ir.get("clips") or [] if c.get("type") == "text" and c.get("track") in ordem]
    novas: List[Tuple[str, List[Dict[str, Any]]]] = []
    usados = {p["id"] for p in pistas}
    for c in sorted(soltos, key=lambda c: (ordem[c["track"]], c["timeline_start"])):
        vaga = next((n for n in novas if all(
            c["timeline_start"] >= _fim(o) - 1e-3 or _fim(c) <= o["timeline_start"] + 1e-3 for o in n[1])), None)
        if vaga is None:
            numero = next(n for n in range(1, len(usados) + 2) if f"T{n}" not in usados)
            usados.add(f"T{numero}")
            vaga = (f"T{numero}", [])
            novas.append(vaga)
        vaga[1].append(c)
    for id_pista, clipes in novas:
        for c in clipes:
            c["track"] = id_pista
    if novas:
        topo = [{"id": i, "name": f"Títulos {n}" if n > 1 else "Títulos", "kind": "text", "order": 0}
                for n, (i, _) in enumerate(novas, start=1)]
        ir["tracks"] = [{**p, "order": n} for n, p in enumerate([*topo, *sorted(pistas, key=lambda p: p["order"])], start=1)]
