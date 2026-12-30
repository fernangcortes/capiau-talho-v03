"""Testes de ducking de musica sob a fala (F4): nucleo puro, fallbacks DB/silencedetect e rota API."""
import shutil
import subprocess
import unittest
import uuid
from pathlib import Path

from fastapi.testclient import TestClient

from tests.auth_helpers import auth_headers
from src.api.server import app
from src.config import CONFIG
from src.db.connection import get_db
from src.db.schema import init_db
from src.export.video_render import automacao
from src.media.audio_analise import (
    agrupar_intervalos_fala,
    assinatura_falas,
    calcular_ducking,
    detectar_silencio,
)

_BASE_TMP = Path(__file__).resolve().parent / "_tmp_ducking"


def _gerar_wav_tres_falas(destino: Path) -> None:
    """Gera WAV 12 s com tons nas faixas 0.5-2.0, 2.3-3.4 e 8.0-9.0 s."""
    cmd = [
        "ffmpeg", "-y", "-v", "error",
        "-f", "lavfi",
        "-i", "sine=f=440:d=12:r=16000,volume='if(between(t,0.5,2.0)+between(t,2.3,3.4)+between(t,8.0,9.0),0.5,0)':eval=frame",
        "-c:a", "pcm_s16le",
        str(destino),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise AssertionError(f"ffmpeg falhou ao gerar fixture: {proc.stderr}")


class TestDuckingNucleo(unittest.TestCase):
    def test_tres_falas_com_merge_gap_e_ataque_terminando_em_s(self):
        # Falas: 0.5-2.0 s, 2.3-3.4 s (vao 0.3 s < 0.6 s -> nao solta!), 8.0-9.0 s
        palavras = [
            {"word": "oi", "start_time": 0.5, "end_time": 1.2, "confidence": 0.95},
            {"word": "mundo", "start_time": 1.25, "end_time": 2.0, "confidence": 0.92},
            {"word": "aqui", "start_time": 2.3, "end_time": 3.4, "confidence": 0.90},
            {"word": "ruido", "start_time": 5.0, "end_time": 5.2, "confidence": 0.10},  # conf < 0.3 descartada
            {"word": "fim", "start_time": 8.0, "end_time": 9.0, "confidence": 0.98},
        ]
        intervalos = agrupar_intervalos_fala(palavras, merge_gap_s=0.6, min_fala_s=0.12, min_conf=0.3)
        self.assertEqual(intervalos, [(0.5, 3.4), (8.0, 9.0)])

        res = calcular_ducking(
            intervalos,
            alvo_inicio_s=0.0,
            alvo_duracao_s=12.0,
            duck_db=-12.0,
            ataque_s=0.15,
            soltura_s=0.4,
        )
        pts = res["points"]
        self.assertEqual(res["fala_count"], 2)
        self.assertLessEqual(len(pts), 256)

        duck_lin = automacao.db_para_ganho(-12.0)
        # Antes do ataque da 1a fala: 1.0
        self.assertAlmostEqual(automacao.amostrar(pts, 0.35), 1.0, places=4)
        # Ataque termina exatamente no inicio da 1a fala (0.5 s)
        self.assertAlmostEqual(automacao.amostrar(pts, 0.5), duck_lin, places=3)
        # Vao de 0.3 s (2.0..2.3) NAO solta para 1.0
        self.assertAlmostEqual(automacao.amostrar(pts, 2.15), duck_lin, places=3)
        # Entre a 2a e a 3a fala (t=5.5 s): volta a 1.0
        self.assertAlmostEqual(automacao.amostrar(pts, 5.5), 1.0, places=4)
        # 3a fala (8.0..9.0): ja em duck em t=8.0 s
        self.assertAlmostEqual(automacao.amostrar(pts, 8.0), duck_lin, places=3)
        self.assertAlmostEqual(automacao.amostrar(pts, 9.4), 1.0, places=4)

    def test_sobreposicao_ataque_soltura_sem_voltar_para_1_ou_fora_de_ordem(self):
        # Gap = 0.3 s, merge_gap_s = 0.05 (nao une), mas 0.3 < ataque(0.15) + soltura(0.4) = 0.55
        res = calcular_ducking(
            [(0.5, 2.0), (2.3, 3.4)],
            alvo_inicio_s=0.0,
            alvo_duracao_s=5.0,
            duck_db=-12.0,
            ataque_s=0.15,
            soltura_s=0.4,
            merge_gap_s=0.05,
        )
        pts = res["points"]
        tempos = [p["time_offset_s"] for p in pts]
        self.assertEqual(tempos, sorted(tempos))
        # No meio do vao (2.0..2.3), o ganho deve ficar estritamente abaixo de 1.0
        for t in (2.0, 2.1, 2.2, 2.3):
            self.assertLess(automacao.amostrar(pts, t), 0.99)

    def test_assinatura_detecta_movimento_das_falas(self):
        params = {"duck_db": -12.0, "ataque_s": 0.15, "soltura_s": 0.4}
        s1 = assinatura_falas([(0.5, 2.0), (2.3, 3.4), (8.0, 9.0)], params)
        s2 = assinatura_falas([(0.5, 2.0), (2.3, 3.4), (8.0, 9.0)], params)
        s3 = assinatura_falas([(0.7, 2.2), (2.3, 3.4), (8.0, 9.0)], params)
        self.assertEqual(s1, s2)
        self.assertNotEqual(s1, s3)


class TestDuckingRotaAPI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.test_dir = _BASE_TMP / uuid.uuid4().hex[:10]
        cls.test_dir.mkdir(parents=True, exist_ok=True)
        cls.orig_db = CONFIG.DB_PATH
        cls.orig_proxies = CONFIG.PROXIES_DIR
        CONFIG.DB_PATH = cls.test_dir / "ducking.db"
        CONFIG.PROXIES_DIR = cls.test_dir / "proxies"
        CONFIG.PROXIES_DIR.mkdir(parents=True, exist_ok=True)
        init_db(CONFIG.DB_PATH)
        cls.client = TestClient(app)

        cls.wav_fala = cls.test_dir / "voz_tres_falas.wav"
        if shutil.which("ffmpeg"):
            _gerar_wav_tres_falas(cls.wav_fala)
        else:
            cls.wav_fala.write_bytes(b"")

        with get_db() as conn:
            conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'Projeto Ducking')")
            for vid, nome, fp in (
                (101, "voz_transcript.mp4", str(cls.test_dir / "v101.mp4")),
                (102, "voz_dialogue_word.mp4", str(cls.test_dir / "v102.mp4")),
                (103, "voz_sem_texto.wav", str(cls.wav_fala)),
            ):
                conn.execute(
                    "INSERT INTO video (id, project_id, filename, filepath, hash, duration) VALUES (?, 1, ?, ?, ?, 12.0)",
                    (vid, nome, fp, f"hash_{vid}"),
                )
            # Video 101: tabela transcript (tempo da fonte)
            for w, s, e, c in (
                ("ola", 1.5, 3.0, 0.95),       # in=1.0 -> tl 0.5..2.0 (com timeline_start=0)
                ("tudo", 3.3, 4.4, 0.95),      # tl 2.3..3.4
                ("bem", 9.0, 10.0, 0.95),      # tl 8.0..9.0
                ("fora", 11.2, 11.8, 0.95),    # fora de [1.0, 11.0] -> ignorada
            ):
                conn.execute(
                    "INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id, confidence) "
                    "VALUES (101, ?, ?, ?, 'S1', ?)",
                    (w, s, e, c),
                )
            # Video 102: transcript vazio -> fallback dialogue_word
            conn.execute(
                "INSERT INTO dialogue_utterance (id, video_id, speaker_id, start_s, end_s, text) "
                "VALUES (1, 102, 'S1', 0.5, 3.4, 'falas')"
            )
            for w, s, e, c in (
                ("um", 0.5, 2.0, 0.9),
                ("dois", 2.3, 3.4, 0.9),
                ("tres", 8.0, 9.0, 0.9),
            ):
                conn.execute(
                    "INSERT INTO dialogue_word (utterance_id, video_id, word, start_s, end_s, confidence) "
                    "VALUES (1, 102, ?, ?, ?, ?)",
                    (w, s, e, c),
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

    def test_ducking_via_transcript_com_in_out_e_clipe_reverso_ignorado(self):
        resp = self.client.post(
            "/api/audio/ducking",
            headers=auth_headers(),
            json={
                "alvo": {"id": "mus1", "timeline_start": 0.0, "duracao_s": 12.0},
                "vozes": [
                    {
                        "id": "v1",
                        "video_id": 101,
                        "in": 1.0,
                        "out": 11.0,
                        "timeline_start": 0.0,
                        "speed": 1.0,
                    },
                    {
                        "id": "v_rev",
                        "video_id": 102,
                        "in": 0.0,
                        "out": 10.0,
                        "timeline_start": 0.0,
                        "speed": -1.0,
                        "reverse": True,
                    },
                ],
            },
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data["ok"])
        self.assertFalse(data["aproximado"])
        self.assertIsNone(data["aviso"])
        self.assertEqual(data["fala_count"], 2)  # 0.5-3.4 e 8.0-9.0 (palavra "fora" descartada)
        self.assertEqual(data["keyframes_meta"]["fontes"], ["v1"])
        self.assertTrue(data["keyframes_meta"]["assinatura"])

        pts = data["points"]
        duck_lin = automacao.db_para_ganho(-12.0)
        self.assertAlmostEqual(automacao.amostrar(pts, 0.5), duck_lin, places=3)
        self.assertAlmostEqual(automacao.amostrar(pts, 8.0), duck_lin, places=3)
        self.assertAlmostEqual(automacao.amostrar(pts, 10.8), 1.0, places=3)

    def test_ducking_fallback_dialogue_word_e_speed(self):
        resp = self.client.post(
            "/api/audio/ducking",
            headers=auth_headers(),
            json={
                "alvo_inicio_s": 1.0,
                "alvo_duracao_s": 10.0,
                "vozes": [
                    {
                        "id": "v2",
                        "video_id": 102,
                        "in": 0.0,
                        "out": 10.0,
                        "timeline_start": 1.0,
                        "speed": 2.0,
                    }
                ],
            },
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data["ok"])
        self.assertFalse(data["aproximado"])
        self.assertIsNone(data["aviso"])
        # Em speed=2.0, fala 8.0-9.0 s vira 1.0 + 4.0..4.5 = 5.0..5.5 s na timeline -> local 4.0..4.5 s
        duck_lin = automacao.db_para_ganho(-12.0)
        self.assertAlmostEqual(automacao.amostrar(data["points"], 4.2), duck_lin, places=3)

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg nao disponivel no PATH")
    def test_ducking_fallback_silencedetect_sem_transcricao(self):
        ivs = detectar_silencio(self.wav_fala, limiar_db=-35.0, min_dur_s=0.3)
        self.assertGreaterEqual(len(ivs), 2)

        resp = self.client.post(
            "/api/audio/ducking",
            headers=auth_headers(),
            json={
                "alvo_inicio_s": 0.0,
                "alvo_duracao_s": 12.0,
                "vozes": [
                    {
                        "id": "v3",
                        "video_id": 103,
                        "in": 0.0,
                        "out": 12.0,
                        "timeline_start": 0.0,
                    }
                ],
            },
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data["ok"])
        self.assertTrue(data["aproximado"])
        self.assertEqual(data["aviso"], "DUCKING_SEM_TRANSCRICAO")
        self.assertGreaterEqual(data["fala_count"], 2)
        duck_lin = automacao.db_para_ganho(-12.0)
        self.assertAlmostEqual(automacao.amostrar(data["points"], 1.0), duck_lin, places=3)
        self.assertAlmostEqual(automacao.amostrar(data["points"], 8.5), duck_lin, places=3)

    def test_ducking_ignora_clipe_sem_midia_quando_ha_voz_valida(self):
        resp_misto = self.client.post(
            "/api/audio/ducking",
            headers=auth_headers(),
            json={
                "alvo_inicio_s": 0.0,
                "alvo_duracao_s": 12.0,
                "vozes": [
                    {
                        "id": "v1",
                        "video_id": 101,
                        "in": 1.0,
                        "out": 11.0,
                        "timeline_start": 0.0,
                    },
                    {
                        "id": "v_inexistente",
                        "video_id": 999999,
                        "in": 0.0,
                        "out": 10.0,
                        "timeline_start": 0.0,
                    },
                ],
            },
        )
        self.assertEqual(resp_misto.status_code, 200, resp_misto.text)
        data = resp_misto.json()
        self.assertEqual(data["keyframes_meta"]["fontes"], ["v1"])
        self.assertEqual(data["fala_count"], 2)

        resp_so_inexistente = self.client.post(
            "/api/audio/ducking",
            headers=auth_headers(),
            json={
                "alvo_inicio_s": 0.0,
                "alvo_duracao_s": 12.0,
                "vozes": [
                    {
                        "id": "v_inexistente",
                        "video_id": 999999,
                        "in": 0.0,
                        "out": 10.0,
                        "timeline_start": 0.0,
                    }
                ],
            },
        )
        self.assertEqual(resp_so_inexistente.status_code, 404)


if __name__ == "__main__":
    unittest.main()
