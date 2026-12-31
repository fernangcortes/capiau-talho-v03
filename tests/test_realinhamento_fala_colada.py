"""Editar uma fala colada nas vizinhas não pode invadir nem partir a fala do outro falante.

Caso real (vídeo 57): "Foi, hein, Thiago?" (Falante C, 5,42–6,58 s) salva como
"Foi, hein, Thiago? Dois." gravava "Dois." em 6,58–6,66, no meio de "E os dois são bons."
(Falante B). Sem rede, sem modelo e sem ffmpeg.
"""
import math
import sqlite3

import numpy as np
import pytest

from src.db.repositories.narrative import NarrativeRepository
from src.db.schema import SCHEMA_SQL
from src.services import modelos_locais as ML
from src.transcription import alinhamento as AL

PALAVRAS = [
    ("ao", 4.20, 4.34, "Falante B"), ("contrário.", 4.34, 5.04, "Falante B"),
    ("Foi,", 5.42, 5.90, "Falante C"), ("hein,", 5.90, 5.98, "Falante C"), ("Thiago?", 5.98, 6.58, "Falante C"),
    ("E", 6.58, 6.62, "Falante B"), ("os", 6.62, 6.76, "Falante B"), ("dois", 6.76, 6.94, "Falante B"),
    ("são", 6.94, 7.10, "Falante B"), ("bons.", 7.10, 7.24, "Falante B"),
    ("Eu", 7.24, 7.34, "Falante C"), ("gostei", 7.34, 7.50, "Falante C"),
]


@pytest.fixture
def conn():
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    c.executescript(SCHEMA_SQL)
    c.execute("INSERT INTO project (id, name) VALUES (1, 'Teste')")
    c.execute("INSERT INTO video (id, project_id, filepath, filename, hash) VALUES (1, 1, 'x.mp4', 'x.mp4', 'h')")
    NarrativeRepository.save_transcript_words(c, 1, [
        {"word": w, "start_time": a, "end_time": b, "speaker_id": s, "confidence": 0.9} for w, a, b, s in PALAVRAS
    ])
    yield c
    c.close()


@pytest.fixture
def audio_cheio(monkeypatch, tmp_path):
    """Som contínuo com um silêncio curto antes do trecho: o refino por energia tem para onde puxar."""
    arq = tmp_path / "x.wav"
    arq.write_bytes(b"x")

    def _carregar(_p, inicio_s=0.0, fim_s=None):
        t = np.arange(int(((fim_s or 10.0) - inicio_s) * 16000)) / 16000.0
        som = 0.3 * np.sin(2 * math.pi * 300 * t)
        som[: int(0.45 * 16000)] = 0.0
        som[-int(0.45 * 16000):] = 0.0
        return som.astype(np.float32)

    monkeypatch.setattr(AL, "_carregar_trecho_16k", _carregar)
    return arq


def _neural_falso(monkeypatch, tempos):
    monkeypatch.setattr(ML, "baixado", lambda m: True)
    monkeypatch.setattr(AL, "alinhar_ctc_ptbr", lambda _a, texto, speaker_id="", **_k: [
        {"word": w, "start_time": a, "end_time": b, "speaker_id": speaker_id, "confidence": 0.5}
        for w, (a, b) in zip(texto.split(), tempos)
    ])


def _falas(conn):
    return [(d["speaker_id"], d["text"]) for d in NarrativeRepository.get_transcript_dialogues(conn, 1)]


def _palavras(conn, falante, ini, fim):
    return [dict(r) for r in conn.execute(
        "SELECT word, start_time, end_time FROM transcript WHERE speaker_id = ? AND start_time >= ? "
        "AND start_time < ? ORDER BY start_time", (falante, ini, fim))]


def _sem_atropelo(pals, ini, fim):
    assert pals[0]["start_time"] >= ini - 1e-9
    assert pals[-1]["end_time"] <= fim + 1e-9
    for a, b in zip(pals, pals[1:]):
        assert a["start_time"] < b["start_time"]
        assert a["end_time"] <= b["start_time"] + 1e-9
    assert all(p["end_time"] > p["start_time"] for p in pals)


@pytest.mark.parametrize("com_audio", [False, True])
@pytest.mark.parametrize("extra", ["Dois.", "Dois ou três.", "Dois ou três ou quatro ou cinco ou seis ou sete mais."])
def test_palavras_no_fim_cabem_na_fala_e_nao_partem_a_seguinte(conn, audio_cheio, com_audio, extra):
    NarrativeRepository.edit_dialogue_segment(
        conn, 1, 5.42, 6.58, f"Foi, hein, Thiago? {extra}", "Falante C", audio_path=audio_cheio if com_audio else None)
    assert _falas(conn) == [
        ("Falante B", "ao contrário."), ("Falante C", f"Foi, hein, Thiago? {extra}"),
        ("Falante B", "E os dois são bons."), ("Falante C", "Eu gostei"),
    ]
    _sem_atropelo(_palavras(conn, "Falante C", 5.0, 6.6), 5.04, 6.58)


def test_palavra_no_fim_so_toma_tempo_da_vizinha(conn):
    NarrativeRepository.edit_dialogue_segment(conn, 1, 5.42, 6.58, "Foi, hein, Thiago? Dois.", "Falante C")
    pals = _palavras(conn, "Falante C", 5.0, 6.6)
    assert [(p["start_time"], p["end_time"]) for p in pals[:2]] == [(5.42, 5.90), (5.90, 5.98)]
    assert pals[2]["start_time"] == 5.98 and pals[3]["end_time"] == 6.58
    assert all(p["end_time"] - p["start_time"] >= 0.08 for p in pals[2:])


@pytest.mark.parametrize("com_audio", [False, True])
def test_palavras_no_comeco_cabem_na_fala(conn, audio_cheio, com_audio):
    NarrativeRepository.edit_dialogue_segment(
        conn, 1, 6.58, 7.24, "Pois então E os dois são bons.", "Falante B",
        audio_path=audio_cheio if com_audio else None)
    assert _falas(conn)[1:] == [
        ("Falante C", "Foi, hein, Thiago?"), ("Falante B", "Pois então E os dois são bons."), ("Falante C", "Eu gostei")]
    pals = _palavras(conn, "Falante B", 6.5, 7.24)
    _sem_atropelo(pals, 6.58, 7.24)
    assert (pals[-1]["start_time"], pals[-1]["end_time"]) == (7.10, 7.24)


@pytest.mark.parametrize("texto", ["E aí então agora", "Olha só E", "Olha só isso aqui"])
def test_fala_muito_curta_aperta_mas_nao_transborda(texto):
    antigas = [{"word": "E", "start_time": 6.58, "end_time": 6.62, "confidence": 0.9}]
    pals = AL.alinhar_edicao_lcs(antigas, texto, 6.58, 6.62, "B")
    assert [p["word"] for p in pals] == texto.split()
    _sem_atropelo(pals, 6.58, 6.62)


def test_neural_colado_nao_invade_as_vizinhas(conn, audio_cheio, monkeypatch):
    # Tempos medidos no vídeo 57 com o wav2vec2 real: "ou" e "tres." caíam na fala do Falante B.
    _neural_falso(monkeypatch, [(5.301, 5.585), (5.625, 5.808), (5.868, 6.152), (6.517, 6.618), (6.638, 6.679), (6.699, 6.78)])
    modo = NarrativeRepository.edit_dialogue_segment(
        conn, 1, 5.42, 6.58, "Foi, hein, Thiago? Dois ou tres.", "Falante C", audio_path=audio_cheio, usar_neural=True)
    assert modo == "ctc_ptbr"
    assert _falas(conn)[1:3] == [("Falante C", "Foi, hein, Thiago? Dois ou tres."), ("Falante B", "E os dois são bons.")]
    pals = _palavras(conn, "Falante C", 5.0, 6.6)
    _sem_atropelo(pals, 5.04, 6.58)
    # Há silêncio antes da fala (5,04–5,42): ali a correção do modelo continua valendo.
    assert pals[0]["start_time"] == 5.301
    assert (pals[2]["start_time"], pals[2]["end_time"]) == (5.868, 6.152)


def test_neural_no_comeco_nao_invade_a_anterior(conn, audio_cheio, monkeypatch):
    _neural_falso(monkeypatch, [(6.38, 6.502), (6.563, 6.584), (6.645, 6.706), (6.767, 6.89), (6.93, 7.012), (7.073, 7.44)])
    NarrativeRepository.edit_dialogue_segment(
        conn, 1, 6.58, 7.24, "Pois E os dois são bons.", "Falante B", audio_path=audio_cheio, usar_neural=True)
    assert _falas(conn)[1:] == [
        ("Falante C", "Foi, hein, Thiago?"), ("Falante B", "Pois E os dois são bons."), ("Falante C", "Eu gostei")]
    _sem_atropelo(_palavras(conn, "Falante B", 6.3, 7.24), 6.58, 7.24)


def test_edicao_sem_palavra_nova_mantem_os_tempos(conn):
    antes = [tuple(r) for r in conn.execute("SELECT start_time, end_time FROM transcript ORDER BY start_time")]
    NarrativeRepository.edit_dialogue_segment(conn, 1, 5.42, 6.58, "foi hein Thiago!", "Falante C")
    assert antes == [tuple(r) for r in conn.execute("SELECT start_time, end_time FROM transcript ORDER BY start_time")]
