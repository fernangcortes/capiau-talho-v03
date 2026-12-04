"""Testes puros da cadeia de áudio no navegador (Etapa 2): janelas, WAV f32, MA15 e contratos."""
from __future__ import annotations

import json
import os
import re
import shutil
import struct
from pathlib import Path

import numpy as np
import pytest

from src.export.video_render import cadeia_audio, modelo, wav_f32
from src.services import settings_registry

RAIZ = Path(__file__).resolve().parent.parent


def _escrever_wav_bruto(
    caminho: Path,
    chunks: list[tuple[bytes, bytes]],
    *,
    riff_type: bytes = b"RIFF",
    wave_type: bytes = b"WAVE",
) -> Path:
    corpo = bytearray(wave_type)
    for cid, payload in chunks:
        corpo.extend(cid)
        corpo.extend(struct.pack("<I", len(payload)))
        corpo.extend(payload)
        if len(payload) & 1:
            corpo.append(0)
    cab = struct.pack("<4sI", riff_type, len(corpo))
    caminho.write_bytes(bytes(cab) + bytes(corpo))
    return caminho


def test_planejar_janelas_cobertura_alinhamento_e_bordas():
    sr = 48000
    assert cadeia_audio.planejar_janelas(0, sr) == []

    # Até 150 s -> janela única
    ate_limite = int(round(150.0 * sr))
    unicas = cadeia_audio.planejar_janelas(ate_limite, sr)
    assert len(unicas) == 1
    assert unicas[0] == cadeia_audio.Janela(
        manter_de=0, manter_ate=ate_limite, ler_de=0, ler_ate=ate_limite, ultima=True
    )

    # 380 s -> janelas de 120 s (4 janelas), cobertura exata e ler_de % 128 == 0
    total = 380 * sr + 37  # propositalmente fora da grade de 128
    janelas = cadeia_audio.planejar_janelas(
        total, sr, janela_s=120.0, limite_unica_s=150.0, pre_s=8.0, pos_s=1.0, quantum=128
    )
    assert len(janelas) == 4
    assert janelas[0].ler_de == 0
    assert janelas[0].manter_de == 0
    assert janelas[-1].ultima is True
    assert janelas[-1].manter_ate == total
    assert janelas[-1].ler_ate == total

    pos = 0
    for idx, jan in enumerate(janelas):
        assert jan.manter_de == pos
        assert jan.manter_ate > jan.manter_de
        assert jan.ler_de % 128 == 0
        assert jan.ler_de <= jan.manter_de
        assert jan.ler_ate >= jan.manter_ate
        if idx < len(janelas) - 1:
            assert jan.ultima is False
        pos = jan.manter_ate
    assert pos == total


def test_wav_f32_le_chunks_extras_extensible_e_tamanhos_sentinela(tmp_path):
    amostras = np.array([0.25, -0.25, 0.5, -0.5, 0.75, -0.75], dtype=np.float32)
    pcm = amostras.tobytes()

    # 1. fmt == 3 com chunks extras (JUNK ímpar, LIST, fact, PEAK)
    fmt_3 = struct.pack("<HHIIHH", 3, 2, 48000, 48000 * 8, 8, 32)
    wav1 = _escrever_wav_bruto(
        tmp_path / "extras.wav",
        [
            (b"JUNK", b"abc"),  # tamanho ímpar testa padding RIFF
            (b"fact", struct.pack("<I", 3)),
            (b"fmt ", fmt_3),
            (b"LIST", b"INFOxxxx"),
            (b"PEAK", b"\x00" * 16),
            (b"data", pcm),
        ],
    )
    info1 = wav_f32.ler_cabecalho_wav(wav1)
    assert info1.canais == 2
    assert info1.taxa == 48000
    assert info1.bits == 32
    assert info1.formato == 3
    assert info1.total_frames == 3
    assert info1.bytes_dados == len(pcm)

    # 2. WAVE_FORMAT_EXTENSIBLE (0xFFFE) com GUID IEEE float 32-bit
    fmt_ext = struct.pack("<HHIIHH", 0xFFFE, 2, 48000, 48000 * 8, 8, 32)
    fmt_ext += struct.pack("<HHI", 22, 32, 3) + wav_f32._GUID_IEEE_FLOAT
    wav2 = _escrever_wav_bruto(
        tmp_path / "extensible.wav",
        [(b"fmt ", fmt_ext), (b"data", pcm)],
    )
    info2 = wav_f32.ler_cabecalho_wav(wav2)
    assert info2.formato == 0xFFFE
    assert info2.bits == 32
    assert info2.total_frames == 3

    # 3. data_size == 0 e data_size == 0xFFFFFFFF -> tamanho_arquivo - offset_dados
    for sentinela in (0, 0xFFFFFFFF):
        arq_s = tmp_path / f"sent_{sentinela}.wav"
        cab = struct.pack(
            "<4sI4s4sIHHIIHH4sI",
            b"RIFF", 0xFFFFFFFF, b"WAVE",
            b"fmt ", 16, 3, 2, 48000, 48000 * 8, 8, 32,
            b"data", sentinela,
        )
        arq_s.write_bytes(cab + pcm)
        info_s = wav_f32.ler_cabecalho_wav(arq_s)
        assert info_s.bytes_dados == len(pcm)
        assert info_s.total_frames == 3


def test_wav_f32_recusa_formatos_invalidos_e_escreve_streaming(tmp_path):
    # PCM int16 (fmt == 1) recusado
    fmt_pcm16 = struct.pack("<HHIIHH", 1, 2, 48000, 48000 * 4, 4, 16)
    wav_s16 = _escrever_wav_bruto(tmp_path / "s16.wav", [(b"fmt ", fmt_pcm16), (b"data", b"\x00" * 8)])
    with pytest.raises(ValueError):
        wav_f32.ler_cabecalho_wav(wav_s16)

    # IEEE float 64-bit recusado
    fmt_f64 = struct.pack("<HHIIHH", 3, 2, 48000, 48000 * 16, 16, 64)
    wav_f64 = _escrever_wav_bruto(tmp_path / "f64.wav", [(b"fmt ", fmt_f64), (b"data", b"\x00" * 16)])
    with pytest.raises(ValueError):
        wav_f32.ler_cabecalho_wav(wav_f64)

    # Extensible com subformato PCM recusado
    guid_pcm = b"\x01\x00\x00\x00\x00\x00\x10\x00\x80\x00\x00\xaa\x00\x38\x9b\x71"
    fmt_ext_pcm = struct.pack("<HHIIHH", 0xFFFE, 2, 48000, 48000 * 8, 8, 32)
    fmt_ext_pcm += struct.pack("<HHI", 22, 32, 3) + guid_pcm
    wav_ext_bad = _escrever_wav_bruto(tmp_path / "ext_pcm.wav", [(b"fmt ", fmt_ext_pcm), (b"data", b"\x00" * 8)])
    with pytest.raises(ValueError):
        wav_f32.ler_cabecalho_wav(wav_ext_bad)

    # Assinatura não-RIFF recusada
    nao_wav = tmp_path / "lixo.wav"
    nao_wav.write_bytes(b"OggS" + b"\x00" * 40)
    with pytest.raises(ValueError):
        wav_f32.ler_cabecalho_wav(nao_wav)

    # Escrita streaming de múltiplos .f32 e substituição atômica
    p1 = tmp_path / "j1.f32"
    p2 = tmp_path / "j2.f32"
    a1 = np.array([[0.1, -0.1], [0.2, -0.2]], dtype=np.float32)
    a2 = np.array([[0.3, -0.3]], dtype=np.float32)
    p1.write_bytes(a1.tobytes())
    p2.write_bytes(a2.tobytes())
    destino = tmp_path / "sub" / "saida.wav"
    wav_f32.escrever_wav_f32(destino, [p1, p2], taxa=48000, canais=2)
    assert destino.is_file()
    assert list(destino.parent.glob("*.parcial")) == []
    info = wav_f32.ler_cabecalho_wav(destino)
    assert info.total_frames == 3
    with destino.open("rb") as fh:
        fh.seek(info.offset_dados)
        lido = np.frombuffer(fh.read(info.bytes_dados), dtype=np.float32).reshape(-1, 2)
    assert np.allclose(lido, np.vstack([a1, a2]))


def test_precisa_cadeia_e_comando_prepasse():
    escopo_on = modelo.Escopo()
    escopo_off = modelo.Escopo(categorias={modelo.CATEGORIA_AUDIO_FX: False})

    def _clipe(efeitos):
        return modelo.Clipe(
            id="c1", tipo="video", track="A1", inicio_s=0.0, in_s=0.0, out_s=5.0,
            video_id=1, effects=efeitos,
        )

    # EQ-only -> False
    assert cadeia_audio.precisa_cadeia(
        _clipe([{"type": "audio_eq", "hpf": 100, "low": 4}]), escopo_on
    ) is False

    # Makeup-only (gate -90, ratio 1) -> False
    assert cadeia_audio.precisa_cadeia(
        _clipe([{"type": "audio_dynamics", "gate_db": -90, "comp_ratio": 1, "makeup_db": 6}]),
        escopo_on,
    ) is False

    # Disabled -> False
    assert cadeia_audio.precisa_cadeia(
        _clipe([{"type": "audio_dynamics", "disabled": True, "gate_db": -30, "comp_ratio": 4}]),
        escopo_on,
    ) is False

    # Escopo desligado -> False
    assert cadeia_audio.precisa_cadeia(
        _clipe([{"type": "audio_dynamics", "gate_db": -30, "comp_ratio": 4}]),
        escopo_off,
    ) is False

    # Gate ativo -> True
    assert cadeia_audio.precisa_cadeia(
        _clipe([{"type": "audio_dynamics", "gate_db": -45, "comp_ratio": 1}]),
        escopo_on,
    ) is True

    # Compressor ativo -> True
    assert cadeia_audio.precisa_cadeia(
        _clipe([{"type": "audio_dynamics", "gate_db": -90, "comp_ratio": 2.5}]),
        escopo_on,
    ) is True

    # comando_prepasse mono/estéreo vs multicanal
    cmd_st = cadeia_audio.comando_prepasse("in.mp4", 1.5, 4.0, ["atrim=start=0:end=4", "asetpts=PTS-STARTPTS"], "out.wav")
    assert "-ss" in cmd_st and "-t" in cmd_st
    assert "pan=stereo|c0=FL+FC|c1=FR+FC" in cmd_st[cmd_st.index("-af") + 1]
    assert "pcm_f32le" in cmd_st

    cmd_mc = cadeia_audio.comando_prepasse("in.mp4", 0.0, 4.0, [], "out.wav", multicanal=True)
    assert "-ss" not in cmd_mc
    assert "aformat=channel_layouts=stereo" in cmd_mc[cmd_mc.index("-af") + 1]


def test_ma15_deriva_js_python_e_contrato_blob_render_audio():
    js_cadeia = (RAIZ / "src" / "ui" / "js" / "audioCadeia.js").read_text(encoding="utf-8")

    m_ver = re.search(r"export\s+const\s+CADEIA_AUDIO_VERSAO\s*=\s*(\d+)\s*;", js_cadeia)
    assert m_ver is not None
    assert int(m_ver.group(1)) == cadeia_audio.CADEIA_AUDIO_VERSAO

    m_lim = re.search(r"export\s+const\s+LIMITES\s*=\s*Object\.freeze\(\{([\s\S]*?)\}\);", js_cadeia)
    assert m_lim is not None
    pares = re.findall(r"([A-Z0-9_]+)\s*:\s*([-+]?\d+(?:\.\d+)?)", m_lim.group(1))
    limites_js = {k: float(v) if "." in v else int(v) for k, v in pares}
    assert limites_js == cadeia_audio.LIMITES_JS

    # Contrato Blob no PUT de renderAudio.js (R4/MA9)
    render_js = (RAIZ / "src" / "ui" / "js" / "renderAudio.js").read_text(encoding="utf-8")
    assert "new Blob(" in render_js
    assert not re.search(r"body\s*:\s*new\s+Uint8Array", render_js)
    assert "window.RENDER_AUDIO_PRONTO = true" in render_js
    assert "window.RENDER_AUDIO" in render_js

    # tema_tokenizar.mjs exclui renderAudio.js
    tema_js = (RAIZ / "scripts" / "tema_tokenizar.mjs").read_text(encoding="utf-8")
    assert '"renderAudio.js"' in tema_js

    # settings_registry possui render.audio_cadeia válido
    reg = settings_registry.get_registry_map()
    assert "render.audio_cadeia" in reg
    entry = reg["render.audio_cadeia"]
    assert entry["type"] == "enum"
    assert entry["default"] == "auto"
    assert entry["enum"] == ["auto", "navegador", "ffmpeg"]
    assert settings_registry.validate_value("render.audio_cadeia", "navegador") == (True, "navegador")


def test_montar_cadeias_modos_e_guarda_de_espaco(tmp_path, monkeypatch):
    seq = modelo.normalizar({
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
                "effects": [{"type": "audio_dynamics", "gate_db": -40, "comp_ratio": 3}],
            }
        ],
    })
    escopo = modelo.Escopo()

    # modo="ffmpeg" ou auto com paridade_medida=False não aciona navegador
    r_ff = cadeia_audio.montar_cadeias(seq, escopo, 0.0, 5.0, None, None, tmp_path, modo="ffmpeg")
    assert r_ff.modo_efetivo == "ffmpeg"
    assert r_ff.caminhos == {}

    r_auto = cadeia_audio.montar_cadeias(
        seq, escopo, 0.0, 5.0, None, None, tmp_path, modo="auto", paridade_medida=False
    )
    assert r_auto.modo_efetivo == "ffmpeg"

    # Sem navegador com modo="navegador" -> aviso AUDIO_CADEIA_SEM_NAVEGADOR
    r_sem_nav = cadeia_audio.montar_cadeias(seq, escopo, 0.0, 5.0, None, None, tmp_path, modo="navegador")
    assert [a["codigo"] for a in r_sem_nav.avisos] == ["AUDIO_CADEIA_SEM_NAVEGADOR"]
    assert r_sem_nav.fallbacks == ["c1"]

    # Disco insuficiente -> AUDIO_ESPACO_TEMPORARIO
    fake_usage = shutil._ntuple_diskusage(1000, 999, 1024)
    monkeypatch.setattr(cadeia_audio.shutil, "disk_usage", lambda _p: fake_usage)
    r_esp = cadeia_audio.montar_cadeias(
        seq, escopo, 0.0, 5.0, None, object(), tmp_path, modo="navegador"
    )
    assert [a["codigo"] for a in r_esp.avisos] == ["AUDIO_ESPACO_TEMPORARIO"]
