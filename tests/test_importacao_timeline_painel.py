"""Painéis Abrir e Importar timeline: resumo da listagem, conferência, offline e religação."""
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from src.config import CONFIG
from src.db.connection import get_db
from src.db.operations import add_project, add_video
from src.db.repositories.projects import ProjectRepository
from src.db.schema import init_db
from src.export import otio_export, otio_import
from src.export.fcpxml_import import parse_fcpxml_text
from src.services.timeline_resumo import resumir_sequencia

TC = 886032  # 10:15:18:00 a 24 qps, o timecode da câmera no 1º quadro
_WORKER = Path(os.getenv("CAPIAU_TEST_WORKER_PYTHON") or otio_export._DEFAULT_WORKER_PYTHON)

EDL = """TITLE: Corte Resolve
FCM: NON-DROP FRAME

001  A001C003 V     C        10:15:20:00 10:15:25:00 01:00:00:00 01:00:05:00
* FROM CLIP NAME: C0003.MP4

002  A001C004 V     C        10:20:00:00 10:20:04:00 01:00:05:00 01:00:09:00
* FROM CLIP NAME: C0004.MP4
"""
_TAXA = "<rate><timebase>24</timebase><ntsc>FALSE</ntsc></rate>"


def _clipitem(n, nome, ini, fim, ent, sai, tc):
    return (f'<clipitem id="c{n}"><name>{nome}</name><duration>2400</duration>{_TAXA}<start>{ini}</start>'
            f'<end>{fim}</end><in>{ent}</in><out>{sai}</out><file id="f{n}"><name>{nome}</name>'
            f'<pathurl>file://localhost/F%3a/Brutos/{nome}</pathurl>{_TAXA}<duration>2400</duration>'
            f'<timecode>{_TAXA}<frame>{tc}</frame><displayformat>NDF</displayformat></timecode>'
            f'<media><video/></media></file></clipitem>')


XML = (f'<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE xmeml><xmeml version="4"><sequence id="s1">'
       f'<name>Corte Premiere</name><duration>240</duration>{_TAXA}<media><video><format>'
       f'<samplecharacteristics><width>3840</width><height>2160</height>{_TAXA}</samplecharacteristics></format>'
       f'<track>{_clipitem(1, "C0003.MP4", 0, -1, 48, 180, TC)}<transitionitem><start>108</start><end>132</end>'
       f'<alignment>center</alignment>{_TAXA}<effect><name>Cross Dissolve</name><effectid>Cross Dissolve</effectid>'
       f'<effecttype>transition</effecttype><mediatype>video</mediatype></effect></transitionitem>'
       f'{_clipitem(2, "C0004.MP4", -1, 240, 0, 132, 892800)}</track></video></media></sequence></xmeml>')


def _rt(v):
    return {"OTIO_SCHEMA": "RationalTime.1", "rate": 24.0, "value": v}


def _faixa(ini, dur):
    return {"OTIO_SCHEMA": "TimeRange.1", "start_time": _rt(ini), "duration": _rt(dur)}


def _clipe(nome, ini, dur, url=None, inicio=0, **extra):
    ref = {"OTIO_SCHEMA": "ExternalReference.1", "target_url": url, "available_range": _faixa(inicio, 2400)} \
        if url else {"OTIO_SCHEMA": "MissingReference.1"}
    return {"OTIO_SCHEMA": "Clip.2", "name": nome, "source_range": _faixa(ini, dur),
            "media_references": {"DEFAULT_MEDIA": ref}, "active_media_reference_key": "DEFAULT_MEDIA", **extra}


def _transicao(a, b, nome="Cross Dissolve"):
    return {"OTIO_SCHEMA": "Transition.1", "name": nome, "transition_type": "SMPTE_Dissolve",
            "in_offset": _rt(a), "out_offset": _rt(b)}


def _doc(*pistas, **meta):
    return {"OTIO_SCHEMA": "Timeline.1", "name": "Doc", "metadata": meta, "tracks": {
        "OTIO_SCHEMA": "Stack.1", "children": [
            {"OTIO_SCHEMA": "Track.1", "kind": k, "name": "", "children": itens} for k, itens in pistas]}}


class LeituraTest(unittest.TestCase):
    def _ir(self, *itens, kind="Video", **meta):
        return otio_import.parse_otio_dict_to_ir(_doc((kind, list(itens)), **meta))

    def test_timecode_da_camera_vira_tempo_do_arquivo(self):
        c = self._ir(_clipe("a", TC + 48, 120, "F:/a.mp4", TC))["clips"][0]
        self.assertAlmostEqual(c["in"], 2.0)
        self.assertAlmostEqual(c["out"], 7.0)
        self.assertNotIn("tc_absoluto", c)

    def test_entrada_relativa_com_inicio_em_timecode_nao_fica_negativa(self):
        c = self._ir(_clipe("a", 48, 120, "F:/a.mp4", TC))["clips"][0]
        self.assertAlmostEqual(c["in"], 2.0)

    def test_clipe_sem_referencia_mantem_a_posicao_dos_seguintes(self):
        clips = self._ir(_clipe("a", 0, 120, "F:/a.mp4"), _clipe("perdido.mov", 0, 120),
                         _clipe("b", 0, 24, "F:/b.mp4"))["clips"]
        self.assertEqual([c["timeline_start"] for c in clips], [0.0, 5.0, 10.0])
        self.assertEqual(clips[1]["media_name"], "perdido.mov")

    def test_gerador_externo_fica_de_fora_mas_ocupa_o_tempo(self):
        titulo = _clipe("t", 0, 48)
        titulo["media_references"]["DEFAULT_MEDIA"] = {"OTIO_SCHEMA": "GeneratorReference.1"}
        ir = self._ir(titulo, _clipe("b", 0, 24, "F:/b.mp4"))
        self.assertEqual([c["timeline_start"] for c in ir["clips"]], [2.0])
        self.assertEqual(ir["contagem"]["titulos_ignorados"], 1)

    def test_titulo_exportado_pelo_talho_volta_como_texto(self):
        item = _clipe("Title: Oi", 0, 48, metadata={"capiau": {"type": "text", "text": "Oi", "subtext": ""}})
        ir = self._ir(item)
        self.assertEqual((ir["clips"][0]["type"], ir["clips"][0]["text"]), ("text", "Oi"))
        self.assertEqual(ir["tracks"][0]["kind"], "text")

    def test_dissolucao_vira_par_com_o_mesmo_id(self):
        a, b = self._ir(_clipe("a", 0, 120, "F:/a.mp4"), _transicao(12, 6), _clipe("b", 24, 120, "F:/b.mp4"))["clips"]
        sai, entra = a["effects"][0], b["effects"][0]
        self.assertEqual((sai["side"], sai["duration_s"]), ("out", 0.5))
        self.assertEqual((entra["side"], entra["duration_s"]), ("in", 0.25))
        self.assertEqual(sai["transitionId"], entra["transitionId"])
        self.assertEqual(sai["transitionType"], "video_cross_dissolve")
        self.assertEqual(b["timeline_start"], 5.0)

    def test_transicao_no_corte_nunca_tem_metade_zero(self):
        a, _ = self._ir(_clipe("a", 0, 120, "F:/a.mp4"), _transicao(0, 24), _clipe("b", 0, 120, "F:/b.mp4"))["clips"]
        self.assertAlmostEqual(a["effects"][0]["duration_s"], 1 / 24, places=5)

    def test_transicao_ao_lado_do_vazio_vira_fade_simples(self):
        gap = {"OTIO_SCHEMA": "Gap.1", "source_range": _faixa(0, 24)}
        c = self._ir(gap, _transicao(0, 24, "Dip to Black"), _clipe("a", 0, 120, "F:/a.mp4"))["clips"][0]
        self.assertEqual((c["effects"][0]["side"], c["effects"][0]["duration_s"]), ("in", 1.0))
        self.assertNotIn("transitionId", c["effects"][0])

    def test_velocidade_reverso_e_efeitos_ignorados(self):
        ir = self._ir(_clipe("a", 0, 48, "F:/a.mp4", effects=[
            {"OTIO_SCHEMA": "LinearTimeWarp.1", "time_scalar": -2.0}, {"OTIO_SCHEMA": "Effect.1"}]),
            _clipe("b", 0, 24, "F:/b.mp4", enabled=False))
        a, b = ir["clips"]
        self.assertEqual((a["speed"], a["reverse"], a["out"]), (2.0, True, 4.0))
        self.assertEqual(b["timeline_start"], 2.0)
        self.assertTrue(b["disabled"])
        self.assertEqual(ir["contagem"]["efeitos_ignorados"], 1)

    def test_resolucao_do_xml_do_premiere(self):
        fmt = {"samplecharacteristics": {"width": "3840", "height": "2160"}}
        ir = self._ir(_clipe("a", 0, 24, "F:/a.mp4"), fcp_xml={"media": {"video": {"format": fmt}}})
        self.assertEqual((ir["width"], ir["height"]), (3840, 2160))


    def test_audio_fica_embaixo_do_video_nas_duas_convencoes(self):
        def ordem(*tipos):
            doc = _doc(*[(k, [_clipe("a", 0, 24, "F:/a.mp4")]) for k, _ in tipos])
            for pista, (_, nome) in zip(doc["tracks"]["children"], tipos):
                pista["name"] = nome
            return [t["id"] for t in otio_import.parse_otio_dict_to_ir(doc)["tracks"]]
        V, A = "Video", "Audio"
        self.assertEqual(ordem((V, "V1"), (V, "V2"), (A, "A1"), (A, "A2")), ["V2", "V1", "A1", "A2"])  # Premiere
        self.assertEqual(ordem((A, "A2 x"), (A, "A1 x"), (V, "V1 x"), (V, "V2 x")), ["V2", "V1", "A1", "A2"])  # Talho

    def test_pista_sem_nome_nao_repete_o_id(self):
        self.assertEqual(self._ir(_clipe("a", 0, 24, "F:/a.mp4"), kind="Audio")["tracks"][0]["name"], "Áudio 1")


def _fcpxml(espinha, seq='tcStart="0s"', recursos=""):
    return (f'<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE fcpxml><fcpxml version="1.11"><resources>'
            f'<format id="r1" frameDuration="1001/24000s" width="3840" height="2160"/>'
            f'<asset id="a" name="C0003" start="36918s" duration="100s" hasVideo="1" hasAudio="1" format="r1">'
            f'<media-rep kind="original-media" src="file:///Volumes/HD/Meus%20Brutos/C0003.MP4"/></asset>'
            f'<asset id="b" name="C0004" start="0s" duration="100s" hasVideo="1" src="file:///Volumes/HD/C0004.MP4"/>'
            f'<asset id="m" name="trilha" start="0s" duration="300s" hasAudio="1" src="file:///Volumes/HD/trilha.wav"/>'
            f'{recursos}</resources><library><event name="E"><project name="Filme"><sequence format="r1" {seq}>'
            f'<spine>{espinha}</spine></sequence></project></event></library></fcpxml>')


class FinalCutTest(unittest.TestCase):
    def _ler(self, *a, **k):
        ir = parse_fcpxml_text(_fcpxml(*a, **k))
        return ir, [(c["track"], c["media_name"], round(c["timeline_start"], 3), round(c["in"], 3), round(c["out"], 3))
                    for c in ir["clips"]]

    def test_sequencia_principal_conectados_e_formato(self):
        ir, c = self._ler('<asset-clip ref="a" offset="0s" start="36920s" duration="5s">'
                          '<asset-clip ref="b" lane="1" offset="36922s" start="10s" duration="2s"/>'
                          '<asset-clip ref="m" lane="-1" offset="36920s" duration="9s"/></asset-clip>'
                          '<gap offset="5s" duration="1s"/><asset-clip ref="b" offset="6s" duration="3s" enabled="0"/>')
        self.assertEqual(c, [("V1", "C0003.MP4", 0, 2, 7), ("A1", "C0003.MP4", 0, 2, 7), ("V2", "C0004.MP4", 2, 10, 12),
                             ("A2", "trilha.wav", 0, 0, 9), ("V1", "C0004.MP4", 6, 0, 3)])
        self.assertEqual([t["id"] for t in ir["tracks"]], ["V2", "V1", "A1", "A2"])
        self.assertEqual((ir["name"], ir["fps"], ir["width"]), ("Filme", 23.976, 3840))
        self.assertEqual(ir["clips"][0]["media_path"], "/Volumes/HD/Meus Brutos/C0003.MP4")
        self.assertTrue(ir["clips"][-1]["disabled"])

    def test_resolve_comeca_em_uma_hora(self):
        _, c = self._ler('<asset-clip ref="b" offset="3600/1s" duration="5s"/><asset-clip ref="b" offset="3605/1s" start="20s" duration="5s"/>',
                         seq='tcStart="3600/1s"')
        self.assertEqual([x[2:4] for x in c], [(0, 0), (5, 20)])

    def test_transicao_velocidade_e_titulo(self):
        ir, c = self._ler('<asset-clip ref="a" offset="0s" start="36920s" duration="5s"/>'
                          '<transition name="Cross Dissolve" offset="4.5s" duration="1s"/>'
                          '<asset-clip ref="b" offset="5s" start="0s" duration="4s"><timeMap><timept time="0s" value="0s"/>'
                          '<timept time="4s" value="8s"/></timeMap><filter-video ref="x"/></asset-clip><title offset="9s" duration="2s"/>')
        a, b = [k for k in ir["clips"] if k["track"] == "V1"]
        self.assertEqual((a["effects"][0]["side"], b["effects"][0]["side"], b["effects"][0]["duration_s"]), ("out", "in", 0.5))
        self.assertEqual(a["effects"][0]["transitionId"], b["effects"][0]["transitionId"])
        self.assertEqual((b["speed"], b["out"]), (2.0, 8.0))
        self.assertEqual(ir["contagem"], {"transicoes": 1, "efeitos_ignorados": 1, "titulos_ignorados": 1})

    def test_reverso_usa_o_trecho_certo(self):
        ir, c = self._ler('<asset-clip ref="b" offset="0s" duration="4s"><timeMap><timept time="0s" value="10s"/>'
                          '<timept time="10s" value="0s"/></timeMap></asset-clip>')
        self.assertEqual((c[0][3:], ir["clips"][0]["reverse"]), ((6, 10), True))

    def test_composto_sincronizado_e_multicam_sao_abertos(self):
        rec = ('<media id="comp"><sequence format="r1"><spine><asset-clip ref="b" offset="0s" start="0s" duration="6s"/>'
               '<asset-clip ref="b" offset="6s" start="50s" duration="6s"/></spine></sequence></media>'
               '<media id="multi"><multicam format="r1"><mc-angle angleID="1"><asset-clip ref="b" offset="0s" duration="60s"/></mc-angle>'
               '<mc-angle angleID="2"><asset-clip ref="m" offset="0s" duration="60s"/></mc-angle></multicam></media>')
        _, c = self._ler('<ref-clip ref="comp" offset="0s" start="4s" duration="4s"/>'
                         '<sync-clip offset="4s" duration="3s"><asset-clip ref="b" offset="0s" start="1s" duration="3s"/>'
                         '<asset-clip ref="m" lane="-1" offset="1s" start="7s" duration="3s"/></sync-clip>'
                         '<mc-clip ref="multi" offset="7s" start="10s" duration="5s"><mc-source angleID="1" srcEnable="video"/>'
                         '<mc-source angleID="2" srcEnable="audio"/></mc-clip>', recursos=rec)
        self.assertIn(("V1", "C0004.MP4", 0, 4, 6), c)
        self.assertIn(("V1", "C0004.MP4", 2, 50, 52), c)
        self.assertIn(("V1", "C0004.MP4", 7, 10, 15), c)
        self.assertEqual([x[1:] for x in c if x[1] == "trilha.wav"], [("trilha.wav", 5, 7, 9), ("trilha.wav", 7, 10, 15)])

    def test_clip_com_video_e_audio_internos_nao_duplica_o_som(self):
        for lane in ("", 'lane="-1" '):
            _, c = self._ler(f'<clip offset="0s" start="3s" duration="4s"><video ref="b" offset="0s" duration="60s">'
                             f'<audio ref="m" {lane}offset="0s" duration="60s"/></video></clip>')
            self.assertEqual(c, [("V1", "C0004.MP4", 0, 3, 7), ("A1", "trilha.wav", 0, 3, 7)])

    def test_arquivos_ruins_dizem_o_motivo(self):
        for texto, trecho in (("<fcpxml", "corrompido"), ("<xmeml/>", "não é um .fcpxml"),
                              ('<fcpxml version="1.9"/>', "nenhum projeto"),
                              ('<!DOCTYPE fcpxml [<!ENTITY a "b">]><fcpxml/>', "entidades")):
            with self.assertRaisesRegex(ValueError, trecho):
                parse_fcpxml_text(texto)


class ResumoTest(unittest.TestCase):
    def test_duracao_miniatura_e_offline(self):
        r = resumir_sequencia({"tracks": [{"id": "V1", "kind": "video", "order": 2}, {"id": "V2", "kind": "video", "order": 1}],
                               "clips": [{"track": "V1", "in": 0, "out": 8, "timeline_start": 0},
                                         {"track": "V2", "in": 0, "out": 4, "speed": 2, "timeline_start": 8, "offline": True}]})
        self.assertEqual((r["duracao_s"], r["offline_count"]), (10.0, 1))
        self.assertEqual([p["id"] for p in r["miniatura"]], ["V2", "V1"])
        self.assertEqual(r["miniatura"][0]["blocos"], [[800, 1000, "offline"]])

    def test_dados_ruins_nao_derrubam(self):
        self.assertEqual(resumir_sequencia({"clips": [None, {"in": "x"}], "tracks": None})["miniatura"], [])


class BancoTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="capiau_painel_import_"))
        self.db_antigo, CONFIG.DB_PATH = CONFIG.DB_PATH, self.dir / "t.db"
        init_db(CONFIG.DB_PATH)
        self.proj = add_project("P", "", "")
        self.v3 = self._video("C0003.MP4", "D:/novo/C0003.MP4")

    def tearDown(self):
        CONFIG.DB_PATH = self.db_antigo
        shutil.rmtree(self.dir, ignore_errors=True)

    def _video(self, nome, caminho, proj=None):
        return add_video(project_id=proj or self.proj, filename=nome, filepath=caminho,
                         file_hash=caminho, video_type="broll", duration=100.0, fps=24.0)

    def _arquivo(self, conteudo, nome="corte.otio"):
        p = self.dir / nome
        p.write_text(conteudo if isinstance(conteudo, str) else json.dumps(conteudo), encoding="utf-8")
        return p

    def _analisar(self, arq, **k):
        with get_db() as conn:
            return otio_import.analisar_timeline_file(conn, self.proj, arq, **k)

    def _importar(self, arq, **k):
        with get_db() as conn:
            r = otio_import.import_timeline_file(conn, self.proj, arq, manter_offline=True, **k)
        with get_db() as conn:
            return r, ProjectRepository.get_timeline(conn, r["timeline_id"])["sequence"]["clips"]

    def _doc_basico(self):
        v = [_clipe("C0003", 48, 120, "F:/x/C0003.MP4"), _clipe("C0004", 0, 120, "F:/x/C0004.MP4")]
        return _doc(("Audio", [dict(c) for c in v]), ("Video", v))

    def test_analisar_nao_grava_e_ordena_o_que_falta_primeiro(self):
        r = self._analisar(self._arquivo(self._doc_basico()))
        self.assertEqual([(m["nome"], m["estado"], m["clipes"]) for m in r["midias"]],
                         [("C0004.MP4", "ausente", 2), ("C0003.MP4", "nome", 2)])
        self.assertEqual((r["clipes"], r["pistas"], r["offline_count"]), (4, 2, 2))
        with get_db() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM timeline").fetchone()[0], 0)

    def test_nome_repetido_nao_e_escolhido_sozinho(self):
        self._video("C0003.MP4", "D:/outra/C0003.MP4")
        r = self._analisar(self._arquivo(self._doc_basico()))
        self.assertEqual({m["nome"]: m["estado"] for m in r["midias"]}["C0003.MP4"], "ambiguo")

    def test_offline_entra_na_posicao_e_religa_depois(self):
        r, clips = self._importar(self._arquivo(self._doc_basico()))
        self.assertEqual((r["clips_imported"], r["clips_offline"]), (4, 2))
        off = [c for c in clips if c.get("offline")]
        self.assertEqual({(c["name"], c["video_id"], c["timeline_start"]) for c in off}, {("C0004.MP4", None, 5.0)})
        # vídeo e áudio do mesmo trecho nascem vinculados, inclusive offline
        self.assertEqual(len({c["link_id"] for c in clips}), 2)
        self.assertNotIn(None, {c["link_id"] for c in clips})

        novo = self._video("C0004.MP4", "D:/novo/C0004.MP4")
        with get_db() as conn:
            res = otio_import.religar_offline(conn, r["timeline_id"])
        self.assertEqual((res["religados"], res["restantes"]), (2, 0))
        with get_db() as conn:
            clips = ProjectRepository.get_timeline(conn, r["timeline_id"])["sequence"]["clips"]
        self.assertFalse(any(c.get("offline") or c.get("offline_media") for c in clips))
        self.assertEqual([c["video_id"] for c in clips if c["timeline_start"] == 5.0], [novo, novo])

    def test_escolhas_da_conferencia(self):
        v9 = self._video("outro.mp4", "D:/novo/outro.mp4")
        _, clips = self._importar(self._arquivo(self._doc_basico()), escolhas={
            "F:/x/C0004.MP4": {"tipo": "video", "id": v9}, "F:/x/C0003.MP4": None})
        self.assertEqual({c["timeline_start"]: c["video_id"] for c in clips}, {0.0: None, 5.0: v9})
        with self.assertRaises(ValueError):
            self._importar(self._arquivo(self._doc_basico()), escolhas={"F:/x/C0004.MP4": {"tipo": "video", "id": 999}})

    def test_midia_de_outro_projeto_e_avisada(self):
        self._video("C0004.MP4", "F:/x/C0004.MP4", proj=add_project("Q", "", ""))
        r = self._analisar(self._arquivo(self._doc_basico()))
        self.assertEqual({m["nome"]: m["estado"] for m in r["midias"]}["C0004.MP4"], "outro_projeto")

    def test_nome_sem_extensao_com_timecode_usa_o_da_camera(self):
        arq = self._arquivo(_doc(("Video", [_clipe("C0003", TC + 48, 120)])))
        with mock.patch.object(otio_import, "_timecode_inicial_s", return_value=TC / 24):
            _, clips = self._importar(arq)
        self.assertEqual((clips[0]["video_id"], clips[0]["in"], clips[0]["out"]), (self.v3, 2.0, 7.0))
        with mock.patch.object(otio_import, "_timecode_inicial_s", return_value=None):
            r = self._analisar(arq)
        self.assertEqual(r["midias"][0]["fora_da_duracao"], 1)

    def test_listagem_traz_resumo_so_na_lista_completa(self):
        self._importar(self._arquivo(self._doc_basico()))
        with get_db() as conn:
            t = ProjectRepository.list_timelines(conn, self.proj)[0]
            conn.execute("UPDATE timeline SET is_open = 1")
            aberta = ProjectRepository.list_timelines(conn, self.proj, open_only=True)[0]
        self.assertEqual((t["duracao_s"], t["offline_count"], len(t["miniatura"])), (10.0, 2, 2))
        self.assertNotIn("miniatura", aberta)

    @unittest.skipUnless(_WORKER.exists(), "venv 3.12 com opentimelineio não provisionado")
    def test_xml_e_edl_de_verdade(self):
        with mock.patch.object(otio_export, "_resolve_worker_python", return_value=_WORKER):
            x = self._analisar(self._arquivo(XML, "premiere.xml"))
            _, clips = self._importar(self._arquivo(XML, "premiere.xml"))
            self.assertEqual((x["width"], x["height"], x["contagem"]["transicoes"]), (3840, 2160, 1))
            self.assertEqual([(c["in"], c["timeline_start"]) for c in clips], [(2.0, 0.0), (0.5, 5.0)])
            e = self._analisar(self._arquivo(EDL, "resolve.edl"), edl_fps=25)
            self.assertEqual((e["clipes"], e["fps"], e["duracao_s"]), (2, 25.0, 9.0))
            self.assertEqual({m["nome"]: m["estado"] for m in e["midias"]}, {"C0003.MP4": "nome", "C0004.MP4": "ausente"})


class TimecodeTest(unittest.TestCase):
    def _ler(self, marca, taxa):
        saida = json.dumps({"streams": [{"codec_type": "video", "r_frame_rate": taxa, "tags": {"timecode": marca}}]})
        with mock.patch.object(otio_import.subprocess, "run", return_value=mock.Mock(stdout=saida)):
            return otio_import._timecode_inicial_s(__file__)

    def test_sem_e_com_drop_frame(self):
        self.assertAlmostEqual(self._ler("10:15:18:00", "24/1"), TC / 24)
        # 1 h em drop frame a 29,97 = 107892 quadros
        self.assertAlmostEqual(self._ler("01:00:00;00", "30000/1001"), 107892 * 1001 / 30000)
        self.assertIsNone(self._ler("lixo", "24/1"))


class LancadorTest(unittest.TestCase):
    @unittest.skipUnless(os.name == "nt", "lançador do uv só existe no Windows")
    def test_caminho_com_acento_chama_o_python_base(self):
        with tempfile.TemporaryDirectory() as d:
            base = Path(d) / "Programação"
            base.mkdir()
            (base / "python.exe").touch()
            venv = Path(d) / "venv"
            (venv / "Scripts").mkdir(parents=True)
            (venv / "pyvenv.cfg").write_text(f"home = {base}\n", encoding="utf-8")
            env = {}
            self.assertEqual(otio_export._comando_worker(venv / "Scripts" / "python.exe", env), [str(base / "python.exe")])
            self.assertIn("site-packages", env["PYTHONPATH"])


if __name__ == "__main__":
    unittest.main()
