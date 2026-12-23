"""Leitor do .kdenlive: cada item do formato num projeto pequeno, montado aqui."""
import json
import sqlite3

import pytest

from src.export.kdenlive_import import parse_kdenlive_text
from src.export.otio_import import analisar_timeline_file, read_timeline_file_to_ir

UUID, OUTRA = "{11111111-0000-0000-0000-000000000001}", "{11111111-0000-0000-0000-000000000002}"


def _p(**props):
    return "".join(f'<property name="{k.replace("__", ":").replace("_dot_", ".")}">{v}</property>' for k, v in props.items())


def _esc(texto):
    return texto.replace("&", "&amp;").replace("<", "&lt;").replace('"', "&quot;")


def midia(ident, caminho, tam=1000, som=False, **props):
    base = {"length": tam, "mlt_service": "avformat-novalidate", "resource": caminho, "audio_index": 1, "video_index": 0,
            "set_dot_test_audio": 0 if som else 1, "set_dot_test_image": 1 if som else 0, **props}
    return f'<chain id="{ident}" out="{int(tam) - 1}">{_p(**base)}</chain>'


def entrada(prod, ini, fim, dentro=""):
    return f'<entry producer="{prod}" in="{ini}" out="{fim}">{dentro}</entry>'


def vazio(n):
    return f'<blank length="{n}"/>'


def filtro(ident, servico="volume", ini=None, fim=None, **props):
    tempo = (f' in="{ini}"' if ini is not None else "") + (f' out="{fim}"' if fim is not None else "")
    return f"<filter{tempo}>{_p(kdenlive_id=ident, mlt_service=servico, **props)}</filter>"


def mescla(ini, fim, corte, ident="luma", **props):
    return f'<transition in="{ini}" out="{fim}">{_p(a_track=0, b_track=1, mlt_service=ident, kdenlive_id=ident, kdenlive__mixcut=corte, **props)}</transition>'


def pista(ident, a="", b="", som=False, hide=None, extra="", **props):
    hide = hide or ("video" if som else "audio")
    marca = _p(kdenlive__audio_track=1) if som else ""
    return (f'<playlist id="{ident}a">{marca}{a}</playlist><playlist id="{ident}b">{marca}{b}</playlist>'
            f'<tractor id="{ident}">{marca}{_p(**props)}<track hide="{hide}" producer="{ident}a"/>'
            f'<track hide="{hide}" producer="{ident}b"/>{extra}</tractor>')


def sequencia(pistas, uuid=UUID, nome="Sequence 1", extra="", **props):
    trilhas = "".join(f'<track producer="{p}"/>' for p in pistas)
    return (f'<tractor id="{uuid}">{_p(kdenlive__uuid=uuid, kdenlive__clipname=nome, **props)}'
            f'<track producer="preto"/>{trilhas}{extra}</tractor>')


def projeto(corpo, ativa=UUID, caixa="", biblioteca="", fps=(25, 1), root="C:/filme", tamanho=(1920, 1080)):
    doc = _p(**{"kdenlive:docproperties.activetimeline": ativa}) if ativa else ""
    return (f'<?xml version="1.0" encoding="utf-8"?><mlt LC_NUMERIC="C" producer="main_bin" root="{root}">'
            f'<profile frame_rate_num="{fps[0]}" frame_rate_den="{fps[1]}" width="{tamanho[0]}" height="{tamanho[1]}"/>'
            f'<producer id="preto" out="9999">{_p(length=10000, mlt_service="color", resource="black")}</producer>'
            f'{corpo}<playlist id="main_bin">{doc}{caixa}{biblioteca}</playlist></mlt>')


def simples(a, b="", som=False, midias=None, extra="", **kw):
    midias = midias if midias is not None else midia("m", "C:/v/a.mp4", som=som) + midia("n", "C:/v/b.mp4", som=som)
    return parse_kdenlive_text(projeto(midias + pista("t", a, b, som=som, extra=extra) + sequencia(["t"]), **kw))


def um(ir):
    assert len(ir["clips"]) == 1
    return ir["clips"][0]


def fim_na_timeline(c):
    return c["timeline_start"] + (c["out"] - c["in"]) / c.get("speed", 1.0)


# ── tempo ───────────────────────────────────────────────────────────────────
def test_out_e_inclusivo_e_o_vazio_conta():
    c = um(simples(vazio(50) + entrada("m", 25, 74)))
    assert (c["timeline_start"], c["in"], c["out"]) == (2.0, 1.0, 3.0)


@pytest.mark.parametrize("ini,fim,buraco", [
    ("00:00:01.000", "00:00:02.960", "00:00:02.000"), ("00:00:01:00", "00:00:02:24", "00:00:02:00"),
    ("00:00:01,000", "00:00:02,960", "00:00:02,000"), ("25", "74", "50")])
def test_tempo_em_relogio_timecode_ou_quadros(ini, fim, buraco):
    c = um(simples(vazio(buraco) + entrada("m", ini, fim)))
    assert (c["timeline_start"], c["in"], c["out"]) == (2.0, 1.0, 3.0)


def test_fps_fracionario_arredonda_como_o_mlt():
    """12451 e 7245 são os quadros que o melt 7.43 devolve; somar antes de arredondar daria 1 a mais."""
    fps = 30000 / 1001
    ir = simples(vazio("00:04:01.767") + entrada("m", "00:00:00.000", "00:06:55.467"), fps=(30000, 1001),
                 midias=midia("m", "C:/v/a.mp4", 20000))
    c = um(ir)
    assert ir["fps"] == pytest.approx(fps)
    assert round(c["timeline_start"] * fps) == 7245 and round(c["out"] * fps) == 12452


def test_out_que_passa_um_quadro_da_midia_e_aparado():
    ir = simples(entrada("m", 0, 100) + entrada("n", 0, 9), midias=midia("m", "C:/v/a.mp4", 100) + midia("n", "C:/v/b.mp4"))
    assert [c["timeline_start"] for c in ir["clips"]] == [0.0, 4.0]


def test_perfil_da_o_fps_e_o_tamanho():
    ir = simples(entrada("m", 0, 9), fps=(24, 1), tamanho=(1080, 1920))
    assert (ir["fps"], ir["width"], ir["height"]) == (24.0, 1080, 1920)


# ── pistas ──────────────────────────────────────────────────────────────────
def test_pistas_numeradas_como_no_kdenlive():
    """O arquivo vai de baixo para cima: a última pista de áudio é a A1, colada no vídeo."""
    corpo = (midia("m", "C:/v/a.mp4") + midia("s", "C:/v/a.mp4", som=True)
             + pista("x2", entrada("s", 0, 9), som=True) + pista("x1", entrada("s", 0, 9), som=True, kdenlive__track_name="Falas")
             + pista("y1", entrada("m", 0, 9)) + pista("y2", "", kdenlive__track_name="Apoio"))
    ir = parse_kdenlive_text(projeto(corpo + sequencia(["x2", "x1", "y1", "y2"])))
    assert [(t["id"], t["name"], t["kind"]) for t in ir["tracks"]] == [
        ("V2", "Apoio", "video"), ("V1", "Vídeo 1", "video"), ("A1", "Falas", "audio"), ("A2", "Áudio 2", "audio")]
    assert [t["order"] for t in ir["tracks"]] == [1, 2, 3, 4]


@pytest.mark.parametrize("no_kdenlive,no_talho", [
    ("V1 - entrevistas", "entrevistas"), ("V1 (Créditos)", "Créditos"), ("V1", "Vídeo 1"), ("V12 b", "V12 b"), ("Apoio (2)", "Apoio (2)")])
def test_nome_da_pista_sem_repetir_o_numero(no_kdenlive, no_talho):
    corpo = midia("m", "C:/v/a.mp4") + pista("t", entrada("m", 0, 9), kdenlive__track_name=no_kdenlive)
    assert parse_kdenlive_text(projeto(corpo + sequencia(["t"])))["tracks"][0]["name"] == no_talho


def test_pista_muda_e_clipe_desligado_entram_desativados():
    corpo = (midia("m", "C:/v/a.mp4") + midia("off", "C:/v/b.mp4", set_dot_test_audio=1, set_dot_test_image=1)
             + midia("s", "C:/v/a.mp4", som=True)
             + pista("x", entrada("s", 0, 9), som=True, hide="both") + pista("y", entrada("m", 0, 9) + entrada("off", 0, 9)))
    ir = parse_kdenlive_text(projeto(corpo + sequencia(["x", "y"])))
    assert {(c["track"], c["media_name"]): c.get("disabled", False) for c in ir["clips"]} == {
        ("A1", "a.mp4"): True, ("V1", "a.mp4"): False, ("V1", "b.mp4"): True}
    assert any("A1" in a and "desativados" in a for a in ir["warnings"])


# ── mídia ───────────────────────────────────────────────────────────────────
def test_proxy_usa_o_arquivo_original_e_o_nome_da_biblioteca():
    extras = {"kdenlive__proxy": "C:/cache/x.mov", "kdenlive__originalurl": "D:/bruto/cena 1.MOV", "kdenlive__id": 7}
    corpo = midia("m", "C:/cache/x.mov", **extras) + midia("mestre", "D:/bruto/cena 1.MOV", kdenlive__id=7, kdenlive__clipname="Cena boa")
    ir = parse_kdenlive_text(projeto(corpo + pista("t", entrada("m", 0, 9)) + sequencia(["t"]), biblioteca=entrada("mestre", 0, 9)))
    c = um(ir)
    assert (c["media_path"], c["media_name"], c["source_name"]) == ("D:/bruto/cena 1.MOV", "cena 1.MOV", "Cena boa")


def test_sem_proxy_vale_o_resource_e_o_relativo_parte_do_root():
    c = um(simples(entrada("m", 0, 9), midias=midia("m", "../videos/a.mp4", kdenlive__proxy="-", kdenlive__originalurl="X:/velho.mp4"),
                   root="C:/filme/edicao"))
    assert c["media_path"] == "C:/filme/videos/a.mp4"


def test_midia_ausente_no_kdenlive_guarda_o_caminho():
    c = um(simples(entrada("m", 0, 9), midias=midia("m", "INVALID", mlt_service="qtext", kdenlive__originalurl="D:/sumiu.mov")))
    assert c["media_path"] == "D:/sumiu.mov"


def test_imagem_e_parada_e_comeca_do_zero():
    c = um(simples(entrada("m", 100, 149), midias=midia("m", "C:/f/foto.CR2", 15000, mlt_service="qimage")))
    assert (c["still"], c["in"], c["out"]) == (True, 0.0, 2.0)


def test_cor_solida_fica_de_fora_sem_puxar_os_seguintes():
    ir = simples(entrada("cor", 0, 24) + entrada("m", 0, 9),
                 midias=midia("cor", "0xff0000ff", mlt_service="color") + midia("m", "C:/v/a.mp4"))
    assert um(ir)["timeline_start"] == 1.0 and ir["contagem"]["titulos_ignorados"] == 1


# ── velocidade ──────────────────────────────────────────────────────────────
@pytest.mark.parametrize("vel,tam,ini,fim,esperado", [
    # Quadros da mídia que o melt desenhou para um vídeo de 60 quadros
    (2, 30, 5, 14, (10, 30, 2.0, False)), (0.5, 120, 20, 39, (10, 20, 0.5, False)),
    (-1, 60, 10, 19, (40, 50, 1.0, True)), (-2, 30, 5, 14, (30, 50, 2.0, True))])
def test_velocidade_e_reverso(vel, tam, ini, fim, esperado):
    c = um(simples(entrada("m", ini, fim), fps=(30, 1), midias=midia(
        "m", f"{vel}:C:/v/a.mp4", tam, mlt_service="timewarp", warp_speed=vel, warp_resource="C:/v/a.mp4")))
    assert (round(c["in"] * 30, 3), round(c["out"] * 30, 3), c.get("speed", 1.0), c.get("reverse", False)) == esperado
    assert c["media_path"] == "C:/v/a.mp4" and fim_na_timeline(c) == pytest.approx((fim - ini + 1) / 30, abs=1e-5)


def test_remapeamento_vira_velocidade_media_com_aviso():
    m = midia("m", "C:/v/a.mp4").replace("</chain>", f'<link>{_p(mlt_service="timeremap", time_map="0=0;25=0.5;50=2.5")}</link></chain>')
    ir = simples(entrada("m", 0, 49), midias=m)
    c = um(ir)
    assert (c["in"], c["out"], c["speed"]) == (0.0, 2.5, 1.25)
    assert any("velocidade média" in a for a in ir["warnings"])


# ── mesclas ─────────────────────────────────────────────────────────────────
def test_mescla_vira_par_de_transicao_no_corte():
    """1º clipe termina no quadro 110, o 2º entra no 80; mixcut 10 põe o corte no 100."""
    ir = simples(entrada("m", 0, 109), vazio(80) + entrada("n", 50, 149), extra=mescla(80, 110, 10))
    a, b = sorted(ir["clips"], key=lambda c: c["timeline_start"])
    assert (a["out"], b["timeline_start"], b["in"], b["out"]) == (4.0, 4.0, 2.8, 6.0)
    (ea,), (eb,) = a["effects"], b["effects"]
    assert ea["transitionId"] == eb["transitionId"] and (ea["side"], eb["side"]) == ("out", "in")
    assert (ea["duration_s"], eb["duration_s"], ea["transitionType"]) == (0.8, 0.4, "video_cross_dissolve")
    assert ir["contagem"] == {"transicoes": 1}


def test_mescla_com_o_segundo_clipe_na_primeira_playlist():
    ir = simples(vazio(80) + entrada("n", 50, 149), entrada("m", 0, 109), som=True, extra=mescla(80, 110, 10, "mix", reverse=1))
    a, b = sorted(ir["clips"], key=lambda c: c["timeline_start"])
    assert (a["media_name"], b["media_name"], b["timeline_start"]) == ("a.mp4", "b.mp4", 4.0)
    assert a["effects"][0]["transitionType"] == "audio_crossfade"


def test_duas_mesclas_seguidas_no_mesmo_clipe():
    ir = simples(entrada("m", 0, 99) + vazio(80) + entrada("m", 200, 299), vazio(90) + entrada("n", 0, 99),
                 extra=mescla(90, 100, 5) + mescla(180, 190, 5))
    b = next(c for c in ir["clips"] if c["media_name"] == "b.mp4")
    assert (b["timeline_start"], b["in"], b["out"]) == (3.8, 0.2, 3.8)
    assert sorted(e["side"] for e in b["effects"]) == ["in", "out"] and ir["contagem"]["transicoes"] == 2


def test_mescla_com_wipe_conta_como_convertida():
    ir = simples(entrada("m", 0, 109), vazio(80) + entrada("n", 0, 99), extra=mescla(80, 110, 10, resource="/lumas/bar.pgm"))
    assert ir["contagem"] == {"transicoes": 1, "transicoes_convertidas": 1}


def test_sobreposicao_sem_mescla_vai_para_pista_extra():
    ir = simples(entrada("m", 0, 109), vazio(80) + entrada("n", 0, 99))
    assert {c["track"] for c in ir["clips"]} == {"V1", "V2"}


# ── fades e volume ──────────────────────────────────────────────────────────
def test_fades_de_som_e_imagem():
    som = um(simples(entrada("m", 100, 199, filtro("fadein", ini=100, fim=125, gain=0, end=1)
                             + filtro("fadeout", ini=149, fim=199, gain=1, end=0)), som=True))
    assert [(e["side"], e["duration_s"], e["transitionType"]) for e in som["effects"]] == [
        ("in", 1.0, "audio_crossfade"), ("out", 2.0, "audio_crossfade")]
    imagem = um(simples(entrada("m", 0, 99, filtro("fade_from_black", "brightness", fim=25, alpha="0=0;25=1")
                                + filtro("fade_to_black", "brightness", 74, 99, level="0=1;25=0", alpha=1))))
    assert [(e["side"], e["transitionType"]) for e in imagem["effects"]] == [
        ("in", "video_cross_dissolve"), ("out", "video_dip_black")]


@pytest.mark.parametrize("props,nivel", [
    ({"level": "00:00:00.000=-6"}, 0.5012), ({"level": "-6"}, 0.5012), ({"gain": "0.5"}, 0.5), ({"gain": "0"}, 0.0),
    ({"level": "0=-28;100=-28;120=0"}, 0.0398)])
def test_volume(props, nivel):
    c = um(simples(entrada("m", 0, 119, filtro("volume", **props)), som=True))
    assert c["effects"] == [{"type": "volume", "level": nivel, "disabled": False}]


def test_volume_da_pista_soma_e_o_efeito_desligado_nao_conta():
    ir = simples(entrada("m", 0, 99, filtro("volume", level="-3") + filtro("volume", level="-30", disable=1)), som=True,
                 extra=filtro("volume", level="-3", internal_added=237))
    assert um(ir)["effects"][0]["level"] == 0.5012 and "efeitos_ignorados" not in ir["contagem"]


def test_efeitos_sem_equivalente_sao_contados_e_os_internos_nao():
    composicao = f'<transition in="0" out="9">{_p(a_track=1, b_track=2, mlt_service="composite", kdenlive_id="wipe")}</transition>'
    interna = f"<transition>{_p(a_track=0, b_track=1, mlt_service='qtblend', internal_added=237)}</transition>"
    corpo = (midia("m", "C:/v/a.mp4") + pista("t", entrada("m", 0, 9, filtro("frei0r.contrast0r", "frei0r.contrast0r")),
             extra=filtro("sepia", "sepia") + filtro("panner", "panner", internal_added=237)))
    ir = parse_kdenlive_text(projeto(corpo + sequencia(["t"], extra=composicao + interna)))
    assert ir["contagem"] == {"efeitos_ignorados": 3}


# ── títulos ─────────────────────────────────────────────────────────────────
def item_texto(texto, x, y, tam, **attr):
    a = "".join(f' {k.replace("_", "-")}="{v}"' for k, v in {"font": "Miriam Libre", "font_weight": 400, "alignment": 1, **attr}.items())
    return (f'<item type="QGraphicsTextItem"><position x="{x}" y="{y}"/>'
            f'<content font-pixel-size="{tam}" font-color="255,0,0,255"{a}>{_esc(texto)}</content></item>')


def titulo_kdenlive(itens, ident="gc"):
    xml = f'<kdenlivetitle width="1920" height="1080">{itens}<background color="0,0,0,0"/></kdenlivetitle>'
    return f'<producer id="{ident}" out="149">{_p(length=150, mlt_service="kdenlivetitle", xmldata=_esc(xml), resource="")}</producer>'


def test_titulo_nome_e_funcao_viram_texto_e_subtexto():
    itens = item_texto("Função & papel", 120, 920, 28, box_width=135, box_height=37) + item_texto("NOME", 120, 860, 44, box_width=361, box_height=58)
    ir = simples(vazio(25) + entrada("gc", 0, 99, filtro("fade_from_black", "brightness", fim=25, alpha="0=0;25=1")),
                 midias=titulo_kdenlive(itens))
    c = um(ir)
    assert (c["type"], c["text"], c["subtext"], c["fontFamily"], c["fontSize"], c["color"]) == (
        "text", "NOME", "Função & papel", "Miriam Libre", 44, "#ff0000")
    assert (c["timeline_start"], c["out"], c["alignment"], c["fontWeight"]) == (1.0, 4.0, "left", "400")
    assert c["posX"] == pytest.approx((120 + 361 / 2) / 19.20 - 50, abs=0.01) and 30 < c["posY"] < 36
    # `crossfade` não age em texto: o fade vira opacidade
    assert c["keyframes"]["opacity"] == [{"time_offset_s": 0.0, "value": 0.0, "easing": "linear"},
                                         {"time_offset_s": 1.0, "value": 1.0, "easing": "linear"}]
    assert ir["tracks"][0]["kind"] == "text"


def test_titulo_na_mesma_pista_que_video_ganha_pista_de_texto():
    ir = simples(entrada("gc", 0, 24) + entrada("m", 0, 24),
                 midias=titulo_kdenlive(item_texto("FIM", 700, 500, 44, alignment=4, box_width=520)) + midia("m", "C:/v/a.mp4"))
    assert [(t["id"], t["kind"]) for t in ir["tracks"]] == [("T1", "text"), ("V1", "video")]
    texto = next(c for c in ir["clips"] if c.get("type") == "text")
    assert (texto["track"], texto["alignment"], texto["posX"]) == ("T1", "center", 0.0)


def test_titulo_sem_texto_legivel_entra_desligado_no_lugar():
    so_imagem = titulo_kdenlive('<item type="QGraphicsPixmapItem"><content url="logo.png"/></item>')
    em_arquivo = f'<producer id="arq" out="149">{_p(mlt_service="kdenlivetitle", resource="C:/t/gc.kdenlivetitle", kdenlive__clipname="GC Ana")}</producer>'
    ir = simples(vazio(25) + entrada("gc", 0, 24) + entrada("arq", 0, 24), midias=so_imagem + em_arquivo)
    assert [(c["text"], c["timeline_start"], c["disabled"], c["conferir"], c["posY"]) for c in ir["clips"]] == [
        ("Título", 1.0, True, True, 0), ("GC Ana", 2.0, True, True, 0)]
    assert ir["contagem"] == {}


# ── guias ───────────────────────────────────────────────────────────────────
def test_guias_da_sequencia_com_a_cor_da_categoria():
    guias = [{"pos": 50, "comment": "rever", "type": 1, "duration": 0}, {"pos": 25, "comment": "trecho", "type": 8, "duration": 50}]
    caixa = _p(**{"kdenlive:docproperties.guidesCategories": _esc(json.dumps([{"index": 1, "color": "#123456", "comment": "x"}]))})
    corpo = midia("m", "C:/v/a.mp4") + pista("t", entrada("m", 0, 99))
    seq = sequencia(["t"]).replace("<track", _p(**{"kdenlive:sequenceproperties.guides": _esc(json.dumps(guias))}) + "<track", 1)
    ir = parse_kdenlive_text(projeto(corpo + seq, caixa=caixa))
    assert [(m["tempo_s"], m["label"], m["color"], m["comment"]) for m in ir["markers"]] == [
        (1.0, "trecho", "#da4453", "Trecho de 2,0 s"), (2.0, "rever", "#123456", "")]


# ── sequências ──────────────────────────────────────────────────────────────
def _aninhado(ini=25, fim=74):
    dentro = (midia("i1", "C:/v/i1.mp4") + midia("i2", "C:/v/i2.mp4") + midia("is", "C:/v/i1.mp4", som=True)
              + pista("da", entrada("is", 0, 99), som=True) + pista("d1", entrada("i1", 100, 149) + entrada("i1", 0, 49))
              + pista("d2", vazio(60) + entrada("i2", 0, 39)) + sequencia(["da", "d1", "d2"], OUTRA, "Entrevista"))
    fora = (pista("fa", vazio(100) + entrada(OUTRA, ini, fim), som=True) + pista("fv", vazio(100) + entrada(OUTRA, ini, fim))
            + sequencia(["fa", "fv"], nome="Filme"))
    return parse_kdenlive_text(projeto(dentro + fora))


def test_sequencia_aninhada_abre_cortada_pela_janela():
    ir = _aninhado()
    linhas = {(c["track"], c["media_name"], c["timeline_start"], c["in"], c["out"]) for c in ir["clips"]}
    assert linhas == {("V1", "i1.mp4", 4.0, 5.0, 6.0), ("V1", "i1.mp4", 5.0, 0.0, 1.0), ("V2", "i2.mp4", 5.4, 0.0, 0.6),
                      ("A1", "i1.mp4", 4.0, 1.0, 3.0)}
    assert ir["contagem"] == {"sequencias_abertas": 1}


def test_abre_a_sequencia_ativa_e_avisa_das_outras():
    ir = _aninhado()
    assert ir["name"] == "Filme" and "Entrevista" in ir["warnings"][0]
    assert simples(entrada("m", 0, 9))["name"] == "Timeline Importada"  # nome genérico: vale o do arquivo


# ── projetos antigos ────────────────────────────────────────────────────────
def test_projeto_sem_sequencias():
    """Kdenlive 19 a 22: o último tractor é a timeline e as guias ficam no projeto."""
    corpo = midia("m", "C:/v/a.mp4") + pista("t0", entrada("m", 0, 49), kdenlive__track_name="B-roll")
    final = '<tractor id="tractor9"><track producer="preto"/><track producer="t0"/></tractor>'
    caixa = _p(**{"kdenlive:docproperties.guides": _esc('[{"pos": 25, "comment": "oi", "type": 0}]')})
    xml = projeto(corpo, ativa=None, caixa=caixa).replace("</mlt>", final + "</mlt>")
    ir = parse_kdenlive_text(xml)
    assert (ir["tracks"][0]["name"], len(ir["clips"]), ir["markers"][0]["tempo_s"]) == ("B-roll", 1, 1.0)


def test_projeto_com_playlist_como_pista_separa_o_som():
    """Antes do 19 a pista é a playlist e o clipe de vídeo toca o próprio som."""
    m = midia("m", "C:/v/a.mp4", set_dot_test_audio=0, set_dot_test_image=0)
    corpo = (m + f'<playlist id="black_track">{entrada("preto", 0, 99)}</playlist>'
             + f'<playlist id="p1">{entrada("m", 0, 24)}</playlist><playlist id="p2">{vazio(25)}{entrada("m", 25, 49)}</playlist>')
    final = '<tractor id="maintractor"><track producer="black_track"/><track hide="video" producer="p1"/><track producer="p2"/></tractor>'
    caixa = _p(**{"kdenlive:guide.2.5": "antiga"})
    ir = parse_kdenlive_text(projeto(corpo, ativa=None, caixa=caixa).replace("</mlt>", final + "</mlt>"))
    assert sorted((c["track"], c["timeline_start"]) for c in ir["clips"]) == [("A1", 0.0), ("A2", 1.0), ("V1", 1.0)]
    assert (ir["markers"][0]["tempo_s"], ir["markers"][0]["label"]) == (2.5, "antiga")


# ── recusas e ligação ───────────────────────────────────────────────────────
@pytest.mark.parametrize("texto,motivo", [
    ("<mlt><profile", "incompleto"), ("<fcpxml/>", "não é um projeto do Kdenlive"), ("<mlt/>", "nenhuma timeline"),
    ('<!DOCTYPE a [<!ENTITY x "y">]><mlt/>', "entidades")])
def test_recusa_com_motivo(texto, motivo):
    with pytest.raises(ValueError, match=motivo):
        parse_kdenlive_text(texto)


def test_conferencia_le_o_kdenlive_pela_extensao(tmp_path):
    arq = tmp_path / "filme.kdenlive"
    arq.write_text(projeto(midia("m", "C:/v/ação.mp4") + pista("t", entrada("m", 0, 49)) + sequencia(["t"])), encoding="utf-8")
    assert read_timeline_file_to_ir(arq)["clips"][0]["media_name"] == "ação.mp4"
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE video (id INTEGER, project_id INTEGER, filepath TEXT, filename TEXT, duration REAL, fps REAL)")
    conn.execute("CREATE TABLE photo (id INTEGER, project_id INTEGER, filepath TEXT, filename TEXT)")
    r = analisar_timeline_file(conn, 1, arq, "filme.kdenlive")
    assert (r["nome"], r["formato"], r["clipes"], r["duracao_s"], r["midias"][0]["estado"]) == ("filme", "kdenlive", 1, 2.0, "ausente")
