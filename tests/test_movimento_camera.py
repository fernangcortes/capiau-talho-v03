"""Movimento de câmera calibrado (21/12/2026): regras de classify_motion_signals contra o
gabarito do autor (40 trechos de calibração + 30 de validação, fixture só com números) e
casos sintéticos de cada rótulo."""
import json
import tempfile
import unittest
from collections import Counter
from pathlib import Path

import cv2
import numpy as np

from src.vision.segmentation import (
    MOTION_LABELS, classify_motion, classify_motion_signals, motion_signals,
)

FIXTURE = Path(__file__).parent / "fixtures" / "movimento_gabarito.json"
# rótulo do gabarito -> rótulo do detector (pan/tilt/zoom do autor são câmera na mão)
GABARITO = {"static": "static", "handheld": "handheld", "pan": "handheld", "tilt": "handheld",
            "zoom": "handheld", "walk": "walk"}


def _par(dx=0.0, dy=0.0, zoom=0.0, residuo=0.0):
    return {"dx": dx, "dy": dy, "zoom": zoom, "residuo": residuo}


class TestRegrasSinteticas(unittest.TestCase):
    def test_sem_sinal_devolve_vazio(self):
        self.assertEqual(classify_motion_signals([]), "")

    def test_estavel(self):
        self.assertEqual(classify_motion_signals([_par(3, -2), _par(-4, 1), _par(2, 2)]), "static")

    def test_na_mao(self):
        self.assertEqual(classify_motion_signals([_par(40, -30), _par(-60, 20), _par(30, 50)]), "handheld")

    def test_andando_pede_expansao_coerente(self):
        andando = [_par(120, 30, 0.2, 0.6), _par(90, -40, 0.15, 0.7), _par(150, 10, 0.25, 0.55)]
        self.assertEqual(classify_motion_signals(andando), "walk")
        # mesmo tremor, sem a imagem se expandir: é só câmera na mão
        sem_zoom = [dict(p, zoom=0.0) for p in andando]
        self.assertEqual(classify_motion_signals(sem_zoom), "handheld")

    def test_caotico_pede_residuo_e_tremor(self):
        caos = [_par(900, -700, 0.1, 0.9), _par(-800, 600, -0.2, 0.85), _par(400, 900, 0.3, 0.8)]
        self.assertEqual(classify_motion_signals(caos), "chaotic")
        # pan rápido e limpo (resíduo baixo) não é caótico: era o falso "chicote" antigo
        pan_rapido = [dict(p, residuo=0.2) for p in caos]
        self.assertNotEqual(classify_motion_signals(pan_rapido), "chaotic")

    def test_rotulos_estaveis(self):
        self.assertEqual(MOTION_LABELS, ("static", "handheld", "walk", "chaotic"))


class TestGabaritoDoAutor(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.conjuntos = json.loads(FIXTURE.read_text(encoding="utf-8"))["conjuntos"]

    def _acertos(self, nome):
        ok = tot = 0
        for t in self.conjuntos[nome]:
            if not t["rotulo"]:
                continue
            tot += 1
            ok += classify_motion_signals(t["pares"]) == GABARITO[t["rotulo"]]
        return ok, tot

    def test_calibracao(self):
        ok, tot = self._acertos("calibracao")
        self.assertEqual(tot, 35)  # inclui o trecho 33, sem sinal (conta como erro)
        self.assertGreaterEqual(ok, 28, f"{ok}/{tot}")

    def test_validacao(self):
        # trechos que as regras nunca viram ao serem ajustadas
        ok, tot = self._acertos("validacao")
        self.assertEqual(tot, 29)
        self.assertGreaterEqual(ok, 23, f"{ok}/{tot}")

    def test_nao_chama_tudo_de_andando(self):
        # o defeito da regra anterior: 52% dos trechos viravam "walk"
        todos = [classify_motion_signals(t["pares"]) for c in self.conjuntos.values() for t in c]
        self.assertLess(Counter(todos)["walk"] / len(todos), 0.15)


def _gravar(caminho: Path, desloc_px_por_quadro: int, segundos: float = 3.0, fps: int = 30):
    """Vídeo sintético com textura: parado (0) ou em pan constante para a direita."""
    rng = np.random.default_rng(7)
    base = cv2.GaussianBlur((rng.random((360, 1400)) * 255).astype(np.uint8), (5, 5), 0)
    base = cv2.cvtColor(base, cv2.COLOR_GRAY2BGR)
    w = cv2.VideoWriter(str(caminho), cv2.VideoWriter_fourcc(*"mp4v"), fps, (640, 360))
    for i in range(int(segundos * fps)):
        x = i * desloc_px_por_quadro
        w.write(np.ascontiguousarray(base[:, x:x + 640]))
    w.release()


class TestVideoSintetico(unittest.TestCase):
    """Caminho completo (OpenCV abrindo o arquivo) com vídeos gerados no teste."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.parado = Path(cls.tmp.name) / "parado.mp4"
        cls.pan = Path(cls.tmp.name) / "pan.mp4"
        _gravar(cls.parado, 0)
        _gravar(cls.pan, 4)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_sinais_por_par(self):
        pares = motion_signals(self.pan, 0.2, 2.5)
        self.assertTrue(pares)
        self.assertEqual(set(pares[0]), {"dx", "dy", "zoom", "residuo"})
        # a textura anda para a esquerda no quadro (pan para a direita): dx negativo
        self.assertLess(np.median([p["dx"] for p in pares]), -40)

    def test_parado_e_pan(self):
        self.assertEqual(classify_motion(self.parado, 0.2, 2.5), "static")
        self.assertEqual(classify_motion(self.pan, 0.2, 2.5), "handheld")

    def test_densidade_configuravel(self):
        self.assertEqual(len(motion_signals(self.pan, 0.2, 2.5)), 4)  # padrão: 1 par a cada ~0,5 s
        self.assertGreater(len(motion_signals(self.pan, 0.2, 2.5, max_pares=60)), 20)

    def test_arquivo_inexistente(self):
        self.assertEqual(classify_motion(Path("nao_existe.mp4"), 0, 2), "")


if __name__ == "__main__":
    unittest.main()
