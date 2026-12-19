"""Regressão das correções da revisão do 4B (itens 1 e 5 do REVISAO_4B_CLAUDE_2026-12-18).

1. Exportar OTIO/XML com legenda não pode dar 500 (import de função inexistente).
5. ASS e VTT por palavra usam o texto EDITADO do karaokê, não `legenda.palavras[].t`.
"""
import re

import pytest

from src.api.routes import narrative
from src.export import subtitles_export as se


def _seq_karaoke(texto):
    return {
        "fps": 24,
        "clips": [
            {
                "id": "k1", "type": "text", "timeline_start": 0.0, "in": 0.0, "out": 3.0,
                "text": texto,
                "legenda": {
                    "v": 1, "modo": "dinamica", "tipo": "fala", "editada": True,
                    "palavras": [
                        {"t": "eu", "i": 0.0, "f": 1.0},
                        {"t": "sou", "i": 1.0, "f": 2.0},
                        {"t": "virginia", "i": 2.0, "f": 3.0},
                    ],
                },
            }
        ],
    }


# ---------------------------------------------------------------- item 1
@pytest.mark.parametrize("fmt", ["otio", "xml"])
@pytest.mark.parametrize("srt_cfg", [True, False, None])
def test_export_otio_xml_com_legenda_nao_da_500(tmp_path, monkeypatch, fmt, srt_cfg):
    arquivo = tmp_path / f"tl_7.{fmt}"
    arquivo.write_text("<x/>", encoding="utf-8")
    monkeypatch.setattr(narrative, "export_timeline_file", lambda *a, **k: arquivo)
    monkeypatch.setattr(narrative, "_carregar_sequencia_para_relatorio",
                        lambda tid: _seq_karaoke("eu sou Virshna"))

    from src.services import settings_service

    class _Cfg(dict):
        pass

    monkeypatch.setattr(settings_service.SettingsService, "get_settings",
                        staticmethod(lambda project_id=None: _Cfg({"legendas.srt_ao_lado": srt_cfg})))

    resp = narrative.export_timeline(7, fmt)
    assert resp.status_code == 200
    srt = tmp_path / "tl_7_legendas.srt"
    if srt_cfg is False:
        assert not srt.exists()
        assert "X-Capiau-Legendas-Srt" not in resp.headers
    else:  # True ou ausente (padrão do registro é True)
        assert srt.exists() and "Virshna" in srt.read_text(encoding="utf-8")
        assert resp.headers["X-Capiau-Legendas-Srt"] == srt.name


# ---------------------------------------------------------------- item 5
def test_palavras_efetivas_mesma_contagem_troca_texto_mantem_tempos():
    clip = _seq_karaoke("eu sou Virshna")["clips"][0]
    pal = se.palavras_karaoke_efetivas(clip)
    assert [p["t"] for p in pal] == ["eu", "sou", "Virshna"]
    assert [p["i"] for p in pal] == [0.0, 1.0, 2.0]


def test_palavras_efetivas_contagem_diferente_redistribui_na_mesma_janela():
    clip = _seq_karaoke("eu sou a Virshna")["clips"][0]
    pal = se.palavras_karaoke_efetivas(clip)
    assert [p["t"] for p in pal] == ["eu", "sou", "a", "Virshna"]
    assert pal[0]["i"] == pytest.approx(0.0)
    assert pal[-1]["f"] == pytest.approx(3.0)
    assert all(b["i"] > a["i"] for a, b in zip(pal, pal[1:]))


def test_ass_karaoke_usa_texto_editado_e_soma_k():
    ass = se.generate_ass(_seq_karaoke("eu sou a Virshna"), somente_legendas=True)
    assert "virginia" not in ass
    palavras = re.findall(r"\{\\k\d+\}(\S+)", ass)
    assert palavras == ["eu", "sou", "a", "Virshna"]
    ks = [int(m) for m in re.findall(r"\{\\k(\d+)\}", ass)]
    assert abs(sum(ks) - 300) <= 1


def test_vtt_por_palavra_usa_texto_editado():
    vtt = se.generate_vtt(_seq_karaoke("eu sou a Virshna"), por_palavra=True)
    assert "virginia" not in vtt
    assert "Virshna" in vtt
    assert vtt.count("<00:00:") == 3  # 4 palavras -> 3 marcas de tempo
