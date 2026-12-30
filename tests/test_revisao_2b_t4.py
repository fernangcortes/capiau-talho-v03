"""Testes de regressao para os achados da revisao cruzada T4 do Estagio 2B (backend)."""
from __future__ import annotations

import sqlite3
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import numpy as np
import pytest
from fastapi import HTTPException

from src.api.routes import audio_automacao
from src.export.video_render import cadeia_audio, comando, execucao, fidelidade, modelo
from src.media import audio_denoise


def test_denoisar_mono_por_canal_com_mix_nao_explode_broadcast(tmp_path):
    """Achado #1: mono lido com always_2d=True (N,1) + mix < 1.0 nao pode gerar matriz (N,N)."""
    origem = tmp_path / "mono.wav"
    origem.write_bytes(b"ORIG")
    destino = tmp_path / "out" / "tratado.wav"
    gravado = {}

    class _MotorConstante:
        def run(self, bloco, sr):
            return SimpleNamespace(samples=np.ones_like(bloco, dtype=np.float32))

    def _ler_mono_2d(_wav, always_2d=False):
        assert always_2d is True
        return np.full((2400, 1), 0.2, dtype=np.float32), 48000

    def _gravar_cap(caminho, dados, sr):
        gravado["shape"] = tuple(dados.shape)
        gravado["dados"] = np.array(dados, copy=True)
        Path(caminho).write_bytes(b"WAV")

    with mock.patch.object(
        audio_denoise,
        "motor_disponivel",
        return_value={"ok": True, "sherpa_onnx": True, "modelo": True, "motivo": None},
    ), mock.patch.object(
        audio_denoise, "hash_modelo_confere", return_value=(True, None)
    ), mock.patch.object(
        audio_denoise, "_decodificar_wav", lambda src, tmp, hz: None
    ), mock.patch.object(
        audio_denoise, "_ler_wav", _ler_mono_2d
    ), mock.patch.object(
        audio_denoise, "_gravar_wav", _gravar_cap
    ), mock.patch.object(
        audio_denoise, "_carregar_denoise", lambda c, m, a, sl: (_MotorConstante(), [])
    ):
        res = audio_denoise.denoisar(origem, destino, 12.0, por_canal=True, mix=0.5)

    assert res["ok"] is True, res.get("erro")
    assert gravado["shape"] == (2400,)
    assert np.allclose(gravado["dados"], 0.6, atol=1e-5)


def test_denoisar_captura_attribute_error_de_versao_incompativel(tmp_path):
    """Achado #11: AttributeError do _carregar_denoise vira dict ok=False sem vazar excecao."""
    origem = tmp_path / "orig.wav"
    origem.write_bytes(b"ORIG")
    destino = tmp_path / "out" / "tratado.wav"

    def _carregar_incompativel(_c, _m, _a, _sl):
        raise AttributeError("sherpa-onnx sem OfflineSpeechDenoiserDpdfNetModelConfig")

    with mock.patch.object(
        audio_denoise,
        "motor_disponivel",
        return_value={"ok": True, "sherpa_onnx": True, "modelo": True, "motivo": None},
    ), mock.patch.object(
        audio_denoise, "hash_modelo_confere", return_value=(True, None)
    ), mock.patch.object(
        audio_denoise, "_decodificar_wav", lambda src, tmp, hz: None
    ), mock.patch.object(
        audio_denoise,
        "_ler_wav",
        lambda _wav, always_2d=False: (np.zeros((1600,), dtype=np.float32), 48000),
    ), mock.patch.object(
        audio_denoise, "_carregar_denoise", _carregar_incompativel
    ):
        res = audio_denoise.denoisar(origem, destino, 12.0)

    assert res["ok"] is False
    assert "AttributeError" in (res["erro"] or "")
    assert not destino.exists()
    assert list(destino.parent.iterdir()) == []


def test_cadeia_audio_prepasse_drena_stderr_grande_sem_deadlock():
    """Achado #2: _executar_subprocesso nao trava quando stderr passa de 64 KiB e comando usa -nostats."""
    cmd_ff = cadeia_audio.comando_prepasse("in.mp4", 0.0, 2.0, [], "out.wav")
    assert "-v" in cmd_ff and "error" in cmd_ff
    assert "-nostats" in cmd_ff

    # 200 KiB no stderr (50x o buffer de pipe padrao de 4 KiB no Windows)
    cmd_ok = [
        sys.executable,
        "-c",
        "import sys; sys.stderr.write('A' * 200000); sys.stderr.flush()",
    ]
    cadeia_audio._executar_subprocesso(cmd_ok, cancelado=None)

    cmd_err = [
        sys.executable,
        "-c",
        "import sys; sys.stderr.write('B' * 100000 + 'ERRO_FINAL_SENTINELA'); sys.stderr.flush(); sys.exit(2)",
    ]
    with pytest.raises(RuntimeError, match="ERRO_FINAL_SENTINELA"):
        cadeia_audio._executar_subprocesso(cmd_err, cancelado=None)


def test_fidelidade_ducking_desatualizado_aceita_snapshot_js_real():
    """Achado #3: preflight detecta voz movida ou aparada usando chaves reais do JS (timelineStartFrame/in/out)."""
    def _seq_com_voz(start_s: float, in_s: float, out_s: float):
        return modelo.normalizar({
            "version": 2,
            "fps": 24,
            "tracks": [
                {"id": "A1", "kind": "audio"},
                {"id": "A2", "kind": "audio"},
            ],
            "clips": [
                {
                    "id": "v1",
                    "track": "A1",
                    "timeline_start": start_s,
                    "in": in_s,
                    "out": out_s,
                    "video_id": 1,
                },
                {
                    "id": "m1",
                    "track": "A2",
                    "timeline_start": 0.0,
                    "in": 0.0,
                    "out": 10.0,
                    "video_id": 2,
                    "keyframes": {
                        "volume": [
                            {"time_offset_s": 0.0, "value": 1.0, "easing": "linear"},
                            {"time_offset_s": 2.0, "value": 0.25, "easing": "linear"},
                        ]
                    },
                    "keyframes_meta": {
                        "volume": {
                            "origem": "ducking",
                            "fontes": ["v1"],
                            "fontes_snapshot": [
                                {
                                    "id": "v1",
                                    "video_id": 1,
                                    "track": "A1",
                                    "timelineStartFrame": 48,  # 2.0s @ 24fps
                                    "inFrame": 24,             # 1.0s
                                    "outFrame": 120,           # 5.0s
                                    "in": 1.0,
                                    "out": 5.0,
                                    "speed": 1.0,
                                    "reverse": False,
                                    "disabled": False,
                                }
                            ],
                        }
                    },
                },
            ],
        })

    rel_midia = SimpleNamespace(
        ausentes=[],
        originais_indisponiveis=[],
        usa_proxy_fallback=False,
        usa_proxies=False,
        clipes_proxy=[],
        sem_referencia=[],
        fontes={},
    )
    pedido = modelo.Pedido(timeline_id=1)

    # Sem mudanca -> nenhum aviso DUCKING_DESATUALIZADO
    rep_ok = fidelidade.relatorio(_seq_com_voz(2.0, 1.0, 5.0), pedido, rel_midia)
    assert "DUCKING_DESATUALIZADO" not in [a["codigo"] for a in rep_ok["avisos"]]

    # Clipe de voz movido de 2.0s para 3.5s -> dispara DUCKING_DESATUALIZADO
    rep_movido = fidelidade.relatorio(_seq_com_voz(3.5, 1.0, 5.0), pedido, rel_midia)
    assert "DUCKING_DESATUALIZADO" in [a["codigo"] for a in rep_movido["avisos"]]

    # Clipe de voz aparado no inicio (in: 1.0 -> 2.0) -> dispara DUCKING_DESATUALIZADO
    rep_trim_in = fidelidade.relatorio(_seq_com_voz(2.0, 2.0, 5.0), pedido, rel_midia)
    assert "DUCKING_DESATUALIZADO" in [a["codigo"] for a in rep_trim_in["avisos"]]

    # Clipe de voz aparado no fim (out: 5.0 -> 4.0) -> dispara DUCKING_DESATUALIZADO
    rep_trim_out = fidelidade.relatorio(_seq_com_voz(2.0, 1.0, 4.0), pedido, rel_midia)
    assert "DUCKING_DESATUALIZADO" in [a["codigo"] for a in rep_trim_out["avisos"]]


def test_fidelidade_audio_dynamics_defaults_e_ignora_pista_muda_ou_video():
    """Achado #9: defaults omitidos de audio_dynamics avisam; pistas mudas/video nao acionam."""
    rel_midia = SimpleNamespace(
        ausentes=[],
        originais_indisponiveis=[],
        usa_proxy_fallback=False,
        usa_proxies=False,
        clipes_proxy=[],
        sem_referencia=[],
        fontes={},
    )
    pedido = modelo.Pedido(timeline_id=1)

    # 1. Bloco audio_dynamics sem campos explicitos -> defaults ativos (gate -45, ratio 2.0)
    seq_default = modelo.normalizar({
        "version": 2,
        "fps": 24,
        "tracks": [{"id": "A1", "kind": "audio"}],
        "clips": [
            {
                "id": "a_def",
                "track": "A1",
                "timeline_start": 0.0,
                "in": 0.0,
                "out": 3.0,
                "video_id": 1,
                "effects": [{"type": "audio_dynamics"}],
            }
        ],
    })
    cfg_ff = {**comando.DEFAULTS_RENDER, "render.audio_cadeia": "ffmpeg"}
    with mock.patch.object(fidelidade, "config_render", return_value=cfg_ff):
        rep_def = fidelidade.relatorio(seq_default, pedido, rel_midia)
    cods_def = {a["codigo"] for a in rep_def["avisos"]}
    assert "JOELHO_COMPRESSOR_LIMITADO" in cods_def
    assert "DETECTOR_GATE_DIVERGENTE" in cods_def

    # 2. audio_dynamics apenas em pista de audio MUDA e pista de VIDEO -> nenhum aviso de dinamica
    seq_muda = modelo.normalizar({
        "version": 2,
        "fps": 24,
        "tracks": [
            {"id": "V1", "kind": "video"},
            {"id": "A1", "kind": "audio", "muted": True},
        ],
        "clips": [
            {
                "id": "v_dyn",
                "track": "V1",
                "timeline_start": 0.0,
                "in": 0.0,
                "out": 3.0,
                "video_id": 1,
                "effects": [{"type": "audio_dynamics", "gate_db": -30, "comp_ratio": 4}],
            },
            {
                "id": "a_muda",
                "track": "A1",
                "timeline_start": 0.0,
                "in": 0.0,
                "out": 3.0,
                "video_id": 1,
                "effects": [{"type": "audio_dynamics", "gate_db": -30, "comp_ratio": 4}],
            },
        ],
    })
    cfg_nav = {**comando.DEFAULTS_RENDER, "render.audio_cadeia": "navegador"}
    with mock.patch.object(fidelidade, "config_render", return_value=cfg_nav):
        rep_muda = fidelidade.relatorio(seq_muda, pedido, rel_midia, audio_navegador={"ok": True})
    cods_muda = {a["codigo"] for a in rep_muda["avisos"]}
    assert "AUDIO_CADEIA_NAVEGADOR" not in cods_muda
    assert "JOELHO_COMPRESSOR_LIMITADO" not in cods_muda
    assert "DETECTOR_GATE_DIVERGENTE" not in cods_muda


def test_ducking_trata_erro_ffmpeg_sem_500(tmp_path):
    """Achado #6: falha em detectar_silencio devolve HTTP 400 (ou pula se houver outra voz valida)."""
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE transcript (video_id INTEGER, word TEXT, start_time REAL, end_time REAL, confidence REAL)")

    midia_ok = tmp_path / "voz_ok.mp4"
    midia_ok.write_bytes(b"OK")
    midia_ruim = tmp_path / "sem_audio.mp4"
    midia_ruim.write_bytes(b"NO_AUDIO")

    def _fake_get_video(_conn, vid):
        if vid == 10:
            return {"id": 10, "filepath": str(midia_ruim), "duration": 5.0}
        if vid == 11:
            return {"id": 11, "filepath": str(midia_ok), "duration": 5.0}
        return None

    def _fake_silencio(caminho, in_s=0.0, out_s=None, **_kw):
        if Path(caminho) == midia_ruim:
            raise RuntimeError("ffmpeg silencedetect falhou: Output file does not contain any stream")
        return [(1.0, 2.5)]

    # Caso 1: unico clipe de voz falha no silencedetect -> HTTP 400 limpo (nao 500)
    req_so_ruim = audio_automacao.DuckingRequest(
        alvo_inicio_s=0.0,
        alvo_duracao_s=5.0,
        vozes=[audio_automacao.ClipeVozDucking(id="c_ruim", video_id=10, in_s=0.0, out_s=5.0, timeline_start=0.0)],
    )
    with mock.patch.object(audio_automacao.MediaRepository, "get_video", side_effect=_fake_get_video), \
         mock.patch.object(audio_automacao, "detectar_silencio", side_effect=_fake_silencio):
        with pytest.raises(HTTPException) as exc_info:
            audio_automacao.gerar_ducking(req_so_ruim, conn=conn)
    assert exc_info.value.status_code == 400
    assert "video 10" in str(exc_info.value.detail)

    # Caso 2: mistura clipe sem audio + clipe valido -> sucesso 200 usando o valido
    req_misto = audio_automacao.DuckingRequest(
        alvo_inicio_s=0.0,
        alvo_duracao_s=5.0,
        vozes=[
            audio_automacao.ClipeVozDucking(id="c_ruim", video_id=10, in_s=0.0, out_s=5.0, timeline_start=0.0),
            audio_automacao.ClipeVozDucking(id="c_ok", video_id=11, in_s=0.0, out_s=5.0, timeline_start=0.0),
        ],
    )
    with mock.patch.object(audio_automacao.MediaRepository, "get_video", side_effect=_fake_get_video), \
         mock.patch.object(audio_automacao, "detectar_silencio", side_effect=_fake_silencio):
        resp = audio_automacao.gerar_ducking(req_misto, conn=conn)
    assert resp["ok"] is True
    assert resp["fala_count"] == 1
    assert resp["keyframes_meta"]["fontes"] == ["c_ok"]
    conn.close()


def test_execucao_fecha_navegador_antes_de_limpar_tmpdir_audio(tmp_path, monkeypatch):
    """Achado #7: navegador_job.fechar() deve rodar ANTES de _limpar(tmpdir_audio) no finally."""
    eventos = []

    seq = modelo.normalizar({
        "version": 2,
        "fps": 24,
        "tracks": [{"id": "A1", "kind": "audio"}],
        "clips": [
            {
                "id": "a1",
                "track": "A1",
                "timeline_start": 0.0,
                "in": 0.0,
                "out": 2.0,
                "video_id": 1,
                "effects": [{"type": "audio_dynamics", "gate_db": -40, "comp_ratio": 3}],
            }
        ],
    })
    pedido = modelo.Pedido(timeline_id=77)
    destino = tmp_path / "saida.mp4"

    class _FakeNav:
        def __init__(self, pasta, **_kw):
            self.pasta = Path(pasta)
            self.pasta.mkdir(parents=True, exist_ok=True)
            eventos.append("nav_init")

        def fechar(self):
            eventos.append("nav_fechar")

    def _fake_limpar(caminhos, pastas):
        if any(Path(p).name.endswith("_audio") for p in pastas):
            eventos.append("limpar_audio")

    def _fake_montar_cadeias(*_args, **_kwargs):
        raise RuntimeError("erro simulado no meio da cadeia")

    fake_rel_midia = SimpleNamespace(
        ausentes=[],
        originais_indisponiveis=[],
        usa_proxy_fallback=False,
        usa_proxies=False,
        clipes_proxy=[],
        sem_referencia=[],
        recusas=[],
        fontes={},
    )
    monkeypatch.setattr(execucao, "Navegador", _FakeNav)
    monkeypatch.setattr(execucao, "_limpar", _fake_limpar)
    monkeypatch.setattr(execucao.cadeia_audio, "montar_cadeias", _fake_montar_cadeias)
    monkeypatch.setattr(execucao.midia, "resolver_fontes", lambda *_a, **_kw: fake_rel_midia)
    monkeypatch.setattr(execucao, "assegurar_destino_seguro", lambda _d: tmp_path)
    monkeypatch.setattr(
        execucao.comando,
        "config_render",
        lambda *_a, **_kw: {
            **comando.DEFAULTS_RENDER,
            "render.audio_cadeia": "navegador",
            "render.output_dir": str(tmp_path),
        },
    )
    monkeypatch.setattr(execucao.comando, "_resolver_encoder", lambda *_a, **_kw: ("libx264", [], False))

    res = execucao._render_job(seq, pedido)
    assert res["ok"] is False
    assert "nav_fechar" in eventos
    # O ultimo _limpar_audio (no finally) DEVE acontecer DEPOIS de nav_fechar
    assert eventos.index("nav_fechar") < len(eventos) - 1 - eventos[::-1].index("limpar_audio")


def test_nivelador_speed_e_reverse_alinham_dominio_timeline(tmp_path):
    """Nivelador respeita speed != 1.0 e reverse=True, gerando tempos em [0, dur/speed]."""
    import math
    import wave

    from fastapi.testclient import TestClient

    from src.api.server import app
    from src.config import CONFIG
    from src.db.connection import get_db
    from src.db.schema import init_db
    from src.media.audio_analise import calcular_nivelador
    from tests.auth_helpers import auth_headers

    sr = 16000
    n_bloco = 2 * sr  # 2 s cada -> total 4 s
    t = np.arange(n_bloco, dtype=np.float64) / float(sr)
    portadora = np.sin(2.0 * math.pi * 440.0 * t)
    rms_base = float(np.sqrt(np.mean(portadora ** 2)))
    bloco_forte = (portadora * ((10.0 ** (-12.0 / 20.0)) / rms_base)).astype(np.float32)
    bloco_fraco = (portadora * ((10.0 ** (-30.0 / 20.0)) / rms_base)).astype(np.float32)
    sinal_assimetrico = np.concatenate([bloco_forte, bloco_fraco])  # 0..2s forte, 2..4s fraco

    # Direto em 2x: dominio [0, 2.0s]; inicio forte recebe ganho menor que fim fraco
    res_2x = calcular_nivelador(sinal_assimetrico, taxa=sr, forca=0.6, modo="baixar", speed=2.0, reverse=False)
    pts_2x = res_2x["points"]
    assert pts_2x and max(p["time_offset_s"] for p in pts_2x) <= 2.0 + 1e-6
    assert pts_2x[0]["value"] < pts_2x[-1]["value"]

    # Direto em 0.5x: dominio [0, 8.0s]
    res_05x = calcular_nivelador(sinal_assimetrico, taxa=sr, forca=0.6, modo="baixar", speed=0.5, reverse=False)
    pts_05x = res_05x["points"]
    assert pts_05x and max(p["time_offset_s"] for p in pts_05x) > 4.0
    assert max(p["time_offset_s"] for p in pts_05x) <= 8.0 + 1e-6

    # Reverso em 2x: inicio passa a ser o trecho fraco (ganho maior) e fim o forte (ganho menor)
    res_rev = calcular_nivelador(sinal_assimetrico, taxa=sr, forca=0.6, modo="baixar", speed=2.0, reverse=True)
    pts_rev = res_rev["points"]
    assert pts_rev and max(p["time_offset_s"] for p in pts_rev) <= 2.0 + 1e-6
    assert pts_rev[0]["value"] > pts_rev[-1]["value"]

    # Via rota HTTP (com speed e reverse) usando banco isolado
    wav_path = tmp_path / "assim.wav"
    pcm = np.clip(sinal_assimetrico * 32767.0, -32768.0, 32767.0).astype("<i2")
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())

    orig_db = CONFIG.DB_PATH
    orig_proxies = CONFIG.PROXIES_DIR
    try:
        CONFIG.DB_PATH = tmp_path / "niv_h2.db"
        CONFIG.PROXIES_DIR = tmp_path / "proxies"
        CONFIG.PROXIES_DIR.mkdir(parents=True, exist_ok=True)
        init_db(CONFIG.DB_PATH)
        with get_db() as conn:
            conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'P')")
            conn.execute(
                "INSERT INTO video (id, project_id, filename, filepath, hash, duration) VALUES (501, 1, 'assim.wav', ?, 'h501', 4.0)",
                (str(wav_path),),
            )
            conn.commit()
        client = TestClient(app)
        resp = client.post(
            "/api/audio/nivelador",
            headers=auth_headers(),
            json={"video_id": 501, "in": 0.0, "out": 4.0, "forca": 0.6, "modo": "baixar", "speed": 2.0, "reverse": True},
        )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["keyframes_meta"]["params"]["speed"] == 2.0
        assert data["keyframes_meta"]["params"]["reverse"] is True
        assert max(p["time_offset_s"] for p in data["points"]) <= 2.0 + 1e-6
        assert data["points"][0]["value"] > data["points"][-1]["value"]
    finally:
        CONFIG.DB_PATH = orig_db
        CONFIG.PROXIES_DIR = orig_proxies


def test_nivelador_modo_subir_recusado_com_400(tmp_path):
    """Na v1 (teto 0 dB / 1.0), POST /api/audio/nivelador recusa modo='subir' com HTTP 400."""
    from fastapi.testclient import TestClient

    from src.api.server import app
    from src.config import CONFIG
    from src.db.schema import init_db
    from tests.auth_helpers import auth_headers

    orig_db = CONFIG.DB_PATH
    try:
        CONFIG.DB_PATH = tmp_path / "niv_subir.db"
        init_db(CONFIG.DB_PATH)
        client = TestClient(app)
        resp = client.post(
            "/api/audio/nivelador",
            headers=auth_headers(),
            json={"video_id": 1, "in": 0.0, "out": 2.0, "modo": "subir"},
        )
        assert resp.status_code == 400
        detail = resp.json()["detail"].lower()
        assert "0 db" in detail
        assert "baixar" in detail
    finally:
        CONFIG.DB_PATH = orig_db


def test_rotas_post_audio_exigem_require_local_auth(tmp_path):
    """POST /api/audio/ducking, /api/audio/nivelador e /api/video/{id}/audio/render exigem token local e Origin/Host local."""
    from fastapi.testclient import TestClient

    from src.api.routes import media as media_routes
    from src.api.security import require_local_auth
    from src.api.server import app
    from src.config import CONFIG
    from src.db.schema import init_db
    from tests.auth_helpers import auth_headers

    alvos = {
        "/api/audio/ducking": ("POST", {"alvo_inicio_s": 0.0, "alvo_duracao_s": 2.0, "vozes": []}),
        "/api/audio/nivelador": ("POST", {"video_id": 999, "in": 0.0, "out": 2.0, "modo": "baixar"}),
        "/api/video/{video_id}/audio/render": ("POST", {"in": 0.0, "out": 2.0, "cadeia": ["loudnorm:-16:-1.5"]}),
    }

    todas_rotas = list(app.routes) + list(audio_automacao.router.routes) + list(media_routes.router.routes)
    for path_tmpl in alvos:
        rota = next((r for r in todas_rotas if getattr(r, "path", None) == path_tmpl and "POST" in getattr(r, "methods", set())), None)
        assert rota is not None, f"Rota POST {path_tmpl} nao encontrada"
        assert any(d.call is require_local_auth for d in rota.dependant.dependencies), f"Falta require_local_auth em {path_tmpl}"

    orig_db = CONFIG.DB_PATH
    try:
        CONFIG.DB_PATH = tmp_path / "auth_audio.db"
        init_db(CONFIG.DB_PATH)
        client = TestClient(app)
        for path_tmpl, (method, payload) in alvos.items():
            url = path_tmpl.replace("{video_id}", "999")
            assert client.request(method, url, json=payload).status_code == 401
            assert client.request(method, url, headers={"Authorization": "Bearer invalido"}, json=payload).status_code == 401
            assert client.request(method, url, headers=auth_headers({"Origin": "https://atacante.exemplo"}), json=payload).status_code == 403
            assert client.request(method, url, headers=auth_headers({"Host": "atacante.exemplo:8000"}), json=payload).status_code == 403
            r_ok = client.request(method, url, headers=auth_headers({"Origin": "http://127.0.0.1:8000"}), json=payload)
            assert r_ok.status_code not in (401, 403), f"{url} retornou {r_ok.status_code} com auth valida"
    finally:
        CONFIG.DB_PATH = orig_db


def test_comando_nao_escreve_filter_complex_txt_quando_destino_nao_validado(tmp_path):
    """Com destino_validado=False, comando.montar_comando nao cria .filter_complex.txt no disco nem no temp."""
    import tempfile

    wav_curto = tmp_path / "curto.wav"
    wav_curto.write_bytes(b"RIFF")
    vid_mp4 = tmp_path / "base.mp4"
    vid_mp4.write_bytes(b"MP4")

    clipes = [
        {"id": "v_base", "type": "video", "track": "V1", "timeline_start": 0.0, "in": 0.0, "out": 10.0, "video_id": 1}
    ]
    for k in range(10):
        pts = [{"time_offset_s": round(j * 0.009, 4), "value": 0.3 + 0.5 * ((j % 2) == 0), "easing": "linear"} for j in range(100)]
        clipes.append({"id": f"a_{k}", "type": "audio", "track": "A1", "timeline_start": float(k), "in": 0.0, "out": 1.0, "video_id": 2, "keyframes": {"volume": pts}})

    seq = modelo.normalizar({
        "version": 2,
        "fps": 24,
        "width": 320,
        "height": 180,
        "tracks": [{"id": "V1", "kind": "video", "order": 0}, {"id": "A1", "kind": "audio", "order": 1}],
        "clips": clipes,
    })
    pedido = modelo.Pedido(timeline_id=99, kind="draft")

    class _FonteFake:
        def __init__(self, c):
            self.caminho = c
            self.wav_tratado = None

    class _RelMidiaFake:
        def __init__(self):
            self.fontes = {"v_base": _FonteFake(vid_mp4), **{f"a_{k}": _FonteFake(wav_curto) for k in range(10)}}

        def callback_tratado(self):
            return lambda c: None

    pasta_out = tmp_path / "out_dir"
    pasta_out.mkdir(parents=True, exist_ok=True)
    destino = pasta_out / "saida.mp4"
    tmp_dir = Path(tempfile.gettempdir())
    antes_tmp = {p.name for p in tmp_dir.glob("capiau_fc_*.filter_complex.txt")}

    res_nao_validado = comando.montar_comando(seq, pedido, destino, rel_midia=_RelMidiaFake(), destino_validado=False)
    assert res_nao_validado["filter_complex_script"] is None
    assert "-filter_complex" in res_nao_validado["cmd"]
    assert "-/filter_complex" not in res_nao_validado["cmd"]
    assert list(pasta_out.glob("*.filter_complex.txt")) == []
    depois_tmp = {p.name for p in tmp_dir.glob("capiau_fc_*.filter_complex.txt")}
    assert depois_tmp == antes_tmp

    res_validado = comando.montar_comando(seq, pedido, destino, rel_midia=_RelMidiaFake(), destino_validado=True)
    assert res_validado["filter_complex_script"] is not None
    assert "-/filter_complex" in res_validado["cmd"]
    assert Path(res_validado["filter_complex_script"]).is_file()
