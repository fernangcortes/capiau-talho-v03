"""Marcadores e títulos trazidos de outros editores (Final Cut, Premiere, Resolve e Kdenlive)."""
import base64
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from src.config import CONFIG
from src.db.connection import get_db
from src.db.operations import add_project, add_video
from src.db.repositories.projects import ProjectRepository
from src.db.schema import init_db
from src.export import marcadores_titulos as mt
from src.export import otio_export, otio_import
from src.export.fcpxml_import import parse_fcpxml_text
from src.export.ir_timeline import COR_MARCADOR, ESTILO_TITULO, marcador, titulo
from src.export.subtitles_export import generate_srt

_WORKER = Path(os.getenv("CAPIAU_TEST_WORKER_PYTHON") or otio_export._DEFAULT_WORKER_PYTHON)
RAIZ = Path(__file__).resolve().parents[1]


def _rt(s, taxa=10.0):
    return {"OTIO_SCHEMA": "RationalTime.1", "rate": taxa, "value": s * taxa}


def _faixa(ini, dur):
    return {"OTIO_SCHEMA": "TimeRange.1", "start_time": _rt(ini), "duration": _rt(dur)}


def _marca(s, nome="m", cor="RED", **mais):
    return {"OTIO_SCHEMA": "Marker.2", "name": nome, "color": cor, "marked_range": _faixa(s, 0), "metadata": {}, **mais}


def _clipe(nome, ini, dur, *marcas, inicio=None, velocidade=None, **mais):
    ref = {"OTIO_SCHEMA": "ExternalReference.1", "target_url": f"/m/{nome}.mp4"}
    if inicio is not None:
        ref["available_range"] = _faixa(inicio, 1000)
    efeitos = [{"OTIO_SCHEMA": "LinearTimeWarp.1", "time_scalar": velocidade}] if velocidade else []
    return {"OTIO_SCHEMA": "Clip.1", "name": nome, "source_range": _faixa(ini, dur), "effects": efeitos,
            "media_reference": ref, "markers": list(marcas), **mais}


def _gerador(nome, dur, tipo="", meta=None, ini=0, **mais):
    return _clipe(nome, ini, dur, media_reference={"OTIO_SCHEMA": "GeneratorReference.1", "generator_kind": tipo,
                                                   "metadata": {"fcp_xml": meta or {}}}, **mais)


def _pista(kind, *itens, nome="", marcas=()):
    return {"OTIO_SCHEMA": "Track.1", "kind": kind, "name": nome, "children": list(itens), "markers": list(marcas)}


def _doc(*pistas, marcas=(), tc=None):
    return {"OTIO_SCHEMA": "Timeline.1", "global_start_time": _rt(tc) if tc is not None else None,
            "tracks": {"OTIO_SCHEMA": "Stack.1", "children": list(pistas), "markers": list(marcas)}}


def _ler(*pistas, **k):
    return otio_import.parse_otio_dict_to_ir(_doc(*pistas, **k))


def _tempos(ir):
    return [(m["label"], round(m["tempo_s"], 3)) for m in ir["markers"]]


def _grafico(texto, **opcoes):
    """Camada de texto como o Premiere grava: "Source Text" em base64 de um JSON UTF-16."""
    um = lambda v: {"mParamValues": [[0, v]]}
    folha = {"mText": texto, "mFontName": um(opcoes.get("fonte", "Arial-BoldMT")), "mFontSize": um(50), "mFillColor": um(0xFF8000)}
    dados = {"mTextParam": {"mAlignment": opcoes.get("alinhar", 2), "mBackFillVisible": opcoes.get("fundo", False),
                            "mBackFillColor": 0x3F3F3F, "mBackFillOpacity": 75, "mStyleSheet": folha}}
    valor = base64.b64encode(b"\x10\0\0\0\0\0\0\0" + json.dumps(dados).encode("utf-16-le")).decode()
    x, y = opcoes.get("pos", (0.5, 0.5))
    param = [{"name": "Source Text", "value": valor}, {"name": "Position", "value": f"-91,{x}:{y},0,0"},
             {"name": "Scale", "value": "-91,100.,0"}, {"name": "Opacity", "value": "-91,50.,0"}]
    return {"OTIO_SCHEMA": "Effect.1", "name": texto, "effect_name": "", "metadata": {"fcp_xml": {"parameter": param}}}


class MarcadoresOtioTest(unittest.TestCase):
    def test_tempo_da_midia_vira_tempo_da_timeline_e_o_cortado_sai(self):
        ir = _ler(_pista("Video", _clipe("a", 0, 5), _clipe("b", 20, 5, _marca(19.9, "antes"), _marca(20, "inicio"),
                                                          _marca(23, "meio"), _marca(25, "depois"))))
        self.assertEqual(_tempos(ir), [("inicio", 5), ("meio", 8)])

    def test_velocidade_e_reverso(self):
        self.assertEqual(_tempos(_ler(_pista("Video", _clipe("a", 10, 4, _marca(16), velocidade=2.0)))), [("m", 3)])
        # Usa 10 a 18 da mídia, de trás para a frente: o segundo 12 aparece 3 s depois do começo.
        ir = _ler(_pista("Video", _clipe("a", 10, 4, _marca(12), _marca(10, "ultimo"), velocidade=-2.0)))
        self.assertEqual(_tempos(ir), [("m", 3), ("ultimo", 3.9)])

    def test_timecode_da_camera(self):
        """No OTIO o marcador traz o timecode do arquivo; no XML do Premiere conta do 1º quadro."""
        premiere = _marca(12, "premiere", metadata={"fcp_xml": {"comment": None}})
        ir = _ler(_pista("Video", _clipe("a", 3610, 5, _marca(3613, "resolve"), premiere, inicio=3600)))
        self.assertEqual(_tempos(ir), [("premiere", 2), ("resolve", 3)])

    def test_par_de_video_e_audio_nao_duplica(self):
        c = _clipe("a", 0, 5, _marca(2, "x"))
        self.assertEqual(_tempos(_ler(_pista("Video", c), _pista("Audio", c))), [("x", 2)])

    def test_sequencia_aninhada(self):
        interna = _pista("Video", _clipe("a", 100, 4, _marca(101, "cortado"), _marca(103, "fica")), marcas=[_marca(5, "pista")])
        composto = {"OTIO_SCHEMA": "Stack.1", "source_range": _faixa(2, 4), "children": [interna], "markers": [_marca(4, "composto")]}
        ir = _ler(_pista("Video", _clipe("x", 0, 10), composto))
        self.assertEqual(_tempos(ir), [("fica", 11), ("composto", 12), ("pista", 13)])

    def test_timeline_que_comeca_em_uma_hora(self):
        for bruto in (3, 3603):
            self.assertEqual(_tempos(_ler(_pista("Video", _clipe("a", 0, 9)), marcas=[_marca(bruto)], tc=3600)), [("m", 3)])

    def test_vazio_e_gerador_tambem_guardam_marcador(self):
        vazio = {"OTIO_SCHEMA": "Gap.1", "source_range": _faixa(0, 5), "markers": [_marca(1, "vazio")]}
        ir = _ler(_pista("Video", vazio, _gerador("Black Video", 5, "Slug", ini=60, markers=[_marca(62, "gerador")])))
        self.assertEqual(_tempos(ir), [("vazio", 1), ("gerador", 7)])

    def test_nome_comentario_e_cor(self):
        fcp = lambda **m: {"fcp_xml": m}
        ir = _ler(_pista("Video", _clipe("a", 0, 9)), marcas=[
            _marca(1, "resolve", "BLUE", metadata={"Resolve_OTIO": {"Note": "uma nota"}}),
            _marca(2, "kdenlive", "PURPLE", comment="guia"),
            _marca(3, "premiere", metadata=fcp(comment="ver\rde novo")),
            _marca(4, "premiere cor", metadata=fcp(pproColor="4294741314"))])
        self.assertEqual([(m["label"], m["comment"], m["color"]) for m in ir["markers"]], [
            ("resolve", "uma nota", "#3b82f6"), ("kdenlive", "guia", "#a855f7"),
            ("premiere", "ver\nde novo", COR_MARCADOR), ("premiere cor", "", "#428dfc")])


class TitulosOtioTest(unittest.TestCase):
    def test_grafico_do_premiere(self):
        g = _gerador("Graphic", 5, "GraphicAndType", ini=3600, effects=[_grafico("Karin\rFonseca", fundo=True)])
        ir = _ler(_pista("Video", _clipe("v", 0, 2), g, _clipe("w", 0, 1)))
        t = ir["clips"][1]
        self.assertEqual((t["type"], t["text"], t["timeline_start"], t["in"], t["out"]), ("text", "Karin\nFonseca", 2, 0, 5))
        self.assertEqual((t["fontFamily"], t["fontWeight"], t["fontSize"], t["color"], t["opacity"], t["backgroundColor"]),
                         ("Arial", "700", 50, "#ff8000", 0.5, "rgba(63, 63, 63, 0.75)"))
        self.assertEqual(ir["clips"][2]["timeline_start"], 7)
        self.assertNotIn("titulos_ignorados", ir["contagem"])

    def test_posicao_do_premiere_vira_o_centro_da_caixa(self):
        def ler(**k):
            return _ler(_pista("Video", _gerador("Graphic", 5, effects=[_grafico("ABCD", **k)])))["clips"][0]
        meio, esquerda, direita = ler(), ler(alinhar=0, pos=(0.1, 0.5)), ler(alinhar=1, pos=(0.9, 0.5))
        self.assertEqual(meio["posX"], 0)
        self.assertLess(abs(meio["posY"]), 2)  # a linha de base fica pouco abaixo do centro da letra
        self.assertTrue(-40 < esquerda["posX"] < -35, esquerda["posX"])
        self.assertAlmostEqual(direita["posX"], -esquerda["posX"], 1)

    def test_grafico_com_varios_textos_vira_um_titulo_por_camada(self):
        vazia, forma = _grafico(""), {"OTIO_SCHEMA": "Effect.1", "name": "Shape", "metadata": {"fcp_xml": {"parameter": {"name": "Path"}}}}
        ir = _ler(_pista("Video", _gerador("Graphic", 5, effects=[_grafico("Nome"), vazia, forma, _grafico("Cargo", pos=(0.5, 0.9))])))
        self.assertEqual([c["text"] for c in ir["clips"]], ["Nome", "Cargo"])
        otio_import.separar_titulos(ir)
        self.assertEqual(_ler(_pista("Video", _gerador("Graphic", 5, effects=[vazia, forma])))["contagem"], {"titulos_ignorados": 1})

    def test_source_text_ilegivel_usa_o_nome_da_camada(self):
        efeito = _grafico("Cartela")
        efeito["metadata"]["fcp_xml"]["parameter"][0]["value"] = "AAAA"
        self.assertEqual(_ler(_pista("Video", _gerador("Graphic", 5, effects=[efeito])))["clips"][0]["text"], "Cartela")

    def test_gerador_de_texto_do_fcp7(self):
        param = [{"parameterid": k, "value": v} for k, v in (
            ("str", "Fim"), ("fontname", "Georgia"), ("fontsize", "48"), ("fontstyle", "4"), ("fontalign", "1"),
            ("fontcolor", {"alpha": "255", "red": "255", "green": "0", "blue": "16"}), ("origin", {"horiz": "-0.25", "vert": "0.3"}))]
        t = _ler(_pista("Video", _gerador("Text", 5, "Text", {"parameter": param})))["clips"][0]
        self.assertEqual([t[k] for k in ("text", "fontFamily", "fontSize", "fontWeight", "fontStyle", "alignment", "color", "posX", "posY")],
                         ["Fim", "Georgia", 48, "700", "italic", "left", "#ff0010", -25, 30])

    def test_titulo_sem_texto_guarda_o_lugar_desligado(self):
        resolve = {"media_reference": {"OTIO_SCHEMA": "MissingReference.1"}, "metadata": {"Resolve_OTIO": {}}}
        ir = _ler(_pista("Video", _clipe("Text+", 0, 5, **resolve), _clipe("v", 0, 1), _clipe("Adjustment Clip", 0, 5, **resolve),
                         _gerador("test_title", 2, "Slug"), _gerador("Título azul", 2, "Color"), _gerador("Black Video", 2, "Slug")))
        self.assertEqual([(c.get("text"), c["timeline_start"], bool(c.get("disabled")), bool(c.get("conferir"))) for c in ir["clips"]],
                         [("Text+", 0, True, True), (None, 5, False, False), ("test_title", 11, True, True)])
        self.assertEqual(ir["contagem"], {"titulos_ignorados": 3})

    def test_dissolucao_no_titulo_vira_fade_de_opacidade(self):
        trans = {"OTIO_SCHEMA": "Transition.1", "name": "Cross Dissolve", "in_offset": _rt(0.5), "out_offset": _rt(0.5)}
        ir = _ler(_pista("Video", _clipe("v", 0, 4), trans, _gerador("Graphic", 5, effects=[_grafico("Oi")]), trans))
        video, texto = ir["clips"]
        self.assertEqual([(p["time_offset_s"], p["value"]) for p in texto["keyframes"]["opacity"]], [(0, 0), (1, 0.5), (4, 0.5), (5, 0)])
        self.assertEqual(texto["effects"], [])
        self.assertNotIn("transitionId", video["effects"][0])  # sem par: o título não é mídia
        self.assertEqual(ir["contagem"]["transicoes"], 2)

    def test_titulo_dentro_de_sequencia_e_cortado_pela_janela(self):
        composto = {"OTIO_SCHEMA": "Stack.1", "source_range": _faixa(3, 4), "children": [
            _pista("Video", _gerador("Graphic", 5, effects=[_grafico("Oi")]))]}
        t = _ler(_pista("Video", _clipe("v", 0, 1), composto))["clips"][1]
        self.assertEqual((t["timeline_start"], t["in"], t["out"]), (1, 0, 2))

    def test_titulos_misturados_com_video_ganham_pista_de_texto(self):
        g = lambda t, d: _gerador("Graphic", d, effects=[_grafico(t)])
        ir = _ler(_pista("Video", _clipe("v", 0, 2), g("a", 3), nome="V1"), _pista("Video", _clipe("w", 0, 4), g("b", 3), nome="V2"))
        otio_import.separar_titulos(ir)
        self.assertEqual([(t["id"], t["kind"]) for t in ir["tracks"]], [("T1", "text"), ("T2", "text"), ("V2", "video"), ("V1", "video")])
        self.assertEqual({c["text"]: c["track"] for c in ir["clips"] if c.get("type") == "text"}, {"b": "T1", "a": "T2"})
        antes = json.dumps(ir)
        otio_import.separar_titulos(ir)
        self.assertEqual(json.dumps(ir), antes)


def _fcpxml(espinha, recursos="", formato='width="1920" height="1080"'):
    return (f'<fcpxml version="1.11"><resources><format id="r1" frameDuration="1/25s" {formato}/>'
            f'<asset id="a" name="A" start="3600s" duration="100s" hasVideo="1" hasAudio="1" src="file:///m/A.mp4"/>{recursos}'
            f'</resources><library><event><project name="P"><sequence format="r1"><spine>{espinha}</spine></sequence>'
            f'</project></event></library></fcpxml>')


def _title(texto, extra="", estilo='font="Georgia" fontSize="60" fontFace="Bold Italic" fontColor="1 0.5 0 1"', attrs=""):
    return (f'<title offset="0s" duration="4s" {attrs}>{extra}<text><text-style ref="t1">{texto}</text-style></text>'
            f'<text-style-def id="t1"><text-style {estilo}/></text-style-def></title>')


class FinalCutTest(unittest.TestCase):
    def test_marcador_tarefa_e_capitulo(self):
        ir = parse_fcpxml_text(_fcpxml(
            '<gap offset="0s" start="3600s" duration="5s"><marker start="3601s" value="vazio"/></gap>'
            '<asset-clip ref="a" offset="5s" start="3610s" duration="5s"><marker start="3609s" value="cortado"/>'
            '<marker start="3611s" value="nota" note="rever"/><marker start="3612s" value="fazer" completed="0"/>'
            '<marker start="3613s" value="feito" completed="1"/><chapter-marker start="3614s" value="cap"/></asset-clip>'))
        self.assertEqual([(m["label"], m["tempo_s"], m["kind"], m["completed"], m["comment"], m["color"]) for m in ir["markers"]], [
            ("vazio", 1, "standard", False, "", "#3b82f6"), ("nota", 6, "standard", False, "rever", "#3b82f6"),
            ("fazer", 7, "todo", False, "", "#ef4444"), ("feito", 8, "todo", True, "", "#22c55e"),
            ("cap", 9, "standard", False, "", "#f97316")])

    def test_marcador_com_velocidade_reverso_e_composto(self):
        """No Final Cut o marcador já está no tempo do clipe depois da velocidade."""
        for mapa in ('<timept time="0s" value="3600s"/><timept time="10s" value="3620s"/>',
                     '<timept time="0s" value="3620s"/><timept time="10s" value="3600s"/>'):
            ir = parse_fcpxml_text(_fcpxml(f'<asset-clip ref="a" offset="0s" start="2s" duration="5s"><timeMap>{mapa}</timeMap><marker start="3s" value="m"/></asset-clip>'))
            self.assertEqual(_tempos(ir), [("m", 1)])
        comp = ('<media id="c"><sequence format="r1"><spine><asset-clip ref="a" offset="0s" duration="9s">'
                '<marker start="3601s" value="fora"/><marker start="3604s" value="dentro"/></asset-clip></spine></sequence></media>')
        ir = parse_fcpxml_text(_fcpxml('<ref-clip ref="c" offset="0s" start="2s" duration="5s"><marker start="6s" value="composto"/></ref-clip>', comp))
        self.assertEqual(_tempos(ir), [("dentro", 2), ("composto", 4)])

    def test_titulo_conectado(self):
        ir = parse_fcpxml_text(_fcpxml('<asset-clip ref="a" offset="0s" start="3605s" duration="9s">'
                                       + _title("Karin", attrs='lane="1"').replace('offset="0s"', 'offset="3607s"') + '</asset-clip>'))
        t = next(c for c in ir["clips"] if c.get("type") == "text")
        self.assertEqual([t[k] for k in ("text", "track", "timeline_start", "out", "fontFamily", "fontSize", "fontWeight", "fontStyle", "color", "posX", "posY")],
                         ["Karin", "T1", 2, 4, "Georgia", 60, "700", "italic", "#ff8000", 0, 0])
        self.assertEqual([(p["id"], p["kind"]) for p in ir["tracks"]], [("T1", "text"), ("V1", "video"), ("A1", "audio")])

    def test_posicao_e_tamanho_acompanham_o_quadro(self):
        extra = '<param name="Position" value="0 -432"/><adjust-transform position="16 10" scale="1.5 1.5" rotation="10"/>'
        for formato, tamanho in (('width="1920" height="1080"', 60), ('width="3840" height="2160"', 120)):
            t = parse_fcpxml_text(_fcpxml(_title("Oi", extra), formato=formato))["clips"][0]
            self.assertEqual([t[k] for k in ("fontSize", "posX", "posY", "scale", "rotation")], [tamanho, 9, 30, 1.5, -10])

    def test_segundo_texto_vira_subtexto_e_terco_inferior_fica_embaixo(self):
        rec = '<effect id="e" name="Basic Lower Third"/>'
        t = parse_fcpxml_text(_fcpxml(_title("Karin", attrs='ref="e"').replace("<text-style-def", "<text><text-style>Direção</text-style></text><text-style-def"), rec))["clips"][0]
        self.assertEqual((t["text"], t["subtext"], t["textCategory"], t["posY"]), ("Karin", "Direção", "lower_third", 36))

    def test_transicao_no_titulo_vira_fade(self):
        ir = parse_fcpxml_text(_fcpxml('<transition offset="0s" duration="1s"/>' + _title("Oi")))
        self.assertEqual([(p["time_offset_s"], p["value"]) for p in ir["clips"][0]["keyframes"]["opacity"]], [(0, 0), (1, 1)])
        self.assertEqual(ir["contagem"], {"transicoes": 1})

    def test_titulo_vazio_conta_como_perda_e_legenda_vazia_nao(self):
        ir = parse_fcpxml_text(_fcpxml('<title offset="0s" duration="1s"/><asset-clip ref="a" offset="1s" duration="5s"><caption lane="1" offset="3600s" duration="2s"/></asset-clip>'))
        self.assertEqual(ir["contagem"], {"titulos_ignorados": 1})
        self.assertFalse([c for c in ir["clips"] if c.get("type") == "text"])

    @staticmethod
    def _caption(texto, ini, dur=2, idioma="en", lugar="bottom", attrs=""):
        return (f'<caption lane="1" offset="{ini}s" start="3600s" duration="{dur}s" role="iTT?captionFormat=ITT.{idioma}" {attrs}>'
                f'<text placement="{lugar}"><text-style ref="s">{texto}</text-style></text></caption>')

    def test_legenda_no_tempo_da_timeline_e_no_formato_do_editor(self):
        ir = parse_fcpxml_text(_fcpxml(
            '<asset-clip ref="a" offset="5s" start="3610s" duration="9s">' + self._caption("Olá", 3611, idioma="pt-BR")
            + self._caption("Em cima", 3614, idioma="pt-BR", lugar="top", attrs='enabled="0"') + '</asset-clip>' + _title("Karin")))
        a, b = [c for c in ir["clips"] if c.get("legenda")]
        self.assertEqual([a[k] for k in ("text", "timeline_start", "out", "track", "textCategory", "posY", "fontSize", "strokeWidth")],
                         ["Olá", 6, 2, "T1", "subtitle", 42, 44, 3])
        self.assertEqual((a["legenda"]["idioma"], a["legenda"]["origem"], a["legenda"]["fonte"]), ("pt-BR", "importada", None))
        self.assertEqual((b["timeline_start"], b["posY"], b["legenda"]["posicao"], b["disabled"]), (9, -42, "topo", True))
        self.assertEqual([(p["id"], p["name"]) for p in ir["tracks"] if p["kind"] == "text"], [("T1", "Legendas"), ("T2", "Títulos 1")])

    def test_uma_pista_por_idioma_e_so_a_maior_visivel(self):
        ir = parse_fcpxml_text(_fcpxml('<asset-clip ref="a" offset="0s" duration="30s">' + self._caption("Hi", 3601)
                                       + "".join(self._caption(f"Oi {i}", 3601 + 3 * i, idioma="pt-BR") for i in range(2)) + '</asset-clip>'))
        self.assertEqual([(p["name"], p.get("hidden", False)) for p in ir["tracks"] if p["kind"] == "text"],
                         [("Legendas", False), ("Legendas (en)", True)])
        self.assertIn("en entram em pista oculta", " ".join(ir["warnings"]))

    def test_legenda_dentro_de_composto_e_cortada_e_nao_duplica(self):
        comp = ('<media id="c"><sequence format="r1"><spine><asset-clip ref="a" offset="0s" duration="20s">'
                + self._caption("fora", 3600, 1) + self._caption("dentro", 3603, 4) + '</asset-clip></spine></sequence></media>')
        ref = '<ref-clip ref="c" lane="{}" offset="0s" start="2s" duration="3s" srcEnable="{}"/>'
        ir = parse_fcpxml_text(_fcpxml('<gap offset="0s" duration="9s">' + ref.format(1, "video") + ref.format(-1, "audio") + '</gap>', comp))
        self.assertEqual([(c["text"], c["timeline_start"], c["out"]) for c in ir["clips"] if c.get("legenda")], [("dentro", 1, 2)])


class GravacaoTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="capiau_marcadores_"))
        self.db_antigo, CONFIG.DB_PATH = CONFIG.DB_PATH, self.dir / "t.db"
        init_db(CONFIG.DB_PATH)
        self.proj = add_project("P", "", "")
        add_video(project_id=self.proj, filename="v.mp4", filepath=str(self.dir / "v.mp4"), file_hash="h", video_type="broll", duration=100.0, fps=25.0)

    def tearDown(self):
        CONFIG.DB_PATH = self.db_antigo
        shutil.rmtree(self.dir, ignore_errors=True)

    def _ir(self):
        """IR como a de um leitor novo (o do .kdenlive): título na pista de vídeo e guias em `markers`."""
        return {"name": "K", "fps": 25.0, "width": 1920, "height": 1080, "warnings": [], "contagem": {},
                "tracks": [{"id": "V1", "name": "Vídeo 1", "kind": "video", "order": 1}],
                "clips": [{"media_path": "/m/v.mp4", "media_name": "v.mp4", "in": 0.0, "out": 5.0, "track": "V1",
                           "timeline_start": 0.0, "still": False, "effects": [], "source_name": "v"},
                          titulo("Cartela", "V1", 5, 3, posX=0, posY=10), {**titulo("Vazio", "V1", 9, 1), "conferir": True, "disabled": True}],
                "markers": [marcador(4, "guia", "nota", "#22c55e"), marcador(1.5, tarefa=True)]}

    def _importar(self, ir):
        with get_db() as conn:
            r = otio_import.import_timeline_from_ir(conn, self.proj, ir, manter_offline=True)
        with get_db() as conn:
            return r, ProjectRepository.get_timeline(conn, r["timeline_id"])

    def test_grava_onde_o_editor_le_e_o_editor_abre_e_salva_igual(self):
        r, linha = self._importar(self._ir())
        self.assertEqual(r["markers"], 2)
        gravados = json.loads(linha["ui_state_json"])["markers"]
        self.assertEqual([(m["frame"], m["label"], m["comment"], m["color"], m["kind"]) for m in gravados],
                         [(38, "Marcador 1", "", COR_MARCADOR, "todo"), (100, "guia", "nota", "#22c55e", "standard")])
        textos = [c for c in linha["sequence"]["clips"] if c["type"] == "text"]
        self.assertEqual([(c["text"], c["track"], bool(c.get("disabled"))) for c in textos], [("Cartela", "T1", False), ("Vazio", "T1", True)])
        self.assertFalse([k for c in textos for k in c if k == "conferir" or k.startswith("_")])
        self.assertEqual({t["id"]: t["kind"] for t in linha["sequence"]["tracks"]}, {"AI": "ai", "T1": "text", "V1": "video"})
        # Ida e volta pelo código do próprio editor
        (self.dir / "linha.json").write_text(json.dumps(linha), encoding="utf-8")
        saida = subprocess.run(["node", str(RAIZ / "tests" / "apoio_reabrir_timeline.mjs"), str(self.dir / "linha.json")],
                               capture_output=True, text=True, encoding="utf-8", timeout=60)
        self.assertEqual(saida.returncode, 0, saida.stderr[-1500:])
        volta = json.loads(saida.stdout.strip().splitlines()[-1])
        self.assertEqual(volta["markers"], gravados)
        chaves = ("text", "track", "in", "out", "timeline_start", "posX", "posY", "fontSize")
        self.assertEqual([[c.get(k) for k in chaves] for c in volta["textos"]], [[c.get(k) for k in chaves] for c in textos])
        self.assertTrue(volta["textos"][1]["disabled"])

    @unittest.skipUnless(_WORKER.exists(), "venv de exportação ausente")
    def test_otio_exportado_pelo_talho_volta_com_o_mesmo_titulo(self):
        ir = self._ir()
        ir["clips"][1] = titulo("Karin", "V1", 5, 3, "Direção", posX=-20.5, posY=33, fontSize=72, color="#ff0010",
                                alignment="left", backgroundColor="rgba(0, 0, 0, 0.5)", opacity=0.8)
        r, linha = self._importar(ir)
        with mock.patch.object(otio_export, "_resolve_worker_python", return_value=_WORKER), \
                mock.patch.object(CONFIG, "EXPORTS_DIR", self.dir):
            volta = otio_import.read_timeline_file_to_ir(otio_export.export_timeline_file(r["timeline_id"], "otio"))
        antes = [c for c in linha["sequence"]["clips"] if c["type"] == "text" and not c.get("disabled")]
        depois = [c for c in volta["clips"] if c.get("type") == "text"]
        chaves = ["text", "subtext", "track", "timeline_start", "out", *ESTILO_TITULO]
        self.assertEqual([[c[k] for k in chaves] for c in depois], [[c[k] for k in chaves] for c in antes])
        self.assertEqual(len(volta["clips"]), 2)

    def _exportar(self, timeline_id, formato):
        with mock.patch.object(otio_export, "_resolve_worker_python", return_value=_WORKER), \
                mock.patch.object(CONFIG, "EXPORTS_DIR", self.dir):
            return otio_export.export_timeline_file(timeline_id, formato)

    @unittest.skipUnless(_WORKER.exists(), "venv de exportação ausente")
    def test_marcadores_saem_no_otio_e_no_xml_e_voltam_iguais(self):
        ir = self._ir()
        ir["markers"] = [marcador(1.52, "cor própria", "nota <1> & ação", "#123456"), marcador(4, "feito", "", "#22c55e", True, True)]
        r, _ = self._importar(ir)
        arq = self._exportar(r["timeline_id"], "otio")
        cru = json.loads(arq.read_text(encoding="utf-8"))["tracks"]["markers"]
        self.assertEqual([(m["name"], m["comment"], m["marked_range"]["start_time"]["value"]) for m in cru],
                         [("cor própria", "nota <1> & ação", 38), ("feito", "", 100)])
        self.assertEqual(cru[1]["color"], "GREEN")
        with get_db() as conn:  # os dois sentidos completos: arquivo → banco → arquivo → banco
            r2 = otio_import.import_timeline_file(conn, self.proj, arq)
        campos = ("frame", "label", "comment", "color", "kind", "completed")
        with get_db() as conn:
            antes, depois = [[[m[k] for k in campos] for m in json.loads(ProjectRepository.get_timeline(conn, i)["ui_state_json"])["markers"]]
                             for i in (r["timeline_id"], r2["timeline_id"])]
        self.assertEqual(depois, antes)
        # O .xml não tem marcador de tarefa; nome, comentário, cor e quadro vão
        with mock.patch.object(otio_export, "_resolve_worker_python", return_value=_WORKER):
            xml = otio_import.read_timeline_file_to_ir(self._exportar(r["timeline_id"], "xml"))
        self.assertEqual([(m["tempo_s"], m["label"], m["comment"], m["color"]) for m in xml["markers"]],
                         [(1.52, "cor própria", "nota <1> & ação", "#123456"), (4, "feito", "", "#22c55e")])
        t = next(c for c in xml["clips"] if c.get("type") == "text")  # antes, um título impedia a exportação do .xml
        self.assertEqual([t[k] for k in ("text", "timeline_start", "out", "posX", "posY", "fontSize", "fontFamily", "fontWeight", "color")],
                         ["Cartela", 5, 3, 0, 10, 36, "Outfit", "700", "#ffffff"])

    @unittest.skipUnless(_WORKER.exists(), "venv de exportação ausente")
    def test_xml_exportado_traz_o_par_inteiro(self):
        """O par vídeo + áudio, igual no trecho e na mídia, saía com um dos dois vazio."""
        ir = self._ir()
        ir["tracks"].append({"id": "A1", "name": "Áudio 1", "kind": "audio", "order": 2})
        ir["clips"] = [{**ir["clips"][0], "track": p, "timeline_start": t} for p in ("V1", "A1") for t in (0.0, 5.0)]
        with mock.patch.object(otio_export, "_resolve_worker_python", return_value=_WORKER):
            volta = otio_import.read_timeline_file_to_ir(self._exportar(self._importar(ir)[0]["timeline_id"], "xml"))
        self.assertEqual(sorted((c["track"], c["timeline_start"], c["in"], c["out"]) for c in volta["clips"]),
                         [("A1", 0, 0, 5), ("A1", 5, 0, 5), ("V1", 0, 0, 5), ("V1", 5, 0, 5)])

    @unittest.skipUnless(_WORKER.exists(), "venv de exportação ausente")
    def test_espacos_nao_acumulam_atraso_no_otio(self):
        """Cada espaço era truncado: em 24 qps, dez legendas já saíam vários quadros antes da hora."""
        ir = {**self._ir(), "fps": 24.0}
        ir["clips"] = [titulo(f"t{i}", "V1", (7 + 50 * i) / 24, 31 / 24) for i in range(10)]
        volta = otio_import.read_timeline_file_to_ir(self._exportar(self._importar(ir)[0]["timeline_id"], "otio"))
        self.assertEqual([(round(c["timeline_start"] * 24, 3), round(c["out"] * 24, 3)) for c in volta["clips"]], [(7 + 50 * i, 31) for i in range(10)])

    @unittest.skipUnless(_WORKER.exists(), "venv de exportação ausente")
    def test_texto_por_cima_nao_apaga_o_video_no_edl(self):
        ir = self._ir()
        ir["clips"][1] = titulo("Por cima", "V1", 1, 2)
        edl = self._exportar(self._importar(ir)[0]["timeline_id"], "edl").read_text(encoding="utf-8")
        self.assertIn("00:00:00:00 00:00:05:00 00:00:00:00 00:00:05:00", edl)
        self.assertNotIn("Por cima", edl)

    def test_marcador_preso_acompanha_o_clipe_e_estado_estranho_nao_quebra(self):
        estado = json.dumps({"markers": [{"frame": 10, "label": "m", "clipId": "c1", "offsetFrame": 5, "color": "rgb(1,2,3)"}, None]})
        m, = mt.marcadores_para_otio(estado, [{"id": "c1", "timeline_start": 4.0}], 25)
        self.assertEqual((m["quadro"], m["cor"], m["comentario"]), (105, "CYAN", ""))
        self.assertEqual(mt.marcadores_para_otio(estado, [], 25)[0]["quadro"], 10)
        for vazio in (None, "", "{", "[]", "{}"):
            self.assertEqual(mt.marcadores_para_otio(vazio, [], 25), [])

    @unittest.skipUnless(_WORKER.exists(), "venv de exportação ausente")
    def test_legenda_importada_salva_reabre_e_volta_pelo_otio(self):
        ir = parse_fcpxml_text(_fcpxml('<asset-clip ref="a" offset="0s" duration="9s">' + FinalCutTest._caption("Oi\nvocê", 3601, idioma="pt")
                                       + FinalCutTest._caption("Olá", 3604, idioma="pt") + FinalCutTest._caption("Hi", 3601) + '</asset-clip>'))
        r, linha = self._importar(ir)
        def textos(clipes):
            return [[c[k] for k in ("text", "track", "timeline_start", "out", "posY", "strokeWidth", "legenda")] for c in clipes if c["type"] == "text"]
        original = textos(linha["sequence"]["clips"])
        self.assertEqual([t["id"] for t in linha["sequence"]["tracks"] if t.get("hidden")], ["T2"])
        (self.dir / "linha.json").write_text(json.dumps(linha), encoding="utf-8")
        saida = subprocess.run(["node", str(RAIZ / "tests" / "apoio_reabrir_timeline.mjs"), str(self.dir / "linha.json")],
                               capture_output=True, text=True, encoding="utf-8", timeout=60)
        self.assertEqual(textos(json.loads(saida.stdout.strip().splitlines()[-1])["textos"]), original)
        srt = generate_srt(linha["sequence"], 25.0)
        self.assertIn("00:00:01,000 --> 00:00:03,000\nOi\nvocê", srt)
        self.assertNotIn("Hi", srt)  # o idioma oculto não se mistura no arquivo
        volta = otio_import.read_timeline_file_to_ir(self._exportar(r["timeline_id"], "otio"))
        self.assertEqual(sorted(textos([{"type": "", **c} for c in volta["clips"]]), key=str), sorted(original, key=str))
        self.assertEqual([t["id"] for t in volta["tracks"] if t.get("hidden")], ["T2"])

    def test_sem_marcador_nao_grava_estado_de_tela(self):
        self.assertIsNone(self._importar({**self._ir(), "markers": []})[1]["ui_state_json"])

    def test_conferencia_conta_pela_ir(self):
        arq = self.dir / "x.otio"
        arq.write_text(json.dumps(_doc(
            _pista("Video", _clipe("v", 0, 5), _gerador("Graphic", 2, effects=[_grafico("Oi")]), _gerador("Title 01", 2, "Slug")),
            marcas=[_marca(1), _marca(2)])), encoding="utf-8")
        with get_db() as conn:
            r = otio_import.analisar_timeline_file(conn, self.proj, arq)
        self.assertEqual(r["contagem"], {"marcadores": 2, "titulos": 1, "titulos_sem_texto": 1})
        self.assertIn("conferir", [b[2] for p in r["miniatura"] for b in p["blocos"]])


class TipografiaTest(unittest.TestCase):
    def test_nome_postscript(self):
        def ler(n):
            e = mt._familia_postscript(n)
            return e.get("fontFamily"), e["fontWeight"], e["fontStyle"]
        self.assertEqual(ler("MinionPro-Regular"), ("Minion Pro", "400", "normal"))
        self.assertEqual(ler("OpenSans-SemiBoldItalic"), ("Open Sans", "600", "italic"))
        self.assertEqual(ler("TimesNewRomanPS-BoldMT"), ("Times New Roman", "700", "normal"))
        self.assertEqual(ler("ArialMT"), ("Arial", "400", "normal"))


if __name__ == "__main__":
    unittest.main()
