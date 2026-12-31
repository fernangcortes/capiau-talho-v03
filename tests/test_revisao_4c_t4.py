"""Testes unitários das correções da Revisão T4 do Estágio 4C (sem rede/modelo/.venv-nemo)."""
import math
import sqlite3
import subprocess
import sys
import types
import wave
from pathlib import Path

import numpy as np
import pytest

from src.db.repositories.narrative import NarrativeRepository
from src.db.schema import SCHEMA_SQL
from src.services import modelos_locais as ML
from src.transcription import alinhamento as AL
from src.transcription import motores
from src.transcription import sherpa_worker as SW
from src.transcription.sherpa_palavras import emendar_trecho, tokens_para_palavras


def _db_memoria() -> sqlite3.Connection:
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA_SQL)
    conn.execute("INSERT INTO project (id, name) VALUES (1, 'Teste T4')")
    conn.execute("INSERT INTO video (id, project_id, filepath, filename, hash) VALUES (1, 1, 'a.mp4', 'a.mp4', 'h1')")
    return conn


def _escrever_wav(caminho: Path, n_frames: int = 0, taxa: int = 16000, largura: int = 2, canais: int = 1) -> None:
    with wave.open(str(caminho), "wb") as wf:
        wf.setnchannels(canais)
        wf.setsampwidth(largura)
        wf.setframerate(taxa)
        if n_frames > 0:
            wf.writeframes(b"\x00" * (n_frames * canais * largura))


# -- 1. sherpa_palavras.py ------------------------------------------------------------------

def test_tokens_para_palavras_pontuacao_apos_duracao_zero_nao_quebra():
    pals, ok = tokens_para_palavras([" ola", "."], [0.5, 0.7], durations=[0.0, 0.1])
    assert ok is False
    assert [p["word"] for p in pals] == ["ola."]
    assert pals[0]["start"] == 0.5
    assert pals[0]["end"] == 0.8


def test_emendar_trecho_nao_duplica_borda_nem_apaga_com_meio_vazio():
    base = [
        {"word": "a", "start": 0.95, "end": 1.05, "confidence": 0.9},
        {"word": "b", "start": 1.04, "end": 1.08, "confidence": 0.9},
        {"word": "c", "start": 2.00, "end": 2.20, "confidence": 0.9},
    ]
    # Quando meio é vazio, preserva base intacta (sem descartar nem duplicar).
    sem_novas = emendar_trecho(base, [], 1.0, 1.1)
    assert [p["word"] for p in sem_novas] == ["a", "b", "c"]

    # Quando há novas palavras, nenhuma palavra da base pode entrar em antes e depois ao mesmo tempo.
    novas = [{"word": "meio", "start": 1.5, "end": 1.7, "confidence": 0.95}]
    com_novas = emendar_trecho(base, novas, 1.0, 2.0)
    contagem_b = sum(1 for p in com_novas if p["word"] == "b")
    assert contagem_b == 1
    assert any(p["word"] == "meio" for p in com_novas)


# -- 2. sherpa_worker.py --------------------------------------------------------------------

def test_ler_wav_16k_vazio_retorna_array_vazio(tmp_path):
    wav_vazio = tmp_path / "vazio.wav"
    _escrever_wav(wav_vazio, n_frames=0, taxa=16000, largura=2)
    arr = SW._ler_wav_16k(wav_vazio)
    assert arr.dtype == np.float32
    assert arr.shape == (0,)


def test_criar_reconhecedor_valida_arquivos_e_api_privada(monkeypatch, tmp_path):
    fake_sherpa = types.SimpleNamespace(__version__="9.9.9")
    monkeypatch.setitem(sys.modules, "sherpa_onnx", fake_sherpa)

    # Falta arquivo -> FileNotFoundError claro antes de tocar no binding nativo
    with pytest.raises(FileNotFoundError, match="encoder.int8.onnx"):
        SW.criar_reconhecedor_parakeet(tmp_path)

    for nome in ("encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"):
        (tmp_path / nome).write_bytes(b"fake")

    # API privada ausente -> RuntimeError mencionando a versão
    with pytest.raises(RuntimeError, match="9.9.9.*_Recognizer"):
        SW.criar_reconhecedor_parakeet(tmp_path)


# -- 3. motores.py --------------------------------------------------------------------------

def test_rodar_worker_sherpa_inclui_returncode_em_abort_silencioso(monkeypatch, tmp_path):
    audio = tmp_path / "clipe.mp3"
    audio.write_bytes(b"fake")
    monkeypatch.setattr(motores, "_converter_wav_16k", lambda a, w, ctx: 10.0)
    monkeypatch.setattr(
        subprocess,
        "run",
        lambda *args, **kwargs: subprocess.CompletedProcess(args=args[0], returncode=-6, stdout=b"", stderr=b""),
    )
    with pytest.raises(motores.ErroASR, match="código -6"):
        motores._rodar_worker_sherpa("transcrever", audio, tmp_path)


def test_transcrever_parakeet_propaga_pico_ram_mb(monkeypatch, tmp_path):
    audio = tmp_path / "clipe.mp3"
    audio.write_bytes(b"fake")
    monkeypatch.setattr(motores, "_exigir_modelo", lambda mid: None)
    monkeypatch.setattr(ML, "pasta_do_modelo", lambda mid: tmp_path)
    monkeypatch.setattr(motores, "_rodar_worker_sherpa", lambda tarefa, a, pasta, threads=None: {
        "modelo": "parakeet",
        "pico_ram_mb": 1024.5,
        "tem_confianca": True,
        "palavras": [{"word": "Oi", "start": 0.0, "end": 0.2, "confidence": 0.9}],
        "avisos": [],
    })
    r = motores.transcrever_parakeet(audio, motores.resolver_motores("nvidia_parakeet", "none"), motores.OpcoesASR())
    assert r.pico_ram_mb == 1024.5


# -- 4. modelos_locais.py -------------------------------------------------------------------

def test_modelos_locais_marcadores_qualquer_e_revisao_estrita(monkeypatch, tmp_path):
    hub = tmp_path / "hub"
    monkeypatch.setattr(ML, "_cache_hf", lambda: hub)

    # wav2vec2_ctc_ptbr: apenas JSONs sem arquivo de pesos -> NÃO está baixado
    ctc = ML.CATALOGO["wav2vec2_ctc_ptbr"]
    snap_ctc = hub / ("models--" + ctc.repo.replace("/", "--")) / "snapshots" / "rev1"
    snap_ctc.mkdir(parents=True)
    (snap_ctc / "config.json").write_text("{}")
    (snap_ctc / "vocab.json").write_text("{}")
    assert ML.baixado(ctc) is False

    # Arquivo de peso com 0 bytes ainda não conta
    (snap_ctc / "model.safetensors").write_bytes(b"")
    assert ML.baixado(ctc) is False

    # Com peso > 0 bytes -> baixado
    (snap_ctc / "model.safetensors").write_bytes(b"pesos")
    assert ML.baixado(ctc) is True

    # Modelo com revisao fixada (Parakeet) NÃO aceita outro snapshot
    pk = ML.CATALOGO["parakeet_tdt_v3_int8"]
    snap_errada = hub / ("models--" + pk.repo.replace("/", "--")) / "snapshots" / "outra_revisao"
    snap_errada.mkdir(parents=True)
    for nome in ML.PARAKEET_ARQUIVOS:
        (snap_errada / nome).write_bytes(b"x")
    assert ML.pasta_do_modelo("parakeet_tdt_v3_int8") is None
    assert ML.baixado(pk) is False


# -- 5. db/repositories/narrative.py --------------------------------------------------------

def test_edit_dialogue_segment_preserva_outro_falante_em_overlap():
    conn = _db_memoria()
    words = [
        {"word": "Ola", "start_time": 1.0, "end_time": 1.5, "speaker_id": "Falante A", "confidence": 0.9},
        {"word": "interrupcao", "start_time": 1.2, "end_time": 1.8, "speaker_id": "Falante B", "confidence": 0.9},
        {"word": "mundo", "start_time": 1.5, "end_time": 2.0, "speaker_id": "Falante A", "confidence": 0.9},
    ]
    NarrativeRepository.save_transcript_words(conn, 1, words)
    NarrativeRepository.edit_dialogue_segment(conn, 1, 1.0, 2.0, "Ola pessoal", "Falante A")
    restantes = [(r["word"], r["speaker_id"]) for r in conn.execute(
        "SELECT word, speaker_id FROM transcript ORDER BY start_time, speaker_id"
    )]
    assert ("interrupcao", "Falante B") in restantes
    assert [w for w, s in restantes if s == "Falante A"] == ["Ola", "pessoal"]


def test_edit_dialogue_segment_troca_falante_unico_e_nao_apaga_dois_outros():
    conn = _db_memoria()
    # Caso 1: apenas 1 falante no intervalo e caller passa novo speaker_id -> substitui
    NarrativeRepository.save_transcript_words(conn, 1, [
        {"word": "oi", "start_time": 1.0, "end_time": 1.4, "speaker_id": "Falante A", "confidence": 0.9},
    ])
    NarrativeRepository.edit_dialogue_segment(conn, 1, 1.0, 1.4, "ola", "Falante B")
    rows = conn.execute("SELECT word, speaker_id FROM transcript ORDER BY start_time").fetchall()
    assert [(r["word"], r["speaker_id"]) for r in rows] == [("ola", "Falante B")]

    # Caso 2: 2 falantes distintos e nenhum igual ao informado -> não apaga palavras deles
    NarrativeRepository.save_transcript_words(conn, 1, [
        {"word": "a", "start_time": 2.0, "end_time": 2.5, "speaker_id": "Falante A", "confidence": 0.9},
        {"word": "b", "start_time": 2.1, "end_time": 2.6, "speaker_id": "Falante B", "confidence": 0.9},
    ])
    NarrativeRepository.edit_dialogue_segment(conn, 1, 2.0, 2.6, "novo", "Falante C")
    rows2 = [(r["word"], r["speaker_id"]) for r in conn.execute("SELECT word, speaker_id FROM transcript").fetchall()]
    assert ("a", "Falante A") in rows2
    assert ("b", "Falante B") in rows2
    assert ("novo", "Falante C") in rows2


def test_sync_dialogue_utterances_quebra_turno_longo_e_nao_herda_overlap_em_save():
    conn = _db_memoria()
    segs = [{"inicio": 0.0, "fim": 10.0, "falante": 0}, {"inicio": 9.0, "fim": 9.5, "falante": 1}]
    words = [
        {"word": "inicio", "start_time": 0.5, "end_time": 1.0, "speaker_id": "Falante A", "confidence": 0.9},
        {"word": "meio", "start_time": 2.0, "end_time": 2.5, "speaker_id": "Falante A", "confidence": 0.9},
        {"word": "cruzou", "start_time": 9.1, "end_time": 9.4, "speaker_id": "Falante A", "confidence": 0.9},
        {"word": "outro", "start_time": 9.2, "end_time": 9.6, "speaker_id": "Falante B", "confidence": 0.9},
    ]
    NarrativeRepository.save_transcript_words(conn, 1, words, raw_segments=segs)
    utts = conn.execute(
        "SELECT speaker_id, start_s, end_s, text, is_overlapping FROM dialogue_utterance ORDER BY start_s"
    ).fetchall()
    assert len(utts) == 3
    assert utts[0]["text"] == "inicio meio" and utts[0]["is_overlapping"] == 0
    assert utts[1]["text"] == "cruzou" and utts[1]["is_overlapping"] == 1
    assert utts[2]["text"] == "outro" and utts[2]["is_overlapping"] == 1

    # Nova transcrição salva sem raw_segments NÃO herda overlap antigo
    NarrativeRepository.save_transcript_words(conn, 1, [
        {"word": "limpo", "start_time": 9.1, "end_time": 9.4, "speaker_id": "Falante A", "confidence": 0.9},
    ])
    utts_limpo = conn.execute("SELECT is_overlapping FROM dialogue_utterance").fetchall()
    assert [r["is_overlapping"] for r in utts_limpo] == [0]


def test_sync_dialogue_utterances_sweep_line_palavra_longa_cobrindo_multiplas():
    conn = _db_memoria()
    words = [
        {"word": "longaaa", "start_time": 1.0, "end_time": 3.0, "speaker_id": "Falante A", "confidence": 0.9},
        {"word": "curta1", "start_time": 1.2, "end_time": 1.5, "speaker_id": "Falante A", "confidence": 0.9},
        {"word": "curta2", "start_time": 2.0, "end_time": 2.4, "speaker_id": "Falante B", "confidence": 0.9},
    ]
    NarrativeRepository.save_transcript_words(conn, 1, words)
    mapa = NarrativeRepository.get_overlapping_utterances_by_project(conn, 1)
    assert 1 in mapa and len(mapa[1]) >= 2


# -- 6. alinhamento.py ----------------------------------------------------------------------

def test_refinar_bordas_por_energia_nao_estica_em_fala_continua_nem_passa_janela():
    sr = 16000
    t = np.linspace(0, 3.0, sr * 3, dtype=np.float32)
    audio = np.zeros_like(t)
    audio[int(0.5 * sr):int(2.5 * sr)] = 0.25 * np.sin(2 * math.pi * 250 * t[int(0.5 * sr):int(2.5 * sr)])
    palavras = [
        {"word": "eu", "start_time": 0.50, "end_time": 0.90, "speaker_id": "A", "confidence": 0.9},
        {"word": "acho", "start_time": 1.00, "end_time": 1.40, "speaker_id": "A", "confidence": 0.9},
        {"word": "que", "start_time": 1.50, "end_time": 1.90, "speaker_id": "A", "confidence": 0.9},
        {"word": "sim", "start_time": 2.00, "end_time": 2.50, "speaker_id": "A", "confidence": 0.9},
    ]
    ref = AL.refinar_bordas_por_energia(palavras, audio, taxa=sr, janela_s=0.08)
    for orig, novo in zip(palavras, ref):
        assert novo["start_time"] == orig["start_time"]
        assert novo["end_time"] == orig["end_time"]

    # Mesmo quando há borda real de fala, não pode exceder janela_s
    audio2 = np.zeros_like(t)
    audio2[int(0.56 * sr):int(0.84 * sr)] = 0.3 * np.sin(2 * math.pi * 300 * t[int(0.56 * sr):int(0.84 * sr)])
    p2 = [{"word": "teste", "start_time": 0.50, "end_time": 0.90, "speaker_id": "A", "confidence": 0.9}]
    ref2 = AL.refinar_bordas_por_energia(p2, audio2, taxa=sr, janela_s=0.08)
    assert abs(ref2[0]["start_time"] - 0.50) <= 0.08 + 1e-6
    assert abs(ref2[0]["end_time"] - 0.90) <= 0.08 + 1e-6


def test_alinhar_edicao_lcs_preserva_ancora_direita_quando_colada():
    antigas = [
        {"word": "um", "start_time": 1.0, "end_time": 1.5, "speaker_id": "A", "confidence": 0.9},
        {"word": "dois", "start_time": 1.5, "end_time": 2.0, "speaker_id": "A", "confidence": 0.9},
    ]
    res = AL.alinhar_edicao_lcs(antigas, "um a b c d e f dois", 1.0, 2.0, "A")
    assert res[0]["start_time"] == 1.0 and res[0]["end_time"] == 1.5
    assert res[-1]["word"] == "dois"
    assert res[-1]["start_time"] == 1.5 and res[-1]["end_time"] == 2.0


def test_viterbi_ctc_align_rejeita_repeticao_curta_e_matriz_gigante():
    lp_curto = np.full((2, 3), -10.0, dtype=np.float64)
    lp_curto[0, 1] = -0.1
    lp_curto[1, 1] = -0.1
    with pytest.raises(ValueError, match="repetição"):
        AL.viterbi_ctc_align(lp_curto, [1, 1], blank_id=0)

    # Guarda de OOM (T*S > 50M)
    with pytest.raises(ValueError, match="muito grande"):
        lp_grande = np.zeros((20000, 3), dtype=np.float32)
        AL.viterbi_ctc_align(lp_grande, [1] * 1300, blank_id=0)

    # Caso válido com repetição (T=3, [1, 0(blank), 1])
    lp_ok = np.full((3, 3), -10.0, dtype=np.float64)
    lp_ok[0, 1] = -0.1
    lp_ok[1, 0] = -0.1
    lp_ok[2, 1] = -0.1
    spans = AL.viterbi_ctc_align(lp_ok, [1, 1], blank_id=0)
    assert [(s[0], s[1], s[2]) for s in spans] == [(1, 0, 1), (1, 2, 3)]


def test_alinhar_ctc_ptbr_cache_limite_duracao_e_vocab_vazio(monkeypatch, tmp_path):
    calls = {"proc": 0, "model": 0}

    class _FakeTok:
        pad_token_id = 0
        word_delimiter_token = "|"

        def get_vocab(self):
            return {"a": 1, "b": 2, "|": 3}

    class _FakeProc:
        def __init__(self):
            self.tokenizer = _FakeTok()

        def __call__(self, amostras, sampling_rate=16000, return_tensors="pt", padding=True):
            return types.SimpleNamespace(input_values=amostras)

    class _FakeModel:
        def eval(self):
            return self

        def __call__(self, x):
            import torch
            return types.SimpleNamespace(logits=torch.zeros((1, 10, 4), dtype=torch.float32))

    class _AutoProc:
        @staticmethod
        def from_pretrained(path, local_files_only=True):
            calls["proc"] += 1
            return _FakeProc()

    class _AutoModel:
        @staticmethod
        def from_pretrained(path, local_files_only=True):
            calls["model"] += 1
            return _FakeModel()

    fake_transformers = types.SimpleNamespace(AutoProcessor=_AutoProc, AutoModelForCTC=_AutoModel)
    monkeypatch.setitem(sys.modules, "transformers", fake_transformers)
    monkeypatch.setattr(ML, "exigir", lambda mid: None)
    monkeypatch.setattr(ML, "pasta_do_modelo", lambda mid: tmp_path)
    monkeypatch.setattr(AL, "_ctc_modelos", {})

    # 1. > 120s -> ValueError
    monkeypatch.setattr(AL, "_carregar_trecho_16k", lambda *a, **kw: np.zeros(16000 * 121, dtype=np.float32))
    with pytest.raises(ValueError, match="120"):
        AL.alinhar_ctc_ptbr(tmp_path / "x.wav", "ab")

    # 2. Só números/pontuação -> recusa (nunca tempos inventados) e cacheia o modelo
    monkeypatch.setattr(AL, "_carregar_trecho_16k", lambda *a, **kw: np.zeros(16000 * 2, dtype=np.float32))
    with pytest.raises(ValueError, match="nenhuma letra"):
        AL.alinhar_ctc_ptbr(tmp_path / "x.wav", "2026 — 2027", inicio_s=1.0, fim_s=3.0)
    r2 = AL.alinhar_ctc_ptbr(tmp_path / "x.wav", "ab 2026 ab", inicio_s=1.0, fim_s=3.0)
    assert calls == {"proc": 1, "model": 1}
    assert len(r2) == 3
    assert all(r2[i]["start_time"] >= r2[i - 1]["start_time"] for i in range(1, len(r2)))


# -- 6b. O modo neural ouve o áudio (vocabulário só de maiúsculas e silêncio do modelo) -----

VOCAB_REAL = {"": 0, "<pad>": 1, "</s>": 2, "<unk>": 3, "|": 4, "O": 5, "L": 6, "Á": 7, "S": 8, "I": 9, "M": 10}


def _ctc_com_vocab_real(monkeypatch, tmp_path, quadros):
    """Modelo falso com o desenho do ``wav2vec2_ctc_ptbr`` real: letras MAIÚSCULAS, silêncio
    0 na configuração do modelo e 1 no tokenizer. ``quadros``: símbolo ouvido a cada 20 ms."""
    import torch

    logits = torch.full((1, len(quadros), len(VOCAB_REAL)), -10.0)
    for t, simbolo in enumerate(quadros):
        logits[0, t, VOCAB_REAL[simbolo]] = 10.0
    tok = types.SimpleNamespace(pad_token_id=1, word_delimiter_token="|", get_vocab=lambda: dict(VOCAB_REAL))

    class _Proc:
        tokenizer = tok

        def __call__(self, amostras, **_k):
            return types.SimpleNamespace(input_values=amostras)

    class _Model:
        config = types.SimpleNamespace(pad_token_id=0)

        def __call__(self, _x):
            return types.SimpleNamespace(logits=logits)

    monkeypatch.setitem(sys.modules, "transformers", types.SimpleNamespace(AutoProcessor=None, AutoModelForCTC=None))
    monkeypatch.setattr(ML, "exigir", lambda mid: None)
    monkeypatch.setattr(ML, "pasta_do_modelo", lambda mid: tmp_path)
    monkeypatch.setattr(AL, "_ctc_modelos", {str(tmp_path): (_Proc(), _Model())})
    monkeypatch.setattr(AL, "_carregar_trecho_16k", lambda *a, **k: np.zeros(len(quadros) * 320, dtype=np.float32))


def test_ctc_usa_vocabulario_maiusculo_e_silencio_do_modelo(monkeypatch, tmp_path):
    # 1 s de silêncio, "Olá", 1 s de silêncio, "sim": dividir por tamanho erraria por ~1 s.
    quadros = [""] * 50 + ["O", "L", "Á"] + [""] * 25 + ["|"] + [""] * 24 + ["S", "I", "M"] + [""] * 10
    _ctc_com_vocab_real(monkeypatch, tmp_path, quadros)
    r = AL.alinhar_ctc_ptbr(tmp_path / "x.wav", "Olá, sim", inicio_s=0.0, fim_s=len(quadros) * 0.02)
    assert [(p["word"], p["start_time"], p["end_time"]) for p in r] == [("Olá,", 1.0, 1.06), ("sim", 2.06, 2.12)]
    # Com o silêncio errado (o do tokenizer) a nota despencaria.
    assert all(p["confidence"] > 0.9 for p in r)


def test_ctc_recusa_audio_que_termina_antes_do_trecho(monkeypatch, tmp_path):
    _ctc_com_vocab_real(monkeypatch, tmp_path, ["O", "L", "Á"] + [""] * 47)  # 1 s de áudio
    with pytest.raises(ValueError, match="termina antes"):
        AL.alinhar_ctc_ptbr(tmp_path / "x.wav", "Olá sim", inicio_s=0.0, fim_s=8.0)


def test_edicao_neural_mantem_confianca_da_transcricao(monkeypatch, tmp_path):
    audio = tmp_path / "x.wav"
    audio.write_bytes(b"x")
    monkeypatch.setattr(ML, "baixado", lambda m: True)
    monkeypatch.setattr(AL, "alinhar_ctc_ptbr", lambda *a, **k: [
        {"word": w, "start_time": i, "end_time": i + 0.5, "speaker_id": "A", "confidence": 0.2}
        for i, w in enumerate(["Olá", "gente"])
    ])
    antigas = [{"word": "Olá", "start_time": 0, "end_time": 0.5, "confidence": 0.93},
               {"word": "pessoal", "start_time": 1, "end_time": 1.5, "confidence": 0.88}]
    pals, modo = AL.realinhar_trecho(audio, antigas, "Olá gente", 0.0, 1.5, "A", usar_neural=True)
    assert modo == "ctc_ptbr"
    assert [p["confidence"] for p in pals] == [0.93, 1.0]


# -- 7. settings_registry.py: asr.forced_aligner (pendência T4 4C / H5) --------------------

def test_settings_registry_expoe_asr_forced_aligner(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from src.api.routes import settings as settings_routes
    from src.services.settings_registry import get_registry_map, validate_value
    from src.services.settings_service import SettingsService
    from tests.auth_helpers import auth_headers

    reg = get_registry_map()
    assert "asr.forced_aligner" in reg
    entry = reg["asr.forced_aligner"]
    assert entry["default"] == "lcs_energia"
    assert entry["enum"] == ["lcs_energia", "ctc_ptbr"]
    assert entry["category"] == "transcription"
    assert set(entry["enum"]) == set(entry["enum_labels"])
    assert "asr.forced_aligner=ctc_ptbr" in ML.CATALOGO["wav2vec2_ctc_ptbr"].configuracao

    assert validate_value("asr.forced_aligner", "lcs_energia") == (True, "lcs_energia")
    assert validate_value("asr.forced_aligner", "ctc_ptbr") == (True, "ctc_ptbr")
    ok_bad, _ = validate_value("asr.forced_aligner", "invalido")
    assert ok_bad is False

    monkeypatch.setattr(SettingsService, "_load_global", staticmethod(lambda: {}))
    monkeypatch.setattr(SettingsService, "_load_project", staticmethod(lambda pid: {}))
    app = FastAPI()
    app.include_router(settings_routes.router)
    r = TestClient(app, headers=auth_headers()).get("/api/settings")
    assert r.status_code == 200
    assert r.json()["values"]["asr.forced_aligner"] == {
        "value": "lcs_energia",
        "origin": "default",
        "has_global_override": False,
        "has_project_override": False,
    }
