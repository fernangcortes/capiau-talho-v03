# Adaptado de HyperFrames, Copyright 2026 HeyGen, Inc., Apache-2.0; portado de TypeScript para Python
"""Analise e geracao de faixas de automacao de audio: ducking, nivelador RMS e deteccao de silencio."""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import subprocess
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np

from src.export.video_render import automacao

_RE_SILENCE_START = re.compile(r"silence_start:\s*(-?\d+(?:\.\d+)?)")
_RE_SILENCE_END = re.compile(r"silence_end:\s*(-?\d+(?:\.\d+)?)")
_RE_FFMPEG_TIME = re.compile(r"time=(\d+):(\d+):(\d+(?:\.\d+)?)")

_TIMEOUT_FFMPEG_S = 300.0


def _startupinfo():
    """Oculta janela de console ao invocar ffmpeg no Windows."""
    if os.name != "nt":
        return None
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    return si


def _ultima_linha(texto: Optional[str]) -> str:
    if not texto:
        return ""
    linhas = [ln.strip() for ln in texto.splitlines() if ln.strip()]
    return linhas[-1] if linhas else ""


def decodificar_mono_f32(
    caminho: Path,
    in_s: float = 0.0,
    out_s: Optional[float] = None,
    taxa: int = 16000,
) -> np.ndarray:
    """Decodifica trecho de audio para mono float32 ([-1, 1]) via ffmpeg."""
    src = Path(caminho)
    if not src.exists():
        raise FileNotFoundError(f"Arquivo de audio nao encontrado: {src}")

    inicio = max(0.0, float(in_s or 0.0))
    sr = max(1, int(taxa))

    cmd: List[str] = ["ffmpeg", "-v", "error"]
    if inicio > 0.0:
        cmd += ["-ss", f"{inicio:.6f}"]
    if out_s is not None:
        fim = float(out_s)
        if fim <= inicio:
            raise ValueError(f"Intervalo invalido: out_s ({fim}) deve ser maior que in_s ({inicio}).")
        cmd += ["-t", f"{fim - inicio:.6f}"]
    cmd += ["-i", str(src), "-vn", "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"]

    proc = subprocess.run(
        cmd,
        capture_output=True,
        startupinfo=_startupinfo(),
        timeout=_TIMEOUT_FFMPEG_S,
    )
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace")
        motivo = _ultima_linha(err) or f"codigo {proc.returncode}"
        raise RuntimeError(f"ffmpeg falhou ao decodificar {src.name}: {motivo}")

    if not proc.stdout:
        return np.zeros(0, dtype=np.float32)
    return np.frombuffer(proc.stdout, dtype=np.float32).copy()


def _parse_duracao_stderr(stderr_texto: str) -> Optional[float]:
    matches = _RE_FFMPEG_TIME.findall(stderr_texto or "")
    if not matches:
        return None
    hh, mm, ss = matches[-1]
    return int(hh) * 3600.0 + int(mm) * 60.0 + float(ss)


def detectar_silencio(
    caminho: Path,
    in_s: float = 0.0,
    out_s: Optional[float] = None,
    limiar_db: float = -35.0,
    min_dur_s: float = 0.3,
) -> List[Tuple[float, float]]:
    """Usa ffmpeg silencedetect e inverte os silencios para retornar intervalos de atividade [s, e] locais."""
    src = Path(caminho)
    if not src.exists():
        raise FileNotFoundError(f"Arquivo de audio nao encontrado: {src}")

    inicio = max(0.0, float(in_s or 0.0))
    dur_pedida: Optional[float] = None
    if out_s is not None:
        fim = float(out_s)
        if fim <= inicio:
            raise ValueError(f"Intervalo invalido: out_s ({fim}) deve ser maior que in_s ({inicio}).")
        dur_pedida = fim - inicio

    cmd: List[str] = ["ffmpeg", "-v", "info", "-nostats"]
    if inicio > 0.0:
        cmd += ["-ss", f"{inicio:.6f}"]
    if dur_pedida is not None:
        cmd += ["-t", f"{dur_pedida:.6f}"]
    filtro = f"silencedetect=noise={float(limiar_db):g}dB:d={float(min_dur_s):g}"
    cmd += ["-i", str(src), "-vn", "-af", filtro, "-f", "null", "-"]

    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        startupinfo=_startupinfo(),
        timeout=_TIMEOUT_FFMPEG_S,
    )
    if proc.returncode != 0:
        motivo = _ultima_linha(proc.stderr) or f"codigo {proc.returncode}"
        raise RuntimeError(f"ffmpeg silencedetect falhou em {src.name}: {motivo}")

    stderr = proc.stderr or ""
    dur_total = dur_pedida if dur_pedida is not None else _parse_duracao_stderr(stderr)

    silencios: List[Tuple[float, float]] = []
    sil_aberto: Optional[float] = None
    for linha in stderr.splitlines():
        m_start = _RE_SILENCE_START.search(linha)
        if m_start:
            sil_aberto = max(0.0, float(m_start.group(1)))
            continue
        m_end = _RE_SILENCE_END.search(linha)
        if m_end:
            t_end = max(0.0, float(m_end.group(1)))
            t_start = sil_aberto if sil_aberto is not None else 0.0
            if t_end > t_start:
                silencios.append((t_start, t_end))
            sil_aberto = None

    if sil_aberto is not None and dur_total is not None and dur_total > sil_aberto:
        silencios.append((sil_aberto, dur_total))

    if dur_total is None and silencios:
        dur_total = max(e for _, e in silencios)

    if dur_total is None or dur_total <= 0.0:
        return []

    silencios.sort(key=lambda par: (par[0], par[1]))
    ativos: List[Tuple[float, float]] = []
    cursor = 0.0
    for s_sil, e_sil in silencios:
        s_clamped = max(0.0, min(dur_total, s_sil))
        e_clamped = max(0.0, min(dur_total, e_sil))
        if s_clamped > cursor + 1e-6:
            ativos.append((round(cursor, 6), round(s_clamped, 6)))
        cursor = max(cursor, e_clamped)

    if dur_total > cursor + 1e-6:
        ativos.append((round(cursor, 6), round(dur_total, 6)))

    return ativos


def _unir_e_filtrar_intervalos(
    intervalos: Iterable[Tuple[float, float]],
    merge_gap_s: float,
    min_fala_s: float,
) -> List[Tuple[float, float]]:
    validos: List[Tuple[float, float]] = []
    for item in intervalos:
        s = float(item[0])
        e = float(item[1])
        if math.isfinite(s) and math.isfinite(e) and e > s:
            validos.append((s, e))
    if not validos:
        return []

    validos.sort(key=lambda par: (par[0], par[1]))
    unidos: List[Tuple[float, float]] = [validos[0]]
    gap_lim = max(0.0, float(merge_gap_s))
    for s, e in validos[1:]:
        prev_s, prev_e = unidos[-1]
        if s - prev_e <= gap_lim + 1e-9:
            unidos[-1] = (prev_s, max(prev_e, e))
        else:
            unidos.append((s, e))

    min_dur = max(0.0, float(min_fala_s))
    return [
        (round(s, 6), round(e, 6))
        for s, e in unidos
        if (e - s) >= min_dur - 1e-9
    ]


def agrupar_intervalos_fala(
    palavras: Sequence[Dict[str, Any]],
    *,
    merge_gap_s: float = 0.6,
    min_fala_s: float = 0.12,
    min_conf: float = 0.3,
) -> List[Tuple[float, float]]:
    """Agrupa palavras em intervalos continuos de fala descartando baixa confianca e trechos curtos."""
    brutos: List[Tuple[float, float]] = []
    for p in palavras or ():
        if not isinstance(p, dict):
            continue
        conf_raw = p.get("confidence") if p.get("confidence") is not None else p.get("conf")
        conf = float(conf_raw) if conf_raw is not None else 1.0
        if not math.isfinite(conf) or conf < min_conf:
            continue

        s_raw = (
            p.get("start_s")
            if p.get("start_s") is not None
            else (p.get("start_time") if p.get("start_time") is not None else p.get("start"))
        )
        e_raw = (
            p.get("end_s")
            if p.get("end_s") is not None
            else (p.get("end_time") if p.get("end_time") is not None else p.get("end"))
        )
        try:
            s = float(s_raw)  # type: ignore[arg-type]
            e = float(e_raw)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            continue
        if math.isfinite(s) and math.isfinite(e) and e > s:
            brutos.append((s, e))

    return _unir_e_filtrar_intervalos(brutos, merge_gap_s=merge_gap_s, min_fala_s=min_fala_s)


def assinatura_falas(
    intervalos_timeline: Sequence[Tuple[float, float]],
    params: Dict[str, Any],
) -> str:
    """Gera SHA-1 deterministico das posicoes de fala na timeline + parametros de ducking."""
    norm_iv = sorted(
        (round(float(s), 6), round(float(e), 6))
        for s, e in (intervalos_timeline or ())
    )
    payload = {
        "intervalos": [[s, e] for s, e in norm_iv],
        "params": params or {},
    }
    serial = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha1(serial.encode("utf-8")).hexdigest()


def calcular_ducking(
    intervalos_fala_timeline: Sequence[Tuple[float, float]],
    alvo_inicio_s: float,
    alvo_duracao_s: float,
    *,
    duck_db: float = -12.0,
    ataque_s: float = 0.15,
    soltura_s: float = 0.4,
    merge_gap_s: float = 0.6,
    min_fala_s: float = 0.12,
    max_pontos: int = 256,
) -> Dict[str, Any]:
    """Calcula curva de ducking em tempo local [0, alvo_duracao_s] com ataque terminando no inicio da fala."""
    dur = max(0.0, float(alvo_duracao_s))
    ini_alvo = float(alvo_inicio_s)
    atk = max(0.0, float(ataque_s))
    rel = max(0.0, float(soltura_s))
    duck_lin = max(0.0, min(1.0, automacao.db_para_ganho(float(duck_db))))

    unidos_tl = _unir_e_filtrar_intervalos(
        intervalos_fala_timeline or (),
        merge_gap_s=merge_gap_s,
        min_fala_s=min_fala_s,
    )

    params_assinatura = {
        "alvo_inicio_s": round(ini_alvo, 6),
        "alvo_duracao_s": round(dur, 6),
        "duck_db": round(float(duck_db), 6),
        "ataque_s": round(atk, 6),
        "soltura_s": round(rel, 6),
        "merge_gap_s": round(float(merge_gap_s), 6),
        "min_fala_s": round(float(min_fala_s), 6),
    }

    if dur <= 0.0:
        return {
            "points": [],
            "assinatura": assinatura_falas(unidos_tl, params_assinatura),
            "fala_count": 0,
        }

    # Projeta para tempo local [0, dur] e recorta intervalos fora do alvo.
    locais: List[Tuple[float, float, bool, bool]] = []
    for gs, ge in unidos_tl:
        ls = gs - ini_alvo
        le = ge - ini_alvo
        if le <= 0.0 or ls >= dur:
            continue
        antes_inicio = ls < 0.0
        depois_fim = le > dur
        s_clip = max(0.0, ls)
        e_clip = min(dur, le)
        if e_clip > s_clip:
            locais.append((s_clip, e_clip, antes_inicio, depois_fim))

    if not locais:
        return {
            "points": [],
            "assinatura": assinatura_falas([], params_assinatura),
            "fala_count": 0,
        }

    raw_pts: List[Dict[str, Any]] = []

    def _add(t: float, val: float) -> None:
        raw_pts.append({
            "time_offset_s": max(0.0, min(dur, float(t))),
            "value": float(val),
            "easing": "linear",
        })

    for idx, (s, e, antes_inicio, depois_fim) in enumerate(locais):
        if idx == 0:
            if antes_inicio:
                _add(0.0, duck_lin)
            else:
                t_atk = max(0.0, s - atk)
                _add(t_atk, 1.0)
                _add(s, duck_lin)
        else:
            _add(s, duck_lin)

        _add(e, duck_lin)

        if idx < len(locais) - 1:
            next_s = locais[idx + 1][0]
            gap = next_s - e
            if gap <= 1e-9:
                continue
            if gap >= atk + rel - 1e-9:
                _add(min(dur, e + rel), 1.0)
                _add(max(0.0, next_s - atk), 1.0)
            else:
                # Resolve sobreposicao entre soltura atual e ataque seguinte sem subir a 1.0.
                soma = atk + rel
                if soma > 1e-9:
                    t_cross = e + gap * (rel / soma)
                    if rel > 1e-9:
                        v_cross = duck_lin + (1.0 - duck_lin) * ((t_cross - e) / rel)
                    else:
                        v_cross = duck_lin + (1.0 - duck_lin) * ((next_s - t_cross) / atk)
                    v_cross = max(duck_lin, min(1.0, v_cross))
                    _add(t_cross, v_cross)
        else:
            if not depois_fim:
                _add(min(dur, e + rel), 1.0)
            else:
                _add(dur, duck_lin)

    norm = automacao.normalizar(raw_pts, max_pontos=max(2, int(max_pontos)))
    simpl = automacao.simplificar(norm, tolerancia_db=0.3, max_pontos=max(2, int(max_pontos)))
    final_pts = automacao.normalizar(simpl, max_pontos=max(2, int(max_pontos)))

    overlap_tl = [
        (round(ini_alvo + s, 6), round(ini_alvo + e, 6))
        for s, e, _, _ in locais
    ]
    return {
        "points": final_pts,
        "assinatura": assinatura_falas(overlap_tl, params_assinatura),
        "fala_count": len(locais),
    }


def calcular_nivelador(
    amostras_f32: np.ndarray,
    taxa: int = 16000,
    *,
    forca: float = 0.6,
    modo: str = "baixar",
    max_pontos: int = 256,
    speed: float = 1.0,
    reverse: bool = False,
) -> Dict[str, Any]:
    """Calcula curva de nivelamento por RMS em janelas de 200 ms (passo 100 ms). Nao e LUFS.

    Os pontos retornados (`time_offset_s`) ficam no dominio local da timeline
    `[0, dur_fonte / speed]`. Quando `reverse=True`, as amostras sao invertidas antes
    do calculo de RMS e da suavizacao ataque/soltura para espelhar a reproducao reversa.

    Nota de contrato (v1): `modo="baixar"` gera ganhos em `[-12, 0] dB` (teto linear 1.0).
    `modo="subir"` gera ganhos em `[-12, +12] dB` no nucleo puro, reservado para futuro
    suporte de faixas acima de 0 dB; a rota HTTP v1 aceita apenas `modo="baixar"`.
    """
    amostras = np.asarray(amostras_f32, dtype=np.float32).ravel()
    sr = max(1, int(taxa))
    vel = float(speed)
    if not math.isfinite(vel) or vel <= 0.0:
        raise ValueError(f"Velocidade invalida para nivelador: {speed!r} (deve ser > 0).")
    forca_clamped = max(0.0, min(1.0, float(forca)))
    modo_norm = (modo or "baixar").strip().lower()
    if modo_norm not in ("baixar", "subir"):
        raise ValueError(f"Modo invalido para nivelador: {modo!r} (use 'baixar' ou 'subir').")

    stats_vazio = {
        "rms_std_antes_db": 0.0,
        "rms_std_depois_db": 0.0,
        "reducao_pct": 0.0,
        "alvo_db": -120.0,
    }
    if amostras.size == 0:
        return {"points": [], "stats": stats_vazio, "nao_e_lufs": True}

    if reverse:
        amostras = amostras[::-1].copy()

    win_len = max(1, int(round(0.200 * sr)))
    hop_len = max(1, int(round(0.100 * sr)))
    dt_s = (hop_len / float(sr)) / vel

    tempos: List[float] = []
    rms_db_list: List[float] = []
    if amostras.size <= win_len:
        rms = float(np.sqrt(np.mean(amostras.astype(np.float64) ** 2)))
        tempos.append(((amostras.size * 0.5) / float(sr)) / vel)
        rms_db_list.append(20.0 * math.log10(max(rms, 1e-10)))
    else:
        for idx in range(0, amostras.size - win_len + 1, hop_len):
            seg = amostras[idx : idx + win_len]
            rms = float(np.sqrt(np.mean(seg.astype(np.float64) ** 2)))
            tempos.append(((idx + win_len * 0.5) / float(sr)) / vel)
            rms_db_list.append(20.0 * math.log10(max(rms, 1e-10)))

    rms_arr = np.asarray(rms_db_list, dtype=np.float64)
    pico_db = float(np.max(rms_arr))
    if pico_db <= -90.0:
        stats_vazio["alvo_db"] = round(pico_db, 3)
        return {"points": [], "stats": stats_vazio, "nao_e_lufs": True}

    piso_db = pico_db - 42.0
    ativas_mask = (rms_arr > piso_db) & (rms_arr > -90.0)
    if not np.any(ativas_mask):
        stats_vazio["alvo_db"] = round(pico_db, 3)
        return {"points": [], "stats": stats_vazio, "nao_e_lufs": True}

    ativas_rms = rms_arr[ativas_mask]
    ativas_tempos = [tempos[i] for i in range(len(tempos)) if ativas_mask[i]]

    fator = 0.25 + 0.6 * forca_clamped
    if modo_norm == "baixar":
        alvo_db = float(np.percentile(ativas_rms, 20))
        ganho_min, ganho_max = -12.0, 0.0
    else:
        alvo_db = float(np.percentile(ativas_rms, 50))
        ganho_min, ganho_max = -12.0, 12.0

    ganhos_alvo = np.zeros(len(rms_arr), dtype=np.float64)
    for i in range(len(rms_arr)):
        if ativas_mask[i]:
            g = (alvo_db - rms_arr[i]) * fator
            ganhos_alvo[i] = max(ganho_min, min(ganho_max, g))
        else:
            ganhos_alvo[i] = 0.0

    # Suavizacao ataque 0.35 s (ganho caindo) / soltura 0.9 s (ganho subindo).
    alpha_atk = 1.0 - math.exp(-dt_s / 0.35)
    alpha_rel = 1.0 - math.exp(-dt_s / 0.90)
    primeiro_ativo = int(np.argmax(ativas_mask))
    g_atual = float(ganhos_alvo[primeiro_ativo])
    ganhos_suaves = np.zeros(len(rms_arr), dtype=np.float64)
    for i in range(len(rms_arr)):
        alvo_i = float(ganhos_alvo[i])
        alpha = alpha_atk if alvo_i < g_atual else alpha_rel
        g_atual = g_atual + alpha * (alvo_i - g_atual)
        ganhos_suaves[i] = max(ganho_min, min(ganho_max, g_atual))

    # Converte para linear e remove pontos dentro de 0.4 dB antes de simplificar.
    filtrados: List[Dict[str, Any]] = []
    ultimo_db: Optional[float] = None
    n_win = len(tempos)
    max_val_norm = 1.0 if modo_norm == "baixar" else automacao.db_para_ganho(12.0)

    for i in range(n_win):
        g_db = float(ganhos_suaves[i])
        is_borda = (i == 0 or i == n_win - 1)
        if is_borda or ultimo_db is None or abs(g_db - ultimo_db) >= 0.4:
            g_lin = automacao.db_para_ganho(g_db)
            if modo_norm == "baixar":
                g_lin = max(0.0, min(1.0, g_lin))
            filtrados.append({
                "time_offset_s": round(tempos[i], 6),
                "value": g_lin,
                "easing": "linear",
            })
            ultimo_db = g_db

    limite = max(2, int(max_pontos))
    norm = automacao.normalizar(filtrados, minimo=0.0, maximo=max_val_norm, max_pontos=limite)
    simpl = automacao.simplificar(norm, tolerancia_db=0.4, max_pontos=limite)
    final_pts = automacao.normalizar(simpl, minimo=0.0, maximo=max_val_norm, max_pontos=limite)

    rms_depois = np.array(
        [
            float(ativas_rms[k]) + automacao.ganho_para_db(max(1e-6, automacao.amostrar(final_pts, ativas_tempos[k], 1.0)))
            for k in range(len(ativas_tempos))
        ],
        dtype=np.float64,
    )
    std_antes = float(np.std(ativas_rms))
    std_depois = float(np.std(rms_depois))
    reducao_pct = (100.0 * (std_antes - std_depois) / std_antes) if std_antes > 1e-9 else 0.0

    return {
        "points": final_pts,
        "stats": {
            "rms_std_antes_db": round(std_antes, 3),
            "rms_std_depois_db": round(std_depois, 3),
            "reducao_pct": round(reducao_pct, 2),
            "alvo_db": round(alvo_db, 3),
        },
        "nao_e_lufs": True,
    }
