"""Frente G1a (Estagio 4A): export com matriz e etiqueta Rec.709 em todo preset.

Teste de comando (sem rodar o ffmpeg): a linha montada por `montar_comando`
precisa (1) compor em RGB -- todo `overlay` com `format=gbrp`, nenhum
`format=yuv420p` no meio do grafo -- e (2) converter para YUV uma unica vez no
fim, com `out_color_matrix=bt709`, levando as 4 etiquetas no encoder. O render
real e o PSNR ficam em tests/render_regressao (cenario 06_cor_hd_matriz).
"""
from __future__ import annotations

import re

import pytest

from src.export.video_render import comando, midia
from tests.render_regressao import ajudantes, referencias

CENARIOS = ["01_canonico_cascata", "06_cor_hd_matriz", "07_ajuste_e_pistas", "08_blend_modes"]


def _montar(cenario_id: str, preset: str, tmp_path):
    cen = referencias.carregar_cenario(cenario_id)

    def _mut_ped(p):
        p["preset"] = preset
        if preset != "master_1080":
            ov = dict(p.get("overrides") or {})
            ov.pop("resolution", None)
            p["overrides"] = ov

    seq, pedido = ajudantes.construir_seq_e_pedido(cen, mutar_pedido=_mut_ped)
    pedido.preset = preset
    fontes = ajudantes.resolver_caminhos_fontes(cen)
    rel = midia.resolver_fontes(
        seq, pedido,
        buscar_midia=lambda _t, mid: {"id": int(mid), "filepath": str(fontes[str(mid)]),
                                      "proxy_path": str(fontes[str(mid)]), "duration": 60.0},
        checar_drive=lambda _l: True,
    )
    return comando.montar_comando(seq, pedido, tmp_path / "x.mp4", rel_midia=rel,
                                  destino_validado=True)


@pytest.mark.parametrize("preset", sorted(comando.PRESETS))
@pytest.mark.parametrize("cenario_id", CENARIOS)
def test_saida_converte_uma_vez_para_bt709_e_etiqueta(cenario_id, preset, tmp_path):
    res = _montar(cenario_id, preset, tmp_path)
    cmd = res["cmd"]
    grafo = cmd[cmd.index("-filter_complex") + 1]

    # (1) composicao em RGB: nenhum overlay sem format=gbrp
    overlays = re.findall(r"overlay=[^;\[]*", grafo)
    assert overlays, "cenario sem overlay nao exercita a composicao"
    sem_rgb = [o for o in overlays if "format=gbrp" not in o]
    assert not sem_rgb, f"overlay compondo em YUV: {sem_rgb}"

    # (2) uma unica conversao para YUV, no fim, com a matriz declarada
    assert grafo.count("format=yuv420p") == 1
    final = [d for d in grafo.split(";") if d.rstrip().endswith("_final]")]
    assert len(final) == 1
    assert (comando.SUFIXO_SAIDA_BT709 + "[") in final[0]

    # (3) as 4 etiquetas depois do -c:v
    cauda = cmd[cmd.index("-c:v"):]
    for flag, valor in zip(comando.ETIQUETAS_SAIDA_BT709[::2], comando.ETIQUETAS_SAIDA_BT709[1::2]):
        assert cauda[cauda.index(flag) + 1] == valor


@pytest.mark.parametrize("meta,esperado", [
    ({"width": 1920, "height": 1080}, True),                         # MTS sem tag
    ({"width": 1280, "height": 720, "color_space": "unknown"}, True),
    ({"width": 1440, "height": 1080, "color_space": ""}, True),
    ({"width": 1920, "height": 1080, "color_space": "bt709"}, False),  # tag manda
    ({"width": 1920, "height": 1080, "color_space": "smpte170m"}, False),
    ({"width": 720, "height": 576}, False),                           # SD: 601
    ({"width": 720, "height": 480}, False),
    ({}, False),                                                      # nao sondou: nao inventa
])
def test_regra_da_matriz_de_entrada(meta, esperado):
    from src.color import matriz_entrada
    assert matriz_entrada.assumir_bt709(meta) is esperado


@pytest.mark.parametrize("video_id,assume", [(1, False), (2, True)],
                         ids=["fonte_com_tag", "fonte_sem_tag"])
def test_fonte_hd_sem_tag_passa_por_setparams_antes_do_grafo(video_id, assume, tmp_path):
    cen = referencias.carregar_cenario("06_cor_hd_matriz")
    seq, pedido = ajudantes.construir_seq_e_pedido(
        cen, mutar_sequencia=lambda s: s["clips"][0].__setitem__("video_id", video_id))
    fontes = ajudantes.resolver_caminhos_fontes(cen)
    rel = midia.resolver_fontes(
        seq, pedido,
        buscar_midia=lambda _t, mid: {"id": int(mid), "filepath": str(fontes[str(mid)]),
                                      "proxy_path": str(fontes[str(mid)]), "duration": 60.0},
        checar_drive=lambda _l: True,
    )
    res = comando.montar_comando(seq, pedido, tmp_path / "x.mp4", rel_midia=rel,
                                 destino_validado=True)
    grafo = res["cmd"][res["cmd"].index("-filter_complex") + 1]
    from src.color import matriz_entrada
    carimbo = f"[0:v]{matriz_entrada.FILTRO_ASSUMIR_BT709}[cin0]"
    if assume:
        assert grafo.startswith(carimbo)
        assert grafo.count("[0:v]") == 1          # so o carimbo le a entrada crua
        assert "[cin0]" in grafo.split(";", 1)[1]
        assert any("sem etiqueta de cor lida como Rec.709" in a for a in res["avisos"])
    else:
        assert "in_color_matrix=bt709" not in grafo
        assert not any("sem etiqueta de cor" in a for a in res["avisos"])


def test_etiqueta_descreve_os_dados():
    """A etiqueta e a matriz da conversao final sao a MESMA (bt709/tv)."""
    assert "out_color_matrix=bt709" in comando.SUFIXO_SAIDA_BT709
    assert "out_range=tv" in comando.SUFIXO_SAIDA_BT709
    tags = dict(zip(comando.ETIQUETAS_SAIDA_BT709[::2], comando.ETIQUETAS_SAIDA_BT709[1::2]))
    assert tags == {"-colorspace": "bt709", "-color_primaries": "bt709",
                    "-color_trc": "bt709", "-color_range": "tv"}
