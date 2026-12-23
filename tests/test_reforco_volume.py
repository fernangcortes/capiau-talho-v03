"""Reforço de volume do clipe acima de 0 dB: teto único, filtros e som medido no FFmpeg."""
from __future__ import annotations

import json
import math
import re
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest

from src.export import ir_timeline
from src.export.video_render import fade, grafo_audio, modelo

RAIZ = Path(__file__).resolve().parent.parent
CADEIA_JS = (RAIZ / "src/ui/js/audioCadeia.js").read_text(encoding="utf-8")
LIMITADOR_JS = RAIZ / "src/ui/js/audioLimitadorWorklet.js"
SR = 48000

precisa_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="FFmpeg indisponivel")


def _nivel(db: float) -> float:
    return round(10 ** (db / 20), 4)


def _clipe(cid="c1", inicio=0.0, entrada=0.0, saida=2.0, db=0.0, efeitos=(), **extra):
    return {"id": cid, "type": "audio", "track": "A1", "timeline_start": inicio, "in": entrada, "out": saida,
            "video_id": 1, "effects": [{"type": "volume", "level": _nivel(db)}, *efeitos], **extra}


def _seq(*clipes, volume_pista=1.0):
    return modelo.normalizar({"version": 2, "fps": 24, "clips": list(clipes),
                              "tracks": [{"id": "A1", "kind": "audio", "order": 0, "volume": volume_pista}]})


def _filtro_volume(seq) -> str:
    grafo = grafo_audio.grafo_audio_completo(seq, modelo.Escopo(), 0.0, 2.0)["filter_complex"]
    return ",".join(re.findall(r"volume=[^,\[]*(?:'[^']*':eval=frame)?", grafo))


def _tocar(seq, wav: Path, duracao: float) -> np.ndarray:
    grafo = grafo_audio.grafo_audio_completo(seq, modelo.Escopo(), 0.0, duracao)
    cmd = ["ffmpeg", "-hide_banner", "-v", "error", "-nostdin"]
    for e in grafo["entradas"]:
        cmd += ["-ss", str(e["ss"]), "-t", str(e["t"]), "-i", str(wav)]
    cmd += ["-filter_complex", grafo["filter_complex"], "-map", grafo["rotulo_audio"],
            "-f", "f32le", "-ar", str(SR), "-ac", "2", "pipe:1"]
    return np.frombuffer(subprocess.run(cmd, capture_output=True, check=True).stdout, np.float32).reshape(-1, 2)[:, 0]


@pytest.fixture(scope="module")
def dc(tmp_path_factory) -> Path:
    """Sinal constante de 0,1: o que sai dividido por 0,1 é o próprio ganho aplicado."""
    wav = tmp_path_factory.mktemp("reforco") / "dc.wav"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"aevalsrc=0.1:c=mono:s={SR}:d=8",
                    "-c:a", "pcm_f32le", str(wav)], check=True)
    return wav


def _erro_db(obtido: np.ndarray, esperado: np.ndarray) -> float:
    return float(np.max(np.abs(20 * np.log10(np.maximum(obtido, 1e-9) / np.maximum(esperado, 1e-9)))))


def test_teto_e_limitador_iguais_em_js_e_python():
    teto_js = float(re.search(r"export const NIVEL_MAXIMO_CLIPE = ([\d.]+);", CADEIA_JS).group(1))
    assert teto_js == ir_timeline.NIVEL_MAXIMO_CLIPE == grafo_audio.NIVEL_MAXIMO_CLIPE
    assert 20 * math.log10(teto_js) == pytest.approx(15.0, abs=0.001)
    limite_js = float(re.search(r"LIMITE_PADRAO = ([\d.]+);", LIMITADOR_JS.read_text(encoding="utf-8")).group(1))
    assert limite_js == grafo_audio.LIMITE_MIX_LINEAR


def test_importador_traz_mais_13_db():
    efeito, limitado = ir_timeline.efeito_de_volume(13.0)
    assert (efeito["level"], limitado) == (_nivel(13.0), False)
    assert ir_timeline.efeito_de_volume(20.0)[1] is True


@pytest.mark.parametrize("db, pista, esperado", [
    (-6.0, 1.0, "volume=0.5012"),
    (0.0, 1.0, ""),
    (0.0, 2.0, "volume=1"),       # pista acima de 1 continua parando em 0 dB
    (6.0, 1.0, "volume=1.9953"),
    (6.0, 0.5, "volume=0.99765"),
    (40.0, 1.0, "volume=5.6234"),  # teto
])
def test_filtro_de_volume_fixo(db, pista, esperado):
    assert _filtro_volume(_seq(_clipe(db=db), volume_pista=pista)) == esperado


def test_projeto_antigo_gera_a_mesma_expressao_de_antes():
    curva = {"type": "crossfade", "side": "in", "duration_s": 1.0, "curve": "equal_power"}
    grafo = grafo_audio.grafo_audio_completo(_seq(_clipe(db=-6.0, efeitos=[curva])), modelo.Escopo(), 0.0, 2.0)
    assert ("volume=volume='clip((0.5012)*((sin((clip(((t-(0))/1),0,1))*PI/2))),0,1)':eval=frame["
            in grafo["filter_complex"])


@precisa_ffmpeg
@pytest.mark.parametrize("db", [-6.0, 0.0, 6.0, 13.0])
def test_ganho_medido_com_fade_e_automacao(dc, db):
    pontos = [{"time_offset_s": t, "value": v, "easing": "linear"} for t, v in ((0, 1.0), (1, 1.0), (1.5, 0.3), (2, 0.8))]
    fades = [{"type": "crossfade", "side": "in", "duration_s": 0.8, "curve": "equal_power"}]
    y = _tocar(_seq(_clipe(db=db, efeitos=fades, keyframes={"volume": pontos})), dc, 2.0)
    t = np.arange(len(y)) / SR
    auto = np.interp(t, [p["time_offset_s"] for p in pontos], [p["value"] for p in pontos])
    entrada = np.array([fade.avaliar(min(1.0, x / 0.8), "equal_power") for x in t])
    esperado = 0.1 * _nivel(db) * auto * entrada
    ativo = t > 0.1
    assert _erro_db(y[ativo], esperado[ativo]) <= 0.5


@precisa_ffmpeg
def test_ganho_medido_no_cruzamento(dc):
    def lado(qual):
        return [{"type": "crossfade", "side": qual, "duration_s": 0.5, "curve": "equal_power", "transitionId": "t1"}]
    y = _tocar(_seq(_clipe("a", 0.0, 0.0, 2.0, 13.0, lado("out")), _clipe("b", 2.0, 4.0, 6.0, 6.0, lado("in"))), dc, 4.0)
    t = np.arange(len(y)) / SR
    p = np.clip(t - 1.5, 0, 1)
    esperado = 0.1 * (_nivel(13) * np.sin((1 - p) * np.pi / 2) + _nivel(6) * np.sin(p * np.pi / 2))
    assert _erro_db(y[2000:-2000], esperado[2000:-2000]) <= 0.5


@precisa_ffmpeg
@pytest.mark.skipif(shutil.which("node") is None, reason="Node indisponivel")
def test_limitador_do_player_igual_ao_do_export(tmp_path):
    """O mesmo estouro passa pelo worklet do player (em Node) e pelo alimiter do FFmpeg."""
    rng = np.random.default_rng(7)
    n = SR * 3 // 128 * 128
    envelope = np.interp(np.arange(n) / SR, [0, 0.5, 0.6, 1.2, 1.3, 2.0, 2.4, 3], [0.2, 0.2, 3, 3, 0.4, 0.4, 1.6, 0.3])
    x = (rng.normal(0, 0.35, n) * envelope).astype(np.float32)
    (tmp_path / "x.f32").write_bytes(x.tobytes())
    codigo = f"""
        globalThis.sampleRate = {SR};
        const fs = await import("node:fs");
        const {{ LimitadorMix }} = await import({json.dumps(LIMITADOR_JS.as_uri())});
        const b = fs.readFileSync("x.f32"), x = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
        const lim = new LimitadorMix({SR}), y = new Float32Array(x.length);
        for (let i = 0; i < x.length; i += 128) lim.processar([x.subarray(i, i + 128)], [y.subarray(i, i + 128)]);
        fs.writeFileSync("js.f32", y);"""
    subprocess.run(["node", "--input-type=module", "-e", codigo], cwd=tmp_path, check=True)
    bruto = ["-f", "f32le", "-ar", str(SR), "-ac", "1"]
    subprocess.run(["ffmpeg", "-v", "error", "-y", *bruto, "-i", "x.f32", "-af",
                    f"alimiter=limit={grafo_audio.LIMITE_MIX_LINEAR}:level=disabled:latency=1", *bruto, "ff.f32"],
                   cwd=tmp_path, check=True)
    atraso = int(SR * 0.005) - 1
    js = np.fromfile(tmp_path / "js.f32", np.float32)[atraso:]
    ff = np.fromfile(tmp_path / "ff.f32", np.float32)
    m = min(len(js), len(ff))
    residuo = np.sqrt(np.mean((js[:m] - ff[:m]) ** 2)) / np.sqrt(np.mean(ff[:m] ** 2))
    assert 20 * math.log10(residuo + 1e-12) < -40
