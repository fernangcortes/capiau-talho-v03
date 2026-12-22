"""Quadro preto de verdade não é falha de leitura; arquivo cortado continua sendo."""
import subprocess

import pytest

from src.media.ffmpeg import extract_frame, quadro_preto


@pytest.fixture(scope="module")
def video(tmp_path_factory):
    """2 s pretos e 2 s de imagem."""
    p = tmp_path_factory.mktemp("v") / "v.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=black:s=320x180:r=10:d=2",
                    "-f", "lavfi", "-i", "testsrc=s=320x180:r=10:d=2", "-filter_complex",
                    "[0]format=yuv420p,setsar=1[a];[1]format=yuv420p,setsar=1[b];[a][b]concat=n=2", str(p)], check=True)
    return p


def test_preto_e_reconhecido_e_imagem_normal_nao(video, tmp_path):
    assert not extract_frame(video, 1.0, tmp_path / "a.jpg")  # segue recusado como quadro de análise
    assert quadro_preto(video, 1.0)
    assert extract_frame(video, 3.0, tmp_path / "b.jpg")
    assert not quadro_preto(video, 3.0)


def test_ponto_sem_imagem_ou_arquivo_ruim_nao_e_preto(video, tmp_path):
    ruim = tmp_path / "ruim.mp4"
    ruim.write_bytes(video.read_bytes()[:500])
    assert not quadro_preto(ruim, 1.0)
    assert not quadro_preto(video, 60.0)
    assert not quadro_preto(tmp_path / "nao_existe.mp4", 0.0)
