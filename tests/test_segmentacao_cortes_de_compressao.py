"""Defeito 15 (25/12/2026): cortes falsos nos quadros-chave da compressão.

No vídeo 551 (depoimento de 1 h, uma câmera parada) 164 dos 174 cortes caíam exatamente nos
quadros-chave do proxy: o encoder renova o grão da imagem no quadro-chave, o detector vê um
salto e "corta". A medição (docs no relatório da correção) mostrou que esses falsos têm
diferença estrutural quase nula entre o quadro antes e o depois (mediana 0,8 numa escala de
0 a 255), enquanto cortes de verdade que caem num quadro-chave têm 30 ou mais.

Os vídeos de teste são sintéticos e pequenos, gerados aqui com FFmpeg.
"""
import shutil
import subprocess
from pathlib import Path

import cv2
import numpy as np
import pytest

from src.services.settings_registry import get_registry_map
from src.vision import segmentation as seg

pytestmark = pytest.mark.skipif(not (shutil.which("ffmpeg") and shutil.which("ffprobe")), reason="precisa de ffmpeg/ffprobe")

W, H, FPS = 320, 180, 24


def _cena(semente: int) -> np.ndarray:
    """Uma imagem com estrutura (formas e degradê) própria de cada semente."""
    r = np.random.default_rng(1000 + semente)
    img = np.zeros((H, W, 3), np.float32)
    img += np.linspace(40, 200, W, dtype=np.float32)[None, :, None] * r.uniform(0.4, 1.0, 3)[None, None, :]
    for _ in range(6):
        x, y = int(r.integers(0, W - 60)), int(r.integers(0, H - 40))
        img[y:y + 40, x:x + 60] = r.uniform(0, 255, 3)
    return img


def _gravar(caminho: Path, segmentos, gop: int):
    """segmentos: [(cena, grao_semente_ou_None, quadros)]. Quadros iguais dentro do segmento."""
    cmd = ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
           "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", "-pix_fmt", "yuv420p",
           "-g", str(gop), "-keyint_min", str(gop), "-sc_threshold", "0", str(caminho)]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    for cena, grao, quadros in segmentos:
        img = _cena(cena)
        if grao is not None:
            img = img + np.random.default_rng(grao).normal(0, 28, img.shape).astype(np.float32)
        frame = np.clip(img, 0, 255).astype(np.uint8)
        for _ in range(quadros):
            p.stdin.write(frame.tobytes())
    p.stdin.close()
    assert p.wait() == 0


def _quadros_chave(caminho: Path):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time,flags",
                        "-of", "csv=p=0", str(caminho)], capture_output=True, text=True)
    return sorted(float(l.split(",")[0]) for l in r.stdout.splitlines() if ",K" in l)


@pytest.fixture(scope="module")
def grao_renovado(tmp_path_factory):
    """Mesma cena parada, grão novo a cada 3 s, quadro-chave a cada 3 s: o 'depoimento' do vídeo 551."""
    c = tmp_path_factory.mktemp("seg") / "grao.mp4"
    _gravar(c, [(1, 11, 72), (1, 12, 72), (1, 13, 72), (1, 14, 72)], gop=72)
    return c


@pytest.fixture(scope="module")
def corte_real_no_quadro_chave(tmp_path_factory):
    """Duas cenas diferentes, e o quadro-chave cai bem no corte (como o x264 faz num corte de verdade)."""
    c = tmp_path_factory.mktemp("seg") / "corte_kf.mp4"
    _gravar(c, [(1, 21, 72), (2, 22, 72), (3, 23, 72)], gop=72)
    return c


@pytest.fixture(scope="module")
def corte_real_fora_do_quadro_chave(tmp_path_factory):
    """Corte de verdade em 2,5 s, longe de qualquer quadro-chave (um só, no início)."""
    c = tmp_path_factory.mktemp("seg") / "corte_fora.mp4"
    _gravar(c, [(1, 31, 60), (2, 32, 60)], gop=1000)
    return c


def test_os_videos_de_teste_tem_o_desenho_do_defeito(grao_renovado, corte_real_no_quadro_chave):
    assert _quadros_chave(grao_renovado) == pytest.approx([0, 3, 6, 9], abs=0.05)
    assert _quadros_chave(corte_real_no_quadro_chave) == pytest.approx([0, 3, 6], abs=0.05)
    # Sem o filtro (min_diff=0) o detector de fato corta nos quadros-chave: é o defeito
    cortes = [s["start"] for s in seg.detect_shots(grao_renovado, keyframe_cut_min_diff=0)][1:]
    assert cortes and all(any(abs(c - k) < 0.1 for k in (3, 6, 9)) for c in cortes)


def test_corte_falso_no_quadro_chave_e_descartado(grao_renovado):
    shots = seg.detect_shots(grao_renovado)
    assert len(shots) == 1 and shots[0]["start"] == 0 and shots[0]["end"] == pytest.approx(12.0, abs=0.1)


def test_corte_de_verdade_no_quadro_chave_sobrevive(corte_real_no_quadro_chave):
    shots = seg.detect_shots(corte_real_no_quadro_chave)
    assert [round(s["start"], 1) for s in shots] == [0.0, 3.0, 6.0]
    assert shots[0]["end"] == pytest.approx(3.0, abs=0.05) and shots[-1]["end"] == pytest.approx(9.0, abs=0.1)


def test_corte_de_verdade_fora_do_quadro_chave_nao_e_nem_examinado(corte_real_fora_do_quadro_chave, monkeypatch):
    chamadas = []
    original = seg._diferenca_estrutural_no_corte
    monkeypatch.setattr(seg, "_diferenca_estrutural_no_corte", lambda *a, **k: chamadas.append(a) or original(*a, **k))
    shots = seg.detect_shots(corte_real_fora_do_quadro_chave)
    assert [round(s["start"], 1) for s in shots] == [0.0, 2.5]
    assert chamadas == []


def test_diferenca_estrutural_ignora_grao_e_enxerga_troca_de_cena():
    a = _cena(1) + np.random.default_rng(1).normal(0, 28, (H, W, 3))
    b = _cena(1) + np.random.default_rng(2).normal(0, 28, (H, W, 3))
    c = _cena(2) + np.random.default_rng(3).normal(0, 28, (H, W, 3))
    f = lambda x: np.clip(x, 0, 255).astype(np.uint8)
    assert seg._diferenca_estrutural(f(a), f(b)) < 3.0
    assert seg._diferenca_estrutural(f(a), f(c)) > 20.0


def test_limiar_fica_entre_o_falso_medido_e_o_corte_de_verdade():
    # Medido nos proxies reais: falsos de 551 e dos outros depoimentos <= ~6 (mediana 0,8);
    # cortes reais em quadro-chave, conferidos olhando os quadros, >= 30.
    padrao = get_registry_map()["segment.keyframe_cut_min_diff"]["default"]
    assert 6.0 < padrao < 30.0


def test_min_diff_zero_desliga_o_filtro(grao_renovado):
    assert len(seg.detect_shots(grao_renovado, keyframe_cut_min_diff=0)) > 1


def test_sem_ffprobe_nada_e_descartado(grao_renovado, monkeypatch):
    monkeypatch.setattr(seg, "_tempos_dos_quadros_chave", lambda *a, **k: None)
    assert len(seg.detect_shots(grao_renovado)) > 1


def test_segment_video_repassa_o_limiar(grao_renovado):
    assert len(seg.segment_video(grao_renovado, 12.0, motion_enabled=False, detect_beats_enabled=False)) == 1
    assert len(seg.segment_video(grao_renovado, 12.0, motion_enabled=False, detect_beats_enabled=False, keyframe_cut_min_diff=0)) > 1
