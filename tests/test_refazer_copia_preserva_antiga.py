"""Refazer a cópia de trabalho (proxy): a antiga só sai quando a nova está pronta.

Os originais do acervo ficam num HD externo quase sempre desligado; perder a cópia é ficar sem
imagem até religar o HD. Vídeos reais gerados pelo ffmpeg, banco e pastas temporários."""
import shutil
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src.api.server import app
from src.config import CONFIG
from src.core.tasks import TASK_MANAGER
from src.db.connection import get_db
from src.db.repositories.media import MediaRepository
from src.db.schema import init_db
from src.services import ingest as mod
from src.services.ingest import IngestService
from tests.auth_helpers import auth_headers

DURACAO = 3.0


def _video(caminho: Path, cor: str) -> Path:
    fonte = f"testsrc=s=320x180:r=10:d={DURACAO}" if cor == "barras" else f"color={cor}:s=160x90:r=10:d={DURACAO}"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", fonte,
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(caminho)], check=True)
    return caminho


class _NaHora:
    """Executor que roda a tarefa na própria chamada: o teste vê o resultado sem esperar thread."""
    def submit(self, fn, *a, **k):
        fn(*a, **k)


@pytest.fixture(scope="module")
def moldes(tmp_path_factory):
    """Banco vazio e cópia vermelha feitos uma vez; cada teste recebe os seus."""
    pasta = tmp_path_factory.mktemp("moldes")
    init_db(pasta / "copia.db")
    return pasta / "copia.db", _video(pasta / "vermelho.mp4", "red")


@pytest.fixture
def cena(tmp_path, monkeypatch, moldes):
    """Vídeo 1 com falha marcada, cópia vermelha pronta, capa e miniaturas antigas. Original ausente."""
    for nome in ("PROXIES_DIR", "CACHE_DIR", "THUMBNAILS_DIR"):
        pasta = tmp_path / nome.lower()
        pasta.mkdir()
        monkeypatch.setattr(CONFIG, nome, pasta)
    monkeypatch.setattr(CONFIG, "DB_PATH", tmp_path / "copia.db")
    shutil.copyfile(moldes[0], tmp_path / "copia.db")
    monkeypatch.setattr(TASK_MANAGER, "executor", _NaHora())
    monkeypatch.setattr(IngestService, "_generate_waveform_task", staticmethod(lambda *a: None))
    with get_db() as conn:
        conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'teste')")
        conn.execute("INSERT INTO video (id, project_id, filename, filepath, hash, duration, video_type, category, status) "
                     "VALUES (1, 1, 'a.mp4', ?, 'h1', ?, 'broll', 'cena', 'error')",
                     (str(tmp_path / "hd" / "a.mp4"), DURACAO))
        conn.commit()
    shutil.copyfile(moldes[1], _copia())
    for nome in ("thumb_1.jpg", "thumb_1_seq_0001.jpg", "thumb_1_seq_0002_hq.jpg", "thumb_12_seq_0001.jpg"):
        (CONFIG.THUMBNAILS_DIR / nome).write_bytes(b"antiga")
    yield tmp_path
    TASK_MANAGER.remove_progress("1")
    TASK_MANAGER.remove_progress("thumbs-1")


def _copia() -> Path:
    return CONFIG.PROXIES_DIR / "proxy_vid_1.mp4"


def _original(cena: Path) -> Path:
    (cena / "hd").mkdir(exist_ok=True)
    return cena / "hd" / "a.mp4"


def _linha():
    with get_db() as conn:
        return MediaRepository.get_video(conn, 1)


def _miniatura(nome: str) -> bytes:
    return (CONFIG.THUMBNAILS_DIR / nome).read_bytes()


@pytest.mark.parametrize("rota", ["/api/video/1/retry", "/api/project/1/retry-failed"])
def test_original_ausente_mantem_a_copia_e_explica(cena, rota):
    antes = _copia().read_bytes()

    r = TestClient(app).post(rota, headers=auth_headers())

    assert r.status_code == 200
    assert _copia().exists(), "a única cópia foi apagada"
    assert _copia().read_bytes() == antes
    linha = _linha()
    assert linha["status"] == "error"
    assert "original" in linha["error_message"].lower() and "a.mp4" in linha["error_message"]
    assert TASK_MANAGER.get_progress()["1"]["status"] == "failed"
    assert _miniatura("thumb_1.jpg") == b"antiga"
    assert _miniatura("thumb_1_seq_0001.jpg") == b"antiga"


def test_original_ausente_nem_chama_o_ffmpeg(cena, monkeypatch):
    chamadas = []
    monkeypatch.setattr(mod, "generate_video_proxy", lambda *a, **k: chamadas.append(1) or False)
    IngestService._generate_video_proxy_task(1, cena / "hd" / "a.mp4", DURACAO)
    assert chamadas == []


def test_falha_do_ffmpeg_mantem_a_copia(cena):
    _original(cena).write_bytes(b"isto nao e um video")
    antes = _copia().read_bytes()

    IngestService._generate_video_proxy_task(1, _original(cena), DURACAO)

    assert _copia().exists() and _copia().read_bytes() == antes
    assert _linha()["status"] == "error"


def test_copia_antiga_continua_servindo_durante_a_geracao(cena, monkeypatch):
    _video(_original(cena), "blue")
    antes, vista = _copia().read_bytes(), []
    gerar = mod.generate_video_proxy

    def gerar_olhando(*a, **k):
        vista.append(_copia().exists() and _copia().read_bytes() == antes)
        return gerar(*a, **k)

    monkeypatch.setattr(mod, "generate_video_proxy", gerar_olhando)
    IngestService._generate_video_proxy_task(1, _original(cena), DURACAO)

    assert vista == [True]
    assert _copia().read_bytes() != antes
    assert _linha()["status"] == "ingested" and not _linha()["error_message"]


def test_copia_nova_refaz_capa_e_miniaturas(cena):
    _video(_original(cena), "blue")

    IngestService._generate_video_proxy_task(1, _original(cena), DURACAO)

    for nome in ("thumb_1.jpg", "thumb_1_seq_0001.jpg"):
        assert _miniatura(nome) != b"antiga", f"{nome} ainda é da cópia antiga"
    assert not (CONFIG.THUMBNAILS_DIR / "thumb_1_seq_0002_hq.jpg").exists()
    assert _miniatura("thumb_12_seq_0001.jpg") == b"antiga", "mexeu na miniatura de outro vídeo"


def test_original_ausente_nao_devolve_video_analisado_a_fila(cena):
    with get_db() as conn:
        MediaRepository.update_video_status(conn, 1, "analyzed")
    IngestService._generate_video_proxy_task(1, cena / "hd" / "a.mp4", DURACAO)
    assert _linha()["status"] == "analyzed"
    assert "foi mantida" in _linha()["error_message"]


def test_original_ausente_e_sem_copia_marca_falha(cena):
    _copia().unlink()
    IngestService._generate_video_proxy_task(1, cena / "hd" / "a.mp4", DURACAO)
    assert _linha()["status"] == "error"
    assert "sem cópia" in _linha()["error_message"]


def test_capa_respeita_o_instante_escolhido(cena):
    _video(_original(cena), "blue")
    with get_db() as conn:
        MediaRepository.set_thumbnail_time(conn, 1, 2.0)
    IngestService._generate_video_proxy_task(1, _original(cena), DURACAO)
    assert _linha()["thumbnail_time"] == 2.0


def test_capa_com_instante_alem_do_fim_nao_deixa_a_antiga(cena):
    _video(_copia(), "barras")
    instante = IngestService._refazer_capa(1, _copia(), DURACAO, 60.0)
    assert instante == 1.0
    assert _miniatura("thumb_1.jpg") != b"antiga"
    assert not (CONFIG.THUMBNAILS_DIR / "thumb_1.nova.jpg").exists()


def test_copia_que_nao_abre_deixa_a_capa_antiga(cena):
    _copia().write_bytes(b"nada")
    assert IngestService._refazer_capa(1, _copia(), DURACAO) is None
    assert _miniatura("thumb_1.jpg") == b"antiga"


def test_refazer_a_cor_tambem_troca_as_miniaturas(cena):
    _video(_original(cena), "blue")
    IngestService.regenerar_proxy_cor_task(1)
    TASK_MANAGER.remove_progress("proxy-cor-1")
    assert _miniatura("thumb_1.jpg") != b"antiga"
    assert _miniatura("thumb_1_seq_0001.jpg") != b"antiga"


def _analise(status, quadros):
    """Quadros gravados: (fim do trecho, descrição)."""
    with get_db() as conn:
        MediaRepository.update_video_status(conn, 1, status)
        conn.executemany("INSERT INTO video_keyframe (project_id, video_id, timestamp, start_time, end_time, descricao) "
                         "VALUES (1, 1, 0, 0, ?, ?)", quadros)


@pytest.mark.parametrize("status, quadros, final", [
    ("analyzed", [(1.5, "Mesa"), (3.0, "Porta")], "analyzed"),
    ("transcribed", [(3.0, "Porta")], "transcribed"),
    ("analyzed", [(1.5, "Mesa")], "ingested"),                                 # feita sobre cópia cortada
    ("analyzed", [(1.5, "Mesa"), (3.0, "Análise falhou")], "ingested"),
    ("analyzed", [(3.0, "Análise indisponível por erro de requisição")], "ingested"),
    ("analyzed", [], "ingested"),
    ("error", [(3.0, "Porta")], "ingested"),                                   # falha marcada à mão volta à fila
])
def test_so_a_analise_parcial_volta_para_a_fila(cena, status, quadros, final):
    from src.services.vision_batch import _select_videos
    _video(_original(cena), "blue")
    _analise(status, quadros)

    IngestService._generate_video_proxy_task(1, _original(cena), DURACAO)

    assert _linha()["status"] == final
    with get_db() as conn:
        assert bool(_select_videos(conn, 1, False)) == (final == "ingested")


def test_material_de_audio_analisado_nao_volta_para_a_fila(cena, monkeypatch):
    _video(_original(cena), "blue")
    _analise("analyzed", [])
    monkeypatch.setattr(mod, "detectar_natureza", lambda *a: mod.NATUREZA_AUDIO)
    IngestService._generate_video_proxy_task(1, _original(cena), DURACAO)
    assert _linha()["status"] == "analyzed"


def test_falha_do_ffmpeg_nao_devolve_video_analisado_a_fila(cena):
    _original(cena).write_bytes(b"isto nao e um video")
    _analise("analyzed", [(3.0, "Porta")])
    IngestService._generate_video_proxy_task(1, _original(cena), DURACAO)
    assert _linha()["status"] == "analyzed" and "FFmpeg" in _linha()["error_message"]


def _cancelar():
    assert TestClient(app).post("/api/video/1/cancel-conversion", headers=auth_headers()).status_code == 200


def _reiniciar():
    with get_db() as conn:
        MediaRepository.reset_stuck_tasks(conn)


INTEIRA, PARCIAL = [(3.0, "Porta")], [(1.5, "Mesa")]


@pytest.mark.parametrize("interromper", [_cancelar, _reiniciar])
@pytest.mark.parametrize("status, quadros, final", [
    ("analyzed", INTEIRA, "analyzed"),
    ("transcribed", INTEIRA, "transcribed"),
    ("analyzed", PARCIAL, "ingested"),
    ("error", INTEIRA, "error"),        # a falha anotada continua valendo, com o texto dela
])
def test_conversao_interrompida_volta_ao_que_era(cena, monkeypatch, interromper, status, quadros, final):
    _video(_original(cena), "blue")
    _analise(status, quadros)
    if status == "error":
        with get_db() as conn:
            MediaRepository.update_video_status(conn, 1, status, error_message="Marcado à mão")
    vista = []

    def gerar(*a, **k):
        assert _linha()["status"] == "transcribing"     # é o que mostra o botão de cancelar
        interromper()
        vista.append((_linha()["status"], _linha()["error_message"]))
        TASK_MANAGER.update_progress("1", 0.0, "cancelled")
        return False

    monkeypatch.setattr(mod, "generate_video_proxy", gerar)
    IngestService._generate_video_proxy_task(1, _original(cena), DURACAO)
    TASK_MANAGER.cancelled_tasks.discard("1")

    assert vista == [(final, "Marcado à mão" if status == "error" else None)]
    assert _linha()["status"] == final
    assert _copia().exists()


@pytest.mark.parametrize("interromper", [_cancelar, _reiniciar])
@pytest.mark.parametrize("status", ["analyzing", "transcribing"])
def test_analise_ou_fala_interrompida_volta_para_a_fila(cena, interromper, status):
    _analise(status, INTEIRA)
    interromper()
    TASK_MANAGER.cancelled_tasks.discard("1")
    assert _linha()["status"] == "ingested"


def test_refazer_de_novo_no_meio_da_conversao_nao_perde_a_analise(cena):
    from src.db.repositories.media import NOTA_REFAZENDO_PROXY
    _video(_original(cena), "blue")
    _analise("analyzed", INTEIRA)
    with get_db() as conn:
        MediaRepository.update_video_status(conn, 1, "transcribing", error_message=NOTA_REFAZENDO_PROXY["analyzed"])
    IngestService._generate_video_proxy_task(1, _original(cena), DURACAO)
    assert _linha()["status"] == "analyzed" and not _linha()["error_message"]
