"""Rotas FastAPI para automacao de audio: ducking sob a fala e nivelador por RMS."""
from __future__ import annotations

import sqlite3
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, model_validator

from src.api.dependencies import get_db_conn
from src.api.security import require_local_auth
from src.config import CONFIG
from src.db.repositories.media import MediaRepository
from src.media.audio_analise import (
    agrupar_intervalos_fala,
    calcular_ducking,
    calcular_nivelador,
    decodificar_mono_f32,
    detectar_silencio,
)

router = APIRouter(tags=["Audio Automacao"])


class ClipeVozDucking(BaseModel):
    """Clipe de fala na timeline usado como referencia para ducking."""

    model_config = ConfigDict(populate_by_name=True)

    id: Optional[str] = None
    video_id: int
    in_s: float = Field(0.0, ge=0.0, validation_alias=AliasChoices("in", "in_s"))
    out_s: Optional[float] = Field(None, validation_alias=AliasChoices("out", "out_s"))
    timeline_start: float = Field(
        0.0,
        ge=0.0,
        validation_alias=AliasChoices("timeline_start", "timeline_start_s", "inicio_s"),
    )
    speed: float = 1.0
    reverse: bool = False


class AlvoDucking(BaseModel):
    """Clipe alvo (ex.: musica/trilha) que recebera a curva de ducking."""

    model_config = ConfigDict(populate_by_name=True)

    id: Optional[str] = None
    timeline_start: float = Field(
        0.0,
        ge=0.0,
        validation_alias=AliasChoices("timeline_start", "timeline_start_s", "inicio_s"),
    )
    duracao_s: Optional[float] = Field(
        None,
        gt=0.0,
        validation_alias=AliasChoices("duracao_s", "duration_s"),
    )


class DuckingRequest(BaseModel):
    """Corpo do POST /api/audio/ducking."""

    model_config = ConfigDict(populate_by_name=True)

    alvo: Optional[AlvoDucking] = None
    alvo_inicio_s: Optional[float] = Field(None, ge=0.0)
    alvo_duracao_s: Optional[float] = Field(None, gt=0.0)
    vozes: List[ClipeVozDucking] = Field(
        default_factory=list,
        validation_alias=AliasChoices("vozes", "clipes_voz"),
    )
    duck_db: float = Field(-12.0, ge=-60.0, le=0.0)
    ataque_s: float = Field(0.15, ge=0.0, le=5.0)
    soltura_s: float = Field(0.4, ge=0.0, le=10.0)
    merge_gap_s: float = Field(0.6, ge=0.0, le=10.0)
    min_fala_s: float = Field(0.12, ge=0.0, le=5.0)
    min_conf: float = Field(0.3, ge=0.0, le=1.0)
    max_pontos: int = Field(256, ge=2, le=256)

    @model_validator(mode="after")
    def _resolver_alvo(self) -> "DuckingRequest":
        if self.alvo is not None:
            if self.alvo_inicio_s is None:
                self.alvo_inicio_s = self.alvo.timeline_start
            if self.alvo_duracao_s is None:
                self.alvo_duracao_s = self.alvo.duracao_s
        if self.alvo_inicio_s is None:
            self.alvo_inicio_s = 0.0
        if self.alvo_duracao_s is None or self.alvo_duracao_s <= 0.0:
            raise ValueError("Informe 'alvo_duracao_s' (ou 'alvo.duracao_s') > 0.")
        return self


class NiveladorRequest(BaseModel):
    """Corpo do POST /api/audio/nivelador."""

    model_config = ConfigDict(populate_by_name=True)

    video_id: int
    in_s: float = Field(0.0, ge=0.0, validation_alias=AliasChoices("in", "in_s"))
    out_s: Optional[float] = Field(None, validation_alias=AliasChoices("out", "out_s"))
    forca: float = Field(0.6, ge=0.0, le=1.0)
    modo: str = "baixar"
    max_pontos: int = Field(256, ge=2, le=256)
    speed: float = Field(1.0, gt=0.0, le=100.0)
    reverse: bool = False


def _resolver_caminho_midia(video: Optional[Dict[str, Any]], video_id: int) -> Optional[Path]:
    """Resolve caminho de audio local: original preferido, fallback proxy."""
    if video:
        filepath = video.get("filepath")
        if filepath:
            p = Path(filepath)
            if p.exists():
                return p
    proxy = Path(CONFIG.PROXIES_DIR) / f"proxy_vid_{video_id}.mp4"
    if proxy.exists():
        return proxy
    return None


def _buscar_palavras_video(conn: sqlite3.Connection, video_id: int) -> List[Dict[str, Any]]:
    """Busca palavras em `transcript` e, se vazio, cai em `dialogue_word`."""
    try:
        rows = conn.execute(
            "SELECT word, start_time, end_time, confidence FROM transcript WHERE video_id = ?",
            (video_id,),
        ).fetchall()
    except sqlite3.OperationalError:
        rows = []

    if rows:
        return [
            {
                "word": r["word"] if isinstance(r, sqlite3.Row) else r[0],
                "start": float(r["start_time"] if isinstance(r, sqlite3.Row) else r[1]),
                "end": float(r["end_time"] if isinstance(r, sqlite3.Row) else r[2]),
                "confidence": (
                    float(r["confidence"] if isinstance(r, sqlite3.Row) else r[3])
                    if (r["confidence"] if isinstance(r, sqlite3.Row) else r[3]) is not None
                    else 1.0
                ),
            }
            for r in rows
        ]

    # Fallback para dialogue_word (schema.py define coluna `word`; suporta `text` se presente).
    try:
        cols = {
            row[1]
            for row in conn.execute("PRAGMA table_info(dialogue_word)").fetchall()
        }
        if not cols:
            return []
        col_texto = "word" if "word" in cols else ("text" if "text" in cols else None)
        if col_texto is None:
            return []
        rows_dw = conn.execute(
            f"SELECT {col_texto}, start_s, end_s, confidence FROM dialogue_word WHERE video_id = ?",
            (video_id,),
        ).fetchall()
    except sqlite3.OperationalError:
        return []

    return [
        {
            "word": r[col_texto] if isinstance(r, sqlite3.Row) else r[0],
            "start": float(r["start_s"] if isinstance(r, sqlite3.Row) else r[1]),
            "end": float(r["end_s"] if isinstance(r, sqlite3.Row) else r[2]),
            "confidence": (
                float(r["confidence"] if isinstance(r, sqlite3.Row) else r[3])
                if (r["confidence"] if isinstance(r, sqlite3.Row) else r[3]) is not None
                else 1.0
            ),
        }
        for r in rows_dw
    ]


@router.post("/api/audio/ducking", dependencies=[Depends(require_local_auth)])
def gerar_ducking(
    payload: DuckingRequest,
    conn: sqlite3.Connection = Depends(get_db_conn),
):
    """Gera curva editavel de ducking para a trilha a partir das falas da timeline."""
    palavras_tl: List[Dict[str, Any]] = []
    intervalos_silencio_tl: List[Tuple[float, float]] = []
    fontes: List[str] = []
    fontes_sem_midia: List[int] = []
    fontes_erro_midia: List[str] = []
    aproximado = False

    for clipe in payload.vozes:
        if clipe.reverse or clipe.speed <= 0.0:
            continue

        video = MediaRepository.get_video(conn, clipe.video_id)
        in_s = float(clipe.in_s)
        out_s: Optional[float] = float(clipe.out_s) if clipe.out_s is not None else None
        if out_s is None and video and video.get("duration"):
            out_s = float(video["duration"])
        if out_s is not None and out_s <= in_s:
            continue

        palavras = _buscar_palavras_video(conn, clipe.video_id)

        if palavras:
            fontes.append(str(clipe.id if clipe.id is not None else clipe.video_id))
            for w in palavras:
                ws = float(w["start"])
                we = float(w["end"])
                if we <= in_s:
                    continue
                if out_s is not None and ws >= out_s:
                    continue
                s_clip = max(in_s, ws)
                e_clip = min(out_s, we) if out_s is not None else we
                if e_clip <= s_clip:
                    continue
                tl_s = clipe.timeline_start + (s_clip - in_s) / clipe.speed
                tl_e = clipe.timeline_start + (e_clip - in_s) / clipe.speed
                if tl_e > tl_s:
                    palavras_tl.append({
                        "start": tl_s,
                        "end": tl_e,
                        "confidence": w["confidence"],
                    })
        else:
            src_path = _resolver_caminho_midia(video, clipe.video_id)
            if src_path is None:
                fontes_sem_midia.append(int(clipe.video_id))
                continue
            try:
                ivs_rel = detectar_silencio(src_path, in_s=in_s, out_s=out_s)
            except (FileNotFoundError, ValueError, RuntimeError, subprocess.TimeoutExpired) as err:
                fontes_erro_midia.append(f"video {clipe.video_id}: {err}")
                continue
            fontes.append(str(clipe.id if clipe.id is not None else clipe.video_id))
            aproximado = True
            for s_rel, e_rel in ivs_rel:
                tl_s = clipe.timeline_start + s_rel / clipe.speed
                tl_e = clipe.timeline_start + e_rel / clipe.speed
                if tl_e > tl_s:
                    intervalos_silencio_tl.append((tl_s, tl_e))

    if not fontes and (fontes_sem_midia or fontes_erro_midia):
        if fontes_erro_midia and not fontes_sem_midia:
            raise HTTPException(
                status_code=400,
                detail=(
                    "Falha ao analisar audio dos clipes de voz para ducking: "
                    + "; ".join(fontes_erro_midia)
                ),
            )
        ids_txt = ", ".join(str(v) for v in fontes_sem_midia)
        extra_err = f"; erros de leitura: {'; '.join(fontes_erro_midia)}" if fontes_erro_midia else ""
        raise HTTPException(
            status_code=404,
            detail=(
                f"Nenhum clipe de voz com transcricao ou midia acessivel "
                f"(videos indisponiveis: {ids_txt}{extra_err})."
            ),
        )

    intervalos_tl: List[Tuple[float, float]] = []
    if palavras_tl:
        intervalos_tl.extend(
            agrupar_intervalos_fala(
                palavras_tl,
                merge_gap_s=payload.merge_gap_s,
                min_fala_s=payload.min_fala_s,
                min_conf=payload.min_conf,
            )
        )
    if intervalos_silencio_tl:
        intervalos_tl.extend(intervalos_silencio_tl)

    res = calcular_ducking(
        intervalos_tl,
        alvo_inicio_s=float(payload.alvo_inicio_s or 0.0),
        alvo_duracao_s=float(payload.alvo_duracao_s or 0.0),
        duck_db=payload.duck_db,
        ataque_s=payload.ataque_s,
        soltura_s=payload.soltura_s,
        merge_gap_s=payload.merge_gap_s,
        min_fala_s=payload.min_fala_s,
        max_pontos=payload.max_pontos,
    )

    aviso = "DUCKING_SEM_TRANSCRICAO" if aproximado else None
    keyframes_meta = {
        "origem": "ducking",
        "fontes": fontes,
        "params": {
            "duck_db": payload.duck_db,
            "ataque_s": payload.ataque_s,
            "soltura_s": payload.soltura_s,
            "merge_gap_s": payload.merge_gap_s,
            "min_fala_s": payload.min_fala_s,
            "min_conf": payload.min_conf,
        },
        "assinatura": res["assinatura"],
        "aproximado": aproximado,
    }
    return {
        "ok": True,
        "points": res["points"],
        "keyframes_meta": keyframes_meta,
        "fala_count": res["fala_count"],
        "aproximado": aproximado,
        "aviso": aviso,
    }


@router.post("/api/audio/nivelador", dependencies=[Depends(require_local_auth)])
def gerar_nivelador(
    payload: NiveladorRequest,
    conn: sqlite3.Connection = Depends(get_db_conn),
):
    """Gera faixa editavel volume_nivelador por RMS em janelas (nao e LUFS)."""
    modo_norm = (payload.modo or "baixar").strip().lower()
    if modo_norm == "subir":
        raise HTTPException(
            status_code=400,
            detail=(
                "O modo 'subir' (ganho acima de 0 dB) não é suportado pelas faixas de "
                "automação na v1 (teto atual 0 dB / 1,0). Use modo='baixar' ou aplique "
                "reforço no controle de volume do clipe."
            ),
        )
    if modo_norm != "baixar":
        raise HTTPException(
            status_code=400,
            detail=f"Modo invalido '{payload.modo}'. Use 'baixar'.",
        )

    video = MediaRepository.get_video(conn, payload.video_id)
    if not video:
        raise HTTPException(status_code=404, detail="Vídeo não encontrado.")

    in_s = float(payload.in_s)
    out_s: Optional[float] = float(payload.out_s) if payload.out_s is not None else None
    if out_s is None and video.get("duration"):
        out_s = float(video["duration"])
    if out_s is not None and out_s <= in_s:
        raise HTTPException(status_code=400, detail="O parâmetro 'out' deve ser maior que 'in'.")

    src_path = _resolver_caminho_midia(video, payload.video_id)
    if src_path is None:
        raise HTTPException(
            status_code=404,
            detail=(
                f"Nem o original ({video.get('filepath')}) nem o proxy "
                f"(proxy_vid_{payload.video_id}.mp4) estao acessiveis."
            ),
        )

    try:
        amostras = decodificar_mono_f32(src_path, in_s=in_s, out_s=out_s, taxa=16000)
    except (FileNotFoundError, ValueError, RuntimeError, subprocess.TimeoutExpired) as err:
        raise HTTPException(status_code=400, detail=str(err))

    res = calcular_nivelador(
        amostras,
        taxa=16000,
        forca=payload.forca,
        modo=modo_norm,
        max_pontos=payload.max_pontos,
        speed=payload.speed,
        reverse=payload.reverse,
    )

    keyframes_meta = {
        "origem": "nivelador",
        "video_id": payload.video_id,
        "params": {
            "in_s": in_s,
            "out_s": out_s,
            "forca": payload.forca,
            "modo": modo_norm,
            "speed": float(payload.speed),
            "reverse": bool(payload.reverse),
        },
        "stats": res["stats"],
        "nao_e_lufs": True,
    }
    return {
        "ok": True,
        "points": res["points"],
        "keyframes_meta": keyframes_meta,
        "stats": res["stats"],
        "aviso": "NIVELADOR_NAO_E_LUFS",
    }
