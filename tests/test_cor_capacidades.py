"""Frente G2a (Estagio 4A): capacidades do ffmpeg (filtros de cor) e aviso.

Fixtures = saida REAL de `ffmpeg -hide_banner -filters/-buildconf/-version`
do jellyfin-ffmpeg 8.1.3 desta maquina (tests/dados/ffmpeg/). A build sem
zscale e simulada removendo as linhas do texto real.
"""
from __future__ import annotations

import shutil
from pathlib import Path

import pytest

from src.media import capacidades

DADOS = Path(__file__).parent / "dados" / "ffmpeg"


def _txt(nome: str) -> str:
    return (DADOS / nome).read_text(encoding="utf-8")


@pytest.fixture(scope="module")
def caps_jellyfin():
    return capacidades.caps_de_texto(_txt("filters_jellyfin_8.1.3.txt"),
                                     _txt("buildconf_jellyfin_8.1.3.txt"),
                                     _txt("version_jellyfin_8.1.3.txt"))


@pytest.fixture(scope="module")
def caps_sem_zscale():
    linhas = [l for l in _txt("filters_jellyfin_8.1.3.txt").splitlines()
              if " zscale " not in l and " tonemapx " not in l]
    return capacidades.caps_de_texto("\n".join(linhas))


def test_parser_le_a_lista_real(caps_jellyfin):
    filtros = caps_jellyfin["filtros"]
    assert len(filtros) > 400
    for nome in ("zscale", "tonemap", "tonemapx", "lut3d", "lut1d", "colorspace",
                 "signalstats", "libplacebo", "scale", "overlay"):
        assert nome in filtros, nome
    # cabecalho/legenda nao vira filtro
    assert "Filters" not in filtros and "Timeline" not in filtros
    assert caps_jellyfin["versao"] == "8.1.3-Jellyfin"
    assert "libzimg" in caps_jellyfin["bibliotecas"]


def test_parser_aceita_formato_antigo_de_tres_flags():
    texto = (" TSC zscale            V->V       Apply resizing, colorspace and bit depth conversion.\n"
             " ..C tonemap           V->V       Conversion to/from different dynamic ranges.\n"
             " ... nullsrc           |->V       Null video source.\n")
    assert capacidades.parse_filtros(texto) == {"zscale", "tonemap", "nullsrc"}


def test_exigir_e_faltantes(caps_jellyfin, caps_sem_zscale):
    capacidades.exigir("zscale", "tonemap", caps=caps_jellyfin)  # nao levanta
    assert capacidades.faltantes("zscale", "tonemap", caps=caps_sem_zscale) == ["zscale"]
    with pytest.raises(capacidades.FiltroAusente) as exc:
        capacidades.exigir("zscale", "tonemap", motivo="converter HDR em SDR", caps=caps_sem_zscale)
    msg = str(exc.value)
    assert "'zscale'" in msg and "converter HDR em SDR" in msg and "libzimg" in msg
    assert exc.value.faltando == ["zscale"]


def test_resumo_da_api(caps_jellyfin, caps_sem_zscale):
    r = capacidades.resumo_cor(caps_jellyfin)
    assert r["hdr_sdr"] is True and r["versao"] == "8.1.3-Jellyfin"
    nomes = {f["nome"]: f["disponivel"] for f in r["filtros"]}
    assert nomes["zscale"] and nomes["lut3d"]
    assert "libzimg" in r["bibliotecas"]
    assert capacidades.resumo_cor(caps_sem_zscale)["hdr_sdr"] is False


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg ausente")
def test_sondagem_real_usa_cache():
    capacidades.limpar_cache()
    a = capacidades.capacidades()
    b = capacidades.capacidades()
    assert a["encontrado"] and "scale" in a["filtros"]
    assert capacidades._sondar.cache_info().hits >= 1
    assert a["filtros"] == b["filtros"]


def test_sem_ffmpeg_nao_levanta(monkeypatch):
    monkeypatch.setattr(capacidades, "_resolver_binario", lambda _b="ffmpeg": None)
    c = capacidades.capacidades()
    assert c["encontrado"] is False and c["filtros"] == frozenset()
    assert capacidades.faltantes("zscale", caps=c) == ["zscale"]
