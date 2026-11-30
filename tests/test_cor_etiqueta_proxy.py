"""Frente G1b (Estagio 4A): etiqueta de cor verdadeira nos proxies.

Regra (`decidir`) com casos do acervo real, e o arquivo de verdade: BSF sem
recodificar, quadros decodificados identicos, idempotente, nunca sobrescreve
etiqueta declarada, e o proxy novo de `generate_video_proxy` ja nasce etiquetado.
"""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

from src.color import etiqueta_proxy as ep

pytestmark = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="sem ffmpeg")

_MTS = {"resolution": "1920x1080"}                          # camcorder AVCHD: nada etiquetado
_CANON = {"resolution": "1920x1080", "color_space": "bt709", "color_primaries": "bt709",
          "color_transfer": "bt709", "color_range": "pc", "pix_fmt": "yuvj420p"}
_HLG = {"resolution": "2160x3840", "color_space": "bt2020nc", "color_primaries": "bt2020",
        "color_transfer": "arib-std-b67", "color_range": "tv"}
_PROXY_NU = {"codec_name": "h264", "pix_fmt": "yuv420p"}


@pytest.mark.parametrize("original,proxy,acao,alvo", [
    (_MTS, _PROXY_NU, "etiquetar", ("bt709", "bt709", "bt709", "tv")),
    # range vem do PROXY (yuvj = pc), matriz do ORIGINAL
    (_CANON, {"codec_name": "h264", "pix_fmt": "yuvj420p"}, "etiquetar", ("bt709", "bt709", "bt709", "pc")),
    # proxy 720p de original SD sem tag: altura do ORIGINAL manda -> 601
    ({"resolution": "720x480"}, {"codec_name": "h264", "pix_fmt": "yuv420p", "width": 1280, "height": 720},
     "etiquetar", ("smpte170m", "smpte170m", "smpte170m", "tv")),
    ({"resolution": "720x576", "color_space": "bt470bg"}, _PROXY_NU,
     "etiquetar", ("bt470bg", "bt470bg", "smpte170m", "tv")),
    (_CANON, {**_PROXY_NU, "pix_fmt": "yuvj420p", "color_space": "bt709", "color_primaries": "bt709",
              "color_transfer": "bt709", "color_range": "pc"}, "ja_etiquetado", None),
    (_MTS, {**_PROXY_NU, "color_space": "smpte170m"}, "conflito", None),
    (_HLG, _PROXY_NU, "pular", None),
    ({}, _PROXY_NU, "pular", None),
])
def test_decidir(original, proxy, acao, alvo):
    d = ep.decidir(original, proxy)
    assert d.acao == acao, d.motivo
    if alvo:
        assert tuple(d.alvo[k] for k in ("color_space", "color_primaries", "color_transfer",
                                         "color_range")) == alvo


def test_args_bsf_codigos_h273():
    d = ep.decidir(_MTS, _PROXY_NU)
    assert d.args_bsf("h264") == ["-bsf:v", "h264_metadata=colour_primaries=1:transfer_characteristics=1"
                                  ":matrix_coefficients=1:video_full_range_flag=0"]
    assert d.args_bsf("hevc")[1].startswith("hevc_metadata=")
    assert d.args_bsf("prores") == []


def _video_sem_tag(destino: Path, tamanho: str = "1280x720") -> Path:
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc2=s={tamanho}:r=24:d=2",
         "-f", "lavfi", "-i", "sine=d=2", "-vf",
         "format=yuv420p,setparams=colorspace=unknown:color_primaries=unknown:color_trc=unknown:range=unknown",
         "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", str(destino)],
        check=True)
    return destino


def test_etiquetar_arquivo_preserva_imagem_e_audio_e_e_idempotente(tmp_path):
    proxy = _video_sem_tag(tmp_path / "proxy_vid_1.mp4")
    hashes = ep._hashes_quadros(proxy)

    sim = ep.etiquetar_arquivo(proxy, _MTS, aplicar=False)
    assert sim["estado"] == "simulado"
    assert ep._probe_sem_cache(proxy).get("color_space") in (None, "", "unknown")

    r = ep.etiquetar_arquivo(proxy, _MTS)
    assert r["estado"] == "etiquetado", r
    meta = ep._probe_sem_cache(proxy)
    assert (meta["color_space"], meta["color_primaries"], meta["color_transfer"],
            meta["color_range"]) == ("bt709", "bt709", "bt709", "tv")
    assert ep._hashes_quadros(proxy) == hashes
    streams = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type",
                              "-of", "csv=p=0", str(proxy)], capture_output=True, text=True).stdout.split()
    assert streams == ["video", "audio"]
    assert not list(tmp_path.glob("*.tmp*"))

    assert ep.etiquetar_arquivo(proxy, _MTS)["estado"] == "ja_etiquetado"
    # etiqueta declarada nunca e sobrescrita
    assert ep.etiquetar_arquivo(proxy, {"color_space": "smpte170m"})["estado"] == "conflito"


def test_proxy_novo_nasce_etiquetado(tmp_path, monkeypatch):
    from src.media import ffmpeg as ff
    monkeypatch.setattr(ff, "get_hardware_settings", lambda *_a, **_k: ("cpu", "none"))
    original = _video_sem_tag(tmp_path / "00042.mp4", "1920x1080")
    proxy = tmp_path / "proxy_vid_42.mp4"
    assert ff.generate_video_proxy(original, proxy, duration=2.0, preset="ultrafast")
    meta = ep._probe_sem_cache(proxy)
    assert (meta["width"], meta["height"]) == (1280, 720)
    assert (meta["color_space"], meta["color_primaries"], meta["color_transfer"],
            meta["color_range"]) == ("bt709", "bt709", "bt709", "tv")
