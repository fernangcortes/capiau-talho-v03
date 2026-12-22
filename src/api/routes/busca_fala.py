"""Rota da busca por palavras exatas na fala (ver src/search/fala_exata.py)."""
import sqlite3
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Query

from src.api.dependencies import get_db_conn
from src.search.fala_exata import LIMITE_PADRAO, buscar_fala_exata

router = APIRouter()


@router.get("/api/search/exata")
def search_exact_speech(
    query: str = Query(..., min_length=1, max_length=500),
    project_id: int = Query(1),
    media_type: Optional[Literal["", "interview", "broll", "photo"]] = None,
    limit: int = Query(LIMITE_PADRAO, ge=1, le=5000),
    conn: sqlite3.Connection = Depends(get_db_conn),
):
    """Todos os trechos em que as palavras foram ditas, com total de trechos e de vídeos."""
    return {"query": query, **buscar_fala_exata(conn, project_id, query, media_type or None, limit)}
