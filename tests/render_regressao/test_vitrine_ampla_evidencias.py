"""Testes da Vitrine Ampla Integrada (cenário 19) e do gerador de evidências pré-commit (`2A-evid`)."""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import pytest

from scripts.gerar_evidencia_entrega import gerar_evidencia

from . import ajudantes, metricas, referencias

pytestmark = [pytest.mark.needs_ffmpeg, pytest.mark.render_golden]


def _sem_texto(seq_d: dict) -> None:
    seq_d["clips"] = [c for c in seq_d["clips"] if c.get("type") != "text"]
    seq_d["tracks"] = [t for t in seq_d["tracks"] if t.get("kind") != "text"]


def _rms_intervalo_db(samples: np.ndarray, ini_s: float, fim_s: float, *, sr: int = 48000) -> float:
    i0 = max(0, int(round(ini_s * sr)))
    i1 = min(len(samples), int(round(fim_s * sr)))
    seg = np.asarray(samples[i0:i1], dtype=np.float64)
    if seg.size == 0:
        return -120.0
    rms = math.sqrt(float(np.mean(seg * seg)))
    return 20.0 * math.log10(max(rms, 1e-12))


def test_19_vitrine_ampla_intermediario_multipista_audio_e_bypass(tmp_path: Path) -> None:
    """Vitrine integrada: 144 quadros, dip-to-black em q108, áudio J/L-cut sob limiter e bypass P5."""
    cenario = referencias.carregar_cenario("19_vitrine_ampla_integrada")

    res = ajudantes.renderizar_cenario(
        cenario,
        tmp_path / "vitrine",
        modo="intermediario",
        mutar_sequencia=_sem_texto,
        com_titulos=False,
    )
    quadros = ajudantes.extrair_quadros(res["caminho"])
    assert quadros.shape == (144, 360, 640, 3)

    # Quadros fora do dip-to-black têm conteúdo visual não vazio
    for idx in (6, 30, 60, 78, 132):
        assert float(np.std(quadros[idx])) > 1.0, f"Quadro {idx} inesperado sem contraste"

    # q108 (t=4.5s) está no centro da transição video_dip_black entre v1_b e v1_c
    luma_q108 = float(np.mean(metricas.luma_bt709(quadros[108])))
    assert luma_q108 < 25.0, f"Esperado dip-to-black em q108, luma média={luma_q108:.2f}"

    # Validação de áudio: 48 kHz estéreo, alimiter ativo e energia no J-cut e L-cut
    sonda = ajudantes.sondar_video(res["caminho"])
    assert sonda["tem_audio"] is True
    assert sonda["sample_rate"] == 48000
    assert sonda["channels"] == 2

    samples = ajudantes.extrair_audio(res["caminho"], sr=48000, canais=2)
    assert len(samples) > 48000 * 5
    pico = metricas.pico_dbfs(samples)
    assert pico <= -0.1, f"Limiter ultrapassado: pico={pico:.3f} dBFS"

    rms_jcut = _rms_intervalo_db(samples, 0.35, 1.0)
    rms_lcut = _rms_intervalo_db(samples, 4.5, 5.8)
    assert rms_jcut > -45.0, f"Sem energia esperada no J-cut: {rms_jcut:.2f} dBFS"
    assert rms_lcut > -45.0, f"Sem energia esperada no L-cut: {rms_lcut:.2f} dBFS"

    # Regra P5 (bypass): adj_v3 disabled=true == sequência sem adj_v3
    def _desabilitar_adj(seq_d: dict) -> None:
        _sem_texto(seq_d)
        for cl in seq_d["clips"]:
            if cl.get("id") == "adj_v3":
                cl["disabled"] = True

    def _remover_adj(seq_d: dict) -> None:
        _sem_texto(seq_d)
        seq_d["clips"] = [c for c in seq_d["clips"] if c.get("id") != "adj_v3"]
        seq_d["tracks"] = [t for t in seq_d["tracks"] if t.get("id") != "V3"]

    res_dis = ajudantes.renderizar_cenario(
        cenario,
        tmp_path / "bypass_dis",
        modo="intermediario",
        mutar_sequencia=_desabilitar_adj,
        com_titulos=False,
        nome_saida="bypass_dis.mkv",
    )
    res_sem = ajudantes.renderizar_cenario(
        cenario,
        tmp_path / "bypass_sem",
        modo="intermediario",
        mutar_sequencia=_remover_adj,
        com_titulos=False,
        nome_saida="bypass_sem.mkv",
    )
    q_dis = ajudantes.extrair_quadros(res_dis["caminho"])
    q_sem = ajudantes.extrair_quadros(res_sem["caminho"])
    assert metricas.max_abs(q_dis, q_sem) == 0


@pytest.mark.needs_browser
def test_19_vitrine_ampla_titulo_html_d1(tmp_path: Path) -> None:
    """Título HTML via `src.navegador` (D1): atua em q30 (1.25s) e preserva q6 (0.25s) intacto."""
    cenario = referencias.carregar_cenario("19_vitrine_ampla_integrada")

    res_com = ajudantes.renderizar_cenario(
        cenario,
        tmp_path / "com_titulo",
        modo="intermediario",
        com_titulos=True,
        nome_saida="com_titulo.mkv",
    )
    res_sem = ajudantes.renderizar_cenario(
        cenario,
        tmp_path / "sem_titulo",
        modo="intermediario",
        mutar_sequencia=_sem_texto,
        com_titulos=False,
        nome_saida="sem_titulo.mkv",
    )
    q_com = ajudantes.extrair_quadros(res_com["caminho"], indices=[6, 30])
    q_sem = ajudantes.extrair_quadros(res_sem["caminho"], indices=[6, 30])

    assert metricas.max_abs(q_com[0], q_sem[0]) == 0
    assert metricas.max_abs(q_com[1], q_sem[1]) > 20


def test_gerar_evidencia_entrega_fluxo_completo(tmp_path: Path) -> None:
    """Fluxo completo de `gerar_evidencia` gera MP4, receipt, PNGs, waveform e relatório válido."""
    pasta_evid = tmp_path / "evid"
    res = gerar_evidencia(
        cenario_id="19_vitrine_ampla_integrada",
        pasta_saida=pasta_evid,
        incluir_titulo=False,
    )
    assert res["ok"] is True

    mp4 = pasta_evid / "19_vitrine_ampla_integrada.mp4"
    recibo_p = pasta_evid / "19_vitrine_ampla_integrada.mp4.receipt.json"
    folha = pasta_evid / "vitrine_tira_quadros.png"
    wave = pasta_evid / "audio_waveform.png"
    evid_json = pasta_evid / "evidencia.json"
    relatorio_md = pasta_evid / "relatorio_evidencias.md"

    assert mp4.is_file() and mp4.stat().st_size > 0
    assert recibo_p.is_file()
    assert folha.is_file()
    assert wave.is_file()
    assert evid_json.is_file()
    assert relatorio_md.is_file()

    for idx in (6, 30, 60, 78, 108, 132):
        assert (pasta_evid / f"quadro_{idx:04d}.png").is_file()

    recibo_dados = json.loads(recibo_p.read_text(encoding="utf-8"))
    seq_sha = recibo_dados["timeline"]["sequence_sha256"]
    assert len(seq_sha) == 64

    texto_md = relatorio_md.read_text(encoding="utf-8")
    assert "file:///" in texto_md
    assert "144" in texto_md
    assert "LUFS" in texto_md
    assert "True Peak" in texto_md
    assert seq_sha in texto_md


def test_orcamento_disco_midia_e_referencias() -> None:
    """Conjunto versionado em `midia/` + `referencias/` respeita <= 1.5 MB e <= 100 KB por arquivo."""
    limite_total = int(1.5 * 1024 * 1024)
    limite_arquivo = 100 * 1024
    total = 0
    for pasta in (referencias.PASTA_RAIZ / "midia", referencias.PASTA_REFERENCIAS):
        if not pasta.is_dir():
            continue
        for arq in pasta.rglob("*"):
            if not arq.is_file():
                continue
            tam = arq.stat().st_size
            assert tam <= limite_arquivo, f"Arquivo acima de 100 KB ({tam} bytes): {arq}"
            total += tam
    assert total <= limite_total, f"Orçamento total excedido: {total} > {limite_total} bytes"
