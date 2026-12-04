"""Testes de paridade JS x Python para automacao de faixas (F0)."""
import json
import math
import unittest
from pathlib import Path

from src.export.video_render import automacao

OURO_PATH = Path(__file__).resolve().parent / "dados" / "automacao_ouro.json"


class TestAutomacaoFaixaOuro(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ouro = json.loads(OURO_PATH.read_text(encoding="utf-8"))
        cls.faixa = automacao.normalizar(cls.ouro["faixa"])

    def _comparar_listas(self, obtida, esperada, contexto=""):
        self.assertEqual(len(obtida), len(esperada), contexto)
        for i, (a, b) in enumerate(zip(obtida, esperada)):
            self.assertLessEqual(
                abs(a["time_offset_s"] - b["time_offset_s"]),
                1e-9,
                f"{contexto} idx={i} time",
            )
            self.assertLessEqual(
                abs(a["value"] - b["value"]),
                1e-9,
                f"{contexto} idx={i} value",
            )
            self.assertEqual(a["easing"], b["easing"], f"{contexto} idx={i} easing")

    def test_mil_amostras_contra_tabela_ouro(self):
        casos = self.ouro["amostrar_casos"]
        self.assertEqual(len(casos), 1000)
        for idx, caso in enumerate(casos):
            t = float(caso["t"])
            esp = float(caso["esperado"])
            obt = automacao.amostrar(self.faixa, t, 1.0)
            self.assertLessEqual(
                abs(obt - esp),
                1e-9,
                f"amostra #{idx} t={t}: py={obt} js={esp}",
            )

    def test_deslocar_contra_tabela_ouro(self):
        for caso in self.ouro["deslocar_casos"]:
            delta = float(caso["delta_s"])
            obt = automacao.deslocar(self.faixa, delta)
            self._comparar_listas(obt, caso["esperado"], f"deslocar({delta})")

    def test_dividir_contra_tabela_ouro(self):
        for caso in self.ouro["dividir_casos"]:
            tau = float(caso["tau_s"])
            esq, dir_pts = automacao.dividir(self.faixa, tau)
            self._comparar_listas(esq, caso["esquerda"], f"dividir({tau}) esq")
            self._comparar_listas(dir_pts, caso["direita"], f"dividir({tau}) dir")


class TestAutomacaoRegras(unittest.TestCase):
    def test_hold_nas_pontas_e_segmentos(self):
        pts = automacao.normalizar([
            {"time_offset_s": 1.0, "value": 0.4, "easing": "hold"},
            {"time_offset_s": 3.0, "value": 0.8, "easing": "linear"},
        ])
        self.assertEqual(automacao.amostrar(pts, 0.0), 0.4)
        self.assertEqual(automacao.amostrar(pts, 2.5), 0.4)
        self.assertEqual(automacao.amostrar(pts, 3.0), 0.8)
        self.assertEqual(automacao.amostrar(pts, 5.0), 0.8)

    def test_teto_256_pontos_simplifica(self):
        brutos = [
            {
                "time_offset_s": i * 0.05,
                "value": 0.2 + 0.7 * abs(math.sin(i * 0.13)),
                "easing": "linear",
            }
            for i in range(400)
        ]
        info = automacao.normalizar_com_info(brutos)
        self.assertTrue(info["reduzida"])
        self.assertLessEqual(len(info["pontos"]), automacao.MAX_PONTOS_FAIXA)

    def test_easing_invalido_vira_linear_e_clamp_teto(self):
        info = automacao.normalizar_com_info([
            {"time_offset_s": 0.0, "value": 1.5, "easing": "easeOutQuad"},
            {"time_offset_s": 2.0, "value": -0.3, "easing": "spring"},
        ])
        self.assertTrue(info["acima_do_teto"])
        self.assertTrue(info["easing_substituido"])
        self.assertEqual(info["pontos"][0]["value"], 1.0)
        self.assertEqual(info["pontos"][0]["easing"], "linear")
        self.assertEqual(info["pontos"][1]["value"], 0.0)
        self.assertEqual(info["pontos"][1]["easing"], "linear")

    def test_expressao_volume_plana_sem_if_lt(self):
        self.assertIsNone(automacao.expressao_volume([], 0.0))
        self.assertIsNone(
            automacao.expressao_volume(
                [{"time_offset_s": 0.0, "value": 1.0, "easing": "linear"}],
                0.0,
            )
        )
        self.assertEqual(
            automacao.expressao_volume(
                [{"time_offset_s": 0.0, "value": 0.5, "easing": "linear"}],
                0.0,
            ),
            "0.5",
        )
        expr = automacao.expressao_volume(
            [
                {"time_offset_s": 0.5, "value": 1.0, "easing": "linear"},
                {"time_offset_s": 0.65, "value": 0.25, "easing": "hold"},
                {"time_offset_s": 2.0, "value": 1.0, "easing": "linear"},
            ],
            offset_ini_s=1.0,
        )
        self.assertIsNotNone(expr)
        self.assertNotIn("if(lt", expr)
        self.assertIn("clip(", expr)
        self.assertIn("gte(", expr)


if __name__ == "__main__":
    unittest.main()
