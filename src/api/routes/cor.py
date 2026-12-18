"""Rotas da cor tecnica (Frente G2, Estagio 4A).

- GET  /api/cor/capacidades                -> filtros de cor do ffmpeg instalado (G2a)
- GET  /api/video/{id}/cor                 -> perfil, transformacao desejada e estado do proxy
- PUT  /api/video/{id}/cor/transformacao   -> automatico | nenhum | hdr_sdr (com tonemap)
- POST /api/video/{id}/proxy/regenerar     -> regenera SO o proxy desta midia (fila)

Regras: nada e aplicado em lote; trocar a transformacao NAO regenera sozinho
(o estado vira 'desatualizado'/'cru' e o render ja sabe lidar); o botao chama
a regeneracao, uma midia por vez.
"""
import json
import sqlite3
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from src.api.dependencies import get_db_conn
from src.api.security import require_local_auth
from src.color import transformacao
from src.db.repositories.media import MediaRepository
from src.media import capacidades

router = APIRouter(tags=["Cor"])

MODOS = ("auto", "nenhum", "hdr_sdr")


class TransformacaoPayload(BaseModel):
    modo: str = Field(..., description="auto | nenhum | hdr_sdr")
    tonemap: Optional[str] = Field(None, description="mobius (padrao) | hable | reinhard | clip")


def _estado_video(linha: dict) -> dict:
    info = transformacao.estado_proxy(linha)
    pedido = linha.get("input_transform")
    try:
        pedido_json = json.loads(pedido) if pedido else None
    except ValueError:
        pedido_json = {"tipo": "invalido"}
    modo = "auto" if pedido_json is None else str(pedido_json.get("tipo") or "invalido")
    exigidos = transformacao.filtros_necessarios(info["spec"])
    return {
        "video_id": linha.get("id"),
        "perfil": linha.get("color_profile"),
        "perfil_origem": linha.get("color_profile_origem"),
        "transfer": linha.get("color_transfer"),
        "hdr": transformacao.transfer_hdr(linha),
        "modo": modo,
        "pedido": pedido_json,
        "spec": info["spec"],
        "estado_proxy": info["estado"],
        "hash_desejado": info["hash_desejado"],
        "hash_assado": info["hash_assado"],
        "aviso": info["aviso"],
        "filtros_faltando": capacidades.faltantes(*exigidos) if exigidos else [],
    }


def _video_ou_404(conn: sqlite3.Connection, video_id: int) -> dict:
    linha = MediaRepository.get_video(conn, video_id)
    if not linha:
        raise HTTPException(status_code=404, detail="Vídeo não encontrado.")
    return linha


@router.get("/api/cor/capacidades")
def get_capacidades():
    """Lista os filtros e bibliotecas de cor disponíveis no FFmpeg instalado."""
    return capacidades.resumo_cor()


@router.get("/api/video/{video_id}/cor")
def get_cor_video(video_id: int, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Retorna o perfil de cor, a transformação técnica desejada e o estado do proxy do vídeo."""
    return _estado_video(_video_ou_404(conn, video_id))


@router.put("/api/video/{video_id}/cor/transformacao", dependencies=[Depends(require_local_auth)])
def put_transformacao(video_id: int, payload: TransformacaoPayload,
                      conn: sqlite3.Connection = Depends(get_db_conn)):
    """Define a transformação técnica de entrada do vídeo (auto, nenhum ou hdr_sdr)."""
    _video_ou_404(conn, video_id)
    modo = (payload.modo or "").strip().lower()
    if modo not in MODOS:
        raise HTTPException(status_code=422, detail=f"modo deve ser um de {', '.join(MODOS)}.")
    if modo == "auto":
        valor = None
    elif modo == "nenhum":
        valor = json.dumps({"tipo": transformacao.TIPO_NENHUM})
    else:
        tm = (payload.tonemap or transformacao.TONEMAP_PADRAO).lower()
        if tm not in transformacao.TONEMAPS:
            raise HTTPException(status_code=422,
                                detail=f"tonemap deve ser um de {', '.join(transformacao.TONEMAPS)}.")
        valor = json.dumps({"tipo": transformacao.TIPO_HDR_SDR, "tonemap": tm})
    MediaRepository.set_input_transform(conn, video_id, valor)
    conn.commit()
    return _estado_video(_video_ou_404(conn, video_id))


@router.post("/api/video/{video_id}/proxy/regenerar", dependencies=[Depends(require_local_auth)])
def post_regenerar_proxy(video_id: int, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Agenda a regeneração do proxy de apenas uma mídia com a transformação de cor atual."""
    from src.core.tasks import TASK_MANAGER
    from src.services.ingest import IngestService

    linha = _video_ou_404(conn, video_id)
    if not Path(linha.get("filepath") or "").is_file():
        raise HTTPException(status_code=409,
                            detail="Original indisponível (HD desconectado?); o proxy não pode ser refeito agora.")
    estado = _estado_video(linha)
    if estado["filtros_faltando"]:
        raise HTTPException(status_code=409, detail=capacidades.mensagem_ausente(
            estado["filtros_faltando"], "converter HDR em SDR"))
    chave = f"proxy-cor-{video_id}"
    atual = TASK_MANAGER.get_progress().get(chave)
    if atual and atual.get("status") == "running":
        raise HTTPException(status_code=409, detail="O proxy desta mídia já está sendo refeito.")
    TASK_MANAGER.executor.submit(IngestService.regenerar_proxy_cor_task, video_id)
    return {"ok": True, "tarefa": chave, "estado": estado}
