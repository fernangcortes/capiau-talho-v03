"""Adaptado de HyperFrames, Copyright 2026 HeyGen, Inc., Apache-2.0; portado de TypeScript para Python.

Contrato unico de automacao de faixas (volume / volume_nivelador) no motor de render.
Espelho numerico exato de `src/ui/js/automacaoFaixa.js`.
"""
from __future__ import annotations

import math
from bisect import bisect_right
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

AUTOMACAO_VERSAO = 1
MAX_PONTOS_FAIXA = 256
VOLUME_MIN = 0.0
VOLUME_MAX = 1.0
EASINGS_VALIDOS = ("linear", "hold")
PISO_DB = -60.0

# 128 amostras / 48000 Hz = 0.002666667 s (meio quadro de asetnsamples=256).
# Constante literal no volume=...:eval=frame porque nb_samples/sample_rate geram NaN->0 no ffmpeg.
CENTRAGEM_256_48K_S = 128.0 / 48000.0
CENTRAGEM_256_48K_LITERAL = 0.002667

_EPS_TEMPO = 1e-9


def _num(valor: float) -> str:
    """Formata numero para expressoes do ffmpeg sem notacao cientifica."""
    texto = f"{float(valor):.9f}".rstrip("0").rstrip(".")
    return texto if texto not in ("", "-", "-0") else "0"


def _clamp(v: float, a: float, b: float) -> float:
    return max(a, min(b, v))


def _arred_tempo(t: float) -> float:
    return round(float(t), 9)


def ganho_para_db(ganho: float) -> float:
    """Converte ganho linear em dBFS; amplitudes <= 1e-6 retornam -inf."""
    try:
        g = float(ganho)
    except (TypeError, ValueError):
        return float("-inf")
    if not math.isfinite(g) or g <= 1e-6:
        return float("-inf")
    return 20.0 * math.log10(g)


def db_para_ganho(db: float) -> float:
    """Converte dBFS em ganho linear; valores <= -120 ou nao finitos retornam 0.0."""
    try:
        val = float(db)
    except (TypeError, ValueError):
        return 0.0
    if not math.isfinite(val) or val <= -120.0:
        return 0.0
    return 10.0 ** (val / 20.0)


def _valor_db_limitado(ganho: float, piso_db: float = PISO_DB) -> float:
    db = ganho_para_db(ganho)
    return max(piso_db, db) if math.isfinite(db) else piso_db


def _erro_vertical_db(
    p: Dict[str, Any],
    a: Dict[str, Any],
    b: Dict[str, Any],
    piso_db: float = PISO_DB,
) -> float:
    t_a = float(a["time_offset_s"])
    t_b = float(b["time_offset_s"])
    db_a = _valor_db_limitado(a["value"], piso_db)
    db_b = _valor_db_limitado(b["value"], piso_db)
    db_p = _valor_db_limitado(p["value"], piso_db)
    dt = t_b - t_a
    if dt <= _EPS_TEMPO:
        return abs(db_p - db_a)
    if a.get("easing") == "hold":
        esperado = db_b if float(p["time_offset_s"]) >= t_b - _EPS_TEMPO else db_a
        return abs(db_p - esperado)
    frac = (float(p["time_offset_s"]) - t_a) / dt
    esperado = db_a + (db_b - db_a) * frac
    return abs(db_p - esperado)


def _douglas_peucker_db(
    pontos: List[Dict[str, Any]],
    tolerancia_db: float,
    piso_db: float = PISO_DB,
    *,
    _tempos: Optional[List[float]] = None,
    _dbs: Optional[List[float]] = None,
    _easings: Optional[List[Any]] = None,
) -> List[Dict[str, Any]]:
    n = len(pontos)
    if n <= 2:
        return [dict(p) for p in pontos]
    tempos = _tempos if _tempos is not None else [float(p["time_offset_s"]) for p in pontos]
    dbs = _dbs if _dbs is not None else [_valor_db_limitado(p["value"], piso_db) for p in pontos]
    easings = _easings if _easings is not None else [p.get("easing") for p in pontos]
    manter = [False] * n
    manter[0] = True
    manter[n - 1] = True
    pilha: List[Tuple[int, int]] = [(0, n - 1)]

    while pilha:
        ini, fim = pilha.pop()
        if fim - ini <= 1:
            continue
        t_a = tempos[ini]
        t_b = tempos[fim]
        db_a = dbs[ini]
        db_b = dbs[fim]
        dt = t_b - t_a
        eh_hold = easings[ini] == "hold"
        max_err = -1.0
        max_idx = -1
        if dt <= _EPS_TEMPO:
            for i in range(ini + 1, fim):
                err = abs(dbs[i] - db_a)
                if err > max_err:
                    max_err = err
                    max_idx = i
        elif eh_hold:
            limite_b = t_b - _EPS_TEMPO
            for i in range(ini + 1, fim):
                esperado = db_b if tempos[i] >= limite_b else db_a
                err = abs(dbs[i] - esperado)
                if err > max_err:
                    max_err = err
                    max_idx = i
        else:
            inv_dt = (db_b - db_a) / dt
            for i in range(ini + 1, fim):
                esperado = db_a + (tempos[i] - t_a) * inv_dt
                err = abs(dbs[i] - esperado)
                if err > max_err:
                    max_err = err
                    max_idx = i
        if max_idx != -1 and max_err > tolerancia_db:
            manter[max_idx] = True
            pilha.append((ini, max_idx))
            pilha.append((max_idx, fim))

    return [dict(pontos[i]) for i in range(n) if manter[i]]


def simplificar(
    pontos: Sequence[Dict[str, Any]],
    tolerancia_db: float = 0.3,
    max_pontos: int = MAX_PONTOS_FAIXA,
) -> List[Dict[str, Any]]:
    """Simplifica pontos ordenados via Douglas-Peucker no eixo dB preservando pontas."""
    lista = [dict(p) for p in (pontos or ())]
    if len(lista) <= 2:
        return lista
    limite = max(2, int(max_pontos))
    tol = max(0.0, float(tolerancia_db))
    tempos = [float(p["time_offset_s"]) for p in lista]
    dbs = [_valor_db_limitado(p["value"], PISO_DB) for p in lista]
    easings = [p.get("easing") for p in lista]
    atual = _douglas_peucker_db(lista, tol, _tempos=tempos, _dbs=dbs, _easings=easings)

    iter_count = 0
    while len(atual) > limite and iter_count < 24:
        tol = tol * 1.5 if tol > 0.0 else 0.05
        atual = _douglas_peucker_db(lista, tol, _tempos=tempos, _dbs=dbs, _easings=easings)
        iter_count += 1

    if len(atual) > limite:
        reduzido = [dict(atual[0])]
        passo = (len(atual) - 1) / (limite - 1)
        for k in range(1, limite - 1):
            reduzido.append(dict(atual[int(round(k * passo))]))
        reduzido.append(dict(atual[-1]))
        return reduzido
    return atual


def normalizar_com_info(
    pontos: Optional[Iterable[Dict[str, Any]]],
    *,
    minimo: float = VOLUME_MIN,
    maximo: float = VOLUME_MAX,
    max_pontos: int = MAX_PONTOS_FAIXA,
    tolerancia_db: float = 0.3,
) -> Dict[str, Any]:
    """Normaliza uma lista de pontos e informa se houve clamp, reducao ou troca de easing."""
    if not pontos or isinstance(pontos, (str, bytes, dict)):
        return {
            "pontos": [],
            "acima_do_teto": False,
            "reduzida": False,
            "easing_substituido": False,
        }

    acima_do_teto = False
    easing_substituido = False
    brutos: List[Tuple[float, int, Dict[str, Any]]] = []

    for idx, p in enumerate(pontos):
        if not isinstance(p, dict):
            continue
        t_raw = p.get("time_offset_s") if p.get("time_offset_s") is not None else p.get("time")
        v_raw = p.get("value")
        try:
            t_num = float(t_raw)  # type: ignore[arg-type]
            v_num = float(v_raw)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            continue
        if not (math.isfinite(t_num) and math.isfinite(v_num)):
            continue
        if v_num > maximo + 1e-12:
            acima_do_teto = True

        raw_easing = str(p.get("easing") if p.get("easing") is not None else "linear")
        easing = raw_easing
        if raw_easing not in EASINGS_VALIDOS:
            easing = "linear"
            easing_substituido = True

        t_limpo = _arred_tempo(max(0.0, t_num))
        brutos.append((
            t_limpo,
            idx,
            {
                "time_offset_s": t_limpo,
                "value": _clamp(v_num, minimo, maximo),
                "easing": easing,
            },
        ))

    if not brutos:
        return {
            "pontos": [],
            "acima_do_teto": acima_do_teto,
            "reduzida": False,
            "easing_substituido": easing_substituido,
        }

    brutos.sort(key=lambda item: (item[0], item[1]))

    colapsados: List[Dict[str, Any]] = []
    for _t, _i, limpo in brutos:
        if colapsados and abs(limpo["time_offset_s"] - colapsados[-1]["time_offset_s"]) <= _EPS_TEMPO:
            colapsados[-1] = limpo
        else:
            colapsados.append(limpo)

    reduzida = False
    final = colapsados
    limite = max(2, int(max_pontos))
    if len(colapsados) > limite:
        final = simplificar(colapsados, tolerancia_db, limite)
        reduzida = True

    return {
        "pontos": final,
        "acima_do_teto": acima_do_teto,
        "reduzida": reduzida,
        "easing_substituido": easing_substituido,
    }


def normalizar(
    pontos: Optional[Iterable[Dict[str, Any]]],
    *,
    minimo: float = VOLUME_MIN,
    maximo: float = VOLUME_MAX,
    max_pontos: int = MAX_PONTOS_FAIXA,
    tolerancia_db: float = 0.3,
) -> List[Dict[str, Any]]:
    """Normaliza uma lista de keyframes de faixa para [{time_offset_s, value, easing}]."""
    return normalizar_com_info(
        pontos,
        minimo=minimo,
        maximo=maximo,
        max_pontos=max_pontos,
        tolerancia_db=tolerancia_db,
    )["pontos"]


def _encontrar_indice_intervalo(pontos: Sequence[Dict[str, Any]], t: float) -> int:
    tempos = [float(p["time_offset_s"]) for p in pontos]
    idx = bisect_right(tempos, t) - 1
    return max(0, min(len(pontos) - 2, idx))


def amostrar(pontos: Sequence[Dict[str, Any]], t: float, padrao: float = 1.0) -> float:
    """Amostra o valor da faixa no instante local `t` (s) com busca binaria e hold nas pontas."""
    if not pontos:
        return float(padrao)
    tempo = float(t) if math.isfinite(float(t)) else 0.0
    first = pontos[0]
    if tempo <= float(first["time_offset_s"]):
        return float(first["value"])
    last = pontos[-1]
    if tempo >= float(last["time_offset_s"]):
        return float(last["value"])

    i = _encontrar_indice_intervalo(pontos, tempo)
    k0 = pontos[i]
    k1 = pontos[i + 1]
    t0 = float(k0["time_offset_s"])
    t1 = float(k1["time_offset_s"])
    dt = t1 - t0
    if dt <= _EPS_TEMPO:
        return float(k1["value"])
    if k0.get("easing") == "hold":
        return float(k0["value"])
    frac = (tempo - t0) / dt
    v0 = float(k0["value"])
    v1 = float(k1["value"])
    return v0 + (v1 - v0) * frac


def _easing_no_tempo(pontos: Sequence[Dict[str, Any]], t: float) -> str:
    if not pontos:
        return "linear"
    if t < float(pontos[0]["time_offset_s"]):
        return "linear"
    if t >= float(pontos[-1]["time_offset_s"]):
        return str(pontos[-1].get("easing") or "linear")
    i = _encontrar_indice_intervalo(pontos, t)
    return str(pontos[i].get("easing") or "linear")


def deslocar(
    pontos: Optional[Iterable[Dict[str, Any]]],
    delta_s: float,
    **opcoes: Any,
) -> List[Dict[str, Any]]:
    """Desloca os pontos por `delta_s`; trim de cabeca (`delta_s < 0`) ancora valor em t=0."""
    norm = normalizar(pontos, **opcoes)
    if not norm:
        return []
    delta = float(delta_s)
    if abs(delta) <= 1e-12:
        return [dict(p) for p in norm]

    if delta > 0.0:
        return normalizar(
            [{**p, "time_offset_s": _arred_tempo(float(p["time_offset_s"]) + delta)} for p in norm],
            **opcoes,
        )

    corte = -delta
    val_corte = amostrar(norm, corte)
    easing_corte = _easing_no_tempo(norm, corte)
    saida = [{"time_offset_s": 0.0, "value": val_corte, "easing": easing_corte}]
    for p in norm:
        tp = float(p["time_offset_s"])
        if tp > corte + _EPS_TEMPO:
            saida.append({
                "time_offset_s": _arred_tempo(tp - corte),
                "value": float(p["value"]),
                "easing": p["easing"],
            })
    return normalizar(saida, **opcoes)


def dividir(
    pontos: Optional[Iterable[Dict[str, Any]]],
    tau_s: float,
    **opcoes: Any,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Divide uma faixa em `tau_s`, preservando o valor interpolado nas duas bordas."""
    norm = normalizar(pontos, **opcoes)
    if not norm:
        return [], []
    tau = max(0.0, float(tau_s))
    val_tau = amostrar(norm, tau)
    easing_tau = _easing_no_tempo(norm, tau)

    esq = [dict(p) for p in norm if float(p["time_offset_s"]) < tau - _EPS_TEMPO]
    esq.append({"time_offset_s": _arred_tempo(tau), "value": val_tau, "easing": "linear"})

    dir_pts = [{"time_offset_s": 0.0, "value": val_tau, "easing": easing_tau}]
    for p in norm:
        tp = float(p["time_offset_s"])
        if tp > tau + _EPS_TEMPO:
            dir_pts.append({
                "time_offset_s": _arred_tempo(tp - tau),
                "value": float(p["value"]),
                "easing": p["easing"],
            })

    return normalizar(esq, **opcoes), normalizar(dir_pts, **opcoes)


def _somar_balanceado(termos: Sequence[str]) -> str:
    """Soma em arvore binaria balanceada para manter profundidade <= 9 no av_expr_parse do FFmpeg."""
    if not termos:
        return "0"
    if len(termos) == 1:
        return termos[0]
    meio = len(termos) // 2
    return f"({_somar_balanceado(termos[:meio])}+{_somar_balanceado(termos[meio:])})"


def expressao_volume(
    pontos: Optional[Iterable[Dict[str, Any]]],
    offset_ini_s: float,
    *,
    centragem_s: float = CENTRAGEM_256_48K_LITERAL,
) -> Optional[str]:
    """Gera expressao em soma balanceada para `volume=volume='...':eval=frame` do ffmpeg.

    Retorna None quando a faixa e vazia ou constante igual a 1.0.
    Usa soma em arvore binaria balanceada (profundidade <= log2(256)+1) para evitar
    estouro de pilha/alocacao de ~100 termos no av_expr_parse do FFmpeg 8,
    e centragem literal (padrao 0.002667 para asetnsamples=256 a 48 kHz).
    """
    norm = normalizar(pontos)
    if not norm:
        return None

    v0 = float(norm[0]["value"])
    if all(abs(float(p["value"]) - v0) <= 1e-9 for p in norm):
        if abs(v0 - 1.0) <= 1e-9:
            return None
        return _num(v0)

    t_expr = f"(t+{_num(centragem_s)}-({_num(offset_ini_s)}))"
    termos: List[str] = [_num(v0)]

    for i in range(len(norm) - 1):
        a = norm[i]
        b = norm[i + 1]
        ta = float(a["time_offset_s"])
        tb = float(b["time_offset_s"])
        va = float(a["value"])
        vb = float(b["value"])
        dv = vb - va
        dt = tb - ta
        if abs(dv) <= 1e-12 or dt <= _EPS_TEMPO:
            continue
        if a.get("easing") == "hold":
            termos.append(f"({_num(dv)})*gte({t_expr},{_num(tb)})")
        else:
            termos.append(f"({_num(dv)})*clip(({t_expr}-({_num(ta)}))/{_num(dt)},0,1)")

    if len(termos) == 1:
        if abs(v0 - 1.0) <= 1e-9:
            return None
        return termos[0]
    return _somar_balanceado(termos)
