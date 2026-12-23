"""Sequências aninhadas do .xml do Premiere: o conteúdo entra na timeline, sem repetir som."""
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from src.export import otio_export, otio_import

_WORKER = Path(os.getenv("CAPIAU_TEST_WORKER_PYTHON") or otio_export._DEFAULT_WORKER_PYTHON)
_TAXA = "<rate><timebase>24</timebase><ntsc>FALSE</ntsc></rate>"


def _item(n, conteudo, ini, fim, ent=0, extra=""):
    return (f'<clipitem id="c{n}"><name>c{n}</name>{_TAXA}<start>{ini}</start><end>{fim}</end><in>{ent}</in>'
            f'<out>{ent + fim - ini}</out>{conteudo}{extra}</clipitem>')


def _midia(nome):
    return (f'<file id="f-{nome}"><name>{nome}</name><pathurl>file://localhost/F%3a/{nome}</pathurl>{_TAXA}'
            f'<duration>2400</duration><media><video/><audio/></media></file>')


def _pista(*itens, canal=None, ligada=True):
    canais = f' currentExplodedTrackIndex="{canal}" totalExplodedTrackCount="2"' if canal is not None else ""
    return f"<track{canais}>{''.join(itens)}<enabled>{'TRUE' if ligada else 'FALSE'}</enabled></track>"


def _seq(sid, video=(), audio=()):
    return (f'<sequence id="{sid}"><name>{sid}</name><duration>900</duration>{_TAXA}<media>'
            f"<video>{''.join(video)}</video><audio>{''.join(audio)}</audio></media></sequence>")


def _cita(sid):
    return f'<sequence id="{sid}"/>'


@unittest.skipUnless(_WORKER.exists() or otio_import.OTIO_AVAILABLE, "sem worker OTIO")
class SequenciasAninhadas(unittest.TestCase):
    def _ler(self, *sequencias, projeto=False):
        corpo = "".join(sequencias)
        if projeto:
            corpo = f"<project><name>P</name><children>{corpo}</children></project>"
        with tempfile.TemporaryDirectory() as pasta, \
                mock.patch.object(otio_export, "_resolve_worker_python", return_value=_WORKER):
            arquivo = Path(pasta) / "t.xml"
            arquivo.write_text(f'<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE xmeml><xmeml version="4">{corpo}</xmeml>',
                               encoding="utf-8")
            return otio_import.read_timeline_file_to_ir(arquivo)

    def _clipes(self, ir):
        """(tipo da pista, nome, início e fim na timeline, entrada na mídia, ligado), em quadros."""
        tipo = {t["id"]: t["kind"] for t in ir["tracks"]}
        return sorted((tipo[c["track"]], c["media_name"], round(c["timeline_start"] * 24),
                       round((c["timeline_start"] + c["out"] - c["in"]) * 24), round(c["in"] * 24), not c.get("disabled"))
                      for c in ir["clips"])

    def test_conteudo_entra_cortado_pela_janela_e_o_som_nao_dobra(self):
        dentro = _seq("s2",
                      [_pista(_item(10, _midia("a.mov"), 0, 100), _item(11, _midia("b.mov"), 100, 320))],
                      [_pista(_item(12, _midia("a.mov"), 0, 100), canal=0), _pista(_item(13, _midia("a.mov"), 0, 100), canal=1)])
        for canais in ((0, 1), (None, None)):  # Premiere marca o par estéreo; o FCP7 e o mono, não
            with self.subTest(canais=canais):
                ir = self._ler(_seq(
                    "s1", [_pista(_item(1, dentro, 636, 836, ent=40), _item(2, _midia("c.mov"), 900, 950))],
                    [_pista(_item(3, _cita("s2"), 636, 836, ent=40), canal=canais[0]),
                     _pista(_item(4, _cita("s2"), 636, 836, ent=40), canal=canais[1])]))
                self.assertEqual(self._clipes(ir), [
                    ("audio", "a.mov", 636, 696, 40, True),
                    ("video", "a.mov", 636, 696, 40, True),
                    ("video", "b.mov", 696, 836, 0, True),
                    ("video", "c.mov", 900, 950, 0, True)])
                self.assertEqual(ir["contagem"], {"sequencias_abertas": 2})

    def test_mesma_sequencia_usada_duas_vezes_e_dentro_de_outra(self):
        a = _seq("sa", [_pista(_item(20, _midia("a.mov"), 10, 30))], [_pista(_item(21, _midia("a.mov"), 10, 30))])
        b = _seq("sb", [_pista(_item(22, a, 100, 150))], [_pista(_item(23, _cita("sa"), 100, 150))])
        ir = self._ler(_seq("s1", [_pista(_item(1, b, 1000, 1200), _item(2, _cita("sa"), 2000, 2050))],
                            [_pista(_item(3, _cita("sb"), 1000, 1200), _item(4, _cita("sa"), 2000, 2050))]))
        esperado = [("a.mov", 1110, 1130, 0, True), ("a.mov", 2010, 2030, 0, True)]
        self.assertEqual(self._clipes(ir), [(k, *c) for k in ("audio", "video") for c in esperado])

    def test_citacao_antes_da_definicao(self):
        dentro = _seq("s2", [_pista(_item(10, _midia("a.mov"), 0, 50))])
        ir = self._ler(_seq("s1", [_pista(_item(1, _cita("s2"), 100, 150)), _pista(_item(2, dentro, 300, 350))]))
        self.assertEqual([c[2] for c in self._clipes(ir)], [100, 300])
        self.assertNotIn("sequencias_vazias", ir["contagem"])

    def test_projeto_com_a_sequencia_tambem_na_lista_principal(self):
        dentro = _seq("s2", [_pista(_item(10, _midia("a.mov"), 0, 50))])
        principal = _seq("s1", [_pista(_item(1, dentro, 100, 150))])
        ir = self._ler(principal, _cita("s2"), projeto=True)
        self.assertEqual((ir["name"], self._clipes(ir)), ("s1", [("video", "a.mov", 100, 150, 0, True)]))

    def test_sequencia_que_se_contem_nao_trava(self):
        # s1 → s2 → s3 → s2 e s1: os laços viram espaço, o resto entra
        s3 = _seq("s3", [_pista(_item(30, _cita("s2"), 0, 50), _item(31, _cita("s1"), 50, 90), _item(32, _midia("c.mov"), 90, 100))])
        s2 = _seq("s2", [_pista(_item(20, s3, 0, 100))])
        ir = self._ler(_seq("s1", [_pista(_item(1, s2, 200, 300), _item(2, _midia("d.mov"), 300, 310))]))
        self.assertEqual(self._clipes(ir), [("video", "c.mov", 290, 300, 0, True), ("video", "d.mov", 300, 310, 0, True)])
        self.assertEqual(ir["contagem"]["sequencias_vazias"], 2)

    def test_sequencia_vazia_continua_como_espaco_e_avisada(self):
        ir = self._ler(_seq("s1", [_pista(_item(1, _seq("s2", [_pista()]), 0, 80), _item(2, _cita("sumiu"), 80, 100),
                                          _item(3, _midia("a.mov"), 100, 120))]))
        self.assertEqual(self._clipes(ir), [("video", "a.mov", 100, 120, 0, True)])
        self.assertEqual(ir["contagem"], {"sequencias_vazias": 2})

    def test_desligado_dentro_da_sequencia_continua_desligado(self):
        dentro = _seq("s2", [_pista(_item(10, _midia("a.mov"), 0, 50)),
                             _pista(_item(11, _midia("b.mov"), 0, 50), ligada=False),
                             _pista(_item(12, _midia("c.mov"), 0, 50, extra="<enabled>FALSE</enabled>"))])
        ir = self._ler(_seq("s1", [_pista(_item(1, dentro, 0, 50), _item(2, _cita("s2"), 100, 150, extra="<enabled>FALSE</enabled>"))]))
        self.assertEqual([(c[1], c[2], c[5]) for c in self._clipes(ir)],
                         [("a.mov", 0, True), ("a.mov", 100, False), ("b.mov", 0, False), ("b.mov", 100, False),
                          ("c.mov", 0, False), ("c.mov", 100, False)])

    def test_desligado_na_sequencia_principal_entra_desligado(self):
        ir = self._ler(_seq("s1", [_pista(_item(1, _midia("a.mov"), 0, 50), _item(2, _midia("b.mov"), 50, 90, extra="<enabled>FALSE</enabled>")),
                                   _pista(_item(3, _midia("c.mov"), 0, 50, extra="<enabled>TRUE</enabled>"), ligada=False)],
                            [_pista(_item(4, _midia("a.mov"), 0, 50, extra="<enabled>FALSE</enabled>"))]))
        self.assertEqual([(c[0], c[1], c[5]) for c in self._clipes(ir)],
                         [("audio", "a.mov", False), ("video", "a.mov", True), ("video", "b.mov", False), ("video", "c.mov", False)])


if __name__ == "__main__":
    unittest.main()
