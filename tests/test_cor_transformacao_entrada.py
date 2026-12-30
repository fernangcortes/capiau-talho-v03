"""Frente G2b/G2c (Estagio 4A): transformacao tecnica de entrada por midia.

Contrato: uma funcao so (`transformacao.filtro_entrada`) alimenta o proxy e o
master; o hash assado no proxy impede converter duas vezes; proxy assado com
outra especificacao faz o rascunho usar o original (ou avisar); filtro ausente
recusa o master e avisa o rascunho; timeline sem HDR sai com o grafo identico.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from src.color import transformacao as tr
from src.export.video_render import comando, midia
from src.media import capacidades
from tests.render_regressao import ajudantes, referencias

DADOS = Path(__file__).parent / "dados" / "ffmpeg"

HLG = {"id": 553, "color_transfer": "arib-std-b67", "color_primaries": "bt2020",
       "color_space": "bt2020nc", "color_range": "tv", "color_profile": "hlg"}
SDR = {"id": 7, "color_transfer": "bt709", "color_profile": "rec709"}


def _caps(sem: tuple = ()):
    txt = (DADOS / "filters_jellyfin_8.1.3.txt").read_text(encoding="utf-8")
    linhas = [l for l in txt.splitlines() if not any(f" {n} " in l for n in sem)]
    return capacidades.caps_de_texto("\n".join(linhas))


# ---------------------------------------------------------------------------
# Especificacao, hash e filtro
# ---------------------------------------------------------------------------

def test_automatico_so_em_hdr():
    spec, aviso = tr.especificacao(HLG)
    assert spec == {"tipo": "hdr_sdr", "transfer": "hlg", "range": "tv", "tonemap": "mobius"}
    assert aviso is None
    assert tr.especificacao(SDR) == (None, None)
    assert tr.especificacao({**SDR, "color_transfer": "smpte2084", "color_profile": None})[0]["transfer"] == "pq"
    assert tr.especificacao(None) == (None, None)


@pytest.mark.parametrize("pedido,tem_spec,tem_aviso", [
    ({"tipo": "nenhum"}, False, False),
    ({"tipo": "hdr_sdr", "tonemap": "hable"}, True, False),
    ({"tipo": "lut", "lut_id": "abc"}, False, True),
    ({"tipo": "xyz"}, False, True),
    ("{nao e json", False, True),
])
def test_pedido_explicito(pedido, tem_spec, tem_aviso):
    valor = pedido if isinstance(pedido, str) else json.dumps(pedido)
    spec, aviso = tr.especificacao({**HLG, "input_transform": valor})
    assert (spec is not None) == tem_spec
    assert (aviso is not None) == tem_aviso


def test_hdr_sdr_pedido_em_midia_sdr_avisa():
    spec, aviso = tr.especificacao({**SDR, "input_transform": json.dumps({"tipo": "hdr_sdr"})})
    assert spec is None and "HLG" in aviso


def test_hash_estavel_e_sensivel():
    a, _ = tr.especificacao(HLG)
    b, _ = tr.especificacao({**HLG, "input_transform": json.dumps({"tipo": "hdr_sdr", "tonemap": "hable"})})
    assert tr.hash_spec(a) == tr.hash_spec(dict(reversed(list(a.items()))))
    assert len(tr.hash_spec(a)) == 16
    assert tr.hash_spec(a) != tr.hash_spec(b)
    assert tr.hash_spec(None) is None


def test_filtro_proxy_e_master_mesma_cadeia():
    spec, _ = tr.especificacao(HLG)
    prox = tr.filtro_entrada(spec, "proxy")
    mast = tr.filtro_entrada(spec, "master")
    comum = prox.rsplit(",format=", 1)[0]
    assert mast.startswith(comum + ",format=gbrp")
    assert prox.endswith("format=yuv420p," + tr.SETPARAMS_BT709)
    assert "tin=arib-std-b67:pin=bt2020:min=bt2020nc:rin=limited" in prox
    assert "tonemap=tonemap=mobius:param=0.5:desat=0:peak=4.9261" in prox
    assert tr.filtros_necessarios(spec) == ("zscale", "tonemap")
    assert tr.filtro_entrada(None) == ""


@pytest.mark.parametrize("assado,estado,filtro_proxy", [
    (None, "cru", True),           # proxy antigo, sem nada: aplica por cima
    ("SPEC", "em_dia", False),     # ja assado: nunca converte duas vezes
    ("0123456789abcdef", "desatualizado", False),
])
def test_estado_do_proxy(assado, estado, filtro_proxy):
    spec, _ = tr.especificacao(HLG)
    linha = {**HLG, "proxy_transform_hash": tr.hash_spec(spec) if assado == "SPEC" else assado}
    assert tr.estado_proxy(linha)["estado"] == estado
    filtro, aviso = tr.aplicar_no_grafo("proxy", linha)
    assert bool(filtro) == filtro_proxy
    assert (aviso == "PROXY_DESATUALIZADO") == (estado == "desatualizado")
    # original SEMPRE aplica a especificacao desejada
    assert tr.aplicar_no_grafo("original", linha)[0] == tr.filtro_entrada(spec, "master")


def test_transformacao_desligada_com_proxy_assado_e_desatualizado():
    linha = {**HLG, "input_transform": json.dumps({"tipo": "nenhum"}),
             "proxy_transform_hash": "0123456789abcdef"}
    assert tr.estado_proxy(linha)["estado"] == "desatualizado"


# ---------------------------------------------------------------------------
# Decisao de fonte (midia.py) e grafo (comando.py)
# ---------------------------------------------------------------------------

def _fonte(classe: str, caminho: str = "C:/proxies/proxy_vid_553.mp4"):
    return midia.FonteClipe("c1", "video", Path(caminho), classe, midia.ST_OK, "teste")


def test_rascunho_troca_proxy_desatualizado_pelo_original(tmp_path):
    original = tmp_path / "IMG_2367.MOV"
    linha = {**HLG, "proxy_transform_hash": "0123456789abcdef"}
    f = midia._decidir_cor_entrada(_fonte("proxy"), linha, original, True, master=False)
    assert f.classe == "original" and f.caminho == original
    assert "PROXY_DESATUALIZADO" in f.motivo and "PROXY_DESATUALIZADO" in f.aviso_cor
    assert f.filtro_entrada == tr.filtro_entrada(tr.especificacao(HLG)[0], "master")
    # sem original: fica no proxy, sem filtro, e avisa
    g = midia._decidir_cor_entrada(_fonte("proxy"), linha, original, False, master=False)
    assert g.classe == "proxy" and g.filtro_entrada == "" and "PROXY_DESATUALIZADO" in g.aviso_cor


def test_proxy_em_dia_nao_converte_duas_vezes():
    spec, _ = tr.especificacao(HLG)
    linha = {**HLG, "proxy_transform_hash": tr.hash_spec(spec)}
    f = midia._decidir_cor_entrada(_fonte("proxy"), linha, None, None, master=False)
    assert f.filtro_entrada == "" and f.filtros_exigidos == () and f.aviso_cor is None


def _montar_hlg(tmp_path, kind: str, caps):
    cen = referencias.carregar_cenario("01_canonico_cascata")
    seq, pedido = ajudantes.construir_seq_e_pedido(cen)
    pedido.kind = kind
    fontes = ajudantes.resolver_caminhos_fontes(cen)
    ids = sorted(fontes)
    hdr_id = ids[0]

    def buscar(_t, mid):
        base = {"id": int(mid), "filepath": str(fontes[str(mid)]), "duration": 60.0}
        return {**base, **{k: v for k, v in HLG.items() if k != "id"}} if str(mid) == hdr_id else base

    rel = midia.resolver_fontes(seq, pedido, buscar_midia=buscar,
                                checar_drive=lambda _l: True, capacidades_ffmpeg=caps)
    return rel, fontes[hdr_id], seq, pedido


def test_master_hlg_poe_a_cadeia_na_entrada(tmp_path):
    rel, caminho_hdr, seq, pedido = _montar_hlg(tmp_path, "master", _caps())
    assert not rel.recusado
    res = comando.montar_comando(seq, pedido, tmp_path / "x.mp4", rel_midia=rel, destino_validado=True)
    cmd = res["cmd"]
    grafo = cmd[cmd.index("-filter_complex") + 1]
    spec, _ = tr.especificacao(HLG)
    entradas = [i for i, a in enumerate(cmd) if a == "-i"]
    idx_hdr = [n for n, i in enumerate(entradas) if Path(cmd[i + 1]) == Path(caminho_hdr)]
    assert idx_hdr, "entrada HDR nao encontrada no comando"
    for n in idx_hdr:
        assert f"[{n}:v]{tr.filtro_entrada(spec, 'master')}[cin{n}]" in grafo
        assert not re.search(rf"\[{n}:v\](?!{re.escape(tr.filtro_entrada(spec, 'master')[:10])})", grafo)
    assert any("HDR convertido para SDR" in a for a in res["avisos"])


def test_master_sem_zscale_recusa_e_rascunho_avisa(tmp_path):
    caps = _caps(sem=("zscale",))
    rel, *_ = _montar_hlg(tmp_path, "master", caps)
    assert rel.recusado and any("FILTRO_AUSENTE" in r and "'zscale'" in r for r in rel.recusas)
    rel_d, caminho_hdr, seq, pedido = _montar_hlg(tmp_path, "draft", caps)
    assert not any("FILTRO_AUSENTE" in r for r in rel_d.recusas)
    assert any("FILTRO_AUSENTE" in a for a in rel_d.avisos_cor)
    assert all(f.filtro_entrada == "" for f in rel_d.fontes.values())


def test_timeline_sem_hdr_sai_com_grafo_identico(tmp_path):
    """Snapshot: sem midia HDR, o comando e o mesmo com e sem o G2 ligado."""
    cen = referencias.carregar_cenario("01_canonico_cascata")
    seq, pedido = ajudantes.construir_seq_e_pedido(cen)
    fontes = ajudantes.resolver_caminhos_fontes(cen)
    buscar = lambda _t, mid: {"id": int(mid), "filepath": str(fontes[str(mid)]), "duration": 60.0}
    rel = midia.resolver_fontes(seq, pedido, buscar_midia=buscar, checar_drive=lambda _l: True,
                                capacidades_ffmpeg=_caps())
    assert all(f.filtro_entrada == "" for f in rel.fontes.values()) and rel.avisos_cor == []
    com = comando.montar_comando(seq, pedido, tmp_path / "x.mp4", rel_midia=rel, destino_validado=True)
    # mesma resolucao sem os campos novos (rel "antigo"): limpa e remonta
    for f in rel.fontes.values():
        f.filtro_entrada, f.filtros_exigidos, f.aviso_cor = "", (), None
    del rel.avisos_cor
    sem = comando.montar_comando(seq, pedido, tmp_path / "x.mp4", rel_midia=rel, destino_validado=True)
    assert com["cmd"] == sem["cmd"]


def test_hdr_desligado_pelo_usuario_avisa(tmp_path):
    linha = {**HLG, "input_transform": json.dumps({"tipo": "nenhum"})}
    f = midia._decidir_cor_entrada(_fonte("original", str(tmp_path / "IMG.MOV")), linha,
                                   tmp_path / "IMG.MOV", True, master=True)
    assert f.filtro_entrada == "" and "HDR_SEM_CONVERSAO" in f.aviso_cor
    # midia SDR nunca recebe esse aviso
    g = midia._decidir_cor_entrada(_fonte("original"), {**SDR}, None, True, master=True)
    assert g.aviso_cor is None


def test_list_videos_preserva_proxy_path_sdr_e_expoe_cor_estado(monkeypatch):
    from src.api.routes import media as media_routes
    from src.db.repositories.media import MediaRepository
    from src.db.repositories.narrative import NarrativeRepository
    from src.services.s3_service import S3Service

    spec_hlg, _ = tr.especificacao(HLG)
    hash_hlg = tr.hash_spec(spec_hlg)
    videos_fake = [
        {"id": 1, "title": "SDR local", "color_transfer": "bt709", "color_profile": "rec709"},
        {"id": 2, "title": "HDR local", "color_transfer": "arib-std-b67", "proxy_transform_hash": hash_hlg},
        {"id": 3, "title": "HDR sem proxy", "color_transfer": "arib-std-b67"},
    ]
    monkeypatch.setattr(MediaRepository, "list_videos", lambda _conn, _pid: [dict(v) for v in videos_fake])
    monkeypatch.setattr(NarrativeRepository, "get_overlapping_utterances_by_project", lambda _conn, _pid: {})
    monkeypatch.setattr(media_routes, "_scan_dir_names", lambda _d: {"proxy_vid_1.mp4", "proxy_vid_2.mp4"})

    class _S3Off:
        enabled = False

    monkeypatch.setattr(S3Service, "get_instance", lambda: _S3Off())
    res = media_routes.list_videos(project_id=2, conn=None)

    assert res[0]["proxy_path"] == "/proxies/proxy_vid_1.mp4"
    assert "cor_estado_proxy" not in res[0]
    assert res[1]["proxy_path"] == f"/proxies/proxy_vid_2.mp4?v={hash_hlg[:8]}"
    assert res[1]["cor_estado_proxy"] == "em_dia"
    assert res[2]["proxy_path"] is None
    assert res[2]["cor_estado_proxy"] == "cru"
