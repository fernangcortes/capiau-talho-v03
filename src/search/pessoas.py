"""Busca por pessoa: quem a consulta quer dizer e em que falas ela é citada.

"Suzana" acha a Suzana do cadastro pelo nome, pelo apelido ("Suzy") ou pela personagem que ela
interpreta ("Mabel"), e traz também os depoimentos em que alguém fala dela, dizendo por qual
desses nomes foi chamada.
"""
import re
import sqlite3
from functools import lru_cache
from typing import Any, Dict, List, Sequence, Tuple

from src.nlp.vocabulario import pessoas, sem_acento, som

JUNTAR_S = 15.0           # citações mais próximas que isso são o mesmo trecho
ANTES_S, DEPOIS_S = 6.0, 9.0
_LIMPAR = re.compile(r"[^\w'’-]+", re.UNICODE)

_som = lru_cache(maxsize=20000)(som)


def _tokens(texto: str) -> List[str]:
    return [t for t in (_LIMPAR.sub("", p) for p in (texto or "").split()) if t]


def resolver(conn: sqlite3.Connection, project_id: int, consulta: str) -> List[Dict[str, Any]]:
    """Pessoas que a consulta nomeia; [] quando ela não é (só) um nome."""
    alvo = [sem_acento(t) for t in _tokens(consulta)]
    if not alvo or len(alvo) > 5:
        return []
    achadas = []
    for p in pessoas(conn, project_id):
        for k, forma in enumerate([p["nome"], *p["apelidos"], *p["personagens"]]):
            partes = [sem_acento(t) for t in _tokens(forma)]
            if all(a in partes or (len(a) >= 4 and som(a) in [som(x) for x in partes]) for a in alvo):
                # Procurou "Mabel": a personagem vem antes das outras falas sobre a atriz
                achadas.append({**p, "pela_personagem": k > len(p["apelidos"])})
                break
    return achadas


def _formas(conn: sqlite3.Connection, project_id: int, alvos: Sequence[Dict[str, Any]]) -> List[Tuple[List[str], float, str]]:
    """(sons das palavras, nota, explicação), da forma mais longa para a mais curta."""
    nomes_alvo = {p["nome"] for p in alvos}
    primeiros: Dict[str, int] = {}
    for p in pessoas(conn, project_id):
        if p["nome"] not in nomes_alvo:
            primeiros[som(p["falado"][0])] = primeiros.get(som(p["falado"][0]), 0) + 1
    formas: Dict[Tuple[str, ...], Tuple[float, str]] = {}

    def por(texto: str, nota: float, porque: str) -> None:
        chave = tuple(som(t) for t in _tokens(texto))
        if chave and all(chave) and formas.get(chave, (0.0, ""))[0] < nota:
            formas[chave] = (nota, porque)

    for p in alvos:
        certa, da_personagem = (0.6, 0.95) if p.get("pela_personagem") else (0.95, 0.6)
        duvida = som(p["falado"][0]) in primeiros
        if len(p["falado"]) > 1 or not duvida:
            por(" ".join(p["falado"]), certa, f"Fala que cita {p['nome']}.")
        for a in p["apelidos"]:
            por(a, certa, f"Fala que cita {p['nome']} pelo apelido \"{a}\".")
        if duvida:
            por(p["falado"][0], 0.6, f"Fala que cita \"{p['falado'][0]}\". Há mais de uma pessoa com esse nome no projeto.")
        else:
            por(p["falado"][0], certa, f"Fala que cita {p['nome']}.")
        for a in p["personagens"]:
            a = a.title() if a.isupper() else a
            por(a, da_personagem, f"Fala que cita {a}, personagem de {p['nome']}.")
    return sorted(((list(k), n, t) for k, (n, t) in formas.items()), key=lambda f: -len(f[0]))


def falas_que_citam(conn: sqlite3.Connection, project_id: int, alvos: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Trechos de fala que citam as pessoas, no formato de resultado da busca."""
    formas = _formas(conn, project_id, alvos)
    if not formas:
        return []
    primeiras = {f[0][0] for f in formas}
    palavras = [r[0] for r in conn.execute("SELECT DISTINCT t.word FROM transcript t JOIN video v ON v.id = t.video_id WHERE v.project_id = ?",
                                           (project_id,)) if r[0][:1].isupper() or r[0][1:2].isupper()]
    palavras = [w for w in palavras if _som(_LIMPAR.sub("", w)) in primeiras]
    videos: List[Tuple[int, str, str]] = []
    for k in range(0, len(palavras), 500):
        lote = palavras[k:k + 500]
        videos += [tuple(r) for r in conn.execute(
            "SELECT DISTINCT t.video_id, v.filename, v.filepath FROM transcript t JOIN video v ON v.id = t.video_id "
            f"WHERE v.project_id = ? AND t.word IN ({','.join('?' * len(lote))})", (project_id, *lote))]
    saida: List[Dict[str, Any]] = []
    for vid, arquivo, caminho in dict.fromkeys(videos):
        fala = [tuple(r) for r in conn.execute("SELECT word, start_time, end_time, speaker_id FROM transcript WHERE video_id = ? "
                                               "ORDER BY start_time, id", (vid,))]
        ultimo = None
        i = 0
        while i < len(fala):
            w = _LIMPAR.sub("", fala[i][0])
            achou = None
            if w[:1].isupper():
                for sons, nota, porque in formas:
                    if len(sons) <= len(fala) - i and all(_som(_LIMPAR.sub("", fala[i + n][0])) == s for n, s in enumerate(sons)):
                        achou = (len(sons), nota, porque)
                        break
            if not achou:
                i += 1
                continue
            t0 = fala[i][1]
            if ultimo and t0 - ultimo["t"] <= JUNTAR_S:
                if achou[1] > ultimo["r"]["score"]:
                    ultimo["r"]["score"], ultimo["r"]["payload"]["porque"] = achou[1], achou[2]
            else:
                ini, fim = t0 - ANTES_S, t0 + DEPOIS_S
                trecho = [x for x in fala[max(0, i - 60):i + 60] if ini <= x[1] <= fim]
                ultimo = {"t": t0, "r": {"score": achou[1], "payload": {
                    "media_type": "interview", "match_source": "mention", "porque": achou[2], "video_id": vid, "filename": arquivo,
                    "filepath": caminho, "speaker_id": fala[i][3], "start_time": max(0.0, trecho[0][1]), "end_time": trecho[-1][2],
                    "text": f"{fala[i][3]}: \"{' '.join(x[0] for x in trecho)}\""}}}
                saida.append(ultimo["r"])
            i += achou[0]
    saida.sort(key=lambda r: -r["score"])
    return saida
