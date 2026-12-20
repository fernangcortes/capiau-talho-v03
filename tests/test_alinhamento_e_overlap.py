"""Testes do alinhamento forçado (Nível 1 LCS+energia e Viterbi CTC) e dialogue_utterance."""
import math
import sqlite3

import numpy as np

from src.db.repositories.narrative import NarrativeRepository, detectar_sobreposicoes
from src.db.schema import SCHEMA_SQL
from src.transcription.alinhamento import (
    alinhar_edicao_lcs,
    refinar_bordas_por_energia,
    viterbi_ctc_align,
)


def _db_memoria() -> sqlite3.Connection:
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA_SQL)
    conn.execute("INSERT INTO project (id, name) VALUES (1, 'Teste')")
    conn.execute("INSERT INTO video (id, project_id, filepath, filename, hash) VALUES (10, 1, 'x.mp4', 'x.mp4', 'hash10')")
    return conn


def test_alinhar_edicao_lcs_preserva_ancoras_e_distribui_alteradas():
    antigas = [
        {"word": "Eu", "start_time": 1.0, "end_time": 1.2, "speaker_id": "Falante A", "confidence": 0.99},
        {"word": "acho", "start_time": 1.2, "end_time": 1.6, "speaker_id": "Falante A", "confidence": 0.95},
        {"word": "que", "start_time": 1.6, "end_time": 1.8, "speaker_id": "Falante A", "confidence": 0.98},
        {"word": "fui", "start_time": 1.8, "end_time": 2.2, "speaker_id": "Falante A", "confidence": 0.60},
        {"word": "lá", "start_time": 2.2, "end_time": 2.5, "speaker_id": "Falante A", "confidence": 0.97},
    ]
    # Usuário corrige "fui" -> "estive exatamente"
    res = alinhar_edicao_lcs(
        antigas,
        "Eu acho que estive exatamente lá",
        start_time=1.0,
        end_time=2.5,
        speaker_id="Falante A",
    )
    assert [p["word"] for p in res] == ["Eu", "acho", "que", "estive", "exatamente", "lá"]
    # Âncoras preservam timestamps exatos
    assert res[0]["start_time"] == 1.0 and res[0]["end_time"] == 1.2
    assert res[1]["start_time"] == 1.2 and res[1]["end_time"] == 1.6
    assert res[2]["start_time"] == 1.6 and res[2]["end_time"] == 1.8
    assert res[5]["start_time"] == 2.2 and res[5]["end_time"] == 2.5
    # Palavras inseridas ficam exatamente entre 1.8 e 2.2 e proporcionais ao tamanho
    assert res[3]["start_time"] == 1.8
    assert res[4]["end_time"] == 2.2
    dur_estive = res[3]["end_time"] - res[3]["start_time"]
    dur_exatamente = res[4]["end_time"] - res[4]["start_time"]
    assert dur_exatamente > dur_estive


def test_refinar_bordas_por_energia_ajusta_onset_e_offset():
    sr = 16000
    t = np.linspace(0, 2.0, sr * 2, dtype=np.float32)
    audio = np.zeros_like(t)
    # Burst real de fala entre 0.56 s e 0.84 s
    i0, i1 = int(0.56 * sr), int(0.84 * sr)
    audio[i0:i1] = 0.3 * np.sin(2 * math.pi * 300 * t[i0:i1])

    # Timestamp inicial deslocado em 60 ms antes do som real e final 60 ms depois
    palavras = [{"word": "teste", "start_time": 0.50, "end_time": 0.90, "speaker_id": "A", "confidence": 0.9}]
    ref = refinar_bordas_por_energia(palavras, audio, taxa=sr, janela_s=0.08)
    assert 0.54 <= ref[0]["start_time"] <= 0.58
    assert 0.82 <= ref[0]["end_time"] <= 0.86


def test_viterbi_ctc_align_sintetico_sem_modelo():
    # Vocabulário: 0=blank, 1='a', 2='b'
    T = 8
    lp = np.full((T, 3), -10.0, dtype=np.float64)
    # quadros 0..1 -> blank, 2..3 -> 'a', 4 -> blank, 5..6 -> 'b', 7 -> blank
    for q in (0, 1, 4, 7):
        lp[q, 0] = -0.05
    for q in (2, 3):
        lp[q, 1] = -0.05
    for q in (5, 6):
        lp[q, 2] = -0.05

    spans = viterbi_ctc_align(lp, [1, 2], blank_id=0)
    assert len(spans) == 2
    assert spans[0][0] == 1 and spans[0][1] == 2 and spans[0][2] == 4
    assert spans[1][0] == 2 and spans[1][1] == 5 and spans[1][2] == 7
    assert spans[0][3] > 0.9 and spans[1][3] > 0.9


def test_detectar_sobreposicoes_e_sync_dialogue_utterance_sem_dialogue_word():
    segs = [
        {"inicio": 0.0, "fim": 3.0, "falante": 0},
        {"inicio": 2.1, "fim": 4.5, "falante": 1},  # sobreposição 2.1..3.0 (0.9 s)
        {"inicio": 6.0, "fim": 8.0, "falante": 0},
    ]
    ovs = detectar_sobreposicoes(segs, min_sobreposicao_s=0.15)
    assert len(ovs) == 1
    assert abs(ovs[0][0] - 2.1) < 1e-4 and abs(ovs[0][1] - 3.0) < 1e-4

    conn = _db_memoria()
    words = [
        {"word": "Oi", "start_time": 0.5, "end_time": 1.0, "speaker_id": "Falante A", "confidence": 0.9},
        {"word": "tudo", "start_time": 2.2, "end_time": 2.8, "speaker_id": "Falante A", "confidence": 0.9},
        {"word": "bem", "start_time": 2.5, "end_time": 3.2, "speaker_id": "Falante B", "confidence": 0.9},
        {"word": "sim", "start_time": 6.5, "end_time": 7.0, "speaker_id": "Falante A", "confidence": 0.9},
    ]
    NarrativeRepository.save_transcript_words(conn, 10, words, raw_segments=segs)
    conn.commit()

    # dialogue_word permanece sem gravações duplicadas
    assert conn.execute("SELECT count(*) FROM dialogue_word").fetchone()[0] == 0

    utts = conn.execute("SELECT * FROM dialogue_utterance WHERE video_id = 10 ORDER BY start_s").fetchall()
    assert len(utts) == 4
    assert utts[0]["text"] == "Oi" and utts[0]["is_overlapping"] == 0
    assert utts[1]["text"] == "tudo" and utts[1]["is_overlapping"] == 1  # turno 2.2..2.8 intercepta 2.1..3.0
    assert utts[2]["text"] == "bem" and utts[2]["is_overlapping"] == 1   # turno 2.5..3.2 intercepta 2.1..3.0
    assert utts[3]["text"] == "sim" and utts[3]["is_overlapping"] == 0   # turno 6.5..7.0 sem sobreposição

    mapa = NarrativeRepository.get_overlapping_utterances_by_project(conn, 1)
    assert 10 in mapa and len(mapa[10]) == 2

    # edit_dialogue_segment preserva timestamps de âncora e mantém is_overlapping
    modo = NarrativeRepository.edit_dialogue_segment(
        conn, 10, start_time=6.4, end_time=7.1, new_text="certo", speaker_id="Falante A"
    )
    assert modo == "lcs"
    utts_pos = conn.execute("SELECT * FROM dialogue_utterance WHERE video_id = 10 ORDER BY start_s").fetchall()
    assert len(utts_pos) == 4
    assert utts_pos[0]["text"] == "Oi" and utts_pos[0]["is_overlapping"] == 0
    assert utts_pos[1]["text"] == "tudo" and utts_pos[1]["is_overlapping"] == 1
    assert utts_pos[2]["text"] == "bem" and utts_pos[2]["is_overlapping"] == 1
    assert utts_pos[3]["text"] == "certo" and utts_pos[3]["is_overlapping"] == 0
