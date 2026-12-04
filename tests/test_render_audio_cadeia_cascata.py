"""Teste integrado composto multipista em cascata + cadeia WebAudio (Frente A Etapa 3/4)."""
from __future__ import annotations

import shutil
import subprocess
import time
from pathlib import Path

import pytest

from src.export.video_render import cadeia_audio, comando, fidelidade, grafo_audio, modelo
from src.navegador import Navegador, navegador_utilizavel

_TEM_FFMPEG = shutil.which("ffmpeg") is not None


def _seq_cascata_com_audio():
    return modelo.normalizar(
        {
            "version": 2,
            "fps": 24,
            "width": 320,
            "height": 180,
            "tracks": [
                {"id": "V2", "kind": "video", "order": 0},
                {"id": "V1", "kind": "video", "order": 1},
                {"id": "A1", "kind": "audio", "order": 2, "volume": 1.0},
                {"id": "A2", "kind": "audio", "order": 3, "volume": 0.6},
            ],
            "clips": [
                {
                    "id": "v1_a",
                    "type": "video",
                    "track": "V1",
                    "timeline_start": 0.0,
                    "in": 0.0,
                    "out": 2.0,
                    "video_id": 1,
                    "effects": [
                        {"type": "crossfade", "side": "out", "duration_s": 0.5, "transitionId": "tr_v1", "transitionType": "video_cross_dissolve"}
                    ],
                },
                {
                    "id": "v1_b",
                    "type": "video",
                    "track": "V1",
                    "timeline_start": 2.0,
                    "in": 0.5,
                    "out": 2.5,
                    "video_id": 1,
                    "effects": [
                        {"type": "crossfade", "side": "in", "duration_s": 0.5, "transitionId": "tr_v1", "transitionType": "video_cross_dissolve"}
                    ],
                },
                {
                    "id": "adj_v2",
                    "type": "adjustment",
                    "kind": "adjustment",
                    "track": "V2",
                    "timeline_start": 1.0,
                    "in": 0.0,
                    "out": 2.0,
                    "blend_mode": "soft-light",
                    "effects": [
                        {"type": "color", "saturation": 1.3},
                        {"type": "crossfade", "side": "in", "duration_s": 0.4, "curve": "bezier"},
                        {"type": "crossfade", "side": "out", "duration_s": 0.4, "curve": "bezier"},
                    ],
                },
                {
                    "id": "a1_dyn_a",
                    "type": "audio",
                    "track": "A1",
                    "timeline_start": 0.0,
                    "in": 0.0,
                    "out": 2.0,
                    "video_id": 2,
                    "effects": [
                        {"type": "audio_eq", "hpf": 80.0, "low": 2.0, "mid": 0.0, "high": 3.0},
                        {"type": "audio_dynamics", "gate_db": -55.0, "comp_ratio": 3.0, "comp_thresh_db": -18.0, "makeup_db": 1.5},
                        {"type": "crossfade", "side": "out", "duration_s": 0.5, "transitionId": "tr_a1", "curve": "equal_power"},
                    ],
                },
                {
                    "id": "a1_dyn_b",
                    "type": "audio",
                    "track": "A1",
                    "timeline_start": 2.0,
                    "in": 0.5,
                    "out": 2.5,
                    "video_id": 2,
                    "effects": [
                        {"type": "audio_dynamics", "gate_db": -90.0, "comp_ratio": 2.5, "comp_thresh_db": -20.0, "makeup_db": 0.0},
                        {"type": "crossfade", "side": "in", "duration_s": 0.5, "transitionId": "tr_a1", "curve": "equal_power"},
                    ],
                },
                {
                    "id": "a2_eq_only",
                    "type": "audio",
                    "track": "A2",
                    "timeline_start": 0.0,
                    "in": 0.0,
                    "out": 4.0,
                    "video_id": 3,
                    "effects": [
                        {"type": "audio_eq", "hpf": 100.0, "low": -3.0, "mid": 0.0, "high": 2.0}
                    ],
                },
            ],
        }
    )


class _FonteFake:
    def __init__(self, caminho: Path):
        self.caminho = caminho
        self.wav_tratado = None


class _RelFake:
    def __init__(self, mapa: dict):
        self.fontes = {k: _FonteFake(v) for k, v in mapa.items()}
        self.ausentes = []
        self.originais_indisponiveis = []
        self.usa_proxy_fallback = False
        self.usa_proxies = False
        self.clipes_proxy = []
        self.sem_referencia = []

    def callback_tratado(self):
        return lambda c: None


def test_eq_only_nao_sobe_navegador_e_preflight_rapido(monkeypatch):
    seq = modelo.normalizar(
        {
            "version": 2,
            "fps": 24,
            "tracks": [{"id": "A1", "kind": "audio"}],
            "clips": [
                {
                    "id": "a_eq",
                    "track": "A1",
                    "timeline_start": 0.0,
                    "in": 0.0,
                    "out": 3.0,
                    "video_id": 1,
                    "effects": [{"type": "audio_eq", "hpf": 90.0, "low": 2.0}],
                }
            ],
        }
    )
    assert not any(cadeia_audio.precisa_cadeia(c, modelo.Escopo()) for c in seq.clipes)

    # Preflight sem subir processos (< 100 ms) e suprimindo avisos quando navegador ativo
    seq_casc = _seq_cascata_com_audio()
    cfg_nav = {**comando.DEFAULTS_RENDER, "render.audio_cadeia": "navegador"}
    monkeypatch.setattr(fidelidade, "config_render", lambda project_id=None: cfg_nav)

    t0 = time.perf_counter()
    rel = fidelidade.relatorio(seq_casc, modelo.Pedido(timeline_id=1), _RelFake({}), audio_navegador={"ok": True})
    assert (time.perf_counter() - t0) * 1000.0 < 100.0
    cods = {a["codigo"] for a in rel["avisos"]}
    assert "AUDIO_CADEIA_NAVEGADOR" in cods
    assert "JOELHO_COMPRESSOR_LIMITADO" not in cods
    assert "DETECTOR_GATE_DIVERGENTE" not in cods


@pytest.mark.skipif(not (_TEM_FFMPEG and navegador_utilizavel()), reason="FFmpeg ou navegador indisponivel")
def test_cascata_multipista_com_cadeia_navegador_e_fallback(tmp_path: Path, monkeypatch):
    vid_mp4 = tmp_path / "vid.mp4"
    aud_dyn = tmp_path / "dyn.wav"
    aud_eq = tmp_path / "eq.wav"

    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=4.5",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", str(vid_mp4),
        ],
        check=True,
    )
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", "sine=frequency=550:sample_rate=48000:duration=4.5",
            "-af", "volume=-10dB", str(aud_dyn),
        ],
        check=True,
    )
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=4.5",
            "-af", "volume=-22dB", str(aud_eq),
        ],
        check=True,
    )

    seq = _seq_cascata_com_audio()
    rel_midia = _RelFake(
        {
            "v1_a": vid_mp4,
            "v1_b": vid_mp4,
            "a1_dyn_a": aud_dyn,
            "a1_dyn_b": aud_dyn,
            "a2_eq_only": aud_eq,
        }
    )

    with Navegador(tmp_path / "nav") as nav:
        res_cad = cadeia_audio.montar_cadeias(
            seq,
            modelo.Escopo(),
            0.0,
            4.0,
            rel_midia,
            nav,
            tmp_path / "tmp_aud",
            modo="navegador",
            paridade_medida=True,
        )
        assert sorted(res_cad.processados) == ["a1_dyn_a", "a1_dyn_b"]
        assert "a2_eq_only" not in res_cad.caminhos
        assert not res_cad.fallbacks

        destino = tmp_path / "cascata_webaudio.mp4"
        cmd_res = comando.montar_comando(
            seq,
            modelo.Pedido(timeline_id=1, kind="master"),
            destino,
            rel_midia=rel_midia,
            destino_validado=True,
            cadeias_audio=res_cad.resolver_entrada,
        )
        subprocess.run(cmd_res["cmd"], capture_output=True, check=True)
        assert destino.is_file() and destino.stat().st_size > 2000

        # Fallback por clipe: injeta falha somente em a1_dyn_b -> a1_dyn_a segue no navegador e a1_dyn_b cai no FFmpeg
        orig_proc = cadeia_audio.processar_wav

        def _proc_com_falha(wav_in, wav_out, *args, **kwargs):
            if "a1_dyn_b" in Path(wav_in).name:
                raise RuntimeError("falha injetada na pagina")
            return orig_proc(wav_in, wav_out, *args, **kwargs)

        monkeypatch.setattr(cadeia_audio, "processar_wav", _proc_com_falha)
        res_fb = cadeia_audio.montar_cadeias(
            seq,
            modelo.Escopo(),
            0.0,
            4.0,
            rel_midia,
            nav,
            tmp_path / "tmp_aud_fb",
            modo="navegador",
            paridade_medida=True,
        )
        assert res_fb.processados == ["a1_dyn_a"]
        assert res_fb.fallbacks == ["a1_dyn_b"]
        assert any(a["codigo"] == "AUDIO_CADEIA_FALLBACK" for a in res_fb.avisos)
