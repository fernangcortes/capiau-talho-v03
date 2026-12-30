"""Rotas REST para Vocabulário de Nomes, Correções de Transcrição e Regras de Estilo (Bloco 4G)."""
from __future__ import annotations

import dataclasses
import json
import logging
import sqlite3
from typing import Any, Dict, List, Literal, Optional, Sequence

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from src.api.dependencies import get_db_conn
from src.api.security import require_local_auth
from src.db.repositories.narrative import NarrativeRepository
from src.db.repositories.settings import SettingsRepository
from src.nlp import vocabulario
from src.search.semantic import SemanticSearch
from src.services.settings_service import SettingsService

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/vocabulario", tags=["Vocabulario"])

KEY_ESTILO_DESATIVADAS = "legendas.regras_estilo_desativadas"
KEY_ESTILO_ATIVADAS = "legendas.regras_estilo_ativadas"
KEY_ESTILO_EXTRAS = "legendas.regras_estilo_extras"


class DecidirNomePayload(BaseModel):
    project_id: int = Field(..., ge=1)
    video_id: int = Field(..., ge=1)
    start_time: float = Field(..., ge=0.0)
    end_time: float = Field(..., ge=0.0)
    antes: str = Field(..., min_length=1)
    depois: str = Field(..., min_length=1)
    acao: Literal["trocar_aqui", "trocar_todas", "manter", "nao_e_nome"]
    correcao_id: Optional[int] = Field(None, ge=1)


class ConfirmarRegraPayload(BaseModel):
    project_id: int = Field(..., ge=1)
    antes: str = Field(..., min_length=1)
    depois: str = Field(..., min_length=1)


class RegrasEstiloUpdatePayload(BaseModel):
    project_id: Optional[int] = Field(None, ge=1)
    desativadas: Optional[List[str]] = None
    ativadas: Optional[List[str]] = None
    customizadas: Optional[List[Dict[str, Any]]] = None
    extras: Optional[List[Dict[str, Any]]] = None


def _reindexar_videos_qdrant(conn: sqlite3.Connection, video_ids: Sequence[int]) -> None:
    """Reindexa falas de vídeos afetados no Qdrant sem jamais gerar erro 500 se Qdrant falhar."""
    for vid in video_ids:
        try:
            row = conn.execute("SELECT project_id, video_type FROM video WHERE id = ?", (int(vid),)).fetchone()
            if not row:
                continue
            project_id = int(row[0])
            video_type = row[1] or "interview"
            dialogos = NarrativeRepository.get_transcript_dialogues(conn, int(vid))
            SemanticSearch.get_instance().index_transcript_chunks(project_id, int(vid), dialogos, video_type)
        except Exception as exc:
            logger.warning("[Vocabulário] Falha ao reindexar vídeo %s no Qdrant (seguindo sem erro 500): %s", vid, exc)


def _ler_setting_lista(conn: sqlite3.Connection, key: str, project_id: Optional[int]) -> List[Any]:
    """Lê configuração lista com precedência project -> global -> SettingsService -> []."""
    if project_id is not None:
        row = conn.execute(
            "SELECT value_json FROM project_setting WHERE project_id = ? AND key = ?",
            (int(project_id), key),
        ).fetchone()
        if row is not None and row[0] is not None:
            try:
                val = json.loads(row[0])
                return val if isinstance(val, list) else []
            except ValueError:
                return []
    row_g = conn.execute("SELECT value_json FROM app_setting WHERE key = ?", (key,)).fetchone()
    if row_g is not None and row_g[0] is not None:
        try:
            val = json.loads(row_g[0])
            return val if isinstance(val, list) else []
        except ValueError:
            return []
    try:
        val = SettingsService.get_settings(project_id).get(key)
        return list(val) if isinstance(val, list) else []
    except Exception:
        return []


class _EstiloSettingsAdapter:
    """Adaptador leve de `SettingsService` que resolve chaves de estilo mesmo antes do registry."""

    def __init__(self, conn: sqlite3.Connection, project_id: Optional[int]):
        self._conn = conn
        self._project_id = project_id
        try:
            self._resolved = SettingsService.get_settings(project_id)
        except Exception:
            self._resolved = None

    def get(self, key: str, default: Any = None) -> Any:
        if key in (KEY_ESTILO_DESATIVADAS, KEY_ESTILO_ATIVADAS, KEY_ESTILO_EXTRAS):
            return _ler_setting_lista(self._conn, key, self._project_id)
        if self._resolved is not None:
            try:
                return self._resolved.get(key)
            except KeyError:
                return default
        return default


def _serializar_regra(item: Any) -> Any:
    if dataclasses.is_dataclass(item) and not isinstance(item, type):
        return dataclasses.asdict(item)
    if isinstance(item, dict):
        return dict(item)
    if hasattr(item, "model_dump"):
        return item.model_dump()
    if hasattr(item, "__dict__"):
        return dict(item.__dict__)
    return item


@router.get("/project/{project_id}")
def get_vocabulario_projeto(project_id: int, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Retorna vocabulário consolidado do projeto (termos, fontes e nunca_trocar)."""
    return vocabulario.vocabulario_do_projeto(conn, project_id)


@router.get("/video/{video_id}/correcoes")
def get_correcoes_video(video_id: int, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Lista correções aplicadas, sugeridas e desfeitas de um vídeo."""
    row = conn.execute("SELECT project_id FROM video WHERE id = ?", (video_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Vídeo não encontrado.")
    project_id = int(row[0])
    return vocabulario.detectar_nomes_suspeitos_video(conn, project_id, video_id)


@router.post("/correcoes/{correcao_id}/desfazer", dependencies=[Depends(require_local_auth)])
def post_desfazer_correcao(correcao_id: int, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Restaura transcript.word original, marca status='desfeita', sincroniza falas e reindexa no Qdrant."""
    try:
        res = vocabulario.desfazer_correcao(conn, correcao_id)
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "não encontrada" in msg else 400
        raise HTTPException(status_code=code, detail=msg)
    conn.commit()
    _reindexar_videos_qdrant(conn, [res["video_id"]])
    return {"status": "ok", **res}


@router.post("/decidir", dependencies=[Depends(require_local_auth)])
def post_decidir_nome(payload: DecidirNomePayload, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Aplica decisão editorial humana sobre um nome suspeito na transcrição."""
    try:
        res = vocabulario.decidir_nome_suspeito(
            conn,
            project_id=payload.project_id,
            video_id=payload.video_id,
            start_time=payload.start_time,
            end_time=payload.end_time,
            antes=payload.antes,
            depois=payload.depois,
            acao=payload.acao,
            correcao_id=payload.correcao_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    conn.commit()
    if res.get("video_ids_afetados"):
        _reindexar_videos_qdrant(conn, res["video_ids_afetados"])
    return res


@router.post("/regras/confirmar", dependencies=[Depends(require_local_auth)])
def post_confirmar_regra(payload: ConfirmarRegraPayload, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Promove um par (antes -> depois) para regra permanente em entity.aliases (fala=true)."""
    try:
        res = vocabulario.confirmar_regra_vocabulario(conn, payload.project_id, payload.antes, payload.depois)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    conn.commit()
    return res


@router.get("/regras-estilo")
def get_regras_estilo(
    project_id: Optional[int] = Query(None, ge=1),
    conn: sqlite3.Connection = Depends(get_db_conn),
):
    """Lista regras de estilo padrão + customizadas e overrides (desativadas/ativadas) do projeto."""
    desativadas = [str(x) for x in _ler_setting_lista(conn, KEY_ESTILO_DESATIVADAS, project_id)]
    ativadas = [str(x) for x in _ler_setting_lista(conn, KEY_ESTILO_ATIVADAS, project_id)]
    customizadas = [x for x in _ler_setting_lista(conn, KEY_ESTILO_EXTRAS, project_id) if isinstance(x, dict)]

    regras: List[Any] = []
    try:
        from src.legendas.estilo import carregar_regras_estilo, carregar_regras_padrao

        adapter = _EstiloSettingsAdapter(conn, project_id)
        try:
            resolvidas = carregar_regras_estilo(project_id=project_id, settings=adapter)
        except TypeError:
            resolvidas = carregar_regras_estilo(project_id, adapter)

        if resolvidas:
            regras = [_serializar_regra(r) for r in resolvidas]
        else:
            regras = [_serializar_regra(r) for r in (carregar_regras_padrao() or [])]
    except ImportError:
        logger.warning("[Vocabulário] Módulo src.legendas.estilo indisponível; retornando apenas overrides salvos.")

    return {
        "regras": regras,
        "customizadas": customizadas,
        "desativadas": desativadas,
        "ativadas": ativadas,
    }


@router.put("/regras-estilo", dependencies=[Depends(require_local_auth)])
def put_regras_estilo(payload: RegrasEstiloUpdatePayload, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Salva overrides de regras de estilo no escopo do projeto (ou global se project_id omitido)."""
    pid = payload.project_id
    extras_val = payload.customizadas if payload.customizadas is not None else payload.extras

    def _salvar(key: str, value: Any) -> None:
        if pid is not None:
            SettingsRepository.upsert_project(conn, pid, key, value)
        else:
            SettingsRepository.upsert_global(conn, key, value)

    if payload.desativadas is not None:
        _salvar(KEY_ESTILO_DESATIVADAS, [str(x).strip() for x in payload.desativadas if str(x).strip()])
    if payload.ativadas is not None:
        _salvar(KEY_ESTILO_ATIVADAS, [str(x).strip() for x in payload.ativadas if str(x).strip()])
    if extras_val is not None:
        _salvar(KEY_ESTILO_EXTRAS, extras_val)

    conn.commit()
    SettingsService.invalidate(pid)

    return {
        "status": "ok",
        "project_id": pid,
        "desativadas": [str(x) for x in _ler_setting_lista(conn, KEY_ESTILO_DESATIVADAS, pid)],
        "ativadas": [str(x) for x in _ler_setting_lista(conn, KEY_ESTILO_ATIVADAS, pid)],
        "customizadas": [x for x in _ler_setting_lista(conn, KEY_ESTILO_EXTRAS, pid) if isinstance(x, dict)],
    }
