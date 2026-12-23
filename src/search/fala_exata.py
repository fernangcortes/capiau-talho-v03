"""Busca por palavras exatas na fala: a lista completa, com total.

Complementa a busca semântica, que ordena por semelhança e mostra os primeiros. Aqui a
pergunta é "quais são TODOS os trechos em que disseram isto?", o que serve para juntar
bordões de set ("som foi", "câmera foi") num compilado. Lê só a tabela `transcript`,
então funciona mesmo com o Qdrant ou os modelos fora do ar.
"""
from __future__ import annotations

import json
import re
import sqlite3
import unicodedata
from itertools import groupby
from operator import itemgetter
from typing import Any, Dict, List, Optional, Sequence, Tuple

# Ocorrências do mesmo vídeo a menos disto uma da outra contam como um trecho só.
JUNTAR_ATE_S = 5.0
# O trecho toca um pouco antes e um pouco depois do que foi dito.
FOLGA_ANTES_S = 1.0
FOLGA_DEPOIS_S = 1.5
# Palavras mostradas de cada lado, só para dar contexto na leitura.
PALAVRAS_DE_CONTEXTO = 8
# Teto de trechos devolvidos; o total informado é sempre o real.
LIMITE_PADRAO = 500

_ASPAS = re.compile(r'["“”«»]([^"“”«»]+)["“”«»]')
_TOKEN = re.compile(r"[^\W_]+")


def normalizar(texto: str) -> List[str]:
    """Palavras em minúsculas, sem acento nem pontuação."""
    sem_acento = "".join(
        c for c in unicodedata.normalize("NFD", texto.casefold()) if not unicodedata.combining(c)
    )
    return _TOKEN.findall(sem_acento)


def separar_frases(consulta: str) -> List[str]:
    """Frases procuradas: cada par de aspas é uma; fora delas, a vírgula separa.

    `"som foi" "câmera foi"` e `som foi, câmera foi` pedem a mesma coisa: qualquer uma.
    """
    frases = [m.group(1) for m in _ASPAS.finditer(consulta)]
    resto = _ASPAS.sub(",", consulta)
    frases += [parte for parte in resto.split(",") if normalizar(parte) not in ([], ["ou"])]
    unicas: Dict[Tuple[str, ...], str] = {}
    for frase in frases:
        chave = tuple(normalizar(frase))
        if chave:
            unicas.setdefault(chave, frase.strip())
    return list(unicas.values())


def _ocorrencias(tokens: Sequence[str], donos: Sequence[int], frases: Sequence[Sequence[str]]) -> List[Tuple[int, int]]:
    """Intervalos (primeira, última) de palavras que casam com alguma das frases."""
    achados = set()
    por_inicio: Dict[str, List[Sequence[str]]] = {}
    for frase in frases:
        por_inicio.setdefault(frase[0], []).append(frase)
    for i, token in enumerate(tokens):
        for frase in por_inicio.get(token, ()):
            if tokens[i:i + len(frase)] == frase:
                achados.add((donos[i], donos[i + len(frase) - 1]))
    return sorted(achados)


def _montar_trecho(palavras: Sequence[Tuple], achados: Sequence[Tuple[int, int]]) -> Dict[str, Any]:
    """Um trecho com texto de contexto e as posições (em caracteres) do que casou."""
    primeira, ultima = achados[0][0], max(fim for _, fim in achados)
    ini, fim = max(0, primeira - PALAVRAS_DE_CONTEXTO), min(len(palavras), ultima + PALAVRAS_DE_CONTEXTO + 1)
    casadas = {i for a, b in achados for i in range(a, b + 1)}
    texto = "… " if ini > 0 else ""
    destaques: List[List[int]] = []
    for i in range(ini, fim):
        if i > ini:
            texto += " "
        comeco = len(texto)
        texto += palavras[i][1].strip()
        if i in casadas:
            if i - 1 in casadas and destaques:
                destaques[-1][1] = len(texto)  # palavras seguidas viram um destaque só
            else:
                destaques.append([comeco, len(texto)])
    return {
        "start_time": round(max(0.0, palavras[primeira][2] - FOLGA_ANTES_S), 3),
        "end_time": round(palavras[ultima][3] + FOLGA_DEPOIS_S, 3),
        "fala_em": palavras[primeira][2],
        "speaker_id": palavras[primeira][4],
        "text": texto + (" …" if fim < len(palavras) else ""),
        "destaques": destaques,
    }


def buscar_fala_exata(
    conn: sqlite3.Connection,
    project_id: int,
    consulta: str,
    media_type: Optional[str] = None,
    limite: int = LIMITE_PADRAO,
) -> Dict[str, Any]:
    """Todos os trechos de fala do projeto com alguma das frases, na ordem dos vídeos.

    Casa palavra inteira e na sequência, sem ligar para maiúscula, acento ou pontuação.
    Os resultados saem no formato de `/api/search`: um item por vídeo, com os demais
    trechos dele em `other_occurrences`.
    """
    frases = separar_frases(consulta)
    alvos = [normalizar(frase) for frase in frases]
    saida: Dict[str, Any] = {"frases": frases, "total": 0, "total_videos": 0, "mostrados": 0, "results": []}
    if not alvos or media_type == "photo":
        return saida

    cursor = conn.cursor()
    cursor.execute(
        "SELECT id, filename, filepath, video_type, tags FROM video WHERE project_id = ? ORDER BY filename, id",
        (project_id,),
    )
    videos = {}
    for id_, filename, filepath, video_type, tags in cursor.fetchall():
        tipo = "interview" if video_type == "interview" else "broll"
        if not media_type or media_type == tipo:
            videos[id_] = (filename, filepath, tipo, tags)
    # Primeiro o vocabulário, depois só as falas dos vídeos que têm a palavra inicial de
    # alguma frase: trazer a transcrição inteira para o Python é o que custa.
    cursor.execute("SELECT DISTINCT word FROM transcript")
    cache: Dict[str, List[str]] = {palavra: normalizar(palavra) for (palavra,) in cursor.fetchall()}
    iniciais = {alvo[0] for alvo in alvos}
    formas = [palavra for palavra, partes in cache.items() if not iniciais.isdisjoint(partes)]
    cursor.execute(
        "SELECT video_id, word, start_time, end_time, speaker_id FROM transcript WHERE video_id IN ("
        "SELECT DISTINCT t.video_id FROM transcript t JOIN video v ON v.id = t.video_id "
        "WHERE v.project_id = ? AND t.word IN (SELECT value FROM json_each(?)))",
        (project_id, json.dumps(formas)),
    )
    linhas = sorted(map(tuple, cursor.fetchall()), key=itemgetter(0, 2))

    trechos_por_video: Dict[int, List[Dict[str, Any]]] = {}
    for video_id, grupo in groupby(linhas, key=itemgetter(0)):
        if video_id not in videos:
            continue
        palavras = list(grupo)
        tokens: List[str] = []
        donos: List[int] = []
        for i, palavra in enumerate(palavras):
            partes = cache[palavra[1]]
            tokens += partes
            donos += [i] * len(partes)
        blocos: List[List[Tuple[int, int]]] = []
        for achado in _ocorrencias(tokens, donos, alvos):
            if blocos and palavras[achado[0]][2] - max(palavras[b][3] for _, b in blocos[-1]) <= JUNTAR_ATE_S:
                blocos[-1].append(achado)
            else:
                blocos.append([achado])
        if blocos:
            trechos_por_video[video_id] = [_montar_trecho(palavras, bloco) for bloco in blocos]

    saida["total"] = sum(len(t) for t in trechos_por_video.values())
    saida["total_videos"] = len(trechos_por_video)
    for video_id, (filename, filepath, tipo, tags) in videos.items():
        trechos = trechos_por_video.get(video_id, [])[: limite - saida["mostrados"]]
        if not trechos:
            continue
        saida["mostrados"] += len(trechos)
        primeiro, *outros = [
            {"id": f"exata_{video_id}_{t['start_time']}", "score": 1.0, **t} for t in trechos
        ]
        saida["results"].append(
            {
                "id": primeiro.pop("id"),
                "score": primeiro.pop("score"),
                "payload": {
                    "media_type": tipo,
                    "match_source": "exata",
                    "video_id": video_id,
                    "filename": filename,
                    "filepath": filepath,
                    "tags": _lista_json(tags),
                    **primeiro,
                },
                "other_occurrences": outros,
            }
        )
    return saida


def _lista_json(valor: Optional[str]) -> List[Any]:
    try:
        lista = json.loads(valor or "[]")
    except (TypeError, ValueError):
        return []
    return lista if isinstance(lista, list) else []
