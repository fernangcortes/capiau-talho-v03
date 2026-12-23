"""Rotas do painel Importar timeline (conferência antes de gravar).

- POST /api/timeline/importacao/analisar   -> o que o arquivo traz; NÃO grava nada
- POST /api/timeline/importacao/confirmar  -> grava com as escolhas da conferência
- POST /api/timeline/{id}/religar          -> liga os clipes offline à mídia que chegou

O arquivo é reenviado no confirmar: o servidor não guarda estado entre os passos.
`POST /api/timeline/import` (narrative.py) continua para importar de uma vez só.
"""
import json
import os
import sqlite3
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool

from src.api.dependencies import get_db_conn
from src.api.security import (
    get_max_timeline_upload_bytes,
    require_local_auth,
    stream_upload_to_file,
    validate_upload_filename,
)
from src.db.connection import get_db
from src.export.legendas_import import EXTENSOES as EXTENSOES_LEGENDA
from src.export.otio_import import (
    SUPPORTED_EXTENSIONS,
    analisar_timeline_file,
    import_timeline_file,
    religar_offline,
)

router = APIRouter(tags=["Importação de timeline"])
_MAX_LEGENDAS = 20


@asynccontextmanager
async def _arquivo_temporario(file: UploadFile, legendas: Optional[List[UploadFile]] = None):
    """Grava o upload num temporário, entrega (caminho, nome original) e apaga no fim.

    As legendas (.ass/.srt) ficam ao lado, como o Kdenlive faz: "<temporário>.enviada.<nome>".
    """
    nome = validate_upload_filename(file.filename, allowed_exts=set(SUPPORTED_EXTENSIONS))
    fd, bruto = tempfile.mkstemp(prefix="capiau_import_", suffix=Path(nome).suffix.lower())
    os.close(fd)
    caminho = Path(bruto)
    gravados = [caminho]
    try:
        await stream_upload_to_file(
            file, caminho, max_bytes=get_max_timeline_upload_bytes(), label="arquivo de timeline")
        for legenda in (legendas or [])[:_MAX_LEGENDAS]:
            nome_legenda = validate_upload_filename(legenda.filename, allowed_exts=set(EXTENSOES_LEGENDA))
            gravados.append(caminho.with_name(f"{caminho.name}.enviada.{nome_legenda}"))
            await stream_upload_to_file(
                legenda, gravados[-1], max_bytes=get_max_timeline_upload_bytes(), label="arquivo de legenda")
        yield caminho, nome
    finally:
        for gravado in gravados:
            gravado.unlink(missing_ok=True)


def _executar(project_id: int, funcao, *args, **kwargs) -> Dict[str, Any]:
    """Roda no threadpool: o worker de .xml/.edl leva segundos e travaria o servidor."""
    try:
        with get_db() as conn:
            if not conn.execute("SELECT 1 FROM project WHERE id = ?", (project_id,)).fetchone():
                raise HTTPException(status_code=404, detail="Projeto não encontrado.")
            resultado = funcao(conn, project_id, *args, **kwargs)
            conn.commit()
            return resultado
    except (ValueError, RuntimeError) as e:
        # Arquivo inválido ou conversor indisponível: o texto já é legível.
        raise HTTPException(status_code=400, detail=str(e))


def _fps_valido(fps: Optional[float]) -> Optional[float]:
    if fps is not None and not 1 <= fps <= 240:
        raise HTTPException(status_code=422, detail="Frame rate do EDL fora da faixa (1 a 240).")
    return fps


def _ler_escolhas(escolhas: Optional[str]) -> Dict[str, Any]:
    """JSON {chave da mídia: {"tipo", "id"} | null} montado na tela de conferência."""
    try:
        mapa = json.loads(escolhas) if escolhas else {}
    except ValueError:
        mapa = None
    if not isinstance(mapa, dict):
        raise HTTPException(status_code=422, detail="Campo escolhas inválido.")
    return mapa


@router.post("/api/timeline/importacao/analisar", dependencies=[Depends(require_local_auth)])
async def analisar_importacao(
    project_id: int = Form(...),
    escolhas: Optional[str] = Form(None),
    edl_fps: Optional[float] = Form(None),
    file: UploadFile = File(...),
    legendas: List[UploadFile] = File(default=[]),
):
    """Mostra pistas, mídias encontradas e perdas de um .otio/.xml/.edl/.fcpxml/.kdenlive, sem gravar nada."""
    fps, mapa = _fps_valido(edl_fps), _ler_escolhas(escolhas)
    async with _arquivo_temporario(file, legendas) as (caminho, nome):
        return await run_in_threadpool(
            _executar, project_id, analisar_timeline_file, caminho,
            source_filename=nome, edl_fps=fps, escolhas=mapa)


@router.post("/api/timeline/importacao/confirmar", dependencies=[Depends(require_local_auth)])
async def confirmar_importacao(
    project_id: int = Form(...),
    name: Optional[str] = Form(None),
    escolhas: Optional[str] = Form(None),
    edl_fps: Optional[float] = Form(None),
    file: UploadFile = File(...),
    legendas: List[UploadFile] = File(default=[]),
):
    """Grava a timeline. Clipe sem mídia entra como offline, na posição original."""
    fps, mapa = _fps_valido(edl_fps), _ler_escolhas(escolhas)
    async with _arquivo_temporario(file, legendas) as (caminho, nome):
        return await run_in_threadpool(
            _executar, project_id, import_timeline_file, caminho, name_override=name,
            source_filename=nome, manter_offline=True, escolhas=mapa, edl_fps=fps)


@router.post("/api/timeline/{timeline_id}/religar", dependencies=[Depends(require_local_auth)])
def religar_timeline(timeline_id: int, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Procura no projeto a mídia dos clipes offline desta timeline e religa o que achar."""
    try:
        resultado = religar_offline(conn, timeline_id)
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))
    conn.commit()
    return resultado
