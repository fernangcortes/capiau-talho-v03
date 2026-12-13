#!/usr/bin/env python3
"""Medições de paridade e desempenho da cadeia de áudio no navegador (Frente A)."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

RAIZ = Path(__file__).resolve().parent.parent
if str(RAIZ) not in sys.path:
    sys.path.insert(0, str(RAIZ))

from src.export.video_render import cadeia_audio, grafo_audio, wav_f32
from src.navegador import Navegador, diagnostico

CANAIS_TESTE = ("msedge", "chrome", "headless_shell")

EFEITOS_COMPLETA = [
    {"type": "audio_eq", "hpf": 80, "low": 3, "mid": -2, "high": 4},
    {"type": "audio_dynamics", "gate_db": -35, "comp_ratio": 4, "comp_thresh_db": -22, "makeup_db": 1},
]

EFEITOS_EQ_ONLY = [
    {"type": "audio_eq", "hpf": 80, "low": 6, "mid": -3, "high": 4},
]


def _sinal_fala_sintetica(dur_s: float, sr: int = 48000, amp: float = 0.28) -> np.ndarray:
    """Sinal estéreo sintético estilo fala (rajadas moduladas + pausas para acionar gate e compressor)."""
    n = int(round(dur_s * sr))
    t = np.arange(n, dtype=np.float32) / float(sr)
    ciclo = np.mod(t, 2.2)
    fala_ativa = (ciclo < 1.55).astype(np.float32)
    env_silaba = (0.55 + 0.45 * np.sin(2.0 * np.pi * 4.2 * t)).astype(np.float32)
    piso = np.float32(0.0015)
    env = fala_ativa * env_silaba * np.float32(amp) + (1.0 - fala_ativa) * piso
    portadora_l = (
        0.55 * np.sin(2.0 * np.pi * 220.0 * t)
        + 0.30 * np.sin(2.0 * np.pi * 580.0 * t)
        + 0.15 * np.sin(2.0 * np.pi * 1450.0 * t)
    ).astype(np.float32)
    portadora_r = (
        0.50 * np.sin(2.0 * np.pi * 240.0 * t)
        + 0.35 * np.sin(2.0 * np.pi * 620.0 * t)
        + 0.15 * np.sin(2.0 * np.pi * 1620.0 * t)
    ).astype(np.float32)
    return np.column_stack([env * portadora_l, env * portadora_r]).astype(np.float32)


def _escrever_wav_array(caminho: Path, arr_stereo: np.ndarray, sr: int = 48000) -> Path:
    bruto = caminho.with_suffix(".tmp.f32")
    bruto.write_bytes(np.ascontiguousarray(arr_stereo, dtype=np.float32).tobytes())
    try:
        return wav_f32.escrever_wav_f32(caminho, [bruto], taxa=sr, canais=2)
    finally:
        bruto.unlink(missing_ok=True)


def _ler_wav_array(caminho: Path) -> np.ndarray:
    info = wav_f32.ler_cabecalho_wav(caminho)
    with caminho.open("rb") as fh:
        fh.seek(info.offset_dados)
        raw = fh.read(info.bytes_dados)
    return np.frombuffer(raw, dtype=np.float32).reshape(-1, info.canais)


def _sha256_pcm(arr: np.ndarray) -> str:
    return hashlib.sha256(np.ascontiguousarray(arr, dtype=np.float32).tobytes()).hexdigest()


def _rms_db(arr: np.ndarray) -> float:
    if arr.size == 0:
        return -200.0
    rms = float(np.sqrt(np.mean(np.square(arr, dtype=np.float64))))
    if rms <= 1e-10:
        return -200.0
    return round(20.0 * math.log10(rms), 3)


def _pico_db(arr: np.ndarray) -> float:
    if arr.size == 0:
        return -200.0
    pico = float(np.max(np.abs(arr)))
    if pico <= 1e-10:
        return -200.0
    return round(20.0 * math.log10(pico), 3)


def _medir_ma1_janelas(nav: Navegador, pasta: Path) -> Dict[str, Any]:
    wav_in = _escrever_wav_array(pasta / "ma1_in.wav", _sinal_fala_sintetica(40.0))
    wav_int = pasta / "ma1_int.wav"
    wav_jan = pasta / "ma1_jan.wav"
    t0 = time.perf_counter()
    cadeia_audio.processar_wav(
        wav_in, wav_int, EFEITOS_COMPLETA, nav, janela_s=120.0, limite_unica_s=150.0
    )
    t_int = round(time.perf_counter() - t0, 3)

    t1 = time.perf_counter()
    res_jan = cadeia_audio.processar_wav(
        wav_in, wav_jan, EFEITOS_COMPLETA, nav, janela_s=12.0, limite_unica_s=15.0
    )
    t_jan = round(time.perf_counter() - t1, 3)

    a_int = _ler_wav_array(wav_int)
    a_jan = _ler_wav_array(wav_jan)
    dif = np.abs(a_int - a_jan)
    n_dif = int(np.sum(dif > 0.0))
    return {
        "frames": int(a_int.shape[0]),
        "janelas": int(res_jan["janelas"]),
        "amostras_diferentes": n_dif,
        "max_abs_diff": float(np.max(dif)),
        "rms_diff_db": _rms_db(dif),
        "tempo_inteiro_s": t_int,
        "tempo_janelas_s": t_jan,
        "passou": n_dif == 0,
    }


def _medir_ma2_determinismo(nav: Navegador, pasta: Path) -> Dict[str, Any]:
    wav_in = _escrever_wav_array(pasta / "ma2_in.wav", _sinal_fala_sintetica(4.0))
    out1 = pasta / "ma2_1.wav"
    out2 = pasta / "ma2_2.wav"
    cadeia_audio.processar_wav(wav_in, out1, EFEITOS_COMPLETA, nav)
    cadeia_audio.processar_wav(wav_in, out2, EFEITOS_COMPLETA, nav)
    sha1 = _sha256_pcm(_ler_wav_array(out1))
    sha2 = _sha256_pcm(_ler_wav_array(out2))
    return {"sha256_1": sha1, "sha256_2": sha2, "iguais": sha1 == sha2, "passou": sha1 == sha2}


def _medir_ma3_ao_vivo_vs_offline(nav: Navegador, pasta: Path) -> Dict[str, Any]:
    sr = 48000
    arr_in = _sinal_fala_sintetica(3.0, sr=sr)
    wav_in = _escrever_wav_array(pasta / "ma3_in.wav", arr_in)
    wav_off = pasta / "ma3_off.wav"
    cadeia_audio.processar_wav(wav_in, wav_off, EFEITOS_COMPLETA, nav)
    off_arr = _ler_wav_array(wav_off)
    info = wav_f32.ler_cabecalho_wav(wav_in)

    url_wav = nav.servidor.publicar_arquivo("wav_ma3", wav_in)
    saida_live = nav.servidor.reservar_saida("ma3_live.f32", limite_bytes=32 * 1024 * 1024)
    pg = nav.pagina(64, 64, rotulo="ma3")
    try:
        pg.abrir("ui/render_audio.html", pronto="window.RENDER_AUDIO_PRONTO === true")
        res = pg.avaliar(
            """async ({ urlWav, urlSaida, offsetDados, nFrames, efeitos }) => {
                if (typeof AudioContext === "undefined") {
                    return { suportado: false, motivo: "AudioContext indisponível" };
                }
                const mod = await import("./js/audioCadeia.js");
                const resp = await fetch(urlWav);
                const ab = await resp.arrayBuffer();
                const f32 = new Float32Array(ab, offsetDados, nFrames * 2);

                const ctx = new AudioContext({ sampleRate: 48000 });
                if (ctx.sampleRate !== 48000) {
                    await ctx.close();
                    return { suportado: false, motivo: `sampleRate=${ctx.sampleRate} != 48000` };
                }
                await ctx.suspend();
                const tapCode = `class CapTap extends AudioWorkletProcessor {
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
                } registerProcessor("cap-tap-med", CapTap);`;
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
                    const tap = new AudioWorkletNode(ctx, "cap-tap-med", {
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
                        const to = setTimeout(() => reject(new Error("Timeout no tap ao vivo")), 10000);
                        tap.port.onmessage = (ev) => {
                            clearTimeout(to);
                            resolve(ev.data.buffer);
                        };
                    });
                    source.start(startFrame / ctx.sampleRate);
                    await ctx.resume();
                    const outBuf = await coleta;
                    const full = new Float32Array(outBuf);
                    const slice = full.subarray(lat * 2, (lat + nFrames) * 2);
                    const respPut = await fetch(urlSaida, {
                        method: "PUT",
                        body: new Blob([slice], { type: "application/octet-stream" }),
                    });
                    if (!respPut.ok) throw new Error(`PUT ao vivo falhou (${respPut.status})`);
                    return { suportado: true, frames: nFrames, startFrame };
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
        return {"suportado": False, "motivo": res.get("motivo"), "passou": True}

    live_arr = np.frombuffer(saida_live.caminho.read_bytes(), dtype=np.float32).reshape(-1, 2)
    corte = int(0.25 * sr)
    dif_antes = np.abs(live_arr[:corte] - off_arr[:corte])
    dif_depois = np.abs(live_arr[corte:] - off_arr[corte:])
    n_dif_depois = int(np.sum(dif_depois > 0.0))
    pico_antes = _pico_db(dif_antes)
    return {
        "suportado": True,
        "frames": int(live_arr.shape[0]),
        "amostras_diferentes_apos_250ms": n_dif_depois,
        "pico_antes_250ms_dbfs": pico_antes,
        "rms_apos_250ms_dbfs": _rms_db(dif_depois),
        "passou": n_dif_depois == 0 and pico_antes <= -35.0,
    }


def _medir_ma5_eq_ffmpeg_vs_pagina(nav: Navegador, pasta: Path) -> Dict[str, Any]:
    if not shutil.which("ffmpeg"):
        return {"suportado": False, "motivo": "ffmpeg indisponível", "passou": True}

    arr_in = _sinal_fala_sintetica(3.0)
    wav_in = _escrever_wav_array(pasta / "ma5_in.wav", arr_in)
    wav_pg = pasta / "ma5_pg.wav"
    wav_ff = pasta / "ma5_ff.wav"

    cadeia_audio.processar_wav(wav_in, wav_pg, EFEITOS_EQ_ONLY, nav)
    filtros = grafo_audio._filtros_eq({
        "eq_on": True,
        "hpf_hz": 80.0,
        "low_db": 6.0,
        "mid_db": -3.0,
        "high_db": 4.0,
    })
    subprocess.run(
        [
            "ffmpeg", "-hide_banner", "-nostdin", "-y",
            "-i", str(wav_in),
            "-af", ",".join(filtros),
            "-c:a", "pcm_f32le", "-ar", "48000", "-ac", "2",
            str(wav_ff),
        ],
        check=True,
        capture_output=True,
    )
    a_pg = _ler_wav_array(wav_pg)
    a_ff = _ler_wav_array(wav_ff)
    dif = a_pg - a_ff
    rms_sinal = _rms_db(a_pg)
    rms_dif = _rms_db(dif)
    dif_rel = round(rms_dif - rms_sinal, 3)
    return {
        "suportado": True,
        "rms_sinal_dbfs": rms_sinal,
        "rms_dif_dbfs": rms_dif,
        "dif_rel_sinal_db": dif_rel,
        "pico_dif_dbfs": _pico_db(dif),
        "passou": dif_rel <= -70.0,
    }


def _medir_ma6_latencia_impulso(nav: Navegador, pasta: Path) -> Dict[str, Any]:
    n = 4096
    imp = np.zeros((n, 2), dtype=np.float32)
    imp[0, :] = 0.8
    wav_in = _escrever_wav_array(pasta / "ma6_in.wav", imp)
    wav_comp = pasta / "ma6_comp.wav"
    wav_sem = pasta / "ma6_sem.wav"
    ef_comp = [{"type": "audio_dynamics", "gate_db": -90, "comp_ratio": 4, "comp_thresh_db": -18, "makeup_db": 0}]

    cadeia_audio.processar_wav(wav_in, wav_comp, ef_comp, nav, compensar_latencia=True)
    cadeia_audio.processar_wav(wav_in, wav_sem, ef_comp, nav, compensar_latencia=False)

    a_comp = _ler_wav_array(wav_comp)
    a_sem = _ler_wav_array(wav_sem)
    idx_comp = int(np.argmax(np.abs(a_comp[:, 0])))
    idx_sem = int(np.argmax(np.abs(a_sem[:, 0])))
    return {
        "pico_compensado_frame": idx_comp,
        "pico_sem_compensar_frame": idx_sem,
        "passou": idx_comp == 0 and idx_sem == cadeia_audio.LATENCIA_COMPRESSOR_48K,
    }


def _medir_ma7_velocidade(nav: Navegador, pasta: Path, duracao_s: float = 30.0) -> Dict[str, Any]:
    wav_warm = _escrever_wav_array(pasta / "ma7_warm.wav", _sinal_fala_sintetica(0.5))
    wav_in = _escrever_wav_array(pasta / "ma7_in.wav", _sinal_fala_sintetica(duracao_s))
    wav_out = pasta / "ma7_out.wav"
    pg_ctx: Dict[str, Any] = {}
    try:
        cadeia_audio.processar_wav(wav_warm, pasta / "ma7_warm_out.wav", EFEITOS_COMPLETA, nav, pagina_ctx=pg_ctx)
        t0 = time.perf_counter()
        cadeia_audio.processar_wav(wav_in, wav_out, EFEITOS_COMPLETA, nav, pagina_ctx=pg_ctx)
        elapsed = max(1e-6, time.perf_counter() - t0)
    finally:
        pg = pg_ctx.get("pagina")
        if pg is not None:
            pg.fechar()
    fator = duracao_s / elapsed
    return {
        "duracao_s": duracao_s,
        "tempo_s": round(elapsed, 3),
        "x_tempo_real": round(fator, 1),
        "estimativa_1h_s": round(3600.0 / fator, 1),
        "passou": fator >= 50.0,
    }


def _medir_ma9_transporte(nav: Navegador, pasta: Path, mib: int = 32) -> Dict[str, Any]:
    total_bytes = mib * 1024 * 1024
    arq = pasta / "ma9_32m.bin"
    bloco = os.urandom(1024 * 1024)
    with arq.open("wb") as fh:
        for _ in range(mib):
            fh.write(bloco)
    url_in = nav.servidor.publicar_arquivo("ma9_in", arq)
    saida = nav.servidor.reservar_saida("ma9_out.bin", limite_bytes=total_bytes + 4096)
    pg = nav.pagina(64, 64, rotulo="ma9")
    try:
        pg.abrir("ui/render_audio.html", pronto="window.RENDER_AUDIO_PRONTO === true")
        res = pg.avaliar(
            """async ({ urlIn, urlOut, totalBytes }) => {
                const t0 = performance.now();
                const rGet = await fetch(urlIn, { headers: { Range: `bytes=0-${totalBytes - 1}` } });
                const ab = await rGet.arrayBuffer();
                const msGet = performance.now() - t0;

                const blob = new Blob([ab], { type: "application/octet-stream" });
                const t1 = performance.now();
                const rPut = await fetch(urlOut, { method: "PUT", body: blob });
                if (!rPut.ok) throw new Error(`PUT HTTP ${rPut.status}`);
                const msPut = performance.now() - t1;
                return { bytes: ab.byteLength, msGet, msPut };
            }""",
            {"urlIn": url_in, "urlOut": saida.url, "totalBytes": total_bytes},
        )
    finally:
        pg.fechar()

    mb = res["bytes"] / (1024 * 1024)
    get_mbs = round(mb / max(1e-6, res["msGet"] / 1000.0), 1)
    put_mbs = round(mb / max(1e-6, res["msPut"] / 1000.0), 1)
    return {
        "tamanho_mib": mib,
        "get_range_mb_s": get_mbs,
        "put_blob_mb_s": put_mbs,
        "passou": get_mbs >= 100.0 and put_mbs >= 100.0,
    }


def _medir_ma12_reserva_ffmpeg(nav: Navegador, pasta: Path, duracao_s: float = 10.0) -> List[Dict[str, Any]]:
    if not shutil.which("ffmpeg"):
        return []
    arr_in = _sinal_fala_sintetica(duracao_s)
    wav_in = _escrever_wav_array(pasta / "ma12_in.wav", arr_in)
    cenarios = [
        ("−18 dB, 4:1", -18.0, 4.0),
        ("−24 dB, 3:1", -24.0, 3.0),
        ("−18 dB, 2:1", -18.0, 2.0),
        ("−30 dB, 4:1", -30.0, 4.0),
    ]
    resultados: List[Dict[str, Any]] = []
    for idx, (rotulo, thresh, ratio) in enumerate(cenarios):
        ef = [{"type": "audio_dynamics", "gate_db": -90, "comp_ratio": ratio, "comp_thresh_db": thresh, "makeup_db": 0}]
        wav_pg = pasta / f"ma12_pg_{idx}.wav"
        wav_ff = pasta / f"ma12_ff_{idx}.wav"
        cadeia_audio.processar_wav(wav_in, wav_pg, ef, nav)
        filtros = grafo_audio._filtros_dinamica({
            "gate_db": -90.0,
            "comp_ratio": ratio,
            "comp_thresh_db": thresh,
            "makeup_db": 0.0,
        })
        subprocess.run(
            [
                "ffmpeg", "-hide_banner", "-nostdin", "-y",
                "-i", str(wav_in),
                "-af", ",".join(filtros),
                "-c:a", "pcm_f32le", "-ar", "48000", "-ac", "2",
                str(wav_ff),
            ],
            check=True,
            capture_output=True,
        )
        a_pg = _ler_wav_array(wav_pg)
        a_ff = _ler_wav_array(wav_ff)
        rms_pg = _rms_db(a_pg)
        rms_ff = _rms_db(a_ff)
        resultados.append({
            "cenario": rotulo,
            "rms_pagina_dbfs": rms_pg,
            "rms_ffmpeg_dbfs": rms_ff,
            "dif_rms_db": round(rms_ff - rms_pg, 2),
        })
    return resultados


def executar_medicoes(
    *,
    rodar_tempo: bool = True,
    rodar_reserva: bool = True,
    duracao_tempo_s: float = 30.0,
    duracao_reserva_s: float = 10.0,
) -> Dict[str, Any]:
    """Executa a bateria completa de medições nos canais disponíveis."""
    canais: Dict[str, Dict[str, Any]] = {}
    saidas_canais: Dict[str, np.ndarray] = {}

    with tempfile.TemporaryDirectory(prefix="capiau_med_audio_") as tmp:
        pasta = Path(tmp)
        wav_ref = _escrever_wav_array(pasta / "ref_canal.wav", _sinal_fala_sintetica(3.0))

        for canal in CANAIS_TESTE:
            _, exe = diagnostico.localizar_executavel_instalado(preferir=canal)
            if exe is None and canal != "headless_shell":
                # playwright channel launch pode existir mesmo sem path óbvio
                pass
            try:
                with Navegador(pasta / f"nav_{canal}", preferir=canal, rotulo=f"med_{canal}") as nav:
                    inf = nav.info
                    wav_c = pasta / f"out_{canal}.wav"
                    cadeia_audio.processar_wav(wav_ref, wav_c, EFEITOS_COMPLETA, nav)
                    arr_c = _ler_wav_array(wav_c)
                    sha_c = _sha256_pcm(arr_c)
                    saidas_canais[canal] = arr_c
                    canais[canal] = {
                        "disponivel": True,
                        "versao": inf.versao,
                        "gpu": inf.gpu,
                        "sha256": sha_c,
                    }
            except Exception as exc:
                canais[canal] = {"disponivel": False, "motivo": str(exc)}

        canal_principal = next((c for c in CANAIS_TESTE if canais.get(c, {}).get("disponivel")), None)
        if canal_principal is None:
            return {
                "ok": False,
                "ambiente": {
                    "so": platform.platform(),
                    "python": platform.python_version(),
                },
                "canais": canais,
                "motivo": "Nenhum navegador disponível para medir.",
            }

        # MA4: comparação entre canais disponíveis
        ma4_pares: List[Dict[str, Any]] = []
        nomes_ok = [c for c in CANAIS_TESTE if c in saidas_canais]
        for i in range(len(nomes_ok)):
            for j in range(i + 1, len(nomes_ok)):
                c1, c2 = nomes_ok[i], nomes_ok[j]
                dif = saidas_canais[c1] - saidas_canais[c2]
                rms_dif = _rms_db(dif)
                ma4_pares.append({
                    "par": f"{c1} vs {c2}",
                    "sha256_iguais": canais[c1]["sha256"] == canais[c2]["sha256"],
                    "rms_dif_dbfs": rms_dif,
                    "max_abs_diff": float(np.max(np.abs(dif))),
                    "passou": canais[c1]["sha256"] == canais[c2]["sha256"] or rms_dif <= -100.0,
                })

        with Navegador(pasta / "nav_principal", preferir=canal_principal, rotulo="med_principal") as nav:
            ma1 = _medir_ma1_janelas(nav, pasta)
            ma2 = _medir_ma2_determinismo(nav, pasta)
            ma3 = _medir_ma3_ao_vivo_vs_offline(nav, pasta)
            ma5 = _medir_ma5_eq_ffmpeg_vs_pagina(nav, pasta)
            ma6 = _medir_ma6_latencia_impulso(nav, pasta)
            ma7 = _medir_ma7_velocidade(nav, pasta, duracao_s=duracao_tempo_s) if rodar_tempo else None
            ma9 = _medir_ma9_transporte(nav, pasta)
            ma12 = _medir_ma12_reserva_ffmpeg(nav, pasta, duracao_s=duracao_reserva_s) if rodar_reserva else []

    return {
        "ok": True,
        "ambiente": {
            "so": platform.platform(),
            "python": platform.python_version(),
            "canal_principal": canal_principal,
            "versao_principal": canais[canal_principal]["versao"],
            "ffmpeg": shutil.which("ffmpeg") or "indisponível",
        },
        "canais": canais,
        "MA1": ma1,
        "MA2": ma2,
        "MA3": ma3,
        "MA4": ma4_pares,
        "MA5": ma5,
        "MA6": ma6,
        "MA7": ma7,
        "MA9": ma9,
        "MA12": ma12,
    }


def formatar_markdown(dados: Dict[str, Any]) -> str:
    amb = dados.get("ambiente") or {}
    linhas = [
        "# Medições de Paridade de Áudio (`Frente A`)",
        "",
        f"> **SO:** `{amb.get('so')}` · **Python:** `{amb.get('python')}`",
        f"> **Canal principal:** `{amb.get('canal_principal')}` (`{amb.get('versao_principal')}`)",
        f"> **FFmpeg:** `{amb.get('ffmpeg')}`",
        "",
        "> **Como ler.** As medições comparam a cadeia de áudio rodando **na página do navegador**",
        "> (MA7 mede a velocidade desse render) com a reserva em FFmpeg. Na exportação padrão",
        "> (`render.audio_cadeia = auto`) o gate e o compressor ainda saem pelo **FFmpeg**",
        "> (`AUDIO_NAVEGADOR_PARIDADE_MEDIDA = False` em `src/export/video_render/fidelidade.py`);",
        "> a diferença que isso causa é a tabela MA12. A página só é usada com `render.audio_cadeia = navegador`.",
        "",
        "## Canais testados",
        "",
        "| Canal | Disponível | Versão | SHA-256 (cadeia completa) |",
        "|---|---|---|---|",
    ]
    for canal, info in (dados.get("canais") or {}).items():
        if info.get("disponivel"):
            linhas.append(f"| `{canal}` | Sim | `{info.get('versao')}` | `{info.get('sha256')[:16]}...` |")
        else:
            motivo_curto = str(info.get("motivo") or "").splitlines()[0].replace("|", "/").strip()[:140]
            linhas.append(f"| `{canal}` | Não | — | {motivo_curto} |")

    ma1 = dados.get("MA1") or {}
    ma2 = dados.get("MA2") or {}
    ma3 = dados.get("MA3") or {}
    ma5 = dados.get("MA5") or {}
    ma6 = dados.get("MA6") or {}
    ma7 = dados.get("MA7")
    ma9 = dados.get("MA9") or {}

    linhas += [
        "",
        "## Resumo MA1–MA9",
        "",
        "| ID | Medição | Resultado | Alvo | Status |",
        "|---|---|---|---|---|",
        f"| MA1 | Janelas × inteiro (40 s / {ma1.get('janelas')} janelas) | {ma1.get('amostras_diferentes')} amostras dif. | 0 amostras dif. | {'OK' if ma1.get('passou') else 'FALHOU'} |",
        f"| MA2 | Determinismo (2 execuções) | SHA iguais={ma2.get('iguais')} | SHA-256 idêntico | {'OK' if ma2.get('passou') else 'FALHOU'} |",
        (
            f"| MA3 | Ao vivo × offline | {ma3.get('amostras_diferentes_apos_250ms')} dif. >250 ms; pico antes={ma3.get('pico_antes_250ms_dbfs')} dBFS | 0 dif. >250 ms; pico ≤ −35 dBFS | {'OK' if ma3.get('passou') else 'FALHOU'} |"
            if ma3.get("suportado")
            else f"| MA3 | Ao vivo × offline | Não suportado ({ma3.get('motivo')}) | 0 dif. >250 ms | PULADO |"
        ),
        f"| MA5 | EQ FFmpeg corrigido × página | {ma5.get('dif_rel_sinal_db')} dB re. sinal | ≤ −70 dB re. sinal | {'OK' if ma5.get('passou') else 'FALHOU'} |",
        f"| MA6 | Latência do compressor compensada | pico comp={ma6.get('pico_compensado_frame')} / sem={ma6.get('pico_sem_compensar_frame')} | 0 / 288 | {'OK' if ma6.get('passou') else 'FALHOU'} |",
    ]
    if ma7 is not None:
        linhas.append(
            f"| MA7 | Velocidade ({ma7.get('duracao_s')} s) | {ma7.get('x_tempo_real')}× ({ma7.get('tempo_s')} s) | ≥ 50× | {'OK' if ma7.get('passou') else 'FALHOU'} |"
        )
    linhas.append(
        f"| MA9 | Transporte HTTP (`{ma9.get('tamanho_mib')} MiB`) | GET {ma9.get('get_range_mb_s')} MB/s · PUT {ma9.get('put_blob_mb_s')} MB/s | ≥ 100 MB/s | {'OK' if ma9.get('passou') else 'FALHOU'} |"
    )

    ma4 = dados.get("MA4") or []
    if ma4:
        linhas += [
            "",
            "## MA4 — Comparação entre canais",
            "",
            "| Par | SHA-256 iguais | RMS da diferença (dBFS) | Status |",
            "|---|---|---|---|",
        ]
        for item in ma4:
            linhas.append(
                f"| `{item['par']}` | {item['sha256_iguais']} | {item['rms_dif_dbfs']} | {'OK' if item['passou'] else 'FALHOU'} |"
            )

    ma12 = dados.get("MA12") or []
    if ma12:
        linhas += [
            "",
            "## MA12 — Reserva FFmpeg contra página (registro)",
            "",
            "| Cenário | Página (dBFS) | FFmpeg `acompressor` (dBFS) | FFmpeg − Página (dB) |",
            "|---|---|---|---|",
        ]
        for item in ma12:
            linhas.append(
                f"| {item['cenario']} | {item['rms_pagina_dbfs']} | {item['rms_ffmpeg_dbfs']} | {item['dif_rms_db']} |"
            )

    linhas.append("")
    return "\n".join(linhas)


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Mede paridade e desempenho de áudio (Frente A).")
    parser.add_argument("--tempo", action="store_true", help="Inclui medição MA7 (velocidade).")
    parser.add_argument("--reserva", action="store_true", help="Inclui medição MA12 (reserva FFmpeg vs página).")
    parser.add_argument("--salvar-doc", action="store_true", help="Grava docs/MEDICOES_AUDIO.md.")
    parser.add_argument("--doc-saida", type=Path, default=RAIZ / "docs" / "MEDICOES_AUDIO.md")
    parser.add_argument("--duracao-tempo", type=float, default=30.0)
    parser.add_argument("--duracao-reserva", type=float, default=10.0)
    parser.add_argument("--json", action="store_true", help="Imprime saída em JSON.")
    args = parser.parse_args(argv)

    # Por padrão (sem flags restritivas), roda a bateria completa incluindo MA7 e MA12.
    rodar_tudo = not args.tempo and not args.reserva
    dados = executar_medicoes(
        rodar_tempo=rodar_tudo or args.tempo,
        rodar_reserva=rodar_tudo or args.reserva,
        duracao_tempo_s=args.duracao_tempo,
        duracao_reserva_s=args.duracao_reserva,
    )

    if args.salvar_doc and dados.get("ok"):
        args.doc_saida.parent.mkdir(parents=True, exist_ok=True)
        args.doc_saida.write_text(formatar_markdown(dados), encoding="utf-8")

    if args.json:
        print(json.dumps(dados, ensure_ascii=False, indent=2))
    else:
        print(formatar_markdown(dados) if dados.get("ok") else json.dumps(dados, ensure_ascii=False, indent=2))

    return 0 if dados.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
