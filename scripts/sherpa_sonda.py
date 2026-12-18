"""Sonda do sherpa-onnx + Parakeet TDT 0.6B v3 (int8) na máquina local.

Etapa 0 da Frente E (4C): verifica versão do sherpa_onnx, atributos de
`OfflineStream.result`, prefixo literal dos tokens ("▁" ou " "),
preenchimento de `durations` e `ys_log_probs`, tempo de carga, RTF em
4 e 8 threads e pico de memória RSS em 1 clipe.

Uso:
    set PYTHONPATH=.
    .venv\\Scripts\\python.exe scripts\\sherpa_sonda.py --audio data\\cache\\asr_comparacao\\25.mp3
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import time
from pathlib import Path
from typing import Any, Dict, List, Optional


REPO_PARAKEET = "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"
REVISAO_PARAKEET = "2bda32ec70b097a55adaa07d9a7173915b43cc78"
ARQUIVOS_PARAKEET = (
    "encoder.int8.onnx",
    "decoder.int8.onnx",
    "joiner.int8.onnx",
    "tokens.txt",
)


def _achar_pasta_hf(repo: str = REPO_PARAKEET, revisao: Optional[str] = REVISAO_PARAKEET) -> Optional[Path]:
    from huggingface_hub import constants

    snapshots = Path(constants.HF_HUB_CACHE) / ("models--" + repo.replace("/", "--")) / "snapshots"
    if not snapshots.exists():
        return None
    candidatos: List[Path] = []
    if revisao and (snapshots / revisao).is_dir():
        candidatos.append(snapshots / revisao)
    candidatos.extend(p for p in snapshots.iterdir() if p.is_dir() and p not in candidatos)
    for pasta in candidatos:
        if all((pasta / nome).is_file() for nome in ARQUIVOS_PARAKEET):
            return pasta
    return None


def _sha256_arquivo(caminho: Path) -> str:
    h = hashlib.sha256()
    with open(caminho, "rb") as f:
        while True:
            bloco = f.read(1024 * 1024)
            if not bloco:
                break
            h.update(bloco)
    return h.hexdigest()


def _decodificar_16k(audio: Path, max_s: Optional[float] = None):
    import numpy as np

    cmd = ["ffmpeg", "-nostdin", "-v", "error", "-i", str(audio)]
    if max_s is not None and max_s > 0:
        cmd.extend(["-t", str(max_s)])
    cmd.extend(["-f", "f32le", "-ac", "1", "-ar", "16000", "pipe:1"])
    kw: Dict[str, Any] = {}
    if os.name == "nt":
        kw["creationflags"] = subprocess.CREATE_NO_WINDOW
    r = subprocess.run(cmd, capture_output=True, **kw)
    if r.returncode != 0:
        raise RuntimeError(f"ffmpeg falhou ao decodificar {audio}: {r.stderr.decode(errors='replace')[:200]}")
    return np.frombuffer(r.stdout, dtype=np.float32)


def _rss_mb() -> Optional[float]:
    try:
        import psutil

        return round(psutil.Process().memory_info().rss / (1024 * 1024), 2)
    except Exception:
        return None


def rodar_sonda(audio: Path, pasta: Optional[Path], threads_lista: List[int], max_s: Optional[float] = None) -> Dict[str, Any]:
    import sherpa_onnx

    pasta_resolvida = pasta or _achar_pasta_hf()
    if pasta_resolvida is None:
        raise FileNotFoundError(
            f"Modelo {REPO_PARAKEET} (revisão {REVISAO_PARAKEET}) não encontrado no cache HF."
        )

    arquivos_info = {}
    for nome in ARQUIVOS_PARAKEET:
        arq = pasta_resolvida / nome
        if not arq.is_file():
            raise FileNotFoundError(f"Arquivo ausente: {arq}")
        arquivos_info[nome] = {
            "bytes": arq.stat().st_size,
            "sha256": _sha256_arquivo(arq),
        }

    amostras = _decodificar_16k(audio, max_s=max_s)
    duracao_s = float(len(amostras)) / 16000.0
    if duracao_s <= 0:
        raise RuntimeError(f"Áudio vazio após decodificação: {audio}")

    resultados_threads = []
    amostra_tokens: Dict[str, Any] = {}

    for threads in threads_lista:
        t0 = time.perf_counter()
        model_config = sherpa_onnx.OfflineModelConfig(
            transducer=sherpa_onnx.OfflineTransducerModelConfig(
                encoder_filename=str(pasta_resolvida / "encoder.int8.onnx"),
                decoder_filename=str(pasta_resolvida / "decoder.int8.onnx"),
                joiner_filename=str(pasta_resolvida / "joiner.int8.onnx"),
            ),
            tokens=str(pasta_resolvida / "tokens.txt"),
            num_threads=threads,
            provider="cpu",
            model_type="nemo_transducer",
        )
        feat_config = sherpa_onnx.FeatureExtractorConfig(
            sampling_rate=16000,
            feature_dim=128,
            normalize_samples=False,
        )
        recognizer_config = sherpa_onnx.OfflineRecognizerConfig(
            feat_config=feat_config,
            model_config=model_config,
            decoding_method="greedy_search",
        )
        recognizer = sherpa_onnx.OfflineRecognizer.__new__(sherpa_onnx.OfflineRecognizer)
        recognizer.recognizer = sherpa_onnx.offline_recognizer._Recognizer(recognizer_config)
        recognizer.config = recognizer_config
        carga_s = time.perf_counter() - t0

        t1 = time.perf_counter()
        stream = recognizer.create_stream()
        stream.accept_waveform(16000, amostras)
        recognizer.decode_stream(stream)
        inferencia_s = time.perf_counter() - t1

        res = stream.result
        tokens = list(getattr(res, "tokens", []) or [])
        timestamps = list(getattr(res, "timestamps", []) or [])
        durations = list(getattr(res, "durations", []) or [])
        ys_log_probs = list(getattr(res, "ys_log_probs", []) or [])
        words = list(getattr(res, "words", []) or [])
        text = getattr(res, "text", "")

        if not amostra_tokens:
            atributos = [
                a for a in dir(res)
                if not a.startswith("_") and not callable(getattr(res, a, None))
            ]
            amostra_tokens = {
                "atributos_result": atributos,
                "text_preview": text[:240],
                "qtd_tokens": len(tokens),
                "qtd_timestamps": len(timestamps),
                "qtd_durations": len(durations),
                "qtd_ys_log_probs": len(ys_log_probs),
                "qtd_words": len(words),
                "primeiros_15_tokens_repr": [repr(t) for t in tokens[:15]],
                "primeiros_15_timestamps": [round(float(x), 4) for x in timestamps[:15]],
                "primeiros_15_durations": [round(float(x), 4) for x in durations[:15]],
                "primeiros_15_ys_log_probs": [round(float(x), 4) for x in ys_log_probs[:15]],
                "primeiras_5_words": [repr(w) for w in words[:5]],
                "tem_prefixo_unicode_u2581": any(str(t).startswith("\u2581") for t in tokens),
                "tem_prefixo_espaco": any(str(t).startswith(" ") for t in tokens),
            }

        resultados_threads.append({
            "threads": threads,
            "carga_s": round(carga_s, 3),
            "inferencia_s": round(inferencia_s, 3),
            "rtf": round(inferencia_s / duracao_s, 4),
            "rss_mb": _rss_mb(),
        })

    return {
        "sherpa_onnx_version": getattr(sherpa_onnx, "__version__", "?"),
        "repo": REPO_PARAKEET,
        "revisao": REVISAO_PARAKEET,
        "pasta": str(pasta_resolvida),
        "audio": str(audio),
        "duracao_s": round(duracao_s, 3),
        "arquivos": arquivos_info,
        "amostra": amostra_tokens,
        "desempenho": resultados_threads,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio", default="data/cache/asr_comparacao/25.mp3")
    ap.add_argument("--pasta", default="")
    ap.add_argument("--threads", default="4,8")
    ap.add_argument("--max-s", type=float, default=0.0, help="limita a N segundos (0 = clipe inteiro)")
    ap.add_argument("--json-out", default="")
    args = ap.parse_args()

    threads = [int(x.strip()) for x in args.threads.split(",") if x.strip()]
    pasta = Path(args.pasta) if args.pasta else None
    rel = rodar_sonda(Path(args.audio), pasta, threads, max_s=args.max_s or None)
    texto_json = json.dumps(rel, ensure_ascii=False, indent=2)
    if args.json_out:
        out = Path(args.json_out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(texto_json, encoding="utf-8")
    print(texto_json)


if __name__ == "__main__":
    main()
