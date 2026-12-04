"""Testes integrados de automacao de volume no render FFmpeg e preflight (Frente F F1)."""
from __future__ import annotations

import math
import shutil
import subprocess
import time
from pathlib import Path

import numpy as np
import pytest

from src.export.video_render import automacao, comando, fidelidade, grafo_audio, modelo
from tests.render_regressao import ajudantes, fontes, referencias

_TEM_FFMPEG = shutil.which("ffmpeg") is not None


def _seq_dc(pontos_vol, pontos_niv=None, extra_clips=None, effects=None):
    clips = [
        {
            "id": "c_auto",
            "type": "audio",
            "track": "A1",
            "timeline_start": 0.0,
            "in": 0.0,
            "out": 2.0,
            "video_id": 1,
            "effects": effects or [],
            "keyframes": {
                **({"volume": pontos_vol} if pontos_vol is not None else {}),
                **({"volume_nivelador": pontos_niv} if pontos_niv is not None else {}),
            },
        }
    ]
    if extra_clips:
        clips.extend(extra_clips)
    return modelo.normalizar(
        {
            "version": 2,
            "fps": 24,
            "width": 320,
            "height": 180,
            "tracks": [{"id": "A1", "kind": "audio", "order": 0, "volume": 1.0}],
            "clips": clips,
        }
    )


def _rodar_grafo_audio_f32(grafo: dict, caminho_wav: Path, duracao_s: float) -> np.ndarray:
    cmd = [
        "ffmpeg", "-hide_banner", "-v", "error", "-y",
        "-ss", str(grafo["entradas"][0]["ss"]),
        "-t", str(grafo["entradas"][0]["t"]),
        "-i", str(caminho_wav),
        "-filter_complex", grafo["filter_complex"],
        "-map", grafo["rotulo_audio"],
        "-f", "f32le", "-ar", "48000", "-ac", "2", "pipe:1",
    ]
    proc = subprocess.run(cmd, capture_output=True, check=True)
    arr = np.frombuffer(proc.stdout, dtype=np.float32).reshape(-1, 2)
    return arr[: int(round(duracao_s * 48000)), 0]


def test_string_congelada_identica_sem_faixa():
    seq_sem = modelo.normalizar(
        {
            "version": 2,
            "fps": 24,
            "tracks": [{"id": "A1", "kind": "audio"}],
            "clips": [
                {
                    "id": "c1",
                    "track": "A1",
                    "timeline_start": 0.0,
                    "in": 0.0,
                    "out": 5.0,
                    "video_id": 1,
                    "effects": [
                        {"type": "volume", "level": 0.8},
                        {"type": "crossfade", "side": "in", "duration_s": 0.5, "curve": "linear"},
                    ],
                }
            ],
        }
    )
    seq_const = modelo.normalizar(
        {
            "version": 2,
            "fps": 24,
            "tracks": [{"id": "A1", "kind": "audio"}],
            "clips": [
                {
                    "id": "c1",
                    "track": "A1",
                    "timeline_start": 0.0,
                    "in": 0.0,
                    "out": 5.0,
                    "video_id": 1,
                    "effects": [
                        {"type": "volume", "level": 0.8},
                        {"type": "crossfade", "side": "in", "duration_s": 0.5, "curve": "linear"},
                    ],
                    "keyframes": {
                        "volume": [
                            {"time_offset_s": 0.0, "value": 1.0, "easing": "linear"},
                            {"time_offset_s": 5.0, "value": 1.0, "easing": "linear"},
                        ]
                    },
                }
            ],
        }
    )
    g1 = grafo_audio.grafo_audio_completo(seq_sem, modelo.Escopo(), 0.0, 5.0)
    g2 = grafo_audio.grafo_audio_completo(seq_const, modelo.Escopo(), 0.0, 5.0)
    assert "asetnsamples" not in g1["filter_complex"]
    assert g1["filter_complex"] == g2["filter_complex"]


@pytest.mark.skipif(not _TEM_FFMPEG, reason="FFmpeg indisponivel")
def test_render_automacao_volume_dc_e_null_test(tmp_path: Path):
    dc_wav = tmp_path / "dc_05.wav"
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", "aevalsrc=0.5:c=mono:s=48000:d=2.2",
            str(dc_wav),
        ],
        check=True,
    )

    # 1. Null test: faixa constante 1.0 == sem faixa
    seq_sem = _seq_dc(None)
    seq_um = _seq_dc([{"time_offset_s": 0.0, "value": 1.0, "easing": "linear"}, {"time_offset_s": 2.0, "value": 1.0, "easing": "linear"}])
    y_sem = _rodar_grafo_audio_f32(grafo_audio.grafo_audio_completo(seq_sem, modelo.Escopo(), 0.0, 2.0), dc_wav, 2.0)
    y_um = _rodar_grafo_audio_f32(grafo_audio.grafo_audio_completo(seq_um, modelo.Escopo(), 0.0, 2.0), dc_wav, 2.0)
    assert float(np.max(np.abs(y_sem - y_um))) <= 1e-6

    # 2. Duck 1.0 -> 0.25 em 200 ms, volta 400 ms sobre DC 0.5
    pontos = [
        {"time_offset_s": 0.0, "value": 1.0, "easing": "linear"},
        {"time_offset_s": 0.4, "value": 1.0, "easing": "linear"},
        {"time_offset_s": 0.6, "value": 0.25, "easing": "linear"},
        {"time_offset_s": 1.0, "value": 0.25, "easing": "linear"},
        {"time_offset_s": 1.4, "value": 1.0, "easing": "linear"},
    ]
    seq_duck = _seq_dc(pontos)
    g_duck = grafo_audio.grafo_audio_completo(seq_duck, modelo.Escopo(), 0.0, 2.0)
    assert "asetnsamples=n=256:p=0" in g_duck["filter_complex"]
    y_duck = _rodar_grafo_audio_f32(g_duck, dc_wav, 2.0)

    sr = 48000
    ts = (np.arange(len(y_duck)) + 0.5) / float(sr)
    esperado = np.array([0.5 * automacao.amostrar(pontos, float(t)) for t in ts], dtype=np.float64)
    # Verifica erro de pico em dB (nas janelas ativas >= 0.1) e RMS/100ms em dB
    dif_db = 20.0 * np.log10(np.maximum(np.abs(y_duck), 1e-9) / np.maximum(esperado, 1e-9))
    assert float(np.max(np.abs(dif_db))) <= 0.5

    passo = int(0.1 * sr)  # 100 ms
    for i0 in range(0, len(y_duck) - passo + 1, passo):
        rms_obt = math.sqrt(float(np.mean(y_duck[i0 : i0 + passo] ** 2)))
        rms_esp = math.sqrt(float(np.mean(esperado[i0 : i0 + passo] ** 2)))
        err_rms_db = abs(20.0 * math.log10(max(rms_obt, 1e-12) / max(rms_esp, 1e-12)))
        assert err_rms_db <= 0.05


@pytest.mark.skipif(not _TEM_FFMPEG, reason="FFmpeg indisponivel")
def test_cenario_20_automacao_fade_e_crossfade(tmp_path: Path):
    wav_seno = fontes.gerar_wav_seno(tmp_path / "seno_1k.wav", freq_hz=1000.0, dbfs=-16.0, duracao_s=5.0)
    cenario = referencias.carregar_cenario("20_audio_automacao_volume")
    res = ajudantes.renderizar_cenario(
        cenario,
        tmp_path / "c20",
        modo="intermediario",
        fontes_override={"1": wav_seno},
    )
    y = ajudantes.extrair_audio(res["caminho"], sr=48000)
    # 0.0..0.25 fade-in * 0.8 -> sobe; 0.3..0.4 -> ~0.8x; 0.7..1.3 duck (0.25*0.8=0.20x); 2.0..2.4 -> ~0.8x
    rms = lambda a, b: math.sqrt(float(np.mean(y[int(a * 48000) : int(b * 48000)] ** 2)))
    rms_patamar = rms(0.28, 0.38)
    rms_duck = rms(0.75, 1.25)
    rms_retorno = rms(1.9, 2.3)
    dif_duck_db = 20.0 * math.log10(max(rms_duck, 1e-12) / max(rms_patamar, 1e-12))
    assert dif_duck_db == pytest.approx(-12.04, abs=0.4)
    dif_ret_db = abs(20.0 * math.log10(max(rms_retorno, 1e-12) / max(rms_patamar, 1e-12)))
    assert dif_ret_db <= 0.4


@pytest.mark.skipif(not _TEM_FFMPEG, reason="FFmpeg indisponivel")
def test_comando_longo_grava_script_e_executa_ffmpeg(tmp_path: Path):
    wav_curto = fontes.gerar_wav_seno(tmp_path / "base.wav", freq_hz=440.0, dbfs=-20.0, duracao_s=2.0)
    video_mp4 = tmp_path / "vid.mp4"
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", "color=c=black:s=320x180:r=24:d=10.0",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", str(video_mp4),
        ],
        check=True,
    )

    clipes = [
        {
            "id": "v_base",
            "type": "video",
            "track": "V1",
            "timeline_start": 0.0,
            "in": 0.0,
            "out": 10.0,
            "video_id": 1,
        }
    ]
    for k in range(10):
        pts = [
            {
                "time_offset_s": round(j * 0.009, 4),
                "value": 0.3 + 0.5 * ((j % 2) == 0),
                "easing": "linear",
            }
            for j in range(100)
        ]
        clipes.append(
            {
                "id": f"a_{k}",
                "type": "audio",
                "track": "A1",
                "timeline_start": float(k),
                "in": 0.0,
                "out": 1.0,
                "video_id": 2,
                "keyframes": {"volume": pts},
            }
        )

    seq = modelo.normalizar(
        {
            "version": 2,
            "fps": 24,
            "width": 320,
            "height": 180,
            "tracks": [
                {"id": "V1", "kind": "video", "order": 0},
                {"id": "A1", "kind": "audio", "order": 1},
            ],
            "clips": clipes,
        }
    )
    pedido = modelo.Pedido(timeline_id=99, kind="draft")

    class _FonteFake:
        def __init__(self, c):
            self.caminho = c
            self.wav_tratado = None

    class _RelMidiaFake:
        def __init__(self):
            self.fontes = {"v_base": _FonteFake(video_mp4), **{f"a_{k}": _FonteFake(wav_curto) for k in range(10)}}

        def callback_tratado(self):
            return lambda c: None

    destino = tmp_path / "saida_longa.mp4"
    res_cmd = comando.montar_comando(seq, pedido, destino, rel_midia=_RelMidiaFake(), destino_validado=True)
    assert "-/filter_complex" in res_cmd["cmd"]
    assert res_cmd["filter_complex_script"] is not None
    assert Path(res_cmd["filter_complex_script"]).is_file()
    assert any("GRAFO_EM_ARQUIVO" in a for a in res_cmd["avisos"])

    proc = subprocess.run(res_cmd["cmd"], capture_output=True, text=True, check=True)
    assert destino.is_file() and destino.stat().st_size > 1000
    assert "deprecated" not in proc.stderr.lower()


@pytest.mark.skipif(not _TEM_FFMPEG, reason="FFmpeg indisponivel")
def test_clipe_256_pontos_soma_balanceada_ffmpeg(tmp_path: Path):
    wav_256 = fontes.gerar_wav_seno(tmp_path / "seno_256.wav", freq_hz=440.0, dbfs=-18.0, duracao_s=1.5)
    pts_256 = [
        {"time_offset_s": round(j * 0.004, 4), "value": 0.25 + 0.65 * ((j % 2) == 0), "easing": "linear"}
        for j in range(256)
    ]
    seq = _seq_dc(pts_256)
    g = grafo_audio.grafo_audio_completo(seq, modelo.Escopo(), 0.0, 1.5)
    y = _rodar_grafo_audio_f32(g, wav_256, 1.5)
    assert len(y) == int(1.5 * 48000)
    assert float(np.max(np.abs(y))) > 0.01


def test_preflight_fidelidade_codigos_automacao():
    pts_muitos = [{"time_offset_s": float(i) * 0.01, "value": 0.5 + (i % 2) * 0.3, "easing": "linear"} for i in range(280)]
    pts_alto = [{"time_offset_s": 0.0, "value": 1.5, "easing": "linear"}, {"time_offset_s": 1.0, "value": 0.8, "easing": "linear"}]
    seq = modelo.normalizar(
        {
            "version": 2,
            "fps": 24,
            "tracks": [{"id": "A1", "kind": "audio"}, {"id": "A2", "kind": "audio"}],
            "clips": [
                {
                    "id": "a_voz",
                    "type": "audio",
                    "track": "A1",
                    "timeline_start": 4.0,  # movido de 1.0 -> 4.0!
                    "in": 0.0,
                    "out": 2.0,
                    "video_id": 1,
                },
                {
                    "id": "a_mus",
                    "type": "audio",
                    "track": "A2",
                    "timeline_start": 0.0,
                    "in": 0.0,
                    "out": 4.0,
                    "video_id": 2,
                    "keyframes": {
                        "volume": pts_alto + pts_muitos,
                        "volume_nivelador": [{"time_offset_s": 0.0, "value": 0.7, "easing": "linear"}],
                    },
                    "keyframes_meta": {
                        "volume": {
                            "origem": "ducking",
                            "aproximado": True,
                            "fontes": ["a_voz"],
                            "fontes_snapshot": [
                                {"id": "a_voz", "timeline_start_s": 1.0, "in_s": 0.0, "out_s": 2.0, "speed": 1.0}
                            ],
                        }
                    },
                },
            ],
        }
    )

    class _RelOk:
        ausentes = []
        originais_indisponiveis = []
        usa_proxy_fallback = False
        usa_proxies = False
        clipes_proxy = []
        sem_referencia = []
        fontes = {}

    # Aquece imports tardios/caches do processo antes de medir o custo puro do preflight.
    pedido = modelo.Pedido(timeline_id=1)
    fidelidade.relatorio(seq, pedido, _RelOk())

    t0 = time.perf_counter()
    rel = fidelidade.relatorio(seq, pedido, _RelOk())
    ms = (time.perf_counter() - t0) * 1000.0
    assert ms < 100.0

    codigos = {a["codigo"] for a in rel["avisos"]}
    assert "AUTOMACAO_VOLUME_ACIMA_DE_0DB" in codigos
    assert "AUTOMACAO_PONTOS_REDUZIDOS" in codigos
    assert "DUCKING_SEM_TRANSCRICAO" in codigos
    assert "DUCKING_DESATUALIZADO" in codigos
    assert "NIVELADOR_NAO_E_LUFS" in codigos
