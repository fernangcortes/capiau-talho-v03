"""Testes unitários do bloco 4G.4: Whisper initial_prompt e Parakeet hotwords opt-in."""
from pathlib import Path
import sys
import types

import pytest

from src.services.settings_registry import get_registry_map, validate_value
from src.transcription import motores, sherpa_worker
from src.transcription.motores import (
    MOTOR_ASSEMBLYAI,
    MOTOR_DEEPGRAM,
    MOTOR_PARAKEET,
    MOTOR_WHISPER,
    PARAKEET_MAX_TERMOS,
    WHISPER_MAX_LETRAS,
    OpcoesASR,
    montar_prompt_whisper,
    resolver_motores,
    vocabulario_do_motor,
)


class _PalavraFake:
    def __init__(self, word, start, end, probability=0.9):
        self.word = word
        self.start = start
        self.end = end
        self.probability = probability


class _SegFake:
    def __init__(self, words):
        self.words = words


class _WhisperFake:
    def __init__(self):
        self.chamadas = []

    def transcribe(self, audio, **kw):
        self.chamadas.append((audio, kw))
        return iter([_SegFake([_PalavraFake(" CapIAu", 0.0, 0.5)])]), None


def test_settings_registry_chaves_4g():
    reg = get_registry_map()
    assert reg["asr.parakeet_hotwords"]["type"] == "bool"
    assert reg["asr.parakeet_hotwords"]["default"] is False
    for key in (
        "vocabulario.nunca_trocar",
        "legendas.regras_estilo_desativadas",
        "legendas.regras_estilo_ativadas",
        "legendas.regras_estilo_extras",
    ):
        assert key in reg
        assert reg[key]["default"] == []
        ok, val = validate_value(key, ["foo", "bar"])
        assert ok is True and val == ["foo", "bar"]
        ok_json, val_json = validate_value(key, '["a", "b"]')
        assert ok_json is True and val_json == ["a", "b"]
        ok_bad, _ = validate_value(key, '{"nao": "lista"}')
        assert ok_bad is False


def test_vocabulario_do_motor_limites():
    termos = [f"NomeProprio{i:03d}" for i in range(150)]
    assert len(vocabulario_do_motor(MOTOR_ASSEMBLYAI, termos)) == 150
    assert vocabulario_do_motor(MOTOR_DEEPGRAM, termos) is not None

    whisper_termos = vocabulario_do_motor(MOTOR_WHISPER, termos)
    assert whisper_termos
    assert sum(len(t) + 1 for t in whisper_termos) <= WHISPER_MAX_LETRAS

    parakeet_termos = vocabulario_do_motor(MOTOR_PARAKEET, termos)
    assert len(parakeet_termos) == PARAKEET_MAX_TERMOS


def test_montar_prompt_whisper_e_transcrever(monkeypatch, tmp_path):
    assert montar_prompt_whisper([]) is None
    assert montar_prompt_whisper(["", "   "]) is None

    prompt = montar_prompt_whisper(["Thiago", "CapIAu", "Monstro"])
    assert prompt == "Nomes: Thiago, CapIAu, Monstro."

    audio = tmp_path / "fala.wav"
    audio.write_bytes(b"fake")
    monkeypatch.setattr(motores, "audio_16k", lambda a: "AMOSTRAS")

    falso = _WhisperFake()
    plano = resolver_motores(MOTOR_WHISPER, "none")

    motores.transcrever_whisper(
        audio, plano, OpcoesASR(idioma="pt", vocabulario=["Thiago", "CapIAu"]), modelo=falso
    )
    _, kw_com_vocab = falso.chamadas[-1]
    assert kw_com_vocab["initial_prompt"] == "Nomes: Thiago, CapIAu."

    motores.transcrever_whisper(
        audio, plano, OpcoesASR(idioma="pt", vocabulario=[]), modelo=falso
    )
    _, kw_sem_vocab = falso.chamadas[-1]
    assert "initial_prompt" not in kw_sem_vocab


def test_whisper_respeita_max_letras():
    muitos = [f"PersonagemMuitoLongo{i:03d}" for i in range(80)]
    prompt = montar_prompt_whisper(muitos)
    assert prompt is not None
    assert prompt.startswith("Nomes: ")
    assert prompt.endswith(".")
    # "Nomes: " + cabem com ", " + "." nunca estoura com folga o teto de WHISPER_MAX_LETRAS
    assert len(prompt) <= WHISPER_MAX_LETRAS + 80


def test_garantir_bpe_vocab_gera_e_reaproveita(tmp_path):
    pasta = tmp_path / "modelo"
    pasta.mkdir()
    destino = tmp_path / "tmp"
    (pasta / "tokens.txt").write_text(
        "<blk> 0\n▁Oi 1\n<unk> 2\n▁Mundo 3\n\n",
        encoding="utf-8",
    )

    gerado = sherpa_worker.garantir_bpe_vocab(pasta, destino)
    assert gerado == destino / "bpe.vocab"
    conteudo = gerado.read_text(encoding="utf-8")
    assert "<blk>" not in conteudo
    assert "<unk>" not in conteudo
    assert "▁Oi\t-0.0010\n" in conteudo
    assert "▁Mundo\t-0.0030\n" in conteudo

    vocab_existente = pasta / "bpe.vocab"
    vocab_existente.write_text("custom\t0.0\n", encoding="utf-8")
    assert sherpa_worker.garantir_bpe_vocab(pasta, destino) == vocab_existente


def _instalar_fake_sherpa(monkeypatch):
    capturado = {}

    class _FakeCfg:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

    class _FakeRecImpl:
        def __init__(self, cfg):
            capturado["config"] = cfg.kwargs

    class _FakeOfflineRecognizer:
        pass

    fake_mod = types.ModuleType("sherpa_onnx")
    fake_mod.__version__ = "fake"
    fake_mod.OfflineTransducerModelConfig = _FakeCfg
    fake_mod.OfflineModelConfig = _FakeCfg
    fake_mod.FeatureExtractorConfig = _FakeCfg
    fake_mod.OfflineRecognizerConfig = _FakeCfg
    fake_mod.OfflineRecognizer = _FakeOfflineRecognizer
    fake_mod.offline_recognizer = types.SimpleNamespace(_Recognizer=_FakeRecImpl)
    monkeypatch.setitem(sys.modules, "sherpa_onnx", fake_mod)
    return capturado


def _criar_arquivos_modelo(pasta: Path):
    pasta.mkdir(parents=True, exist_ok=True)
    for nome in ("encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx"):
        (pasta / nome).write_bytes(b"x")
    (pasta / "tokens.txt").write_text("<blk> 0\n▁Thiago 1\n", encoding="utf-8")


def test_parakeet_default_greedy_e_hotwords_beam_search(monkeypatch, tmp_path):
    pasta = tmp_path / "parakeet"
    _criar_arquivos_modelo(pasta)
    capturado = _instalar_fake_sherpa(monkeypatch)

    sherpa_worker.criar_reconhecedor_parakeet(pasta, threads=2)
    assert capturado["config"]["decoding_method"] == "greedy_search"
    assert "hotwords_file" not in capturado["config"]

    hw_vazio = tmp_path / "hw_vazio.txt"
    hw_vazio.write_text("   \n", encoding="utf-8")
    sherpa_worker.criar_reconhecedor_parakeet(pasta, threads=2, hotwords_file=hw_vazio)
    assert capturado["config"]["decoding_method"] == "greedy_search"

    hw = tmp_path / "hotwords.txt"
    hw.write_text("Thiago\nCapIAu\n", encoding="utf-8")
    sherpa_worker.criar_reconhecedor_parakeet(pasta, threads=2, hotwords_file=hw, hotwords_score=2.5)
    cfg = capturado["config"]
    assert cfg["decoding_method"] == "modified_beam_search"
    assert cfg["max_active_paths"] == 4
    assert cfg["hotwords_file"] == str(hw)
    assert cfg["hotwords_score"] == 2.5
    assert cfg["modeling_unit"] == "bpe"
    assert Path(cfg["bpe_vocab"]).is_file()


def test_transcrever_parakeet_so_envia_hotwords_quando_setting_ligada(monkeypatch, tmp_path):
    from src.services import modelos_locais as ML

    audio = tmp_path / "a.wav"
    audio.write_bytes(b"wav")
    monkeypatch.setattr(motores, "_exigir_modelo", lambda mid: None)
    monkeypatch.setattr(ML, "pasta_do_modelo", lambda mid: tmp_path)

    chamadas = []

    def _fake_worker(tarefa, a, pasta, threads=None, hotwords=None):
        chamadas.append((tarefa, hotwords))
        return {"modelo": "parakeet", "tem_confianca": True, "palavras": [], "avisos": []}

    monkeypatch.setattr(motores, "_rodar_worker_sherpa", _fake_worker)

    monkeypatch.setattr(motores, "_parakeet_hotwords_ativo", lambda: False)
    motores.transcrever_parakeet(
        audio, resolver_motores(MOTOR_PARAKEET, "none"), OpcoesASR(vocabulario=["Thiago"])
    )
    assert chamadas[-1][1] is None

    monkeypatch.setattr(motores, "_parakeet_hotwords_ativo", lambda: True)
    motores.transcrever_parakeet(
        audio, resolver_motores(MOTOR_PARAKEET, "none"), OpcoesASR(vocabulario=["Thiago", "CapIAu"])
    )
    assert chamadas[-1][1] == ["Thiago", "CapIAu"]


def test_rodar_worker_sherpa_cria_e_remove_hotwords_txt(monkeypatch, tmp_path):
    import json
    import subprocess

    audio = tmp_path / "a.wav"
    audio.write_bytes(b"wav")
    pasta = tmp_path / "modelo"
    pasta.mkdir()
    monkeypatch.setattr(motores, "_converter_wav_16k", lambda a, w, ctx: 1.0)

    visto = {}

    def _fake_run(cmd, **kw):
        saida = Path(cmd[5])
        hw = Path(cmd[9])
        visto["cmd"] = cmd
        visto["hw_path"] = hw
        visto["hw_conteudo"] = hw.read_text(encoding="utf-8")
        saida.write_text(json.dumps({"palavras": [], "avisos": []}), encoding="utf-8")
        return subprocess.CompletedProcess(cmd, 0, b"", b"")

    monkeypatch.setattr(subprocess, "run", _fake_run)
    motores._rodar_worker_sherpa("transcrever", audio, pasta, threads=2, hotwords=["Thiago", "CapIAu"])

    assert visto["hw_conteudo"] == "Thiago\nCapIAu\n"
    assert not visto["hw_path"].exists()
