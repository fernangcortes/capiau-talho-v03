"""Cada tentativa de transcrição deixa escrito como terminou, e a fila obedece.

Áudio e detector são reais (ffmpeg); só o transcritor da nuvem é falso. Banco temporário."""
import sqlite3
import subprocess

import pytest

from src.config import CONFIG
from src.db.connection import get_db
from src.db.repositories.media import MediaRepository
from src.db.schema import init_db
from src.services import pipeline as mod
from src.worker_transcricao import selecionar, so_detectar


def _midia(caminho, audio):
    cmd = ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=gray:s=64x64:r=5:d=4"]
    if audio:
        cmd += ["-f", "lavfi", "-i", audio, "-c:a", "aac"]
    subprocess.run(cmd + ["-c:v", "libx264", "-shortest", str(caminho)], check=True)
    return caminho


@pytest.fixture
def cena(tmp_path, monkeypatch):
    banco = tmp_path / "fala.db"
    monkeypatch.setattr(CONFIG, "DB_PATH", banco)
    monkeypatch.setattr(CONFIG, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(CONFIG, "PROXIES_DIR", tmp_path / "sem_copias")
    init_db(banco)
    arquivos = {1: _midia(tmp_path / "mudo.mp4", "anullsrc=r=16000:cl=mono:d=4"), 2: _midia(tmp_path / "sem_faixa.mp4", None),
                3: tmp_path / "hd_desligado.mp4"}
    with get_db() as conn:
        conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'teste')")
        for vid, caminho in arquivos.items():
            conn.execute("INSERT INTO video (id, project_id, filename, filepath, hash, duration, video_type, status) "
                         "VALUES (?, 1, ?, ?, ?, 4, 'broll', 'ingested')", (vid, caminho.name, str(caminho), f"h{vid}"))
        conn.commit()
    monkeypatch.setattr(mod.SettingsService.get_settings(1).__class__, "api_key", lambda self, p: "chave-de-teste")
    return arquivos


def _video(vid):
    with get_db() as conn:
        return MediaRepository.get_video(conn, vid)


def _fila():
    return [r["id"] for r in selecionar(1, None, False)]


def _analisar_imagem(*ids):
    """A análise de imagem troca o status e era aí que o resultado da fala se perdia."""
    with get_db() as conn:
        for vid in ids:
            MediaRepository.update_video_status(conn, vid, "analyzed")
        conn.commit()


def test_sem_fala_sem_audio_e_falha_ficam_diferentes(cena):
    for vid, caminho in cena.items():
        mod.PipelineService.transcribe_video(vid, caminho)
    assert [_video(v)["fala_resultado"] for v in (1, 2, 3)] == ["sem_fala", "sem_audio", "falhou"]
    assert "hd_desligado.mp4" in _video(3)["fala_motivo"] and _video(3)["status"] == "error"
    assert _video(1)["fala_em"]
    _analisar_imagem(1, 2, 3)
    assert _fila() == [3]


def test_so_detectar_nao_transcreve_e_nao_mexe_no_status(cena, monkeypatch):
    monkeypatch.setattr(mod, "transcrever", lambda *a, **k: pytest.fail("não pode transcrever"))
    _analisar_imagem(1, 2, 3)
    so_detectar(1, selecionar(1, None, False))
    assert _fila() == [3]
    assert [_video(v)["status"] for v in (1, 2, 3)] == ["analyzed"] * 3


def test_insistir_num_video_sem_fala_pula_o_detector(cena, monkeypatch):
    from fastapi import BackgroundTasks
    from src.api.routes import media
    pedidos = []
    monkeypatch.setattr(media.PipelineService, "transcribe_video", lambda *a, **k: pedidos.append(k))
    with get_db() as conn:
        for _ in range(2):
            t = BackgroundTasks()
            media.trigger_transcribe(1, t, conn)
            t.tasks[0].func(*t.tasks[0].args, **t.tasks[0].kwargs)
            MediaRepository.set_fala_resultado(conn, 1, "sem_fala")
    assert pedidos == [{"ignorar_detector": False}, {"ignorar_detector": True}]


def test_erro_do_transcritor_volta_a_fila_mas_nao_apaga_fala_antiga(cena, monkeypatch):
    def cai(*a, **k):
        raise mod.ErroASR("sem internet")
    monkeypatch.setattr(mod, "transcrever", cai)
    assert mod.PipelineService.transcribe_video(1, cena[1], ignorar_detector=True) is False
    assert (_video(1)["fala_resultado"], _video(1)["fala_motivo"]) == ("falhou", "sem internet")
    assert 1 in _fila()
    with get_db() as conn:
        conn.execute("INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id) VALUES (1, 'oi', 0, 1, 'A')")
        conn.commit()
    mod.PipelineService.transcribe_video(1, cena[1], ignorar_detector=True)
    assert _video(1)["fala_resultado"] == "com_fala" and "sem internet" in _video(1)["fala_motivo"]
    _analisar_imagem(1)
    assert 1 not in _fila()


def test_banco_antigo_ganha_as_colunas_e_marca_quem_ja_tem_fala(tmp_path):
    caminho = tmp_path / "antigo.db"
    init_db(caminho)
    c = sqlite3.connect(caminho)
    for coluna in ("fala_resultado", "fala_motivo", "fala_em"):
        c.execute(f"ALTER TABLE video DROP COLUMN {coluna}")
    for vid in (1, 2):
        c.execute("INSERT INTO video (id, project_id, filename, filepath, hash, status) VALUES (?, 1, 'a', 'a', ?, 'analyzed')", (vid, f"h{vid}"))
    c.execute("INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id) VALUES (1, 'oi', 0, 1, 'A')")
    c.commit(); c.close()
    init_db(caminho); init_db(caminho)
    c = sqlite3.connect(caminho)
    assert c.execute("SELECT id, fala_resultado FROM video ORDER BY id").fetchall() == [(1, "com_fala"), (2, None)]
    c.close()


def test_hd_desligado_usa_a_copia_local_so_se_estiver_inteira(cena, tmp_path, monkeypatch):
    monkeypatch.setattr(CONFIG, "PROXIES_DIR", tmp_path)
    _midia(tmp_path / "proxy_vid_3.mp4", "anullsrc=r=16000:cl=mono:d=4")
    mod.PipelineService.transcribe_video(3, cena[3])
    assert _video(3)["fala_resultado"] == "sem_fala"
    with get_db() as conn:
        conn.execute("UPDATE video SET duration = 540 WHERE id = 3")
        conn.commit()
    mod.PipelineService.transcribe_video(3, cena[3])
    assert _video(3)["fala_resultado"] == "falhou" and "cortada (4 s de 540 s)" in _video(3)["fala_motivo"]
