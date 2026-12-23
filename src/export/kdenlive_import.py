"""Leitor do projeto .kdenlive para a IR do importador de timeline.

O projeto é um XML do MLT. A sequência é um `tractor` cujas pistas são outros `tractor`s,
cada um com duas `playlist`s: os clipes alternam entre elas quando há uma mescla (mix), e a
parte em que se sobrepõem é a transição. Projeto antigo não tem sequências: o último
`tractor` é a timeline e, antes do Kdenlive 19, a pista é a própria `playlist`. Só stdlib.

Tempo: tudo é contado em quadros do projeto (inteiros) e só vira segundos no fim. `in` e
`out` do MLT são INCLUSIVOS; aqui `fim` é sempre exclusivo. `timewarp` conta os quadros já
na velocidade alterada, e em reverso o quadro 0 é o último do arquivo.
"""
import json
import posixpath
import re
import xml.etree.ElementTree as ET
from collections import Counter
from math import floor, log10
from typing import Any, Dict, List, Optional, Tuple

from src.export import kdenlive_imagem as imagem
from src.export.ir_timeline import COR_MARCADOR, efeito_de_volume, marcador, titulo
from src.export.legendas_import import ler_legendas

_MAX_NIVEIS = 8
_FADES = {"fadein": ("audio", "in"), "fadeout": ("audio", "out"),
          "fade_from_black": ("video", "in"), "fade_to_black": ("video", "out")}
# Cores das categorias de guia de projetos anteriores ao 22.12 (KdenliveDoc::getDefaultGuideCategories)
_CORES_GUIA = ["#9b59b6", "#3daee9", "#1abc9c", "#1cdc9a", "#c9ce3b", "#fdbc4b", "#f39c1f", "#f47750", "#da4453"]
_LARGURA_LETRA = 0.55  # largura média em relação ao tamanho da fonte, quando o título não traz a caixa
_ESCALA_SUBTEXTO = 0.55  # a de tituloRender.js


def _props(el: Optional[ET.Element]) -> Dict[str, str]:
    return {p.get("name", ""): p.text or "" for p in el.findall("property")} if el is not None else {}


def _num(valor: Any, padrao: float = 0.0) -> float:
    try:
        return float(str(valor).strip().replace(",", ".").removesuffix("dB"))
    except ValueError:
        return padrao


def _json(texto: Optional[str]) -> List[dict]:
    try:
        lista = json.loads(texto or "[]")
    except ValueError:
        return []
    return [i for i in lista if isinstance(i, dict)] if isinstance(lista, list) else []


def _parece_arquivo(caminho: str) -> bool:
    return bool(re.search(r"[\\/]|\.\w{2,5}$", caminho)) and not caminho.startswith(("<", "#", "0x"))


class _Projeto:
    """O XML indexado: elementos, propriedades, mídias da biblioteca e conversão de tempo."""

    def __init__(self, raiz: ET.Element):
        self.raiz = raiz
        self.por_id = {e.get("id", ""): e for e in raiz.iter() if e.tag in ("producer", "chain", "playlist", "tractor")}
        self._cache: Dict[str, Dict[str, str]] = {}
        perfil = raiz.find("profile")
        perfil = perfil.attrib if perfil is not None else {}
        self.fps = _num(perfil.get("frame_rate_num"), 25.0) / (_num(perfil.get("frame_rate_den"), 1.0) or 1.0) or 25.0
        self.largura, self.altura = int(_num(perfil.get("width"))) or 1920, int(_num(perfil.get("height"))) or 1080
        self.pasta = (raiz.get("root") or "").replace("\\", "/")
        self.caixa = self.props("main_bin") or self.props("main bin")
        # Clipe da biblioteca de cada `kdenlive:id`: guarda o nome e o original de quem usa proxy
        self.mestres: Dict[str, Dict[str, str]] = {}
        lista = self.por_id.get("main_bin", self.por_id.get("main bin"))
        for item in lista.findall("entry") if lista is not None else []:
            p = self.props(item.get("producer", ""))
            self.mestres.setdefault(p.get("kdenlive:id", ""), p)
        self.mestres.pop("", None)

    def props(self, ident: str) -> Dict[str, str]:
        if ident not in self._cache:
            self._cache[ident] = _props(self.por_id.get(ident))
        return self._cache[ident]

    def quadros(self, valor: Optional[str], padrao: int = 0) -> int:
        """Tempo do MLT em quadros: "123", "00:00:04.100" (relógio) ou "00:00:04:03" (timecode).

        Horas, minutos e segundos são arredondados em separado, como em mlt_property.c: em
        29,97 fps, somar antes de arredondar desloca um corte em cada três por um quadro.
        """
        texto = str(valor or "").strip().replace(",", ".")
        if not texto:
            return padrao
        try:
            if ":" not in texto and "." not in texto:
                return int(texto)
            partes = [float(p) for p in re.split(r"[:;]", texto)]
        except ValueError:
            return padrao
        if "." in texto:
            horas, minutos, segundos = ([0.0, 0.0] + partes)[-3:]
            return floor(self.fps * horas * 3600) + floor(self.fps * minutos * 60) + round(self.fps * segundos)
        horas, minutos, segundos, resto = ([0.0, 0.0, 0.0] + partes)[-4:]
        nominal, total = round(self.fps), int(horas * 60 + minutos)  # timecode conta a 30, não a 29,97
        pulados = round(nominal / 15) * (total - total // 10) if ";" in texto else 0  # drop frame
        return int((total * 60 + segundos) * nominal + resto) - pulados

    def pontos(self, texto: str) -> List[Tuple[int, float]]:
        """Animação do MLT ("tempo=valor;tempo~=valor") em (quadro, valor); valor solto vale desde 0."""
        saida = []
        for parte in texto.split(";"):
            tempo, igual, valor = parte.rpartition("=")
            if valor.strip():
                saida.append((self.quadros(re.sub(r"[^\d:.,-].*$", "", tempo.strip())) if igual else 0, _num(valor)))
        return sorted(saida, key=lambda p: p[0])

    def caminho(self, p: Dict[str, str]) -> str:
        """Arquivo de mídia de verdade. Com proxy, `resource` é a cópia leve."""
        mestre = self.mestres.get(p.get("kdenlive:id", ""), {})
        atual = p.get("resource", "")
        if p.get("mlt_service") == "timewarp":
            atual = p.get("warp_resource") or atual.partition(":")[2]
        elif p.get("mlt_service") == "framebuffer":
            atual = re.sub(r"\?[-\d.]+(:\d+)?$", "", atual)
        atual = atual.removeprefix("consumer:")
        for q in (p, mestre):
            if q.get("kdenlive:proxy", "") not in ("", "-") and q.get("kdenlive:originalurl"):
                atual = q["kdenlive:originalurl"]
                break
        else:
            if not _parece_arquivo(atual):  # mídia ausente: o Kdenlive põe um aviso no lugar
                atual = p.get("kdenlive:originalurl") or mestre.get("kdenlive:originalurl") or ""
        atual = atual.replace("\\", "/")
        if not atual or not _parece_arquivo(atual):
            return ""
        if not re.match(r"[A-Za-z]:/|/|\w+://", atual) and self.pasta:
            atual = posixpath.join(self.pasta, atual)
        return atual if "://" in atual else posixpath.normpath(atual)

    # ── sequências ───────────────────────────────────────────────────────────
    def sequencias(self) -> List[str]:
        return [i for i, e in self.por_id.items()
                if e.tag == "tractor" and self.props(i).get("kdenlive:uuid") and e.find("track") is not None]

    def sequencia_ativa(self) -> Optional[str]:
        todas = self.sequencias()
        uuid = self.caixa.get("kdenlive:docproperties.activetimeline")
        achada = next((i for i in todas if uuid and uuid in (i, self.props(i)["kdenlive:uuid"])), None)
        if achada or todas:
            return achada or todas[-1]
        usados = {t.get("producer") for t in self.raiz.iter("track")}
        return next((i for i, e in reversed(list(self.por_id.items()))
                     if e.tag == "tractor" and i not in usados and e.find("track") is not None), None)


def _titulo_do_kdenlive(p: Dict[str, str], proj: _Projeto) -> Optional[Dict[str, Any]]:
    """Texto e estilo de um `kdenlivetitle`; None se não há texto. `perdeu` marca imagem ou forma."""
    try:
        raiz = ET.fromstring(p.get("xmldata", "").strip())
    except ET.ParseError:
        return None
    alt = _num(raiz.get("height")) or proj.altura
    larg, escala = _num(raiz.get("width")) or proj.largura, proj.altura / alt
    itens, perdeu = [], False
    for item in raiz.findall("item"):
        conteudo, pos = item.find("content"), item.find("position")
        texto = (conteudo.text or "") if conteudo is not None else ""
        if p.get("templatetext"):
            texto = texto.replace("%s", p["templatetext"])
        if item.get("type") != "QGraphicsTextItem" or not texto.strip():
            perdeu = perdeu or item.get("type") != "QGraphicsTextItem"
            continue
        a = conteudo.attrib
        tam = _num(a.get("font-pixel-size")) or _num(a.get("font-size")) * 4 / 3 or 36.0
        linhas = texto.strip("\n").split("\n")
        itens.append({
            "texto": texto.strip("\n"), "tam": tam, "a": a,
            "x": _num(pos.get("x")) if pos is not None else 0.0, "y": _num(pos.get("y")) if pos is not None else 0.0,
            "l": _num(a.get("box-width")) or max(map(len, linhas)) * tam * _LARGURA_LETRA,
            "h": _num(a.get("box-height")) or len(linhas) * tam * 1.2,
        })
    if not itens:
        return None
    itens.sort(key=lambda i: (i["y"], i["x"]))
    maior = max(itens, key=lambda i: i["tam"])
    # Nome em cima e função menor embaixo é o "lower third" do Talho: texto + subtexto
    if maior is itens[0] and all(i["tam"] < maior["tam"] for i in itens[1:]):
        texto, sub = maior["texto"], "\n".join(i["texto"] for i in itens[1:])
    else:
        texto, sub = "\n".join(i["texto"] for i in itens), ""
    a = maior["a"]
    lado = {"2": "right", "4": "center"}.get(a.get("alignment", ""), "left")
    # Largura com que o Talho desenha o bloco: o subtexto tem tamanho fixo em relação ao texto
    largura = max(i["l"] * (maior["tam"] * _ESCALA_SUBTEXTO / i["tam"] if sub and i is not maior else 1.0) for i in itens)
    esq, dir_ = min(i["x"] for i in itens), max(i["x"] + i["l"] for i in itens)
    centro = {"left": esq + largura / 2, "right": dir_ - largura / 2}.get(lado, (esq + dir_) / 2)
    meio = (itens[0]["y"] + max(i["y"] + i["h"] for i in itens)) / 2
    cor = [int(_num(c)) for c in (a.get("font-color") or "255,255,255,255").split(",")] + [255] * 4
    peso = int(_num(a.get("font-weight"), 400))
    if peso < 100:  # escala do Qt 5: 50 = normal, 75 = negrito
        peso = 700 if peso >= 70 else 600 if peso >= 60 else 400 if peso >= 50 else 300
    return {
        "texto": texto, "subtexto": sub, "perdeu": perdeu,
        "estilo": {
            "textCategory": "lower_third" if sub else "title",
            "fontFamily": a.get("font") or "Outfit", "fontSize": max(1, round(maior["tam"] * escala)),
            "fontWeight": str(min(900, max(100, round(peso / 100) * 100))),
            "fontStyle": "italic" if a.get("font-italic") == "1" else "normal",
            "color": "#" + "".join(f"{min(255, max(0, c)):02x}" for c in (cor[:4] if cor[3] < 255 else cor[:3])),
            "alignment": lado, "tracking": round(_num(a.get("letter-spacing")) * escala, 2),
            # % do quadro a partir do centro, como em geometriaTitulo (tituloRender.js)
            "posX": round((centro / larg - 0.5) * 100, 2), "posY": round((meio / alt - 0.5) * 100, 2),
        },
    }


class _Leitor:
    def __init__(self, proj: _Projeto):
        self.p = proj
        self.contagem: Counter = Counter()
        self.avisos: Counter = Counter()  # aviso -> quantas vezes (o texto usa {n})
        self.pistas_mudas: List[str] = []
        self._aninhadas: set = set()

    # ── efeitos ──────────────────────────────────────────────────────────────
    def _nivel(self, f: Dict[str, str], ini: int, fim: int) -> Tuple[Optional[float], bool]:
        """(ganho em dB do filtro de volume ou None, se é animado). Animado fica no nível que dura mais."""
        if "level" not in f:
            ganho = _num(f.get("gain"), 1.0)
            if "end" in f or "normalise" in f:
                return None, False
            if f.get("gain", "").strip().endswith("dB"):
                return ganho, False
            return (20 * log10(ganho) if ganho > 0 else float("-inf")), False
        pontos = self.p.pontos(f["level"])
        if not pontos:
            return 0.0, False
        dura: Counter = Counter()
        bordas = [(min(ini, pontos[0][0]), pontos[0][1]), *pontos, (max(fim, pontos[-1][0]), pontos[-1][1])]
        for (a, va), (b, vb) in zip(bordas, bordas[1:]):
            trecho = min(b, fim) - max(a, ini)
            if trecho > 0:
                dura[va if abs(va - vb) < 1e-6 else (va + vb) / 2] += trecho
        return (dura.most_common(1)[0][0] if dura else pontos[0][1]), len(dura) > 1

    def _efeitos(self, entrada: ET.Element, kind: str, ini: int, fim: int) -> Tuple[Dict[str, tuple], Optional[float], list]:
        """(fades {lado: (quadros, transitionType)}, soma do volume em dB, filtros de imagem a converter)."""
        fades: Dict[str, tuple] = {}
        visuais: List[tuple] = []
        db = None
        for el in entrada.findall("filter"):
            f = _props(el)
            nome = f.get("kdenlive_id") or f.get("mlt_service", "")
            if f.get("disable") == "1" or "internal_added" in f:
                continue
            if nome in _FADES:
                alvo, lado = _FADES[nome]
                # O Kdenlive mostra a duração sem o último quadro: getFadePosition = get_length() - 1
                quadros = self.p.quadros(el.get("out"), fim - 1) - self.p.quadros(el.get("in"))
                if alvo == kind and quadros > 0:
                    transparente = "=" in f.get("alpha", "")
                    fades[lado] = (min(quadros, fim - ini), "audio_crossfade" if kind == "audio"
                                   else "video_cross_dissolve" if transparente else "video_dip_black")
            elif f.get("mlt_service") == "volume" and self._nivel(f, ini, fim)[0] is not None:
                nivel, animado = self._nivel(f, ini, fim)
                if kind == "audio":
                    db = (db or 0.0) + nivel
                    if animado:
                        self.avisos["{n} clipe(s) tinham volume animado; entrou o nível que dura mais em cada um."] += 1
            elif nome in imagem.EFEITOS and kind == "video" and el.get("in") is None and el.get("out") is None:
                visuais.append((nome, f))
            else:
                self.contagem["efeitos_ignorados"] += 1
        return fades, db, visuais

    def _imagem(self, clipe: dict, visuais: List[tuple], p: Dict[str, str], ini: int) -> None:
        """Posição, zoom, cor e desfoque de um clipe já aparado. `ini` é o 1º quadro dele na mídia."""
        larg, alt = (_num(p.get(f"meta.media.0.codec.{k}")) or _num(p.get(f"meta.media.{k}")) for k in ("width", "height"))
        if p.get("meta.media.0.codec.rotate", "0").strip("-") in ("90", "270"):
            larg, alt = alt, larg
        pixel = (_num(p.get("meta.media.sample_aspect_num")) or 1.0) / (_num(p.get("meta.media.sample_aspect_den")) or 1.0)
        tela = (self.p.largura, self.p.altura)
        efeitos, feitos, avisos = imagem.converter(
            visuais, ini, ini + clipe["fim"] - clipe["ini"], foto=clipe["still"],
            proporcao=larg * pixel / alt if larg and alt and not clipe["texto"] else tela[0] / tela[1], tela=tela, quadros=self.p.quadros)
        if clipe["texto"]:
            tf = next((e for e in efeitos if e["type"] == "transform"), None)
            if tf:
                imagem.mover_titulo(clipe["texto"]["estilo"], tf, tela)
            feitos -= sum(nome != "qtblend" for nome, _ in visuais)  # título não tem cor nem desfoque
            efeitos = []
        clipe["effects"].extend(efeitos)
        self.contagem["ajustes_de_imagem"] += feitos
        self.contagem["efeitos_ignorados"] += len(visuais) - feitos
        self.avisos.update(avisos)

    def _efeitos_da_pista(self, el: ET.Element) -> float:
        """Conta os efeitos postos na pista inteira e devolve o volume dela em dB."""
        db = 0.0
        for f in map(_props, el.findall("filter")):
            if f.get("disable") == "1" or f.get("mlt_service") == "audiolevel":
                continue
            if "internal_added" not in f:
                self.contagem["efeitos_ignorados"] += 1
            elif f.get("mlt_service") == "volume" and "level" in f:
                db += self._nivel(f, 0, 1)[0] or 0.0
        return db if abs(db) >= 0.1 else 0.0

    # ── clipes ───────────────────────────────────────────────────────────────
    def _fonte(self, prod: ET.Element, p: Dict[str, str], ini: int, dur: int) -> Tuple[float, float, float, bool]:
        """(in, out, velocidade, reverso) na mídia, em segundos."""
        fps = self.p.fps
        for link in ({**el.attrib, **_props(el)} for el in prod.findall("link")):
            mapa = self.p.pontos(link.get("time_map") or link.get("map") or "") if link.get("mlt_service") == "timeremap" else []
            if len(mapa) > 1 and link.get("disable") != "1":
                a, b = (self._interpolar(mapa, q) for q in (ini, ini + dur))
                self.avisos["{n} clipe(s) com velocidade variável entraram com a velocidade média."] += 1
                taxa = abs(b - a) / (dur / fps)
                if taxa < 0.01:
                    return a, a + dur / fps, 1.0, False
                return min(a, b), max(a, b), min(100.0, taxa), b < a
        taxa = 1.0
        if p.get("mlt_service") == "timewarp":
            taxa = _num(p.get("warp_speed")) or _num(p.get("resource", "").partition(":")[0]) or 1.0
        elif p.get("mlt_service") == "framebuffer":
            achado = re.search(r"\?(-?[\d.]+)(:\d+)?$", p.get("resource", ""))
            taxa = (_num(achado.group(1)) if achado else 0.0) or 1.0
        v = min(100.0, max(0.01, abs(taxa)))
        if taxa < 0:
            ultimo = self.p.quadros(prod.get("out"), self.p.quadros(p.get("length"), ini + dur) - 1)
            ini = max(0, ultimo - (ini + dur - 1))
        return ini * v / fps, (ini + dur) * v / fps, v, taxa < 0

    @staticmethod
    def _interpolar(mapa: List[Tuple[int, float]], quadro: int) -> float:
        """Valor do mapa no quadro; fora dos pontos segue a inclinação do trecho da ponta."""
        for (a, va), (b, vb) in zip(mapa, mapa[1:]):
            if quadro <= b or (b, vb) == mapa[-1]:
                return va + (vb - va) * (quadro - a) / ((b - a) or 1)
        return mapa[-1][1]

    def _emitir(self, item: dict, kind: str, hide: str, camada: int, janela: Tuple[int, int],
                desligado: bool, db_pista: float, nivel: int) -> List[dict]:
        """Transforma uma `entry` da playlist em clipes, já cortados pela janela visível."""
        ident, pos, ini, dur = item["prod"], item["pos"], item["in"], item["dur"]
        janela = (max(janela[0], item["ini"]), min(janela[1], item["fim"]))
        prod, p = self.p.por_id.get(ident), self.p.props(ident)
        if prod is None:
            self.avisos["{n} clipe(s) apontam para uma mídia que não está no projeto; a posição ficou vazia."] += 1
            return []
        if prod.tag == "tractor":
            return self._abrir_sequencia(item, kind, camada, janela, desligado, db_pista, nivel)

        servico = p.get("mlt_service", "")
        sem_som, sem_imagem = p.get("set.test_audio") == "1", p.get("set.test_image") == "1"
        base = {"camada": camada, "ini": pos, "fim": pos + dur, "effects": [], "texto": None, "still": False,
                "in": 0.0, "out": dur / self.p.fps, "speed": 1.0, "reverse": False,
                "disabled": desligado or (sem_som and sem_imagem), "nome": "", "caminho": ""}
        mestre = self.p.mestres.get(p.get("kdenlive:id", ""), {})
        base["nome"] = p.get("kdenlive:clipname") or mestre.get("kdenlive:clipname") or ""
        caminho = self.p.caminho(p)
        feitos: List[dict] = []
        if servico == "kdenlivetitle":
            texto = _titulo_do_kdenlive(p, self.p)
            if texto is None:  # só imagem, ou texto num arquivo à parte: entra desligado, para ser escrito
                texto = {"texto": base["nome"] or "Título", "subtexto": "", "perdeu": False, "vazio": True,
                         "estilo": {"textCategory": "title", "posX": 0, "posY": 0}}
                base["disabled"] = True
            if texto["perdeu"]:
                self.avisos["{n} título(s) tinham imagem ou forma junto do texto; só o texto entrou."] += 1
            feitos.append({**base, "kind": "text", "texto": texto, "db": 0.0})
        elif not caminho:  # cor sólida ou gerador
            self.contagem["titulos_ignorados"] += 1
            return []
        else:
            base["caminho"] = caminho
            if servico in ("qimage", "pixbuf"):
                base["still"] = True
                if re.search(r"%\d*d|\.all\.", caminho):
                    self.avisos["{n} sequência(s) de imagens entraram como um clipe só."] += 1
            else:
                base["in"], base["out"], base["speed"], base["reverse"] = self._fonte(prod, p, ini, dur)
            so_som = p.get("video_index") == "-1" or (sem_imagem and not sem_som)
            if kind == "audio" or not so_som:
                feitos.append({**base, "kind": kind})
            # Projeto antigo: o clipe na pista de vídeo também toca o som
            if kind == "video" and hide not in ("audio", "both") and not sem_som and not base["still"] \
                    and p.get("audio_index", "-1") != "-1":
                feitos.append({**base, "kind": "audio", "effects": []})
        ignorados, filtros = self.contagem["efeitos_ignorados"], []
        for n, clipe in enumerate(feitos):
            fades, db, visuais = self._efeitos(item["el"], "video" if clipe["kind"] == "text" else clipe["kind"], ini, ini + dur)
            if n == 0:
                ignorados = self.contagem["efeitos_ignorados"]
                filtros = visuais
            clipe["fades"], clipe["db"] = fades, (db or 0.0) + db_pista
        self.contagem["efeitos_ignorados"] = ignorados  # o par vídeo + áudio lê os mesmos filtros
        feitos = [c for c in feitos if self._aparar(c, *janela)]
        for clipe in feitos:
            if filtros and clipe["kind"] != "audio":
                self._imagem(clipe, filtros, p, ini + clipe["ini"] - pos)
        return feitos

    def _aparar(self, clipe: dict, ini: int, fim: int) -> bool:
        """Corta o clipe pela janela; False se não sobra nada."""
        cabeca, cauda = max(0, ini - clipe["ini"]), max(0, clipe["fim"] - fim)
        if clipe["fim"] - cauda <= clipe["ini"] + cabeca:
            return False
        a, b = (cauda, cabeca) if clipe["reverse"] else (cabeca, cauda)
        if clipe["still"] or clipe["texto"]:
            a, b = 0, cabeca + cauda
        clipe["in"] += a * clipe["speed"] / self.p.fps
        clipe["out"] -= b * clipe["speed"] / self.p.fps
        clipe["ini"], clipe["fim"] = clipe["ini"] + cabeca, clipe["fim"] - cauda
        for lado, corte in (("in", cabeca), ("out", cauda)):
            if corte:
                clipe["effects"] = [e for e in clipe["effects"] if e.get("side") != lado]
                if lado in clipe["fades"]:
                    quadros, tipo = clipe["fades"].pop(lado)
                    if quadros > corte:
                        clipe["fades"][lado] = (quadros - corte, tipo)
        return True

    def _abrir_sequencia(self, item, kind, camada, janela, desligado, db_pista, nivel) -> List[dict]:
        ini, dur, zero = item["in"], item["dur"], item["pos"] - item["in"]
        _, db, visuais = self._efeitos(item["el"], kind, ini, ini + dur)
        fades = sum((_props(f).get("kdenlive_id") in _FADES) and _props(f).get("disable") != "1" for f in item["el"].findall("filter"))
        self.contagem["efeitos_ignorados"] += fades + len(visuais)
        if nivel >= _MAX_NIVEIS:
            return []
        dentro = [c for _, c in self.ler_pistas(item["prod"], zero, janela, camada, so=kind, desligado=desligado,
                                                db=db_pista + (db or 0.0), nivel=nivel + 1)]
        # A imagem e o som da mesma sequência são duas entradas do mesmo clipe
        chave = (item["prod"], item["pos"], ini, dur)
        if chave not in self._aninhadas and (dentro or kind == "video"):
            self._aninhadas.add(chave)
            self.contagem["sequencias_abertas" if dentro else "sequencias_vazias"] += 1
        return dentro

    # ── pistas ───────────────────────────────────────────────────────────────
    def _entradas(self, playlist: ET.Element, zero: int) -> List[dict]:
        pos, itens = zero, []
        for el in playlist:
            if el.tag == "blank":
                pos += self.p.quadros(el.get("length"))
            elif el.tag == "entry":
                ident = el.get("producer", "")
                prod, p = self.p.por_id.get(ident), self.p.props(ident)
                attr = prod.attrib if prod is not None else {}
                ini = self.p.quadros(el.get("in"), self.p.quadros(attr.get("in")))
                fim = self.p.quadros(el.get("out"), self.p.quadros(attr.get("out"), self.p.quadros(p.get("length"), 1) - 1))
                if fim == self.p.quadros(p.get("length"), -1):  # arredondamento em fps fracionário: o MLT apara
                    fim -= 1
                dur = fim - ini + 1
                if dur > 0:
                    itens.append({"el": el, "prod": ident, "in": ini, "dur": dur, "pos": pos, "ini": pos, "fim": pos + dur})
                    pos += dur
        return itens

    def _mesclas(self, pista: ET.Element, itens: List[dict], zero: int) -> List[tuple]:
        """Transições entre as duas playlists da pista: apara os dois clipes no corte e devolve os pares."""
        pares = []
        for el in pista.findall("transition"):
            t = _props(el)
            if "internal_added" in t or t.get("disable") == "1":
                continue
            a, b = zero + self.p.quadros(el.get("in")), zero + self.p.quadros(el.get("out"))
            tocam = sorted((i for i in itens if i["pos"] < b and i["pos"] + i["dur"] > a),
                           key=lambda i: (abs(i["pos"] + i["dur"] - b), i["pos"]))
            sai = tocam[0] if tocam else None
            entra = min((i for i in tocam if i is not sai and i["pos"] + i["dur"] >= b),
                        key=lambda i: abs(i["pos"] - a), default=None)
            if sai is None or entra is None:
                continue
            # `out` da transição é o fim (exclusivo) do 1º clipe; mixcut = quanto dele passa do corte
            fim_a = sai["pos"] + sai["dur"]
            depois = min(max(0, int(_num(t.get("kdenlive:mixcut")))), fim_a - entra["pos"])
            corte = fim_a - depois
            sai["fim"], entra["ini"] = min(sai["fim"], corte), max(entra["ini"], corte)
            luma = posixpath.basename(t.get("resource", "").replace("\\", "/"))
            tipo = t.get("kdenlive_id") or t.get("mlt_service", "")
            nome = "dissolve" if tipo in ("luma", "dissolve", "mix") and not luma else f"{tipo} {luma}"
            meia = lambda q: {"rate": 1000.0, "value": q * 1000.0 / self.p.fps}
            pares.append((sai, entra, {"name": nome, "in_offset": meia(corte - entra["pos"]), "out_offset": meia(depois)}))
        return pares

    def ler_pistas(self, seq: str, zero: int, janela: Tuple[int, int], camada: int = 0, *, so: Optional[str] = None,
                   desligado=False, db=0.0, nivel=0) -> List[tuple]:
        """[(nº da pista de origem, clipe)] da sequência. `zero` é o quadro absoluto em que ela começa.

        Em sequência aninhada (`so` = vídeo ou áudio) cada pista interna vai para uma camada acima.
        """
        from src.export.otio_import import _aplicar_transicao

        raiz, saida, ordem = self.p.por_id[seq], [], 0
        por_faixa: Dict[int, List[dict]] = {}
        db += self._efeitos_da_pista(raiz)
        pistas = self.pistas_da_sequencia(seq)
        for pista in reversed(pistas) if so == "audio" else pistas:
            if so and pista["kind"] != so:
                continue
            db_pista = db + self._efeitos_da_pista(pista["el"])
            muda = desligado or pista["muda"]
            itens = [i for pl in pista["playlists"] for i in self._entradas(pl, zero)]
            pares = self._mesclas(pista["el"], itens, zero) if len(pista["playlists"]) > 1 else []
            feitos = {id(i): self._emitir(i, pista["kind"], pista["hide"], camada + (ordem if so else 0), janela,
                                          muda, db_pista, nivel) for i in itens}
            for sai, entra, item in pares:
                for kind in ("video", "audio"):
                    a = next((c for c in feitos[id(sai)] if c["fim"] == sai["fim"] and c["kind"] in (kind, "text")), None)
                    b = next((c for c in feitos[id(entra)] if c["ini"] == entra["ini"] and c["kind"] in (kind, "text")), None)
                    if kind == "audio" and pista["kind"] == "video" and "audio" not in {c["kind"] for c in (a, b) if c}:
                        continue
                    self._transicao(item, a, b, kind, _aplicar_transicao)
            if pista["muda"] and not nivel and itens:
                self.pistas_mudas.append(pista["nome"] or pista["id"])
            clipes = [c for i in itens for c in feitos[id(i)]]
            por_faixa[pista["faixa"]] = clipes
            saida.extend((pista["n"], c) for c in clipes)
            ordem += 1
        if so != "audio":  # composições entre pistas (dissolver, transformar...) postas à mão
            for el in raiz.findall("transition"):
                t = _props(el)
                if "internal_added" not in t and t.get("disable") != "1":
                    virou = self._composicao(el, t, zero, por_faixa.get(int(_num(t.get("b_track"), -1)), []))
                    self.contagem["ajustes_de_imagem" if virou else "efeitos_ignorados"] += 1
        return saida

    def _composicao(self, el: ET.Element, t: Dict[str, str], zero: int, clipes: List[dict]) -> bool:
        """Composição que só faz a pista de cima surgir ou sumir vira fade do clipe dela."""
        rects = [r for _, r in imagem.ler_pontos(t.get("geometry", ""), self.p.quadros, (100, 100))]
        if t.get("mlt_service") != "composite" or t.get("luma") or len(rects) != 2 or any(r[:4] != [0, 0, 100, 100] for r in rects):
            return False
        a, b = zero + self.p.quadros(el.get("in")), zero + self.p.quadros(el.get("out"))
        for (de, para), lado in (((0, 100), "in"), ((100, 0), "out")):
            if [r[4:5] for r in rects] == [[de], [para]]:
                for c in clipes:
                    encosta = abs(c["ini"] - a) <= 1 if lado == "in" else abs(c["fim"] - 1 - b) <= 1
                    if c["kind"] != "audio" and encosta and lado not in c["fades"]:
                        c["fades"][lado] = (min(b - a, c["fim"] - c["ini"]), "video_cross_dissolve")
                        return True
        return False

    def _transicao(self, item, a, b, kind, aplicar) -> None:
        textos = [c for c in (a, b) if c and c["texto"]]
        if not textos:
            aplicar(item, a, b, kind, self.contagem)
            for clipe, lado in ((a, "out"), (b, "in")):
                if clipe:
                    clipe["fades"].pop(lado, None)
            return
        # Título não aceita `crossfade`: cada lado aparece ou some na sua metade
        self.contagem["transicoes"] += 1
        for clipe, lado, chave in ((a, "out", "in_offset"), (b, "in", "out_offset")):
            quadros = round(item[chave]["value"] * self.p.fps / 1000.0)
            if clipe and quadros:
                clipe["fades"][lado] = (quadros, "video_cross_dissolve")

    def pistas_da_sequencia(self, seq: str) -> List[Dict[str, Any]]:
        """Pistas de baixo para cima, já com o número do Kdenlive (A1 é a colada no vídeo)."""
        pistas = []
        for faixa, t in enumerate(self.p.por_id[seq].findall("track")):
            ident = t.get("producer", "")
            el, p = self.p.por_id.get(ident), self.p.props(ident)
            if el is None or el.tag not in ("tractor", "playlist") or ident.startswith("black"):
                continue
            filhas = el.findall("track") if el.tag == "tractor" else []
            listas = [self.p.por_id[f.get("producer")] for f in filhas if f.get("producer") in self.p.por_id] if filhas else [el]
            esconde = {t.get("hide") or ""} | ({f.get("hide") or "" for f in filhas[:1]})
            hide = "both" if "both" in esconde or {"video", "audio"} <= esconde else max(esconde)
            audio = p.get("kdenlive:audio_track") == "1" or any(_props(x).get("kdenlive:audio_track") == "1" for x in listas) \
                or (el.tag == "playlist" and hide == "video")
            pistas.append({"n": len(pistas), "faixa": faixa, "el": el, "playlists": listas, "kind": "audio" if audio else "video", "hide": hide,
                           "muda": hide in ("both", "audio" if audio else "video"), "nome": p.get("kdenlive:track_name", "").strip()})
        for kind, letra, lista in (("audio", "A", reversed(pistas)), ("video", "V", pistas)):
            for numero, pista in enumerate((q for q in lista if q["kind"] == kind), start=1):
                pista["id"] = f"{letra}{numero}"
        return pistas


def _montar_pistas(origem: List[dict], clipes: List[tuple]) -> List[Dict[str, Any]]:
    """Dá pista a cada clipe: a de origem e, se preciso, extras (títulos, aninhadas, som do vídeo)."""
    grupos: Dict[tuple, List[dict]] = {}
    for n, c in clipes:
        grupos.setdefault((n, c["kind"], c["camada"]), []).append(c)
    numeros = {letra: sum(p["id"][0] == letra for p in origem) for letra in "VA"} | {"T": 0}
    videos: List[dict] = []
    audios: List[dict] = []
    for pista in origem:
        # "V4 (Créditos)" e "V1 - entrevistas": o editor já mostra o número ao lado do nome
        nome = re.sub(rf"^{pista['id']}(?![0-9A-Za-z])[\s:.–—-]*", "", pista["nome"])
        nome = nome[1:-1] if re.fullmatch(r"\([^()]*\)", nome) else nome
        propria = {"id": pista["id"], "kind": pista["kind"],
                   "name": nome or f"{'Áudio' if pista['kind'] == 'audio' else 'Vídeo'} {pista['id'][1:]}"}
        minhas = {k: v for k, v in grupos.items() if k[0] == pista["n"]}
        if minhas and all(k[1] == "text" for k in minhas):  # pista só de títulos continua a mesma
            propria["kind"] = "text"
        saidas = [propria]
        ocupada = False
        # Mídia antes do texto da mesma camada; o som de clipe de vídeo vai para as pistas de áudio
        for (_, kind, camada), do_grupo in sorted(minhas.items(), key=lambda g: (g[0][2], g[0][1] == "text")):
            fileiras: List[List[dict]] = []
            for c in sorted(do_grupo, key=lambda c: c["ini"]):
                vaga = next((f for f in fileiras if f[-1]["fim"] <= c["ini"]), None)
                if vaga is None:
                    fileiras.append(vaga := [])
                vaga.append(c)
            for fileira in fileiras:
                destino = propria
                if kind != propria["kind"] or ocupada:
                    letra = {"video": "V", "audio": "A", "text": "T"}[kind]
                    numeros[letra] += 1
                    motivo = "títulos" if kind == "text" else "som" if kind != pista["kind"] else "aninhada" if camada else "sobreposta"
                    destino = {"id": f"{letra}{numeros[letra]}", "kind": kind, "name": f"{propria['name']} · {motivo}"}
                    (audios if kind == "audio" and pista["kind"] == "video" else saidas).append(destino)
                else:
                    ocupada = True
                for c in fileira:
                    c["track"] = destino["id"]
        if pista["kind"] == "audio":
            audios[:0] = saidas  # de baixo para cima no arquivo: a última é a A1
        else:
            videos.extend(saidas)
    prontas = [*reversed(videos), *audios]
    for ordem, pista in enumerate(prontas, start=1):
        pista["order"] = ordem
    return prontas


def _finalizar(c: dict, fps: float, contagem: Counter) -> Dict[str, Any]:
    """Clipe interno (em quadros) no formato da IR."""
    inicio, dur = round(c["ini"] / fps, 6), (c["fim"] - c["ini"]) / fps
    fades = {lado: (q / fps, tipo) for lado, (q, tipo) in c["fades"].items()}
    contagem["efeitos_convertidos"] += len(fades)
    if c["texto"]:
        t = c["texto"]
        clipe = titulo(t["texto"], c["track"], inicio, dur, t["subtexto"], **t["estilo"])
        clipe["source_name"] = c["nome"]
        clipe["semQuebra"] = True  # o título do Kdenlive só muda de linha onde a pessoa mandou
        if t.get("vazio"):
            clipe["conferir"] = True
        if fades:
            entra, sai = fades.get("in", (0.0, ""))[0], fades.get("out", (0.0, ""))[0]
            encolhe = min(1.0, dur / (entra + sai))
            pontos = ([(0.0, 0.0), (entra * encolhe, 1.0)] if entra else []) + ([(dur - sai * encolhe, 1.0), (dur, 0.0)] if sai else [])
            clipe["keyframes"] = {"opacity": [{"time_offset_s": round(q, 3), "value": v, "easing": "linear"} for q, v in pontos]}
    else:
        efeitos = list(c["effects"])
        for lado, (duracao, tipo) in fades.items():
            curva = {"curve": "equal_power", "tension": 0} if tipo == "audio_crossfade" else {}
            efeitos.append({"type": "crossfade", "side": lado, "duration_s": round(duracao, 6), "disabled": False,
                            "transitionType": tipo, **curva})
        if c["kind"] == "audio" and c["db"]:
            efeito, limitado = efeito_de_volume(c["db"])
            contagem["volume_limitado"] += limitado
            if efeito:
                contagem["efeitos_convertidos"] += 1
                efeitos.append(efeito)
        clipe = {
            "media_path": c["caminho"], "media_name": posixpath.basename(c["caminho"]) or c["nome"] or "Clipe sem nome",
            "in": round(max(0.0, c["in"]), 6), "out": round(c["out"], 6), "track": c["track"], "timeline_start": inicio,
            "still": c["still"], "effects": efeitos, "source_name": c["nome"],
        }
        if abs(c["speed"] - 1.0) > 1e-6:
            clipe["speed"] = c["speed"]
        if c["reverse"]:
            clipe["reverse"] = True
    if c["disabled"]:
        clipe["disabled"] = True
    return clipe


def _guias(proj: _Projeto, seq: str) -> List[Dict[str, Any]]:
    """Guias da sequência. Antes do 22.12 ficam no projeto, em JSON ou em `kdenlive:guide.<segundos>`."""
    caixa = proj.caixa
    cores = {int(_num(c.get("index"))): c.get("color") for c in _json(caixa.get("kdenlive:docproperties.guidesCategories"))}
    saida = []
    for g in _json(proj.props(seq).get("kdenlive:sequenceproperties.guides") or caixa.get("kdenlive:docproperties.guides")):
        tipo, dura = int(_num(g.get("type"))), _num(g.get("duration"))
        cor = cores.get(tipo) or (_CORES_GUIA[tipo] if 0 <= tipo < len(_CORES_GUIA) else COR_MARCADOR)
        saida.append(marcador(_num(g.get("pos")) / proj.fps, g.get("comment", ""),
                              f"Trecho de {dura / proj.fps:.1f} s".replace(".", ",") if dura > 0 else "", cor))
    for nome, texto in caixa.items():
        if nome.startswith("kdenlive:guide."):
            saida.append(marcador(_num(nome.split(".", 1)[1]), texto, cor=_CORES_GUIA[0]))
    return sorted(saida, key=lambda m: m["tempo_s"])


def _legendas(proj: _Projeto, p: Dict[str, str], arquivos: List[Tuple[str, str]], pistas: List[dict],
              clipes: List[dict], avisos: List[str]) -> int:
    """Põe os arquivos de legenda em pistas de texto no topo; devolve quantas legendas entraram.

    O projeto só guarda o nome do arquivo. Havendo mais de um, o que não estava em uso entra desligado.
    """
    lista = {posixpath.basename(str(i.get("file", "")).replace("\\", "/")): i for i in _json(p.get("kdenlive:sequenceproperties.subtitlesList"))}
    if not arquivos:
        if lista:
            avisos.append(f"As legendas ficam em outro arquivo ({', '.join(lista)}), na pasta do projeto. Para trazê-las, solte esse arquivo aqui.")
        return 0
    deste = [a for a in arquivos if a[0] in lista] or arquivos
    ativo = int(_num(p.get("kdenlive:sequenceproperties.kdenlive:activeSubtitleIndex")))
    em_uso = next((n for n, _ in deste if n in lista and int(_num(lista[n].get("id"))) == ativo), deste[0][0])
    novas, total, perderam = [], 0, 0
    for nome, texto in deste:
        lidas, sem_formato = ler_legendas(nome, texto, proj.altura, proj.fps)
        perderam += sem_formato
        if not lidas:
            avisos.append(f"O arquivo de legenda {nome} não tem nenhuma fala.")
        fileiras: List[float] = []  # onde termina cada pista; falas ao mesmo tempo vão para outra
        ids: List[str] = []
        for c in lidas:
            n = next((i for i, fim in enumerate(fileiras) if fim <= c["timeline_start"] + 1e-6), len(fileiras))
            if n == len(fileiras):
                fileiras.append(0.0)
                ids.append(f"T{sum(q['id'][0] == 'T' for q in pistas) + len(novas) + 1}")
                titulo_pista = "Legendas" if len(deste) == 1 else f"Legendas · {lista.get(nome, {}).get('name') or nome}"
                novas.append({"id": ids[n], "kind": "text", "name": titulo_pista + (f" {n + 1}" if n else "")})
            fileiras[n] = c["timeline_start"] + c["out"]
            c["track"] = ids[n]
            if nome != em_uso:
                c["disabled"] = True
        clipes.extend(lidas)
        total += len(lidas)
    if perderam:
        avisos.append(f"{perderam} legenda(s) tinham itálico, cor ou posição dentro do texto; entrou o texto com o estilo geral.")
    pistas[:0] = novas
    for ordem, pista in enumerate(pistas, start=1):
        pista["order"] = ordem
    return total


def parse_kdenlive_text(texto: str, legendas: Optional[List[Tuple[str, str]]] = None) -> Dict[str, Any]:
    """Converte o texto de um .kdenlive na IR do importador (mesma forma do OTIO).

    `legendas`: (nome, texto) dos arquivos .ass/.srt que ficam ao lado do projeto.
    """
    if "<!ENTITY" in texto.upper():
        raise ValueError("Este .kdenlive declara entidades externas e não será lido.")
    try:
        raiz = ET.fromstring(texto)
    except ET.ParseError as e:
        raise ValueError(f"O .kdenlive está incompleto ou corrompido ({e}).")
    if raiz.tag != "mlt":
        raise ValueError("Este arquivo não é um projeto do Kdenlive.")
    proj = _Projeto(raiz)
    seq = proj.sequencia_ativa()
    leitor = _Leitor(proj)
    origem = leitor.pistas_da_sequencia(seq) if seq else []
    if not origem:
        raise ValueError("O projeto do Kdenlive não tem nenhuma timeline com pistas.")
    clipes = leitor.ler_pistas(seq, 0, (0, 10 ** 12))

    # Transição cujo par ficou fora da janela de uma sequência aninhada
    pares = Counter(e["transitionId"] for _, c in clipes for e in c["effects"] if e.get("transitionId"))
    for _, c in clipes:
        c["effects"] = [e for e in c["effects"] if not e.get("transitionId") or pares[e["transitionId"]] > 1]

    pistas = _montar_pistas(origem, clipes)
    prontos = [_finalizar(c, proj.fps, leitor.contagem) for _, c in clipes]

    avisos = [t.replace("{n}", str(n)) for t, n in leitor.avisos.items()]
    p = proj.props(seq)
    nome = p.get("kdenlive:clipname", "").strip()
    outras = [proj.props(i).get("kdenlive:clipname") or "sem nome" for i in proj.sequencias() if i != seq]
    if outras:
        avisos.insert(0, f"O projeto tem {len(outras) + 1} sequências; entrou a que estava aberta, '{nome}'. "
                         f"Fora: {', '.join(outras[:6])}{'…' if len(outras) > 6 else ''}.")
    if leitor.pistas_mudas:
        avisos.append(f"Pistas mudas ou ocultas no Kdenlive entram com os clipes desativados: {', '.join(leitor.pistas_mudas)}.")
    leitor.contagem["legendas"] = _legendas(proj, p, legendas or [], pistas, prontos, avisos)
    return {
        # Com uma sequência só o nome dela é genérico ("Sequence 1"): vale o do arquivo
        "name": nome if outras and nome else "Timeline Importada",
        "fps": proj.fps, "width": proj.largura, "height": proj.altura,
        "tracks": pistas, "clips": prontos, "markers": _guias(proj, seq),
        "warnings": avisos, "contagem": {k: v for k, v in leitor.contagem.items() if v},
    }
