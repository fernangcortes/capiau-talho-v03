"""Contrato da IR: marcador, título e volume iguais em todos os leitores de timeline."""
import re
import unittest
from pathlib import Path

from src.export import ir_timeline as ir

UI = Path(__file__).resolve().parents[1] / "src" / "ui" / "js" / "timelineState.js"


class ContratoIrTest(unittest.TestCase):
    def test_volume(self):
        self.assertEqual(ir.efeito_de_volume(-6.0), ({"type": "volume", "level": 0.5012, "disabled": False}, False))
        self.assertEqual(ir.efeito_de_volume(0.0), (None, False))
        efeito, limitado = ir.efeito_de_volume(60.0)
        self.assertTrue(limitado)
        self.assertEqual((efeito or {"level": 1.0})["level"], ir.NIVEL_MAXIMO_CLIPE)

    def test_marcadores_em_ordem_e_em_quadros(self):
        saida = ir.marcadores_do_editor([ir.marcador(4, "fim"), ir.marcador(1.5, comentario="ver", tarefa=True)], 24)
        self.assertEqual([(m["frame"], m["label"], m["comment"], m["kind"]) for m in saida],
                         [(36, "Marcador 1", "ver", "todo"), (96, "fim", "", "standard")])
        self.assertEqual(len({m["id"] for m in saida}), 2)

    def test_marcador_tem_as_chaves_do_editor(self):
        corpo = re.search(r"marker = \{(.*?)\};", UI.read_text(encoding="utf-8"), re.S).group(1)
        chaves = set(re.findall(r"^\s*(\w+)(?:,|:)", corpo, re.M)) | {"id"}
        self.assertEqual(set(ir.marcadores_do_editor([ir.marcador(0)], 24)[0]), chaves)

    def test_titulo_usa_os_padroes_do_editor(self):
        t = ir.titulo("Karin Fonseca", "V3", 10, 4, subtexto="Direção", fontSize=44)
        self.assertEqual((t["type"], t["text"], t["subtext"], t["fontSize"], t["timeline_start"], t["out"]),
                         ("text", "Karin Fonseca", "Direção", 44, 10.0, 4.0))
        fonte = UI.read_text(encoding="utf-8")
        for chave, valor in ir.ESTILO_TITULO.items():
            linha = re.search(rf"^\s*{chave}: textData\.{chave}.*$", fonte, re.M)
            self.assertIsNotNone(linha, chave)
            self.assertIn(str(valor).rstrip("0").rstrip(".") if isinstance(valor, float) else str(valor), linha.group(0))
        with self.assertRaises(ValueError):
            ir.titulo("x", "V1", 0, 1, cor="#fff")


if __name__ == "__main__":
    unittest.main()
