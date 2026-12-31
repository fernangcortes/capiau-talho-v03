"""Roteador FastAPI para gerenciamento de Timelines, Transcrições, Temas e Chat RAG."""
import importlib
import json
import os
import subprocess
import sys
import re
import shutil
import sqlite3
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Optional, List, Tuple
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, BackgroundTasks, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from src.api.dependencies import get_db_conn
from src.api.security import (
    get_max_timeline_upload_bytes,
    require_local_auth,
    stream_upload_to_file,
    validate_upload_filename,
)
from src.config import CONFIG
from src.core.exceptions import ThemeNamingError
from src.api.schemas import (
    TimelineCreate,
    TimelineUpdate,
    TimelineDuplicatePayload,
    TimelineTabsStatePayload,
    TimelineAISuggestPayload,
    SplitTranscriptPayload,
    ChatPayload,
    SearchCategorizePayload,
    RenameSpeakerPayload,
    EditDialoguePayload,
    RealignTranscriptPayload,
    AddThemeSegmentPayload,
    RenderPedidoPayload,
    pedido_render_do_payload
)
from src.core.tasks import TASK_MANAGER
from src.export.video_render import modelo as modelo_render
from src.db.repositories.projects import ProjectRepository
from src.db.repositories.narrative import NarrativeRepository
from src.db.repositories import theme_links
from src.services import marca_desatualizada
from src.db.repositories.media import MediaRepository
from src.db.connection import get_db
from src.export.audio_stems import TIPOS_EFEITO_TIPO_A, relatorio_efeitos
from src.services.pipeline import PipelineService
from src.services.rag import RAGService
from src.services.timeline_ai import TimelineAIService
from src.search.semantic import SemanticSearch
from src.export.otio_export import export_timeline_file
from src.export.otio_import import SUPPORTED_EXTENSIONS, import_timeline_file

router = APIRouter(tags=["Narratives & Search"])

@router.get("/api/video/{video_id}/transcript")
def get_transcript(video_id: int, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Retorna a transcrição interativa agrupada por blocos de diálogos e palavras individuais."""
    dialogues = NarrativeRepository.get_transcript_dialogues(conn, video_id)
    words = NarrativeRepository.get_transcript_words(conn, video_id)
    return {"video_id": video_id, "dialogues": dialogues, "words": words}


class LegendasFontePayload(BaseModel):
    video_ids: List[int] = Field(..., max_length=100)
    filtrar_alucinacao: bool = True
    auditar_voz: bool = True
    silencio_db: float = Field(-35.0, ge=-80.0, le=0.0)
    silencio_min_s: float = Field(0.6, ge=0.1, le=10.0)
    ranges_by_video: Optional[Dict[str, List[List[float]]]] = None
    refinar_tempos: bool = True


@router.post("/api/legendas/fonte", dependencies=[Depends(require_local_auth)])
def post_legendas_fonte(payload: LegendasFontePayload, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Retorna palavras, sobreposições (4C), suspeitas de alucinação e auditoria de voz (Estágio 4B)."""
    from src.services.legendas_fonte import carregar_fontes_legendas

    return carregar_fontes_legendas(
        conn,
        payload.video_ids,
        filtrar_alucinacao=payload.filtrar_alucinacao,
        auditar_voz=payload.auditar_voz,
        silencio_db=payload.silencio_db,
        silencio_min_s=payload.silencio_min_s,
        ranges_by_video=payload.ranges_by_video,
        refinar_tempos=payload.refinar_tempos,
    )

@router.get("/api/video/{video_id}/vision")
def get_video_vision(video_id: int, project_id: int = Query(1), conn: sqlite3.Connection = Depends(get_db_conn)):
    """Retorna descrições de frames de B-roll enriquecidas com rostos/objetos do banco de dados (tolerância 5.0s)."""
    try:
        search_engine = SemanticSearch.get_instance()
        frames = search_engine.get_video_vision_frames(project_id, video_id)
        if not frames:
            return {"video_id": video_id, "frames": []}
            
        # Buscar todas as faces/objetos rotulados neste vídeo de uma só vez
        cursor = conn.cursor()
        cursor.execute("""
            SELECT DISTINCT name, timestamp, crop_path FROM face 
            WHERE video_id = ? AND name IS NOT NULL AND name != '' AND name != 'Não Relevante' AND name != 'Não é Rosto'
        """, (video_id,))
        faces = cursor.fetchall()
        
        # Associar cada face/objeto ao frame de B-Roll mais próximo (limite de 5.0 segundos)
        frame_names = {i: [] for i in range(len(frames))}
        frame_replacements = {i: {} for i in range(len(frames))}
        for face in faces:
            face_name = face[0]
            face_ts = face[1]
            face_crop = face[2]
            
            # Encontrar o frame mais próximo
            best_idx = -1
            min_diff = 5.0  # Limite máximo de 5 segundos de tolerância
            for idx, frame in enumerate(frames):
                diff = abs(frame["timestamp"] - face_ts)
                if diff < min_diff:
                    min_diff = diff
                    best_idx = idx
            
            if best_idx != -1:
                if face_crop and face_crop.startswith("text:"):
                    target_text = face_crop[5:]
                    frame_replacements[best_idx][target_text] = face_name
                else:
                    if face_name not in frame_names[best_idx]:
                        frame_names[best_idx].append(face_name)
                    
        # Enriquecer as descrições dos frames
        from src.services.rag import enrich_description
        for idx in range(len(frames)):
            names = frame_names[idx]
            replacements = frame_replacements[idx]
            if names or replacements:
                frames[idx]["description"] = enrich_description(
                    frames[idx]["description"], 
                    names, 
                    text_replacements=replacements
                )
                
        return {"video_id": video_id, "frames": frames}
    except Exception as e:
        print(f"[NarrativeAPI] Erro ao buscar vision frames: {e}")
        return {"video_id": video_id, "frames": []}


@router.post("/api/project/cluster-themes")
def trigger_clustering(background_tasks: BackgroundTasks, project_id: int = Query(1)):
    """Dispara processamento de clustering de temas em background."""
    from src.core.tasks import TASK_MANAGER
    # O motivo vai no título do cartão. Precisa de chave própria: nas chaves "cluster-" a tela
    # usa um título fixo, e um cartão já desenhado não troca de título.
    chave_falha = f"temas-falha-{project_id}"
    TASK_MANAGER.remove_progress(chave_falha)
    TASK_MANAGER.register_clustering(project_id)
    
    def run_clustering():
        try:
            PipelineService.run_project_theme_clustering(project_id)
        except ThemeNamingError as e:
            TASK_MANAGER.update_progress(
                chave_falha, 0.0, "failed", task_type="clustering",
                label=f"Temas não recalculados: {e}",
                log_message=f"[ERROR] {e} Os temas atuais foram mantidos.")
        finally:
            TASK_MANAGER.unregister_clustering(project_id)
            
    background_tasks.add_task(run_clustering)
    return {"status": "success", "message": f"Processamento de temas iniciado para projeto {project_id}."}

@router.get("/api/project/cluster-themes/preview")
def preview_clustering(project_id: int = Query(1), conn: sqlite3.Connection = Depends(get_db_conn)):
    """O que um novo agrupamento de temas refaz e o que deixa em paz (a tela confirma com isso).

    `automaticos` são refeitos; `manuais` e `exclusoes` (trechos que a pessoa tirou de um tema)
    ficam; `temas_fixados` mantêm nome, descrição e centroide. Vínculos de antes do registro de
    origem (schema v3) não se distinguem e contam como automáticos.
    """
    return theme_links.contar_vinculos(conn, project_id)


class ThemeUpdatePayload(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    pinned: Optional[bool] = None


class ThemeMergePayload(BaseModel):
    into_theme_id: int


@router.patch("/api/theme/{theme_id}", dependencies=[Depends(require_local_auth)])
def update_theme(theme_id: int, payload: ThemeUpdatePayload, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Renomeia, descreve e/ou fixa um tema. Nome repetido no projeto devolve 409 com texto claro."""
    try:
        tema = theme_links.atualizar_tema(conn, theme_id, payload.title, payload.description, payload.pinned)
        conn.commit()
    except theme_links.TemaNaoEncontrado as e:
        raise HTTPException(status_code=404, detail=str(e))
    except theme_links.TemaNomeInvalido as e:
        raise HTTPException(status_code=400, detail=str(e))
    except theme_links.TemaNomeRepetido as e:
        conn.rollback()
        raise HTTPException(status_code=409, detail=str(e))
    return {"status": "success", "theme": tema}


@router.post("/api/theme/{theme_id}/merge", dependencies=[Depends(require_local_auth)])
def merge_theme(theme_id: int, payload: ThemeMergePayload, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Junta o tema `theme_id` em `into_theme_id`: o destino mantém nome e descrição, e os trechos
    (manuais e automáticos), as exclusões, as transcrições e as relações do que some passam para ele."""
    row = conn.execute("SELECT project_id FROM theme WHERE id = ?", (theme_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail=f"Tema {theme_id} não encontrado.")
    if payload.into_theme_id == theme_id:
        raise HTTPException(status_code=400, detail="Escolha outro tema para juntar: não dá para juntar um tema com ele mesmo.")
    try:
        resultado = theme_links.juntar_temas(conn, row["project_id"], theme_id, payload.into_theme_id)
        conn.commit()
    except theme_links.TemaNaoEncontrado as e:
        conn.rollback()
        raise HTTPException(status_code=404, detail=str(e))
    return {"status": "success", **resultado}


@router.get("/api/themes")
def get_project_themes(project_id: int = Query(1), conn: sqlite3.Connection = Depends(get_db_conn)):
    """Retorna os temas catalogados com contagem de segmentos (trechos com timecode)."""
    themes = NarrativeRepository.get_themes(conn, project_id)
    cursor = conn.cursor()
    for t in themes:
        cursor.execute("SELECT COUNT(*) as cnt FROM theme_segment WHERE theme_id = ?", (t["id"],))
        row = cursor.fetchone()
        t["segments_count"] = row["cnt"] if row else 0
    return {"themes": themes}

@router.get("/api/theme/{theme_id}/segments")
def get_theme_segments(theme_id: int, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Retorna os trechos exatos (mídia + intervalo de tempo) vinculados a um tema."""
    cursor = conn.cursor()
    cursor.execute("""
        SELECT s.id, s.video_id, s.photo_id, s.start_time, s.end_time, s.speaker_id,
               s.text_excerpt, s.relevance, s.origem,
               v.filename as video_filename, v.video_type,
               p.filename as photo_filename
        FROM theme_segment s
        LEFT JOIN video v ON s.video_id = v.id
        LEFT JOIN photo p ON s.photo_id = p.id
        WHERE s.theme_id = ?
        ORDER BY s.relevance DESC, s.video_id, s.start_time
    """, (theme_id,))
    segments = [dict(r) for r in cursor.fetchall()]
    return {"theme_id": theme_id, "segments": segments}

@router.get("/api/search")
def search_media(
    query: str = Query(..., min_length=1),
    project_id: int = Query(1),
    media_type: Optional[str] = None,
    limit: int = Query(30),
    offset: int = Query(0)
):
    """Busca híbrida inteligente cruzando metadados relacionais e Qdrant vetorial."""
    data = RAGService.search_hybrid(project_id, query, media_type=media_type, limit=limit, offset=offset, return_meta=True)
    return {
        "query": query,
        "results": data.get("results", []),
        "index_status": data.get("index_status", "ok"),
        "warning": data.get("warning")
    }

@router.get("/api/search/visual")
def search_visual(
    query: str = Query(..., min_length=1, alias="q"),
    project_id: int = Query(1),
    limit: int = Query(20),
    shot_scale: Optional[str] = Query(None, description="Faceta E2.D3: detalhe|close|plano_medio|plano_americano|plano_geral|aereo"),
    category: Optional[str] = Query(None, description="Faceta E2.D3: categoria da triagem (obra, processo...)"),
    camera_motion: Optional[str] = Query(None, description="Faceta E2.D3: static|handheld|walk|chaotic"),
    palette_temp: Optional[str] = Query(None, description="Faceta E2.D2: quente|neutro|frio"),
):
    """Busca visual pura por CLIP local (texto → imagem, sem custo de API), com facetas."""
    from src.search.image_semantic import ImageSearch, QdrantUnavailableError
    index_status = "ok"
    warning = None
    results = []
    try:
        results = ImageSearch.get_instance().search_text(
            project_id, query, limit=limit,
            shot_scale=shot_scale, category=category, camera_motion=camera_motion,
            palette_temp=palette_temp,
        )
        for r in results:
            r["explanation"] = f"Correspondência visual (CLIP) de {r['score']*100:.0f}% com os termos da busca."
    except QdrantUnavailableError as qe:
        index_status = "unavailable"
        warning = f"Índice de busca indisponível — {qe}"
    except Exception as e:
        index_status = "error"
        warning = f"Erro inesperado na busca visual: {e}"
        print(f"[SearchVisual] Erro inesperado ({type(e).__name__}): {e}")

    return {
        "query": query,
        "results": results,
        "index_status": index_status,
        "warning": warning,
        "facets": {
            "shot_scale": shot_scale, "category": category, "camera_motion": camera_motion,
            "palette_temp": palette_temp,
        }
    }

@router.post("/api/search/categorize")
def categorize_search(payload: SearchCategorizePayload):
    """Agrupa os resultados da busca em categorias semânticas via LLM."""
    results_dicts = [{"id": r.id, "media_type": r.media_type, "text": r.text} for r in payload.results]
    return RAGService.categorize_results_with_llm(payload.query, results_dicts)

@router.post("/api/search/reindex")
def reindex_embeddings(conn: sqlite3.Connection = Depends(get_db_conn)):
    """Re-embeda todo o acervo com o modelo de embeddings atual (após troca de modelo).

    Também invalida os centroides de temas (modelo antigo), que serão recomputados
    na próxima rodada de clustering. Progresso na aba Tarefas.
    """
    # Centroides de temas foram gerados com o modelo antigo — invalidar
    conn.execute("UPDATE theme SET embedding = NULL")
    conn.commit()

    import threading

    def _run():
        try:
            SemanticSearch.get_instance().reindex_all()
        except Exception as e:
            print(f"[Reindex] Erro crítico: {e}")

    threading.Thread(target=_run, daemon=True).start()
    return {
        "status": "success",
        "message": "Reindexação total iniciada em background (modelo: veja EMBEDDING_MODEL). Acompanhe na aba Tarefas."
    }

@router.post("/api/project/{project_id}/facets/backfill-shot-scale")
def backfill_shot_scale(project_id: int):
    """Backfill das facetas visuais (E2.D1/D3) para o acervo JÁ indexado.

    Reusa os vetores CLIP gravados na coleção de imagens — não re-extrai nenhum
    frame e não gasta API. Grava por ponto: shot_scale (zero-shot), category
    (triagem no SQLite) e camera_motion (media_segment.motion_label); e persiste
    shot_scale em media_segment (keyframes com segment_id).
    """
    import numpy as np
    from qdrant_client.models import Filter, FieldCondition, MatchValue
    from src.search.image_semantic import ImageSearch
    from src.vision.shot_scale import ShotScaleClassifier
    from src.db.connection import get_db

    img = ImageSearch.get_instance()
    classifier = ShotScaleClassifier.get_instance()

    # Mapas de facetas vindas do SQLite (uma leitura, usada para todos os pontos)
    with get_db() as conn:
        video_cat = {r["id"]: r["category"] for r in conn.execute(
            "SELECT id, category FROM video WHERE project_id = ? AND category IS NOT NULL", (project_id,))}
        photo_cat = {r["id"]: r["category"] for r in conn.execute(
            "SELECT id, category FROM photo WHERE project_id = ? AND category IS NOT NULL", (project_id,))}
        seg_motion = {r["id"]: r["motion_label"] for r in conn.execute(
            "SELECT id, motion_label FROM media_segment WHERE project_id = ? AND motion_label IS NOT NULL", (project_id,))}

    total = 0
    distribution: dict = {}
    segment_updates: list = []
    offset = None
    while True:
        points, offset = img.client.scroll(
            collection_name=img.collection_name,
            scroll_filter=Filter(must=[FieldCondition(key="project_id", match=MatchValue(value=project_id))]),
            limit=256, with_vectors=True, with_payload=True, offset=offset,
        )
        if not points:
            break
        vecs = np.asarray([p.vector for p in points], dtype=np.float32)
        labels = classifier.classify_batch(vecs)
        # set_payload agrupado por conteúdo idêntico (poucos grupos: escala × categoria × movimento)
        by_facets: dict = {}
        for point, (label, score) in zip(points, labels):
            payload = point.payload or {}
            category = video_cat.get(payload.get("video_id")) if payload.get("video_id") is not None \
                else photo_cat.get(payload.get("photo_id"))
            motion = seg_motion.get(payload.get("segment_id"))
            by_facets.setdefault((label, category, motion), []).append(point.id)
            distribution[label] = distribution.get(label, 0) + 1
            if payload.get("segment_id"):
                segment_updates.append((label, round(score, 3), payload["segment_id"]))
            total += 1
        for (label, category, motion), ids in by_facets.items():
            facet_payload = {"shot_scale": label}
            if category:
                facet_payload["category"] = category
            if motion:
                facet_payload["camera_motion"] = motion
            img.client.set_payload(
                collection_name=img.collection_name,
                payload=facet_payload, points=ids,
            )
        if offset is None:
            break

    if segment_updates:
        with get_db() as conn:
            conn.executemany(
                "UPDATE media_segment SET shot_scale = ?, shot_scale_score = ? WHERE id = ?",
                segment_updates,
            )
            conn.commit()

    return {
        "status": "success",
        "points_classified": total,
        "segments_updated": len(segment_updates),
        "distribution": dict(sorted(distribution.items(), key=lambda kv: -kv[1])),
    }

@router.post("/api/project/{project_id}/facets/backfill-palette")
def backfill_palette(project_id: int):
    """Backfill de paleta/temperatura de cor das FOTOS (E2.D2) a partir dos proxies locais.

    OpenCV puro (k-means), custo zero de API. Grava palette_temp/palette_hex no
    SQLite e a faceta palette_temp no payload Qdrant das fotos indexadas.
    Vídeos ficam de fora: keyframes não são retidos em disco — a faceta deles
    entra incrementalmente nas próximas análises.
    """
    import json as _json
    from src.config import CONFIG as _CONFIG
    from src.vision.palette import classify_palette_file
    from src.search.image_semantic import ImageSearch
    from src.db.connection import get_db
    from qdrant_client.models import Filter, FieldCondition, MatchValue, MatchAny

    with get_db() as conn:
        photos = [dict(r) for r in conn.execute(
            "SELECT id FROM photo WHERE project_id = ? ORDER BY id", (project_id,))]

    updates = []
    distribution: dict = {}
    missing_proxy = 0
    for p in photos:
        proxy = _CONFIG.PROXIES_DIR / "photos" / f"proxy_photo_{p['id']}.webp"
        if not proxy.exists():
            missing_proxy += 1
            continue
        palette = classify_palette_file(proxy)
        if not palette:
            continue
        updates.append((palette["palette_temp"], _json.dumps(palette["palette_hex"]), p["id"]))
        distribution[palette["palette_temp"]] = distribution.get(palette["palette_temp"], 0) + 1

    if updates:
        with get_db() as conn:
            conn.executemany(
                "UPDATE photo SET palette_temp = ?, palette_hex = ? WHERE id = ?", updates)
            conn.commit()

        # Faceta no índice visual, agrupada por temperatura (3 chamadas)
        img = ImageSearch.get_instance()
        by_temp: dict = {}
        for temp, _hex, pid in updates:
            by_temp.setdefault(temp, []).append(pid)
        for temp, pids in by_temp.items():
            try:
                img.client.set_payload(
                    collection_name=img.collection_name,
                    payload={"palette_temp": temp},
                    points=Filter(must=[
                        FieldCondition(key="project_id", match=MatchValue(value=project_id)),
                        FieldCondition(key="photo_id", match=MatchAny(any=pids)),
                    ]),
                )
            except Exception as e:
                print(f"[Palette] Falha ao facetar '{temp}' no indice visual: {e}")

    # Backfill para vídeos a partir das miniaturas locais
    video_updates = []
    with get_db() as conn:
        videos = [dict(r) for r in conn.execute(
            "SELECT id FROM video WHERE project_id = ? ORDER BY id", (project_id,))]

    for v in videos:
        thumb = _CONFIG.THUMBNAILS_DIR / f"thumb_{v['id']}.jpg"
        if not thumb.exists():
            continue
        palette = classify_palette_file(thumb)
        if not palette:
            continue
        video_updates.append((palette["palette_temp"], _json.dumps(palette["palette_hex"]), v["id"]))

    if video_updates:
        with get_db() as conn:
            conn.executemany(
                "UPDATE video SET palette_temp = ?, palette_hex = ? WHERE id = ?", video_updates)
            conn.commit()

    return {
        "status": "success",
        "photos_updated": len(updates),
        "videos_updated": len(video_updates),
        "missing_proxy": missing_proxy,
        "distribution": dict(sorted(distribution.items(), key=lambda kv: -kv[1])),
    }

# Campos do clipe na tela que sao DERIVADOS dos segundos (conformCuts refaz na
# carga). Gravar os dois cria duas verdades que divergem no primeiro trim.
_CAMPOS_DERIVADOS_CLIPE = {"in", "out", "inFrame", "outFrame", "timelineStartFrame"}


def _serialize_cut_items(cuts: List[Any]) -> List[dict]:
    """Serializa CutItem -> dict limpo para sequence_json (sem campos derivados de frame)."""
    return [
        {
            # Campos extras do editor primeiro (disabled, speed, is_freeze,
            # texto do titulo...); os fixos abaixo vencem em caso de nome
            # repetido. Frames sao derivados de segundos na carga e ficam fora.
            **{k: v for k, v in (c.model_extra or {}).items()
               if k not in _CAMPOS_DERIVADOS_CLIPE},
            "id": c.id,
            "type": c.type or "video",
            "video_id": c.video_id,
            "photo_id": c.photo_id,
            "in": c.in_time,
            "out": c.out_time,
            "track": c.track,
            "timeline_start": c.timeline_start,
            "link_id": c.link_id,
            "effects": c.effects or [],
            "alternatives": c.alternatives or [],
            "origin": c.origin or "user",
            "colorLabel": c.colorLabel,
        }
        for c in cuts
    ]


@router.post("/api/timeline")
def save_timeline(timeline: TimelineCreate, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Salva uma nova timeline/sequência (formato v2 multipista + metadados de aba/clone)."""
    try:
        cuts_dict = _serialize_cut_items(timeline.cuts)
        tracks_dict = [t.model_dump() for t in timeline.tracks] if timeline.tracks else None
        timeline_id = ProjectRepository.save_timeline(
            conn,
            timeline.project_id,
            timeline.name,
            timeline.description,
            cuts_dict,
            tracks=tracks_dict,
            fps=timeline.fps,
            width=timeline.width,
            height=timeline.height,
            kind=timeline.kind,
            parent_timeline_id=timeline.parent_timeline_id,
            is_open=timeline.is_open,
            tab_order=timeline.tab_order,
            is_active=timeline.is_active,
            ui_state_json=timeline.ui_state_json,
        )
        conn.commit()
        detail = ProjectRepository.get_timeline(conn, timeline_id)
        return {"status": "success", "timeline_id": timeline_id, "timeline": detail}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/api/timeline")
def list_timelines(
    project_id: int = Query(1),
    open_only: bool = Query(False),
    include_sequence: bool = Query(False),
    conn: sqlite3.Connection = Depends(get_db_conn),
):
    """Retorna timelines cadastradas do projeto (todas ou apenas abas abertas)."""
    return ProjectRepository.list_timelines(
        conn,
        project_id,
        open_only=open_only,
        include_sequence=include_sequence,
    )


@router.put("/api/timeline/tabs/state", dependencies=[Depends(require_local_auth)])
def sync_timeline_tabs_state(
    payload: TimelineTabsStatePayload,
    conn: sqlite3.Connection = Depends(get_db_conn),
):
    """Sincroniza abas abertas, ordem (`tab_order`) e aba ativa do projeto em uma transação."""
    try:
        open_tabs = ProjectRepository.sync_open_tabs_state(
            conn,
            payload.project_id,
            payload.open_timeline_ids,
            active_timeline_id=payload.active_timeline_id,
        )
        conn.commit()
        return {"status": "success", "open_tabs": open_tabs}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/api/timeline/{timeline_id}")
def get_timeline_detail(timeline_id: int, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Carrega uma timeline salva (normalizada para o formato v2 com trilhas e posições)."""
    result = ProjectRepository.get_timeline(conn, timeline_id)
    if not result:
        raise HTTPException(status_code=404, detail="Timeline não encontrada.")
    return result


@router.patch("/api/timeline/{timeline_id}", dependencies=[Depends(require_local_auth)])
def update_timeline_detail(
    timeline_id: int,
    payload: TimelineUpdate,
    conn: sqlite3.Connection = Depends(get_db_conn),
):
    """Atualiza seletivamente metadados, estado de aba e/ou sequence_json de uma timeline existente."""
    fields = payload.model_fields_set
    kwargs: dict = {}
    if "name" in fields and payload.name is not None:
        kwargs["name"] = payload.name.strip() or "Sequência sem nome"
    if "description" in fields and payload.description is not None:
        kwargs["description"] = payload.description
    if "cuts" in fields and payload.cuts is not None:
        kwargs["cuts"] = _serialize_cut_items(payload.cuts)
    if "tracks" in fields and payload.tracks is not None:
        kwargs["tracks"] = [t.model_dump() for t in payload.tracks]
    if "fps" in fields and payload.fps is not None:
        kwargs["fps"] = payload.fps
    if "width" in fields and payload.width is not None:
        kwargs["width"] = payload.width
    if "height" in fields and payload.height is not None:
        kwargs["height"] = payload.height
    if "kind" in fields and payload.kind is not None:
        kwargs["kind"] = payload.kind
    if "parent_timeline_id" in fields:
        kwargs["parent_timeline_id"] = payload.parent_timeline_id
    if "is_open" in fields and payload.is_open is not None:
        kwargs["is_open"] = payload.is_open
    if "tab_order" in fields and payload.tab_order is not None:
        kwargs["tab_order"] = payload.tab_order
    if "is_active" in fields and payload.is_active is not None:
        kwargs["is_active"] = payload.is_active
    if "ui_state_json" in fields:
        kwargs["ui_state_json"] = payload.ui_state_json

    updated = ProjectRepository.update_timeline(conn, timeline_id, **kwargs)
    if not updated:
        raise HTTPException(status_code=404, detail="Timeline não encontrada.")
    conn.commit()
    detail = ProjectRepository.get_timeline(conn, timeline_id)
    return {"status": "success", "timeline_id": timeline_id, "timeline": detail}


@router.post("/api/timeline/{timeline_id}/duplicate", dependencies=[Depends(require_local_auth)])
def duplicate_timeline(
    timeline_id: int,
    payload: Optional[TimelineDuplicatePayload] = None,
    conn: sqlite3.Connection = Depends(get_db_conn),
):
    """Duplica uma timeline existente como nova sequência ou clone isolado (`ai_clone`)."""
    body = payload or TimelineDuplicatePayload()
    fields = body.model_fields_set
    dup_kwargs: dict = {
        "name": body.name,
        "kind": body.kind,
        "is_open": body.is_open,
        "tab_order": body.tab_order,
        "is_active": body.is_active,
    }
    if "parent_timeline_id" in fields:
        dup_kwargs["parent_timeline_id"] = body.parent_timeline_id

    new_id = ProjectRepository.duplicate_timeline(conn, timeline_id, **dup_kwargs)
    if new_id is None:
        raise HTTPException(status_code=404, detail="Timeline de origem não encontrada.")
    conn.commit()
    detail = ProjectRepository.get_timeline(conn, new_id)
    return {"status": "success", "timeline_id": new_id, "timeline": detail}


@router.delete("/api/timeline/{timeline_id}", dependencies=[Depends(require_local_auth)])
def delete_timeline(timeline_id: int, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Remove definitivamente uma timeline do banco de dados."""
    deleted = ProjectRepository.delete_timeline(conn, timeline_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Timeline não encontrada.")
    conn.commit()
    return {"status": "success", "deleted_id": timeline_id}

@router.post("/api/timeline/ai-suggest", dependencies=[Depends(require_local_auth)])
def timeline_ai_suggest(payload: TimelineAISuggestPayload):
    """Analisa o corte ATUAL da timeline (transcrições dos trechos, descrições visuais,
    lacunas de cobertura) e retorna sugestões estruturadas de edição para a pista de IA."""
    clips = [c.dict() for c in payload.clips]
    tracks = [t.dict() for t in payload.tracks]
    result = TimelineAIService.suggest(
        project_id=payload.project_id,
        persona=payload.persona,
        clips=clips,
        tracks=tracks,
        fps=payload.fps,
        brief=payload.brief
    )
    return result

def _carregar_sequencia_para_relatorio(timeline_id: int) -> dict:
    """Le a MESMA sequencia que o export leu, pelo mesmo caminho.

    Reproduz exatamente o acesso de `generate_otio_timeline` (SELECT em
    timeline.sequence_json + ProjectRepository.parse_sequence), para o relatorio
    de efeitos enxergar o que foi exportado. E uma segunda leitura leve de uma
    unica linha porque `export_timeline_file` devolve apenas o Path do arquivo
    gerado e nao pode ter sua assinatura alterada (propriedade do agente J1).
    """
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT sequence_json FROM timeline WHERE id = ?", (timeline_id,))
        row = cursor.fetchone()
    if not row:
        raise ValueError(f"Timeline com ID {timeline_id} não encontrada.")
    return ProjectRepository.parse_sequence(row["sequence_json"])


def _tem_efeito_tipo_a(sequencia: dict) -> bool:
    """True se algum clipe FORA de pista de IA tem efeito de Tipo A.

    Espelha o filtro do proprio `relatorio_efeitos` (pistas kind=ai ignoradas):
    como ele grava arquivo mesmo sem nada a relatar, a rota consulta antes para
    nao deixar .txt de acompanhamento numa pasta de export limpa.
    """
    trilhas_ia = {
        str(t.get("id"))
        for t in (sequencia.get("tracks") or [])
        if str(t.get("kind") or "").lower() == "ai"
    }
    for cut in sequencia.get("clips") or []:
        if not isinstance(cut, dict) or str(cut.get("track", "")) in trilhas_ia:
            continue
        for efeito in cut.get("effects") or []:
            if isinstance(efeito, dict) and efeito.get("type") in TIPOS_EFEITO_TIPO_A:
                return True
    return False


FORMATOS_LEGENDA = {
    "srt", "vtt", "ass", "srv3", "dcp_srt", "smpte_xml", "interop_xml", "revisao_md",
}


@router.get("/api/timeline/{timeline_id}/export/{export_format}")
def export_timeline(
    timeline_id: int,
    export_format: str,
    use_proxies: bool = False,
    somente_legendas: bool = True,
    cc: bool = False,
    por_palavra: bool = False,
    fps_destino: Optional[int] = None,
    idioma: str = "pt-BR",
):
    """Exporta a timeline em OTIO/XML/EDL ou legendas (SRT/VTT/ASS/SRV3/DCP/REVISAO.md).

    `fps_destino` (DCP) ausente = cadência mais próxima da sequência."""
    fmt = str(export_format or "").lower().strip()
    if fmt in FORMATOS_LEGENDA:
        from src.export.subtitles_export import exportar_formato_legenda
        from src.export.video_render.comando import sanear_nome

        with get_db() as conn:
            tl = ProjectRepository.get_timeline(conn, timeline_id)
        if not tl:
            raise HTTPException(status_code=404, detail="Timeline não encontrada.")
        seq = _carregar_sequencia_para_relatorio(timeline_id)
        titulo = str(tl.get("name") or f"timeline_{timeline_id}")
        try:
            conteudo, sufixo, media_type = exportar_formato_legenda(
                seq,
                fmt,
                titulo=titulo,
                somente_legendas=somente_legendas,
                incluir_cc=cc,
                por_palavra=por_palavra,
                fps_destino=fps_destino,
                idioma=idioma,
            )
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        CONFIG.EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
        out_path = CONFIG.EXPORTS_DIR / f"{sanear_nome(titulo)}{sufixo}"
        out_path.write_text(conteudo, encoding="utf-8")
        return FileResponse(path=str(out_path), filename=out_path.name, media_type=media_type)

    if fmt not in ["otio", "xml", "edl"]:
        raise HTTPException(
            status_code=400,
            detail="Formato inválido. Use otio, xml, edl, srt, vtt, ass, srv3, dcp_srt, smpte_xml, interop_xml ou revisao_md.",
        )

    try:
        file_path = export_timeline_file(timeline_id, fmt, use_proxies=use_proxies)
        if not file_path.exists():
            raise HTTPException(status_code=500, detail="O arquivo de timeline não pôde ser gerado.")

        # Acompanhante da secao 10 do plano: relatorio .txt dos efeitos de Tipo A
        # na MESMA pasta do export, com nome derivado dele. O export e o principal:
        # falha ESPERADA aqui (dado invalido, disco cheio, banco travado) vira log e
        # a resposta segue intacta; bug inesperado sobe para o handler de 500.
        relatorio_path: Optional[Path] = None
        legendas_srt_path: Optional[Path] = None
        try:
            sequencia = _carregar_sequencia_para_relatorio(timeline_id)
            if _tem_efeito_tipo_a(sequencia):
                relatorio_path = relatorio_efeitos(
                    sequencia,
                    file_path.parent,
                    sobrescrever=True,
                    fps=sequencia.get("fps"),
                    nome_arquivo=f"{file_path.stem}_efeitos_audio.txt",
                )
            # Estágio 4B: SRT ao lado do OTIO/XML quando legendas.srt_ao_lado estiver ativo.
            if fmt in ("otio", "xml"):
                from src.export.subtitles_export import generate_srt, selecionar_clipes_legenda
                from src.services.settings_service import SettingsService

                _srt_cfg = SettingsService.get_settings().get("legendas.srt_ao_lado")
                srt_ao_lado = True if _srt_cfg is None else bool(_srt_cfg)
                tem_legenda = any(
                    isinstance(c.get("legenda"), dict)
                    for c in selecionar_clipes_legenda(sequencia, somente_legendas=True)
                )
                if srt_ao_lado and tem_legenda:
                    srt_txt = generate_srt(sequencia, float(sequencia.get("fps") or 24.0), somente_legendas=True)
                    if srt_txt.strip():
                        legendas_srt_path = file_path.with_name(f"{file_path.stem}_legendas.srt")
                        legendas_srt_path.write_text(srt_txt, encoding="utf-8")
        except (TypeError, ValueError, OSError, sqlite3.Error) as e:
            print(f"[EXPORT] Aviso: acompanhante nao gerado ({type(e).__name__}: {e})")

        media_type = "application/xml" if fmt == "xml" else "text/plain"
        headers: dict[str, str] = {}
        if relatorio_path:
            headers["X-Capiau-Relatorio-Efeitos"] = relatorio_path.name
        if legendas_srt_path:
            headers["X-Capiau-Legendas-Srt"] = legendas_srt_path.name
        return FileResponse(path=str(file_path), filename=file_path.name,
                            media_type=media_type, headers=headers or None)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/api/timeline/import")
async def import_timeline(
    project_id: int = Form(...),
    name: Optional[str] = Form(None),
    file: UploadFile = File(...),
    conn: sqlite3.Connection = Depends(get_db_conn)
):
    """Importa um arquivo de timeline (.otio/.xml/.edl) e recria a timeline no projeto.

    É o caminho inverso do export: cada clipe é religado à mídia já ingerida
    (por caminho; fallback por nome único de arquivo). Clipes cuja mídia não
    existe no acervo voltam como `missing_media` — não quebram a importação.
    """
    original_name = validate_upload_filename(
        file.filename,
        allowed_exts=set(SUPPORTED_EXTENSIONS),
    )
    ext = Path(original_name).suffix.lower()

    proj = conn.execute("SELECT id FROM project WHERE id = ?", (project_id,)).fetchone()
    if not proj:
        raise HTTPException(status_code=404, detail="Projeto não encontrado.")

    tmp_path: Optional[Path] = None
    try:
        fd, raw_tmp_path = tempfile.mkstemp(prefix="capiau_import_", suffix=ext)
        os.close(fd)
        tmp_path = Path(raw_tmp_path)

        await stream_upload_to_file(
            file,
            tmp_path,
            max_bytes=get_max_timeline_upload_bytes(),
            label="arquivo de timeline",
        )

        summary = import_timeline_file(
            conn, project_id, tmp_path,
            name_override=name,
            source_filename=original_name
        )
        conn.commit()
        return summary
    except HTTPException:
        conn.rollback()
        raise
    except (ValueError, RuntimeError) as e:
        # Conteúdo inválido ou dependência de conversão ausente: erro do cliente.
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=500, detail=f"Falha ao importar timeline: {e}")
    finally:
        if tmp_path is not None:
            Path(tmp_path).unlink(missing_ok=True)

@router.post("/api/video/{video_id}/split-transcript", dependencies=[Depends(require_local_auth)])
def split_transcript(video_id: int, payload: SplitTranscriptPayload, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Divide a fala em um timestamp específico; com ``aplicar_seguintes``, troca também as próximas do mesmo falante."""
    try:
        actual_time = NarrativeRepository.split_transcript(
            conn, video_id, payload.start_time, payload.new_speaker_id, aplicar_seguintes=payload.aplicar_seguintes
        )
        conn.commit()
        
        # Re-indexa o diálogo no Qdrant
        palavras = NarrativeRepository.get_transcript_words(conn, video_id)
        if palavras:
            video = MediaRepository.get_video(conn, video_id)
            proj_id = video['project_id'] if video else 1
            v_type = video['video_type'] if video else 'interview'
            
            search_engine = SemanticSearch.get_instance()
            search_engine.index_transcript_chunks(proj_id, video_id, palavras, v_type)
            
        return {"status": "success", "message": f"Transcrição dividida em {actual_time}s. Novo falante: {payload.new_speaker_id}"}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/api/video/{video_id}/rename-speaker", dependencies=[Depends(require_local_auth)])
def rename_speaker(video_id: int, payload: RenameSpeakerPayload, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Renomeia um falante local ou globalmente e atualiza o índice semântico."""
    try:
        NarrativeRepository.rename_speaker(
            conn,
            video_id=video_id,
            old_speaker_id=payload.old_speaker_id,
            new_speaker_id=payload.new_speaker_id,
            global_rename=payload.global_rename,
            start_time=payload.start_time,
            end_time=payload.end_time
        )
        conn.commit()
        
        # Re-indexa o diálogo no Qdrant
        palavras = NarrativeRepository.get_transcript_words(conn, video_id)
        if palavras:
            video = MediaRepository.get_video(conn, video_id)
            proj_id = video['project_id'] if video else 1
            v_type = video['video_type'] if video else 'interview'
            
            search_engine = SemanticSearch.get_instance()
            search_engine.index_transcript_chunks(proj_id, video_id, palavras, v_type)
            
        return {"status": "success", "message": "Falante renomeado com sucesso."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

def _tem_analise_pronta(video: Dict[str, Any]) -> bool:
    """Há resumo/descrição/etiquetas feitos pela análise? Sem isso não há o que desatualizar."""
    return any((video.get(c) or "").strip() for c in ("summary", "description", "tags")) or bool(video.get("esforco_analisado"))


def _audio_do_video(video: Optional[Dict[str, Any]]) -> Optional[Path]:
    """Arquivo de onde ouvir a fala: o original ou, com o HD desligado, o proxy local."""
    if not video:
        return None
    from src.media.audio_waveform import resolve_media_path

    return resolve_media_path(int(video["id"]), video.get("filepath") or "", video.get("filename") or "")


@router.post("/api/video/{video_id}/edit-dialogue", dependencies=[Depends(require_local_auth)])
def edit_dialogue(video_id: int, payload: EditDialoguePayload, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Atualiza o diálogo em um trecho específico com realinhamento e re-indexa no Qdrant."""
    try:
        video = MediaRepository.get_video(conn, video_id)
        audio_path = _audio_do_video(video)
        texto_antes = marca_desatualizada.assinatura_do_texto(NarrativeRepository.get_transcript_words(conn, video_id))
        modo = NarrativeRepository.edit_dialogue_segment(
            conn,
            video_id=video_id,
            start_time=payload.start_time,
            end_time=payload.end_time,
            new_text=payload.new_text,
            speaker_id=payload.speaker_id,
            audio_path=audio_path,
            usar_neural=payload.usar_neural,
        )
        palavras = NarrativeRepository.get_transcript_words(conn, video_id)
        # O texto mudou de verdade e já havia resumo/etiquetas feitos com o texto antigo?
        # Então só MARCA (nunca refaz a análise sozinho); o motivo da fala fica ao lado
        # do da categoria, sem se misturar com ele.
        marca_nova = None
        if video and marca_desatualizada.assinatura_do_texto(palavras) != texto_antes and _tem_analise_pronta(video):
            marca_nova = marca_desatualizada.somar_motivo_da_fala(video.get("analise_desatualizada"))
            conn.execute("UPDATE video SET analise_desatualizada = ? WHERE id = ?", (marca_nova, video_id))
        conn.commit()
        
        # Re-indexa o diálogo no Qdrant
        # (também com a lista vazia: texto apagado tem de sair da busca)
        proj_id = video['project_id'] if video else 1
        v_type = video['video_type'] if video else 'interview'

        search_engine = SemanticSearch.get_instance()
        search_engine.index_transcript_chunks(proj_id, video_id, palavras, v_type)

        resposta = {"status": "success", "message": "Diálogo editado com sucesso.", "alignment_mode": modo}
        if marca_nova:
            resposta["message"] = ("Fala corrigida. O resumo e as etiquetas deste vídeo ficaram desatualizados: "
                                   "foram feitos com o texto antigo. A análise não foi refeita.")
            resposta["analise_desatualizada"] = marca_nova
            resposta["reanalise"] = {"metodo": "POST", "rota": f"/api/video/{video_id}/analyze-vision"}
        return resposta
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/api/video/{video_id}/transcript/realign", dependencies=[Depends(require_local_auth)])
def realign_transcript(
    video_id: int,
    payload: RealignTranscriptPayload,
    conn: sqlite3.Connection = Depends(get_db_conn),
):
    """Realinha timestamps das palavras de um trecho ou do vídeo inteiro usando alinhamento forçado."""
    video = MediaRepository.get_video(conn, video_id)
    if not video:
        raise HTTPException(status_code=404, detail=f"Vídeo {video_id} não encontrado")
    words = NarrativeRepository.get_transcript_words(conn, video_id)
    if not words:
        return {"status": "success", "mode": "vazio", "updated_words": 0}

    ini = payload.start_time if payload.start_time is not None else float(words[0]["start_time"])
    fim = payload.end_time if payload.end_time is not None else float(words[-1]["end_time"])
    trecho = [w for w in words if float(w["start_time"]) >= ini - 0.05 and float(w["end_time"]) <= fim + 0.05]
    if not trecho:
        return {"status": "success", "mode": "sem_palavras_no_trecho", "updated_words": 0}

    audio_path = _audio_do_video(video)
    from src.transcription.alinhamento import _carregar_trecho_16k, alinhar_ctc_ptbr, refinar_bordas_por_energia
    from src.services.modelos_locais import CATALOGO, ModeloNaoBaixado, _pacotes_ok, baixado

    texto_trecho = " ".join(str(w["word"]) for w in trecho)
    speaker_padrao = str(trecho[0].get("speaker_id") or "Desconhecido")
    modo = "inalterado"
    aviso: Optional[str] = None
    atualizadas = [dict(w) for w in trecho]
    audio_ok = bool(audio_path and audio_path.is_file())

    # O modo neural só é tentado se o modelo está baixado E os pacotes dele importam
    # (torch/transformers). Sem isso, cai para o modo "energia" em vez de quebrar.
    neural_viavel = False
    if payload.usar_neural and audio_ok:
        modelo_ctc = CATALOGO["wav2vec2_ctc_ptbr"]
        pacotes_ok, faltam = _pacotes_ok(modelo_ctc)
        if not pacotes_ok:
            aviso = f"Alinhador neural indisponível (falta instalar {', '.join(faltam)}); usado o modo energia."
        elif not baixado(modelo_ctc):
            aviso = "Alinhador neural não baixado; usado o modo energia."
        else:
            neural_viavel = True

    try:
        if neural_viavel:
            try:
                alinhadas_ctc = alinhar_ctc_ptbr(audio_path, texto_trecho, inicio_s=max(0.0, ini - 0.2), fim_s=fim + 0.2)
            except (ModeloNaoBaixado, ImportError, ValueError) as e:
                # Neural inviável para este pedido (pacote quebrado, trecho longo demais,
                # caminho CTC impossível): segue pelo modo energia.
                alinhadas_ctc = None
                aviso = f"Alinhador neural não aplicável ({e}); usado o modo energia."
            if alinhadas_ctc is not None and len(alinhadas_ctc) == len(atualizadas):
                for orig, novo in zip(atualizadas, alinhadas_ctc):
                    orig["start_time"] = novo["start_time"]
                    orig["end_time"] = novo["end_time"]
                    # `confidence` fica como está: é da transcrição, e o texto não mudou.
                modo = "ctc_ptbr"
            elif alinhadas_ctc is not None:
                aviso = (
                    f"Alinhador neural devolveu {len(alinhadas_ctc)} palavras para {len(atualizadas)}; "
                    "usado o modo energia."
                )

        if modo != "ctc_ptbr" and audio_ok:
            offset_s = max(0.0, ini - 0.5)
            amostras = _carregar_trecho_16k(audio_path, inicio_s=offset_s, fim_s=fim + 0.5)
            atualizadas = refinar_bordas_por_energia(atualizadas, amostras, taxa=16000, janela_s=0.08, offset_audio_s=offset_s)
            modo = "energia"

        for w in atualizadas:
            conn.execute(
                "UPDATE transcript SET start_time = ?, end_time = ?, confidence = ? WHERE id = ?",
                (w["start_time"], w["end_time"], w.get("confidence", 1.0), w["id"]),
            )
        NarrativeRepository.sync_dialogue_utterances(conn, video_id)
        conn.commit()
    except Exception as e:
        conn.rollback()
        raise HTTPException(
            status_code=500,
            detail=f"Falha ao realinhar a transcrição do vídeo {video_id} (modo {modo}): {e}",
        )

    resposta = {
        "status": "success",
        "mode": modo,
        "speaker_id": speaker_padrao,
        "updated_words": len(atualizadas),
    }
    if aviso:
        resposta["aviso"] = aviso
    return resposta

@router.post("/api/theme/segment")
def add_theme_segment(payload: AddThemeSegmentPayload, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Associa um trecho de vídeo a um tema narrativo."""
    try:
        segment_id = NarrativeRepository.add_theme_segment_manual(
            conn,
            theme_id=payload.theme_id,
            project_id=payload.project_id,
            video_id=payload.video_id,
            start_time=payload.start_time,
            end_time=payload.end_time,
            speaker_id=payload.speaker_id,
            text_excerpt=payload.text_excerpt
        )
        conn.commit()
        return {"status": "success", "segment_id": segment_id, "message": "Segmento vinculado ao tema com sucesso."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.delete("/api/theme/segment/{segment_id}")
def delete_theme_segment(segment_id: int, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Remove uma associação de tema segmentado."""
    try:
        NarrativeRepository.delete_theme_segment(conn, segment_id)
        conn.commit()
        return {"status": "success", "message": "Segmento desvinculado do tema com sucesso."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.get("/api/video/{video_id}/diarization-clues")
def get_diarization_clues(
    video_id: int,
    silence_threshold: float = Query(1.2),
    enable_silence: bool = Query(True),
    enable_questions: bool = Query(True),
    enable_faces: bool = Query(True),
    conn: sqlite3.Connection = Depends(get_db_conn)
):
    """Calcula e retorna pistas de diarização baseadas em silêncios, perguntas e rostos."""
    try:
        clues = []
        words = NarrativeRepository.get_transcript_words(conn, video_id)
        if not words:
            return []
            
        dialogues = NarrativeRepository.get_transcript_dialogues(conn, video_id)
        
        # Helper para encontrar o texto ao redor de um timestamp
        def get_context_text(words_list, index, num_words=5):
            start_idx = max(0, index - num_words)
            end_idx = min(len(words_list), index + num_words + 1)
            return " ".join([words_list[i]['word'] for i in range(start_idx, end_idx)])

        # 1. Pistas de Silêncio
        if enable_silence and silence_threshold > 0:
            for i in range(len(words) - 1):
                w1 = words[i]
                w2 = words[i+1]
                if w1['speaker_id'] == w2['speaker_id']:
                    gap = w2['start_time'] - w1['end_time']
                    if gap >= silence_threshold:
                        clues.append({
                            "type": "silence",
                            "timestamp": round((w1['end_time'] + w2['start_time']) / 2, 2),
                            "duration": round(gap, 2),
                            "context": get_context_text(words, i, 4),
                            "speaker_id": w1['speaker_id']
                        })

        # 2. Pistas de Pergunta
        if enable_questions:
            for i in range(len(words) - 1):
                w1 = words[i]
                w2 = words[i+1]
                if "?" in w1['word'] and w1['speaker_id'] == w2['speaker_id']:
                    clues.append({
                        "type": "question",
                        "timestamp": round(w1['end_time'], 2),
                        "context": get_context_text(words, i, 4),
                        "speaker_id": w1['speaker_id']
                    })

        # 3. Pistas de Rostos
        if enable_faces:
            cursor = conn.cursor()
            cursor.execute("""
                SELECT id, name, timestamp 
                FROM face 
                WHERE video_id = ? AND name IS NOT NULL AND name != ""
                ORDER BY timestamp
            """, (video_id,))
            faces = [dict(r) for r in cursor.fetchall()]
            
            for f in faces:
                f_time = f['timestamp']
                for dial in dialogues:
                    if dial['start_time'] <= f_time <= dial['end_time']:
                        if dial['speaker_id'] != f['name']:
                            clues.append({
                                "type": "face",
                                "timestamp": round(f_time, 2),
                                "face_id": f['id'],
                                "face_name": f['name'],
                                "speaker_id": dial['speaker_id'],
                                "context": dial['text']
                            })
                            break
                            
        clues = sorted(clues, key=lambda x: x['timestamp'])
        return clues
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/api/project/{project_id}/chat", dependencies=[Depends(require_local_auth)])
def chatbot_rag(project_id: int, payload: ChatPayload):
    """Interface chatbot RAG (legado) ou Agente de Edição ativo (se timeline for enviada)."""
    if payload.clips is not None:
        from src.services.chat_agent import ChatAgentService
        # Converte TimelineAISuggestClip em dict para o serviço
        clips_dicts = [c.dict() for c in payload.clips]
        tracks_dicts = [t.dict() for t in payload.tracks] if payload.tracks else []
        res = ChatAgentService.chat_with_agent(
            project_id=project_id,
            message=payload.message,
            history=payload.history,
            clips=clips_dicts,
            tracks=tracks_dicts,
            fps=payload.fps,
            agent_model=payload.agent_model,
            custom_api_key=payload.custom_api_key
        )
        return res
    
    res = RAGService.chat(project_id, payload.message, payload.history)
    return res

@router.get("/api/agent/models")
def get_agent_models():
    """Retorna os modelos de agente de edição configurados e o padrão do sistema (Fase 1)."""
    from src.config import CONFIG
    return {
        "models": CONFIG.AGENT_MODELS,
        "default": CONFIG.AGENT_MODEL
    }


# ===========================================================================
# Render de vídeo da timeline (plano de exportação de vídeo, não versionado, seções 5 e 6;
# pacote D). Três rotas:
#   POST .../render/preflight  -> o que o modal chama AO ABRIR (barato: só banco
#                                 e metadado, nada de abrir mídia nem ffmpeg).
#   POST .../render            -> valida, recusa em bloqueio e ENFILEIRA sem
#                                 segurar o request (padrão da rota de áudio).
#   GET  .../render/ultimo     -> estado do último render para reabrir o modal.
# O trabalho pesado é do pacote C (src/export/video_render/{midia,fidelidade,
# execucao}.py), que está sendo escrito EM PARALELO. Nada aqui pode impedir o
# servidor de subir: os imports desses módulos ficam dentro dos handlers sob
# guarda de ImportError com HTTP 503 legível -- mesma doutrina da rota de
# áudio, que importa src/media/audio_chain.py (contrato F1) dentro do handler.
# Cancelamento NÃO tem rota própria de propósito: já existe a genérica
# POST /api/task/{task_key}/cancel (media.py), usada por todo o app.
# ===========================================================================

def _modulo_motor(nome: str):
    """Importa um módulo do motor (pacote C) sob guarda, ou 503 com motivo claro.

    Por que 503 e não 500: o módulo ausente é estado ESPERADO desta instalação
    enquanto o pacote C não chega ao disco -- a rota existe, o motor é quem
    ainda não está disponível. A mensagem nomeia o arquivo exato para o
    revisor conciliar sem caçar o erro no traceback.
    """
    caminho = f"src.export.video_render.{nome}"
    try:
        return importlib.import_module(caminho)
    except (ImportError, SyntaxError) as err:
        # SyntaxError junto do ImportError: os modulos do motor sao escritos em
        # paralelo e um arquivo pego EM MEIO A ESCRITA quebra na compilacao -- e
        # o mesmo estado esperado de "ainda nao disponivel", com o erro real
        # ecoado na mensagem em vez de escondido.
        raise HTTPException(
            status_code=503,
            detail=(f"O motor de render de vídeo ainda não está disponível nesta "
                    f"instalação (módulo '{caminho}' ausente ou com erro de "
                    f"importação: {err}). O servidor segue no ar; só esta rota "
                    f"fica fora até o módulo do pacote C existir."))


def _motor_presente(nome: str) -> bool:
    """True se o módulo do motor pode ser importado, SEM importá-lo.

    find_spec não executa o módulo: serve para o preflight avisar 'motor
    instalado/não instalado' de graça, sem risco de disparar efeito colateral.
    """
    import importlib.util
    try:
        return importlib.util.find_spec(f"src.export.video_render.{nome}") is not None
    except (ImportError, ValueError):
        return False


def _carregar_timeline_render(timeline_id: int, conn: sqlite3.Connection) -> dict:
    """(nome, sequence_json normalizado v2) da timeline, ou 404.

    Leitura única e leve: SELECT de uma linha + parse_sequence (json.loads puro,
    sem tocar disco/mídia). É o mesmo acesso do export OTIO, então preflight e
    render enxergam exatamente a sequência que seria exportada.
    """
    row = conn.execute(
        "SELECT id, name, sequence_json FROM timeline WHERE id = ?", (timeline_id,)
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404,
                            detail=f"Timeline {timeline_id} não encontrada.")
    try:
        sequencia = ProjectRepository.parse_sequence(row["sequence_json"])
    except Exception as err:
        raise HTTPException(
            status_code=500,
            detail=f"sequence_json da timeline {timeline_id} está corrompido: {err}")
    return {"nome": str(row["name"] or ""), "sequencia": sequencia}


def _montar_seq_e_pedido(timeline_id: int, payload: RenderPedidoPayload,
                         dados: dict) -> Tuple["modelo_render.Sequencia", "modelo_render.Pedido"]:
    """Normaliza a sequência e converte o corpo em Pedido; ValueError vira 400.

    A conversão mora em schemas.pedido_render_do_payload (ponto único); aqui só
    traduzimos os erros dela e o clamp da faixa contra a duração real.
    """
    seq = modelo_render.normalizar(dados["sequencia"], nome=dados["nome"],
                                   timeline_id=timeline_id)
    try:
        pedido = pedido_render_do_payload(timeline_id, payload)
        # Validação antecipada da faixa contra a duração REAL (in_out vazio ou
        # além do fim): falhar aqui é barato, falhar no worker custa uma fila.
        pedido.faixa.resolver(seq.duracao_s())
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err))
    return seq, pedido


def _chamar_midia(seq: "modelo_render.Sequencia",
                  pedido: "modelo_render.Pedido"):
    """Chama o resolver de fontes do pacote C. -> (bruto | None, erro | None).

    Exatamente UM dos dois volta preenchido: o relatório bruto quando o módulo
    respondeu (vai cru para o fidelidade, que o contrato manda ele receber);
    ou uma resposta degrada LEGÍVEL (disponivel=false + motivo) para o cliente,
    enquanto src/export/video_render/midia.py não existir nesta instalação.
    Módulo presente sem a função combinada NÃO é adaptado em silêncio -- vira
    motivo explícito para o pacote C/revisor conciliarem o nome. Exceção DENTRO
    do resolver não é engolida: bug de motor tem de aparecer como 500.
    """
    try:
        from src.export.video_render import midia
    except (ImportError, SyntaxError) as err:
        # SyntaxError: modulo do motor pego em meio a escrita (mesmo tratamento
        # de _modulo_motor -- estado esperado, erro real ecoado).
        return None, {"disponivel": False,
                      "motivo": ("Módulo 'src/export/video_render/midia.py' ainda não "
                                 f"está utilizável nesta instalação ({err}). O relatório "
                                 "de mídia fica em branco -- isto NÃO significa que não "
                                 "falta nada; significa que ainda não dá para saber.")}
    resolver = getattr(midia, "resolver_fontes", None)
    if not callable(resolver):
        return None, {"disponivel": False,
                      "motivo": ("Módulo 'midia' presente mas sem a função esperada "
                                 "resolver_fontes(seq, pedido). Sem adaptação "
                                 "silenciosa: o pacote C publica este nome (ou relata "
                                 "a mudança) e o revisor concilia este ponto.")}
    return resolver(seq, pedido), None


def _empacotar_relatorio_motor(bruto) -> dict:
    """Resposta do motor em formato JSON-serializável, SEM inventar campo.

    dict -> como veio; dataclass -> fields + properties públicas (o RelatorioMidia
    entregue pelo pacote C em 24/08 expõe 'recusado' como PROPERTY, que asdict()
    não traz); qualquer outra coisa -> repr marcado, nunca silêncio.
    """
    import dataclasses
    if isinstance(bruto, dict):
        return {"disponivel": True, **bruto}
    if dataclasses.is_dataclass(bruto) and not isinstance(bruto, type):
        corpo = dataclasses.asdict(bruto)
        for nome in dir(bruto):
            if nome.startswith("_") or nome in corpo:
                continue
            atributo = getattr(bruto, nome)
            if callable(atributo):
                continue
            corpo[nome] = atributo
        return {"disponivel": True, **corpo}
    return {"disponivel": True, "relatorio": repr(bruto)}


def _chamar_fidelidade(seq: "modelo_render.Sequencia",
                       pedido: "modelo_render.Pedido",
                       relatorio_midia_bruto) -> dict:
    """Banner âmbar do pacote C (limitações do motor para ESTE pedido).

    Recebe o relatório de mídia BRUTO porque o contrato combinado é
    relatorio(seq, pedido, relatorio_midia). Mesma disciplina da mídia:
    ausência degrada com motivo legível; divergência de interface fica
    explícita; exceção real sobe como 500.
    """
    try:
        from src.export.video_render import fidelidade
    except (ImportError, SyntaxError) as err:
        # Mesmo tratamento de _chamar_midia: arquivo em meio a escrita e estado
        # esperado, com o erro real na mensagem.
        return {"disponivel": False,
                "motivo": ("Módulo 'src/export/video_render/fidelidade.py' ainda não "
                           f"está utilizável nesta instalação ({err}). O banner de "
                           "fidelidade fica em branco -- nenhuma limitação foi "
                           "verificada.")}
    gerar = getattr(fidelidade, "relatorio", None)
    if not callable(gerar):
        return {"disponivel": False,
                "motivo": ("Módulo 'fidelidade' presente mas sem a função esperada "
                           "relatorio(seq, pedido, relatorio_midia). Sem adaptação "
                           "silenciosa: conciliar nome com o pacote C.")}
    return _empacotar_relatorio_motor(gerar(seq, pedido, relatorio_midia_bruto))


def _bloqueios_de_midia(resposta_midia) -> list:
    """Bloqueios no formato QUE O PACOTE C ENTREGOU (midia.py, 24/08).

    Lá a recusa é sinalizada pelo agregado 'recusas' (lista de textos humanos;
    'recusado' é a property que resume). Cada texto vira um item de nível
    'block' na resposta do preflight e na guarda da rota de render.
    """
    if not isinstance(resposta_midia, dict) or not resposta_midia.get("disponivel"):
        return []
    recusas = resposta_midia.get("recusas")
    if not isinstance(recusas, list):
        return bool(resposta_midia.get("recusado")) and \
            [{"origem": "midia", "nivel": "block",
              "mensagem": "O relatório de mídia marcou recusa sem listar os motivos."}] or []
    return [{"origem": "midia", "nivel": "block", "mensagem": str(r)}
            for r in recusas if r]


def _avisos_bloqueantes(relatorio) -> list:
    """Extrai avisos de nível 'block' do formato contratado do fidelidade
    ('dict com avisos'; severidade em 'nivel', com 'level' aceito também POR
    ENQUANTO enquanto o módulo não chega ao disco -- quando chegar, o revisor
    concilia e isto aqui fica de uma forma só).

    Qualquer outra forma (sem lista 'avisos', sem severidade) NÃO bloqueia:
    recusar render por um campo que não sabemos ler seria pior que deixar
    passar com o aviso visível no preflight.
    """
    if not isinstance(relatorio, dict):
        return []
    avisos = relatorio.get("avisos")
    if not isinstance(avisos, list):
        return []
    bloqueios = []
    for aviso in avisos:
        if not isinstance(aviso, dict):
            continue
        nivel = str(aviso.get("nivel") or aviso.get("level") or "").strip().lower()
        if nivel == "block":
            bloqueios.append(aviso)
    return bloqueios


_SLUG_SEGURO = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')


def _resolver_saida(pedido: "modelo_render.Pedido", nome_timeline: str) -> dict:
    """Pasta resolvida + nome sugerido, na ordem: override do pedido > Configurações.

    Pasta relativa nas configurações é ancorada na raiz do app (CONFIG.BASE_DIR),
    igual às demais pastas de data/. Extensão sai do container do override (o
    plano trava MP4 nesta rodada, mas o campo já aceita mov/mkv/webm sem mentir
    na sugestão).
    """
    from src.config import CONFIG
    from src.services.settings_service import SettingsService

    pasta = pedido.saida.diretorio or str(
        SettingsService.get_settings().get("render.output_dir") or "data/exports/renders")
    caminho = Path(pasta)
    if not caminho.is_absolute():
        caminho = CONFIG.BASE_DIR / caminho

    ext = str(pedido.overrides.get("container") or "mp4").lower().lstrip(".")
    slug = _SLUG_SEGURO.sub("_", (nome_timeline or "").strip()).strip(" .") \
        or f"timeline_{pedido.timeline_id}"
    carimbo = datetime.now().strftime("%Y-%m-%d_%H%M")
    sufixo_proxy = "_proxy" if getattr(pedido, "usar_proxies", False) else ""
    nome = pedido.saida.nome_arquivo or f"{slug}_{carimbo}{sufixo_proxy}.{ext}"
    if "." not in Path(nome).name:
        nome = f"{nome}.{ext}"
    return {
        "diretorio": str(caminho),
        "nome_arquivo_sugerido": Path(nome).name,
        "caminho_previsto": str(caminho / Path(nome).name),
    }


def _contexto_preflight(timeline_id: int, payload: RenderPedidoPayload,
                        conn: sqlite3.Connection) -> Tuple[dict, "modelo_render.Pedido", Any]:
    """Tudo que o preflight responde, compartilhado com a rota de render.

    Barato de propósito: SELECT no banco, normalização em memória e checagens
    de existência feitas pelo próprio pacote C quando ele estiver presente.
    Nenhum ffprobe, nenhum decode, nenhum ffmpeg neste caminho.
    """
    dados = _carregar_timeline_render(timeline_id, conn)
    seq, pedido = _montar_seq_e_pedido(timeline_id, payload, dados)

    duracao = seq.duracao_s()
    ids_ia = {p.id for p in seq.pistas if p.e_ia}          # P1: pista IA nunca renderiza
    clipes_no_render = [c for c in seq.clipes if c.track not in ids_ia]

    por_pista: dict = {}
    for clipe in seq.clipes:
        por_pista[clipe.track] = por_pista.get(clipe.track, 0) + 1

    pistas = [{
        "id": p.id, "nome": p.nome, "kind": p.kind,
        "muted": p.muted, "hidden": p.hidden, "locked": p.locked,
        # P7/P8: hidden inicializa o toggle do escopo; locked é só edição.
        "incluida_no_escopo": pedido.escopo.pista_ligada(p.id),
        # P1: pista de IA NUNCA entra no render -- explícito aqui para o modal
        # não montar um toggle que promete o que o motor não faz.
        "entra_no_render": not p.e_ia,
        "clipes": por_pista.get(p.id, 0),
    } for p in sorted(seq.pistas, key=lambda p: p.ordem)]

    ini_s, fim_s = pedido.faixa.resolver(duracao)

    midia_bruto, midia_erro = _chamar_midia(seq, pedido)
    midia_resp = midia_erro if midia_erro is not None \
        else _empacotar_relatorio_motor(midia_bruto)
    fidelidade_resp = _chamar_fidelidade(seq, pedido, midia_bruto)
    # Cada fonte de bloqueio e lida COMO ELA E: a midia entregue pelo pacote C
    # recusa pelo agregado 'recusas'/'recusado'; o fidelidade (contrato do
    # pacote D) por avisos de nivel 'block'. Nenhum e forcado no formato do outro.
    bloqueios = _bloqueios_de_midia(midia_resp) + _avisos_bloqueantes(fidelidade_resp)

    resposta = {
        "ok": True,
        "timeline_id": timeline_id,
        "nome": dados["nome"],
        "kind": pedido.kind,
        "duracao_s": round(duracao, 3),
        "fps": seq.fps,
        "resolucao": {"largura": seq.largura, "altura": seq.altura},
        "clipes_total": len(seq.clipes),
        "clipes_no_render": len(clipes_no_render),
        "clipes_por_pista": por_pista,
        "faixa": {"modo": pedido.faixa.modo,
                  "inicio_s": round(ini_s, 3), "fim_s": round(fim_s, 3)},
        # As pistas REAIS, dinâmicas -- o modal NUNCA assume V1/V2/A1/A2.
        "pistas": pistas,
        "categorias_escopo": {c: pedido.escopo.categoria_ligada(c)
                              for c in modelo_render.CATEGORIAS},
        "midia": midia_resp,
        "fidelidade": fidelidade_resp,
        "bloqueios": bloqueios,
        "saida": _resolver_saida(pedido, dados["nome"]),
        "motor_disponivel": _motor_presente("execucao"),
        # Assinatura da versao SALVA, para o painel comparar com o que esta na
        # tela. O autosave da timeline grava em localStorage, nao no banco: quem
        # ajusta cor/transform e exporta sem salvar renderiza a versao ANTERIOR,
        # e ate 24/08/2026 isso acontecia em silencio absoluto. Grosseira de
        # proposito (contagens e soma de duracoes, arredondadas duro): tem de dar
        # o MESMO numero calculado em JavaScript, e formatacao de float e onde
        # comparacoes entre linguagens costumam divergir.
        "assinatura": {
            "clipes": len(clipes_no_render),
            "efeitos": sum(len(c.effects or []) for c in clipes_no_render),
            "duracao_total_s": round(sum(c.duracao_s for c in clipes_no_render), 2),
        },
    }
    # A sequencia normalizada volta junto porque `execucao.enfileirar(pedido,
    # sequencia)` precisa dela: o pedido sozinho so diz O QUE renderizar, nao O
    # QUE ESTA na timeline. Recarregar do banco na rota de render seria um
    # segundo SELECT e, pior, uma janela para renderizar versao diferente da que
    # o preflight aprovou.
    return resposta, pedido, seq


@router.post("/api/timeline/{timeline_id}/render/preflight")
def render_preflight(timeline_id: int,
                     payload: Optional[RenderPedidoPayload] = None,
                     conn: sqlite3.Connection = Depends(get_db_conn)):
    """Diagnóstico do modal de exportação: NÃO renderiza nada.

    Chamado ao ABRIR o modal com o mesmo corpo do render (preflight depende do
    kind e do escopo escolhidos). Corpo ausente vale master/full/tudo-ligado,
    para a primeira abertura funcionar antes de qualquer interação. Devolve
    duração/contagens/fps/resolução, as pistas REAIS para montar os toggles de
    escopo, o relatório de mídia, os avisos de fidelidade (banner âmbar), os
    bloqueios de nível 'block' e a saída sugerida.
    """
    payload = payload or RenderPedidoPayload(kind=modelo_render.TIPO_MASTER)
    contexto, _pedido, _seq = _contexto_preflight(timeline_id, payload, conn)
    return contexto


@router.post("/api/timeline/{timeline_id}/render")
def render_timeline_video(timeline_id: int,
                          payload: RenderPedidoPayload,
                          conn: sqlite3.Connection = Depends(get_db_conn)):
    """Valida, recusa em bloqueio e ENFILEIRA o render -- nunca segura o request.

    Guardas ANTES de qualquer custo (espírito da rota de áudio): timeline
    existe? tem clipe fora da pista de IA? faixa IN-OUT é válida? há aviso de
    nível 'block'? já não há render desta timeline na fila? Só depois disso o
    pacote C entra, via execucao.enfileirar(pedido), que devolve task_key e a
    saída prevista. O cliente acompanha pelo TASK_MANAGER (GET /api/tasks) e
    cancela pela genérica POST /api/task/{task_key}/cancel.
    """
    contexto, pedido, seq = _contexto_preflight(timeline_id, payload, conn)

    if contexto["clipes_no_render"] == 0:
        raise HTTPException(
            status_code=400,
            detail=("Esta timeline não tem clipe nenhum fora da pista de IA; "
                    "não há o que renderizar."))

    if contexto["bloqueios"]:
        raise HTTPException(
            status_code=400,
            detail=("Render recusado pelo preflight (midia ausente/indisponivel ou "
                    "aviso de nivel 'block'): "
                    + json.dumps(contexto["bloqueios"], ensure_ascii=False,
                                 default=str)[:1500]))

    # Um render por timeline por vez (a fila é sequencial): duplicar entrada só
    # criaria dois trabalhos disputando a mesma chave e a mesma saída.
    # A pergunta "já tem render rodando?" vai para a FILA DO MOTOR, não para o
    # painel de tarefas compartilhado.
    #
    # Motivo (medido em 24/08/2026): `TASK_MANAGER.add_log`, ao receber uma chave
    # desconhecida, CRIA a entrada com status "running" e 0%. E `cancel_task`
    # chama add_log — inclusive quando cancela uma tarefa que nunca existiu, coisa
    # que a rota genérica /api/task/{key}/cancel aceita sem conferir. Resultado:
    # um cancelamento inócuo inventava um render fantasma "rodando", e a partir
    # dali TODO render daquela timeline levava 409, sem nenhum ffmpeg vivo.
    # O motor sabe a verdade — quem está na fila e quem está executando são
    # dicionários dele, que nada de fora escreve.
    em_andamento = False
    try:
        fila = _modulo_motor("execucao").estado_fila()
        chaves = set(fila.get("executando") or [])
        chaves.update(i.get("task_key") for i in (fila.get("aguardando") or []))
        em_andamento = pedido.chave_tarefa in chaves
    except (HTTPException, AttributeError, TypeError):
        # Motor ausente ou sem estado_fila: cai no painel de tarefas, que é
        # falível mas melhor que deixar dois renders disputarem o mesmo arquivo.
        progresso_atual = TASK_MANAGER.get_progress().get(pedido.chave_tarefa)
        em_andamento = bool(progresso_atual
                            and progresso_atual.get("status") in ("running", "pending"))
    if em_andamento:
        raise HTTPException(
            status_code=409,
            detail=(f"Já existe um render desta timeline em andamento "
                    f"({pedido.chave_tarefa}). Acompanhe na aba Tarefas ou cancele "
                    f"por POST /api/task/{pedido.chave_tarefa}/cancel."))

    modulo_execucao = _modulo_motor("execucao")   # 503 legível se o pacote C não chegou
    enfileirar = getattr(modulo_execucao, "enfileirar", None)
    if not callable(enfileirar):
        raise HTTPException(
            status_code=503,
            detail=("Módulo 'execucao' presente mas sem a função esperada "
                    "enfileirar(pedido, sequencia) -> {'task_key', 'saida_prevista'}. Sem "
                    "adaptação silenciosa: conciliar a interface com o pacote C."))
    despacho = enfileirar(pedido, seq)
    task_key = (despacho or {}).get("task_key")
    # `saida_prevista` é opcional no retorno do pacote C: quem RESOLVE o destino
    # é esta rota (`_resolver_saida`), e é esse mesmo caminho que o preflight já
    # mostrou ao usuário. Cair nele não é adaptação silenciosa — é usar a fonte
    # da verdade em vez de exigir que o executor a repita. Só o task_key é
    # obrigatório: sem ele o cliente não teria como acompanhar nem cancelar.
    saida_prevista = ((despacho or {}).get("saida_prevista")
                      or (contexto.get("saida") or {}).get("caminho_previsto"))
    if not task_key or not saida_prevista:
        raise HTTPException(
            status_code=503,
            detail=(f"'execucao.enfileirar' devolveu {despacho!r} e o destino não pôde "
                    "ser resolvido; o contrato combina em {'task_key': str} mais o "
                    "caminho de saída. Sem adaptação silenciosa: conciliar com o "
                    "pacote C."))

    aviso_registro = _gravar_registro_ultimo(pedido, task_key, saida_prevista)

    resposta = {"ok": True, "status": "pending",
                "task_key": task_key, "saida_prevista": saida_prevista,
                # Alias do §6 do plano (output_path_previsto) para consumidores
                # que seguiram o plano à letra; mesmo valor de saida_prevista.
                "output_path_previsto": saida_prevista,
                "chave_tarefa": pedido.chave_tarefa,
                "acompanhamento": "GET /api/tasks (aba Tarefas) ou GET .../render/ultimo",
                "cancelamento": f"POST /api/task/{task_key}/cancel"}
    if aviso_registro:
        resposta["aviso_registro"] = aviso_registro
    return resposta


def _caminho_registro_ultimo(timeline_id: int) -> "Path":
    """Arquivo .ultimo_<id>.json na MESMA pasta configurada como destino.

    JSON simples de propósito (decisão da tarefa): resultado de último render
    não merece tabela nova no banco. Enquanto o pacote C não persiste resultado
    próprio, este registro guarda o último ENFILEIRAMENTO (parâmetros + task_key
    + saída prevista); o estado vivo vem do TASK_MANAGER na leitura.
    """
    from src.config import CONFIG
    from src.services.settings_service import SettingsService
    pasta = Path(str(SettingsService.get_settings().get("render.output_dir")
                     or "data/exports/renders"))
    if not pasta.is_absolute():
        pasta = CONFIG.BASE_DIR / pasta
    return pasta / f".ultimo_{int(timeline_id)}.json"


def _gravar_registro_ultimo(pedido: "modelo_render.Pedido", task_key: str,
                            saida_prevista: str) -> Optional[str]:
    """Grava o registro do enfileiramento. Falha de disco NÃO derruba o render:
    o trabalho já está na fila; devolve o aviso para a resposta em vez de 500.
    """
    registro = {
        "timeline_id": pedido.timeline_id,
        "task_key": task_key,
        "saida_prevista": saida_prevista,
        "kind": pedido.kind,
        "preset": pedido.preset,
        "faixa": {"modo": pedido.faixa.modo,
                  "inicio_s": pedido.faixa.inicio_s,
                  "fim_s": pedido.faixa.fim_s},
        "escopo": {"categorias": pedido.escopo.categorias,
                   "pistas": pedido.escopo.pistas},
        "overrides": pedido.overrides,
        "allow_proxy_fallback": pedido.permitir_fallback_proxy,
        "use_proxies": pedido.usar_proxies,
        "pos": {"abrir_pasta": pedido.pos.abrir_pasta,
                "copiar_caminho": pedido.pos.copiar_caminho,
                "salvar_como": pedido.pos.salvar_como,
                "ingerir": pedido.pos.ingerir},
        "enfileirado_em": datetime.now().isoformat(timespec="seconds"),
        "fonte": "pacote-d",
    }
    try:
        caminho = _caminho_registro_ultimo(pedido.timeline_id)
        caminho.parent.mkdir(parents=True, exist_ok=True)
        caminho.write_text(json.dumps(registro, ensure_ascii=False, indent=2),
                           encoding="utf-8")
    except OSError as err:
        print(f"[RenderVideo] Aviso: registro .ultimo_{pedido.timeline_id}.json nao "
              f"gravado ({type(err).__name__}: {err})")
        return f"Registro local não gravado ({err}); o render continua normalmente."
    return None


@router.get("/api/timeline/{timeline_id}/render/ultimo")
def ultimo_render_timeline(timeline_id: int):
    """Resultado do último render, para o modal reabrir com estado.

    Combina três fontes, sem tabela nova no banco:
      1. registro local .ultimo_<id>.json (parâmetros do último enfileiramento);
      2. estado vivo do TASK_MANAGER pela chave render_timeline_<id> (morre ao
         reiniciar o servidor);
      3. stat do arquivo previsto (existência, tamanho, data), que sobrevive.
    404 só quando NENHUMA das três sabe algo desta timeline.
    """
    registro = None
    try:
        caminho = _caminho_registro_ultimo(timeline_id)
        if caminho.exists():
            registro = json.loads(caminho.read_text(encoding="utf-8"))
    except (OSError, ValueError) as err:
        print(f"[RenderVideo] Aviso: registro .ultimo_{timeline_id}.json ilegivel "
              f"({type(err).__name__}: {err})")

    task_key = (registro or {}).get("task_key") or f"render_timeline_{timeline_id}"
    progresso = TASK_MANAGER.get_progress().get(task_key)

    arquivo = None
    previsto = (registro or {}).get("saida_prevista")
    if previsto:
        previsto_path = Path(previsto)
        arquivo = {"path": previsto, "existe": previsto_path.exists()}
        if arquivo["existe"]:
            try:
                stat = previsto_path.stat()
                arquivo["tamanho_bytes"] = stat.st_size
                arquivo["modificado_em"] = datetime.fromtimestamp(
                    stat.st_mtime).isoformat(timespec="seconds")
            except OSError as err:
                arquivo["erro_stat"] = str(err)

    if registro is None and progresso is None and not (arquivo and arquivo["existe"]):
        raise HTTPException(
            status_code=404,
            detail=f"Nenhum render encontrado para a timeline {timeline_id} "
                   "(sem registro local, sem tarefa viva e sem arquivo na saída prevista).")

    if progresso:
        estado = progresso.get("status")
    elif arquivo and arquivo.get("existe"):
        # Servidor reiniciou entre o render e esta consulta: o TASK_MANAGER não
        # lembra mais, mas o arquivo está lá. Não afirmamos 'finished' -- só o
        # que a evidência permite.
        estado = "arquivo_presente_sem_registro_de_tarefa"
    else:
        estado = "desconhecido"

    tamanho_mb = None
    if arquivo and "tamanho_bytes" in arquivo:
        tamanho_mb = round(arquivo["tamanho_bytes"] / (1024 * 1024), 1)

    receipt_path = None
    recibo_dados = None
    if previsto:
        try:
            cand_recibo = Path(f"{previsto}.receipt.json")
            if cand_recibo.is_file():
                receipt_path = str(cand_recibo)
                recibo_dados = json.loads(cand_recibo.read_text(encoding="utf-8"))
        except Exception:
            recibo_dados = None

    return {
        "ok": True,
        "timeline_id": timeline_id,
        "estado": estado,
        "registro": registro,
        "tarefa": progresso,
        "arquivo": arquivo,
        "output_path": previsto,
        "tamanho_mb": tamanho_mb,
        "receipt_path": receipt_path,
        "recibo": recibo_dados,
        "fonte": "registro_local(.ultimo_.json) + TASK_MANAGER + stat do arquivo",
    }


class RevelarRenderPayload(BaseModel):
    """Caminho de um arquivo renderizado a revelar no gerenciador de arquivos."""
    caminho: str


@router.post("/api/render/revelar", dependencies=[Depends(require_local_auth)])
def revelar_render(payload: RevelarRenderPayload):
    """Abre o gerenciador de arquivos com o arquivo renderizado SELECIONADO.

    Existe porque o navegador nao pode abrir pasta do sistema, e o checkbox
    "abrir pasta" do painel de exportacao nao tinha ninguem do outro lado: ficava
    marcado e nao acontecia nada.

    GUARDA DE CAMINHO: so revela arquivo dentro da pasta de renders configurada
    (render.output_dir) ou de EXPORTS_DIR. Sem isso a rota viraria um "abra
    qualquer caminho desta maquina" acessivel por HTTP -- o pedido chega do
    navegador e nao ha por que confiar nele.
    """
    alvo = Path(str(payload.caminho or "")).expanduser()
    try:
        alvo = alvo.resolve(strict=True)
    except (OSError, RuntimeError):
        raise HTTPException(status_code=404, detail="Arquivo nao encontrado.")
    if not alvo.is_file():
        raise HTTPException(status_code=404, detail="O caminho nao e um arquivo.")

    permitidas = []
    for base in (_dir_renders_configurado(), CONFIG.EXPORTS_DIR):
        if not base:
            continue
        try:
            permitidas.append(Path(base).expanduser().resolve())
        except (OSError, RuntimeError):
            continue
    if not any(alvo == raiz or raiz in alvo.parents for raiz in permitidas):
        raise HTTPException(
            status_code=403,
            detail=("Fora das pastas de exportacao permitidas. Esta rota so revela "
                    "arquivos gerados pelo proprio render."))

    try:
        if os.name == "nt":
            # /select, deixa o arquivo JA destacado na janela; abrir so a pasta
            # obrigaria o usuario a cacar o arquivo no meio dos outros renders.
            subprocess.Popen(["explorer", "/select,", str(alvo)])
        elif sys.platform == "darwin":
            subprocess.Popen(["open", "-R", str(alvo)])
        elif shutil.which("xdg-open"):
            subprocess.Popen(["xdg-open", str(alvo.parent)])
        else:
            return {
                "status": "unsupported",
                "revelado": str(alvo),
                "mensagem": "Servidor em execução em ambiente headless/Docker sem gerenciador de janelas desktop."
            }
    except OSError as e:
        raise HTTPException(status_code=500,
                            detail=f"Nao consegui abrir o gerenciador de arquivos: {e}")
    return {"status": "ok", "revelado": str(alvo)}


def _dir_renders_configurado():
    """Pasta de saida dos renders (configuracao), tolerante a ausencia do motor."""
    try:
        from src.services.settings_service import SettingsService
        valor = SettingsService.get_settings(None).get("render.output_dir")
        if valor:
            bruto = Path(str(valor))
            return bruto if bruto.is_absolute() else (CONFIG.BASE_DIR / bruto)
    except Exception:
        pass
    return CONFIG.EXPORTS_DIR / "renders"
