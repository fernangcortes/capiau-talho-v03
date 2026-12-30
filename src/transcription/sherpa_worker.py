"""Worker isolado para execução de modelos sherpa-onnx (Parakeet TDT v3).

Roda em subprocesso (``python -m src.transcription.sherpa_worker``) para isolar
memória (~1 GB) e eventuais aborts nativos do ONNX Runtime fora do servidor.
Importa ``sherpa_onnx`` apenas dentro das funções (invariante I5).
"""
from __future__ import annotations

import json
import os
import sys
import time
import wave
from pathlib import Path
from typing import Any, Dict, Optional

import numpy as np

from src.transcription.sherpa_palavras import reconhecer_longo


def _ler_wav_16k(caminho_wav: Path) -> np.ndarray:
    with wave.open(str(caminho_wav), "rb") as wf:
        canais = wf.getnchannels()
        largura = wf.getsampwidth()
        taxa = wf.getframerate()
        n_frames = wf.getnframes()
        quadros = wf.readframes(n_frames) if n_frames > 0 else b""
    if taxa != 16000:
        raise ValueError(f"Esperado WAV 16000 Hz, recebido {taxa} Hz")
    if largura not in (2, 4):
        raise ValueError(f"Largura de amostra WAV não suportada: {largura} bytes")
    if n_frames == 0:
        return np.zeros(0, dtype=np.float32)
    if largura == 2:
        arr = np.frombuffer(quadros, dtype=np.int16).astype(np.float32) / 32768.0
    else:
        arr = np.frombuffer(quadros, dtype=np.int32).astype(np.float32) / 2147483648.0
    if canais > 1:
        arr = arr.reshape(-1, canais).mean(axis=1)
    return np.ascontiguousarray(arr, dtype=np.float32)


def _rss_mb() -> Optional[float]:
    try:
        import psutil

        return round(psutil.Process().memory_info().rss / (1024 * 1024), 2)
    except Exception:
        return None


def garantir_bpe_vocab(pasta_modelo: Path, destino_dir: Path) -> Path:
    """Retorna ``bpe.vocab`` do modelo ou gera um equivalente a partir de ``tokens.txt``."""
    existente = pasta_modelo / "bpe.vocab"
    if existente.is_file():
        return existente

    tokens_path = pasta_modelo / "tokens.txt"
    if not tokens_path.is_file():
        raise FileNotFoundError(f"tokens.txt ausente em {pasta_modelo}")

    destino_dir.mkdir(parents=True, exist_ok=True)
    vocab_path = destino_dir / "bpe.vocab"
    linhas_saida = []
    for num_linha, linha in enumerate(tokens_path.read_text(encoding="utf-8").splitlines()):
        partes = linha.strip().split()
        if not partes:
            continue
        tok = partes[0]
        if tok.startswith("<") and tok.endswith(">"):
            continue
        idx = partes[1] if len(partes) >= 2 and partes[1].lstrip("-").isdigit() else num_linha
        linhas_saida.append(f"{tok}\t{-int(idx) / 1000.0:.4f}\n")
    vocab_path.write_text("".join(linhas_saida), encoding="utf-8")
    return vocab_path


def _tem_conteudo_hotwords(hotwords_file: Optional[Path]) -> bool:
    if hotwords_file is None:
        return False
    p = Path(hotwords_file)
    if not p.is_file():
        return False
    return bool(p.read_text(encoding="utf-8").strip())


def criar_reconhecedor_parakeet(
    pasta_modelo: Path,
    threads: int = 8,
    hotwords_file: Optional[Path] = None,
    hotwords_score: float = 2.0,
) -> Any:
    """Instancia o OfflineRecognizer para Parakeet TDT v3 (feature_dim=128, normalize_samples=False).

    No sherpa-onnx 1.13.8, ``OfflineRecognizer.from_transducer`` fixa
    ``normalize_samples=True`` e ``feature_dim=80``, zerando sinais em [-1, 1].
    Montar ``OfflineRecognizerConfig`` explicitamente evita esse bug.
    """
    import sherpa_onnx

    arquivos_obrigatorios = (
        "encoder.int8.onnx",
        "decoder.int8.onnx",
        "joiner.int8.onnx",
        "tokens.txt",
    )
    faltantes = [nome for nome in arquivos_obrigatorios if not (pasta_modelo / nome).is_file()]
    if faltantes:
        raise FileNotFoundError(
            f"Arquivos do Parakeet ausentes em {pasta_modelo}: {', '.join(faltantes)}"
        )

    modulo_rec = getattr(sherpa_onnx, "offline_recognizer", None)
    if not hasattr(modulo_rec, "_Recognizer"):
        versao = getattr(sherpa_onnx, "__version__", "?")
        raise RuntimeError(
            f"sherpa-onnx {versao} não expõe offline_recognizer._Recognizer necessário "
            "para contornar feature_dim=128 / normalize_samples=False no Parakeet TDT v3."
        )

    model_config = sherpa_onnx.OfflineModelConfig(
        transducer=sherpa_onnx.OfflineTransducerModelConfig(
            encoder_filename=str(pasta_modelo / "encoder.int8.onnx"),
            decoder_filename=str(pasta_modelo / "decoder.int8.onnx"),
            joiner_filename=str(pasta_modelo / "joiner.int8.onnx"),
        ),
        tokens=str(pasta_modelo / "tokens.txt"),
        num_threads=max(1, int(threads)),
        provider="cpu",
        model_type="nemo_transducer",
    )
    feat_config = sherpa_onnx.FeatureExtractorConfig(
        sampling_rate=16000,
        feature_dim=128,
        normalize_samples=False,
    )
    if _tem_conteudo_hotwords(hotwords_file):
        hw_path = Path(hotwords_file)
        bpe_vocab = garantir_bpe_vocab(pasta_modelo, hw_path.parent)
        recognizer_config = sherpa_onnx.OfflineRecognizerConfig(
            feat_config=feat_config,
            model_config=model_config,
            decoding_method="modified_beam_search",
            max_active_paths=4,
            hotwords_file=str(hw_path),
            hotwords_score=float(hotwords_score),
            modeling_unit="bpe",
            bpe_vocab=str(bpe_vocab),
        )
    else:
        recognizer_config = sherpa_onnx.OfflineRecognizerConfig(
            feat_config=feat_config,
            model_config=model_config,
            decoding_method="greedy_search",
        )
    rec = sherpa_onnx.OfflineRecognizer.__new__(sherpa_onnx.OfflineRecognizer)
    rec.recognizer = modulo_rec._Recognizer(recognizer_config)
    rec.config = recognizer_config
    return rec


def executar_transcricao(
    wav_path: Path,
    pasta_modelo: Path,
    threads: int = 8,
    alvo_s: float = 25.0,
    busca_s: float = 4.0,
    remendar_lacunas: bool = True,
    hotwords_file: Optional[Path] = None,
    hotwords_score: float = 2.0,
) -> Dict[str, Any]:
    import sherpa_onnx

    amostras = _ler_wav_16k(wav_path)
    t0 = time.perf_counter()
    rec = criar_reconhecedor_parakeet(
        pasta_modelo,
        threads=threads,
        hotwords_file=hotwords_file,
        hotwords_score=hotwords_score,
    )
    carga_s = time.perf_counter() - t0

    t1 = time.perf_counter()
    palavras, tem_confianca = reconhecer_longo(
        rec,
        amostras,
        taxa=16000,
        alvo_s=alvo_s,
        busca_s=busca_s,
        remendar_lacunas=remendar_lacunas,
    )
    inferencia_s = time.perf_counter() - t1

    avisos = []
    if not tem_confianca and palavras:
        avisos.append("O Parakeet não informou confiança por palavra; gravada como 1.0.")

    return {
        "modelo": "nvidia/parakeet-tdt-0.6b-v3 (int8)",
        "sherpa_onnx": getattr(sherpa_onnx, "__version__", "?"),
        "carga_s": round(carga_s, 3),
        "inferencia_s": round(inferencia_s, 3),
        "pico_ram_mb": _rss_mb(),
        "tem_confianca": tem_confianca,
        "palavras": palavras,
        "avisos": avisos,
    }


def main(argv: Optional[list[str]] = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if len(args) < 4 or args[0] != "transcrever":
        sys.stderr.write(
            "Uso: python -m src.transcription.sherpa_worker transcrever <wav> <saida.json> <pasta_modelo> [threads] [alvo_s] [hotwords_file]\n"
        )
        return 2

    wav_path = Path(args[1])
    saida_path = Path(args[2])
    pasta_modelo = Path(args[3])
    threads = int(args[4]) if len(args) >= 5 and args[4] else min(8, max(1, (os.cpu_count() or 4) // 2))
    alvo_s = float(args[5]) if len(args) >= 6 and args[5] else 25.0
    hotwords_file = Path(args[6]) if len(args) >= 7 and args[6] else None

    resultado = executar_transcricao(
        wav_path,
        pasta_modelo,
        threads=threads,
        alvo_s=alvo_s,
        hotwords_file=hotwords_file,
    )
    saida_path.parent.mkdir(parents=True, exist_ok=True)
    saida_path.write_text(json.dumps(resultado, ensure_ascii=False), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
