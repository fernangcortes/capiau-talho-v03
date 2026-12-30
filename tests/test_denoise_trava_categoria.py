"""Testes da trava de auto-denoise offline em categorias sem fala e benchmark local."""
import shutil
import unittest
import uuid
import wave
from pathlib import Path

from fastapi.testclient import TestClient

from tests.auth_helpers import auth_headers
from src.api.server import app
from src.config import CONFIG
from src.db.connection import get_db
from src.db.schema import init_db
from src.media.audio_analysis import avaliar
from src.media.audio_classificador import CATEGORIAS_SEM_FALA
from src.media.audio_denoise import benchmark_motores_denoise, plano_de_processamento

_BASE_TMP = Path(__file__).resolve().parent / "_tmp_trava_cat"


def _diag_ruidoso(**extras):
    base = {
        "ok": True,
        "lufs_i": -16.0,
        "lra": 7.0,
        "true_peak_db": -3.0,
        "rms_db": -18.0,
        "peak_db": -3.0,
        "crest_factor": 4.0,
        "noise_floor_db": -27.0,  # acima de -35 dB -> normalmente dispararia denoise IA + voz_limpa
        "n_samples": 48000,
        "peak_count": 0,
        "clip_pct": 0.0,
        "stereo_corr": 0.999,
        "canais": 2,
        "duracao_s": 10.0,
    }
    base.update(extras)
    return base


def _gravar_wav_curto(destino: Path) -> None:
    with wave.open(str(destino), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x00\x00" * 1600)


class TestTravaCategoriaNucleo(unittest.TestCase):
    def test_avaliar_bloqueia_auto_denoise_em_categorias_sem_fala(self):
        for cat in CATEGORIAS_SEM_FALA:
            for variante in (cat, f" {cat.upper()} "):
                with self.subTest(categoria=variante):
                    av = avaliar(_diag_ruidoso(), categoria=variante)
                    self.assertTrue(av["denoise_bloqueado_categoria"])
                    self.assertNotEqual(av["preset_sugerido"], "voz_limpa")
                    self.assertFalse(any("dpdfnet" in passo for passo in av["cadeia_sugerida"]))
                    selos_bloqueio = [
                        s for s in av["selos"]
                        if s.get("codigo") == "DENOISE_BLOQUEADO_CATEGORIA"
                    ]
                    self.assertEqual(len(selos_bloqueio), 1)
                    self.assertEqual(selos_bloqueio[0]["severidade"], "info")
                    self.assertEqual(selos_bloqueio[0]["metrica"], "ruido")

    def test_avaliar_permite_denoise_em_depoimento_locucao_e_none(self):
        for cat in ("depoimento", "locucao", None):
            with self.subTest(categoria=cat):
                av = avaliar(_diag_ruidoso(), categoria=cat)
                self.assertFalse(av["denoise_bloqueado_categoria"])
                self.assertEqual(av["preset_sugerido"], "voz_limpa")
                self.assertTrue(any(p.startswith("dpdfnet:") for p in av["cadeia_sugerida"]))

    def test_plano_de_processamento_respeita_trava(self):
        for cat in CATEGORIAS_SEM_FALA:
            with self.subTest(categoria=cat):
                plano = plano_de_processamento(_diag_ruidoso(), categoria=cat)
                self.assertTrue(plano["bloqueado_por_categoria"])
                self.assertEqual(plano["nivel"], "bloqueado_categoria")
                self.assertFalse(plano["processa"])
                self.assertTrue(plano["avisos"])

        for cat in ("depoimento", "locucao", None):
            with self.subTest(categoria=cat):
                plano = plano_de_processamento(_diag_ruidoso(), categoria=cat)
                self.assertFalse(plano["bloqueado_por_categoria"])
                self.assertEqual(plano["nivel"], "forte")
                self.assertTrue(plano["processa"])

    def test_benchmark_motores_denoise_nao_baixa_nada_e_reporta_ausentes(self):
        raiz_vazia = _BASE_TMP / f"raiz_{uuid.uuid4().hex[:8]}"
        raiz_vazia.mkdir(parents=True, exist_ok=True)
        try:
            wav = raiz_vazia / "teste.wav"
            _gravar_wav_curto(wav)
            bench = benchmark_motores_denoise(
                wav,
                motores=("dpdfnet", "gtcrn", "deepfilternet3"),
                raiz=raiz_vazia,
            )
            self.assertTrue(bench["ok"])
            for motor in ("dpdfnet", "gtcrn", "deepfilternet3"):
                self.assertIn(motor, bench["motores"])
                self.assertFalse(bench["motores"][motor]["disponivel"])
                self.assertTrue(bench["motores"][motor]["motivo"])
        finally:
            shutil.rmtree(raiz_vazia, ignore_errors=True)


class TestTravaCategoriaRotasAPI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.test_dir = _BASE_TMP / uuid.uuid4().hex[:10]
        cls.test_dir.mkdir(parents=True, exist_ok=True)
        cls.orig_db = CONFIG.DB_PATH
        cls.orig_proxies = CONFIG.PROXIES_DIR
        cls.orig_base_dir = CONFIG.BASE_DIR
        CONFIG.BASE_DIR = cls.test_dir
        CONFIG.DB_PATH = cls.test_dir / "trava.db"
        CONFIG.PROXIES_DIR = cls.test_dir / "proxies"
        CONFIG.PROXIES_DIR.mkdir(parents=True, exist_ok=True)
        init_db(CONFIG.DB_PATH)
        cls.client = TestClient(app)

        cls.wav_path = cls.test_dir / "trilha.wav"
        _gravar_wav_curto(cls.wav_path)

        with get_db() as conn:
            conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'Projeto Trava')")
            for vid, cat in (
                (301, "trilha"),
                (302, "ambiente"),
                (303, "efeito"),
                (304, "room_tone"),
                (305, "depoimento"),
                (306, "locucao"),
            ):
                conn.execute(
                    "INSERT INTO video (id, project_id, filename, filepath, hash, duration, category) "
                    "VALUES (?, 1, ?, ?, ?, 2.0, ?)",
                    (vid, f"clip_{vid}.wav", str(cls.wav_path), f"hash_{vid}", cat),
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

    def test_audio_render_recusa_denoise_sem_forcar_em_categorias_sem_fala(self):
        for vid in (301, 302, 303, 304):
            for cadeia in (["afftdn:12", "loudnorm:-16:-1.5"], ["anlmdn"], ["denoise_ia:12"]):
                with self.subTest(video_id=vid, cadeia=cadeia):
                    resp = self.client.post(
                        f"/api/video/{vid}/audio/render",
                        headers=auth_headers(),
                        json={"in": 0.0, "out": 2.0, "cadeia": cadeia, "previa": True},
                    )
                    self.assertEqual(resp.status_code, 400, resp.text)
                    self.assertIn("forcar_denoise=true", resp.json()["detail"])

    def test_audio_render_libera_sem_denoise_ou_com_forcar_ou_em_fala(self):
        # Cadeia sem denoise passa em categoria trilha (status 200)
        resp_sem = self.client.post(
            "/api/video/301/audio/render",
            headers=auth_headers(),
            json={"in": 0.0, "out": 2.0, "cadeia": ["loudnorm:-16:-1.5"], "previa": True},
        )
        self.assertEqual(resp_sem.status_code, 200, resp_sem.text)

        # Com forcar_denoise=True passa pela trava de categoria em trilha
        if shutil.which("ffmpeg"):
            resp_forcado = self.client.post(
                "/api/video/301/audio/render",
                headers=auth_headers(),
                json={
                    "in": 0.0,
                    "out": 2.0,
                    "cadeia": ["afftdn:6", "loudnorm:-16:-1.5"],
                    "previa": True,
                    "forcar_denoise": True,
                },
            )
            self.assertEqual(resp_forcado.status_code, 200, resp_forcado.text)

            # Em depoimento e locucao passa normalmente sem forcar_denoise
            for vid in (305, 306):
                resp_fala = self.client.post(
                    f"/api/video/{vid}/audio/render",
                    headers=auth_headers(),
                    json={"in": 0.0, "out": 2.0, "cadeia": ["afftdn:6"], "previa": True},
                )
                self.assertEqual(resp_fala.status_code, 200, resp_fala.text)

    def test_get_audio_analysis_propaga_categoria_em_calculo_e_cache(self):
        if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
            self.skipTest("ffmpeg/ffprobe nao disponiveis no PATH")
        # 1a chamada (calculo novo): categoria 'trilha' deve bloquear denoise
        r1 = self.client.get("/api/video/301/audio/analysis")
        self.assertEqual(r1.status_code, 200, r1.text)
        d1 = r1.json()
        self.assertTrue(d1["ok"])
        self.assertFalse(d1["cached"])
        self.assertTrue(d1["avaliacao"]["denoise_bloqueado_categoria"])
        self.assertTrue(
            any(s.get("codigo") == "DENOISE_BLOQUEADO_CATEGORIA" for s in d1["avaliacao"]["selos"])
        )
        # 2a chamada (hit de cache): continua respeitando categoria 'trilha'
        r2 = self.client.get("/api/video/301/audio/analysis")
        self.assertEqual(r2.status_code, 200, r2.text)
        d2 = r2.json()
        self.assertTrue(d2["cached"])
        self.assertTrue(d2["avaliacao"]["denoise_bloqueado_categoria"])


if __name__ == "__main__":
    unittest.main()
