"""Leitor do .fcpxml (Final Cut Pro 10+) para a IR do importador de timeline.

O formato não é o XML do Final Cut 7: em vez de pistas há uma sequência principal
(`spine`) com clipes conectados em `lane`s. Aqui cada lane vira uma pista, e o clipe
com som vira o par vídeo + áudio que o editor usa. Clipe composto, sincronizado e
multicam são abertos nas mídias que os formam. Só stdlib, sem o venv do OTIO.

Tempo: `offset` é a posição no tempo do PAI, `start` é o início do conteúdo do próprio
clipe (já no timecode da mídia) e o início do arquivo é o `start` do asset.
"""
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from src.export.ir_timeline import efeito_de_volume, titulo
from src.export.marcadores_titulos import (
    aplicar_fade, legenda_do_fcpxml, marcador_do_fcpxml, sem_repetidos, texto_do_fcpxml,
)

_CLIPES = {"asset-clip", "clip", "video", "audio", "ref-clip", "sync-clip", "mc-clip", "title", "gap", "audition"}
_MAX_NIVEIS = 12


def _seg(valor: Optional[str], padrao: float = 0.0) -> float:
    """Tempo racional do FCPXML ("1001/24000s", "5s") em segundos."""
    if not valor:
        return padrao
    num, _, den = valor.strip().rstrip("s").partition("/")
    try:
        return float(num) / float(den or 1)
    except (ValueError, ZeroDivisionError):
        return padrao


def _lane(el: ET.Element) -> int:
    """Camada do clipe conectado; 0 (ausente ou "0") é a própria sequência."""
    try:
        return int(el.get("lane") or 0)
    except ValueError:
        return 0


def _inicio_da_sequencia(sequencia: ET.Element) -> float:
    """Tempo local do 1º quadro: o `tcStart`, quando os offsets já o incluem (Resolve grava 3600s)."""
    tc = _seg(sequencia.get("tcStart"))
    primeiro = next((f for f in sequencia.find("spine") if f.tag in _CLIPES), None)
    return tc if primeiro is not None and _seg(primeiro.get("offset")) >= tc - 1e-6 else 0.0


class _Leitor:
    def __init__(self, raiz: ET.Element):
        self.quadro = (1920, 1080)
        self.marcadores: List[Dict[str, Any]] = []
        self.recursos: Dict[str, ET.Element] = {
            r.get("id", ""): r for bloco in raiz.iter("resources") for r in bloco}
        self.clipes: List[Dict[str, Any]] = []
        self.contagem: Counter = Counter()
        self.avisos: List[str] = []

    # ── mídia ────────────────────────────────────────────────────────────────
    def _asset(self, ref: Optional[str]) -> Optional[ET.Element]:
        r = self.recursos.get(ref or "")
        return r if r is not None and r.tag == "asset" else None

    @staticmethod
    def _caminho(asset: ET.Element) -> str:
        rep = asset.find("media-rep")
        return asset.get("src") or (rep.get("src") if rep is not None else "") or ""

    @staticmethod
    def _mapa_tempo(el: ET.Element) -> Optional[List[Tuple[float, float]]]:
        pontos = [(_seg(p.get("time")), _seg(p.get("value"))) for p in el.findall("timeMap/timept")]
        return pontos if len(pontos) >= 2 and pontos[-1][0] > pontos[0][0] else None

    def _volume(self, el: ET.Element, kind: str) -> List[dict]:
        ajuste = el.find("adjust-volume") if kind == "audio" else None
        try:
            db = float((ajuste.get("amount") or "0").replace("dB", "")) if ajuste is not None else 0.0
        except ValueError:
            db = 0.0
        if ajuste is not None and ajuste.find(".//keyframe") is not None:
            self.contagem["efeitos_ignorados"] += 1
        elif db:
            efeito, limitado = efeito_de_volume(db)
            if limitado:
                self.contagem["volume_limitado"] += 1
            if efeito:
                self.contagem["efeitos_convertidos"] += 1
                return [efeito]
        return []

    def _emitir(self, el, asset, kind, lane, inicio, dur, conteudo, janela, desligado) -> Optional[dict]:
        """Grava um trecho, cortado pela janela do clipe que o contém."""
        velocidade, reverso = 1.0, False
        base = _seg(asset.get("start"))
        na_fonte = conteudo - base if conteudo is not None else 0.0
        mapa = self._mapa_tempo(el)
        if mapa:
            (t0, v0), (t1, v1) = mapa[0], mapa[-1]
            taxa = (v1 - v0) / (t1 - t0)
            if len(mapa) > 2:
                self.contagem["velocidade_variavel"] += 1
            if taxa:
                velocidade, reverso = min(100.0, max(0.01, abs(taxa))), taxa < 0
                a = v0 + ((conteudo if conteudo is not None else t0) - t0) * taxa - base
                na_fonte = a - dur * velocidade if reverso else a
        ini, fim = max(inicio, janela[0]), min(inicio + dur, janela[1])
        if fim - ini <= 1e-4:
            return None
        corte = (inicio + dur - fim) if reverso else (ini - inicio)
        entrada = max(0.0, na_fonte + corte * velocidade)
        caminho = self._caminho(asset)
        clipe = {
            "url": caminho, "nome": asset.get("name") or el.get("name") or "",
            "kind": kind, "lane": lane, "timeline_start": ini, "dur": fim - ini,
            "in": entrada, "out": entrada + (fim - ini) * velocidade,
            "speed": velocidade, "reverse": reverso, "disabled": desligado, "effects": self._volume(el, kind),
        }
        self.clipes.append(clipe)
        return clipe

    def _titulo(self, el, lane, inicio, dur, janela, desligado) -> bool:
        """Emite um `title` que tenha texto; False se ele vier vazio."""
        modelo = self.recursos.get(el.get("ref") or "")
        lido = texto_do_fcpxml(el, (modelo.get("name") or "") if modelo is not None else "", self.quadro)
        if lido is None:
            return False
        ini, fim = max(inicio, janela[0]), min(inicio + dur, janela[1])
        if fim - ini > 1e-4:
            texto, subtexto, estilo = lido
            clipe = {**titulo(texto, "", ini, fim - ini, subtexto, **estilo), "source_name": el.get("name") or ""}
            if desligado:
                clipe["disabled"] = True
            self.clipes.append({"kind": "text", "lane": lane, "timeline_start": ini, "dur": fim - ini, "titulo": clipe})
        return True

    def _legenda(self, el, lane, inicio, janela, desligado) -> None:
        """Emite um `caption`. O clipe composto separado em imagem e som traz a mesma legenda nos dois."""
        ini, fim = max(inicio, janela[0]), min(inicio + _seg(el.get("duration")), janela[1])
        clipe = legenda_do_fcpxml(el, ini, fim - ini, self.quadro) if fim - ini > 1e-4 else None
        if clipe is None:
            return
        if desligado or el.get("enabled") == "0":
            clipe["disabled"] = True
        idioma = clipe["legenda"]["idioma"]
        if not any(c.get("idioma") == idioma and abs(c["timeline_start"] - ini) < 1e-3 and c["titulo"]["text"] == clipe["text"]
                   for c in self.clipes):
            self.clipes.append({"kind": "text", "lane": lane, "timeline_start": ini, "dur": fim - ini,
                                "titulo": clipe, "idioma": idioma})

    def _marcar(self, el, inicio, dur, local, janela) -> None:
        """Marcadores do clipe, no tempo local dele (já com a velocidade aplicada, como `start`)."""
        for m in el:
            if m.tag not in ("marker", "chapter-marker"):
                continue
            na_timeline = inicio + _seg(m.get("start")) - local
            if inicio - 1e-6 <= na_timeline < inicio + dur - 1e-6 and janela[0] - 1e-6 <= na_timeline < janela[1] - 1e-6:
                self.marcadores.append(marcador_do_fcpxml(m, na_timeline))

    # ── estrutura ────────────────────────────────────────────────────────────
    def andar(self, pai: ET.Element, zero: float, janela, lane: int, *, so=None, desligado=False, nivel=0):
        """Percorre os filhos de um contêiner em sequência (spine, mc-angle...).

        `zero` é o instante absoluto em que o tempo local do contêiner vale 0.
        """
        if nivel > _MAX_NIVEIS:
            return
        cursor = 0.0
        itens: List[Tuple[str, Any, Any]] = []
        for el in pai:
            if el.tag == "transition":
                itens.append(("transicao", el, None))
                continue
            if el.tag not in _CLIPES:
                continue
            offset = _seg(el.get("offset"), cursor)
            if _lane(el):
                if pai.tag == "spine":  # conectado direto à sequência (scripts que geram .fcpxml)
                    self.clipe(el, zero + offset, janela, lane + _lane(el), desligado=desligado, nivel=nivel)
                continue
            feitos = self.clipe(el, zero + offset, janela, lane, so=so, desligado=desligado, nivel=nivel)
            itens.append(("clipe", el, feitos))
            cursor = offset + _seg(el.get("duration"))
        self._transicoes(itens)

    def _transicoes(self, itens) -> None:
        from src.export.otio_import import _aplicar_transicao

        def vizinho(i: int, kind: str, ponta: int):
            if not 0 <= i < len(itens) or itens[i][0] != "clipe":
                return None
            do_tipo = [c for c in itens[i][2] if c["kind"] == kind]
            return do_tipo[ponta] if do_tipo else None

        for i, (tipo, el, _) in enumerate(itens):
            if tipo != "transicao":
                continue
            meia = {"rate": 1000.0, "value": _seg(el.get("duration")) * 500.0}
            item = {"name": el.get("name") or "", "in_offset": meia, "out_offset": meia}
            # A mesma transição vale para imagem e som, mas conta uma vez só.
            so_som: Counter = Counter()
            for kind, conta in (("video", self.contagem), ("audio", so_som)):
                _aplicar_transicao(item, vizinho(i - 1, kind, -1), vizinho(i + 1, kind, 0), kind, conta)
            textos = [(vizinho(i - 1, "text", -1), "out"), (vizinho(i + 1, "text", 0), "in")]
            for texto, lado in textos:
                if texto is not None:
                    aplicar_fade(texto["titulo"], lado, _seg(el.get("duration")))
            if any(t for t, _ in textos) and not (vizinho(i - 1, "video", -1) or vizinho(i + 1, "video", 0)):
                self.contagem["transicoes"] += 1

    def clipe(self, el, inicio, janela, lane, *, so=None, desligado=False, nivel=0) -> List[dict]:
        """Emite um clipe e os conectados a ele; devolve só os da própria lane."""
        if el.tag == "audition":  # só a primeira opção está em uso
            escolhido = next((f for f in el if f.tag in _CLIPES), None)
            if escolhido is None:
                return []
            return self.clipe(escolhido, inicio, janela, lane, so=so, desligado=desligado, nivel=nivel)

        desligado = desligado or el.get("enabled") == "0"
        dur = _seg(el.get("duration"))
        conteudo = _seg(el.get("start")) if el.get("start") else None
        dentro = (max(janela[0], inicio), min(janela[1], inicio + dur))
        origem = {"video": "video", "audio": "audio"}.get(el.get("srcEnable") or "")
        so = so or origem
        antes = len(self.clipes)
        asset = self._asset(el.get("ref"))
        local = conteudo or 0.0

        if el.tag == "gap":
            pass
        elif el.tag == "title" or (el.tag == "video" and asset is None):
            if so != "audio" and not (el.tag == "title" and self._titulo(el, lane, inicio, dur, janela, desligado)):
                self.contagem["titulos_ignorados"] += 1
        elif el.tag in ("asset-clip", "video", "audio") and asset is not None:
            if conteudo is None:
                local = _seg(asset.get("start"))
            tem_video = asset.get("hasVideo") == "1" and el.tag != "audio" and so != "audio"
            tem_audio = asset.get("hasAudio") == "1" and el.tag != "video" and so != "video"
            for kind, tem in (("video", tem_video), ("audio", tem_audio)):
                if tem:
                    self._emitir(el, asset, kind, lane, inicio, dur, conteudo, janela, desligado)
            self.contagem["efeitos_ignorados"] += len(el.findall("filter-video")) + len(el.findall("filter-audio"))
        elif el.tag == "clip":
            for f in el:  # <clip><video ref/><audio ref/></clip>: conteúdo no tempo local do clipe
                if f.tag in ("video", "audio") and not _lane(f):
                    self.clipe(f, inicio + _seg(f.get("offset")) - local, dentro, lane,
                               so=so, desligado=desligado, nivel=nivel + 1)
                    for som in (x for x in f.findall("audio") if not _lane(x)):  # com lane: _conectados
                        self.clipe(som, inicio + _seg(f.get("offset")) - local + _seg(som.get("offset")) - _seg(f.get("start")),
                                   dentro, lane, so=so, desligado=desligado, nivel=nivel + 1)
        elif el.tag == "sync-clip":
            interno = el.find("spine")
            self.andar(interno if interno is not None else el, inicio - local, dentro, lane,
                       so=so, desligado=desligado, nivel=nivel + 1)
        elif el.tag == "ref-clip":
            midia = self.recursos.get(el.get("ref") or "")
            interna = midia.find("sequence") if midia is not None else None
            if interna is not None and interna.find("spine") is not None:
                if conteudo is None:
                    local = _inicio_da_sequencia(interna)
                self.andar(interna.find("spine"), inicio - local, dentro, lane, so=so, desligado=desligado, nivel=nivel + 1)
        elif el.tag == "mc-clip":
            self._multicam(el, inicio - local, dentro, lane, so, desligado, nivel)

        proprios = self.clipes[antes:]
        self._marcar(el, inicio, dur, local, janela)
        # Sem spine própria, o que está preso ao clipe sincronizado é conteúdo dele: acaba junto
        conteudo_solto = el.tag == "sync-clip" and el.find("spine") is None
        self._conectados(el, inicio, local, dentro if conteudo_solto else janela, lane, desligado, nivel)
        return [c for c in proprios if c["lane"] == lane]

    def _multicam(self, el, zero, dentro, lane, so, desligado, nivel) -> None:
        midia = self.recursos.get(el.get("ref") or "")
        angulos = {a.get("angleID"): a for a in midia.iter("mc-angle")} if midia is not None else {}
        fontes = [(f.get("angleID"), f.get("srcEnable") or "all") for f in el.findall("mc-source")]
        if not fontes and angulos:
            fontes = [(next(iter(angulos)), "all")]
        for angulo, uso in fontes:
            if angulo not in angulos or uso == "none":
                continue
            self.andar(angulos[angulo], zero, dentro, lane,
                       so=so or (None if uso == "all" else uso), desligado=desligado, nivel=nivel + 1)

    def _conectados(self, el, inicio, local, janela, lane, desligado, nivel) -> None:
        """Clipes e histórias secundárias presos a este clipe (atributo `lane`)."""
        for f in el:
            if not _lane(f) or nivel > _MAX_NIVEIS:
                continue
            destino = lane + _lane(f)
            instante = inicio + _seg(f.get("offset"), local) - local
            if f.tag == "spine":
                self.andar(f, instante, janela, destino, desligado=desligado, nivel=nivel + 1)
            elif f.tag == "caption":
                self._legenda(f, destino, instante, janela, desligado)
            elif f.tag in _CLIPES:
                self.clipe(f, instante, janela, destino, desligado=desligado, nivel=nivel + 1)


def _distribuir_em_pistas(clipes: List[dict]) -> List[Dict[str, Any]]:
    """Dá uma pista a cada lane; trecho que colidir vai para uma pista extra.

    Título fica sempre acima da imagem no Talho, então a lane dele não importa: uma pista basta.
    A legenda ganha uma pista por idioma. Só a do idioma com mais legendas fica visível, como no
    Final Cut, que mostra um por vez; ela se chama "Legendas", a pista que o Talho usa ao gerar.
    """
    pistas: List[Dict[str, Any]] = []
    idiomas = [i for i, _ in Counter(c["idioma"] for c in clipes if "idioma" in c).most_common()]
    for c in clipes:
        if c["kind"] == "text":
            c["lane"] = idiomas.index(c["idioma"]) - len(idiomas) if "idioma" in c else 0
    for kind, letra, nome in (("text", "T", "Títulos"), ("video", "V", "Vídeo"), ("audio", "A", "Áudio")):
        lanes = sorted({c["lane"] for c in clipes if c["kind"] == kind},
                       key=(lambda n: (n != 0, abs(n), n)) if kind == "audio" else (lambda n: n))
        numero = 0
        for lane in lanes:
            ocupadas: List[Tuple[str, float]] = []
            for c in sorted((c for c in clipes if c["kind"] == kind and c["lane"] == lane), key=lambda c: c["timeline_start"]):
                vaga = next((i for i, (_, fim) in enumerate(ocupadas) if c["timeline_start"] >= fim - 1e-3), None)
                if vaga is None:
                    numero += 1
                    ocupadas.append((f"{letra}{numero}", 0.0))
                    do_tipo = sum(1 for p in pistas if p["name"].startswith(nome)) + 1
                    pistas.append({"id": f"{letra}{numero}", "name": f"{nome} {do_tipo}", "kind": kind})
                    if "idioma" in c:
                        ordem, repetida = idiomas.index(c["idioma"]), f" {len(ocupadas)}" if len(ocupadas) > 1 else ""
                        pistas[-1]["name"] = "Legendas" + (f" ({c['idioma'] or 'sem idioma'})" if ordem else "") + repetida
                        if ordem:
                            pistas[-1]["hidden"] = True
                    vaga = len(ocupadas) - 1
                c["track"] = ocupadas[vaga][0]
                ocupadas[vaga] = (c["track"], c["timeline_start"] + c["dur"])
    return pistas


def parse_fcpxml_text(texto: str) -> Dict[str, Any]:
    """Converte o texto de um .fcpxml na IR do importador (mesma forma do OTIO)."""
    from src.export.otio_import import _target_url_to_path

    if "<!ENTITY" in texto.upper():
        raise ValueError("Este .fcpxml declara entidades externas e não será lido.")
    try:
        raiz = ET.fromstring(texto)
    except ET.ParseError as e:
        raise ValueError(f"O .fcpxml está incompleto ou corrompido ({e}).")
    if raiz.tag != "fcpxml":
        raise ValueError("Este arquivo não é um .fcpxml do Final Cut Pro.")

    projetos = [p for p in raiz.iter("project") if p.find("sequence") is not None]
    leitor = _Leitor(raiz)
    if not projetos:  # clipe composto exportado sozinho: a sequência mora em <media>
        projetos = [m for m in raiz.iter("media") if m.find("sequence/spine") is not None]
        if projetos:
            leitor.avisos.append(f"O arquivo não tem projeto; entrou o clipe composto '{projetos[0].get('name') or 'sem nome'}'.")
    if not projetos:
        raise ValueError("O .fcpxml não tem nenhum projeto. No Final Cut, selecione o projeto (não o evento) e exporte de novo.")
    if len(projetos) > 1:
        leitor.avisos.append(f"O arquivo tem {len(projetos)} sequências; só a primeira entrou.")
    sequencia = projetos[0].find("sequence")
    formato = leitor.recursos.get(sequencia.get("format") or "")
    atributos = formato.attrib if formato is not None else {}

    def _lado(chave: str, padrao: int) -> int:
        try:
            return int(atributos.get(chave) or 0) or padrao
        except ValueError:
            return padrao

    largura, altura = leitor.quadro = _lado("width", 1920), _lado("height", 1080)
    quadro = _seg(atributos.get("frameDuration"))
    espinha = sequencia.find("spine")
    if espinha is not None:
        leitor.andar(espinha, -_inicio_da_sequencia(sequencia), (0.0, float("inf")), 0)
    if leitor.contagem.pop("velocidade_variavel", 0):
        leitor.avisos.append("Velocidade variável virou velocidade constante (a média do clipe).")

    pistas = _distribuir_em_pistas(leitor.clipes)
    idiomas_ocultos = sorted({c["idioma"] or "sem idioma" for c in leitor.clipes
                              if "idioma" in c and any(p["id"] == c["track"] and p.get("hidden") for p in pistas)})
    if idiomas_ocultos:
        leitor.avisos.append(f"Há legendas em mais de um idioma: as de {', '.join(idiomas_ocultos)} entram em pista oculta.")
    videos = [p for p in pistas if p["kind"] == "video"]
    textos = [p for p in pistas if p["kind"] == "text"]
    for ordem, pista in enumerate([*textos, *reversed(videos), *(p for p in pistas if p["kind"] == "audio")], start=1):
        pista["order"] = ordem

    clipes = []
    for c in leitor.clipes:
        if c["kind"] == "text":
            clipes.append({**c["titulo"], "track": c["track"]})
            continue
        caminho = _target_url_to_path(c["url"])
        clipe = {
            "media_path": caminho, "media_name": (Path(caminho).name if caminho else c["nome"]) or "Clipe sem nome",
            "in": round(c["in"], 6), "out": round(c["out"], 6), "track": c["track"],
            "timeline_start": round(c["timeline_start"], 6), "still": False,
            "effects": c["effects"], "source_name": c["nome"],
        }
        if abs(c["speed"] - 1.0) > 1e-6:
            clipe["speed"] = c["speed"]
        for chave in ("reverse", "disabled"):
            if c[chave]:
                clipe[chave] = True
        clipes.append(clipe)

    fps = round(1.0 / quadro, 3) if quadro > 0 else 24.0
    return {
        "name": projetos[0].get("name") or "Timeline Importada",
        "fps": fps, "width": largura, "height": altura, "markers": sem_repetidos(leitor.marcadores, fps),
        "tracks": pistas and sorted(pistas, key=lambda p: p["order"]), "clips": clipes,
        "warnings": leitor.avisos, "contagem": {k: v for k, v in leitor.contagem.items() if v},
    }
