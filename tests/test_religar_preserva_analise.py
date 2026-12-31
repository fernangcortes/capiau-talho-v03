"""Religar mídias (HD com outra letra, pasta mudada) não devolve à análise o que já foi analisado.

Pastas temporárias; a letra do HD é simulada, porque o teste não pode criar uma unidade."""
import shutil
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src.api.server import app
from src.config import CONFIG
from src.db.connection import get_db
from src.db.repositories.media import MediaRepository
from src.db.schema import init_db
from src.services import ingest
from src.services.vision_batch import _select_photos, _select_videos
from tests.auth_helpers import auth_headers


@pytest.fixture(scope="module")
def molde(tmp_path_factory):
    banco = tmp_path_factory.mktemp("molde") / "r.db"
    init_db(banco)
    return banco


@pytest.fixture
def cena(tmp_path, monkeypatch, molde):
    """Um vídeo e uma foto analisados, com os originais fora do lugar; os arquivos estão em `novo`."""
    monkeypatch.setattr(CONFIG, "DB_PATH", tmp_path / "r.db")
    monkeypatch.setattr(CONFIG, "CACHE_DIR", tmp_path / "cache")
    shutil.copyfile(molde, tmp_path / "r.db")
    novo = tmp_path / "novo"
    novo.mkdir()
    (novo / "a.mp4").write_bytes(b"video")
    (novo / "b.jpg").write_bytes(b"foto")
    with get_db() as conn:
        conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'teste')")
        conn.execute("INSERT INTO video (id, project_id, filename, filepath, hash, duration, video_type, status) "
                     "VALUES (1, 1, 'a.mp4', 'Q:/antigo/a.mp4', ?, 3, 'broll', 'analyzed')",
                     (ingest.compute_hash(novo / "a.mp4"),))
        conn.execute("INSERT INTO photo (id, project_id, filename, filepath, hash, status) "
                     "VALUES (1, 1, 'b.jpg', 'Q:/antigo/b.jpg', ?, 'analyzed')",
                     (ingest.compute_hash(novo / "b.jpg"),))
    return novo


def _linha(tabela):
    with get_db() as conn:
        return dict(conn.execute(f"SELECT * FROM {tabela} WHERE id = 1").fetchone())


def _na_fila():
    with get_db() as conn:
        return len(_select_videos(conn, 1, False)), len(_select_photos(conn, 1, False))


def _religar(rota, pasta):
    corpo = {"/api/project/1/relink": {"project_id": 1, "search_folder": str(pasta)},
             "/api/projects/1/relink": {"search_dir": str(pasta)},
             "/api/video/1/relink": {"new_filepath": str(pasta / "a.mp4")}}[rota]
    r = TestClient(app).post(rota, json=corpo, headers=auth_headers())
    assert r.status_code == 200, r.text


PROJETO = ["/api/project/1/relink", "/api/projects/1/relink"]
TODAS = PROJETO + ["/api/video/1/relink"]


@pytest.mark.parametrize("rota", TODAS)
def test_mesmo_arquivo_em_outra_pasta_continua_analisado(cena, rota):
    _religar(rota, cena)
    assert Path(_linha("video")["filepath"]) == cena / "a.mp4"
    assert _linha("video")["status"] == "analyzed"
    if rota in PROJETO:
        assert Path(_linha("photo")["filepath"]) == cena / "b.jpg"
    assert _na_fila() == (0, 0)


@pytest.mark.parametrize("rota", TODAS)
def test_arquivo_diferente_com_o_mesmo_nome_volta_para_a_fila(cena, rota):
    (cena / "a.mp4").write_bytes(b"outro video")
    (cena / "b.jpg").write_bytes(b"outra foto")
    _religar(rota, cena)
    assert _na_fila() == (1, 1 if rota in PROJETO else 0)


@pytest.mark.parametrize("rota", TODAS)
def test_so_a_letra_do_hd_mudou_nem_le_o_arquivo(cena, rota, monkeypatch):
    """Ler 10 MB de cada um dos 2 mil originais levaria minutos num HD externo."""
    outra_letra = "Q:/" + Path(cena).relative_to(Path(cena).anchor).as_posix().upper()
    with get_db() as conn:
        conn.execute("UPDATE video SET filepath = ?", (f"{outra_letra}/a.mp4",))
        conn.execute("UPDATE photo SET filepath = ?", (f"{outra_letra}/b.jpg",))
    monkeypatch.setattr(ingest, "compute_hash", lambda *_: pytest.fail("leu o arquivo"))
    _religar(rota, cena)
    assert _linha("video")["filepath"][0].upper() != "Q"
    assert _na_fila() == (0, 0)


def test_aviso_de_original_ausente_some_e_os_outros_ficam(cena):
    for mensagem, fica in (("Arquivo original não encontrado: Q:/antigo/a.mp4. Ligue o HD", None),
                           ("Aviso: 1 de 8 quadros falharam na análise visual.",) * 2):
        with get_db() as conn:
            conn.execute("UPDATE video SET filepath = 'Q:/antigo/a.mp4'")
            MediaRepository.update_video_status(conn, 1, "analyzed", error_message=mensagem)
        _religar("/api/project/1/relink", cena)
        assert _linha("video")["error_message"] == fica


def test_video_com_falha_religado_volta_para_a_fila_como_antes(cena):
    with get_db() as conn:
        MediaRepository.update_video_status(conn, 1, "error", error_message="Falha na compressão")
    _religar("/api/project/1/relink", cena)
    assert _linha("video")["status"] == "ingested" and _linha("video")["error_message"] is None
