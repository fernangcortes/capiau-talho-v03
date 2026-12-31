"""Pendências da Revisão T4 do 4C em ``src/api/routes/narrative.py`` (H4).

1. ``POST /api/video/{id}/edit-dialogue`` exige autenticação local.
2. ``POST /api/video/{id}/transcript/realign`` trata falha do alinhador (rollback + HTTPException legível).
3. Sem os pacotes do alinhador neural (``_pacotes_ok`` falso), o realign cai para o modo ``energia``.

Sem rede, sem modelo, sem ffmpeg e sem Qdrant: tudo que toca áudio/índice é substituído.
"""
import sqlite3

import numpy as np
import pytest
from fastapi.testclient import TestClient

from src.api.routes import narrative as rota_narrativa
from src.config import CONFIG
from src.db.schema import init_db
from src.services import modelos_locais as ML
from src.transcription import alinhamento as AL
from tests.auth_helpers import auth_headers

PALAVRAS = [
    ("Ola", 1.00, 1.40),
    ("pessoal", 1.45, 1.90),
    ("tudo", 2.00, 2.30),
    ("bem", 2.35, 2.60),
]


@pytest.fixture
def banco(tmp_path, monkeypatch):
    """Banco SQLite em arquivo com 1 vídeo (áudio fictício existente) e 4 palavras."""
    db_path = tmp_path / "t4_narrative.db"
    monkeypatch.setattr(CONFIG, "DB_PATH", db_path)
    init_db(db_path)
    audio = tmp_path / "fala.wav"
    audio.write_bytes(b"RIFF0000WAVE")  # só precisa existir: o carregamento é substituído
    conn = sqlite3.connect(db_path)
    conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'T4 narrative')")
    conn.execute(
        "INSERT INTO video (id, project_id, filepath, filename, hash) VALUES (1, 1, ?, 'fala.wav', 'h-t4')",
        (str(audio),),
    )
    conn.executemany(
        "INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id, confidence) "
        "VALUES (1, ?, ?, ?, 'Falante A', 0.9)",
        PALAVRAS,
    )
    conn.commit()
    conn.close()
    return db_path


def _tempos(db_path):
    conn = sqlite3.connect(db_path)
    try:
        return [tuple(r) for r in conn.execute(
            "SELECT word, start_time, end_time, confidence FROM transcript WHERE video_id = 1 ORDER BY id"
        )]
    finally:
        conn.close()


def _energia_desloca(monkeypatch, chamadas=None):
    """Substitui o carregamento de áudio e o refino por energia (desloca cada palavra +10 ms)."""
    def _carregar(audio_path, inicio_s=0.0, fim_s=None):
        if chamadas is not None:
            chamadas.append(("carregar", inicio_s, fim_s))
        return np.zeros(16000, dtype=np.float32)

    def _refinar(palavras, amostras, taxa=16000, janela_s=0.08, offset_audio_s=0.0):
        if chamadas is not None:
            chamadas.append(("energia", len(palavras)))
        return [{**p, "start_time": round(p["start_time"] + 0.01, 3), "end_time": round(p["end_time"] + 0.01, 3)}
                for p in palavras]

    monkeypatch.setattr(AL, "_carregar_trecho_16k", _carregar)
    monkeypatch.setattr(AL, "refinar_bordas_por_energia", _refinar)


def _ctc_nao_deve_rodar(*_a, **_k):
    raise AssertionError("alinhar_ctc_ptbr não deveria ser chamado")


# -- 1. edit-dialogue exige auth local -------------------------------------------------------

def test_edit_dialogue_exige_auth_local(banco, monkeypatch):
    from src.api.server import app

    class _BuscaFalsa:
        def index_transcript_chunks(self, *a, **k):
            return None

    monkeypatch.setattr(rota_narrativa.SemanticSearch, "get_instance", staticmethod(lambda: _BuscaFalsa()))
    payload = {"start_time": 1.0, "end_time": 1.9, "new_text": "Ola gente", "speaker_id": "Falante A"}

    anon = TestClient(app)
    r_sem = anon.post("/api/video/1/edit-dialogue", json=payload)
    assert r_sem.status_code == 401
    r_invalido = anon.post("/api/video/1/edit-dialogue", json=payload,
                           headers={"Authorization": "Bearer token-invalido"})
    assert r_invalido.status_code == 401
    assert _tempos(banco)[0][0] == "Ola" and _tempos(banco)[1][0] == "pessoal"  # nada mudou

    auth = TestClient(app, headers=auth_headers())
    r_ok = auth.post("/api/video/1/edit-dialogue", json=payload)
    assert r_ok.status_code == 200, r_ok.text
    assert r_ok.json()["status"] == "success"
    por_tempo = [w for w, *_ in sorted(_tempos(banco), key=lambda t: t[1])]
    assert por_tempo == ["Ola", "gente", "tudo", "bem"]


@pytest.mark.parametrize("caminho", [
    "/api/video/{video_id}/edit-dialogue",
    "/api/video/{video_id}/split-transcript",
    "/api/video/{video_id}/rename-speaker",
    "/api/video/{video_id}/transcript/realign",
])
def test_rotas_que_alteram_transcricao_declaram_require_local_auth(caminho):
    from src.api.security import require_local_auth

    rota = next(r for r in rota_narrativa.router.routes if getattr(r, "path", "") == caminho)
    assert any(d.call is require_local_auth for d in rota.dependant.dependencies)


def _falantes(db_path):
    conn = sqlite3.connect(db_path)
    try:
        return [r[0] for r in conn.execute("SELECT speaker_id FROM transcript WHERE video_id = 1 ORDER BY start_time")]
    finally:
        conn.close()


def _busca_falsa(monkeypatch):
    class _BuscaFalsa:
        def index_transcript_chunks(self, *a, **k):
            return None

    monkeypatch.setattr(rota_narrativa.SemanticSearch, "get_instance", staticmethod(lambda: _BuscaFalsa()))


def test_split_transcript_exige_auth_local(banco, monkeypatch):
    from src.api.server import app

    _busca_falsa(monkeypatch)
    payload = {"start_time": 2.0, "new_speaker_id": "Falante B"}
    anon = TestClient(app)
    assert anon.post("/api/video/1/split-transcript", json=payload).status_code == 401
    assert anon.post("/api/video/1/split-transcript", json=payload,
                     headers={"Authorization": "Bearer token-invalido"}).status_code == 401
    assert _falantes(banco) == ["Falante A"] * 4  # nada mudou

    r_ok = TestClient(app, headers=auth_headers()).post("/api/video/1/split-transcript", json=payload)
    assert r_ok.status_code == 200, r_ok.text
    assert _falantes(banco) == ["Falante A", "Falante A", "Falante B", "Falante B"]


def test_rename_speaker_exige_auth_local(banco, monkeypatch):
    from src.api.server import app

    _busca_falsa(monkeypatch)
    payload = {"old_speaker_id": "Falante A", "new_speaker_id": "Fernando", "global_rename": False,
               "start_time": 0.0, "end_time": 3.0}
    anon = TestClient(app)
    assert anon.post("/api/video/1/rename-speaker", json=payload).status_code == 401
    assert anon.post("/api/video/1/rename-speaker", json=payload,
                     headers={"X-Capiau-Token": "token-invalido"}).status_code == 401
    assert _falantes(banco) == ["Falante A"] * 4  # nada mudou

    r_ok = TestClient(app, headers=auth_headers()).post("/api/video/1/rename-speaker", json=payload)
    assert r_ok.status_code == 200, r_ok.text
    assert _falantes(banco) == ["Fernando"] * 4


# -- 2. realign: falha do alinhador → rollback + erro legível --------------------------------

def test_realign_falha_no_alinhador_neural_faz_rollback_e_erro_legivel(banco, monkeypatch):
    from src.api.server import app

    antes = _tempos(banco)
    monkeypatch.setattr(ML, "_pacotes_ok", lambda m: (True, []))
    monkeypatch.setattr(ML, "baixado", lambda m: True)

    def _ctc_quebra(*_a, **_k):
        raise RuntimeError("ffmpeg falhou ao ler trecho de fala.wav")

    monkeypatch.setattr(AL, "alinhar_ctc_ptbr", _ctc_quebra)
    r = TestClient(app, headers=auth_headers()).post("/api/video/1/transcript/realign", json={"usar_neural": True})
    assert r.status_code == 500
    detalhe = r.json()["detail"]
    assert "Falha ao realinhar a transcrição do vídeo 1" in detalhe
    assert "ffmpeg falhou ao ler trecho" in detalhe
    assert _tempos(banco) == antes


def test_realign_falha_depois_dos_updates_desfaz_tudo(banco, monkeypatch):
    """A falha acontece depois dos UPDATE: sem rollback, get_db() comitaria os tempos novos."""
    from src.api.server import app

    antes = _tempos(banco)
    _energia_desloca(monkeypatch)

    def _sync_quebra(conn, video_id):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(rota_narrativa.NarrativeRepository, "sync_dialogue_utterances", staticmethod(_sync_quebra))
    r = TestClient(app, headers=auth_headers()).post("/api/video/1/transcript/realign", json={})
    assert r.status_code == 500
    assert "database is locked" in r.json()["detail"]
    assert _tempos(banco) == antes


def test_realign_falha_no_modo_energia_e_tratada(banco, monkeypatch):
    from src.api.server import app

    antes = _tempos(banco)

    def _carregar_quebra(*_a, **_k):
        raise RuntimeError("ffmpeg falhou ao ler trecho")

    monkeypatch.setattr(AL, "_carregar_trecho_16k", _carregar_quebra)
    r = TestClient(app, headers=auth_headers()).post("/api/video/1/transcript/realign", json={})
    assert r.status_code == 500
    assert "(modo inalterado)" in r.json()["detail"]
    assert _tempos(banco) == antes


def test_realign_sucesso_energia_mantem_contrato(banco, monkeypatch):
    from src.api.server import app

    _energia_desloca(monkeypatch)
    r = TestClient(app, headers=auth_headers()).post("/api/video/1/transcript/realign", json={})
    assert r.status_code == 200, r.text
    assert r.json() == {"status": "success", "mode": "energia", "speaker_id": "Falante A", "updated_words": 4}
    assert [round(s, 3) for _, s, _, _ in _tempos(banco)] == [1.01, 1.46, 2.01, 2.36]


def test_realign_sem_auth_continua_401(banco):
    from src.api.server import app

    assert TestClient(app).post("/api/video/1/transcript/realign", json={}).status_code == 401


# -- 3. pacotes do alinhador neural ausentes → modo energia ----------------------------------

def test_realign_pacotes_ausentes_cai_para_energia(banco, monkeypatch):
    from src.api.server import app

    chamadas = []
    _energia_desloca(monkeypatch, chamadas)
    monkeypatch.setattr(ML, "baixado", lambda m: True)  # modelo no disco...
    monkeypatch.setattr(ML, "_pacotes_ok", lambda m: (False, ["torch", "transformers"]))  # ...sem pacotes
    monkeypatch.setattr(AL, "alinhar_ctc_ptbr", _ctc_nao_deve_rodar)

    r = TestClient(app, headers=auth_headers()).post("/api/video/1/transcript/realign", json={"usar_neural": True})
    assert r.status_code == 200, r.text
    corpo = r.json()
    assert corpo["mode"] == "energia"
    assert corpo["updated_words"] == 4
    assert "torch" in corpo["aviso"] and "transformers" in corpo["aviso"]
    assert ("energia", 4) in chamadas


@pytest.mark.parametrize("erro", [
    ML.ModeloNaoBaixado("Wav2Vec2: falta instalar torch"),
    ImportError("No module named 'torch'"),
    ValueError("Trecho muito longo (300.0 s) para alinhamento CTC neural"),
])
def test_realign_neural_inviavel_em_execucao_cai_para_energia(banco, monkeypatch, erro):
    from src.api.server import app

    _energia_desloca(monkeypatch)
    monkeypatch.setattr(ML, "baixado", lambda m: True)
    monkeypatch.setattr(ML, "_pacotes_ok", lambda m: (True, []))

    def _ctc(*_a, **_k):
        raise erro

    monkeypatch.setattr(AL, "alinhar_ctc_ptbr", _ctc)
    r = TestClient(app, headers=auth_headers()).post("/api/video/1/transcript/realign", json={"usar_neural": True})
    assert r.status_code == 200, r.text
    assert r.json()["mode"] == "energia"
    assert "modo energia" in r.json()["aviso"]


def test_realign_ctc_com_contagem_divergente_cai_para_energia(banco, monkeypatch):
    from src.api.server import app

    _energia_desloca(monkeypatch)
    monkeypatch.setattr(ML, "baixado", lambda m: True)
    monkeypatch.setattr(ML, "_pacotes_ok", lambda m: (True, []))
    monkeypatch.setattr(AL, "alinhar_ctc_ptbr", lambda *a, **k: [{"start_time": 1.0, "end_time": 1.2, "confidence": 0.8}])
    r = TestClient(app, headers=auth_headers()).post("/api/video/1/transcript/realign", json={"usar_neural": True})
    assert r.status_code == 200, r.text
    assert r.json()["mode"] == "energia"
    assert "1 palavras para 4" in r.json()["aviso"]


def test_realign_ctc_ok_mantem_modo_ctc(banco, monkeypatch):
    from src.api.server import app

    monkeypatch.setattr(ML, "baixado", lambda m: True)
    monkeypatch.setattr(ML, "_pacotes_ok", lambda m: (True, []))
    monkeypatch.setattr(AL, "refinar_bordas_por_energia", _ctc_nao_deve_rodar)
    novas = [{"start_time": s + 0.05, "end_time": e + 0.05, "confidence": 0.97} for _, s, e in PALAVRAS]
    monkeypatch.setattr(AL, "alinhar_ctc_ptbr", lambda *a, **k: novas)
    r = TestClient(app, headers=auth_headers()).post("/api/video/1/transcript/realign", json={"usar_neural": True})
    assert r.status_code == 200, r.text
    assert r.json() == {"status": "success", "mode": "ctc_ptbr", "speaker_id": "Falante A", "updated_words": 4}
    assert [round(s, 2) for _, s, _, _ in _tempos(banco)] == [1.05, 1.50, 2.05, 2.40]
    # A nota do alinhador (0.97) não substitui a confiança da transcrição.
    assert [c for *_, c in _tempos(banco)] == [0.9] * 4


# -- Original no HD externo desligado: usa o proxy local -------------------------------------

@pytest.mark.parametrize("tem_proxy", [True, False])
def test_realign_e_edicao_usam_proxy_sem_o_original(banco, monkeypatch, tmp_path, tem_proxy):
    from src.api.server import app

    proxies = tmp_path / "proxies"
    proxies.mkdir()
    monkeypatch.setattr(CONFIG, "PROXIES_DIR", proxies)
    monkeypatch.setattr(CONFIG, "ORIGINALS_DIR", tmp_path / "originals")
    (tmp_path / "fala.wav").unlink()
    proxy = proxies / "proxy_vid_1.mp4"
    if tem_proxy:
        proxy.write_bytes(b"x")
    ouvidos = []
    monkeypatch.setattr(AL, "_carregar_trecho_16k",
                        lambda p, **k: ouvidos.append(p) or np.zeros(16000, dtype=np.float32))

    class _BuscaFalsa:
        def index_transcript_chunks(self, *a, **k):
            return None

    monkeypatch.setattr(rota_narrativa.SemanticSearch, "get_instance", staticmethod(lambda: _BuscaFalsa()))
    cli = TestClient(app, headers=auth_headers())
    r = cli.post("/api/video/1/transcript/realign", json={})
    e = cli.post("/api/video/1/edit-dialogue", json={
        "start_time": 1.0, "end_time": 1.9, "new_text": "Ola gente", "speaker_id": "Falante A"})
    assert (r.status_code, e.status_code) == (200, 200), (r.text, e.text)
    assert r.json()["mode"] == ("energia" if tem_proxy else "inalterado")
    assert e.json()["alignment_mode"] == ("lcs_energia" if tem_proxy else "lcs")
    assert ouvidos == ([proxy, proxy] if tem_proxy else [])
