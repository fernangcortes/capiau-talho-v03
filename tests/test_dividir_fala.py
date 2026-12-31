"""Dividir uma fala muda só a fala dividida; as seguintes só com ``aplicar_seguintes``."""
import sqlite3

import pytest
from fastapi.testclient import TestClient

from src.api.routes import narrative as rota_narrativa
from src.config import CONFIG
from src.db.repositories.narrative import NarrativeRepository
from src.db.schema import init_db
from tests.auth_helpers import auth_headers

PALAVRAS = [
    ("Foi,", 5.42, 5.90, "C"), ("hein,", 5.90, 5.98, "C"), ("Thiago?", 5.98, 6.58, "C"),
    ("E", 6.58, 6.62, "B"), ("os", 6.62, 6.76, "B"),
    ("Eu", 7.24, 7.34, "C"), ("gostei", 7.34, 7.50, "C"),
]


@pytest.fixture
def banco(tmp_path, monkeypatch):
    db = tmp_path / "divisao.db"
    monkeypatch.setattr(CONFIG, "DB_PATH", db)
    init_db(db)

    class _Busca:
        def index_transcript_chunks(self, *a, **k):
            return None

    monkeypatch.setattr(rota_narrativa.SemanticSearch, "get_instance", staticmethod(lambda: _Busca()))
    c = sqlite3.connect(db)
    c.row_factory = sqlite3.Row
    c.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'Teste')")
    c.execute("INSERT INTO video (id, project_id, filepath, filename, hash) VALUES (1, 1, 'x.mp4', 'x.mp4', 'h')")
    NarrativeRepository.save_transcript_words(c, 1, [
        {"word": w, "start_time": a, "end_time": b, "speaker_id": s} for w, a, b, s in PALAVRAS])
    c.commit()
    yield c
    c.close()


def _dividir(tempo, **extra):
    from src.api.server import app

    return TestClient(app, headers=auth_headers()).post(
        "/api/video/1/split-transcript", json={"start_time": tempo, "new_speaker_id": "Ana", **extra})


def _falantes(c):
    return "".join("A" if r[0] == "Ana" else r[0] for r in c.execute(
        "SELECT speaker_id FROM transcript ORDER BY start_time"))


@pytest.mark.parametrize("extra, esperado", [
    ({}, "CAABBCC"),
    ({"aplicar_seguintes": False}, "CAABBCC"),
    ({"aplicar_seguintes": True}, "CAABBAA"),
])
def test_dividir_so_muda_as_seguintes_se_pedido(banco, extra, esperado):
    r = _dividir(5.90, **extra)
    assert r.status_code == 200, r.text
    assert _falantes(banco) == esperado
    turnos = [t[0] for t in banco.execute("SELECT text FROM dialogue_utterance ORDER BY start_s")]
    assert turnos[:3] == ["Foi,", "hein, Thiago?", "E os"]


def test_dividir_no_meio_da_palavra_vale_da_proxima(banco):
    assert _dividir(5.5).status_code == 200
    assert _falantes(banco) == "CAABBCC"


def test_dividir_dentro_da_ultima_palavra_nao_mexe_na_fala_seguinte(banco):
    r = _dividir(6.30)
    assert r.status_code == 400 and "última palavra" in r.json()["detail"]
    assert _falantes(banco) == "CCCBBCC"
