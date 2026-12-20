"""Testes de regressao para os achados da revisao cruzada T4 do Estagio 2B (backend)."""
from __future__ import annotations

import sqlite3
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import numpy as np
import pytest
from fastapi import HTTPException

from src.api.routes import audio_automacao
from src.export.video_render import cadeia_audio, comando, execucao, fidelidade, modelo
from src.media import audio_denoise


def test_denoisar_mono_por_canal_com_mix_nao_explode_broadcast(tmp_path):
    """Achado #1: mono lido com always_2d=True (N,1) + mix < 1.0 nao pode gerar matriz (N,N)."""
    origem = tmp_path / "mono.wav"
    origem.write_bytes(b"ORIG")
    destino = tmp_path / "out" / "tratado.wav"
    gravado = {}

    class _MotorConstante:
        def run(self, bloco, sr):
            return SimpleNamespace(samples=np.ones_like(bloco, dtype=np.float32))

    def _ler_mono_2d(_wav, always_2d=False):
        assert always_2d is True
        return np.full((2400, 1), 0.2, dtype=np.float32), 48000

    def _gravar_cap(caminho, dados, sr):
        gravado["shape"] = tuple(dados.shape)
        gravado["dados"] = np.array(dados, copy=True)
        Path(caminho).write_bytes(b"WAV")

    with mock.patch.object(
        audio_denoise,
        "motor_disponivel",
        return_value={"ok": True, "sherpa_onnx": True, "modelo": True, "motivo": None},
    ), mock.patch.object(
        audio_denoise, "hash_modelo_confere", return_value=(True, None)
    ), mock.patch.object(
        audio_denoise, "_decodificar_wav", lambda src, tmp, hz: None
    ), mock.patch.object(
        audio_denoise, "_ler_wav", _ler_mono_2d
    ), mock.patch.object(
        audio_denoise, "_gravar_wav", _gravar_cap
    ), mock.patch.object(
        audio_denoise, "_carregar_denoise", lambda c, m, a, sl: (_MotorConstante(), [])
    ):
        res = audio_denoise.denoisar(origem, destino, 12.0, por_canal=True, mix=0.5)

    assert res["ok"] is True, res.get("erro")
    assert gravado["shape"] == (2400,)
    assert np.allclose(gravado["dados"], 0.6, atol=1e-5)


def test_denoisar_captura_attribute_error_de_versao_incompativel(tmp_path):
    """Achado #11: AttributeError do _carregar_denoise vira dict ok=False sem vazar excecao."""
    origem = tmp_path / "orig.wav"
    origem.write_bytes(b"ORIG")
    destino = tmp_path / "out" / "tratado.wav"

    def _carregar_incompativel(_c, _m, _a, _sl):
        raise AttributeError("sherpa-onnx sem OfflineSpeechDenoiserDpdfNetModelConfig")

    with mock.patch.object(
        audio_denoise,
        "motor_disponivel",
        return_value={"ok": True, "sherpa_onnx": True, "modelo": True, "motivo": None},
    ), mock.patch.object(
        audio_denoise, "hash_modelo_confere", return_value=(True, None)
    ), mock.patch.object(
        audio_denoise, "_decodificar_wav", lambda src, tmp, hz: None
    ), mock.patch.object(
        audio_denoise,
        "_ler_wav",
        lambda _wav, always_2d=False: (np.zeros((1600,), dtype=np.float32), 48000),
    ), mock.patch.object(
        audio_denoise, "_carregar_denoise", _carregar_incompativel
    ):
        res = audio_denoise.denoisar(origem, destino, 12.0)

    assert res["ok"] is False
    assert "AttributeError" in (res["erro"] or "")
    assert not destino.exists()
    assert list(destino.parent.iterdir()) == []


def test_cadeia_audio_prepasse_drena_stderr_grande_sem_deadlock():
    """Achado #2: _executar_subprocesso nao trava quando stderr passa de 64 KiB e comando usa -nostats."""
    cmd_ff = cadeia_audio.comando_prepasse("in.mp4", 0.0, 2.0, [], "out.wav")
    assert "-v" in cmd_ff and "error" in cmd_ff
    assert "-nostats" in cmd_ff

    # 200 KiB no stderr (50x o buffer de pipe padrao de 4 KiB no Windows)
    cmd_ok = [
        sys.executable,
        "-c",
        "import sys; sys.stderr.write('A' * 200000); sys.stderr.flush()",
    ]
    cadeia_audio._executar_subprocesso(cmd_ok, cancelado=None)

    cmd_err = [
        sys.executable,
        "-c",
        "import sys; sys.stderr.write('B' * 100000 + 'ERRO_FINAL_SENTINELA'); sys.stderr.flush(); sys.exit(2)",
    ]
    with pytest.raises(RuntimeError, match="ERRO_FINAL_SENTINELA"):
        cadeia_audio._executar_subprocesso(cmd_err, cancelado=None)


def test_fidelidade_ducking_desatualizado_aceita_snapshot_js_real():
    """Achado #3: preflight detecta voz movida ou aparada usando chaves reais do JS (timelineStartFrame/in/out)."""
    def _seq_com_voz(start_s: float, in_s: float, out_s: float):
        return modelo.normalizar({
            "version": 2,
            "fps": 24,
            "tracks": [
                {"id": "A1", "kind": "audio"},
                {"id": "A2", "kind": "audio"},
            ],
            "clips": [
                {
                    "id": "v1",
                    "track": "A1",
                    "timeline_start": start_s,
                    "in": in_s,
                    "out": out_s,
                    "video_id": 1,
                },
                {
                    "id": "m1",
                    "track": "A2",
                    "timeline_start": 0.0,
                    "in": 0.0,
                    "out": 10.0,
                    "video_id": 2,
                    "keyframes": {
                        "volume": [
                            {"time_offset_s": 0.0, "value": 1.0, "easing": "linear"},
                            {"time_offset_s": 2.0, "value": 0.25, "easing": "linear"},
                        ]
                    },
                    "keyframes_meta": {
                        "volume": {
                            "origem": "ducking",
                            "fontes": ["v1"],
                            "fontes_snapshot": [
                                {
                                    "id": "v1",
                                    "video_id": 1,
                                    "track": "A1",
                                    "timelineStartFrame": 48,  # 2.0s @ 24fps
                                    "inFrame": 24,             # 1.0s
                                    "outFrame": 120,           # 5.0s
                                    "in": 1.0,
                                    "out": 5.0,
                                    "speed": 1.0,
                                    "reverse": False,
                                    "disabled": False,
                                }
                            ],
                        }
                    },
                },
            ],
        })

    rel_midia = SimpleNamespace(
        ausentes=[],
        originais_indisponiveis=[],
        usa_proxy_fallback=False,
        usa_proxies=False,
        clipes_proxy=[],
        sem_referencia=[],
        fontes={},
    )
    pedido = modelo.Pedido(timeline_id=1)

    # Sem mudanca -> nenhum aviso DUCKING_DESATUALIZADO
    rep_ok = fidelidade.relatorio(_seq_com_voz(2.0, 1.0, 5.0), pedido, rel_midia)
    assert "DUCKING_DESATUALIZADO" not in [a["codigo"] for a in rep_ok["avisos"]]

    # Clipe de voz movido de 2.0s para 3.5s -> dispara DUCKING_DESATUALIZADO
    rep_movido = fidelidade.relatorio(_seq_com_voz(3.5, 1.0, 5.0), pedido, rel_midia)
    assert "DUCKING_DESATUALIZADO" in [a["codigo"] for a in rep_movido["avisos"]]

    # Clipe de voz aparado no inicio (in: 1.0 -> 2.0) -> dispara DUCKING_DESATUALIZADO
    rep_trim_in = fidelidade.relatorio(_seq_com_voz(2.0, 2.0, 5.0), pedido, rel_midia)
    assert "DUCKING_DESATUALIZADO" in [a["codigo"] for a in rep_trim_in["avisos"]]

    # Clipe de voz aparado no fim (out: 5.0 -> 4.0) -> dispara DUCKING_DESATUALIZADO
    rep_trim_out = fidelidade.relatorio(_seq_com_voz(2.0, 1.0, 4.0), pedido, rel_midia)
    assert "DUCKING_DESATUALIZADO" in [a["codigo"] for a in rep_trim_out["avisos"]]


def test_fidelidade_audio_dynamics_defaults_e_ignora_pista_muda_ou_video():
    """Achado #9: defaults omitidos de audio_dynamics avisam; pistas mudas/video nao acionam."""
    rel_midia = SimpleNamespace(
        ausentes=[],
        originais_indisponiveis=[],
        usa_proxy_fallback=False,
        usa_proxies=False,
        clipes_proxy=[],
        sem_referencia=[],
        fontes={},
    )
    pedido = modelo.Pedido(timeline_id=1)

    # 1. Bloco audio_dynamics sem campos explicitos -> defaults ativos (gate -45, ratio 2.0)
    seq_default = modelo.normalizar({
        "version": 2,
        "fps": 24,
        "tracks": [{"id": "A1", "kind": "audio"}],
        "clips": [
            {
                "id": "a_def",
                "track": "A1",
                "timeline_start": 0.0,
                "in": 0.0,
                "out": 3.0,
                "video_id": 1,
                "effects": [{"type": "audio_dynamics"}],
            }
        ],
    })
    cfg_ff = {**comando.DEFAULTS_RENDER, "render.audio_cadeia": "ffmpeg"}
    with mock.patch.object(fidelidade, "config_render", return_value=cfg_ff):
        rep_def = fidelidade.relatorio(seq_default, pedido, rel_midia)
    cods_def = {a["codigo"] for a in rep_def["avisos"]}
    assert "JOELHO_COMPRESSOR_LIMITADO" in cods_def
    assert "DETECTOR_GATE_DIVERGENTE" in cods_def

    # 2. audio_dynamics apenas em pista de audio MUDA e pista de VIDEO -> nenhum aviso de dinamica
    seq_muda = modelo.normalizar({
        "version": 2,
        "fps": 24,
        "tracks": [
            {"id": "V1", "kind": "video"},
            {"id": "A1", "kind": "audio", "muted": True},
        ],
        "clips": [
            {
                "id": "v_dyn",
                "track": "V1",
                "timeline_start": 0.0,
                "in": 0.0,
                "out": 3.0,
                "video_id": 1,
                "effects": [{"type": "audio_dynamics", "gate_db": -30, "comp_ratio": 4}],
            },
            {
                "id": "a_muda",
                "track": "A1",
                "timeline_start": 0.0,
                "in": 0.0,
                "out": 3.0,
                "video_id": 1,
                "effects": [{"type": "audio_dynamics", "gate_db": -30, "comp_ratio": 4}],
            },
        ],
    })
    cfg_nav = {**comando.DEFAULTS_RENDER, "render.audio_cadeia": "navegador"}
    with mock.patch.object(fidelidade, "config_render", return_value=cfg_nav):
        rep_muda = fidelidade.relatorio(seq_muda, pedido, rel_midia, audio_navegador={"ok": True})
    cods_muda = {a["codigo"] for a in rep_muda["avisos"]}
    assert "AUDIO_CADEIA_NAVEGADOR" not in cods_muda
    assert "JOELHO_COMPRESSOR_LIMITADO" not in cods_muda
    assert "DETECTOR_GATE_DIVERGENTE" not in cods_muda


def test_ducking_trata_erro_ffmpeg_sem_500(tmp_path):
    """Achado #6: falha em detectar_silencio devolve HTTP 400 (ou pula se houver outra voz valida)."""
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE transcript (video_id INTEGER, word TEXT, start_time REAL, end_time REAL, confidence REAL)")

    midia_ok = tmp_path / "voz_ok.mp4"
    midia_ok.write_bytes(b"OK")
    midia_ruim = tmp_path / "sem_audio.mp4"
    midia_ruim.write_bytes(b"NO_AUDIO")

    def _fake_get_video(_conn, vid):
        if vid == 10:
            return {"id": 10, "filepath": str(midia_ruim), "duration": 5.0}
        if vid == 11:
            return {"id": 11, "filepath": str(midia_ok), "duration": 5.0}
        return None

    def _fake_silencio(caminho, in_s=0.0, out_s=None, **_kw):
        if Path(caminho) == midia_ruim:
            raise RuntimeError("ffmpeg silencedetect falhou: Output file does not contain any stream")
        return [(1.0, 2.5)]

    # Caso 1: unico clipe de voz falha no silencedetect -> HTTP 400 limpo (nao 500)
    req_so_ruim = audio_automacao.DuckingRequest(
        alvo_inicio_s=0.0,
        alvo_duracao_s=5.0,
        vozes=[audio_automacao.ClipeVozDucking(id="c_ruim", video_id=10, in_s=0.0, out_s=5.0, timeline_start=0.0)],
    )
    with mock.patch.object(audio_automacao.MediaRepository, "get_video", side_effect=_fake_get_video), \
         mock.patch.object(audio_automacao, "detectar_silencio", side_effect=_fake_silencio):
        with pytest.raises(HTTPException) as exc_info:
            audio_automacao.gerar_ducking(req_so_ruim, conn=conn)
    assert exc_info.value.status_code == 400
    assert "video 10" in str(exc_info.value.detail)

    # Caso 2: mistura clipe sem audio + clipe valido -> sucesso 200 usando o valido
    req_misto = audio_automacao.DuckingRequest(
        alvo_inicio_s=0.0,
        alvo_duracao_s=5.0,
        vozes=[
            audio_automacao.ClipeVozDucking(id="c_ruim", video_id=10, in_s=0.0, out_s=5.0, timeline_start=0.0),
            audio_automacao.ClipeVozDucking(id="c_ok", video_id=11, in_s=0.0, out_s=5.0, timeline_start=0.0),
        ],
    )
    with mock.patch.object(audio_automacao.MediaRepository, "get_video", side_effect=_fake_get_video), \
         mock.patch.object(audio_automacao, "detectar_silencio", side_effect=_fake_silencio):
        resp = audio_automacao.gerar_ducking(req_misto, conn=conn)
    assert resp["ok"] is True
    assert resp["fala_count"] == 1
    assert resp["keyframes_meta"]["fontes"] == ["c_ok"]
    conn.close()


def test_execucao_fecha_navegador_antes_de_limpar_tmpdir_audio(tmp_path, monkeypatch):
    """Achado #7: navegador_job.fechar() deve rodar ANTES de _limpar(tmpdir_audio) no finally."""
    eventos = []

    seq = modelo.normalizar({
        "version": 2,
        "fps": 24,
        "tracks": [{"id": "A1", "kind": "audio"}],
        "clips": [
            {
                "id": "a1",
                "track": "A1",
                "timeline_start": 0.0,
                "in": 0.0,
                "out": 2.0,
                "video_id": 1,
                "effects": [{"type": "audio_dynamics", "gate_db": -40, "comp_ratio": 3}],
            }
        ],
    })
    pedido = modelo.Pedido(timeline_id=77)
    destino = tmp_path / "saida.mp4"

    class _FakeNav:
        def __init__(self, pasta, **_kw):
            self.pasta = Path(pasta)
            self.pasta.mkdir(parents=True, exist_ok=True)
            eventos.append("nav_init")

        def fechar(self):
            eventos.append("nav_fechar")

    def _fake_limpar(caminhos, pastas):
        if any(Path(p).name.endswith("_audio") for p in pastas):
            eventos.append("limpar_audio")

    def _fake_montar_cadeias(*_args, **_kwargs):
        raise RuntimeError("erro simulado no meio da cadeia")

    fake_rel_midia = SimpleNamespace(
        ausentes=[],
        originais_indisponiveis=[],
        usa_proxy_fallback=False,
        usa_proxies=False,
        clipes_proxy=[],
        sem_referencia=[],
        recusas=[],
        fontes={},
    )
    monkeypatch.setattr(execucao, "Navegador", _FakeNav)
    monkeypatch.setattr(execucao, "_limpar", _fake_limpar)
    monkeypatch.setattr(execucao.cadeia_audio, "montar_cadeias", _fake_montar_cadeias)
    monkeypatch.setattr(execucao.midia, "resolver_fontes", lambda *_a, **_kw: fake_rel_midia)
    monkeypatch.setattr(execucao, "assegurar_destino_seguro", lambda _d: tmp_path)
    monkeypatch.setattr(
        execucao.comando,
        "config_render",
        lambda *_a, **_kw: {
            **comando.DEFAULTS_RENDER,
            "render.audio_cadeia": "navegador",
            "render.output_dir": str(tmp_path),
        },
    )
    monkeypatch.setattr(execucao.comando, "_resolver_encoder", lambda *_a, **_kw: ("libx264", [], False))

    res = execucao._render_job(seq, pedido)
    assert res["ok"] is False
    assert "nav_fechar" in eventos
    # O ultimo _limpar_audio (no finally) DEVE acontecer DEPOIS de nav_fechar
    assert eventos.index("nav_fechar") < len(eventos) - 1 - eventos[::-1].index("limpar_audio")
