"""Coleta de itens de tema filtrada por mídia (src/nlp/theme_engine.py).

`assign_media_to_themes` coletava o projeto inteiro (uma consulta ao Qdrant por
vídeo de b-roll) para depois filtrar uma única mídia. A coleta filtrada tem de
devolver exatamente os mesmos itens, consultando o Qdrant só para o vídeo pedido.
Banco SQLite em memória e Qdrant falso: nada aqui toca o banco real.
"""
import contextlib
import sqlite3

import pytest

from src.db.schema import SCHEMA_SQL
from src.nlp import theme_engine as te

FRASE = "o diretor explica a cena do monstro para a equipe de set"


class BuscaFalsa:
    def __init__(self):
        self.consultas = []

    def get_video_vision_frames(self, project_id, video_id):
        self.consultas.append(video_id)
        return [
            {"timestamp": 0.0, "description": f"{FRASE} (b-roll {video_id}, quadro 1)"},
            {"timestamp": 10.0, "description": f"{FRASE} (b-roll {video_id}, quadro 2)"},
            {"timestamp": 20.0, "description": "curto"},
        ]


@pytest.fixture
def ambiente(monkeypatch):
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA_SQL)
    conn.execute("INSERT INTO project (id, name) VALUES (1, 'teste'), (2, 'outro')")
    videos = [
        (10, 1, "interview"), (11, 1, "interview"),
        (20, 1, "broll"), (21, 1, "broll"), (22, 1, "broll"),
        (30, 2, "broll"),
    ]
    for vid, pid, tipo in videos:
        conn.execute(
            "INSERT INTO video (id, project_id, filename, filepath, hash, duration, video_type, status) "
            "VALUES (?, ?, ?, ?, ?, 60.0, ?, 'analyzed')",
            (vid, pid, f"v{vid}.mp4", f"C:/nao/existe/v{vid}.mp4", f"h{vid}", tipo),
        )
    palavras = FRASE.split()
    for vid in (10, 11):
        t = 0.0
        for falante in ("S0", "S1", "S0"):
            for p in palavras:
                conn.execute(
                    "INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id) VALUES (?, ?, ?, ?, ?)",
                    (vid, p, t, t + 0.3, falante),
                )
                t += 0.4
    for fid, desc in ((1, FRASE + " (foto 1)"), (2, FRASE + " (foto 2)"), (3, "curta")):
        conn.execute(
            "INSERT INTO photo (id, project_id, filename, filepath, hash, description) VALUES (?, 1, ?, ?, ?, ?)",
            (fid, f"f{fid}.jpg", f"C:/nao/existe/f{fid}.jpg", f"hf{fid}", desc),
        )
    conn.commit()

    @contextlib.contextmanager
    def get_db_falso():
        yield conn

    busca = BuscaFalsa()
    monkeypatch.setattr(te, "get_db", get_db_falso)
    from src.search.semantic import SemanticSearch
    monkeypatch.setattr(SemanticSearch, "get_instance", classmethod(lambda cls: busca))
    return busca


def test_coleta_por_video_igual_ao_filtro_do_projeto(ambiente):
    todos = te._collect_project_items(1)
    assert {i["kind"] for i in todos} == {"dialogue", "broll", "photo"}
    for vid in (10, 11, 20, 21, 22):
        ambiente.consultas.clear()
        novo = te._collect_project_items(1, video_id=vid)
        assert novo == [i for i in todos if i["video_id"] == vid]
        assert novo, f"vídeo {vid} deveria ter itens"
        # No máximo uma consulta ao Qdrant, e só para o próprio vídeo
        assert ambiente.consultas in ([], [vid])


def test_coleta_por_foto_igual_ao_filtro_do_projeto(ambiente):
    todos = te._collect_project_items(1)
    for fid in (1, 2, 3):
        ambiente.consultas.clear()
        novo = te._collect_project_items(1, photo_id=fid)
        assert novo == [i for i in todos if i["photo_id"] == fid]
        assert ambiente.consultas == []  # foto não consulta frames de b-roll


def test_coleta_por_video_de_outro_projeto_vem_vazia(ambiente):
    assert te._collect_project_items(1, video_id=30) == []
    assert ambiente.consultas == []
