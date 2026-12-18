"""Frente G2c (Estagio 4A): HDR (HLG) -> SDR, proxy x master, com ffmpeg real.

HLG sintetico: imagem SDR suave (lavfi `gradients`) levada a HLG/BT.2020 10
bits por zscale com o branco de referencia em 75 % do sinal (BT.2408, npl=203).
Mede:
  - o proxy gerado por `generate_video_proxy` (mesma funcao da ingestao) sai
    yuv420p 8 bits etiquetado bt709 -- nunca HLG nem High 10;
  - proxy x master (master = cadeia do grafo + conversao final 4:2:0 do
    export) >= 40 dB: a tela e o arquivo concordam;
  - o branco de referencia HLG (75 %) vira quase-branco SDR (nao "lavado").
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest

from src.color import transformacao as tr
from src.media import capacidades

pytestmark = pytest.mark.skipif(
    shutil.which("ffmpeg") is None or capacidades.faltantes("zscale", "tonemap"),
    reason="ffmpeg com zscale/tonemap ausente")

W, H = 640, 360
SDR_PARA_HLG = ("zscale=tin=bt709:pin=bt709:min=bt709:rin=limited:t=linear:npl=203:p=bt709:m=bt709:r=full,format=gbrpf32le,"
                "zscale=p=bt2020,zscale=t=arib-std-b67:m=bt2020nc:r=limited:npl=203,format=yuv420p10le,"
                "setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc:range=tv")
HLG_META = {"color_transfer": "arib-std-b67", "color_primaries": "bt2020",
            "color_space": "bt2020nc", "color_range": "tv"}


def _ff(*args: str) -> None:
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args], check=True)


def _rgb(caminho: Path, vf: str = "format=rgb24") -> np.ndarray:
    out = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(caminho),
                          "-frames:v", "1", "-vf", vf, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         check=True, capture_output=True).stdout
    return np.frombuffer(out, np.uint8).reshape(H, W, 3).astype(np.float64)


def _psnr(a: np.ndarray, b: np.ndarray) -> float:
    mse = float(((a - b) ** 2).mean())
    return 99.0 if mse == 0 else 10 * np.log10(255.0 ** 2 / mse)


@pytest.fixture(scope="module")
def hlg(tmp_path_factory) -> Path:
    d = tmp_path_factory.mktemp("hlg")
    sdr = d / "sdr.mkv"
    _ff("-f", "lavfi", "-i", f"gradients=s={W}x{H}:d=1:r=25:n=4:seed=7",
        "-vf", "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,format=yuv420p",
        "-c:v", "ffv1", str(sdr))
    alvo = d / "hlg.mkv"
    _ff("-i", str(sdr), "-vf", SDR_PARA_HLG, "-c:v", "ffv1", str(alvo))
    return alvo


def _probe(caminho: Path) -> dict:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=pix_fmt,color_space,color_transfer,color_primaries,color_range",
                          "-of", "json", str(caminho)], check=True, capture_output=True, text=True).stdout
    return json.loads(out)["streams"][0]


def test_fonte_sintetica_e_hlg(hlg):
    p = _probe(hlg)
    assert p["color_transfer"] == "arib-std-b67" and p["pix_fmt"] == "yuv420p10le"


def test_proxy_sai_sdr_bt709_e_bate_com_o_master(hlg, tmp_path):
    from src.media.ffmpeg import generate_video_proxy

    spec, _ = tr.especificacao({**HLG_META, "id": 1})
    proxy = tmp_path / "proxy.mp4"
    ok = generate_video_proxy(hlg, proxy, 1.0, resolution=f"{W}x{H}",
                              filtro_entrada=tr.filtro_entrada(spec, "proxy"),
                              meta_saida=tr.META_SAIDA_BT709)
    assert ok and proxy.is_file()
    p = _probe(proxy)
    assert p["pix_fmt"] == "yuv420p"
    assert (p.get("color_transfer"), p.get("color_primaries"), p.get("color_space")) == ("bt709",) * 3

    # master: mesma cadeia (alvo master) + format=rgba do clipe + saida 4:2:0 do export
    master = tmp_path / "master.mkv"
    _ff("-i", str(hlg), "-vf", tr.filtro_entrada(spec, "master")
        + ",format=rgba,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,"
        + tr.SETPARAMS_BT709, "-c:v", "ffv1", str(master))
    a = _rgb(proxy, "scale=in_color_matrix=bt709,format=rgb24")
    b = _rgb(master, "scale=in_color_matrix=bt709,format=rgb24")
    psnr = _psnr(a, b)
    assert psnr >= 40.0, f"proxy x master {psnr:.1f} dB"


def test_branco_de_referencia_hlg_nao_fica_lavado(tmp_path):
    """Sinal HLG 75 % (branco de referencia BT.2408) -> SDR >= 220 (de 255)."""
    plano = tmp_path / "branco75.mkv"
    y = 64 + round(0.75 * 876)
    raw = tmp_path / "b.yuv"
    yy = np.full((H, W), y, np.uint16)
    uv = np.full((H // 2, W // 2), 512, np.uint16)
    raw.write_bytes(yy.tobytes() + uv.tobytes() + uv.tobytes())
    _ff("-f", "rawvideo", "-pix_fmt", "yuv420p10le", "-s", f"{W}x{H}",
        "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc",
        "-color_range", "tv", "-i", str(raw), "-c:v", "ffv1", str(plano))
    spec, _ = tr.especificacao({**HLG_META, "id": 1})
    rgb = _rgb(plano, tr.filtro_entrada(spec, "master") + ",format=rgb24")
    assert 220 <= rgb.mean() <= 245, rgb.mean()
    # hable (receita do plano original) escurece: documenta por que nao e o padrao
    spec_h = {**spec, "tonemap": "hable"}
    assert _rgb(plano, tr.filtro_entrada(spec_h, "master") + ",format=rgb24").mean() < 190


def test_hlg_sem_etiqueta_no_stream_converte_igual(hlg, tmp_path):
    """Celular/drone as vezes nao etiqueta o stream: a cadeia declara a entrada
    e a saida do zimg, entao o resultado nao depende da etiqueta."""
    sem_tag = tmp_path / "hlg_sem_tag.mkv"
    _ff("-i", str(hlg), "-vf", "setparams=color_primaries=unknown:color_trc=unknown:colorspace=unknown",
        "-c:v", "ffv1", str(sem_tag))
    assert _probe(sem_tag).get("color_transfer") in (None, "unknown")
    spec, _ = tr.especificacao({**HLG_META, "id": 1})
    vf = tr.filtro_entrada(spec, "master") + ",format=rgb24"
    assert np.abs(_rgb(hlg, vf) - _rgb(sem_tag, vf)).max() == 0
