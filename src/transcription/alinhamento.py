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
import threading
import unicodedata
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

_LIMPAR_RE = re.compile(r"[^\w]+", re.UNICODE)
_ctc_modelos: Dict[str, Tuple[Any, Any]] = {}
_ctc_trava = threading.Lock()
_CTC_MAX_DURACAO_S = 120.0
_CTC_MAX_CELULAS = 50_000_000
_MIN_PALAVRA_S = 0.08  # tempo mínimo que uma palavra digitada tenta conseguir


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
        q0 = max(0, int(math.floor((b_ini_min - offset_audio_s) / 0.01 + 1e-9)))
        q1 = min(n_quadros - 1, int(math.floor((b_ini_max - offset_audio_s) / 0.01 + 1e-9)))
        if q1 > q0:
            ativos = np.where(rms[q0 : q1 + 1] >= limiar)[0]
            if len(ativos) > 0 and int(ativos[0]) > 0:
                novo_ini = offset_audio_s + (q0 + int(ativos[0])) * 0.01
                if b_ini_min - 1e-9 <= novo_ini <= b_ini_max + 1e-9 and limite_esq <= novo_ini < fim - 0.01:
                    ini = max(b_ini_min, min(b_ini_max, novo_ini))

        b_fim_min = max(ini + 0.01, fim - janela_s)
        b_fim_max = min(limite_dir, fim + janela_s)
        qf0 = max(0, int(math.floor((b_fim_min - offset_audio_s) / 0.01 + 1e-9)))
        qf1 = min(n_quadros - 1, int(math.floor((b_fim_max - offset_audio_s) / 0.01 + 1e-9)) - 1)
        if qf1 > qf0:
            ativos_f = np.where(rms[qf0 : qf1 + 1] >= limiar)[0]
            if len(ativos_f) > 0 and int(ativos_f[-1]) < (qf1 - qf0):
                novo_fim = offset_audio_s + (qf0 + int(ativos_f[-1]) + 1) * 0.01
                if b_fim_min - 1e-9 <= novo_fim <= b_fim_max + 1e-9 and ini + 0.01 <= novo_fim <= limite_dir:
                    fim = max(b_fim_min, min(b_fim_max, novo_fim))

        p["start_time"] = round(ini, 3)
        p["end_time"] = round(max(ini + 0.01, fim), 3)

    return saida


def _repartir(palavras: List[Dict[str, Any]], a: int, b: int, t0: float, t1: float) -> None:
    """Divide ``[t0, t1]`` entre ``palavras[a:b]`` conforme o tamanho de cada uma."""
    pesos = [_peso_palavra(p["word"]) for p in palavras[a:b]]
    soma = sum(pesos)
    acumulado = 0.0
    for p, peso in zip(palavras[a:b], pesos):
        p["start_time"] = round(t0 + (t1 - t0) * acumulado / soma, 3)
        acumulado += peso
        p["end_time"] = round(t0 + (t1 - t0) * acumulado / soma, 3)


def _encaixar_na_janela(palavras: List[Dict[str, Any]], ini: float, fim: float) -> None:
    """Traz para dentro de ``[ini, fim]`` as palavras das pontas que ficaram fora (altera a lista).

    Fora da janela pode estar a fala de outra pessoa: uma palavra ali parte aquela fala em
    duas. O tempo sai da folga e, se faltar, das vizinhas da própria fala, uma a uma, até
    cada palavra ter ``_MIN_PALAVRA_S``. Numa fala curta demais, todas dividem o que houver.
    """
    n = len(palavras)
    if not n or fim <= ini:
        return

    antes = [i for i, p in enumerate(palavras) if float(p["start_time"]) < ini - 1e-6]
    if antes:
        k = antes[-1]
        while True:
            precisa = _MIN_PALAVRA_S * (k + 1)
            t1 = min(fim, float(palavras[k]["end_time"]))
            if t1 - ini < precisa - 1e-6:
                teto = float(palavras[k + 1]["start_time"]) if k + 1 < n else fim
                t1 = max(t1, min(teto, ini + precisa))
            if t1 - ini >= precisa - 1e-6 or k == n - 1:
                break
            k += 1
        _repartir(palavras, 0, k + 1, ini, t1)

    depois = [i for i, p in enumerate(palavras) if float(p["end_time"]) > fim + 1e-6]
    if depois:
        k = depois[0]
        while True:
            precisa = _MIN_PALAVRA_S * (n - k)
            t0 = max(ini, float(palavras[k]["start_time"]))
            if fim - t0 < precisa - 1e-6:
                piso = float(palavras[k - 1]["end_time"]) if k > 0 else ini
                t0 = min(t0, max(piso, fim - precisa))
            if fim - t0 >= precisa - 1e-6 or k == 0:
                break
            k -= 1
        _repartir(palavras, k, n, t0, fim)


def _janela_da_fala(
    palavras_antigas: Sequence[Dict[str, Any]], inicio: float, fim: float
) -> Tuple[float, float]:
    """Trecho que já pertence à fala: o pedido, mais as palavras dela que passem da borda."""
    return (
        min([inicio] + [float(p["start_time"]) for p in palavras_antigas]),
        max([fim] + [float(p["end_time"]) for p in palavras_antigas]),
    )


def alinhar_edicao_lcs(
    palavras_antigas: Sequence[Dict[str, Any]],
    novo_texto: str,
    start_time: float,
    end_time: float,
    speaker_id: str,
    amostras: Optional[np.ndarray] = None,
    taxa: int = 16000,
    offset_audio_s: float = 0.0,
    limite_ini: Optional[float] = None,
    limite_fim: Optional[float] = None,
) -> List[Dict[str, Any]]:
    """Realinha edição manual preservando âncoras via LCS e refinando bordas por energia.

    As palavras novas cabem no trecho da fala. ``limite_ini``/``limite_fim`` dizem até onde
    o refino por energia pode ir além dele (silêncio até a fala vizinha); sem eles, não vai.
    """
    novas = [w.strip() for w in str(novo_texto or "").split() if w.strip()]
    if not novas:
        return []

    t_inicio = float(start_time)
    t_fim = float(end_time) if float(end_time) > t_inicio else t_inicio + max(0.5, 0.25 * len(novas))
    jan_ini, jan_fim = _janela_da_fala(palavras_antigas, t_inicio, t_fim)
    lim_ini = jan_ini if limite_ini is None else min(jan_ini, float(limite_ini))
    lim_fim = jan_fim if limite_fim is None else max(jan_fim, float(limite_fim))

    def _segurar_nos_limites(pals: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        for p in pals:
            p["start_time"] = round(max(lim_ini, float(p["start_time"])), 3)
            p["end_time"] = round(min(lim_fim, float(p["end_time"])), 3)
        return pals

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
            return _segurar_nos_limites(
                refinar_bordas_por_energia(res_sem_ref, amostras, taxa=taxa, offset_audio_s=offset_audio_s)
            )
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
        tem_ancora_dir = w_dir is not None
        if w_dir is None:
            if i2 < len(antigas):
                w_dir = float(antigas[i2]["start_time"])
            else:
                w_dir = t_fim

        # Palavras a mais numa das pontas, sem tempo livre: ficam provisoriamente fora da fala
        # e ``_encaixar_na_janela`` as traz para dentro, com tempo das vizinhas.
        falta = _MIN_PALAVRA_S * (j2 - j1) - (w_dir - w_esq)
        if j2 - j1 > i2 - i1 and falta > 0:
            if j1 > 0 and not tem_ancora_dir:
                w_dir += falta
            elif j1 == 0 and tem_ancora_dir:
                w_esq -= falta

        fatia_novas = novas[j1:j2]
        if w_dir <= w_esq:
            if tem_ancora_dir:
                for offset_j, w in enumerate(fatia_novas):
                    resultado[j1 + offset_j] = {
                        "word": w,
                        "start_time": round(w_esq, 3),
                        "end_time": round(w_esq + 0.01, 3),
                        "speaker_id": speaker_id,
                        "confidence": 1.0,
                    }
                continue
            w_dir = w_esq + 0.08 * (j2 - j1)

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
    tempos_antes = [(p["start_time"], p["end_time"]) for p in final]
    _encaixar_na_janela(final, jan_ini, jan_fim)
    # Palavra que cedeu tempo deixa de ser âncora: o refino pode achar a borda nova dela.
    ancoras_indices = {
        j for j in ancoras_indices if (final[j]["start_time"], final[j]["end_time"]) == tempos_antes[j]
    }
    if amostras is not None and len(amostras) > 0:
        final = refinar_bordas_por_energia(
            final, amostras, taxa=taxa, janela_s=0.08, offset_audio_s=offset_audio_s, indices_fixos=ancoras_indices
        )

    # Garante monotonicidade estrita após refinamento.
    piso = 0.0
    for p in final:
        p["start_time"] = round(max(piso, float(p["start_time"])), 3)
        if float(p["end_time"]) <= p["start_time"]:
            p["end_time"] = round(p["start_time"] + 0.01, 3)
        piso = p["start_time"]
    return _segurar_nos_limites(final)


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
    repetidos = sum(1 for i in range(1, L) if int(token_ids[i]) == int(token_ids[i - 1]))
    min_quadros = L + repetidos
    if T < min_quadros:
        raise ValueError(
            f"Áudio muito curto ({T} quadros) para {L} tokens CTC ({repetidos} repetição(ões) consecutiva(s); mínimo {min_quadros})"
        )
    if T * S > _CTC_MAX_CELULAS:
        raise ValueError(
            f"Alinhamento CTC muito grande ({T}x{S}={T * S} células > {_CTC_MAX_CELULAS}); divida o trecho."
        )

    seq_arr = np.full(S, blank_id, dtype=np.int64)
    seq_arr[1::2] = np.asarray(token_ids, dtype=np.int64)
    pode_pular = np.zeros(S, dtype=bool)
    if S > 2:
        pode_pular[2:] = (seq_arr[2:] != blank_id) & (seq_arr[2:] != seq_arr[:-2])

    neg_inf = -1e30
    prev = np.full(S, neg_inf, dtype=np.float64)
    bp = np.zeros((T, S), dtype=np.int32)
    estados = np.arange(S, dtype=np.int32)

    prev[0] = float(log_probs[0, seq_arr[0]])
    prev[1] = float(log_probs[0, seq_arr[1]])

    for t in range(1, T):
        lp_t = log_probs[t]
        melhor_val = prev.copy()
        melhor_prev = estados.copy()

        if S > 1:
            cand1 = prev[:-1]
            mask1 = cand1 > melhor_val[1:]
            melhor_val[1:] = np.where(mask1, cand1, melhor_val[1:])
            melhor_prev[1:] = np.where(mask1, estados[:-1], melhor_prev[1:])

        if S > 2:
            cand2 = prev[:-2]
            mask2 = pode_pular[2:] & (cand2 > melhor_val[2:])
            melhor_val[2:] = np.where(mask2, cand2, melhor_val[2:])
            melhor_prev[2:] = np.where(mask2, estados[:-2], melhor_prev[2:])

        validos = melhor_val > neg_inf / 2
        curr = np.full(S, neg_inf, dtype=np.float64)
        curr[validos] = melhor_val[validos] + lp_t[seq_arr[validos]].astype(np.float64, copy=False)
        bp[t, validos] = melhor_prev[validos]
        prev = curr

    if prev[S - 1] <= neg_inf / 2 and prev[S - 2] <= neg_inf / 2:
        raise ValueError("Caminho CTC inviável para a sequência de tokens fornecida")

    estado = S - 1 if prev[S - 1] >= prev[S - 2] else S - 2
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


def _ids_da_palavra(palavra: str, vocab: Dict[str, int]) -> List[int]:
    """IDs CTC de uma palavra, aceitando vocabulário só de maiúsculas ou só de minúsculas.

    O ``wav2vec2_ctc_ptbr`` só tem letras MAIÚSCULAS. Cada letra tenta a grafia
    original, a minúscula e a maiúscula; sem nenhuma delas, repete sem o acento.
    """
    ids: List[int] = []
    for ch in palavra:
        achado = next((c for c in (ch, ch.lower(), ch.upper()) if c in vocab), None)
        if achado is not None:
            ids.append(int(vocab[achado]))
            continue
        for base in _norm_palavra(ch):
            achado = next((c for c in (base, base.upper()) if c in vocab), None)
            if achado is not None:
                ids.append(int(vocab[achado]))
    return ids


def _id_do_blank(model: Any, tokenizer: Any) -> int:
    """Símbolo de silêncio do CTC: vale o ``pad_token_id`` da configuração do MODELO.

    No ``wav2vec2_ctc_ptbr`` o tokenizer informa 1 (``<pad>``), mas a rede foi
    treinada com 0; o tokenizer só serve de reserva.
    """
    for dono in (getattr(model, "config", None), tokenizer):
        valor = getattr(dono, "pad_token_id", None)
        if valor is not None:
            return int(valor)
    return 0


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
    dur_s = len(amostras) / 16000.0
    if dur_s > _CTC_MAX_DURACAO_S:
        raise ValueError(
            f"Trecho muito longo ({dur_s:.1f} s) para alinhamento CTC neural; divida em trechos de até {int(_CTC_MAX_DURACAO_S)} s."
        )
    # Mídia cortada: sem esta guarda, as palavras do fim seriam espremidas no áudio que existe.
    if fim_s is not None and dur_s < (float(fim_s) - max(0.0, inicio_s)) - 0.5:
        raise ValueError(
            f"o áudio termina antes do fim do trecho ({dur_s:.1f} s de {float(fim_s) - max(0.0, inicio_s):.1f} s)"
        )

    chave_pasta = str(pasta)
    with _ctc_trava:
        cached = _ctc_modelos.get(chave_pasta)
        if cached is None:
            processor = AutoProcessor.from_pretrained(chave_pasta, local_files_only=True)
            model = AutoModelForCTC.from_pretrained(chave_pasta, local_files_only=True)
            model.eval()
            cached = (processor, model)
            _ctc_modelos[chave_pasta] = cached
        processor, model = cached

    inputs = processor(amostras, sampling_rate=16000, return_tensors="pt", padding=True)
    with torch.no_grad():
        logits = model(inputs.input_values).logits[0]
        log_probs = torch.log_softmax(logits, dim=-1).cpu().numpy()

    vocab = processor.tokenizer.get_vocab()
    blank_id = _id_do_blank(model, processor.tokenizer)
    sep_token = getattr(processor.tokenizer, "word_delimiter_token", "|") or "|"

    tokens_por_palavra: List[Tuple[str, List[int]]] = [(w, _ids_da_palavra(w, vocab)) for w in palavras]

    token_ids: List[int] = []
    mapa_palavra_tokens: List[Tuple[str, int, int]] = []
    indices_com_tokens = [idx_w for idx_w, (_, tids_w) in enumerate(tokens_por_palavra) if tids_w]
    ultimo_valido = indices_com_tokens[-1] if indices_com_tokens else -1
    for idx_w, (w, tids_w) in enumerate(tokens_por_palavra):
        ini_tok = len(token_ids)
        if tids_w:
            token_ids.extend(tids_w)
        fim_tok = len(token_ids)
        mapa_palavra_tokens.append((w, ini_tok, fim_tok))
        if tids_w and idx_w < ultimo_valido and sep_token in vocab:
            token_ids.append(int(vocab[sep_token]))

    base_s = max(0.0, inicio_s)
    if not token_ids:
        # Só números/pontuação: não há o que alinhar. Nunca inventar tempos por tamanho de
        # palavra aqui: quem chama cai para o modo energia, que parte dos tempos atuais.
        raise ValueError("o texto não tem nenhuma letra que o modelo reconheça")

    spans = viterbi_ctc_align(log_probs, token_ids, blank_id=blank_id)
    stride_s = dur_s / float(log_probs.shape[0])

    saida: List[Dict[str, Any]] = []
    for idx_m, (w, ini_tok, fim_tok) in enumerate(mapa_palavra_tokens):
        if fim_tok <= ini_tok:
            t0 = saida[-1]["end_time"] if saida else base_s
            prox_t0 = None
            for _, p_ini, p_fim in mapa_palavra_tokens[idx_m + 1 :]:
                if p_fim > p_ini:
                    prox_t0 = base_s + spans[p_ini][1] * stride_s
                    break
            t1 = prox_t0 if (prox_t0 is not None and prox_t0 > t0) else (t0 + 0.1)
            saida.append({
                "word": w,
                "start_time": round(t0, 3),
                "end_time": round(max(t0 + 0.01, t1), 3),
                "speaker_id": speaker_id,
                "confidence": 1.0,
            })
            continue
        q0 = spans[ini_tok][1]
        q1 = spans[fim_tok - 1][2]
        conf = sum(spans[k][3] for k in range(ini_tok, fim_tok)) / float(fim_tok - ini_tok)
        t0 = base_s + q0 * stride_s
        t1 = max(t0 + 0.01, base_s + q1 * stride_s)
        saida.append({
            "word": w,
            "start_time": round(t0, 3),
            "end_time": round(t1, 3),
            "speaker_id": speaker_id,
            "confidence": round(conf, 4),
        })

    piso = 0.0
    for p in saida:
        p["start_time"] = round(max(piso, float(p["start_time"])), 3)
        p["end_time"] = round(max(p["start_time"] + 0.01, float(p["end_time"])), 3)
        piso = p["start_time"]
    return saida


def _herdar_confianca(antigas: Sequence[Dict[str, Any]], novas: List[Dict[str, Any]]) -> None:
    """Palavra mantida guarda a confiança da transcrição; palavra digitada vale 1.0.

    A nota do CTC mede o encaixe no áudio, não se a palavra está certa: gravada em
    ``transcript.confidence``, marcaria legendas boas como duvidosas.
    """
    for p in novas:
        p["confidence"] = 1.0
    matcher = difflib.SequenceMatcher(
        None,
        [_norm_palavra(p.get("word", "")) for p in antigas],
        [_norm_palavra(p.get("word", "")) for p in novas],
        autojunk=False,
    )
    for i, j, n in matcher.get_matching_blocks():
        for k in range(n):
            novas[j + k]["confidence"] = float(antigas[i + k].get("confidence", 1.0))


def realinhar_trecho(
    audio_path: Optional[Path],
    palavras_antigas: Sequence[Dict[str, Any]],
    novo_texto: str,
    start_time: float,
    end_time: float,
    speaker_id: str,
    usar_neural: bool = False,
    limite_ini: Optional[float] = None,
    limite_fim: Optional[float] = None,
) -> Tuple[List[Dict[str, Any]], str]:
    """Fachada única de realinhamento: tenta Nível 2 se pedido/disponível, senão Nível 1.

    ``limite_ini``/``limite_fim``: fim da palavra anterior e início da seguinte no vídeo. O
    áudio pode corrigir as bordas da fala até ali, nunca além; sem eles, vale o trecho.
    """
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
                jan_ini, jan_fim = _janela_da_fala(palavras_antigas, float(start_time), float(end_time))
                _encaixar_na_janela(
                    pals,
                    jan_ini if limite_ini is None else min(jan_ini, float(limite_ini)),
                    jan_fim if limite_fim is None else max(jan_fim, float(limite_fim)),
                )
                _herdar_confianca(palavras_antigas, pals)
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
        limite_ini=limite_ini,
        limite_fim=limite_fim,
    )
    return pals, modo
