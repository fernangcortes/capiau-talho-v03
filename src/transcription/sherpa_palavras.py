"""Conversão de tokens e segmentação no silêncio para o Parakeet TDT (sherpa-onnx).

Trechos de junção de tokens, corte de janelas no silêncio e remendo de
lacunas adaptados de HeyGen HyperFrames (`packages/cli/src/whisper/parakeet.ts`
e `sherpaWorker.ts`), sob licença Apache-2.0 (Copyright 2026 HeyGen, Inc.).
"""
from __future__ import annotations

import math
import re
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np

# Pontuação que cola na palavra anterior quando vem como token isolado.
_PONTUACAO_COLA_ANTERIOR = {".", ",", "!", "?", ";", ":", "...", "…", "—", "–", ")", "]", "}", "”", "’", "»", "%"}
# Pontuação de abertura que cola na próxima palavra quando vem isolada.
_PONTUACAO_COLA_PROXIMA = {"(", "[", "{", "“", "‘", "«", '"'}
_LIMPAR_COMPARACAO_RE = re.compile(r"[^\w]+", re.UNICODE)


def _normalizar_para_comparacao(palavra: str) -> str:
    return _LIMPAR_COMPARACAO_RE.sub("", palavra.lower())


def _calcular_confianca(log_probs: Sequence[float]) -> Optional[float]:
    if not log_probs:
        return None
    media = sum(float(v) for v in log_probs) / len(log_probs)
    # Em log-probabilidade natural (<= 0), exp(media) fica em [0, 1].
    prob = math.exp(min(0.0, media))
    return round(max(0.0, min(1.0, prob)), 4)


def tokens_para_palavras(
    tokens: Sequence[str],
    timestamps: Sequence[float],
    durations: Optional[Sequence[float]] = None,
    ys_log_probs: Optional[Sequence[float]] = None,
    deslocamento_s: float = 0.0,
    teto_duracao_s: float = 0.32,
) -> Tuple[List[Dict[str, Any]], bool]:
    """Agrupa subwords BPE do Parakeet em palavras com início, fim e confiança.

    Aceita tanto espaço literal ``" "`` (observado no sherpa-onnx Python 1.13.8)
    quanto ``"\\u2581"`` como marcador de início de palavra.

    Retorna ``(palavras, tem_confianca_real)``. Quando ``ys_log_probs`` não
    vier preenchido, ``confidence`` fica ``1.0`` e ``tem_confianca_real`` é ``False``.
    """
    if not tokens or not timestamps:
        return [], False

    n = min(len(tokens), len(timestamps))
    tem_durations = bool(durations) and len(durations) >= n
    tem_log_probs = bool(ys_log_probs) and len(ys_log_probs) >= n

    grupos: List[Dict[str, Any]] = []
    prefixo_proximo = ""

    for i in range(n):
        tok = str(tokens[i])
        if not tok:
            continue
        t_ini = max(0.0, float(deslocamento_s) + float(timestamps[i]))
        dur_tok = float(durations[i]) if tem_durations else 0.0
        dur_tok = max(0.0, dur_tok)
        lp_tok = float(ys_log_probs[i]) if tem_log_probs else None

        comeca_espaco = tok.startswith(" ") or tok.startswith("\u2581")
        limpo = tok.lstrip(" \u2581")
        if not limpo:
            continue

        # Pontuação isolada de fechamento/pausa cola na palavra anterior.
        if limpo in _PONTUACAO_COLA_ANTERIOR and grupos and not prefixo_proximo:
            grupos[-1]["word"] += limpo
            if dur_tok > 0.0:
                fim_tok = t_ini + dur_tok
                grupos[-1]["end"] = fim_tok if grupos[-1]["end"] is None else max(grupos[-1]["end"], fim_tok)
            if lp_tok is not None:
                grupos[-1]["log_probs"].append(lp_tok)
            continue

        # Pontuação isolada de abertura cola na próxima palavra.
        if limpo in _PONTUACAO_COLA_PROXIMA and (comeca_espaco or not grupos):
            prefixo_proximo += limpo
            continue

        abre_nova = comeca_espaco or not grupos or bool(prefixo_proximo)
        if abre_nova:
            grupos.append({
                "word": prefixo_proximo + limpo,
                "start": t_ini,
                "end": t_ini + dur_tok if dur_tok > 0.0 else None,
                "log_probs": [lp_tok] if lp_tok is not None else [],
            })
            prefixo_proximo = ""
        else:
            grupos[-1]["word"] += limpo
            if dur_tok > 0.0:
                fim_tok = t_ini + dur_tok
                grupos[-1]["end"] = fim_tok if grupos[-1]["end"] is None else max(grupos[-1]["end"], fim_tok)
            else:
                grupos[-1]["end"] = grupos[-1]["end"] if grupos[-1]["end"] is not None else t_ini
            if lp_tok is not None:
                grupos[-1]["log_probs"].append(lp_tok)

    if prefixo_proximo and grupos:
        grupos[-1]["word"] += prefixo_proximo

    palavras: List[Dict[str, Any]] = []
    ultimo_ini = 0.0
    for idx, g in enumerate(grupos):
        texto = g["word"].strip()
        if not texto:
            continue
        ini = max(ultimo_ini, float(g["start"]))
        prox_ini = float(grupos[idx + 1]["start"]) if idx + 1 < len(grupos) else None

        fim_bruto = g["end"]
        if fim_bruto is None or fim_bruto <= ini:
            if prox_ini is not None and prox_ini > ini:
                fim = min(prox_ini, ini + teto_duracao_s)
            else:
                fim = ini + teto_duracao_s
        else:
            fim = max(ini, float(fim_bruto))
            if prox_ini is not None and fim > prox_ini:
                fim = max(ini, prox_ini)

        conf = _calcular_confianca(g["log_probs"]) if tem_log_probs else None
        palavras.append({
            "word": texto,
            "start": round(ini, 4),
            "end": round(fim, 4),
            "confidence": conf if conf is not None else 1.0,
        })
        ultimo_ini = ini

    return palavras, tem_log_probs


def janelas_por_silencio(
    amostras: np.ndarray,
    taxa: int = 16000,
    alvo_s: float = 25.0,
    busca_s: float = 4.0,
    bloco_ms: int = 100,
) -> List[Tuple[int, int]]:
    """Divide ``amostras`` em janelas contíguas cortando no bloco de 100 ms mais quieto.

    Não há sobreposição: cada amostra pertence a exatamente uma janela e a soma
    dos comprimentos coincide com ``len(amostras)``. O padrão ``alvo_s=25.0``
    evita a queda de recall do encoder int8 do Parakeet em janelas longas.
    """
    total = int(len(amostras))
    if total == 0:
        return []
    alvo_amostras = max(int(round(alvo_s * taxa)), taxa)
    if total <= alvo_amostras:
        return [(0, total)]

    busca_amostras = max(0, int(round(busca_s * taxa)))
    bloco = max(1, int(round((bloco_ms / 1000.0) * taxa)))
    min_janela = max(taxa, alvo_amostras // 4)

    janelas: List[Tuple[int, int]] = []
    pos = 0
    while pos < total:
        if total - pos <= alvo_amostras + busca_amostras:
            janelas.append((pos, total))
            break

        ideal = pos + alvo_amostras
        ini_busca = max(pos + min_janela, ideal - busca_amostras)
        fim_busca = min(total - min_janela, ideal + busca_amostras)

        if fim_busca - ini_busca < bloco:
            corte = min(total, ideal)
        else:
            fatia = amostras[ini_busca:fim_busca]
            num_blocos = len(fatia) // bloco
            if num_blocos <= 0:
                corte = ideal
            else:
                quadros = fatia[: num_blocos * bloco].reshape(num_blocos, bloco)
                energias = np.mean(quadros * quadros, axis=1)
                melhor_idx = int(np.argmin(energias))
                corte = ini_busca + melhor_idx * bloco + (bloco // 2)

        corte = max(pos + 1, min(total, int(corte)))
        janelas.append((pos, corte))
        pos = corte

    return janelas


def trechos_perdidos(
    amostras: np.ndarray,
    palavras: Sequence[Dict[str, Any]],
    taxa: int = 16000,
    lacuna_min_s: float = 1.5,
    razao_energia: float = 0.35,
    piso_rms: float = 0.01,
) -> List[Tuple[float, float]]:
    """Detecta lacunas >= ``lacuna_min_s`` sem palavras onde o áudio tem energia de fala."""
    duracao_s = len(amostras) / float(taxa)
    if duracao_s < lacuna_min_s:
        return []

    rms_global = float(np.sqrt(np.mean(amostras.astype(np.float64) ** 2)))
    limiar = max(piso_rms, rms_global * razao_energia)
    if rms_global <= 0.0:
        return []

    intervalos_vazios: List[Tuple[float, float]] = []
    cursor = 0.0
    for p in palavras:
        ini = float(p["start"])
        fim = float(p["end"])
        if ini - cursor >= lacuna_min_s:
            intervalos_vazios.append((cursor, ini))
        cursor = max(cursor, fim)
    if duracao_s - cursor >= lacuna_min_s:
        intervalos_vazios.append((cursor, duracao_s))

    perdidos: List[Tuple[float, float]] = []
    for ini_s, fim_s in intervalos_vazios:
        i0 = max(0, int(ini_s * taxa))
        i1 = min(len(amostras), int(fim_s * taxa))
        if i1 <= i0:
            continue
        trecho = amostras[i0:i1]
        # Avalia em janelas de 0,5 s para não exigir fala constante na lacuna inteira.
        passo = max(1, int(0.5 * taxa))
        n_b = max(1, len(trecho) // passo)
        blocos = trecho[: n_b * passo].reshape(n_b, passo)
        rms_max = float(np.max(np.sqrt(np.mean(blocos.astype(np.float64) ** 2, axis=1))))
        if rms_max >= limiar:
            perdidos.append((round(ini_s, 3), round(fim_s, 3)))
    return perdidos


def emendar_trecho(
    palavras_base: Sequence[Dict[str, Any]],
    palavras_novas: Sequence[Dict[str, Any]],
    ini_s: float,
    fim_s: float,
) -> List[Dict[str, Any]]:
    """Insere palavras redecodificadas dentro de ``[ini_s, fim_s]`` sem duplicar bordas."""
    meio = [
        dict(p) for p in palavras_novas
        if float(p["start"]) >= ini_s - 0.25 and float(p["end"]) <= fim_s + 0.25
    ]

    if not meio:
        combinado = [dict(p) for p in palavras_base]
        combinado.sort(key=lambda x: (float(x["start"]), float(x["end"])))
        ultimo_ini = 0.0
        for p in combinado:
            p["start"] = round(max(ultimo_ini, float(p["start"])), 4)
            p["end"] = round(max(p["start"], float(p["end"])), 4)
            ultimo_ini = p["start"]
        return combinado

    antes: List[Dict[str, Any]] = []
    depois: List[Dict[str, Any]] = []
    for p in palavras_base:
        p_ini = float(p["start"])
        p_fim = float(p["end"])
        mid = 0.5 * (p_ini + p_fim)
        if p_fim <= ini_s + 0.08 or mid <= ini_s:
            antes.append(dict(p))
        elif p_ini >= fim_s - 0.08 or mid >= fim_s:
            depois.append(dict(p))

    # Remove possível palavra duplicada exata na borda esquerda ou direita.
    if antes and meio:
        ult_antes = _normalizar_para_comparacao(antes[-1]["word"])
        prim_meio = _normalizar_para_comparacao(meio[0]["word"])
        if ult_antes and ult_antes == prim_meio and abs(meio[0]["start"] - antes[-1]["start"]) < 0.45:
            meio.pop(0)
    if meio and depois:
        ult_meio = _normalizar_para_comparacao(meio[-1]["word"])
        prim_depois = _normalizar_para_comparacao(depois[0]["word"])
        if ult_meio and ult_meio == prim_depois and abs(depois[0]["start"] - meio[-1]["start"]) < 0.45:
            meio.pop()

    combinado = antes + meio + depois
    combinado.sort(key=lambda x: (float(x["start"]), float(x["end"])))
    ultimo_ini = 0.0
    for p in combinado:
        p["start"] = round(max(ultimo_ini, float(p["start"])), 4)
        p["end"] = round(max(p["start"], float(p["end"])), 4)
        ultimo_ini = p["start"]
    return combinado


def _decodificar_fatia(reconhecedor: Any, fatia: np.ndarray, taxa: int, deslocamento_s: float) -> Tuple[List[Dict[str, Any]], bool]:
    stream = reconhecedor.create_stream()
    stream.accept_waveform(taxa, np.ascontiguousarray(fatia, dtype=np.float32))
    reconhecedor.decode_stream(stream)
    res = stream.result
    return tokens_para_palavras(
        getattr(res, "tokens", []) or [],
        getattr(res, "timestamps", []) or [],
        getattr(res, "durations", None),
        getattr(res, "ys_log_probs", None),
        deslocamento_s=deslocamento_s,
    )


def reconhecer_longo(
    reconhecedor: Any,
    amostras: np.ndarray,
    taxa: int = 16000,
    alvo_s: float = 25.0,
    busca_s: float = 4.0,
    progresso: Optional[Callable[[int, int], None]] = None,
    remendar_lacunas: bool = True,
) -> Tuple[List[Dict[str, Any]], bool]:
    """Transcreve áudio de qualquer duração cortando em janelas no silêncio."""
    if len(amostras) == 0:
        return [], False

    janelas = janelas_por_silencio(amostras, taxa=taxa, alvo_s=alvo_s, busca_s=busca_s)
    todas: List[Dict[str, Any]] = []
    tem_confianca = False
    total_janelas = len(janelas)

    for idx, (ini_idx, fim_idx) in enumerate(janelas, 1):
        fatia = amostras[ini_idx:fim_idx]
        pals, conf_ok = _decodificar_fatia(reconhecedor, fatia, taxa, ini_idx / float(taxa))
        if conf_ok:
            tem_confianca = True
        if todas and pals:
            piso = float(todas[-1]["start"])
            for p in pals:
                if p["start"] < piso:
                    p["start"] = piso
                    p["end"] = max(p["start"], p["end"])
                piso = p["start"]
        todas.extend(pals)
        if progresso:
            progresso(idx, total_janelas)

    if remendar_lacunas:
        duracao_s = len(amostras) / float(taxa)
        for ini_s, fim_s in trechos_perdidos(amostras, todas, taxa=taxa):
            folga_ini_s = max(0.0, ini_s - 0.5)
            folga_fim_s = min(duracao_s, fim_s + 0.5)
            i0 = int(folga_ini_s * taxa)
            i1 = int(folga_fim_s * taxa)
            if i1 <= i0:
                continue
            pad_amostras = int(0.3 * taxa)
            trecho_pad = np.pad(amostras[i0:i1], (pad_amostras, pad_amostras))
            novas, conf_ok = _decodificar_fatia(
                reconhecedor, trecho_pad, taxa, deslocamento_s=folga_ini_s - (pad_amostras / float(taxa))
            )
            if conf_ok:
                tem_confianca = True
            if novas:
                todas = emendar_trecho(todas, novas, ini_s, fim_s)

    return todas, tem_confianca
