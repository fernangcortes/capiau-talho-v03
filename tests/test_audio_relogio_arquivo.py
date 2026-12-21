"""Áudio extraído para ASR fica no relógio do arquivo (20/12/2026).

entrevista-ator-felipe.mov tem a trilha de áudio começando 4,14 s depois do vídeo. O proxy
respeita isso (é o que o player toca), mas o MP3 do ASR "encostava" o áudio no zero: todas as
palavras — e portanto todas as legendas automáticas — saíam 4,14 s adiantadas.

Arquivos sintéticos: um bipe 0,5 s depois do início da trilha de áudio.
- .mov com áudio atrasado 2 s  -> o bipe tem de cair em 2,5 s (igual ao proxy);
- .ts que começa em 2,8 s (como .MTS) -> nada de silêncio inventado: 0,5 s (igual ao proxy).
"""
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from src.media.ffmpeg import FILTRO_AUDIO_NO_RELOGIO_DO_ARQUIVO, extract_audio_mono

pytestmark = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg indisponível")


def _ff(*args):
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args], check=True)


def _inicio_do_bipe(arquivo: Path) -> float:
    r = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostats", "-i", str(arquivo), "-vn",
         "-af", "silencedetect=n=-30dB:d=0.1", "-f", "null", "-"],
        capture_output=True, text=True, errors="replace",
    )
    m = re.search(r"silence_end: ([0-9.]+)", r.stderr)
    assert m, r.stderr[-500:]
    return float(m.group(1))


@pytest.fixture(scope="module")
def fontes(tmp_path_factory):
    d = tmp_path_factory.mktemp("sinc")
    _ff("-f", "lavfi", "-i", "testsrc=size=160x120:rate=30:duration=6", "-c:v", "libx264",
        "-pix_fmt", "yuv420p", str(d / "v.mp4"))
    _ff("-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=0.5",
        "-f", "lavfi", "-i", "sine=f=1000:r=48000:d=0.3",
        "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=3",
        "-filter_complex", "[0][1][2]concat=n=3:v=0:a=1", "-c:a", "pcm_s16le", str(d / "a.wav"))
    _ff("-i", str(d / "v.mp4"), "-itsoffset", "2", "-i", str(d / "a.wav"),
        "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "pcm_s16le", str(d / "atrasado.mov"))
    _ff("-i", str(d / "v.mp4"), "-i", str(d / "a.wav"), "-map", "0:v", "-map", "1:a",
        "-c:v", "copy", "-c:a", "mp2", "-output_ts_offset", "1.4", "-f", "mpegts", str(d / "mts.ts"))
    return d


@pytest.mark.parametrize("nome, esperado", [("atrasado.mov", 2.5), ("mts.ts", 0.5)])
def test_asr_ouve_o_bipe_no_mesmo_instante_que_o_proxy(fontes, nome, esperado):
    origem = fontes / nome
    proxy = fontes / f"proxy_{nome}.mp4"
    _ff("-i", str(origem), "-vf", "scale=160:120", "-c:v", "libx264", "-preset", "ultrafast",
        "-c:a", "aac", str(proxy))
    mp3 = fontes / f"asr_{nome}.mp3"
    assert extract_audio_mono(origem, mp3)

    t_proxy = _inicio_do_bipe(proxy)
    t_asr = _inicio_do_bipe(mp3)
    assert t_proxy == pytest.approx(esperado, abs=0.05)
    assert t_asr == pytest.approx(t_proxy, abs=0.05), "palavras do ASR têm de cair onde o player toca"


def test_todas_as_extracoes_de_asr_e_vad_usam_o_relogio_do_arquivo():
    raiz = Path(__file__).resolve().parent.parent
    for rel in ("src/media/ffmpeg.py", "src/services/pipeline.py", "src/transcription/asr_engine.py"):
        texto = (raiz / rel).read_text(encoding="utf-8")
        blocos = re.findall(r"'ffmpeg', '-y', '-i', str\(video_path\),\s*'-vn',[^\]]*", texto)
        assert blocos, rel
        for b in blocos:
            assert "FILTRO_AUDIO_NO_RELOGIO_DO_ARQUIVO" in b, f"{rel}: extração sem o filtro: {b[:80]}"
    # #8: motores.py (audio_16k e _converter_wav_16k) e legendas_fonte.py (_extrair_pcm_16k)
    for rel in ("src/transcription/motores.py", "src/services/legendas_fonte.py"):
        texto = (raiz / rel).read_text(encoding="utf-8")
        assert "FILTRO_AUDIO_NO_RELOGIO_DO_ARQUIVO" in texto, f"{rel}: falta FILTRO_AUDIO_NO_RELOGIO_DO_ARQUIVO"
    assert FILTRO_AUDIO_NO_RELOGIO_DO_ARQUIVO == "aresample=async=1:first_pts=0"


@pytest.mark.parametrize("nome, esperado", [("atrasado.mov", 2.5), ("mts.ts", 0.5)])
def test_motores_e_legendas_fonte_respeitam_relogio_do_arquivo(fontes, tmp_path, nome, esperado):
    import numpy as np

    from src.services.legendas_fonte import _extrair_envelopes_10ms
    from src.transcription.motores import _converter_wav_16k, audio_16k

    origem = fontes / nome

    # 1. audio_16k (Whisper)
    amostras = audio_16k(origem)
    passo = 160  # 10 ms em 16 kHz
    n = amostras.size // passo
    rms_w = np.sqrt(np.mean(amostras[:n * passo].reshape(n, passo) ** 2, axis=1))
    ativos_w = np.where(rms_w > 0.05)[0]
    assert ativos_w.size > 0
    assert (ativos_w[0] * 0.01) == pytest.approx(esperado, abs=0.06)

    # 2. _converter_wav_16k (NeMo / Sherpa / Parakeet)
    wav_out = tmp_path / f"conv_{nome}.wav"
    _converter_wav_16k(origem, wav_out, "teste")
    assert _inicio_do_bipe(wav_out) == pytest.approx(esperado, abs=0.05)

    # 3. _extrair_envelopes_10ms (auditoria + refino com inicio_s=0.0)
    en_aud, en_ref = _extrair_envelopes_10ms(origem, inicio_s=0.0, precisa_auditoria=True, precisa_refino=True)
    assert en_aud is not None and en_ref is not None
    ativos_aud = np.where(en_aud > -30.0)[0]
    ativos_ref = np.where(en_ref > -30.0)[0]
    assert ativos_aud.size > 0 and ativos_ref.size > 0
    assert (ativos_aud[0] * 0.01) == pytest.approx(esperado, abs=0.06)
    assert (ativos_ref[0] * 0.01) == pytest.approx(esperado, abs=0.06)
