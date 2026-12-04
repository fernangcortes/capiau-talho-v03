"""Testes de paridade real com o navegador headless (Etapa 2): null tests MA1-MA6, R10 e aborto."""
from __future__ import annotations

import hashlib
import math
import shutil
import subprocess
import threading
import time
from pathlib import Path

import numpy as np
import pytest

from src.export.video_render import cadeia_audio, grafo_audio, wav_f32
from src.navegador import CapturaCancelada, Navegador, navegador_utilizavel, orfaos

pytestmark = pytest.mark.skipif(
    not navegador_utilizavel(),
    reason="Playwright/Edge/Chrome indisponível neste ambiente.",
)

EFEITOS_COMPLETA = [
    {"type": "audio_eq", "hpf": 80, "low": 3, "mid": -2, "high": 4},
    {"type": "audio_dynamics", "gate_db": -35, "comp_ratio": 4, "comp_thresh_db": -22, "makeup_db": 1},
]


def _sinal_fala(dur_s: float, sr: int = 48000, amp: float = 0.28) -> np.ndarray:
    n = int(round(dur_s * sr))
    t = np.arange(n, dtype=np.float32) / float(sr)
    ciclo = np.mod(t, 2.2)
    ativo = (ciclo < 1.55).astype(np.float32)
    env = ativo * (0.55 + 0.45 * np.sin(2.0 * np.pi * 4.2 * t)).astype(np.float32) * np.float32(amp)
    env = env + (1.0 - ativo) * np.float32(0.0015)
    l = env * (0.55 * np.sin(2.0 * np.pi * 220.0 * t) + 0.30 * np.sin(2.0 * np.pi * 580.0 * t))
    r = env * (0.50 * np.sin(2.0 * np.pi * 240.0 * t) + 0.35 * np.sin(2.0 * np.pi * 620.0 * t))
    return np.column_stack([l, r]).astype(np.float32)


def _escrever_wav(caminho: Path, arr: np.ndarray, *, taxa: int = 48000, canais: int = 2) -> Path:
    bruto = caminho.with_suffix(".raw.f32")
    bruto.write_bytes(np.ascontiguousarray(arr, dtype=np.float32).tobytes())
    try:
        return wav_f32.escrever_wav_f32(caminho, [bruto], taxa=taxa, canais=canais)
    finally:
        bruto.unlink(missing_ok=True)


def _ler_wav(caminho: Path) -> np.ndarray:
    info = wav_f32.ler_cabecalho_wav(caminho)
    with caminho.open("rb") as fh:
        fh.seek(info.offset_dados)
        raw = fh.read(info.bytes_dados)
    return np.frombuffer(raw, dtype=np.float32).reshape(-1, info.canais)


def _sha256(arr: np.ndarray) -> str:
    return hashlib.sha256(np.ascontiguousarray(arr, dtype=np.float32).tobytes()).hexdigest()


def test_paridade_determinismo_e_janelas_contra_inteiro(tmp_path):
    # MA2: Determinismo (mesmo SHA-256 em 2 execuções)
    wav_det_in = _escrever_wav(tmp_path / "det_in.wav", _sinal_fala(2.0))
    det1 = tmp_path / "det1.wav"
    det2 = tmp_path / "det2.wav"

    # MA1: Janelas 12 s x inteiro 40 s = 0 amostras diferentes
    wav_40_in = _escrever_wav(tmp_path / "in_40.wav", _sinal_fala(40.0))
    out_int = tmp_path / "out_int.wav"
    out_jan = tmp_path / "out_jan.wav"

    with Navegador(tmp_path / "nav", rotulo="paridade_ma1_ma2") as nav:
        cadeia_audio.processar_wav(wav_det_in, det1, EFEITOS_COMPLETA, nav)
        cadeia_audio.processar_wav(wav_det_in, det2, EFEITOS_COMPLETA, nav)
        assert _sha256(_ler_wav(det1)) == _sha256(_ler_wav(det2))

        cadeia_audio.processar_wav(
            wav_40_in, out_int, EFEITOS_COMPLETA, nav, janela_s=120.0, limite_unica_s=150.0
        )
        res_jan = cadeia_audio.processar_wav(
            wav_40_in, out_jan, EFEITOS_COMPLETA, nav, janela_s=12.0, limite_unica_s=15.0
        )

    assert res_jan["janelas"] == 4
    arr_int = _ler_wav(out_int)
    arr_jan = _ler_wav(out_jan)
    assert arr_int.shape == arr_jan.shape
    assert int(np.sum(arr_int != arr_jan)) == 0


def test_latencia_compensada_e_mono_igual_estereo_duplicado(tmp_path):
    # MA6: impulso na posição 0 volta para posição 0 com compensar_latencia=True, e 288 sem compensar
    imp = np.zeros((4096, 2), dtype=np.float32)
    imp[0, :] = 0.8
    wav_imp = _escrever_wav(tmp_path / "imp.wav", imp)
    out_comp = tmp_path / "imp_comp.wav"
    out_sem = tmp_path / "imp_sem.wav"
    ef_comp = [{"type": "audio_dynamics", "gate_db": -90, "comp_ratio": 4, "comp_thresh_db": -18}]

    # Mono 1 canal vs estéreo duplicado -> 0 amostras diferentes
    mono = _sinal_fala(2.0)[:, 0:1]
    stereo_dup = np.repeat(mono, 2, axis=1)
    wav_mono = _escrever_wav(tmp_path / "mono.wav", mono, canais=1)
    wav_dup = _escrever_wav(tmp_path / "dup.wav", stereo_dup, canais=2)
    out_mono = tmp_path / "out_mono.wav"
    out_dup = tmp_path / "out_dup.wav"

    with Navegador(tmp_path / "nav", rotulo="lat_mono") as nav:
        cadeia_audio.processar_wav(wav_imp, out_comp, ef_comp, nav, compensar_latencia=True)
        cadeia_audio.processar_wav(wav_imp, out_sem, ef_comp, nav, compensar_latencia=False)
        cadeia_audio.processar_wav(wav_mono, out_mono, EFEITOS_COMPLETA, nav)
        cadeia_audio.processar_wav(wav_dup, out_dup, EFEITOS_COMPLETA, nav)

    assert int(np.argmax(np.abs(_ler_wav(out_comp)[:, 0]))) == 0
    assert int(np.argmax(np.abs(_ler_wav(out_sem)[:, 0]))) == 288

    a_mono = _ler_wav(out_mono)
    a_dup = _ler_wav(out_dup)
    assert int(np.sum(a_mono != a_dup)) == 0


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="FFmpeg indisponível.")
def test_eq_ffmpeg_corrigido_contra_pagina_abaixo_de_70db_re_sinal(tmp_path):
    # MA5: EQ-only no FFmpeg corrigido vs página WebAudio <= -70 dB re. o sinal
    wav_in = _escrever_wav(tmp_path / "eq_in.wav", _sinal_fala(3.0))
    wav_pg = tmp_path / "eq_pg.wav"
    wav_ff = tmp_path / "eq_ff.wav"
    ef_eq = [{"type": "audio_eq", "hpf": 80, "low": 6, "mid": -3, "high": 4}]

    with Navegador(tmp_path / "nav", rotulo="eq_ma5") as nav:
        cadeia_audio.processar_wav(wav_in, wav_pg, ef_eq, nav)

    filtros = grafo_audio._filtros_eq({
        "eq_on": True, "hpf_hz": 80.0, "low_db": 6.0, "mid_db": -3.0, "high_db": 4.0,
    })
    subprocess.run(
        [
            "ffmpeg", "-hide_banner", "-nostdin", "-y",
            "-i", str(wav_in), "-af", ",".join(filtros),
            "-c:a", "pcm_f32le", "-ar", "48000", "-ac", "2", str(wav_ff),
        ],
        check=True,
        capture_output=True,
    )

    a_pg = _ler_wav(wav_pg)
    a_ff = _ler_wav(wav_ff)
    rms_sinal = math.sqrt(float(np.mean(np.square(a_pg, dtype=np.float64))))
    rms_dif = math.sqrt(float(np.mean(np.square(a_pg - a_ff, dtype=np.float64))))
    dif_rel_db = 20.0 * math.log10(max(1e-12, rms_dif) / max(1e-12, rms_sinal))
    assert dif_rel_db <= -70.0


def test_ao_vivo_vs_offline_audiocontext_tap(tmp_path):
    # MA3: AudioContext real + AudioWorklet tap vs OfflineAudioContext
    sr = 48000
    arr_in = _sinal_fala(2.5, sr=sr)
    wav_in = _escrever_wav(tmp_path / "ma3_in.wav", arr_in)
    wav_off = tmp_path / "ma3_off.wav"

    with Navegador(tmp_path / "nav", rotulo="ma3_live") as nav:
        cadeia_audio.processar_wav(wav_in, wav_off, EFEITOS_COMPLETA, nav)
        info = wav_f32.ler_cabecalho_wav(wav_in)
        url_wav = nav.servidor.publicar_arquivo("wav_ma3", wav_in)
        saida_live = nav.servidor.reservar_saida("ma3_live.f32", limite_bytes=32 * 1024 * 1024)
        pg = nav.pagina(64, 64, rotulo="ma3")
        try:
            pg.abrir("ui/render_audio.html", pronto="window.RENDER_AUDIO_PRONTO === true")
            res = pg.avaliar(
                """async ({ urlWav, urlSaida, offsetDados, nFrames, efeitos }) => {
                    if (typeof AudioContext === "undefined") {
                        return { suportado: false };
                    }
                    const mod = await import("./js/audioCadeia.js");
                    const resp = await fetch(urlWav);
                    const ab = await resp.arrayBuffer();
                    const f32 = new Float32Array(ab, offsetDados, nFrames * 2);

                    const ctx = new AudioContext({ sampleRate: 48000 });
                    if (ctx.sampleRate !== 48000) {
                        await ctx.close();
                        return { suportado: false };
                    }
                    await ctx.suspend();
                    const tapCode = `class CapTapTest extends AudioWorkletProcessor {
                        constructor(opts) {
                            super();
                            this.startFrame = opts.processorOptions.startFrame;
                            this.totalColetar = opts.processorOptions.totalColetar;
                            this.coletado = 0;
                            this.l = new Float32Array(this.totalColetar);
                            this.r = new Float32Array(this.totalColetar);
                        }
                        process(inputs) {
                            const inp = inputs[0];
                            if (!inp || !inp[0]) return true;
                            const n = inp[0].length;
                            if (currentFrame + n <= this.startFrame) return true;
                            const srcOff = Math.max(0, this.startFrame - currentFrame);
                            const copiar = Math.min(n - srcOff, this.totalColetar - this.coletado);
                            const ch0 = inp[0];
                            const ch1 = inp[1] || inp[0];
                            for (let i = 0; i < copiar; i++) {
                                this.l[this.coletado + i] = ch0[srcOff + i];
                                this.r[this.coletado + i] = ch1[srcOff + i];
                            }
                            this.coletado += copiar;
                            if (this.coletado >= this.totalColetar) {
                                const inter = new Float32Array(this.totalColetar * 2);
                                for (let i = 0; i < this.totalColetar; i++) {
                                    inter[i * 2] = this.l[i];
                                    inter[i * 2 + 1] = this.r[i];
                                }
                                this.port.postMessage({ buffer: inter.buffer }, [inter.buffer]);
                                return false;
                            }
                            return true;
                        }
                    } registerProcessor("cap-tap-test", CapTapTest);`;
                    const tapUrl = URL.createObjectURL(new Blob([tapCode], { type: "text/javascript" }));
                    try {
                        await ctx.audioWorklet.addModule(tapUrl);
                        await mod.carregarGate(ctx, "js/audioGateWorklet.js");
                        const audioBuf = ctx.createBuffer(2, nFrames, 48000);
                        const c0 = audioBuf.getChannelData(0);
                        const c1 = audioBuf.getChannelData(1);
                        for (let i = 0; i < nFrames; i++) {
                            c0[i] = f32[i * 2];
                            c1[i] = f32[i * 2 + 1];
                        }
                        const p = mod.normalizarEfeitosAudio(efeitos);
                        const gate = mod.precisaGate(p) ? mod.criarGate(ctx) : null;
                        const nos = mod.criarNosCadeia(ctx);
                        mod.aplicarParametros(nos, gate, p);
                        const source = ctx.createBufferSource();
                        source.buffer = audioBuf;
                        const lat = (p && p.dynOn && p.compRatio > 1) ? 288 : 0;
                        const nowFrame = Math.round(ctx.currentTime * ctx.sampleRate);
                        const startFrame = nowFrame === 0 ? 0 : Math.ceil((nowFrame + 512) / 128) * 128;
                        const tap = new AudioWorkletNode(ctx, "cap-tap-test", {
                            numberOfInputs: 1,
                            numberOfOutputs: 1,
                            outputChannelCount: [2],
                            processorOptions: { startFrame, totalColetar: nFrames + lat },
                        });
                        const sil = ctx.createGain();
                        sil.gain.value = 0;
                        tap.connect(sil);
                        sil.connect(ctx.destination);
                        mod.ligarCadeia(nos, gate, source, tap, mod.topologiaCadeia(p, !!gate));

                        const coleta = new Promise((resolve, reject) => {
                            const to = setTimeout(() => reject(new Error("Timeout AudioWorklet tap")), 10000);
                            tap.port.onmessage = (ev) => { clearTimeout(to); resolve(ev.data.buffer); };
                        });
                        source.start(startFrame / ctx.sampleRate);
                        await ctx.resume();
                        const outBuf = await coleta;
                        const slice = new Float32Array(outBuf).subarray(lat * 2, (lat + nFrames) * 2);
                        const putResp = await fetch(urlSaida, {
                            method: "PUT",
                            body: new Blob([slice], { type: "application/octet-stream" }),
                        });
                        return { suportado: true, ok: putResp.ok };
                    } finally {
                        URL.revokeObjectURL(tapUrl);
                        await ctx.close();
                    }
                }""",
                {
                    "urlWav": url_wav,
                    "urlSaida": saida_live.url,
                    "offsetDados": info.offset_dados,
                    "nFrames": int(arr_in.shape[0]),
                    "efeitos": EFEITOS_COMPLETA,
                },
            )
        finally:
            pg.fechar()

    if not res.get("suportado"):
        pytest.skip("AudioContext 48 kHz não suportado neste ambiente headless.")

    assert res.get("ok") is True
    off_arr = _ler_wav(wav_off)
    live_arr = np.frombuffer(saida_live.caminho.read_bytes(), dtype=np.float32).reshape(-1, 2)
    corte = int(0.25 * sr)
    assert int(np.sum(live_arr[corte:] != off_arr[corte:])) == 0
    pico_antes = float(np.max(np.abs(live_arr[:corte] - off_arr[:corte])))
    pico_antes_db = 20.0 * math.log10(max(1e-12, pico_antes))
    assert pico_antes_db <= -35.0


def test_recriacao_pagina_sanidade_r10_e_aborto_no_meio(tmp_path):
    wav_in = _escrever_wav(tmp_path / "rec_in.wav", _sinal_fala(1.5))
    wav_out = tmp_path / "rec_out.wav"

    with Navegador(tmp_path / "nav_rec", rotulo="rec_r10") as nav:
        pg_ctx: dict = {}
        cadeia_audio.processar_wav(wav_in, wav_out, EFEITOS_COMPLETA, nav, pagina_ctx=pg_ctx)
        pg_inicial = pg_ctx["pagina"]

        # 1. Recriação por limite de 1800 s
        pg_ctx["segundos_processados"] = cadeia_audio.RECRIAR_PAGINA_A_CADA_S
        cadeia_audio.processar_wav(wav_in, wav_out, EFEITOS_COMPLETA, nav, pagina_ctx=pg_ctx)
        pg_pos_tempo = pg_ctx["pagina"]
        assert pg_pos_tempo is not pg_inicial
        assert pg_inicial._fechada is True

        # 2. Recriação após erro de página (fecha pw subjacente)
        pg_pos_tempo.pw.close()
        res_err = cadeia_audio.processar_wav(wav_in, wav_out, EFEITOS_COMPLETA, nav, pagina_ctx=pg_ctx)
        pg_pos_erro = pg_ctx["pagina"]
        assert pg_pos_erro is not pg_pos_tempo
        assert res_err["recriacoes_pagina"] >= 1

        # 3. Sanidade R10: entrada com energia + saída silenciosa -> RuntimeError
        pg_pos_erro.avaliar(
            "() => { window._origProc = window.RENDER_AUDIO.processar; "
            "window.RENDER_AUDIO.processar = async () => ({ ok: true, frames: 1, latencia: 0, "
            "rmsEntradaDb: -18.0, rmsSaidaDb: -160.0, peakSaidaDb: -160.0, usouGate: true, usouComp: true }); }"
        )
        with pytest.raises(RuntimeError, match="R10"):
            cadeia_audio.processar_wav(wav_in, wav_out, EFEITOS_COMPLETA, nav, pagina_ctx=pg_ctx)
        pg_ctx["pagina"].fechar() if pg_ctx.get("pagina") else None

    # 4. Aborto no meio de várias janelas: CapturaCancelada, processo morre <= 5 s e sem sobras .f32
    wav_longo = _escrever_wav(tmp_path / "longo.wav", _sinal_fala(10.0))
    out_abort = tmp_path / "out_abort.wav"
    pasta_nav = tmp_path / "nav_abort"
    nav2 = Navegador(pasta_nav, rotulo="abort_audio")
    pids: list[int] = []
    try:
        _ = nav2.info
        pids = list(nav2._pids)

        def _abortar_na_janela_1(atual: int, _total: int) -> None:
            if atual == 1:
                t = threading.Thread(target=nav2.abortar)
                t.start()
                t.join(timeout=2.0)

        with pytest.raises(CapturaCancelada):
            cadeia_audio.processar_wav(
                wav_longo,
                out_abort,
                EFEITOS_COMPLETA,
                nav2,
                janela_s=2.0,
                limite_unica_s=1.0,
                pre_s=0.5,
                pos_s=0.2,
                progresso=_abortar_na_janela_1,
            )
    finally:
        nav2.fechar()

    assert not out_abort.exists()
    assert list((pasta_nav / "saidas").rglob("*.f32")) == []
    deadline = time.monotonic() + 5.0
    while time.monotonic() < deadline:
        if not any(orfaos.processo_vivo(p) for p in pids):
            break
        time.sleep(0.1)
    assert not any(orfaos.processo_vivo(p) for p in pids)
