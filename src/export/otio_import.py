"""Importador de Timelines: o caminho inverso do exportador OTIO/XML/EDL.

Recebe um arquivo de timeline de um NLE externo (Kdenlive, Premiere, Resolve,
Final Cut) ou gerado pelo próprio CapIAu e recria a timeline no banco no formato
v2 multipista (tracks + clips com posição absoluta), religando cada clipe à
mídia já ingerida no projeto.

Arquitetura espelha o export (otio_export.py):

* `.otio` é JSON puro — parseado nativamente com a stdlib, SEM depender do
  pacote 'opentimelineio' (que não tem wheel para o Python 3.14). Assim o
  import funciona em qualquer ambiente onde o app roda.
* `.fcpxml` (Final Cut atual) tem leitor próprio em fcpxml_import.py, também stdlib.
* `.xml` (FCP7) e `.edl` (CMX 3600) exigem os adaptadores do OTIO: se o
  'opentimelineio' estiver importável, converte em processo; senão delega por
  subprocesso ao venv 3.12 de data/venv312 (mesmo worker do export).

Mídia externa nunca é copiada nem ingerida aqui. Clipes cujo arquivo não
corresponde a nenhuma mídia do banco são reportados como `missing_media`; com
`manter_offline=True` (painel Importar timeline) eles entram como bloco offline
na posição original e `religar_offline` os liga à mídia quando ela chegar.
"""
import json
import os
import re
import sqlite3
import subprocess
import sys
import uuid
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from src.export.ir_timeline import efeito_de_volume, marcadores_do_editor
from src.export.marcadores_titulos import (
    aplicar_fade, marcador_do_otio, sem_repetidos, separar_titulos, titulos_do_gerador,
)

# Import opcional — mesma estratégia do export: sem o pacote, .otio continua
# funcionando (parse nativo) e xml/edl passam a usar o worker do venv 3.12.
try:
    import opentimelineio as otio
    OTIO_AVAILABLE = True
except ImportError:
    otio = None
    OTIO_AVAILABLE = False

_REPO_ROOT = Path(__file__).resolve().parents[2]

# Formatos aceitos no endpoint de importação
_MAX_ANINHAMENTO = 8
SUPPORTED_EXTENSIONS = [".otio", ".xml", ".edl", ".fcpxml", ".kdenlive"]

# Rótulos de pista gravados pelo nosso export ("{track_id} {name}") e usados
# pelos NLEs que preservam nomes. "V1", "A2", "T1" e "AI" viram IDs; o resto vira nome.
_TRACK_LABEL_RE = re.compile(r"^((?:V|A|T)\d{1,2}|AI)(?:\s+(.*))?$")

_DEFAULT_FPS = 24.0
_DEFAULT_WIDTH = 1920
_DEFAULT_HEIGHT = 1080


# ─────────────────────────────────────────────────────────────────────────────
# Helpers de tempo (RationalTime no JSON do OTIO: {"OTIO_SCHEMA": "...",
# "rate": float, "value": float})
# ─────────────────────────────────────────────────────────────────────────────

def _rt_seconds(rt: Optional[Dict[str, Any]]) -> Optional[float]:
    """Converte um RationalTime do JSON OTIO em segundos."""
    if not isinstance(rt, dict):
        return None
    try:
        value = float(rt.get("value", 0.0))
        rate = float(rt.get("rate", 0.0) or 0.0)
    except (TypeError, ValueError):
        return None
    if rate <= 0:
        rate = _DEFAULT_FPS
    return value / rate


def _rt_rate(rt: Optional[Dict[str, Any]]) -> Optional[float]:
    if not isinstance(rt, dict):
        return None
    try:
        rate = float(rt.get("rate", 0.0))
    except (TypeError, ValueError):
        return None
    return rate if rate > 0 else None


def _range_duration(trange: Optional[Dict[str, Any]]) -> Optional[float]:
    if not isinstance(trange, dict):
        return None
    return _rt_seconds(trange.get("duration"))


def _range_start_rate(trange: Optional[Dict[str, Any]]) -> Optional[float]:
    if not isinstance(trange, dict):
        return None
    return _rt_rate(trange.get("start_time"))


def _target_url_to_path(target_url: str) -> str:
    """Converte o target_url de uma referência em caminho local absoluto.

    O nosso export grava caminho posix simples (`D:/.../clipe.mp4`) — volta
    igual. Ferramentas externas costumam gravar URI (`file:///D:/a%20b/c.mp4`);
    nesse caso decodifica o percent-encoding e remove o `file://`. URIs relativas
    (sem esquema, começando com `/`) são devolvidas como estão.
    """
    url = str(target_url or "").strip()
    if not url:
        return ""
    lowered = url.lower()
    if lowered.startswith("file:"):
        from urllib.parse import unquote, urlparse
        parsed = urlparse(url)
        path = unquote(parsed.path or "")
        # file:///D:/... -> parsed.path = "/D:/...": tira a barra inicial
        if re.match(r"^/[A-Za-z]:/", path):
            path = path[1:]
        # Variante não-canônica file://D:/... (drive no netloc)
        if parsed.netloc and re.match(r"^[A-Za-z]:$", parsed.netloc):
            path = f"{parsed.netloc}{path}"
        return Path(path).as_posix()
    return Path(url).as_posix()


# ─────────────────────────────────────────────────────────────────────────────
# Parse do JSON OTIO → IR (representação intermediária, formato interno v2)
# ─────────────────────────────────────────────────────────────────────────────

def parse_otio_text(text: str) -> Dict[str, Any]:
    return parse_otio_dict_to_ir(json.loads(text))


def parse_otio_dict_to_ir(data: Dict[str, Any]) -> Dict[str, Any]:
    """Converte o dicionário JSON de uma Timeline OTIO na IR interna.

    IR produzida (formato v2 + referências de mídia ainda não resolvidas):
    {
      "name", "fps", "width", "height",
      "tracks": [{id, name, kind, order}],   # order alto = mais abaixo na tela
      "clips":  [{media_path, media_name, in, out, track, timeline_start,
                  still, effects, source_name}],
      "markers": [...],                      # ver ir_timeline.marcador
      "warnings": [...]
    }
    """
    if not isinstance(data, dict):
        raise ValueError("Conteúdo OTIO inválido: raiz não é um objeto.")

    schema = str(data.get("OTIO_SCHEMA", ""))
    warnings: List[str] = []

    # Algumas ferramentas exportam uma coleção com várias timelines dentro;
    # usamos a primeira Timeline encontrada.
    if schema.startswith("SerializableCollection"):
        children = data.get("children") or []
        first_tl = next((c for c in children if str(c.get("OTIO_SCHEMA", "")).startswith("Timeline")), None)
        if first_tl is None:
            raise ValueError("A coleção OTIO não contém nenhuma Timeline.")
        if len(children) > 1:
            warnings.append(f"A coleção tinha {len(children)} timelines; apenas a primeira foi importada.")
        data = first_tl
        schema = str(data.get("OTIO_SCHEMA", ""))

    if not schema.startswith("Timeline"):
        raise ValueError(f"Arquivo não contém uma Timeline OpenTimelineIO (schema: '{schema or '?'}').")

    name = str(data.get("name") or "").strip() or "Timeline Importada"
    metadata = data.get("metadata") or {}
    capiau_meta = metadata.get("capiau") or {}

    rates_counter: Counter = Counter()
    contagem: Counter = Counter()  # transicoes, efeitos_ignorados, titulos_ignorados
    marcadores: List[Dict[str, Any]] = []
    width, height = _dimensoes(metadata, capiau_meta)

    stack = data.get("tracks") or {}
    raw_tracks = stack.get("children") or []
    n_tracks = max(1, len(raw_tracks))

    ir_tracks: List[Dict[str, Any]] = []
    ir_clips: List[Dict[str, Any]] = []
    used_ids = set()

    video_seq = [0]
    audio_seq = [0]

    def _next_track_id(kind: str) -> str:
        prefix = "A" if kind == "audio" else "V"
        seq = audio_seq if kind == "audio" else video_seq
        while True:
            seq[0] += 1
            tid = f"{prefix}{seq[0]}"
            if tid not in used_ids:
                return tid

    extras: List[Tuple[int, str, str, List[List[Dict[str, Any]]]]] = []
    # Pilha com o áudio primeiro (Kdenlive): o A1 é o último áudio, colado no vídeo.
    tipos = ["audio" if str(t.get("kind") or "").lower() == "audio" else "video" for t in raw_tracks]
    audio_sem_rotulo = sum(1 for t, k in zip(raw_tracks, tipos)
                           if k == "audio" and not _TRACK_LABEL_RE.match(str(t.get("name") or "").strip()))
    numeros_audio = list(range(1, audio_sem_rotulo + 1))
    if "video" in tipos and tipos[0] == "audio":
        numeros_audio.reverse()

    for idx, child in enumerate(raw_tracks):
        child_schema = str(child.get("OTIO_SCHEMA", ""))

        # Stack aninhado dentro do Stack principal (raro): achata best-effort.
        items: List[Dict[str, Any]] = []
        track_kind_raw = "Video"
        track_label = ""
        if child_schema.startswith("Track"):
            items = child.get("children") or []
            track_kind_raw = str(child.get("kind") or "Video")
            track_label = str(child.get("name") or "").strip()
        elif child_schema.startswith(("Stack", "Sequence")):
            nested = child.get("children") or []
            for sub in nested:
                if str(sub.get("OTIO_SCHEMA", "")).startswith("Track"):
                    items.extend(sub.get("children") or [])
                    if not track_label:
                        track_label = str(sub.get("name") or "").strip()
                    if str(sub.get("kind") or "").lower() == "audio":
                        track_kind_raw = "Audio"
                else:
                    items.append(sub)
            warnings.append("Stack aninhado foi achatado em uma única pista (best-effort).")
        else:
            continue

        kind = "audio" if track_kind_raw.lower() == "audio" else "video"

        match = _TRACK_LABEL_RE.match(track_label)
        if match and match.group(1).startswith("T") and not any(
                ((i.get("metadata") or {}).get("capiau") or {}).get("type") == "text" for i in items):
            match = None  # "T1" só é pista de texto quando o arquivo é do Talho
        if match:
            tid = match.group(1)
            tname = (match.group(2) or "").strip() or tid
        else:
            tid = f"A{numeros_audio.pop(0)}" if kind == "audio" and numeros_audio else _next_track_id(kind)
            tname = track_label
        while tid in used_ids:
            tid = f"{tid}x"
        used_ids.add(tid)
        if not tname or tname in (tid, "V", "A"):  # sem nome próprio no arquivo
            tname = f"{'Áudio' if kind == 'audio' else 'Vídeo'} {re.sub(r'[^0-9]', '', tid) or ''}".strip()

        # Espelho do export: filhos do OTIO vão do fundo (order alto) pro topo.
        order = n_tracks - idx
        ir_tracks.append({"id": tid, "name": tname, "kind": kind, "order": order})
        if ((child.get("metadata") or {}).get("capiau") or {}).get("hidden"):
            ir_tracks[-1]["hidden"] = True

        # Camada 0 é a própria pista; as demais só existem se houver sequência aninhada.
        camadas: List[List[Dict[str, Any]]] = [[]]
        _ler_itens(items, kind, tid, 0.0, (0.0, float("inf")), 0, camadas, rates_counter, warnings, contagem,
                   marcadores, (width, height))
        _ler_marcadores(child, marcadores)
        if kind == "video" and camadas[0] and all(c.get("type") == "text" for c in camadas[0]):
            ir_tracks[-1]["kind"] = "text"
            if tname.startswith("Vídeo ") and not track_label.startswith("Vídeo"):
                ir_tracks[-1]["name"] = tname.replace("Vídeo", "Títulos", 1)
        ir_clips.extend(camadas[0])
        extras.append((len(ir_tracks) - 1, kind, tname, camadas[1:]))

    # Pistas extras nascem depois de todas, para não tomar o número das que o arquivo nomeia.
    for posicao, kind, tname, camadas in reversed(extras):
        for camada in reversed([c for c in camadas if c]):
            tid = _next_track_id(kind)
            used_ids.add(tid)
            for clipe in camada:
                clipe["track"] = tid
            ir_clips.extend(camada)
            ir_tracks.insert(posicao + 1, {"id": tid, "name": f"{tname} (aninhada)", "kind": kind, "order": 0})

    _ordenar_pistas(ir_tracks)

    fps = _DEFAULT_FPS
    global_start = data.get("global_start_time")
    if rates_counter:
        fps = rates_counter.most_common(1)[0][0]
    elif _rt_rate(global_start):
        fps = _rt_rate(global_start)

    # Marcador da timeline conta do início dela; quem grava o timecode (01:00:00:00) é descontado.
    tc_inicial = _rt_seconds(global_start) or 0.0
    fim = max((c["timeline_start"] + (c["out"] - c["in"]) / (c.get("speed") or 1.0) for c in ir_clips), default=0.0)
    da_timeline: List[Dict[str, Any]] = []
    _ler_marcadores(stack, da_timeline)
    for m in da_timeline:
        if tc_inicial > 0 and m["tempo_s"] >= tc_inicial - 1e-6 and m["tempo_s"] > fim:
            m["tempo_s"] = round(max(0.0, m["tempo_s"] - tc_inicial), 6)

    return {
        "name": name,
        "fps": float(fps),
        "width": width,
        "height": height,
        "tracks": sorted(ir_tracks, key=lambda t: t["order"]),
        "clips": ir_clips,
        "markers": sem_repetidos([*da_timeline, *marcadores], fps),
        "warnings": warnings,
        "contagem": dict(contagem),
    }


def _ler_marcadores(
    item: Dict[str, Any], destino: List[Dict[str, Any]], inicio: float = 0.0, dur: float = float("inf"),
    janela: Tuple[float, float] = (0.0, float("inf")), fonte: Tuple[float, float] = (0.0, 0.0),
    velocidade: float = 1.0, reverso: bool = False,
) -> None:
    """Converte os marcadores de um item para o tempo da timeline e junta em `destino`.

    No clipe, o marcador está no tempo da MÍDIA. `fonte` é (início do trecho usado, timecode
    do 1º quadro do arquivo). O que ficou fora do trecho ou da `janela` também não aparece no
    editor de origem e é descartado.
    """
    comeco, base = fonte
    for m in item.get("markers") or []:
        faixa = (m or {}).get("marked_range") or {}
        tempo = _rt_seconds(faixa.get("start_time"))
        if tempo is None:
            continue
        # O XML do Premiere já conta do 1º quadro do arquivo; o OTIO usa o timecode.
        if base and "fcp_xml" not in (m.get("metadata") or {}):
            tempo -= base
        local = (tempo - comeco) / velocidade
        if not -1e-6 <= local < dur - 1e-6:
            continue
        if reverso:
            local = min(dur - local, dur - 1.0 / (_rt_rate(faixa.get("start_time")) or _DEFAULT_FPS))
        if janela[0] - 1e-6 <= inicio + local < janela[1] - 1e-6:
            destino.append(marcador_do_otio(m, inicio + local))


def _ler_itens(
    items: List[Dict[str, Any]], kind: str, track_id: str, inicio: float, janela: Tuple[float, float],
    camada: int, camadas: List[List[Dict[str, Any]]],
    rates_counter: Counter, warnings: List[str], contagem: Counter,
    marcadores: List[Dict[str, Any]], quadro: Tuple[int, int], nivel: int = 0,
) -> float:
    """Lê os itens de uma pista em sequência e devolve onde ela termina.

    Sequência aninhada (Premiere) e clipe composto (Resolve) são abertos nos clipes que
    os formam, cortados pela `janela` visível. A 1ª pista interna fica na mesma camada;
    as de cima vão para `camadas` extras. O espaço conta sempre: um item que não vira
    clipe não pode puxar os seguintes.
    """
    playhead_s = inicio
    entradas: Dict[int, Dict[str, Any]] = {}  # índice do item -> clipe da IR
    titulos: Dict[int, List[Dict[str, Any]]] = {}  # idem, para os clipes de texto (um por camada)
    transicoes: List[int] = []
    for pos, item in enumerate(items):
        item_schema = str(item.get("OTIO_SCHEMA", ""))
        faixa = item.get("source_range")

        if item_schema.startswith("Gap"):
            rate = _range_start_rate(faixa)
            if rate:
                rates_counter[rate] += 1
            dur = _range_duration(faixa) or 0.0
            _ler_marcadores(item, marcadores, playhead_s, dur, janela, (_rt_seconds((faixa or {}).get("start_time")) or 0.0, 0.0))
            playhead_s += dur
        elif item_schema.startswith("Transition"):
            transicoes.append(pos)
        elif item_schema.startswith(("Stack", "Track", "Sequence")):
            if item_schema.startswith("Stack"):
                internas = [t for t in item.get("children") or []
                            if ("audio" if str(t.get("kind") or "").lower() == "audio" else "video") == kind]
            else:
                internas = [item]
            dur = _range_duration(faixa)
            comeco = _rt_seconds((faixa or {}).get("start_time")) or 0.0
            fim = playhead_s + dur if dur is not None else float("inf")
            visivel = (max(janela[0], playhead_s), min(janela[1], fim))
            antes, termino = sum(map(len, camadas)), playhead_s
            if nivel < _MAX_ANINHAMENTO:
                for n, interna in enumerate(internas):
                    while len(camadas) <= camada + n:
                        camadas.append([])
                    termino = max(termino, _ler_itens(
                        interna.get("children") or [], kind, track_id, playhead_s - comeco, visivel,
                        camada + n, camadas, rates_counter, warnings, contagem, marcadores, quadro, nivel + 1))
                    _ler_marcadores(interna, marcadores, playhead_s, dur if dur is not None else float("inf"),
                                    visivel, (comeco, 0.0))
            if item_schema.startswith("Stack"):
                _ler_marcadores(item, marcadores, playhead_s, dur if dur is not None else float("inf"), visivel, (comeco, 0.0))
            contagem["sequencias_abertas" if sum(map(len, camadas)) > antes else "sequencias_vazias"] += 1
            if _velocidade(item, Counter())[0] != 1.0:
                warnings.append(f"'{item.get('name') or 'Sequência aninhada'}' tinha velocidade alterada; entrou em 1x.")
            playhead_s = fim if dur is not None else termino
        elif item_schema.startswith("Clip"):
            clip_entry = _clip_from_otio(item, track_id, playhead_s, rates_counter, warnings, contagem, kind, quadro)
            if clip_entry is None:
                continue
            dur = clip_entry.pop("_duracao_s")
            _ler_marcadores(item, marcadores, playhead_s, dur, janela, clip_entry.pop("_fonte"),
                            clip_entry.get("speed") or 1.0, bool(clip_entry.get("reverse")))
            playhead_s += dur
            lidos = clip_entry.pop("_titulos", None) or [clip_entry]
            if clip_entry.pop("_fora", False):
                continue
            lidos = [c for c in lidos if _aparar(c, janela)]
            camadas[camada].extend(lidos)
            if lidos and lidos[0].get("type") == "text":
                titulos[pos] = lidos
            elif lidos:
                entradas[pos] = lidos[0]

    for pos in transicoes:
        _aplicar_transicao(items[pos], entradas.get(pos - 1), entradas.get(pos + 1), kind, contagem)
        duracao = (_rt_seconds(items[pos].get("in_offset")) or 0.0) + (_rt_seconds(items[pos].get("out_offset")) or 0.0)
        for vizinho, lado in ((pos - 1, "out"), (pos + 1, "in")):
            for clipe in titulos.get(vizinho, []) if duracao > 0 else []:
                aplicar_fade(clipe, lado, duracao)
        if duracao > 0 and pos - 1 not in entradas and pos + 1 not in entradas and (pos - 1 in titulos or pos + 1 in titulos):
            contagem["transicoes"] += 1
    return playhead_s


def _aparar(clipe: Dict[str, Any], janela: Tuple[float, float]) -> bool:
    """Corta o clipe pela janela da sequência que o contém; False se não sobra nada."""
    velocidade = clipe.get("speed") or 1.0
    ini = clipe["timeline_start"]
    fim = ini + (clipe["out"] - clipe["in"]) / velocidade
    a, b = max(ini, janela[0]), min(fim, janela[1])
    if b - a <= 1e-4:
        return False
    if a > ini + 1e-6 or b < fim - 1e-6:
        cabeca, cauda = (a - ini) * velocidade, (fim - b) * velocidade
        if clipe.get("reverse"):
            cabeca, cauda = cauda, cabeca
        clipe["in"], clipe["out"] = round(clipe["in"] + cabeca, 6), round(clipe["out"] - cauda, 6)
        clipe["timeline_start"] = round(a, 6)
        if clipe.get("type") == "text":  # texto não tem mídia: o trecho começa sempre em zero
            clipe["in"], clipe["out"] = 0.0, round(clipe["out"] - clipe["in"], 6)
    return True


def _ordenar_pistas(pistas: List[Dict[str, Any]]) -> None:
    """Põe os vídeos em cima e os áudios embaixo, como o editor mostra.

    A pilha do OTIO vai do fundo ao topo, e o nosso export segue isso também no
    áudio (A2, A1, V1, V2). Premiere e Resolve gravam o áudio depois do vídeo e em
    ordem natural (V1, V2, A1, A2): lido como pilha, ele apareceria acima da imagem.
    """
    videos = [p for p in pistas if p["kind"] != "audio"]
    audios = [p for p in pistas if p["kind"] == "audio"]
    if videos and audios and pistas.index(audios[0]) < pistas.index(videos[0]):
        audios.reverse()
    for ordem, pista in enumerate([*reversed(videos), *audios], start=1):
        pista["order"] = ordem


def _dimensoes(metadata: Dict[str, Any], capiau_meta: Dict[str, Any]) -> Tuple[int, int]:
    """Tamanho do quadro: metadado do CapIAu ou o formato da sequência no XML do FCP7."""
    fcp = metadata.get("fcp_xml") or {}
    for chave in ("media", "video", "format", "samplecharacteristics"):
        fcp = fcp.get(chave) if isinstance(fcp, dict) else None
    for origem in (capiau_meta, fcp):
        if not isinstance(origem, dict):
            continue
        try:
            largura, altura = int(float(origem.get("width") or 0)), int(float(origem.get("height") or 0))
        except (TypeError, ValueError):
            continue
        if largura > 0 and altura > 0:
            return largura, altura
    return _DEFAULT_WIDTH, _DEFAULT_HEIGHT


def _aplicar_transicao(
    item: Dict[str, Any],
    antes: Optional[Dict[str, Any]],
    depois: Optional[Dict[str, Any]],
    kind: str,
    contagem: Counter,
) -> None:
    """Converte uma Transition do OTIO nos efeitos `crossfade` do editor.

    Entre dois clipes vira um par out/in com o mesmo `transitionId`; ao lado de um
    vazio vira fade simples. Tipos sem equivalente (wipe, slide...) viram dissolução.
    """
    if antes is None and depois is None:
        return
    rate = _rt_rate(item.get("in_offset")) or _rt_rate(item.get("out_offset")) or _DEFAULT_FPS
    meia_a = max(0.0, _rt_seconds(item.get("in_offset")) or 0.0)
    meia_b = max(0.0, _rt_seconds(item.get("out_offset")) or 0.0)
    if meia_a + meia_b <= 0:
        return
    rotulo = f"{item.get('name') or ''} {item.get('transition_type') or ''}".lower()
    if kind == "audio":
        base: Dict[str, Any] = {"transitionType": "audio_crossfade", "curve": "equal_power", "tension": 0}
    elif "dip" in rotulo and ("white" in rotulo or "branco" in rotulo):
        base = {"transitionType": "video_dip_white"}
    elif "dip" in rotulo or "fade through black" in rotulo:
        base = {"transitionType": "video_dip_black"}
    else:
        base = {"transitionType": "video_cross_dissolve"}
        if not any(t in rotulo for t in ("dissolve", "fade", "dissol")):
            contagem["transicoes_convertidas"] += 1

    if antes is not None and depois is not None:
        base["transitionId"] = f"trans_imp_{uuid.uuid4().hex[:10]}"
        # O editor nunca usa metade zero: 1 quadro é o mínimo (alinhamento no corte).
        duracoes = (max(meia_a, 1.0 / rate), max(meia_b, 1.0 / rate))
    else:
        duracoes = (meia_a + meia_b, meia_a + meia_b)
    for clipe, lado, duracao in ((antes, "out", duracoes[0]), (depois, "in", duracoes[1])):
        if clipe is None:
            continue
        clipe["effects"] = [e for e in clipe["effects"]
                            if not (e.get("type") == "crossfade" and e.get("side") == lado)]
        clipe["effects"].append({"type": "crossfade", "side": lado,
                                 "duration_s": round(duracao, 6), "disabled": False, **base})
    contagem["transicoes"] += 1


def _efeito_do_editor(efeito: Dict[str, Any], kind: str) -> Tuple[Optional[Dict[str, Any]], str]:
    """(efeito equivalente no Talho ou None, chave da `contagem` com a perda ou "").

    Kdenlive: fades com duração. Resolve: volume. O Resolve grava todos os efeitos de
    fábrica em cada clipe; só conta como perda o que está ligado e foi alterado.
    """
    meta = efeito.get("metadata") or {}
    nome = str(efeito.get("effect_name") or "")
    lado = {"fadein": "in", "fade_from_black": "in", "fadeout": "out", "fade_to_black": "out"}.get(nome)
    duracao = _rt_seconds(meta.get("duration")) if isinstance(meta.get("duration"), dict) else None
    if lado and duracao and duracao > 0:
        # fadein/fadeout são do som; no Kdenlive a imagem usa fade_from/to_black
        if (kind == "audio") != (nome in ("fadein", "fadeout")):
            return None, ""
        tipo = {"transitionType": "audio_crossfade", "curve": "equal_power", "tension": 0} if kind == "audio" \
            else {"transitionType": "video_dip_black"}
        return {"type": "crossfade", "side": lado, "duration_s": round(duracao, 6), "disabled": False, **tipo}, ""
    resolve = meta.get("Resolve_OTIO")
    if isinstance(resolve, dict):
        mexidos = [p for p in resolve.get("Parameters") or [] if isinstance(p, dict)
                   and (p.get("Key Frames") or p.get("Parameter Value") != p.get("Default Parameter Value"))]
        if not mexidos or resolve.get("Enabled") is False:
            return None, ""
        volume = next((p for p in mexidos if p.get("Parameter ID") == "volume"), None)
        if volume and len(mexidos) == 1 and not volume.get("Key Frames") and isinstance(volume.get("Parameter Value"), (int, float)):
            equivalente, limitado = efeito_de_volume(volume["Parameter Value"])
            return equivalente, "volume_limitado" if limitado else ""
    return None, "efeitos_ignorados"


def _velocidade(clip: Dict[str, Any], contagem: Counter, kind: str = "video",
                convertidos: Optional[List[Dict[str, Any]]] = None) -> Tuple[float, bool]:
    """Lê velocidade/reverso, junta em `convertidos` o que o editor sabe fazer e conta o resto."""
    velocidade, reverso = 1.0, False
    for efeito in clip.get("effects") or []:
        schema = str((efeito or {}).get("OTIO_SCHEMA", ""))
        escala = (efeito or {}).get("time_scalar")
        if schema.startswith("LinearTimeWarp") and isinstance(escala, (int, float)) and escala:
            velocidade, reverso = min(100.0, max(0.01, abs(float(escala)))), escala < 0
            continue
        equivalente, perdido = _efeito_do_editor(efeito or {}, kind)
        if equivalente is not None and convertidos is not None:
            convertidos.append(equivalente)
            contagem["efeitos_convertidos"] += 1
        if perdido:
            contagem[perdido] += 1
    return velocidade, reverso


def _clip_from_otio(
    clip: Dict[str, Any],
    track_id: str,
    playhead_s: float,
    rates_counter: Counter,
    warnings: List[str],
    contagem: Counter,
    kind: str = "video",
    quadro: Tuple[int, int] = (_DEFAULT_WIDTH, _DEFAULT_HEIGHT),
) -> Optional[Dict[str, Any]]:
    """Extrai um clipe da IR a partir de um item Clip do JSON OTIO.

    Sempre traz `_duracao_s` (quanto o item ocupa na timeline) e `_fonte` (ver
    `_ler_marcadores`). `_fora` marca o que não vira clipe (gerador de outro editor) mas
    ainda ocupa a posição; `_titulos`, os clipes de texto de um título. Referência
    ausente vira clipe só com `media_name`: é o caso normal do EDL.
    """
    source_range = clip.get("source_range")

    # Referência de mídia em dois formatos: o clássico `media_reference`
    # (singular) e o do OTIO 0.18+ com múltiplas referências
    # (`media_references` dict + `active_media_reference_key`) — é o que o
    # nosso próprio exportador 0.18.1 grava.
    media_reference = clip.get("media_reference")
    if not media_reference:
        refs = clip.get("media_references")
        if isinstance(refs, dict) and refs:
            active_key = clip.get("active_media_reference_key")
            media_reference = refs.get(active_key) or next(iter(refs.values()))

    media_reference = media_reference or {}
    ref_schema = str(media_reference.get("OTIO_SCHEMA", ""))

    media_path = ""
    if ref_schema.startswith("ExternalReference") or (
        not ref_schema and media_reference.get("target_url")
    ):
        media_path = _target_url_to_path(media_reference.get("target_url"))
    elif ref_schema.startswith("MissingReference"):
        # Mídia que já estava offline no Resolve: o caminho antigo ajuda a achar no projeto.
        media_path = _target_url_to_path(
            ((media_reference.get("metadata") or {}).get("Resolve_OTIO") or {}).get("Media Url") or "")
    elif ref_schema.startswith("ImageSequenceReference"):
        # Melhor esforço: base + primeiro arquivo da sequência.
        base = str(media_reference.get("target_url_base") or "")
        prefix = str(media_reference.get("name_prefix") or "")
        ext = str(media_reference.get("name_suffix") or "")
        start_num = media_reference.get("start_frame") or ""
        digits = int(media_reference.get("frame_zero_padding") or 0)
        frame = str(start_num).zfill(digits) if digits else str(start_num)
        media_path = _target_url_to_path(f"{base}{prefix}{frame}{ext}")
        warnings.append(f"Sequência de imagem '{clip.get('name')}' importada como clipe único.")

    in_s = _rt_seconds(source_range.get("start_time")) if isinstance(source_range, dict) else None
    duration_s = _range_duration(source_range)

    if duration_s is None:
        duration_s = _range_duration(media_reference.get("available_range"))
    if in_s is None:
        avail_start = _rt_seconds((media_reference.get("available_range") or {}).get("start_time"))
        in_s = avail_start or 0.0
    if duration_s is None or duration_s <= 0:
        warnings.append(f"Clipe '{clip.get('name')}' sem duração válida foi ignorado.")
        return None

    # `in` do CapIAu conta do primeiro quadro do arquivo. Premiere e Resolve gravam o
    # timecode da câmera (10:15:20:00), e o início do arquivo vem em available_range.
    inicio_midia = _rt_seconds((media_reference.get("available_range") or {}).get("start_time"))
    base = 0.0
    if inicio_midia and in_s >= inicio_midia - 1e-6:
        in_s, base = max(0.0, in_s - inicio_midia), inicio_midia
    fonte = (in_s, base)
    tc_absoluto = inicio_midia is None and in_s > 0

    for rt_src in (source_range, media_reference.get("available_range")):
        rate = _range_start_rate(rt_src)
        if rate:
            rates_counter[rate] += 1

    capiau_clip_meta = ((clip.get("metadata") or {}).get("capiau") or {})
    is_still = bool(capiau_clip_meta.get("still"))

    if capiau_clip_meta.get("type") == "text":
        texto = {k: v for k, v in capiau_clip_meta.items() if k != "type"}
        return {
            **texto, "type": "text", "media_path": "", "media_name": "",
            "in": 0.0, "out": round(duration_s, 6), "track": track_id,
            "timeline_start": round(playhead_s, 6), "still": False, "effects": [],
            "source_name": str(clip.get("name") or ""), "_duracao_s": duration_s, "_fonte": fonte,
        }
    # Text+, sólido e camada de ajuste do Resolve: sem mídia e sem o caminho que ela teria.
    gerador_resolve = (ref_schema.startswith("MissingReference") and not media_path
                       and "Resolve_OTIO" in (clip.get("metadata") or {})
                       and not Path(str(clip.get("name") or "")).suffix)
    if ref_schema.startswith("GeneratorReference") or gerador_resolve:
        titulos = titulos_do_gerador(clip, media_reference, quadro, track_id, playhead_s, duration_s) if kind == "video" else []
        if titulos:
            return {"_duracao_s": duration_s, "_fonte": fonte, "_titulos": titulos}
        contagem["titulos_ignorados"] += 1
        return {"_duracao_s": duration_s, "_fonte": fonte, "_fora": True}

    efeitos = [dict(e) for e in capiau_clip_meta.get("effects") or [] if isinstance(e, dict)]
    velocidade, reverso = _velocidade(clip, contagem, kind, efeitos)
    # Para religar, o nome do ARQUIVO importa mais que o rótulo do clipe.
    media_name = str((Path(media_path).name if media_path else "") or clip.get("name") or "").strip()
    entrada = {
        "media_path": media_path,
        "media_name": media_name or "Clipe sem nome",
        "in": round(in_s, 6),
        "out": round(in_s + duration_s * velocidade, 6),
        "track": track_id,
        "timeline_start": round(playhead_s, 6),
        "still": is_still,
        "effects": efeitos,
        "source_name": str(clip.get("name") or ""),
        "_duracao_s": duration_s,
        "_fonte": fonte,
    }
    if tc_absoluto:
        entrada["tc_absoluto"] = True
    if velocidade != 1.0:
        entrada["speed"] = velocidade
    if reverso:
        entrada["reverse"] = True
    if clip.get("enabled") is False:
        entrada["disabled"] = True
    return entrada


# ─────────────────────────────────────────────────────────────────────────────
# Leitura de qualquer formato suportado (.otio | .xml | .edl) → IR
# ─────────────────────────────────────────────────────────────────────────────

def read_timeline_file_to_ir(path: Path, edl_fps: Optional[float] = None) -> Dict[str, Any]:
    """Lê um arquivo de timeline e devolve a IR interna.

    `.otio` sempre resolve localmente (JSON nativo). `.xml`/`.edl` precisam dos
    adaptadores OTIO: usa o pacote local quando disponível; senão delega ao
    worker do venv 3.12 (mesmo mecanismo do export). `edl_fps` é o frame rate do
    EDL, que não vem escrito no arquivo (sem ele o adaptador assume 24).
    """
    path = Path(path)
    if not path.exists():
        raise FileNotFoundError(f"Arquivo de timeline não encontrado: {path}")

    suffix = path.suffix.lower()
    if suffix == ".otio":
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            text = path.read_text(encoding="utf-8", errors="replace")
        return parse_otio_text(text)
    if suffix == ".fcpxml":
        from src.export.fcpxml_import import parse_fcpxml_text
        return parse_fcpxml_text(path.read_text(encoding="utf-8-sig", errors="replace"))
    if suffix == ".kdenlive":
        from src.export.kdenlive_import import parse_kdenlive_text
        # O Kdenlive guarda as legendas ao lado do projeto, em "<projeto>.kdenlive.ass"
        ao_lado = sorted(p for p in path.parent.iterdir()
                         if p.name.startswith(path.name) and p.suffix.lower() in (".ass", ".srt"))
        return parse_kdenlive_text(
            path.read_text(encoding="utf-8-sig", errors="replace"),
            [(p.name.removeprefix(f"{path.name}.enviada."), p.read_text(encoding="utf-8-sig", errors="replace")) for p in ao_lado])

    if suffix == ".edl" and not edl_fps:
        edl_fps = _fps_provavel_do_edl(path.read_text(encoding="utf-8", errors="replace"))

    if OTIO_AVAILABLE:
        extras = {"rate": float(edl_fps)} if suffix == ".edl" and edl_fps else {}
        if suffix == ".xml":
            from src.export.fcp7_aninhadas import ler_xml_fcp7
            timeline = ler_xml_fcp7(path)
        else:
            timeline = otio.adapters.read_from_file(str(path), **extras)
        raw_json = otio.adapters.write_to_string(timeline, adapter_name="otio_json")
        return parse_otio_text(raw_json)

    return _read_via_worker(path, edl_fps)


def _fps_provavel_do_edl(texto: str) -> float:
    """Menor frame rate usual que comporta os quadros do EDL (o formato não traz o fps)."""
    if re.search(r"^FCM:\s*DROP", texto, re.M | re.I):
        return 29.97
    quadros = [int(q) for q in re.findall(r"\b\d\d:\d\d:\d\d[:;](\d\d)\b", texto)]
    maior = max(quadros, default=0)
    return next((f for f in (24.0, 25.0, 30.0, 50.0) if maior < f), 60.0)


def _read_via_worker(path: Path, edl_fps: Optional[float] = None) -> Dict[str, Any]:
    """Converte .xml/.edl num subprocesso do venv 3.12 (que tem os adaptadores)."""
    from src.export.otio_export import _comando_worker, _resolve_worker_python

    worker_py = _resolve_worker_python()
    if worker_py is None:
        raise RuntimeError(
            f"Importação de '{path.suffix.lower()}' exige o pacote 'opentimelineio', indisponível neste Python. "
            "Converta a timeline para .otio no seu editor (o formato abre sem dependências) ou provisione o "
            "venv de exportação: uv venv data/venv312 --python 3.12 && uv pip install --python "
            "data/venv312/Scripts/python.exe opentimelineio otio-fcp-adapter otio-cmx3600-adapter python-dotenv"
        )

    env = os.environ.copy()
    env["CAPIAU_OTIO_WORKER"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    proc = subprocess.run(
        [*_comando_worker(worker_py, env), "-m", "src.export.otio_import", str(path),
         *([str(edl_fps)] if edl_fps else [])],
        cwd=str(_REPO_ROOT), capture_output=True, text=True,
        encoding="utf-8", errors="replace", timeout=120, env=env,
    )
    if proc.returncode != 0:
        saida = (proc.stderr or proc.stdout or "").strip()
        print(f"[IMPORT-WORKER] {saida[-2000:]}", file=sys.stderr)
        motivo = saida.splitlines()[-1][:300] if saida else "sem detalhes"
        if "Frame rate mismatch" in motivo:
            raise RuntimeError(f"Este EDL não é de {edl_fps:g} fps: há quadros acima disso. Escolha outro frame rate.")
        raise RuntimeError(f"Não foi possível ler este {path.suffix.lower()}: {motivo}")

    # Contrato de saída: última linha stdout começa com '{' (espelha o export).
    for line in reversed((proc.stdout or "").strip().splitlines()):
        line = line.strip()
        if line.startswith("{"):
            payload = json.loads(line)
            if "ir" not in payload:
                raise RuntimeError("Worker de importação devolveu payload inesperado.")
            return payload["ir"]
    raise RuntimeError("Worker de importação não devolveu o JSON da timeline.")


if __name__ == "__main__":
    # Modo worker: `python -m src.export.otio_import <arquivo>`
    # Executado pelo venv 3.12 quando o Python principal não tem opentimelineio.
    if not OTIO_AVAILABLE:
        print("[IMPORT-WORKER] Este Python tambem nao tem o opentimelineio instalado.", file=sys.stderr)
        sys.exit(3)
    if len(sys.argv) < 2:
        print("Uso: python -m src.export.otio_import <arquivo.otio|xml|edl>", file=sys.stderr)
        sys.exit(2)
    _ir = read_timeline_file_to_ir(Path(sys.argv[1]), float(sys.argv[2]) if len(sys.argv) > 2 else None)
    # Última linha em JSON: contrato de saída lido pelo processo pai
    print(json.dumps({"ir": _ir}, ensure_ascii=False))


# ─────────────────────────────────────────────────────────────────────────────
# Mídia: casamento por caminho (com fallback por nome de arquivo)
# ─────────────────────────────────────────────────────────────────────────────

def _norm_path(p: str) -> str:
    """Normaliza caminho para comparação: posix + casefold (Windows é insensível)."""
    try:
        return os.path.normcase(Path(p).as_posix())
    except (TypeError, ValueError):
        return os.path.normcase(str(p or ""))


def _load_project_media(conn: sqlite3.Connection, project_id: int) -> Dict[str, Dict[str, List[Dict[str, Any]]]]:
    """Índices de mídia do projeto e globais: exato (caminho normalizado) e basename."""

    def _bucket(rows: List[Dict[str, Any]]) -> Dict[str, List[Dict[str, Any]]]:
        exact: Dict[str, List[Dict[str, Any]]] = {}
        by_name: Dict[str, List[Dict[str, Any]]] = {}
        for r in rows:
            fp = _norm_path(r["filepath"])
            exact.setdefault(fp, []).append(r)
            by_name.setdefault(os.path.normcase(Path(r["filepath"]).name), []).append(r)
        return {"exact": exact, "by_name": by_name}

    project_media: Dict[str, Dict[str, Any]] = {}
    global_media: Dict[str, Dict[str, Any]] = {}
    for table, extras in (("video", ", duration, fps"), ("photo", "")):
        # Tabela fixa por design (sem input do usuário) — nome não vem de input.
        all_rows = [dict(r) for r in conn.execute(
            f"SELECT id, project_id, filepath, filename{extras} FROM {table}"
        )]
        project_media[table] = _bucket([r for r in all_rows if r["project_id"] == project_id])
        global_media[table] = _bucket(all_rows)
    return {"project": project_media, "global": global_media}


def _resolve_media(
    media_path: str,
    media_index: Dict[str, Any],
) -> Tuple[Optional[Tuple[str, int]], str]:
    """Casa um caminho de mídia da IR com (tabela, id) do banco.

    Ordem: caminho exato no projeto → exato global → basename único no projeto →
    basename único global. Retorna também COMO casou ('exact'|'basename'|'').
    """
    norm = _norm_path(media_path)
    base = os.path.normcase(Path(media_path).name)

    project = media_index["project"]
    glob = media_index["global"]

    for table in ("video", "photo"):
        hit = project[table]["exact"].get(norm)
        if hit:
            return (table, hit[0]["id"]), "exact"
    for table in ("video", "photo"):
        hit = glob[table]["exact"].get(norm)
        if hit:
            return (table, hit[0]["id"]), "exact_global"
    for table in ("video", "photo"):
        cands = project[table]["by_name"].get(base) or []
        if len(cands) == 1:
            return (table, cands[0]["id"]), "basename"
    for table in ("video", "photo"):
        cands = glob[table]["by_name"].get(base) or []
        if len(cands) == 1:
            return (table, cands[0]["id"]), "basename_global"
    return None, ""


def _chave_midia(clip: Dict[str, Any]) -> str:
    """Identidade da mídia no arquivo de origem: caminho ou, sem ele, o nome."""
    return str(clip.get("media_path") or "") or f"nome:{clip.get('media_name') or ''}"


def _candidatos_por_nome(nome: str, media_index: Dict[str, Any]) -> List[Tuple[str, Dict[str, Any]]]:
    """Mídias do projeto com esse nome; sem extensão no nome, compara só o radical."""
    base = os.path.normcase(Path(str(nome or "").strip()).name)
    if not base:
        return []
    achados: List[Tuple[str, Dict[str, Any]]] = []
    for table in ("video", "photo"):
        por_nome = media_index["project"][table]["by_name"]
        linhas = por_nome.get(base) or []
        if not linhas:
            linhas = [r for chave, rs in por_nome.items() if os.path.splitext(chave)[0] == base for r in rs]
        achados.extend((table, r) for r in linhas)
    return achados


def _linha_midia(table: str, mid: int, media_index: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    por_id = media_index.setdefault("_por_id", {})
    if table not in por_id:
        por_id[table] = {r["id"]: r for rs in media_index["global"][table]["exact"].values() for r in rs}
    return por_id[table].get(mid)


def _casar_midia(clip: Dict[str, Any], media_index: Dict[str, Any]) -> Tuple[Optional[Tuple[str, int]], str]:
    """Casa a mídia de um clipe da IR. Estados: exato | nome | outro_projeto | ambiguo | ausente."""
    if clip.get("media_path"):
        achado, como = _resolve_media(clip["media_path"], media_index)
        if achado:
            if como.endswith("_global"):
                return achado, "outro_projeto"
            return achado, "exato" if como == "exact" else "nome"
    candidatos = _candidatos_por_nome(clip.get("media_name") or "", media_index)
    if len(candidatos) == 1:
        return (candidatos[0][0], candidatos[0][1]["id"]), "nome"
    return None, "ambiguo" if candidatos else "ausente"


def _timecode_inicial_s(filepath: str) -> Optional[float]:
    """Timecode gravado pela câmera no primeiro quadro do arquivo, em segundos (ffprobe)."""
    if not filepath or not Path(filepath).exists():
        return None
    try:
        proc = subprocess.run(
            ["ffprobe", "-v", "error", "-print_format", "json", "-show_entries",
             "stream=codec_type,r_frame_rate:stream_tags=timecode:format_tags=timecode", str(filepath)],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20,
        )
        dados = json.loads(proc.stdout or "{}")
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    streams = dados.get("streams") or []
    marcas = [(s.get("tags") or {}).get("timecode") for s in streams]
    marcas.append(((dados.get("format") or {}).get("tags") or {}).get("timecode"))
    marca = next((m for m in marcas if m), None)
    taxa = next((s.get("r_frame_rate") for s in streams if s.get("codec_type") == "video"), None)
    casado = re.match(r"^(\d+):(\d+):(\d+)([:;.])(\d+)$", str(marca or ""))
    try:
        num, _, den = str(taxa or "").partition("/")
        fps = float(num) / float(den or 1)
    except (ValueError, ZeroDivisionError):
        return None
    if not casado or fps <= 0:
        return None
    h, m, seg, sep, quadro = casado.groups()
    nominal = round(fps)
    minutos = int(h) * 60 + int(m)
    quadros = (minutos * 60 + int(seg)) * nominal + int(quadro)
    if sep != ":":  # drop frame: 2 (30p) ou 4 (60p) números pulados por minuto, menos a cada 10
        quadros -= round(nominal / 15) * (minutos - minutos // 10)
    return quadros / fps


def _ajustar_tempo_fonte(clip: Dict[str, Any], linha: Optional[Dict[str, Any]], cache: Dict[int, Any]) -> bool:
    """Acerta `in`/`out` quando o arquivo traz timecode absoluto. False = trecho fora da mídia."""
    duracao = float((linha or {}).get("duration") or 0.0)
    if duracao <= 0 or clip["out"] <= duracao + 0.5:
        return True
    if clip.get("tc_absoluto"):
        if linha["id"] not in cache:
            cache[linha["id"]] = _timecode_inicial_s(linha["filepath"])
        inicio = cache[linha["id"]]
        # Tolerância de 1 s: 23,976 × 24 nominais divergem um pouco ao longo do dia.
        if inicio is not None and clip["in"] - inicio >= -1.0 and clip["out"] - inicio <= duracao + 1.0:
            trecho = clip["out"] - clip["in"]
            clip["in"] = round(max(0.0, clip["in"] - inicio), 6)
            clip["out"] = round(clip["in"] + trecho, 6)
            return True
    return False


def _resolver_ir(
    conn: sqlite3.Connection,
    project_id: int,
    ir: Dict[str, Any],
    escolhas: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """Casa todas as mídias da IR e anota em cada clipe `_midia` (tabela, id) e `_estado`.

    `escolhas` vem da tela de conferência: {chave: {"tipo": "video"|"photo", "id": n}}
    troca a mídia; {chave: null} deixa os clipes offline. Devolve a lista de mídias.
    Também põe os títulos em pista de texto: vale para qualquer leitor de formato.
    """
    separar_titulos(ir)
    media_index = _load_project_media(conn, project_id)
    midias: Dict[str, Dict[str, Any]] = {}
    tc_cache: Dict[int, Any] = {}
    for clip in ir.get("clips") or []:
        if clip.get("type") == "text":
            continue
        chave = _chave_midia(clip)
        midia = midias.get(chave)
        if midia is None:
            if escolhas and chave in escolhas:
                escolha = escolhas[chave]
                achado, estado = None, "ausente"
                if isinstance(escolha, dict) and escolha.get("tipo") in ("video", "photo"):
                    linha = _linha_midia(escolha["tipo"], int(escolha.get("id") or 0), media_index)
                    if linha is None:
                        raise ValueError(f"Mídia escolhida para '{clip['media_name']}' não existe mais.")
                    achado, estado = (escolha["tipo"], linha["id"]), "escolhida"
            else:
                achado, estado = _casar_midia(clip, media_index)
            linha = _linha_midia(*achado, media_index) if achado else None
            midia = midias[chave] = {
                "chave": chave, "nome": clip["media_name"], "caminho": clip.get("media_path") or "",
                "clipes": 0, "estado": estado, "fora_da_duracao": 0, "_achado": achado, "_linha": linha,
                "destino": {
                    "tipo": achado[0], "id": achado[1],
                    "nome": linha["filename"], "caminho": linha["filepath"],
                } if achado else None,
            }
        midia["clipes"] += 1
        if midia["_achado"] and not _ajustar_tempo_fonte(clip, midia["_linha"], tc_cache):
            midia["fora_da_duracao"] += 1
            clip["_fora_da_duracao"] = True
        clip["_midia"], clip["_estado"] = midia["_achado"], midia["estado"]
    return [{k: v for k, v in m.items() if not k.startswith("_")} for m in midias.values()]


def analisar_timeline_file(
    conn: sqlite3.Connection,
    project_id: int,
    file_path: Path,
    source_filename: str = "",
    edl_fps: Optional[float] = None,
    escolhas: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Lê o arquivo e mostra o que a importação faria, SEM gravar nada."""
    from src.services.timeline_resumo import resumir_sequencia

    path = Path(file_path)
    ir = read_timeline_file_to_ir(path, edl_fps)
    midias = _resolver_ir(conn, project_id, ir, escolhas)
    ordem = {"ausente": 0, "ambiguo": 0, "outro_projeto": 1, "nome": 1, "exato": 2}
    midias.sort(key=lambda m: (1 if m["fora_da_duracao"] and ordem.get(m["estado"], 2) == 2
                               else ordem.get(m["estado"], 2), m["nome"].lower()))
    textos = [c for c in ir["clips"] if c.get("type") == "text" and not c.get("legenda")]
    legendas = sum(1 for c in ir["clips"] if c.get("legenda"))
    sem_texto = sum(1 for c in textos if c.get("conferir"))
    contagem = {**(ir.get("contagem") or {}), "marcadores": len(ir.get("markers") or []),
                "titulos": len(textos) - sem_texto, "titulos_sem_texto": sem_texto, "legendas": legendas}
    for clip in ir["clips"]:
        clip["offline"] = clip.get("type") != "text" and clip.get("_midia") is None
        clip["conferir"] = bool(clip.get("conferir")) or clip.get("_estado") in ("nome", "outro_projeto") or bool(clip.get("_fora_da_duracao"))
    nome = str(ir.get("name") or "").strip()
    if not nome or nome == "Timeline Importada":
        nome = Path(source_filename or path.name).stem
    return {
        "nome": nome,
        "formato": path.suffix.lower().lstrip("."),
        "fps": ir["fps"], "width": ir["width"], "height": ir["height"],
        "pistas": len(ir["tracks"]), "clipes": len(ir["clips"]),
        "midias": midias,
        "contagem": {k: v for k, v in contagem.items() if v},
        "avisos": ir.get("warnings") or [],
        **resumir_sequencia(ir),
    }


def _vincular_audio_video(cuts: List[Dict[str, Any]], tipo_pista: Dict[str, str]) -> None:
    """Dá o mesmo `link_id` ao vídeo e ao áudio do mesmo trecho no mesmo instante."""
    def _id(c: Dict[str, Any]) -> tuple:
        midia = c.get("video_id") or (c.get("offline_media") or {}).get("nome")
        return midia, round(c["timeline_start"], 2), round(c["in"], 2), round(c["out"], 2)

    audios: Dict[tuple, List[Dict[str, Any]]] = {}
    for c in cuts:
        if c["type"] == "video" and tipo_pista.get(c["track"]) == "audio":
            audios.setdefault(_id(c), []).append(c)
    for c in cuts:
        if c["type"] == "video" and tipo_pista.get(c["track"]) == "video" and audios.get(_id(c)):
            c["link_id"] = audios[_id(c)].pop(0)["link_id"] = f"link_imp_{uuid.uuid4().hex[:10]}"


def religar_offline(conn: sqlite3.Connection, timeline_id: int) -> Dict[str, Any]:
    """Procura no projeto a mídia dos clipes offline de uma timeline salva e religa o que achar."""
    from src.db.repositories.projects import ProjectRepository

    detalhe = ProjectRepository.get_timeline(conn, timeline_id)
    if not detalhe:
        raise LookupError("Timeline não encontrada.")
    clips = detalhe["sequence"].get("clips") or []
    media_index = _load_project_media(conn, detalhe["project_id"])
    tc_cache: Dict[int, Any] = {}
    religados = 0
    restantes: Counter = Counter()
    for clip in clips:
        if not clip.get("offline"):
            continue
        origem = clip.get("offline_media") or {}
        alvo = {
            "media_path": origem.get("caminho") or "", "media_name": origem.get("nome") or "",
            "in": float(clip.get("in") or 0), "out": float(clip.get("out") or 0),
            "tc_absoluto": bool(origem.get("tc_absoluto")),
        }
        achado, _estado = _casar_midia(alvo, media_index)
        if achado is None:
            restantes[alvo["media_name"]] += 1
            continue
        table, mid = achado
        _ajustar_tempo_fonte(alvo, _linha_midia(table, mid, media_index), tc_cache)
        clip.update({"in": alvo["in"], "out": alvo["out"], "type": "photo" if table == "photo" else "video",
                     "video_id": mid if table == "video" else None,
                     "photo_id": mid if table == "photo" else None})
        if clip.get("name") == origem.get("nome"):
            clip.pop("name", None)
        clip.pop("offline", None)
        clip.pop("offline_media", None)
        religados += 1
    if religados:
        ProjectRepository.update_timeline(conn, timeline_id, cuts=clips)
    return {"timeline_id": timeline_id, "religados": religados,
            "restantes": sum(restantes.values()), "midias_restantes": sorted(restantes)}


# ─────────────────────────────────────────────────────────────────────────────
# Importação propriamente dita: IR → timeline v2 no banco
# ─────────────────────────────────────────────────────────────────────────────

def import_timeline_from_ir(
    conn: sqlite3.Connection,
    project_id: int,
    ir: Dict[str, Any],
    name_override: Optional[str] = None,
    source_filename: str = "",
    source_format: str = "",
    manter_offline: bool = False,
    escolhas: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Religa a IR às mídias do banco e grava a timeline (formato v2 multipista).

    Clipes sem mídia ficam de fora e são reportados ou, com `manter_offline`, entram
    como bloco offline (sem video_id: o player e o render já os tratam como vazio).
    Pistas e posições absolutas são preservadas nos dois casos.
    """
    from src.db.repositories.projects import ProjectRepository

    midias = _resolver_ir(conn, project_id, ir, escolhas)
    clips_ir = ir.get("clips") or []
    tracks_ir = ir.get("tracks") or []
    ausentes = [m for m in midias if m["destino"] is None]
    missing_media = [{"path": m["caminho"], "name": m["nome"]} for m in ausentes]
    matched_exact = sum(1 for m in midias if m["destino"] and m["estado"] != "nome")
    matched_basename = sum(1 for m in midias if m["estado"] == "nome")

    cuts: List[Dict[str, Any]] = []
    offline = 0
    for clip in clips_ir:
        if clip.get("type") == "text":
            fixos = ("media_path", "media_name", "still", "source_name", "conferir")
            cuts.append({
                **{k: v for k, v in clip.items() if k not in fixos and not k.startswith("_")},
                "video_id": None, "photo_id": None, "link_id": None, "alternatives": [], "origin": "user",
            })
            continue
        midia = clip.get("_midia")
        if midia is None and not manter_offline:
            continue  # posição vira lacuna naturalmente
        table, mid = midia or ("video", None)
        cut: Dict[str, Any] = {
            "type": "photo" if table == "photo" else "video",
            "video_id": mid if table == "video" else None,
            "photo_id": mid if table == "photo" else None,
            "in": float(clip.get("in", 0.0)),
            "out": float(clip.get("out", 0.0)),
            "track": clip.get("track", "V1"),
            "timeline_start": float(clip.get("timeline_start", 0.0)),
            "link_id": None,
            "effects": clip.get("effects") or [],
            "alternatives": [],
            "origin": "user",
        }
        for chave in ("speed", "reverse", "disabled"):
            if clip.get(chave):
                cut[chave] = clip[chave]
        if midia is None:
            offline += 1
            cut["name"] = clip["media_name"]
            cut["offline"] = True
            cut["offline_media"] = {"nome": clip["media_name"], "caminho": clip.get("media_path") or "",
                                    "tc_absoluto": bool(clip.get("tc_absoluto"))}
        cuts.append(cut)
    _vincular_audio_video(cuts, {str(t.get("id")): str(t.get("kind")) for t in tracks_ir})

    # Pista de IA padrão na frente (a UI a recria de qualquer forma; manter no
    # banco espelha DEFAULT_TRACKS e sobrevive a exports futuros).
    tracks_out: List[Dict[str, Any]] = [{
        "id": "AI", "name": "IA — Sugestões", "kind": "ai", "order": 0,
        "volume": 1.0, "muted": False, "locked": True, "magnetic": False,
    }]
    existing_ids = {"AI"}
    next_order = 0
    for t in sorted(tracks_ir, key=lambda x: x.get("order", 0)):
        tid = str(t.get("id"))
        while tid in existing_ids:
            tid = f"{tid}x"
        existing_ids.add(tid)
        next_order += 1
        tracks_out.append({
            "id": tid,
            "name": str(t.get("name") or tid),
            "kind": t.get("kind") if t.get("kind") in ("video", "audio", "text") else "video",
            "order": next_order,
            "volume": 1.0, "muted": False, "locked": False, "magnetic": False,
            **({"hidden": True} if t.get("hidden") else {}),
        })

    final_name = (name_override or "").strip() or str(ir.get("name") or "").strip() or "Timeline Importada"
    stamp = datetime.now().strftime("%d/%m %H:%M")
    origin_bits = [b for b in (source_filename or "", source_format) if b]
    description = f"Importada de {' · '.join(origin_bits)} em {stamp}" if origin_bits else f"Importada em {stamp}"

    fps = float(ir.get("fps") or _DEFAULT_FPS)
    marcadores = marcadores_do_editor(ir.get("markers") or [], fps)
    timeline_id = ProjectRepository.save_timeline(
        conn,
        project_id,
        final_name,
        description,
        cuts,
        tracks=tracks_out,
        fps=fps,
        width=int(ir.get("width") or _DEFAULT_WIDTH),
        height=int(ir.get("height") or _DEFAULT_HEIGHT),
        # É onde o editor guarda e relê os marcadores (buildUiStatePayload em timelineState.js)
        ui_state_json=json.dumps({"markers": marcadores}) if marcadores else None,
    )

    warnings = list(ir.get("warnings") or [])
    if missing_media:
        warnings.insert(0,
            f"{len(missing_media)} arquivo(s) sem mídia correspondente no acervo"
            + (f": {offline} clipe(s) entraram como offline." if manter_offline
               else "; os clipes ficaram de fora e a posição virou lacuna."))

    return {
        "status": "success",
        "timeline_id": timeline_id,
        "name": final_name,
        "fps": fps,
        "markers": len(marcadores),
        "tracks": len(tracks_out) - 1,  # sem contar a pista de IA
        "clips_imported": len(cuts),
        "clips_offline": offline,
        "clips_skipped": len(missing_media),
        "matched_exact": matched_exact,
        "matched_basename": matched_basename,
        "missing_media": missing_media,
        "warnings": warnings,
    }


def import_timeline_file(
    conn: sqlite3.Connection,
    project_id: int,
    file_path: Path,
    name_override: Optional[str] = None,
    source_filename: str = "",
    manter_offline: bool = False,
    escolhas: Optional[Dict[str, Any]] = None,
    edl_fps: Optional[float] = None,
) -> Dict[str, Any]:
    """Orquestra leitura (qualquer formato suportado) + gravação no projeto."""
    path = Path(file_path)
    fmt = path.suffix.lower().lstrip(".")
    ir = read_timeline_file_to_ir(path, edl_fps)
    return import_timeline_from_ir(
        conn, project_id, ir,
        name_override=name_override,
        source_filename=source_filename or path.name,
        source_format=f".{fmt}",
        manter_offline=manter_offline,
        escolhas=escolhas,
    )
