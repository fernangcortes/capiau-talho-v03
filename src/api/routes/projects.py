"""Roteador FastAPI para gerenciamento de Projetos e Documentos de Contexto."""
import os
import re
import zipfile
import shutil
import tempfile
import json
from datetime import datetime
from difflib import SequenceMatcher
from pathlib import Path
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Query
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask
import sqlite3

from src.config import CONFIG
from src.api.dependencies import get_db_conn
from src.api.security import (
    get_max_doc_upload_bytes,
    get_max_import_zip_bytes,
    read_upload_bounded,
    require_local_auth,
    safe_extract_zip,
    stream_upload_to_file,
    validate_upload_filename,
)
from src.api.schemas import (
    ProjectCreate,
    ProjectDriveLinkUpdate,
    ProjectObjetivoUpdate,
    ProjectExportOptions,
    OnboardingChatPayload,
    OnboardingApiKeyPayload,
)
from src.db.repositories.projects import ProjectRepository
from src.services.sync import SyncService
from src.services.settings_service import SettingsService
from src.search.semantic import SemanticSearch

router = APIRouter(tags=["Projects"])

@router.post("/api/projects")
def create_project(project: ProjectCreate, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Cria um novo projeto de documentário ou making of."""
    try:
        project_id = ProjectRepository.create(conn, project.name, project.description)
        conn.commit()
        return {"status": "success", "project_id": project_id}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.get("/api/projects")
def list_projects(conn: sqlite3.Connection = Depends(get_db_conn)):
    """Retorna uma lista com todos os projetos cadastrados."""
    return ProjectRepository.list_all(conn)

@router.delete("/api/projects/{project_id}")
def remove_project(project_id: int, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Deleta um projeto e todas as suas mídias associadas no SQLite (em cascata)."""
    try:
        ProjectRepository.delete(conn, project_id)
        conn.commit()
        return {"status": "success", "message": f"Projeto {project_id} deletado com sucesso."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.put("/api/project/{project_id}/objetivo")
def update_objetivo(project_id: int, payload: ProjectObjetivoUpdate, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Objetivo do projeto (ex.: 'making of do longa MONSTRO'). A triagem e a Laya leem
    isto: a mesma cena vale diferente num filme e no making of dele."""
    objetivo = payload.objetivo.strip()
    cur = conn.execute("UPDATE project SET objetivo = ? WHERE id = ?", (objetivo or None, project_id))
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Projeto não encontrado.")
    conn.commit()
    return {"status": "success", "id": project_id, "objetivo": objetivo}

@router.put("/api/project/{project_id}/drive-link")
def update_drive_link(project_id: int, payload: ProjectDriveLinkUpdate, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Atualiza o link do Google Drive de referência do projeto."""
    try:
        ProjectRepository.update_drive_link(conn, project_id, payload.drive_link)
        conn.commit()
        return {"status": "success", "message": "Link do Drive atualizado."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

def _sanitize_export_project_name(name: Optional[str], project_id: int) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "_", (name or "").strip().lower()).strip("_-")
    return cleaned[:80] or f"projeto_{project_id}"


@router.post("/api/project/{project_id}/export")
def export_project(project_id: int, options: ProjectExportOptions):
    """Agrupa metadados e arquivos de mídia do projeto em um arquivo ZIP para download."""
    data = SyncService.get_project_all_data(project_id)
    if not data or not data.get("project"):
        raise HTTPException(status_code=404, detail="Projeto não encontrado.")

    safe_name = _sanitize_export_project_name(data["project"].get("name"), project_id)
    temp_dir = tempfile.mkdtemp(prefix="capiau_proj_export_")
    zip_filename = f"capiau_export_{safe_name}_{project_id}.zip"
    zip_path = Path(temp_dir) / zip_filename

    try:
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zip_file:
            # 1. Metadados do banco SQLite e Qdrant
            metadata_json = json.dumps(data, indent=2, ensure_ascii=False, default=str)
            zip_file.writestr("metadata.json", metadata_json)

            # 2. Proxies de vídeo
            if options.include_proxies:
                for v in data.get("videos", []):
                    proxy_name = f"proxy_vid_{v['id']}.mp4"
                    path = CONFIG.PROXIES_DIR / proxy_name
                    if path.exists():
                        zip_file.write(path, f"proxies/{proxy_name}")

            # 3. Proxies de foto
            if options.include_photos:
                for p in data.get("photos", []):
                    proxy_photo_name = f"proxy_photo_{p['id']}.webp"
                    path = CONFIG.PROXIES_DIR / "photos" / proxy_photo_name
                    if path.exists():
                        zip_file.write(path, f"proxies/photos/{proxy_photo_name}")

            # 4. Documentos de contexto originais
            if options.include_docs:
                for doc in data.get("production_docs", []):
                    if doc.get("filepath"):
                        doc_path = Path(doc["filepath"])
                        if doc_path.exists():
                            zip_file.write(doc_path, f"docs/{doc_path.name}")

        return FileResponse(
            path=str(zip_path),
            filename=zip_filename,
            media_type="application/zip",
            background=BackgroundTask(shutil.rmtree, temp_dir, ignore_errors=True),
        )
    except HTTPException:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise
    except Exception as e:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Erro ao exportar projeto: {str(e)}")


@router.post("/api/project/import")
async def import_project(file: UploadFile = File(...)):
    """Recebe um ZIP exportado e reconstrói o projeto, mídias e índices vetoriais."""
    validate_upload_filename(file.filename, allowed_exts={".zip"})

    temp_dir = Path(tempfile.mkdtemp(prefix="capiau_proj_import_"))
    zip_path = temp_dir / "imported.zip"
    staging_dir = temp_dir / "extracted"

    try:
        max_zip_bytes = get_max_import_zip_bytes()
        await stream_upload_to_file(
            file,
            zip_path,
            max_bytes=max_zip_bytes,
            label="pacote ZIP de projeto",
        )

        safe_extract_zip(zip_path, staging_dir)

        metadata_path = staging_dir / "metadata.json"
        if not metadata_path.is_file():
            raise HTTPException(status_code=400, detail="ZIP inválido: metadata.json ausente.")

        try:
            with open(metadata_path, "r", encoding="utf-8") as f:
                project_data = json.load(f)
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise HTTPException(status_code=400, detail="ZIP inválido: metadata.json não é um JSON válido.")

        if not isinstance(project_data, dict) or not isinstance(project_data.get("project"), dict):
            raise HTTPException(
                status_code=400,
                detail="ZIP inválido: metadata.json deve ser um objeto JSON contendo a chave 'project'.",
            )

        report = SyncService.import_project_package(
            project_data,
            staging_proxies_dir=staging_dir / "proxies",
        )

        return {
            "status": "success",
            "project_id": report["project_id"],
            "qdrant_status": report.get("qdrant_status", "ok"),
            "qdrant_errors": report.get("qdrant_errors", []),
            "warnings": report.get("warnings", []),
            "copied_files": report.get("copied_files", []),
            "message": "Projeto importado com sucesso.",
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Falha ao importar: {str(e)}")
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)

@router.post("/api/project/{project_id}/docs")
async def upload_document(
    project_id: int, doc_type: str = "other", replace_doc_id: Optional[int] = None,
    file: UploadFile = File(...), conn: sqlite3.Connection = Depends(get_db_conn)
):
    """Faz upload de um documento de roteiro/pauta e indexa no Qdrant.

    Dedupe (P1.2): recusa com 409 se bytes ou conteúdo já existem no projeto; se o texto
    é muito parecido (mas não idêntico) a um doc existente, sugere substituição — o
    cliente reenvia com replace_doc_id para apagar a versão antiga (vetores + linha)
    antes de indexar a nova.
    """
    filename = validate_upload_filename(
        file.filename,
        allowed_exts={".txt", ".fountain", ".fdx", ".pdf"},
    )
    if doc_type not in ("script", "outline", "notes", "credits", "other"):
        raise HTTPException(
            status_code=400,
            detail="doc_type inválido (use 'script', 'outline', 'notes', 'credits' ou 'other').",
        )
    max_doc_bytes = get_max_doc_upload_bytes()
    file_bytes = await read_upload_bounded(file, max_bytes=max_doc_bytes, label="documento")
    content = ""
    ext = Path(filename).suffix.lower()
    
    if ext in [".txt", ".fountain"]:
        try:
            content = file_bytes.decode("utf-8")
        except UnicodeDecodeError:
            content = file_bytes.decode("latin-1", errors="ignore")
    elif ext == ".fdx":
        try:
            import xml.etree.ElementTree as ET
            root = ET.fromstring(file_bytes)
            paragraphs = []
            for p in root.findall(".//Paragraph"):
                text_elems = p.findall(".//Text")
                text = "".join([t.text for t in text_elems if t.text])
                ptype = p.attrib.get("Type", "")
                if text.strip():
                    paragraphs.append(f"{ptype.upper()}: {text.strip()}" if ptype else text.strip())
            content = "\n\n".join(paragraphs)
            if not content.strip():
                content = file_bytes.decode("utf-8", errors="ignore")
        except Exception:
            content = file_bytes.decode("utf-8", errors="ignore")
    elif ext == ".pdf":
        try:
            import pypdf
            from io import BytesIO
            reader = pypdf.PdfReader(BytesIO(file_bytes))
            pages_text = []
            for page in reader.pages:
                text = page.extract_text()
                if text:
                    pages_text.append(text)
            content = "\n\n".join(pages_text)
        except ImportError:
            raise HTTPException(status_code=400, detail="Instale a biblioteca 'pypdf' para processar PDFs.")
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Erro ao processar PDF: {str(e)}")
    else:
        raise HTTPException(status_code=400, detail="Formato não suportado. Use .txt, .fountain, .fdx ou .pdf.")

    if not content.strip():
        raise HTTPException(status_code=400, detail="O documento enviado está vazio.")

    byte_hash = ProjectRepository.hash_doc_bytes(file_bytes)
    content_hash = ProjectRepository.hash_doc_content(content)

    if replace_doc_id is not None:
        if not ProjectRepository.document_belongs_to_project(conn, project_id, replace_doc_id):
            raise HTTPException(status_code=404, detail=f"Documento {replace_doc_id} não encontrado neste projeto.")
        SemanticSearch.get_instance().delete_production_doc_vectors(project_id, replace_doc_id)
        ProjectRepository.delete_document(conn, replace_doc_id)
        conn.commit()
    else:
        existing_identical = ProjectRepository.find_document_by_byte_hash(conn, project_id, byte_hash)
        if existing_identical:
            raise HTTPException(status_code=409, detail={
                "reason": "identical",
                "existing_id": existing_identical["id"],
                "existing_filename": existing_identical["filename"],
                "message": f"Este arquivo já foi enviado (documento \"{existing_identical['filename']}\", id {existing_identical['id']}).",
            })

        existing_same_content = ProjectRepository.find_document_by_content_hash(conn, project_id, content_hash)
        if existing_same_content:
            raise HTTPException(status_code=409, detail={
                "reason": "same_content",
                "existing_id": existing_same_content["id"],
                "existing_filename": existing_same_content["filename"],
                "message": f"O mesmo conteúdo já está cadastrado em outro formato (documento \"{existing_same_content['filename']}\", id {existing_same_content['id']}).",
            })

        similarity_threshold = SettingsService.get_settings(project_id).get("docs.version_similarity_threshold")
        normalized_new = re.sub(r"\s+", " ", content.lower()).strip()
        best_match, best_ratio = None, 0.0
        for other in ProjectRepository.list_documents_for_similarity(conn, project_id):
            normalized_other = re.sub(r"\s+", " ", (other["content"] or "").lower()).strip()
            if not normalized_other:
                continue
            ratio = SequenceMatcher(None, normalized_new, normalized_other).quick_ratio()
            if ratio > best_ratio:
                best_match, best_ratio = other, ratio
        if best_match and best_ratio >= similarity_threshold:
            raise HTTPException(status_code=409, detail={
                "reason": "near_version",
                "existing_id": best_match["id"],
                "existing_filename": best_match["filename"],
                "similarity": round(best_ratio, 3),
                "message": f"Parece uma nova versão de \"{best_match['filename']}\" (id {best_match['id']}, {best_ratio*100:.0f}% parecido). Reenvie com replace_doc_id={best_match['id']} para substituir.",
            })

    try:
        doc_id = ProjectRepository.add_document(
            conn, project_id, filename, None, content, doc_type,
            byte_hash=byte_hash, content_hash=content_hash
        )
        conn.commit()

        # Indexa conteúdo no Qdrant
        search_engine = SemanticSearch.get_instance()
        search_engine.index_production_doc(project_id, doc_id, filename, content)

        return {"status": "success", "doc_id": doc_id, "filename": filename, "message": "Documento indexado com sucesso."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.get("/api/project/{project_id}/docs")
def list_documents(project_id: int, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Retorna a lista de documentos de contexto cadastrados do projeto."""
    return ProjectRepository.list_documents(conn, project_id)


def _locate_scene_offsets(content: str, filename: str, scenes: list) -> list:
    """Calcula char_start e char_end de cada cena no texto do documento."""
    if not scenes:
        return []
    content = content or ""
    anchors = []
    if content:
        try:
            from src.services.script_format import detect_structure
            report = detect_structure(content, filename=filename or "", allow_llm=False)
            anchors = report.anchors or []
        except Exception:
            anchors = []

    def _anchor_heading_span(anchor: dict, scene_heading: Optional[str]) -> tuple:
        start = anchor.get("start")
        if start is None or start < 0 or start >= len(content):
            return None, None
        line_end = content.find("\n", start)
        if line_end == -1:
            line_end = len(content)
        line_text = content[start:line_end]
        target = (scene_heading or anchor.get("heading") or "").strip()
        if target:
            m = re.search(re.escape(target), line_text, re.IGNORECASE)
            if m:
                return start + m.start(), start + m.end()
        stripped = line_text.strip()
        if stripped:
            lead = len(line_text) - len(line_text.lstrip())
            return start + lead, start + lead + len(stripped)
        return start, line_end

    anchors_by_num = {a["number"]: a for a in anchors if a.get("number") is not None}
    used_anchor_starts = set()
    content_lower = content.lower()
    fallback_cursor = 0

    enriched = []
    for s in scenes:
        heading = s.get("heading") or ""
        heading_norm = heading.strip().lower()
        char_start, char_end = None, None

        matched_anchor = None
        num = s.get("number")
        if num in anchors_by_num:
            cand = anchors_by_num[num]
            cand_heading = (cand.get("heading") or "").strip().lower()
            if (
                not heading_norm
                or not cand_heading
                or heading_norm == cand_heading
                or heading_norm in cand_heading
                or cand_heading in heading_norm
            ):
                matched_anchor = cand

        if matched_anchor is None and heading_norm:
            for a in anchors:
                if a.get("start") in used_anchor_starts:
                    continue
                a_heading = (a.get("heading") or "").strip().lower()
                if a_heading == heading_norm or (
                    a_heading and (heading_norm in a_heading or a_heading in heading_norm)
                ):
                    matched_anchor = a
                    break

        if matched_anchor is not None:
            used_anchor_starts.add(matched_anchor.get("start"))
            char_start, char_end = _anchor_heading_span(matched_anchor, heading)
            if char_end is not None:
                fallback_cursor = max(fallback_cursor, char_end)
        elif heading_norm and content:
            idx = content_lower.find(heading_norm, fallback_cursor)
            if idx == -1:
                idx = content_lower.find(heading_norm)
            if idx != -1:
                char_start = idx
                char_end = idx + len(heading.strip())
                fallback_cursor = char_end

        enriched.append({
            "id": s["id"],
            "number": s["number"],
            "heading": s.get("heading"),
            "synopsis": s.get("synopsis"),
            "location": s.get("location"),
            "status": s.get("status"),
            "char_start": char_start,
            "char_end": char_end,
        })
    return enriched


@router.get("/api/docs/{doc_id}")
def get_document(doc_id: int, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Retorna o texto completo de um documento de produção e suas cenas ancoradas."""
    doc = ProjectRepository.get_document(conn, doc_id)
    if not doc:
        raise HTTPException(status_code=404, detail=f"Documento {doc_id} não encontrado.")
    from src.db.repositories.scenes import SceneRepository
    scenes = SceneRepository.list_scenes(conn, doc["project_id"], doc_id=doc_id)
    return {
        "id": doc["id"],
        "project_id": doc["project_id"],
        "filename": doc["filename"],
        "doc_type": doc["doc_type"],
        "content": doc["content"],
        "content_hash": doc["content_hash"],
        "created_at": doc["created_at"],
        "scenes": _locate_scene_offsets(doc.get("content") or "", doc.get("filename") or "", scenes),
    }

# ── Fontes enviadas pelo usuário (títulos) ──────────────────────────────────
# Guardadas em data/fontes/<projeto>/: o editor as registra ao abrir o projeto e o
# render de títulos (outro navegador) as carrega do mesmo lugar.

def _fonte_publica(project_id: int, f: dict) -> dict:
    from urllib.parse import quote
    return {"familia": f["familia"], "arquivo": f["arquivo"], "tamanho": f["tamanho"],
            "url": f"/api/project/{project_id}/fonts/{quote(f['arquivo'])}?v={int(f['mtime'])}"}


@router.get("/api/project/{project_id}/fonts")
def list_project_fonts(project_id: int):
    """Fontes enviadas para o projeto: [{familia, arquivo, tamanho, url}]."""
    from src.services import fontes_projeto
    return [_fonte_publica(project_id, f) for f in fontes_projeto.listar(project_id)]


@router.post("/api/project/{project_id}/fonts")
async def upload_project_font(project_id: int, file: UploadFile = File(...)):
    """Guarda um arquivo de fonte (.ttf/.otf/.woff/.woff2) no projeto."""
    from src.services import fontes_projeto
    dados = await file.read(fontes_projeto.TAMANHO_MAXIMO + 1)
    try:
        f = fontes_projeto.salvar(project_id, file.filename or "", dados)
    except fontes_projeto.FonteInvalida as e:
        raise HTTPException(status_code=400, detail=str(e))
    return _fonte_publica(project_id, f)


@router.get("/api/project/{project_id}/fonts/{arquivo}")
def get_project_font(project_id: int, arquivo: str):
    from src.services import fontes_projeto
    alvo = fontes_projeto.caminho(project_id, arquivo)
    if alvo is None:
        raise HTTPException(status_code=404, detail="Fonte não encontrada neste projeto.")
    tipos = {".ttf": "font/ttf", ".otf": "font/otf", ".woff": "font/woff", ".woff2": "font/woff2"}
    return FileResponse(str(alvo), media_type=tipos.get(alvo.suffix.lower(), "application/octet-stream"))


@router.delete("/api/project/{project_id}/fonts/{arquivo}")
def remove_project_font(project_id: int, arquivo: str):
    from src.services import fontes_projeto
    if not fontes_projeto.remover(project_id, arquivo):
        raise HTTPException(status_code=404, detail="Fonte não encontrada neste projeto.")
    return {"status": "success"}

@router.delete("/api/docs/{doc_id}")
def remove_document(doc_id: int, project_id: int = Query(1), conn: sqlite3.Connection = Depends(get_db_conn)):
    """Remove um documento de contexto e limpa seus vetores associados."""
    try:
        search_engine = SemanticSearch.get_instance()
        search_engine.delete_production_doc_vectors(project_id, doc_id)
        
        ProjectRepository.delete_document(conn, doc_id)
        conn.commit()
        return {"status": "success", "message": f"Documento ID {doc_id} removido."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/api/project/backup-db", dependencies=[Depends(require_local_auth)])
def backup_database():
    """Faz backup consistente e versionado do arquivo de banco de dados SQLite para o S3."""
    from src.db.backup import create_consistent_sqlite_backup
    from src.services.s3_service import S3Service

    s3_service = S3Service.get_instance()
    if not s3_service.enabled:
        raise HTTPException(status_code=400, detail="Serviço S3 não está ativo ou configurado no .env.")

    db_path = CONFIG.DB_PATH
    if not db_path.exists():
        raise HTTPException(status_code=404, detail="Banco de dados local não encontrado.")

    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    s3_key = f"backups/capiau_backup_{stamp}.db"
    temp_dir = Path(tempfile.mkdtemp(prefix="capiau_db_backup_"))
    tmp_backup_path = temp_dir / f"capiau_backup_{stamp}.db"

    try:
        backup_info = create_consistent_sqlite_backup(db_path, tmp_backup_path)
        success = s3_service.upload_file(tmp_backup_path, s3_key)
        if not success:
            raise HTTPException(
                status_code=500,
                detail="Falha ao fazer upload do backup para o S3. Verifique as travas de limite.",
            )
        return {
            "status": "success",
            "message": "Backup do banco de dados concluído com sucesso para o S3.",
            "key": s3_key,
            "sha256": backup_info.get("sha256"),
            "size_bytes": backup_info.get("size_bytes"),
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Falha ao gerar backup consistente: {str(e)}")
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)

@router.get("/api/project/{project_id}/speakers")
def get_project_speakers(project_id: int, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Retorna lista consolidada de falantes e rostos rotulados do projeto."""
    from src.db.repositories.media import MediaRepository
    try:
        return MediaRepository.get_project_speakers_and_labeled_faces(conn, project_id)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/api/onboarding/chat", dependencies=[Depends(require_local_auth)])
def onboarding_chat(payload: OnboardingChatPayload):
    """Chat inteligente de onboarding com IA em nuvem ou inteligência especializada nativa."""
    from src.services.onboarding_agent import OnboardingAgentService
    try:
        return OnboardingAgentService.chat(
            message=payload.message,
            history=payload.history,
            current_project_name=payload.current_project_name,
            current_profile=payload.current_profile,
            custom_api_key=payload.custom_api_key,
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/api/onboarding/chat/stream", dependencies=[Depends(require_local_auth)])
def onboarding_chat_stream(payload: OnboardingChatPayload):
    """Mesmo chat de /api/onboarding/chat, com o texto chegando aos poucos (Server-Sent Events).

    Cada evento é uma linha `data: {json}`: start (modelo chamado), delta (trecho de texto) e
    done (resposta completa, no mesmo formato da rota sem streaming).
    """
    from fastapi.responses import StreamingResponse
    from src.services.onboarding_agent import OnboardingAgentService

    def events():
        try:
            for ev in OnboardingAgentService.chat_stream(
                message=payload.message,
                history=payload.history,
                current_project_name=payload.current_project_name,
                current_profile=payload.current_profile,
                custom_api_key=payload.custom_api_key,
            ):
                yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
        except Exception as e:
            yield f"data: {json.dumps({'type': 'error', 'detail': str(e)}, ensure_ascii=False)}\n\n"

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"X-Accel-Buffering": "no"})


@router.post("/api/onboarding/api-key", dependencies=[Depends(require_local_auth)])
def save_onboarding_api_key(payload: OnboardingApiKeyPayload, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Salva a chave de API fornecida no onboarding nas configurações globais."""
    from src.db.repositories.settings import SettingsRepository
    from src.services.settings_service import SettingsService
    target_key = "api.openrouter_key" if payload.provider.lower() == "openrouter" else "api.gemini_key"
    try:
        SettingsRepository.upsert_global(conn, target_key, payload.api_key.strip())
        conn.commit()
        SettingsService.invalidate()
        return {"ok": True, "status": "success", "provider": payload.provider, "message": f"Chave de API ({payload.provider}) salva com sucesso."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

