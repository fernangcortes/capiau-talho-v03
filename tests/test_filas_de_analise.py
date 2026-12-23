"""Quem entra nas filas de transcrição e de análise de imagem, e o que a tela diz que sai do computador.

O status do vídeo guarda só a última etapa: a análise de imagem troca 'transcribed' por
'analyzed'. As filas não podem usar só ele, senão pagam a transcrição de novo ou deixam
sem descrição o bastidor transcrito antes. Banco temporário; nada toca rede nem o banco real.
"""
import pytest

from src.config import CONFIG
from src.db.connection import get_db
from src.db.schema import init_db
from src.services.vision_batch import _select_videos
from src.transcription.motores import o_que_vai_para_a_nuvem
from src.worker_transcricao import selecionar

# id, tipo, status, tem fala gravada, esforco_analisado, tem descrição de quadro
VIDEOS = [
    (1, "broll", "ingested", False, None, False),          # nada feito
    (2, "broll", "transcribed", True, None, False),        # só a fala: falta a imagem
    (3, "broll", "transcribed", False, None, False),       # ouvido e sem fala: falta a imagem
    (4, "broll", "analyzed", True, "completo", True),      # tudo feito
    (5, "broll", "analyzed", False, "completo", True),     # imagem feita, sem fala gravada
    (6, "broll", "transcribed", True, "completo", True),   # retranscrito depois da imagem
    (7, "broll", "transcribed", True, None, True),         # idem, analisado antes de existir a coluna do esforço
    (8, "broll", "error", True, None, False),              # a imagem falhou depois da fala
    (9, "broll", "transcribing", True, None, False),       # interrompido no meio
    (10, "interview", "transcribed", True, None, False),   # entrevista não vai para a visão
    (11, "interview", "analyzed", True, "completo", True),
    (12, "interview", "ingested", False, None, False),
]


@pytest.fixture
def banco(tmp_path, monkeypatch):
    caminho = tmp_path / "filas.db"
    monkeypatch.setattr(CONFIG, "DB_PATH", caminho)
    init_db(caminho)
    with get_db() as conn:
        conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'teste')")
        for vid, tipo, status, fala, esforco, quadro in VIDEOS:
            conn.execute("INSERT INTO video (id, project_id, filename, filepath, hash, duration, video_type, status, "
                         "esforco_analisado) VALUES (?, 1, ?, ?, ?, 60, ?, ?, ?)",
                         (vid, f"v{vid}.mp4", f"C:/nao/existe/v{vid}.mp4", f"h{vid}", tipo, status, esforco))
            if fala:
                conn.execute("INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id) "
                             "VALUES (?, 'oi', 0, 1, 'A')", (vid,))
            if quadro:
                conn.execute("INSERT INTO video_keyframe (project_id, video_id, timestamp, descricao) VALUES (1, ?, 1.0, 'x')", (vid,))
        conn.commit()
    return caminho


def _ids(linhas):
    return [r["id"] for r in linhas]


def test_transcricao_pula_quem_ja_tem_fala(banco):
    assert _ids(selecionar(1, None, False)) == [1, 5, 9, 12]


def test_transcricao_por_lista_de_ids_segue_a_mesma_regra(banco):
    assert _ids(selecionar(1, [1, 4, 6], False)) == [1]


def test_transcricao_com_force_refaz_tudo(banco):
    assert len(selecionar(1, None, True)) == len(VIDEOS)


def test_visao_pega_o_transcrito_que_nunca_teve_a_imagem_analisada(banco):
    with get_db() as conn:
        fila = sorted(_ids(_select_videos(conn, 1, False)))
    assert fila == [1, 2, 3, 8]


def test_visao_com_force_pega_tudo_menos_entrevista(banco):
    with get_db() as conn:
        fila = sorted(_ids(_select_videos(conn, 1, True)))
    assert fila == [1, 2, 3, 4, 5, 6, 7, 8, 9]


def test_rota_antiga_de_lote_usa_a_mesma_fila(banco, monkeypatch):
    from fastapi import BackgroundTasks
    from src.api.routes import media
    feitos = []
    monkeypatch.setattr(media.PipelineService, "transcribe_video", lambda vid, caminho: feitos.append(vid))
    tarefas = BackgroundTasks()
    assert media.trigger_transcribe_all(1, tarefas)["count"] == 4
    for t in tarefas.tasks:
        t.func(*t.args, **t.kwargs)
    assert feitos == [1, 5, 9, 12]


@pytest.mark.parametrize("motor, idioma, whisper, esperado", [
    (None, "pt", None, "som"),
    ("assemblyai_universal_35", "pt", None, "som"),
    ("deepgram_nova_3", "pt", None, "som"),
    ("whisper", "pt", "large-v3-turbo", "texto_da_fala"),
    ("nvidia_parakeet", "pt", None, "texto_da_fala"),
    ("whisper", "pt", "medium.en", "som"),      # só inglês: em português cai na AssemblyAI
    ("sensevoice", "pt", None, "som"),
])
def test_o_que_sai_do_computador_segue_o_motor_que_roda_de_fato(motor, idioma, whisper, esperado):
    assert o_que_vai_para_a_nuvem(motor, idioma, whisper) == [esperado, "quadros", "fotos"]


def test_api_de_configuracoes_informa_o_que_vai_para_a_nuvem(banco):
    from src.api.routes.settings import get_settings
    from src.services.settings_service import SettingsService
    SettingsService.invalidate()
    try:
        assert get_settings(None)["vai_para_a_nuvem"] == ["som", "quadros", "fotos"]
        with get_db() as conn:
            conn.execute("INSERT INTO app_setting (key, value_json) VALUES ('transcription.engine', '\"whisper\"')")
            conn.commit()
        SettingsService.invalidate()
        assert get_settings(None)["vai_para_a_nuvem"] == ["texto_da_fala", "quadros", "fotos"]
    finally:
        SettingsService.invalidate()
