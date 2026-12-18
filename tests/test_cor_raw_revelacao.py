"""Estágio 4A (CR2, PLANO_COR_OCIO §0.3/§1.2): revelação RAW única, sem auto-brilho.

Sem CR2 no repositório (licença/tamanho): os testes com arquivo real rodam
quando houver amostras em `CAPIAU_AMOSTRAS_CR2` (pasta) ou em
`evidencias/amostras/cr2/`; senão são pulados e o resto (contrato) roda.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import numpy as np
import pytest

from src.export.video_render import midia
from src.media import image_processing as img
from src.services.settings_registry import get_registry_map

RAIZ = Path(__file__).resolve().parents[1]


def _amostras():
    pasta = Path(os.environ.get("CAPIAU_AMOSTRAS_CR2") or (RAIZ / "evidencias" / "amostras" / "cr2"))
    return sorted(pasta.glob("*.[cC][rR]2")) if pasta.is_dir() else []


def test_configuracao_existe_e_padrao_e_exposicao_real():
    reg = get_registry_map()["color.raw_auto_bright"]
    assert reg["default"] is False and reg["type"] == "bool" and reg["category"] == "color"
    assert img.parametros_raw(False)["no_auto_bright"] is True
    assert img.parametros_raw(True)["no_auto_bright"] is False


def test_cache_de_resolucao_total_muda_com_os_parametros():
    a = img.caminho_raw_revelado(5, img.parametros_raw(False))
    b = img.caminho_raw_revelado(5, img.parametros_raw(True))
    assert a != b and a.name.startswith("full_photo_5_") and a.suffix == ".jpg"
    assert json.loads(json.dumps(img.parametros_raw(False))) == img.parametros_raw(False)


def test_master_troca_cr2_pelo_jpeg_revelado(monkeypatch, tmp_path):
    revelado = tmp_path / "full_photo_9_abc.jpg"
    revelado.write_bytes(b"x")
    monkeypatch.setattr(img, "raw_revelado_em_cache", lambda pid, caminho, params=None: revelado)
    f = midia.FonteClipe("c", "foto", tmp_path / "IMG_0001.CR2", "original", midia.ST_OK, "Master sai do ORIGINAL.")
    rel = midia.RelatorioMidia()
    out = midia._revelar_foto_raw(f, 9, rel)
    assert out.caminho == revelado and not rel.recusas and "rawpy" in out.motivo
    # JPEG comum e proxy ficam como estão
    j = midia.FonteClipe("c", "foto", tmp_path / "a.jpg", "original", midia.ST_OK, "")
    assert midia._revelar_foto_raw(j, 9, rel).caminho == tmp_path / "a.jpg"
    p = midia.FonteClipe("c", "foto", tmp_path / "proxy_photo_9.webp", "proxy", midia.ST_OK, "")
    assert midia._revelar_foto_raw(p, 9, rel).caminho.name == "proxy_photo_9.webp"


def test_revelacao_falha_recusa_o_master(monkeypatch, tmp_path):
    monkeypatch.setattr(img, "raw_revelado_em_cache", lambda *a, **k: None)
    f = midia.FonteClipe("c", "foto", tmp_path / "IMG_0001.CR2", "original", midia.ST_OK, "")
    rel = midia.RelatorioMidia()
    midia._revelar_foto_raw(f, 9, rel)
    assert rel.recusado and "RAW" in rel.recusas[0]


@pytest.mark.skipif(not _amostras(), reason="sem amostras CR2 locais")
@pytest.mark.parametrize("cr2", _amostras(), ids=lambda p: p.name)
def test_sem_auto_brilho_e_a_exposicao_real(cr2, tmp_path):
    """Com auto-brilho a média sobe (esticão por foto); sem, fica a exposição do sensor.
    Proxy e resolução total usam os mesmos parâmetros (média do proxy ~ média do JPEG grande)."""
    real = img.revelar_raw(cr2, img.parametros_raw(False)).astype(np.float64)
    auto = img.revelar_raw(cr2, img.parametros_raw(True)).astype(np.float64)
    assert auto.mean() >= real.mean() - 0.5

    proxy = tmp_path / "p.webp"
    ok, usados = img.generate_photo_proxy_com_parametros(cr2, proxy, params=img.parametros_raw(False))
    assert ok and usados["no_auto_bright"] is True
    from PIL import Image
    media_proxy = np.asarray(Image.open(proxy).convert("RGB"), np.float64).mean()
    assert abs(media_proxy - real.mean()) < 3.0
