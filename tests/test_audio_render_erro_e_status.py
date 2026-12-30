"""Testes da rota /api/audio/denoise/status e dos erros HTTP 400 com detail claro em /audio/render."""
import shutil
import unittest
import uuid
import wave
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

from tests.auth_helpers import auth_headers
from src.api.routes import media as media_routes
from src.api.server import app
from src.config import CONFIG
from src.db.connection import get_db
from src.db.schema import init_db

_BASE_TMP = Path(__file__).resolve().parent / "_tmp_audio_erro_status"


def _gravar_wav_curto(destino: Path) -> None:
    with wave.open(str(destino), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x00\x00" * 1600)


class TestAudioDenoiseStatusERenderErros(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.test_dir = _BASE_TMP / uuid.uuid4().hex[:10]
        cls.test_dir.mkdir(parents=True, exist_ok=True)
        cls.orig_db = CONFIG.DB_PATH
        cls.orig_proxies = CONFIG.PROXIES_DIR
        cls.orig_base_dir = CONFIG.BASE_DIR
        CONFIG.BASE_DIR = cls.test_dir
        CONFIG.DB_PATH = cls.test_dir / "audio_status.db"
        CONFIG.PROXIES_DIR = cls.test_dir / "proxies"
        CONFIG.PROXIES_DIR.mkdir(parents=True, exist_ok=True)
        init_db(CONFIG.DB_PATH)
        cls.client = TestClient(app)

        cls.wav_fala = cls.test_dir / "fala.wav"
        cls.wav_trilha = cls.test_dir / "trilha.wav"
        _gravar_wav_curto(cls.wav_fala)
        _gravar_wav_curto(cls.wav_trilha)

        with get_db() as conn:
            conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'Teste Audio Erro')")
            conn.execute(
                "INSERT INTO video (id, project_id, filename, filepath, hash, duration, category) "
                "VALUES (401, 1, 'fala.wav', ?, 'hash_401', 2.0, 'depoimento')",
                (str(cls.wav_fala),),
            )
            conn.execute(
                "INSERT INTO video (id, project_id, filename, filepath, hash, duration, category) "
                "VALUES (402, 1, 'trilha.wav', ?, 'hash_402', 2.0, 'Trilha')",
                (str(cls.wav_trilha),),
            )
            conn.commit()

    @classmethod
    def tearDownClass(cls):
        CONFIG.BASE_DIR = cls.orig_base_dir
        CONFIG.DB_PATH = cls.orig_db
        CONFIG.PROXIES_DIR = cls.orig_proxies
        shutil.rmtree(cls.test_dir, ignore_errors=True)
        try:
            _BASE_TMP.rmdir()
        except OSError:
            pass

    def setUp(self):
        with get_db() as conn:
            conn.execute("DELETE FROM audio_render")
            conn.commit()

    def test_status_denoise_ia_reporta_indisponibilidade_com_motivo(self):
        ausente = {
            "ok": False,
            "sherpa_onnx": False,
            "modelo": False,
            "motivo": "sherpa-onnx nao instalado; modelo ausente em data/models/dpdfnet2_48khz_hr.onnx",
            "caminho_modelo": "data/models/dpdfnet2_48khz_hr.onnx",
        }
        with mock.patch.object(media_routes, "_motor_ia_do_worker", return_value=ausente):
            resp = self.client.get("/api/audio/denoise/status")
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertFalse(data["ok"])
        self.assertEqual(data["motor"], "dpdfnet")
        self.assertFalse(data["sherpa_onnx"])
        self.assertFalse(data["modelo"])
        self.assertIn("dpdfnet2_48khz_hr.onnx", data["caminho_modelo"])
        self.assertIn("sherpa-onnx", data["motivo"])

    def test_post_render_resgate_ia_retorna_400_com_detail_claro_quando_indisponivel(self):
        ausente = {
            "ok": False,
            "sherpa_onnx": False,
            "modelo": False,
            "motivo": "sherpa-onnx nao instalado; modelo ausente",
            "caminho_modelo": "data/models/dpdfnet2_48khz_hr.onnx",
        }
        with mock.patch.object(media_routes, "_motor_ia_do_worker", return_value=ausente):
            resp = self.client.post(
                "/api/video/401/audio/render",
                headers=auth_headers(),
                json={"in": 0.0, "out": 2.0, "preset": "resgate_ia", "previa": True, "engine": "local"},
            )
        self.assertEqual(resp.status_code, 400, resp.text)
        detail = resp.json()["detail"]
        self.assertIn("denoise por IA", detail)
        self.assertIn("dpdfnet2_48khz_hr.onnx", detail)
        self.assertIn("presets clássicos", detail)

    def test_post_render_trilha_retorna_400_com_detail_de_trava_categoria(self):
        resp = self.client.post(
            "/api/video/402/audio/render",
            headers=auth_headers(),
            json={"in": 0.0, "out": 2.0, "preset": "resgate_estourado", "previa": True, "engine": "local"},
        )
        self.assertEqual(resp.status_code, 400, resp.text)
        detail = resp.json()["detail"]
        self.assertIn("trilha", detail.lower())
        self.assertIn("forcar_denoise=true", detail)

    def test_post_render_resgate_ia_enfileira_pending_quando_motor_disponivel(self):
        disponivel = {
            "ok": True,
            "sherpa_onnx": True,
            "modelo": True,
            "motivo": None,
            "caminho_modelo": "data/models/dpdfnet2_48khz_hr.onnx",
        }
        with mock.patch.object(media_routes, "_motor_ia_do_worker", return_value=disponivel), \
             mock.patch.object(media_routes, "_despachar_worker_audio", return_value={"lancado": True, "pid": 99999}):
            resp = self.client.post(
                "/api/video/401/audio/render",
                headers=auth_headers(),
                json={"in": 0.0, "out": 2.0, "preset": "resgate_ia", "previa": True, "engine": "local"},
            )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data["ok"])
        self.assertEqual(data["status"], "pending")
        self.assertEqual(data["fila"], "worker_audio")
        self.assertEqual(data["engine"], "local")


if __name__ == "__main__":
    unittest.main()
