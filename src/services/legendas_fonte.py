"""Servico de leitura de palavras de transcricao com filtro de alucinacao e auditoria de voz (Estagio 4B)."""
from __future__ import annotations

import os
import sqlite3
import subprocess
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
from scipy import signal

from src.config import CONFIG
from src.db.repositories.narrative import NarrativeRepository
from src.media.ffmpeg import FILTRO_AUDIO_NO_RELOGIO_DO_ARQUIVO
from src.transcription.alucinacao import (
    auditar_sincronia_voz,
    avaliar_transcricao,
    calcular_energia_db_10ms,
    parse_silencedetect,
)
from src.transcription.refino_tempos import refinar_tempos_palavras


def _kw_subprocess() -> Dict[str, Any]:
    return {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}


def _resolver_arquivo_audio(row: sqlite3.Row) -> Optional[Path]:
    """Prefere proxy local (muito menor e mais rápido para seek) e cai para o original."""
    vid = int(row["id"])
    proxy = CONFIG.PROXIES_DIR / f"proxy_vid_{vid}.mp4"
    if proxy.is_file():
        return proxy
    fp = row["filepath"]
    if fp:
        p = Path(fp)
        if p.is_file():
            return p
    return None


def _mesclar_intervalos(
    ranges: Sequence[Sequence[float]],
    pad_antes_s: float = 0.0,
    pad_depois_s: float = 0.0,
    duracao_s: float = 0.0,
) -> List[Tuple[float, float]]:
    """Normaliza, aplica padding e mescla intervalos sobrepostos/adjacentes."""
    norm: List[Tuple[float, float]] = []
    for item in ranges or []:
        if not item or len(item) < 2:
            continue
        try:
            a = float(item[0])
            b = float(item[1])
        except (TypeError, ValueError):
            continue
        if not (b > a):
            continue
        ini = max(0.0, a - pad_antes_s)
        fim = b + pad_depois_s
        if duracao_s > 0.0:
            fim = min(duracao_s, fim)
        if fim > ini:
            norm.append((ini, fim))
    if not norm:
        return []
    norm.sort(key=lambda t: (t[0], t[1]))
    mesclados: List[Tuple[float, float]] = [norm[0]]
    for ini, fim in norm[1:]:
        p_ini, p_fim = mesclados[-1]
        if ini <= p_fim + 0.05:
            mesclados[-1] = (p_ini, max(p_fim, fim))
        else:
            mesclados.append((ini, fim))
    return mesclados


def _detectar_silencios_finais(
    arquivo: Path,
    duracao_s: float,
    silencio_db: float = -35.0,
    silencio_min_s: float = 0.6,
    janela_final_s: float = 60.0,
) -> List[Tuple[float, Optional[float]]]:
    offset = max(0.0, duracao_s - janela_final_s) if duracao_s > janela_final_s else 0.0
    cmd = ["ffmpeg", "-nostdin", "-hide_banner"]
    if offset > 0:
        cmd += ["-ss", f"{offset:.3f}"]
    cmd += [
        "-i", str(arquivo),
        "-vn",
        "-af", f"silencedetect=noise={silencio_db:g}dB:d={silencio_min_s:g}",
        "-f", "null", "-",
    ]
    r = subprocess.run(cmd, capture_output=True, text=True, errors="replace", timeout=30, **_kw_subprocess())
    return parse_silencedetect(r.stderr, offset_s=offset)


# Auditoria de voz: banda da fala (limiares calibrados nela).
FILTRO_AUDITORIA = "highpass=f=250,lowpass=f=3500"
# Refino dos tempos: banda larga, para que fricativas ("s", "f", "ch") e o começo baixinho da fala
# contem como voz e o início da palavra não seja empurrado para a vogal.
FILTRO_REFINO = "highpass=f=120,lowpass=f=7500"

TAXA_ENERGIA_HZ = 16000
BANDA_AUDITORIA_HZ = (250.0, 3500.0)
BANDA_REFINO_HZ = (120.0, 7500.0)


@lru_cache(maxsize=8)
def _sos_passa_banda(hp_hz: float, lp_hz: float, taxa: int = TAXA_ENERGIA_HZ) -> np.ndarray:
    """Filtros Butterworth de 2ª ordem em cascata (equivalente a `highpass=f=...,lowpass=f=...`)."""
    sos_hp = signal.butter(2, hp_hz, btype="highpass", fs=taxa, output="sos")
    sos_lp = signal.butter(2, lp_hz, btype="lowpass", fs=taxa, output="sos")
    return np.vstack([sos_hp, sos_lp])


def calcular_envelope_banda_10ms(
    amostras_f32_ou_i16: np.ndarray,
    hp_hz: float,
    lp_hz: float,
    taxa: int = TAXA_ENERGIA_HZ,
) -> np.ndarray:
    """Filtra o PCM em memória (`sosfilt`) e devolve envelope RMS em dB a cada 10 ms."""
    arr = np.asarray(amostras_f32_ou_i16)
    passo = max(1, int(round(0.01 * taxa)))
    if arr.size < passo:
        return np.array([], dtype=np.float32)
    if arr.dtype == np.int16:
        sinal_f64 = arr.astype(np.float64) / 32768.0
    else:
        sinal_f64 = arr.astype(np.float64)
    filtradas = signal.sosfilt(_sos_passa_banda(hp_hz, lp_hz, taxa), sinal_f64).astype(np.float32)
    return calcular_energia_db_10ms(filtradas, taxa=taxa)


def _extrair_pcm_16k(
    arquivo: Path,
    inicio_s: float = 0.0,
    duracao_s: Optional[float] = None,
) -> Optional[np.ndarray]:
    """Decodifica uma única vez para PCM s16le mono 16 kHz, preservando o relógio do arquivo quando `inicio_s <= 0`."""
    cmd = ["ffmpeg", "-nostdin", "-v", "error"]
    if inicio_s > 0.0:
        cmd += ["-ss", f"{inicio_s:.3f}"]
    if duracao_s is not None and duracao_s > 0.0:
        cmd += ["-t", f"{duracao_s:.3f}"]
    cmd += ["-i", str(arquivo), "-vn"]
    if inicio_s <= 0.0:
        cmd += ["-af", FILTRO_AUDIO_NO_RELOGIO_DO_ARQUIVO]
    cmd += [
        "-f", "s16le", "-ac", "1", "-ar", str(TAXA_ENERGIA_HZ),
        "pipe:1",
    ]
    r = subprocess.run(cmd, capture_output=True, timeout=60, **_kw_subprocess())
    if r.returncode != 0 or not r.stdout:
        return None
    return np.frombuffer(r.stdout, dtype=np.int16)


def _extrair_envelopes_10ms(
    arquivo: Path,
    *,
    inicio_s: float = 0.0,
    duracao_s: Optional[float] = None,
    precisa_auditoria: bool = True,
    precisa_refino: bool = True,
) -> Tuple[Optional[np.ndarray], Optional[np.ndarray]]:
    """Decodifica o PCM uma única vez e calcula em memória os envelopes de auditoria e refino."""
    if not precisa_auditoria and not precisa_refino:
        return None, None
    pcm = _extrair_pcm_16k(arquivo, inicio_s=inicio_s, duracao_s=duracao_s)
    if pcm is None:
        return None, None
    en_aud = calcular_envelope_banda_10ms(pcm, *BANDA_AUDITORIA_HZ) if precisa_auditoria else None
    en_ref = calcular_envelope_banda_10ms(pcm, *BANDA_REFINO_HZ) if precisa_refino else None
    return en_aud, en_ref


def _extrair_energia_voz_10ms(
    arquivo: Path,
    inicio_s: float = 0.0,
    duracao_s: Optional[float] = None,
    filtro: str = FILTRO_AUDITORIA,
) -> Optional[np.ndarray]:
    if filtro == FILTRO_AUDITORIA:
        pcm = _extrair_pcm_16k(arquivo, inicio_s=inicio_s, duracao_s=duracao_s)
        return None if pcm is None else calcular_envelope_banda_10ms(pcm, *BANDA_AUDITORIA_HZ)
    if filtro == FILTRO_REFINO:
        pcm = _extrair_pcm_16k(arquivo, inicio_s=inicio_s, duracao_s=duracao_s)
        return None if pcm is None else calcular_envelope_banda_10ms(pcm, *BANDA_REFINO_HZ)
    cmd = ["ffmpeg", "-nostdin", "-v", "error"]
    if inicio_s > 0.0:
        cmd += ["-ss", f"{inicio_s:.3f}"]
    if duracao_s is not None and duracao_s > 0.0:
        cmd += ["-t", f"{duracao_s:.3f}"]
    af = f"{FILTRO_AUDIO_NO_RELOGIO_DO_ARQUIVO},{filtro}" if inicio_s <= 0.0 else filtro
    cmd += [
        "-i", str(arquivo),
        "-vn",
        "-af", af,
        "-f", "s16le", "-ac", "1", "-ar", str(TAXA_ENERGIA_HZ),
        "pipe:1",
    ]
    r = subprocess.run(cmd, capture_output=True, timeout=60, **_kw_subprocess())
    if r.returncode != 0 or not r.stdout:
        return None
    amostras = np.frombuffer(r.stdout, dtype=np.int16)
    return calcular_energia_db_10ms(amostras, taxa=TAXA_ENERGIA_HZ)


def _buscar_overlaps_video(conn: sqlite3.Connection, video_id: int) -> List[Dict[str, Any]]:
    cur = conn.cursor()
    cur.execute(
        "SELECT start_s, end_s, speaker_id FROM dialogue_utterance "
        "WHERE video_id = ? AND is_overlapping = 1 ORDER BY start_s",
        (video_id,),
    )
    return [
        {"start_s": float(r["start_s"]), "end_s": float(r["end_s"]), "speaker_id": r["speaker_id"]}
        for r in cur.fetchall()
    ]


def _filtrar_palavras_por_ranges(
    palavras: Sequence[Dict[str, Any]],
    ranges: Sequence[Tuple[float, float]],
    margem_s: float = 0.5,
) -> List[Dict[str, Any]]:
    if not ranges:
        return list(palavras)
    filtradas: List[Dict[str, Any]] = []
    for p in palavras:
        st = float(p.get("start_time", p.get("start", 0.0)) or 0.0)
        en = float(p.get("end_time", p.get("end", st)) or st)
        if any(en >= a - margem_s and st <= b + margem_s for a, b in ranges):
            filtradas.append(p)
    return filtradas


def carregar_fontes_legendas(
    conn: sqlite3.Connection,
    video_ids: Sequence[int],
    *,
    filtrar_alucinacao: bool = True,
    auditar_voz: bool = True,
    silencio_db: float = -35.0,
    silencio_min_s: float = 0.6,
    ranges_by_video: Optional[Dict[str, Sequence[Sequence[float]]]] = None,
    refinar_tempos: bool = True,
) -> Dict[str, Any]:
    """Carrega palavras, overlaps (4C) e auditoria de alucinacao/voz por `video_id`.

    Com `refinar_tempos`, os tempos das palavras são ajustados pela voz do áudio antes da
    auditoria (`refino_tempos.refinar_tempos_palavras`: colapsos redistribuídos e inícios
    no silêncio levados ao início da voz). Só em memória: a tabela `transcript` não muda; os
    tempos do ASR ficam em `start_time_asr`/`end_time_asr` e a lista vai em `ajustes_tempo`.

    Quando `ranges_by_video` informa intervalos `[inicio_s, fim_s]` realmente usados na
    timeline, filtra palavras para essas janelas, busca silêncio final apenas se algum
    intervalo tocar os últimos 60 s e extrai energia de voz com seek rápido (`-ss`/`-t`).
    """
    unicos = []
    vistos = set()
    for vid in video_ids or []:
        iv = int(vid)
        if iv not in vistos:
            vistos.add(iv)
            unicos.append(iv)

    videos_out: Dict[str, Dict[str, Any]] = {}
    cur = conn.cursor()
    for vid in unicos:
        cur.execute("SELECT id, project_id, filename, filepath, duration FROM video WHERE id = ?", (vid,))
        vrow = cur.fetchone()
        palavras_todas = NarrativeRepository.get_transcript_words(conn, vid)
        overlaps = _buscar_overlaps_video(conn, vid)
        duracao_s = float(vrow["duration"] or 0.0) if vrow else 0.0
        arquivo = _resolver_arquivo_audio(vrow) if vrow else None

        raw_ranges_in = None
        if ranges_by_video is not None:
            raw_ranges_in = ranges_by_video.get(str(vid))
            if raw_ranges_in is None:
                raw_ranges_in = ranges_by_video.get(vid)  # type: ignore[arg-type]
        raw_ranges = _mesclar_intervalos(raw_ranges_in, duracao_s=duracao_s) if raw_ranges_in else []
        tem_ranges = len(raw_ranges) > 0

        palavras = _filtrar_palavras_por_ranges(palavras_todas, raw_ranges, margem_s=0.5) if tem_ranges else list(palavras_todas)

        silencios: List[Tuple[float, Optional[float]]] = []
        energia: Optional[np.ndarray] = None
        avisos_fonte: List[str] = []
        suspeitas_voz_ranges: List[Dict[str, Any]] = []
        ajustes_tempo: List[Dict[str, Any]] = []
        auditar_voz_global = auditar_voz
        precisa_energia = auditar_voz or refinar_tempos

        toca_ultimos_60s = (
            not tem_ranges
            or duracao_s <= 0.0
            or any(b >= max(0.0, duracao_s - 60.0) for _, b in raw_ranges)
        )

        if arquivo is not None:
            if filtrar_alucinacao and palavras and toca_ultimos_60s:
                try:
                    silencios = _detectar_silencios_finais(
                        arquivo, duracao_s, silencio_db=silencio_db, silencio_min_s=silencio_min_s
                    )
                except Exception as exc:
                    avisos_fonte.append(f"silencedetect indisponível: {exc}")

            if precisa_energia and palavras:
                if tem_ranges:
                    # Audita apenas as janelas realmente usadas, com -1,5 s antes (piso p10) e +1,0 s depois.
                    auditar_voz_global = False
                    padded_ranges = _mesclar_intervalos(
                        raw_ranges, pad_antes_s=1.5, pad_depois_s=1.0, duracao_s=duracao_s
                    )
                    auditados = set()
                    for ini_pad, fim_pad in padded_ranges:
                        idxs = []
                        for i, p in enumerate(palavras):
                            if i in auditados:
                                continue
                            st = float(p.get("start_time", p.get("start", 0.0)) or 0.0)
                            if ini_pad - 0.5 <= st <= fim_pad + 0.5:
                                idxs.append(i)
                        if not idxs:
                            continue
                        auditados.update(idxs)
                        dur_pad = max(0.1, fim_pad - ini_pad)
                        sub_en: Optional[np.ndarray] = None
                        sub_en_ref: Optional[np.ndarray] = None
                        try:
                            sub_en, sub_en_ref = _extrair_envelopes_10ms(
                                arquivo,
                                inicio_s=ini_pad,
                                duracao_s=dur_pad,
                                precisa_auditoria=auditar_voz,
                                precisa_refino=refinar_tempos,
                            )
                        except Exception as exc:
                            avisos_fonte.append(
                                f"energia de voz indisponível ({ini_pad:.1f}–{fim_pad:.1f}s): {exc}"
                            )
                        sub_palavras = [palavras[i] for i in idxs]
                        if sub_en_ref is not None:
                            sub_palavras, sub_ajustes = refinar_tempos_palavras(sub_palavras, sub_en_ref, offset_s=ini_pad)
                            for pos, i in enumerate(idxs):
                                palavras[i] = sub_palavras[pos]
                            for aj in sub_ajustes:
                                ajustes_tempo.append({**aj, "indice": idxs[int(aj["indice"])]})
                        if auditar_voz:
                            for item in auditar_sincronia_voz(sub_palavras, sub_en, offset_s=ini_pad):
                                novo = dict(item)
                                novo["indice"] = idxs[int(item["indice"])]
                                suspeitas_voz_ranges.append(novo)
                elif duracao_s > 600.0:
                    auditar_voz_global = False
                    avisos_fonte.append(
                        f"Auditoria de voz global pulada (vídeo com {duracao_s / 60:.1f} min > 10 min sem intervalo especificado)."
                    )
                    if auditar_voz:
                        suspeitas_voz_ranges = auditar_sincronia_voz(palavras, None)
                else:
                    try:
                        energia, en_ref = _extrair_envelopes_10ms(
                            arquivo,
                            inicio_s=0.0,
                            duracao_s=None,
                            precisa_auditoria=auditar_voz,
                            precisa_refino=refinar_tempos,
                        )
                        if refinar_tempos and en_ref is not None:
                            palavras, ajustes_tempo = refinar_tempos_palavras(palavras, en_ref)
                    except Exception as exc:
                        avisos_fonte.append(f"energia de voz indisponível: {exc}")
        elif (filtrar_alucinacao or auditar_voz) and palavras:
            avisos_fonte.append("Arquivo de áudio/proxy não acessível localmente; checagens acústicas puladas.")

        aval = avaliar_transcricao(
            palavras,
            silencios=silencios,
            duracao_s=duracao_s,
            energia_db_10ms=energia,
            filtrar_silencio_final=filtrar_alucinacao,
            auditar_voz=auditar_voz_global,
        )
        if suspeitas_voz_ranges:
            aval["suspeitas"].extend(suspeitas_voz_ranges)

        nomes_suspeitos: List[Dict[str, Any]] = []
        correcoes_aplicadas: List[Dict[str, Any]] = []
        if vrow and vrow["project_id"] is not None:
            try:
                from src.nlp import vocabulario as _vocab

                info_nomes = _vocab.detectar_nomes_suspeitos_video(conn, int(vrow["project_id"]), vid)
                nomes_suspeitos = list(info_nomes.get("sugeridas") or [])
                correcoes_aplicadas = list(info_nomes.get("aplicadas") or [])
            except Exception as exc:
                avisos_fonte.append(f"detecção de nomes indisponível: {exc}")

        videos_out[str(vid)] = {
            "video_id": vid,
            "filename": vrow["filename"] if vrow else None,
            "duration_s": duracao_s,
            "palavras": palavras,
            "overlaps": overlaps,
            "suspeitas": aval["suspeitas"],
            "falhou": aval["falhou"],
            "motivo_falha": aval["motivo_falha"],
            "qualidade": aval["qualidade"],
            "avisos": avisos_fonte,
            "ajustes_tempo": sorted(ajustes_tempo, key=lambda a: a["indice"]),
            "nomes_suspeitos": nomes_suspeitos,
            "correcoes_aplicadas": correcoes_aplicadas,
        }

    return {"videos": videos_out}
