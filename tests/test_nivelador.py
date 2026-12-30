"""Testes do nivelador por RMS em janelas (F5): nucleo numpy e rota POST /api/audio/nivelador."""
import math
import shutil
import unittest
import uuid
import wave
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient

from tests.auth_helpers import auth_headers
from src.api.server import app
from src.config import CONFIG
from src.db.schema import init_db
from src.export.video_render import automacao
from src.media.audio_analise import calcular_nivelador

_BASE_TMP = Path(__file__).resolve().parent / "_tmp_nivelador"


def _senoide_frases_f32(taxa: int = 16000) -> np.ndarray:
    """Tom 440 Hz em 4 frases de 2 s a -30, -18, -24 e -12 dBFS (RMS)."""
    n_frase = int(2.0 * taxa)
    t = np.arange(n_frase, dtype=np.float64) / float(taxa)
    portadora = np.sin(2.0 * math.pi * 440.0 * t)
    rms_base = float(np.sqrt(np.mean(portadora ** 2)))  # ~1/sqrt(2)

    blocos = []
    for db_rms in (-30.0, -18.0, -24.0, -12.0):
        amp_rms = 10.0 ** (db_rms / 20.0)
        fator = amp_rms / rms_base
        blocos.append((portadora * fator).astype(np.float32))
    return np.concatenate(blocos)


def _gravar_wav_s16(destino: Path, amostras_f32: np.ndarray, taxa: int = 16000) -> None:
    pcm = np.clip(amostras_f32 * 32767.0, -32768.0, 32767.0).astype("<i2")
    with wave.open(str(destino), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(taxa)
        wf.writeframes(pcm.tobytes())


class TestNiveladorNucleo(unittest.TestCase):
    def test_tom_440hz_reduz_desvio_em_40_por_cento_com_teto_0db(self):
        amostras = _senoide_frases_f32(16000)
        res = calcular_nivelador(amostras, taxa=16000, forca=0.6, modo="baixar", max_pontos=256)

        self.assertTrue(res["nao_e_lufs"])
        pts = res["points"]
        self.assertGreater(len(pts), 2)
        self.assertLessEqual(len(pts), 256)

        ganho_min_lin = automacao.db_para_ganho(-12.0)
        for p in pts:
            self.assertGreaterEqual(p["value"], ganho_min_lin - 1e-6)
            self.assertLessEqual(p["value"], 1.0 + 1e-9)

        stats = res["stats"]
        self.assertGreaterEqual(stats["reducao_pct"], 40.0)
        self.assertLess(stats["rms_std_depois_db"], stats["rms_std_antes_db"])

    def test_silencio_digital_devolve_vazio_sem_explodir(self):
        silencio = np.zeros(32000, dtype=np.float32)
        res = calcular_nivelador(silencio, taxa=16000)
        self.assertEqual(res["points"], [])
        self.assertTrue(res["nao_e_lufs"])


class TestNiveladorRotaAPI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.test_dir = _BASE_TMP / uuid.uuid4().hex[:10]
        cls.test_dir.mkdir(parents=True, exist_ok=True)
        cls.orig_db = CONFIG.DB_PATH
        cls.orig_proxies = CONFIG.PROXIES_DIR
        CONFIG.DB_PATH = cls.test_dir / "nivelador.db"
        CONFIG.PROXIES_DIR = cls.test_dir / "proxies"
        CONFIG.PROXIES_DIR.mkdir(parents=True, exist_ok=True)
        init_db(CONFIG.DB_PATH)
        cls.client = TestClient(app)

        cls.wav_path = cls.test_dir / "frases_440hz.wav"
        _gravar_wav_s16(cls.wav_path, _senoide_frases_f32(16000), taxa=16000)

        from src.db.connection import get_db
        with get_db() as conn:
            conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'Projeto Nivelador')")
            conn.execute(
                "INSERT INTO video (id, project_id, filename, filepath, hash, duration) VALUES (201, 1, 'frases.wav', ?, 'hash_201', 8.0)",
                (str(cls.wav_path),),
            )
            conn.commit()

    @classmethod
    def tearDownClass(cls):
        CONFIG.DB_PATH = cls.orig_db
        CONFIG.PROXIES_DIR = cls.orig_proxies
        shutil.rmtree(cls.test_dir, ignore_errors=True)
        try:
            _BASE_TMP.rmdir()
        except OSError:
            pass

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg nao disponivel no PATH")
    def test_post_nivelador_retorna_curva_e_aviso(self):
        resp = self.client.post(
            "/api/audio/nivelador",
            headers=auth_headers(),
            json={"video_id": 201, "in": 0.0, "out": 8.0, "forca": 0.6, "modo": "baixar"},
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data["ok"])
        self.assertEqual(data["aviso"], "NIVELADOR_NAO_E_LUFS")
        self.assertGreaterEqual(data["stats"]["reducao_pct"], 40.0)
        self.assertLessEqual(len(data["points"]), 256)
        self.assertTrue(data["keyframes_meta"]["nao_e_lufs"])
        self.assertEqual(data["keyframes_meta"]["origem"], "nivelador")


if __name__ == "__main__":
    unittest.main()
