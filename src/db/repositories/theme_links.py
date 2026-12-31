"""Vínculos entre temas e trechos de mídia: origem (automático × à mão), exclusões e fusão.

Regra de ouro (defeito 16 de 25/12/2026): agrupar de novo refaz só o que foi o agrupamento
automático. O que a pessoa pôs à mão (`origem = 'manual'`) fica, e o que ela tirou de um tema
(`theme_segment_exclusao`) não volta ao mesmo tema.

Tudo aqui trabalha sobre um cursor/conexão já aberta; quem chama faz o commit.
"""
import re
import sqlite3
import unicodedata
from typing import Any, Dict, Iterable, List, Optional, Tuple

ORIGEM_AUTO = "auto"
ORIGEM_MANUAL = "manual"

# Dois intervalos da mesma mídia contam como "o mesmo trecho" quando a parte em comum é pelo
# menos esta fração da UNIÃO dos dois (a transcrição pode mudar um pouco entre rodadas, mas um
# trecho de 60 s não é o mesmo que um de 5 s que está dentro dele).
FRACAO_MESMO_TRECHO = 0.5
TOLERANCIA_TRECHO_CURTO_S = 0.5


class TemaNomeInvalido(ValueError):
    """Nome vazio."""


class TemaNomeRepetido(ValueError):
    """Já existe outro tema com esse nome no projeto."""


class TemaNaoEncontrado(LookupError):
    """O tema não existe (ou é de outro projeto)."""


def mesmo_trecho(ini_a: Optional[float], fim_a: Optional[float],
                 ini_b: Optional[float], fim_b: Optional[float]) -> bool:
    """True se os dois intervalos (da MESMA mídia) são o mesmo trecho. Sem tempo (foto) = sim."""
    if ini_a is None or ini_b is None:
        return True
    fim_a = ini_a if fim_a is None else fim_a
    fim_b = ini_b if fim_b is None else fim_b
    if min(fim_a - ini_a, fim_b - ini_b) <= 0:
        # Instante (sem duração): só é o mesmo se o outro também for um instante bem perto
        return max(fim_a - ini_a, fim_b - ini_b) <= 0 and abs(ini_a - ini_b) <= TOLERANCIA_TRECHO_CURTO_S
    comum = min(fim_a, fim_b) - max(ini_a, ini_b)
    uniao = max(fim_a, fim_b) - min(ini_a, ini_b)
    return comum > 0 and comum >= FRACAO_MESMO_TRECHO * uniao


def mesma_midia(video_a: Optional[int], foto_a: Optional[int], video_b: Optional[int], foto_b: Optional[int]) -> bool:
    return (video_a is not None and video_a == video_b) or (foto_a is not None and foto_a == foto_b)


def _dicts(conn: sqlite3.Connection, sql: str, params: Tuple = ()) -> List[Dict[str, Any]]:
    """Linhas como dict, com ou sem row_factory na conexão."""
    cur = conn.execute(sql, params)
    cols = [c[0] for c in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def _um(conn: sqlite3.Connection, sql: str, params: Tuple = ()) -> Optional[Dict[str, Any]]:
    achadas = _dicts(conn, sql, params)
    return achadas[0] if achadas else None


def carregar_exclusoes(conn: sqlite3.Connection, project_id: int) -> Dict[int, List[Dict[str, Any]]]:
    """Exclusões do projeto agrupadas por tema."""
    por_tema: Dict[int, List[Dict[str, Any]]] = {}
    for d in _dicts(
        conn,
        "SELECT theme_id, video_id, photo_id, start_time, end_time FROM theme_segment_exclusao WHERE project_id = ?",
        (project_id,),
    ):
        por_tema.setdefault(d["theme_id"], []).append(d)
    return por_tema


def carregar_vinculos_manuais(conn: sqlite3.Connection, project_id: int) -> Dict[int, List[Dict[str, Any]]]:
    """Vínculos manuais do projeto agrupados por tema."""
    por_tema: Dict[int, List[Dict[str, Any]]] = {}
    for d in _dicts(
        conn,
        "SELECT theme_id, video_id, photo_id, start_time, end_time FROM theme_segment "
        "WHERE project_id = ? AND origem = 'manual'",
        (project_id,),
    ):
        por_tema.setdefault(d["theme_id"], []).append(d)
    return por_tema


def item_ja_decidido(candidatos: Iterable[Dict[str, Any]], video_id: Optional[int], photo_id: Optional[int],
                     start: Optional[float], end: Optional[float]) -> bool:
    """True se algum dos `candidatos` (exclusões ou vínculos manuais de UM tema) cobre este item."""
    for c in candidatos:
        if mesma_midia(video_id, photo_id, c.get("video_id"), c.get("photo_id")) \
                and mesmo_trecho(start, end, c.get("start_time"), c.get("end_time")):
            return True
    return False


def contar_vinculos(conn: sqlite3.Connection, project_id: int) -> Dict[str, int]:
    """O que um novo agrupamento vai refazer e o que ele deixa em paz (para a tela confirmar)."""
    def um(sql: str) -> int:
        return int(conn.execute(sql, (project_id,)).fetchone()[0])
    return {
        "automaticos": um("SELECT COUNT(*) FROM theme_segment WHERE project_id = ? AND origem = 'auto'"),
        "manuais": um("SELECT COUNT(*) FROM theme_segment WHERE project_id = ? AND origem = 'manual'"),
        "exclusoes": um("SELECT COUNT(*) FROM theme_segment_exclusao WHERE project_id = ?"),
        "temas": um("SELECT COUNT(*) FROM theme WHERE project_id = ?"),
        "temas_fixados": um("SELECT COUNT(*) FROM theme WHERE project_id = ? AND IFNULL(pinned, 0) = 1"),
    }


# ── Pôr e tirar um trecho à mão ──────────────────────────────────────────────

def _remover_exclusoes_do_trecho(conn: sqlite3.Connection, theme_id: int, video_id: Optional[int],
                                 photo_id: Optional[int], start: Optional[float], end: Optional[float]) -> int:
    apagar = [
        r["id"]
        for r in _dicts(
            conn,
            "SELECT id, video_id, photo_id, start_time, end_time FROM theme_segment_exclusao WHERE theme_id = ?",
            (theme_id,),
        )
        if mesma_midia(video_id, photo_id, r["video_id"], r["photo_id"])
        and mesmo_trecho(start, end, r["start_time"], r["end_time"])
    ]
    for i in apagar:
        conn.execute("DELETE FROM theme_segment_exclusao WHERE id = ?", (i,))
    return len(apagar)


def adicionar_vinculo_manual(conn: sqlite3.Connection, theme_id: int, project_id: int,
                             video_id: Optional[int], start_time: Optional[float], end_time: Optional[float],
                             speaker_id: Optional[str], text_excerpt: Optional[str],
                             photo_id: Optional[int] = None) -> int:
    """Põe um trecho num tema, à mão. Desfaz a exclusão do mesmo trecho; se o agrupamento
    automático já tinha posto esse trecho aí, ele passa a 'manual' (não duplica)."""
    _remover_exclusoes_do_trecho(conn, theme_id, video_id, photo_id, start_time, end_time)
    for r in _dicts(
        conn,
        "SELECT id, video_id, photo_id, start_time, end_time, origem FROM theme_segment WHERE theme_id = ?",
        (theme_id,),
    ):
        if mesma_midia(video_id, photo_id, r["video_id"], r["photo_id"]) \
                and mesmo_trecho(start_time, end_time, r["start_time"], r["end_time"]):
            if r["origem"] != ORIGEM_MANUAL:
                conn.execute("UPDATE theme_segment SET origem = 'manual' WHERE id = ?", (r["id"],))
            return int(r["id"])
    cur = conn.execute(
        "INSERT INTO theme_segment (theme_id, project_id, video_id, photo_id, start_time, end_time, "
        "speaker_id, text_excerpt, relevance, origem) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1.0, 'manual')",
        (theme_id, project_id, video_id, photo_id, start_time, end_time, speaker_id, text_excerpt),
    )
    return int(cur.lastrowid)


def remover_vinculo(conn: sqlite3.Connection, segment_id: int) -> bool:
    """Tira um trecho de um tema e lembra disso: o agrupamento automático não o devolve."""
    seg = _um(
        conn,
        "SELECT theme_id, project_id, video_id, photo_id, start_time, end_time FROM theme_segment WHERE id = ?",
        (segment_id,),
    )
    if not seg:
        return False
    conn.execute("DELETE FROM theme_segment WHERE id = ?", (segment_id,))
    ja = conn.execute(
        "SELECT 1 FROM theme_segment_exclusao WHERE theme_id = ? AND IFNULL(video_id, -1) = IFNULL(?, -1) "
        "AND IFNULL(photo_id, -1) = IFNULL(?, -1) AND IFNULL(start_time, -1) = IFNULL(?, -1) "
        "AND IFNULL(end_time, -1) = IFNULL(?, -1)",
        (seg["theme_id"], seg["video_id"], seg["photo_id"], seg["start_time"], seg["end_time"]),
    ).fetchone()
    if not ja:
        conn.execute(
            "INSERT INTO theme_segment_exclusao (project_id, theme_id, video_id, photo_id, start_time, end_time) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (seg["project_id"], seg["theme_id"], seg["video_id"], seg["photo_id"], seg["start_time"], seg["end_time"]),
        )
    return True


# ── Renomear e fixar ─────────────────────────────────────────────────────────

def normalizar_titulo(titulo: Optional[str]) -> str:
    """Minúsculas, sem acento e sem pontuação: 'Dinâmica da Equipe!' == 'dinamica da equipe'."""
    t = unicodedata.normalize("NFKD", (titulo or "").lower())
    t = "".join(ch for ch in t if not unicodedata.combining(ch))
    t = re.sub(r"[^a-z0-9 ]+", " ", t)
    return re.sub(r"\s+", " ", t).strip()


def _tema(conn: sqlite3.Connection, theme_id: int) -> Dict[str, Any]:
    r = _um(conn, "SELECT id, project_id, title, description, pinned FROM theme WHERE id = ?", (theme_id,))
    if not r:
        raise TemaNaoEncontrado(f"Tema {theme_id} não encontrado.")
    return r


def atualizar_tema(conn: sqlite3.Connection, theme_id: int, title: Optional[str] = None,
                   description: Optional[str] = None, pinned: Optional[bool] = None) -> Dict[str, Any]:
    """Renomeia, descreve e/ou fixa um tema. Nome repetido no projeto é recusado com texto claro."""
    atual = _tema(conn, theme_id)
    campos: Dict[str, Any] = {}
    if title is not None:
        novo = " ".join(title.split())
        if not novo:
            raise TemaNomeInvalido("O nome do tema não pode ficar vazio.")
        if novo != atual["title"]:
            chave = normalizar_titulo(novo)
            for outro in _dicts(
                conn, "SELECT id, title FROM theme WHERE project_id = ? AND id != ?", (atual["project_id"], theme_id)
            ):
                if normalizar_titulo(outro["title"]) == chave:
                    raise TemaNomeRepetido(
                        f"Já existe um tema chamado \"{outro['title']}\" neste projeto. "
                        f"Escolha outro nome ou use \"Juntar\" para reunir os dois.")
            campos["title"] = novo
    if description is not None:
        campos["description"] = description.strip()
    if pinned is not None:
        campos["pinned"] = 1 if pinned else 0
    if campos:
        try:
            conn.execute(
                f"UPDATE theme SET {', '.join(k + ' = ?' for k in campos)} WHERE id = ?",
                (*campos.values(), theme_id),
            )
        except sqlite3.IntegrityError:
            # Banco antigo com UNIQUE no título (global ou por projeto): mesmo aviso
            raise TemaNomeRepetido(
                f"Já existe um tema chamado \"{campos.get('title')}\". Escolha outro nome ou use \"Juntar\".")
    return _tema(conn, theme_id)


# ── Fusão ────────────────────────────────────────────────────────────────────

def absorver_tema(conn: sqlite3.Connection, project_id: int, canon_id: int, dup_id: int) -> Dict[str, int]:
    """Passa TUDO do tema `dup_id` para `canon_id` e apaga o `dup_id`.

    Vínculos (manuais e automáticos, com a origem preservada), exclusões, ligações das
    transcrições e relações do grafo vão junto. Trecho que ficaria repetido é unido num só
    (manual vence automático). Exclusão que contradiz um vínculo do tema final é descartada:
    o vínculo vence, nada se perde.
    """
    if canon_id == dup_id:
        raise ValueError("Não dá para juntar um tema com ele mesmo.")
    movidos = int(conn.execute("SELECT COUNT(*) FROM theme_segment WHERE theme_id = ?", (dup_id,)).fetchone()[0])
    exclusoes_movidas = int(conn.execute(
        "SELECT COUNT(*) FROM theme_segment_exclusao WHERE theme_id = ?", (dup_id,)).fetchone()[0])

    conn.execute("UPDATE theme_segment SET theme_id = ? WHERE theme_id = ?", (canon_id, dup_id))
    conn.execute("UPDATE theme_segment_exclusao SET theme_id = ? WHERE theme_id = ?", (canon_id, dup_id))
    conn.execute("UPDATE OR IGNORE transcript_theme SET theme_id = ? WHERE theme_id = ?", (canon_id, dup_id))
    conn.execute(
        "UPDATE OR IGNORE relation SET object_id = ? WHERE project_id = ? AND object_type = 'theme' AND object_id = ?",
        (str(canon_id), project_id, str(dup_id)),
    )
    conn.execute(
        "DELETE FROM relation WHERE project_id = ? AND object_type = 'theme' AND object_id = ?",
        (project_id, str(dup_id)),
    )

    repetidos = _unir_vinculos_repetidos(conn, canon_id)
    _limpar_exclusoes(conn, canon_id)
    conn.execute("DELETE FROM theme WHERE id = ?", (dup_id,))
    return {"movidos": movidos, "exclusoes_movidas": exclusoes_movidas, "repetidos_unidos": repetidos}


def _unir_vinculos_repetidos(conn: sqlite3.Connection, theme_id: int) -> int:
    segs = _dicts(
        conn, "SELECT id, video_id, photo_id, start_time, end_time, origem, relevance FROM theme_segment "
        "WHERE theme_id = ? ORDER BY id", (theme_id,))
    apagados = 0
    mantidos: List[Dict[str, Any]] = []
    # Manuais primeiro: se houver repetição, o manual é o que fica
    for s in sorted(segs, key=lambda x: (x["origem"] != ORIGEM_MANUAL, x["id"])):
        if any(mesma_midia(s["video_id"], s["photo_id"], m["video_id"], m["photo_id"])
               and mesmo_trecho(s["start_time"], s["end_time"], m["start_time"], m["end_time"]) for m in mantidos):
            conn.execute("DELETE FROM theme_segment WHERE id = ?", (s["id"],))
            apagados += 1
        else:
            mantidos.append(s)
    return apagados


def _limpar_exclusoes(conn: sqlite3.Connection, theme_id: int) -> None:
    vinculos = _dicts(
        conn, "SELECT video_id, photo_id, start_time, end_time FROM theme_segment WHERE theme_id = ?", (theme_id,))
    vistas: List[Dict[str, Any]] = []
    for e in _dicts(
            conn, "SELECT id, video_id, photo_id, start_time, end_time FROM theme_segment_exclusao "
            "WHERE theme_id = ? ORDER BY id", (theme_id,)):
        contradiz = item_ja_decidido(vinculos, e["video_id"], e["photo_id"], e["start_time"], e["end_time"])
        repetida = item_ja_decidido(vistas, e["video_id"], e["photo_id"], e["start_time"], e["end_time"])
        if contradiz or repetida:
            conn.execute("DELETE FROM theme_segment_exclusao WHERE id = ?", (e["id"],))
        else:
            vistas.append(e)


def juntar_temas(conn: sqlite3.Connection, project_id: int, tema_origem: int, tema_destino: int) -> Dict[str, Any]:
    """Junta `tema_origem` em `tema_destino`: o nome e a descrição do destino ficam.

    Se o tema que some estava fixado, o destino passa a ser fixado (o trabalho à mão dele
    continua protegido). O centroide do destino só muda se ele não for fixado.
    """
    import json
    origem = _tema(conn, tema_origem)
    destino = _tema(conn, tema_destino)
    if origem["project_id"] != project_id or destino["project_id"] != project_id:
        raise TemaNaoEncontrado("Os dois temas precisam ser do mesmo projeto.")

    weighted = []
    emb = {r["id"]: r["embedding"] for r in _dicts(
        conn, "SELECT id, embedding FROM theme WHERE id IN (?, ?)", (tema_origem, tema_destino))}
    counts = {r["theme_id"]: int(r["cnt"]) for r in _dicts(
        conn, "SELECT theme_id, COUNT(*) AS cnt FROM theme_segment WHERE theme_id IN (?, ?) GROUP BY theme_id",
        (tema_origem, tema_destino))}
    try:
        import numpy as np
        for tid in (tema_destino, tema_origem):
            if emb.get(tid):
                weighted.append((np.array(json.loads(emb[tid]), dtype=np.float32), max(counts.get(tid, 0), 1)))
    except Exception:
        weighted = []

    # Contagem ANTES (a fusão pode unir repetidos)
    antes = counts.get(tema_origem, 0)
    res = absorver_tema(conn, project_id, tema_destino, tema_origem)

    fixado = bool(destino["pinned"]) or bool(origem["pinned"])
    if fixado and not destino["pinned"]:
        conn.execute("UPDATE theme SET pinned = 1 WHERE id = ?", (tema_destino,))
    if not destino["pinned"] and len(weighted) == 2:
        import numpy as np
        total_w = sum(w for _, w in weighted)
        m = sum(c * w for c, w in weighted) / total_w
        n = np.linalg.norm(m) or 1.0
        conn.execute("UPDATE theme SET embedding = ? WHERE id = ?", (json.dumps((m / n).tolist()), tema_destino))
    res.update({"origem": origem["title"], "destino": destino["title"], "trechos_que_mudaram_de_lugar": antes,
                "destino_fixado": fixado})
    return res
