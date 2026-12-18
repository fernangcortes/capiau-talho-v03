"""Alinhamento forçado e realinhamento de falas em português (Estágio 4C — Opção A).

Dois níveis sob um único contrato:
1. Nível 1 (sempre disponível, zero download, NumPy puro): preserva timestamps
   de palavras inalteradas via LCS, distribui palavras alteradas por peso
   silábico/caracteres e refina bordas por envelope acústico RMS (±80 ms).
2. Nível 2 (opcional sob demanda em Modelos locais): alinhamento neural CTC em
   PT-BR via ``transformers`` + Viterbi CTC em NumPy puro (sem ``torchaudio``).

Imports de ``torch`` e ``transformers`` são preguiçosos (invariante I5).
"""
from __future__ import annotations

import difflib
import math
import os
import re
import subprocess
import unicodedata
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

_LIMPAR_RE = re.compile(r"[^\w]+", re.UNICODE)


def _norm_palavra(texto: str) -> str:
    sem_acento = unicodedata.normalize("NFKD", str(texto).lower())
    limpo = "".join(c for c in sem_acento if not unicodedata.combining(c))
    return _LIMPAR_RE.sub("", limpo)


def _peso_palavra(texto: str) -> float:
    norm = _norm_palavra(texto)
    return float(max(1, len(norm) if norm else len(str(texto).strip())))


def _carregar_trecho_16k(audio_path: Path, inicio_s: float = 0.0, fim_s: Optional[float] = None) -> np.ndarray:
    cmd = ["ffmpeg", "-nostdin", "-v", "error"]
    if inicio_s > 0.0:
        cmd.extend(["-ss", f"{inicio_s:.4f}"])
    cmd.extend(["-i", str(audio_path)])
    if fim_s is not None and fim_s > inicio_s:
        cmd.extend(["-t", f"{fim_s - inicio_s:.4f}"])
    cmd.extend(["-f", "f32le", "-ac", "1", "-ar", "16000", "pipe:1"])
    kw: Dict[str, Any] = {}
    if os.name == "nt":
        kw["creationflags"] = subprocess.CREATE_NO_WINDOW
    r = subprocess.run(cmd, capture_output=True, **kw)
    if r.returncode != 0:
        raise RuntimeError(f"ffmpeg falhou ao ler trecho de {audio_path}: {r.stderr.decode(errors='replace')[:200]}")
    return np.frombuffer(r.stdout, dtype=np.float32).copy()


def refinar_bordas_por_energia(
    palavras: Sequence[Dict[str, Any]],
    amostras: np.ndarray,
    taxa: int = 16000,
    janela_s: float = 0.08,
    offset_audio_s: float = 0.0,
    indices_fixos: Optional[set[int]] = None,
) -> List[Dict[str, Any]]:
    """Ajusta inícios e fins em até ±``janela_s`` buscando transições de energia RMS.

    Passos de 10 ms em NumPy puro. Nunca viola a ordem monotônica nem invade
    palavras vizinhas; respeita ``indices_fixos`` (âncoras preservadas).
    """
    saida = [dict(p) for p in palavras]
    if not saida or len(amostras) < max(1, int(0.02 * taxa)):
        return saida

    passo = max(1, int(round(0.01 * taxa)))  # 10 ms
    n_quadros = len(amostras) // passo
    if n_quadros < 3:
        return saida

    quadros = amostras[: n_quadros * passo].reshape(n_quadros, passo).astype(np.float64)
    rms = np.sqrt(np.mean(quadros * quadros, axis=1))
    rms_p90 = float(np.percentile(rms, 90)) if len(rms) else 0.0
    if rms_p90 <= 1e-6:
        return saida

    limiar = max(0.008, 0.22 * rms_p90)
    duracao_audio_s = offset_audio_s + (len(amostras) / float(taxa))
    fixos = indices_fixos or set()

    for idx, p in enumerate(saida):
        if idx in fixos:
            continue
        ini = float(p["start_time"])
        fim = float(p["end_time"])
        if fim <= ini:
            continue

        limite_esq = float(saida[idx - 1]["end_time"]) if idx > 0 else offset_audio_s
        limite_dir = float(saida[idx + 1]["start_time"]) if idx + 1 < len(saida) else duracao_audio_s
        limite_esq = max(offset_audio_s, limite_esq)
        limite_dir = min(duracao_audio_s, limite_dir)

        b_ini_min = max(limite_esq, ini - janela_s)
        b_ini_max = min(fim - 0.01, ini + janela_s)
        q0 = max(0, int((b_ini_min - offset_audio_s) / 0.01))
        q1 = min(n_quadros - 1, int((b_ini_max - offset_audio_s) / 0.01))
        if q1 > q0:
            ativos = np.where(rms[q0 : q1 + 1] >= limiar)[0]
            if len(ativos) > 0:
                novo_ini = offset_audio_s + (q0 + int(ativos[0])) * 0.01
                if limite_esq <= novo_ini < fim - 0.01:
                    ini = novo_ini

        b_fim_min = max(ini + 0.01, fim - janela_s)
        b_fim_max = min(limite_dir, fim + janela_s)
        qf0 = max(0, int((b_fim_min - offset_audio_s) / 0.01))
        qf1 = min(n_quadros - 1, int((b_fim_max - offset_audio_s) / 0.01))
        if qf1 > qf0:
            ativos_f = np.where(rms[qf0 : qf1 + 1] >= limiar)[0]
            if len(ativos_f) > 0:
                novo_fim = offset_audio_s + (qf0 + int(ativos_f[-1]) + 1) * 0.01
                if ini + 0.01 <= novo_fim <= limite_dir:
                    fim = novo_fim

        p["start_time"] = round(ini, 3)
        p["end_time"] = round(max(ini + 0.01, fim), 3)

    return saida


def alinhar_edicao_lcs(
    palavras_antigas: Sequence[Dict[str, Any]],
    novo_texto: str,
    start_time: float,
    end_time: float,
    speaker_id: str,
    amostras: Optional[np.ndarray] = None,
    taxa: int = 16000,
    offset_audio_s: float = 0.0,
) -> List[Dict[str, Any]]:
    """Realinha edição manual preservando âncoras via LCS e refinando bordas por energia."""
    novas = [w.strip() for w in str(novo_texto or "").split() if w.strip()]
    if not novas:
        return []

    t_inicio = float(start_time)
    t_fim = float(end_time) if float(end_time) > t_inicio else t_inicio + max(0.5, 0.25 * len(novas))

    if not palavras_antigas:
        pesos = [_peso_palavra(w) for w in novas]
        soma_pesos = sum(pesos) or float(len(novas))
        cursor = t_inicio
        dur_total = t_fim - t_inicio
        res_sem_ref = []
        for w, peso in zip(novas, pesos):
            fatia = dur_total * (peso / soma_pesos)
            res_sem_ref.append({
                "word": w,
                "start_time": round(cursor, 3),
                "end_time": round(cursor + fatia, 3),
                "speaker_id": speaker_id,
                "confidence": 1.0,
            })
            cursor += fatia
        if amostras is not None and len(amostras) > 0:
            return refinar_bordas_por_energia(res_sem_ref, amostras, taxa=taxa, offset_audio_s=offset_audio_s)
        return res_sem_ref

    antigas = list(palavras_antigas)
    norms_a = [_norm_palavra(p.get("word", "")) for p in antigas]
    norms_n = [_norm_palavra(w) for w in novas]

    matcher = difflib.SequenceMatcher(None, norms_a, norms_n, autojunk=False)
    opcodes = matcher.get_opcodes()

    resultado: List[Optional[Dict[str, Any]]] = [None] * len(novas)
    ancoras_indices: set[int] = set()

    # 1. Preenche blocos iguais diretamente das âncoras antigas.
    for tag, i1, i2, j1, j2 in opcodes:
        if tag == "equal":
            for k in range(i2 - i1):
                ant = antigas[i1 + k]
                j = j1 + k
                resultado[j] = {
                    "word": novas[j],
                    "start_time": round(float(ant["start_time"]), 3),
                    "end_time": round(float(ant["end_time"]), 3),
                    "speaker_id": speaker_id,
                    "confidence": float(ant.get("confidence", 1.0)),
                }
                ancoras_indices.add(j)

    # 2. Preenche blocos alterados/inseridos entre as âncoras reais.
    for tag, i1, i2, j1, j2 in opcodes:
        if tag not in ("replace", "insert") or j2 <= j1:
            continue

        # Limite esquerdo: fim da palavra anterior ou início do trecho antigo consumido.
        if j1 > 0 and resultado[j1 - 1] is not None:
            w_esq = float(resultado[j1 - 1]["end_time"])
        elif i1 < len(antigas):
            w_esq = float(antigas[i1]["start_time"])
        else:
            w_esq = t_inicio

        # Limite direito: início da próxima âncora (ou fim do trecho).
        w_dir = None
        for j_prox in range(j2, len(novas)):
            if resultado[j_prox] is not None:
                w_dir = float(resultado[j_prox]["start_time"])
                break
        if w_dir is None:
            if i2 < len(antigas):
                w_dir = float(antigas[i2]["start_time"])
            else:
                w_dir = t_fim

        if w_dir <= w_esq:
            w_dir = w_esq + 0.08 * (j2 - j1)

        fatia_novas = novas[j1:j2]
        pesos = [_peso_palavra(w) for w in fatia_novas]
        soma = sum(pesos) or float(len(fatia_novas))
        cursor = w_esq
        dur = w_dir - w_esq
        for offset_j, (w, peso) in enumerate(zip(fatia_novas, pesos)):
            dt = dur * (peso / soma)
            resultado[j1 + offset_j] = {
                "word": w,
                "start_time": round(cursor, 3),
                "end_time": round(cursor + dt, 3),
                "speaker_id": speaker_id,
                "confidence": 1.0,
            }
            cursor += dt

    final = [r for r in resultado if r is not None]
    if amostras is not None and len(amostras) > 0:
        final = refinar_bordas_por_energia(
            final, amostras, taxa=taxa, janela_s=0.08, offset_audio_s=offset_audio_s, indices_fixos=ancoras_indices
        )

    # Garante monotonicidade estrita após refinamento.
    piso = 0.0
    for p in final:
        p["start_time"] = round(max(piso, float(p["start_time"])), 3)
        p["end_time"] = round(max(p["start_time"] + 0.01, float(p["end_time"])), 3)
        piso = p["start_time"]
    return final


def viterbi_ctc_align(
    log_probs: np.ndarray,
    token_ids: Sequence[int],
    blank_id: int = 0,
) -> List[Tuple[int, int, int, float]]:
    """Alinhamento forçado Viterbi CTC em NumPy puro (dispensa ``torchaudio``).

    Recebe matriz ``log_probs`` de shape ``(T, V)`` e ``token_ids`` de tamanho ``L``.
    Retorna lista de ``L`` tuplas ``(token_id, quadro_ini, quadro_fim, prob_media)``.
    """
    if not token_ids:
        return []
    T, V = log_probs.shape
    L = len(token_ids)
    # Sequência expandida com blanks: [b, t0, b, t1, ..., b] -> tamanho 2L + 1
    S = 2 * L + 1
    if T < L:
        raise ValueError(f"Áudio muito curto ({T} quadros) para {L} tokens CTC")

    seq = [blank_id] * S
    for idx, tid in enumerate(token_ids):
        seq[2 * idx + 1] = int(tid)

    neg_inf = -1e30
    dp = np.full((T, S), neg_inf, dtype=np.float64)
    bp = np.zeros((T, S), dtype=np.int32)

    dp[0, 0] = float(log_probs[0, seq[0]])
    dp[0, 1] = float(log_probs[0, seq[1]])

    for t in range(1, T):
        lp_t = log_probs[t]
        prev = dp[t - 1]
        for s in range(S):
            melhor_val = prev[s]
            melhor_prev = s
            if s >= 1 and prev[s - 1] > melhor_val:
                melhor_val = prev[s - 1]
                melhor_prev = s - 1
            if s >= 2 and seq[s] != blank_id and seq[s] != seq[s - 2] and prev[s - 2] > melhor_val:
                melhor_val = prev[s - 2]
                melhor_prev = s - 2
            if melhor_val > neg_inf / 2:
                dp[t, s] = melhor_val + float(lp_t[seq[s]])
                bp[t, s] = melhor_prev

    estado = S - 1 if dp[T - 1, S - 1] >= dp[T - 1, S - 2] else S - 2
    caminho = [0] * T
    for t in range(T - 1, -1, -1):
        caminho[t] = estado
        estado = int(bp[t, estado])

    spans: List[Tuple[int, int, int, float]] = []
    for idx, tid in enumerate(token_ids):
        alvo_s = 2 * idx + 1
        quadros_s = [t for t, s in enumerate(caminho) if s == alvo_s]
        if not quadros_s:
            # Fallback proporcional se o estado não foi visitado diretamente
            q0 = int((idx / float(L)) * T)
            q1 = min(T, q0 + 1)
            prob = math.exp(min(0.0, float(log_probs[q0, tid])))
        else:
            q0 = quadros_s[0]
            q1 = quadros_s[-1] + 1
            media_lp = float(np.mean([log_probs[q, tid] for q in quadros_s]))
            prob = math.exp(min(0.0, media_lp))
        spans.append((int(tid), q0, q1, round(max(0.0, min(1.0, prob)), 4)))
    return spans


def alinhar_ctc_ptbr(
    audio_path: Path,
    texto: str,
    inicio_s: float = 0.0,
    fim_s: Optional[float] = None,
    speaker_id: str = "Desconhecido",
) -> List[Dict[str, Any]]:
    """Nível 2: alinhamento neural palavra-a-palavra em PT-BR via Wav2Vec2 CTC."""
    from src.services.modelos_locais import exigir, pasta_do_modelo

    exigir("wav2vec2_ctc_ptbr")
    pasta = pasta_do_modelo("wav2vec2_ctc_ptbr")
    if pasta is None:
        raise RuntimeError("Modelo wav2vec2_ctc_ptbr não encontrado no cache HF.")

    import torch
    from transformers import AutoModelForCTC, AutoProcessor

    palavras = [w.strip() for w in str(texto or "").split() if w.strip()]
    if not palavras:
        return []

    amostras = _carregar_trecho_16k(audio_path, inicio_s=max(0.0, inicio_s), fim_s=fim_s)
    if len(amostras) < 400:
        raise RuntimeError("Trecho de áudio insuficiente para alinhamento CTC.")

    processor = AutoProcessor.from_pretrained(str(pasta), local_files_only=True)
    model = AutoModelForCTC.from_pretrained(str(pasta), local_files_only=True)
    model.eval()

    inputs = processor(amostras, sampling_rate=16000, return_tensors="pt", padding=True)
    with torch.no_grad():
        logits = model(inputs.input_values).logits[0]
        log_probs = torch.log_softmax(logits, dim=-1).cpu().numpy()

    vocab = processor.tokenizer.get_vocab()
    blank_id = int(getattr(processor.tokenizer, "pad_token_id", 0) or 0)
    sep_token = getattr(processor.tokenizer, "word_delimiter_token", "|") or "|"

    token_ids: List[int] = []
    mapa_palavra_tokens: List[Tuple[str, int, int]] = []
    for idx_w, w in enumerate(palavras):
        ini_tok = len(token_ids)
        chars = list(w.lower())
        for ch in chars:
            if ch in vocab:
                token_ids.append(int(vocab[ch]))
        fim_tok = len(token_ids)
        mapa_palavra_tokens.append((w, ini_tok, fim_tok))
        if idx_w + 1 < len(palavras) and sep_token in vocab:
            token_ids.append(int(vocab[sep_token]))

    spans = viterbi_ctc_align(log_probs, token_ids, blank_id=blank_id)
    dur_s = len(amostras) / 16000.0
    stride_s = dur_s / float(log_probs.shape[0])

    saida: List[Dict[str, Any]] = []
    for w, ini_tok, fim_tok in mapa_palavra_tokens:
        if fim_tok <= ini_tok:
            t0 = saida[-1]["end_time"] if saida else max(0.0, inicio_s)
            saida.append({
                "word": w, "start_time": round(t0, 3), "end_time": round(t0 + 0.1, 3),
                "speaker_id": speaker_id, "confidence": 1.0,
            })
            continue
        q0 = spans[ini_tok][1]
        q1 = spans[fim_tok - 1][2]
        conf = sum(spans[k][3] for k in range(ini_tok, fim_tok)) / float(fim_tok - ini_tok)
        t0 = max(0.0, inicio_s) + q0 * stride_s
        t1 = max(t0 + 0.01, max(0.0, inicio_s) + q1 * stride_s)
        saida.append({
            "word": w,
            "start_time": round(t0, 3),
            "end_time": round(t1, 3),
            "speaker_id": speaker_id,
            "confidence": round(conf, 4),
        })
    return saida


def realinhar_trecho(
    audio_path: Optional[Path],
    palavras_antigas: Sequence[Dict[str, Any]],
    novo_texto: str,
    start_time: float,
    end_time: float,
    speaker_id: str,
    usar_neural: bool = False,
) -> Tuple[List[Dict[str, Any]], str]:
    """Fachada única de realinhamento: tenta Nível 2 se pedido/disponível, senão Nível 1."""
    if usar_neural and audio_path is not None and Path(audio_path).is_file():
        try:
            from src.services.modelos_locais import CATALOGO, baixado

            if baixado(CATALOGO["wav2vec2_ctc_ptbr"]):
                pals = alinhar_ctc_ptbr(
                    Path(audio_path), novo_texto,
                    inicio_s=max(0.0, float(start_time) - 0.2),
                    fim_s=float(end_time) + 0.2,
                    speaker_id=speaker_id,
                )
                return pals, "ctc_ptbr"
        except Exception:
            pass

    amostras = None
    offset_s = 0.0
    modo = "lcs"
    if audio_path is not None and Path(audio_path).is_file():
        try:
            offset_s = max(0.0, float(start_time) - 0.5)
            amostras = _carregar_trecho_16k(Path(audio_path), inicio_s=offset_s, fim_s=float(end_time) + 0.5)
            if len(amostras) > 0:
                modo = "lcs_energia"
        except Exception:
            amostras = None

    pals = alinhar_edicao_lcs(
        palavras_antigas,
        novo_texto,
        start_time=start_time,
        end_time=end_time,
        speaker_id=speaker_id,
        amostras=amostras,
        taxa=16000,
        offset_audio_s=offset_s,
    )
    return pals, modo
