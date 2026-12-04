"""Leitor e escritor streaming de WAV IEEE float 32-bit (`pcm_f32le`)."""
from __future__ import annotations

import os
import secrets
import struct
from dataclasses import dataclass
from pathlib import Path
from typing import Optional, Sequence

WAVE_FORMAT_IEEE_FLOAT = 3
WAVE_FORMAT_EXTENSIBLE = 0xFFFE
# {00000003-0000-0010-8000-00AA00389B71} em ordem little-endian do RIFF
_GUID_IEEE_FLOAT = b"\x03\x00\x00\x00\x00\x00\x10\x00\x80\x00\x00\xaa\x00\x38\x9b\x71"
_BLOCO_IO = 256 * 1024  # 256 KiB


@dataclass(frozen=True)
class WavInfo:
    """Metadados de um arquivo WAV IEEE float 32-bit."""

    canais: int
    taxa: int
    bits: int
    formato: int
    offset_dados: int
    bytes_dados: int
    total_frames: int


def ler_cabecalho_wav(caminho: Path) -> WavInfo:
    """Lê o cabeçalho RIFF/WAVE pulando chunks extras e validando float32."""
    alvo = Path(caminho)
    tamanho_arquivo = alvo.stat().st_size
    if tamanho_arquivo < 12:
        raise ValueError(f"Arquivo WAV truncado ou inválido ({tamanho_arquivo} bytes): {alvo}")

    with alvo.open("rb") as fh:
        cab_riff = fh.read(12)
        if len(cab_riff) < 12:
            raise ValueError(f"Cabeçalho RIFF incompleto: {alvo}")
        riff_id, _riff_size, wave_id = struct.unpack("<4sI4s", cab_riff)
        if riff_id != b"RIFF" or wave_id != b"WAVE":
            raise ValueError(f"Assinatura RIFF/WAVE inválida ({riff_id!r}/{wave_id!r}): {alvo}")

        canais: Optional[int] = None
        taxa: Optional[int] = None
        bits: Optional[int] = None
        formato: Optional[int] = None
        offset_dados: Optional[int] = None
        bytes_dados: Optional[int] = None

        pos = 12
        while pos + 8 <= tamanho_arquivo:
            fh.seek(pos)
            cab_chunk = fh.read(8)
            if len(cab_chunk) < 8:
                break
            chunk_id, chunk_size = struct.unpack("<4sI", cab_chunk)
            inicio_payload = pos + 8

            if chunk_id == b"fmt ":
                if chunk_size < 16:
                    raise ValueError(f"Chunk fmt inválido ({chunk_size} bytes): {alvo}")
                fmt_bytes = fh.read(min(chunk_size, 40))
                if len(fmt_bytes) < 16:
                    raise ValueError(f"Chunk fmt truncado: {alvo}")
                audio_format, ch, sr, _byte_rate, _block_align, bps = struct.unpack(
                    "<HHIIHH", fmt_bytes[:16]
                )
                if audio_format == WAVE_FORMAT_IEEE_FLOAT:
                    if bps != 32:
                        raise ValueError(
                            f"WAV IEEE_FLOAT precisa de 32 bits (recebido {bps}): {alvo}"
                        )
                    formato_resolvido = WAVE_FORMAT_IEEE_FLOAT
                elif audio_format == WAVE_FORMAT_EXTENSIBLE:
                    if chunk_size < 40 or len(fmt_bytes) < 40:
                        raise ValueError(f"Chunk fmt extensible incompleto ({chunk_size} bytes): {alvo}")
                    subfmt = fmt_bytes[24:40]
                    if subfmt != _GUID_IEEE_FLOAT or bps != 32:
                        raise ValueError(
                            f"Subformato WAV extensible não suportado (bits={bps}): {alvo}"
                        )
                    formato_resolvido = WAVE_FORMAT_EXTENSIBLE
                else:
                    raise ValueError(
                        f"Formato WAV não suportado (esperado IEEE float 32-bit, recebido fmt={audio_format}, bits={bps}): {alvo}"
                    )

                if ch <= 0 or sr <= 0:
                    raise ValueError(f"Parâmetros de áudio inválidos (canais={ch}, taxa={sr}): {alvo}")
                canais = int(ch)
                taxa = int(sr)
                bits = int(bps)
                formato = formato_resolvido

            elif chunk_id == b"data":
                offset_dados = inicio_payload
                disponivel = max(0, tamanho_arquivo - offset_dados)
                if chunk_size in (0, 0xFFFFFFFF):
                    bytes_dados = disponivel
                    break
                bytes_dados = min(int(chunk_size), disponivel)
                if formato is not None:
                    break

            # Chunks RIFF são alinhados em fronteira par (word-aligned)
            avanco = chunk_size + (chunk_size & 1)
            if inicio_payload + avanco <= pos:
                break
            pos = inicio_payload + avanco

    if formato is None or canais is None or taxa is None or bits is None:
        raise ValueError(f"Chunk 'fmt ' ausente no WAV: {alvo}")
    if offset_dados is None or bytes_dados is None:
        raise ValueError(f"Chunk 'data' ausente no WAV: {alvo}")

    bytes_por_frame = canais * (bits // 8)
    total_frames = bytes_dados // bytes_por_frame if bytes_por_frame > 0 else 0
    return WavInfo(
        canais=canais,
        taxa=taxa,
        bits=bits,
        formato=formato,
        offset_dados=offset_dados,
        bytes_dados=bytes_dados,
        total_frames=total_frames,
    )


def escrever_wav_f32(
    destino: Path,
    caminhos_f32: Sequence[Path],
    *,
    taxa: int = 48000,
    canais: int = 2,
) -> Path:
    """Escreve cabeçalho WAV f32le e concatena os arquivos `.f32` em streaming atômico."""
    destino_path = Path(destino)
    taxa_i = int(taxa)
    canais_i = int(canais)
    if taxa_i <= 0 or canais_i <= 0:
        raise ValueError(f"Taxa ({taxa_i}) e canais ({canais_i}) devem ser positivos.")

    caminhos = [Path(p) for p in caminhos_f32]
    total_dados = sum(p.stat().st_size for p in caminhos)
    byte_rate = taxa_i * canais_i * 4
    block_align = canais_i * 4

    if total_dados + 36 <= 0xFFFFFFFF:
        riff_size = 36 + total_dados
        data_size = total_dados
    else:
        riff_size = 0xFFFFFFFF
        data_size = 0xFFFFFFFF

    cabecalho = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        riff_size,
        b"WAVE",
        b"fmt ",
        16,
        WAVE_FORMAT_IEEE_FLOAT,
        canais_i,
        taxa_i,
        byte_rate,
        block_align,
        32,
        b"data",
        data_size,
    )

    destino_path.parent.mkdir(parents=True, exist_ok=True)
    parcial = destino_path.with_name(f".{destino_path.name}.{secrets.token_hex(6)}.parcial")
    try:
        with parcial.open("wb") as out_fh:
            out_fh.write(cabecalho)
            for arq in caminhos:
                with arq.open("rb") as in_fh:
                    while True:
                        bloco = in_fh.read(_BLOCO_IO)
                        if not bloco:
                            break
                        out_fh.write(bloco)
            out_fh.flush()
        os.replace(parcial, destino_path)
    except Exception:
        parcial.unlink(missing_ok=True)
        raise

    return destino_path
