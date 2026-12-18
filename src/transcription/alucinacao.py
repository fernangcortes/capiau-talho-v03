"""Filtro de alucinacao e auditoria de sincronia de voz (Estagio 4B / Frente C).

Atribuicao de licenca (Apache-2.0):
As heuristicas de silêncio final (silencedetect -35 dB / 0,6 s) e limite de
tokens sem sentido (> 20 % de ♪/) foram adaptadas de HyperFrames
(copyright HeyGen, Apache-2.0). A auditoria de inicio adiantado (+12 dB sobre
piso p10 em banda 250-3500 Hz) e fim esticado (> 1,2 s) segue a pratica de
`auditar.py` / `preparar.py` da skill `legendas-youtube`.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from src.transcription.motores import repeticao_em_loop

_TEM_ALNUM_RE = re.compile(r"[A-Za-zÀ-ÖØ-öø-ÿ0-9]")
_SILENCIO_START_RE = re.compile(r"silence_start:\s*([0-9.+-eE]+)")
_SILENCIO_END_RE = re.compile(r"silence_end:\s*([0-9.+-eE]+)")


def parse_silencedetect(stderr_texto: str, offset_s: float = 0.0) -> List[Tuple[float, Optional[float]]]:
    """Extrai intervalos (inicio_s, fim_s|None) da saida do filtro silencedetect do FFmpeg."""
    intervalos: List[Tuple[float, Optional[float]]] = []
    aberto: Optional[float] = None
    for linha in str(stderr_texto or "").splitlines():
        m_ini = _SILENCIO_START_RE.search(linha)
        if m_ini:
            aberto = max(0.0, float(m_ini.group(1)) + offset_s)
            continue
        m_fim = _SILENCIO_END_RE.search(linha)
        if m_fim:
            fim = max(0.0, float(m_fim.group(1)) + offset_s)
            if aberto is not None:
                intervalos.append((aberto, fim))
                aberto = None
    if aberto is not None:
        intervalos.append((aberto, None))
    return intervalos


def tokens_sem_sentido(palavras: Sequence[Dict[str, Any]], limite_proporcao: float = 0.20) -> Dict[str, Any]:
    """Detecta transcricao degradada (> 20 % de ♪,  ou tokens sem letras/digitos)."""
    if not palavras:
        return {"total": 0, "ruins": 0, "proporcao": 0.0, "falhou": False}
    ruins = 0
    for p in palavras:
        txt = str(p.get("word") or p.get("text") or "").strip()
        if not txt or "\ufffd" in txt or "♪" in txt or "♫" in txt or not _TEM_ALNUM_RE.search(txt):
            ruins += 1
    prop = ruins / float(len(palavras))
    return {
        "total": len(palavras),
        "ruins": ruins,
        "proporcao": round(prop, 4),
        "falhou": prop > limite_proporcao,
    }


def em_silencio_final(
    palavras: Sequence[Dict[str, Any]],
    silencios: Sequence[Tuple[float, Optional[float]]],
    duracao_s: float,
    margem_fim_s: float = 0.30,
) -> Tuple[List[int], List[int]]:
    """Separa indices de palavras em silencio final (removiveis) e silencio no meio (so aviso).

    Um silencio e considerado "final" quando nao tem `silence_end` ou termina a menos
    de `margem_fim_s` (0,3 s) da duracao total do arquivo.
    """
    finais: List[Tuple[float, float]] = []
    meio: List[Tuple[float, float]] = []
    for s_ini, s_fim in silencios or []:
        if s_fim is None or (duracao_s > 0 and s_fim >= duracao_s - margem_fim_s):
            finais.append((float(s_ini), float(duracao_s if s_fim is None else s_fim)))
        else:
            meio.append((float(s_ini), float(s_fim)))

    idx_final: List[int] = []
    idx_meio: List[int] = []
    for i, p in enumerate(palavras):
        t_ini = float(p.get("start_time", p.get("start", 0.0)) or 0.0)
        if any(a <= t_ini <= b for a, b in finais):
            idx_final.append(i)
        elif any(a <= t_ini <= b for a, b in meio):
            idx_meio.append(i)
    return idx_final, idx_meio


def calcular_energia_db_10ms(amostras_f32_ou_i16: np.ndarray, taxa: int = 16000) -> np.ndarray:
    """Calcula envelope RMS em dB em janelas de 10 ms (compativel com `preparar.py`)."""
    passo = max(1, int(round(0.01 * taxa)))
    arr = np.asarray(amostras_f32_ou_i16)
    if arr.size < passo:
        return np.array([], dtype=np.float32)
    if arr.dtype == np.int16:
        arr = arr.astype(np.float32) / 32768.0
    else:
        arr = arr.astype(np.float32)
    n = arr.size // passo
    quadros = arr[: n * passo].reshape(n, passo)
    rms = np.sqrt(np.mean(quadros * quadros, axis=1) + 1e-12)
    return (20.0 * np.log10(rms + 1e-9)).astype(np.float32)


def auditar_sincronia_voz(
    palavras: Sequence[Dict[str, Any]],
    energia_db_10ms: Optional[np.ndarray],
    passo_s: float = 0.01,
    conf_min: float = 0.60,
    offset_s: float = 0.0,
) -> List[Dict[str, Any]]:
    """Audita inícios adiantados (+12 dB sobre piso p10), fins esticados (>1,2 s) e baixa confiança."""
    suspeitas: List[Dict[str, Any]] = []
    if not palavras:
        return suspeitas

    tem_energia = energia_db_10ms is not None and len(energia_db_10ms) >= 20
    en = np.asarray(energia_db_10ms, dtype=np.float32) if tem_energia else None
    n_en = int(en.shape[0]) if en is not None else 0

    def _primeira_voz_apos(t_s: float) -> Optional[float]:
        if en is None or n_en == 0:
            return None
        a = max(0, int((t_s - 1.5 - offset_s) / passo_s))
        b = min(n_en, a + int(1.2 / passo_s))
        if b <= a:
            return None
        piso = float(np.percentile(en[a:b], 10))
        q0 = max(0, int((t_s - 0.3 - offset_s) / passo_s))
        q1 = min(n_en, int((t_s + 4.0 - offset_s) / passo_s))
        if q1 <= q0:
            return None
        sub = en[q0:q1]
        ativos = np.where(sub > (piso + 12.0))[0]
        if ativos.size == 0:
            return None
        return offset_s + (q0 + int(ativos[0])) * passo_s

    for i, p in enumerate(palavras):
        txt = str(p.get("word") or p.get("text") or "").strip()
        s = float(p.get("start_time", p.get("start", 0.0)) or 0.0)
        e = float(p.get("end_time", p.get("end", s)) or s)
        conf = float(p.get("confidence", 1.0) if p.get("confidence") is not None else 1.0)
        dur = max(0.0, e - s)

        if conf < conf_min:
            suspeitas.append({
                "indice": i,
                "motivo": "BAIXA_CONFIANCA",
                "remover_padrao": False,
                "confidence": round(conf, 4),
            })

        # Inicio adiantado: so avalia inicio de fala (primeira palavra ou apos pausa >= 0,5 s).
        eh_inicio_frase = i == 0 or (s - float(palavras[i - 1].get("end_time", palavras[i - 1].get("end", 0.0)) or 0.0)) >= 0.5
        if eh_inicio_frase:
            salto = (
                float(palavras[i + 1].get("start_time", palavras[i + 1].get("start", s)) or s) - s
                if i + 1 < len(palavras) else 0.0
            )
            voz = _primeira_voz_apos(s) if tem_energia else None
            motivo_adiantado = False
            if voz is not None and (voz - s) > 0.40:
                motivo_adiantado = True
            elif salto > 1.0 and len(txt) < 8:
                motivo_adiantado = True
            if motivo_adiantado:
                item: Dict[str, Any] = {
                    "indice": i,
                    "motivo": "INICIO_ADIANTADO",
                    "remover_padrao": False,
                }
                if voz is not None and (voz - s) > 0.25:
                    item["inicio_sugerido_s"] = round(max(0.0, voz - 0.05), 3)
                suspeitas.append(item)

        # Fim esticado: palavra curta "durando" mais de 1,2 s.
        if dur > 1.2 and len(txt) < 10:
            suspeitas.append({
                "indice": i,
                "motivo": "FIM_SUSPEITO",
                "remover_padrao": False,
                "duracao_s": round(dur, 3),
            })

    return suspeitas


def avaliar_transcricao(
    palavras: Sequence[Dict[str, Any]],
    silencios: Optional[Sequence[Tuple[float, Optional[float]]]] = None,
    duracao_s: float = 0.0,
    energia_db_10ms: Optional[np.ndarray] = None,
    filtrar_silencio_final: bool = True,
    auditar_voz: bool = True,
    energia_offset_s: float = 0.0,
) -> Dict[str, Any]:
    """Executa todas as checagens puras sobre as palavras de um video."""
    qualidade = tokens_sem_sentido(palavras)
    loop = repeticao_em_loop(list(palavras))
    suspeitas: List[Dict[str, Any]] = []

    if filtrar_silencio_final and silencios:
        idx_final, idx_meio = em_silencio_final(palavras, silencios, duracao_s)
        for i in idx_final:
            suspeitas.append({
                "indice": i,
                "motivo": "SILENCIO_FINAL",
                "remover_padrao": True,
            })
        for i in idx_meio:
            suspeitas.append({
                "indice": i,
                "motivo": "SILENCIO_MEIO",
                "remover_padrao": False,
            })

    if auditar_voz:
        suspeitas.extend(auditar_sincronia_voz(palavras, energia_db_10ms, offset_s=energia_offset_s))

    falhou = bool(qualidade["falhou"] or loop is not None)
    motivo_falha: Optional[str] = None
    if qualidade["falhou"]:
        motivo_falha = f"Muitos tokens sem sentido ({qualidade['proporcao'] * 100:.1f}% > 20%)."
    elif loop is not None:
        motivo_falha = f"Repetição em loop detectada: \"{loop}\"."

    return {
        "qualidade": qualidade,
        "loop": loop,
        "suspeitas": suspeitas,
        "falhou": falhou,
        "motivo_falha": motivo_falha,
    }
