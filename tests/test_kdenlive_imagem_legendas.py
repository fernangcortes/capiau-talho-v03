"""Posição, zoom, cor, desfoque e legendas do .kdenlive.

As contas de imagem foram conferidas contra quadros desenhados pelo `melt` (o motor do Kdenlive).
"""
import pytest

from src.export.kdenlive_import import parse_kdenlive_text
from src.export.kdenlive_imagem import brilho_e_contraste, reta_do_filtro
from src.export.legendas_import import ler_legendas

ASS = """[Script Info]
PlayResX: 1920
PlayResY: 1080

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,60.00,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100.00,100.00,0.00,0.00,1,1.00,0.00,2,40,40,40,1
Style: Alto,Inter,40,&H0000FFFF,&H0,&H00112233,&H0,-1,0,0,0,100,100,0,0,1,2,0,8,40,40,54,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0000,0000,0000,,Bom dia, gente.\\NTudo certo?
Dialogue: 1,0:00:02.00,0:00:04.00,Alto,CARLA,0000,0000,0000,,{\\i1}Ao mesmo tempo{\\i0}
"""


def filtro(nome, attrs="", **props):
    itens = "".join(f'<property name="{k.replace("__", ".")}">{v}</property>' for k, v in props.items())
    return f'<filter {attrs}><property name="mlt_service">{nome}</property><property name="kdenlive_id">{nome}</property>{itens}</filter>'


def transformar(rect, giro="0=0", centro=1, **extra):
    return filtro("qtblend", rect=rect, rotation=giro, rotate_center=centro, compositing=0, distort=extra.pop("distort", 0), **extra)


TITULO = ('&lt;kdenlivetitle width="1920" height="1080"&gt;&lt;item type="QGraphicsTextItem"&gt;&lt;position x="860" y="480"/&gt;'
          '&lt;content font-pixel-size="60" box-width="200" box-height="120" alignment="4"&gt;OI&lt;/content&gt;&lt;/item&gt;&lt;/kdenlivetitle&gt;')


def projeto(filtros, produtor="video", ini=0, fim=99, composicao="", legendas=""):
    fontes = {
        "video": '<producer id="m"><property name="resource">a.mp4</property><property name="mlt_service">avformat</property>'
                 '<property name="meta.media.0.codec.width">1920</property><property name="meta.media.0.codec.height">1080</property></producer>',
        "vertical": '<producer id="m"><property name="resource">a.mp4</property><property name="mlt_service">avformat</property>'
                    '<property name="meta.media.0.codec.width">240</property><property name="meta.media.0.codec.height">426</property></producer>',
        "foto": '<producer id="m"><property name="resource">a.jpg</property><property name="mlt_service">qimage</property>'
                '<property name="meta.media.width">1620</property><property name="meta.media.height">1080</property></producer>',
        "titulo": f'<producer id="m"><property name="mlt_service">kdenlivetitle</property><property name="xmldata">{TITULO}</property></producer>',
    }
    return f"""<mlt root="C:/filme"><profile width="1920" height="1080" frame_rate_num="25" frame_rate_den="1"/>{fontes[produtor]}
      <producer id="black_track"><property name="mlt_service">color</property></producer>
      <playlist id="p0"><entry producer="m" in="{ini}" out="{fim}">{filtros}</entry></playlist><playlist id="p1"/>
      <tractor id="t0"><track producer="p0"/><track producer="p1"/></tractor>
      <tractor id="seq"><property name="kdenlive:uuid">{{s}}</property>{legendas}
        <track producer="black_track"/><track producer="t0"/>{composicao}</tractor></mlt>"""


def ler(filtros, **k):
    ir = parse_kdenlive_text(projeto(filtros, **k))
    return ir["clips"][0], ir


def efeito(clipe, tipo):
    return next((e for e in clipe["effects"] if e["type"] == tipo), None)


# ── posição e zoom ──────────────────────────────────────────────────────────
def test_transformar_vira_escala_e_deslocamento():
    clipe, ir = ler(transformar("0=-480 -270 2880 1620 1"))
    assert efeito(clipe, "transform") == {"type": "transform", "disabled": False, "scale": 1.5, "x": 0.0, "y": 0.0, "opacity": 1.0}
    assert ir["contagem"]["ajustes_de_imagem"] == 1 and "efeitos_ignorados" not in ir["contagem"]


def test_deslocamento_em_porcentagem_do_quadro_e_opacidade():
    tf = efeito(ler(transformar("0=192 -108 1920 1080 0.5"))[0], "transform")
    assert (tf["scale"], tf["x"], tf["y"], tf["opacity"]) == (1.0, 10.0, -10.0, 0.5)


def test_rect_em_porcentagem_e_igual_ao_de_pixels():
    assert efeito(ler(transformar("0=10% 10% 50% 50% 1"))[0], "transform") == efeito(ler(transformar("0=192 108 960 540 1"))[0], "transform")


def test_video_vertical_encaixa_pela_proporcao_dele():
    # 240x426 num retângulo de 2254x3872: valor real do projeto, conferido no melt
    tf = efeito(ler(transformar("732=-168 -390 2254 3872 1"), produtor="vertical")[0], "transform")
    assert (tf["scale"], tf["x"], tf["y"]) == (3.5852, -0.052, 93.148)


def test_giro_no_centro_e_no_canto():
    centro = efeito(ler(transformar("0=0 0 1920 1080 1", "0=90"))[0], "transform")
    canto = efeito(ler(transformar("0=0 0 1920 1080 1", "0=90", centro=0))[0], "transform")
    assert (centro["rotation"], centro["x"], centro["y"]) == (90, 0, 0)
    assert canto["x"] == pytest.approx((-540 / 1920 - 0.5) * 100, abs=0.01) and canto["y"] == pytest.approx((960 / 1080 - 0.5) * 100, abs=0.01)


def test_transformar_neutro_nao_cria_efeito():
    assert ler(transformar("0=0 0 1920 1080 1"))[0]["effects"] == []


def test_foto_com_zoom_animado_vira_ken_burns():
    clipe, ir = ler(transformar("0=0 0 1920 1080 1;99=-960 -540 3840 2160 1"), produtor="foto")
    kb = efeito(clipe, "ken_burns")
    assert (kb["from"]["scale"], kb["to"]["scale"], kb["easing"], kb["preset"]) == (1.0, 2.0, "linear", "zoomIn")
    assert efeito(clipe, "transform") is None and not ir["warnings"]


def test_foto_com_movimento_que_para_avisa():
    assert "paradas" in ler(transformar("0=0 0 1920 1080 1;30=-960 -540 3840 2160 1"), produtor="foto")[1]["warnings"][0]


def test_video_com_zoom_animado_fica_no_que_dura_mais():
    clipe, ir = ler(transformar("0=0 0 1920 1080 1;10=-960 -540 3840 2160 1"))
    assert efeito(clipe, "transform")["scale"] == 2.0 and "animado" in ir["warnings"][0]


@pytest.mark.parametrize("filtros", [
    transformar("0=0 0 1920 540 1", distort=1),
    filtro("qtblend", rect="0=0 0 960 540 1", compositing=14),
    filtro("avfilter.colorbalance", av__rs="0.2"),
    filtro("frei0r.brightness", 'in="10" out="20"', Brightness="0=0.7"),
])
def test_o_que_nao_tem_equivalente_continua_contado_como_fora(filtros):
    clipe, ir = ler(filtros)
    assert clipe["effects"] == [] and ir["contagem"] == {"efeitos_ignorados": 1}


def test_filtro_desligado_nao_conta():
    assert ler(transformar("0=0 0 960 540 1", disable=1))[1]["contagem"] == {}


def test_transformar_move_o_titulo():
    parado, _ = ler("", produtor="titulo")
    movido, ir = ler(transformar("0=960 0 960 540 1"), produtor="titulo")
    assert (parado["posX"], parado["posY"], parado["scale"]) == (0, 0, 1.0)
    assert (movido["posX"], movido["posY"], movido["scale"]) == (25.0, -25.0, 0.5)
    assert movido["effects"] == [] and movido["semQuebra"] and ir["contagem"]["ajustes_de_imagem"] == 1


# ── cor e desfoque ──────────────────────────────────────────────────────────
@pytest.mark.parametrize("nome,prop,valor,brilho,contraste", [
    ("frei0r.contrast0r", "Contrast", 0.52, 0.0, 3.9), ("frei0r.brightness", "Brightness", 0.507, 1.2, -2.4),
    ("frei0r.brightness", "Brightness", 0.3, -39.8, 0.0), ("brightness", "level", 1.5, 50.0, 0.0),
])
def test_brilho_e_contraste(nome, prop, valor, brilho, contraste):
    cor = efeito(ler(filtro(nome, **{prop: f"0={valor}"}))[0], "color")
    assert (cor["brightness"], cor["contrast"], cor["saturation"], cor["blur"]) == (brilho, contraste, 100, 0)


def test_brilho_que_o_talho_nao_iguala_avisa():
    assert brilho_e_contraste(*reta_do_filtro("frei0r.brightness", 0.65))[2] > 5
    assert "brilho muito alto" in ler(filtro("frei0r.brightness", Brightness="0=0.65"))[1]["warnings"][0]


def test_desfoque_conta_o_zoom_feito_antes_dele():
    desfoque = filtro("avfilter.gblur", av__sigma="0=21", av__sigmaV="0=21", av__planes=7)
    zoom = transformar("0=-960 -540 3840 2160 1")
    assert efeito(ler(desfoque)[0], "color")["blur"] == 20.0
    assert efeito(ler(zoom + desfoque)[0], "color")["blur"] == 10.0
    assert efeito(ler(desfoque + zoom)[0], "color")["blur"] == 20.0


# ── composição entre pistas ─────────────────────────────────────────────────
def composicao(ini, fim, de, para, **extra):
    itens = "".join(f'<property name="{k}">{v}</property>' for k, v in extra.items())
    return (f'<transition in="{ini}" out="{fim}"><property name="mlt_service">composite</property><property name="b_track">1</property>'
            f'<property name="geometry">0=0% 0% 100% 100% {de}%;-1=0% 0% 100% 100% {para}%</property>{itens}</transition>')


def test_composicao_que_so_surge_ou_some_vira_fade():
    for c, lado in ((composicao(0, 25, 0, 100), "in"), (composicao(74, 99, 100, 0), "out")):
        clipe, ir = ler("", composicao=c)
        fade = efeito(clipe, "crossfade")
        assert (fade["side"], fade["duration_s"], fade["transitionType"]) == (lado, 1.0, "video_cross_dissolve")
        assert "efeitos_ignorados" not in ir["contagem"]


def test_composicao_no_meio_do_clipe_ou_com_mascara_fica_de_fora():
    for c in (composicao(40, 60, 0, 100), composicao(0, 25, 0, 100, luma="circle.pgm")):
        clipe, ir = ler("", composicao=c)
        assert clipe["effects"] == [] and ir["contagem"]["efeitos_ignorados"] == 1


# ── legendas ────────────────────────────────────────────────────────────────
LISTA = '<property name="kdenlive:sequenceproperties.subtitlesList">[{"name":"PT","id":0,"file":"D:/x/f.kdenlive.ass"},{"name":"EN","id":1,"file":"D:/x/f.kdenlive-1.ass"}]</property>'


def com_legendas(*arquivos):
    return parse_kdenlive_text(projeto("", legendas=LISTA), list(arquivos))


def test_legenda_ass_entra_em_pista_de_texto_no_topo():
    ir = com_legendas(("f.kdenlive.ass", ASS))
    assert [(p["id"], p["kind"], p["name"], p["order"]) for p in ir["tracks"]] == [
        ("T1", "text", "Legendas", 1), ("T2", "text", "Legendas 2", 2), ("V1", "video", "Vídeo 1", 3)]
    a, b = [c for c in ir["clips"] if c.get("legenda")]
    assert (a["text"], a["timeline_start"], a["out"], a["track"]) == ("Bom dia, gente.\nTudo certo?", 1.0, 2.0, "T1")
    assert (a["fontFamily"], a["fontSize"], a["color"], a["posY"], a["strokeWidth"]) == ("Arial", 54, "#ffffff", 46.3, 2.0)
    assert a["textCategory"] == "subtitle" and a["legenda"]["ancora"] == "baixo"
    assert (a["legenda"]["editada"], a["legenda"]["origem"], a["legenda"]["chave"]) == (True, "importada", "")
    assert (b["text"], b["track"], b["color"], b["posY"], b["fontWeight"]) == ("Ao mesmo tempo", "T2", "#ffff00", -45.0, "700")
    assert (b["legenda"]["posicao"], b["legenda"]["ancora"], b["legenda"]["falante_tag"]) == ("topo", "topo", "CARLA")
    assert ir["contagem"]["legendas"] == 2 and any("dentro do texto" in w for w in ir["warnings"])


def test_segunda_lista_de_legendas_entra_desligada():
    ir = com_legendas(("f.kdenlive.ass", ASS), ("f.kdenlive-1.ass", ASS))
    assert [(p["name"]) for p in ir["tracks"]][:4] == ["Legendas · PT", "Legendas · PT 2", "Legendas · EN", "Legendas · EN 2"]
    assert [bool(c.get("disabled")) for c in ir["clips"] if c.get("legenda")] == [False, False, True, True]


def test_sem_o_arquivo_diz_qual_soltar():
    assert any("f.kdenlive.ass" in w and "solte esse arquivo" in w for w in com_legendas()["warnings"])


def test_arquivo_sem_fala_avisa_e_nao_cria_pista():
    ir = com_legendas(("f.kdenlive.ass", ASS.split("Dialogue")[0]))
    assert len(ir["tracks"]) == 1 and any("não tem nenhuma fala" in w for w in ir["warnings"])


def test_srt_e_arquivo_quebrado():
    clipes, perderam = ler_legendas("a.srt", "\ufeff1\r\n00:00:01,500 --> 00:00:02,500\r\n<i>Oi</i>\r\nvocê\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nTchau\r\n", 1080, 25)
    assert [(c["text"], c["timeline_start"], c["out"]) for c in clipes] == [("Oi\nvocê", 1.52, 1.0), ("Tchau", 3.0, 1.0)] and perderam == 1
    with pytest.raises(ValueError, match="corrompido"):
        ler_legendas("a.srt", "1\nxx --> yy\nOi", 1080, 25)


def test_legenda_ao_lado_do_projeto_e_lida_sozinha(tmp_path):
    from src.export.otio_import import read_timeline_file_to_ir
    (tmp_path / "f.kdenlive").write_text(projeto("", legendas=LISTA), encoding="utf-8")
    (tmp_path / "f.kdenlive.ass").write_text(ASS, encoding="utf-8")
    (tmp_path / "outro.kdenlive.ass").write_text(ASS, encoding="utf-8")
    assert read_timeline_file_to_ir(tmp_path / "f.kdenlive")["contagem"]["legendas"] == 2


def test_upload_poe_a_legenda_ao_lado_e_apaga_tudo_no_fim():
    import asyncio
    import io

    from fastapi import HTTPException, UploadFile

    from src.api.routes.timeline_importacao import _arquivo_temporario
    from src.export.otio_import import read_timeline_file_to_ir

    async def enviar(nome_legenda):
        arquivo = UploadFile(io.BytesIO(projeto("", legendas=LISTA).encode()), filename="f.kdenlive")
        legenda = UploadFile(io.BytesIO(ASS.encode()), filename=nome_legenda)
        async with _arquivo_temporario(arquivo, [legenda]) as (caminho, _):
            return caminho, read_timeline_file_to_ir(caminho)

    caminho, ir = asyncio.run(enviar("f.kdenlive.ass"))
    assert ir["contagem"]["legendas"] == 2 and {p["name"] for p in ir["tracks"]} >= {"Legendas"}
    assert not list(caminho.parent.glob(caminho.name + "*"))
    with pytest.raises(HTTPException):
        asyncio.run(enviar("f.exe"))
