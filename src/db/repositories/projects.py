"""Repositório de acesso a dados para Projetos, Documentos de Apoio e Timelines."""
import sqlite3
import json
from typing import List, Dict, Any, Optional

_UNSET = object()

class ProjectRepository:
    @staticmethod
    def create(conn: sqlite3.Connection, name: str, description: str = "", drive_link: str = "") -> int:
        """Cria um novo projeto e retorna seu ID."""
        cursor = conn.cursor()
        cursor.execute(
            "INSERT INTO project (name, description, drive_link) VALUES (?, ?, ?)",
            (name, description, drive_link)
        )
        return cursor.lastrowid

    @staticmethod
    def list_all(conn: sqlite3.Connection) -> List[Dict[str, Any]]:
        """Retorna uma lista com todos os projetos cadastrados."""
        cursor = conn.cursor()
        cursor.execute("SELECT id, name, description, drive_link, created_at FROM project ORDER BY id DESC")
        return [dict(r) for r in cursor.fetchall()]

    @staticmethod
    def delete(conn: sqlite3.Connection, project_id: int) -> None:
        """Deleta um projeto pelo ID (chaves estrangeiras realizam cascateamento automático)."""
        conn.execute("DELETE FROM project WHERE id = ?", (project_id,))

    @staticmethod
    def update_drive_link(conn: sqlite3.Connection, project_id: int, link: str) -> None:
        """Atualiza o link do Google Drive de um projeto."""
        conn.execute("UPDATE project SET drive_link = ? WHERE id = ?", (link, project_id))

    @staticmethod
    def hash_doc_bytes(data: bytes) -> str:
        """SHA-256 completo dos bytes do arquivo enviado (dedupe de upload idêntico, P1.1).

        Diferente de compute_hash() de ingest.py (parcial/truncado para mídia grande):
        documentos de texto são pequenos, então o hash cobre o arquivo inteiro sem truncar.
        """
        import hashlib
        return hashlib.sha256(data).hexdigest()

    @staticmethod
    def hash_doc_content(content: str) -> str:
        """SHA-256 do texto normalizado (minúsculas + espaços colapsados) — reconhece o
        mesmo conteúdo mesmo vindo de formatos diferentes (ex: .txt vs .pdf do mesmo roteiro)."""
        import hashlib
        import re
        normalized = re.sub(r"\s+", " ", content.lower()).strip()
        return hashlib.sha256(normalized.encode("utf-8")).hexdigest()

    @staticmethod
    def add_document(
        conn: sqlite3.Connection, project_id: int, filename: str, filepath: Optional[str], content: str,
        doc_type: str = "other", byte_hash: Optional[str] = None, content_hash: Optional[str] = None
    ) -> int:
        """Insere um novo documento de contexto de produção no banco."""
        cursor = conn.cursor()
        cursor.execute("""
            INSERT INTO production_doc (project_id, filename, filepath, content, doc_type, byte_hash, content_hash)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (project_id, filename, filepath, content, doc_type, byte_hash, content_hash))
        return cursor.lastrowid

    @staticmethod
    def get_document(conn: sqlite3.Connection, doc_id: int) -> Optional[Dict[str, Any]]:
        """Busca um documento completo pelo ID (usado pela extração estruturada de roteiro, P2)."""
        cursor = conn.cursor()
        cursor.execute("""
            SELECT id, project_id, filename, filepath, content, doc_type, content_hash, created_at
            FROM production_doc WHERE id = ?
        """, (doc_id,))
        row = cursor.fetchone()
        return dict(row) if row else None

    @staticmethod
    def list_documents(conn: sqlite3.Connection, project_id: int) -> List[Dict[str, Any]]:
        """Lista os documentos de contexto associados ao projeto."""
        cursor = conn.cursor()
        cursor.execute("""
            SELECT id, project_id, filename, filepath, content, doc_type, created_at
            FROM production_doc
            WHERE project_id = ?
            ORDER BY id DESC
        """, (project_id,))
        return [dict(r) for r in cursor.fetchall()]

    @staticmethod
    def find_document_by_byte_hash(conn: sqlite3.Connection, project_id: int, byte_hash: str) -> Optional[Dict[str, Any]]:
        """Busca um doc do projeto com bytes idênticos (upload exato repetido)."""
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id, filename FROM production_doc WHERE project_id = ? AND byte_hash = ?",
            (project_id, byte_hash)
        )
        row = cursor.fetchone()
        return dict(row) if row else None

    @staticmethod
    def find_document_by_content_hash(conn: sqlite3.Connection, project_id: int, content_hash: str) -> Optional[Dict[str, Any]]:
        """Busca um doc do projeto com o mesmo texto normalizado (mesmo conteúdo, outro formato)."""
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id, filename FROM production_doc WHERE project_id = ? AND content_hash = ?",
            (project_id, content_hash)
        )
        row = cursor.fetchone()
        return dict(row) if row else None

    @staticmethod
    def document_belongs_to_project(conn: sqlite3.Connection, project_id: int, doc_id: int) -> bool:
        """Confere se um doc pertence ao projeto (usado antes de substituir uma versão, P1.2)."""
        cursor = conn.cursor()
        cursor.execute("SELECT 1 FROM production_doc WHERE id = ? AND project_id = ?", (doc_id, project_id))
        return cursor.fetchone() is not None

    @staticmethod
    def list_documents_for_similarity(conn: sqlite3.Connection, project_id: int) -> List[Dict[str, Any]]:
        """Retorna id, filename, content de todos os docs do projeto — usado para checar
        similaridade de texto contra versões existentes no upload (P1.2)."""
        cursor = conn.cursor()
        cursor.execute("SELECT id, filename, content FROM production_doc WHERE project_id = ?", (project_id,))
        return [dict(r) for r in cursor.fetchall()]

    @staticmethod
    def delete_document(conn: sqlite3.Connection, doc_id: int) -> None:
        """Deleta um documento pelo ID."""
        conn.execute("DELETE FROM production_doc WHERE id = ?", (doc_id,))

    # Trilhas padrão para timelines legadas (v1) e novas sem definição explícita
    DEFAULT_TRACKS = [
        {"id": "AI", "name": "IA — Sugestões", "kind": "ai", "order": 0, "volume": 1.0, "muted": False, "locked": True, "sync_locked": False, "magnetic": False},
        {"id": "V2", "name": "B-Roll", "kind": "video", "order": 1, "volume": 1.0, "muted": False, "locked": False, "sync_locked": True, "magnetic": False},
        {"id": "V1", "name": "Falas", "kind": "video", "order": 2, "volume": 1.0, "muted": False, "locked": False, "sync_locked": True, "magnetic": True},
        {"id": "A1", "name": "Áudio Falas", "kind": "audio", "order": 3, "volume": 1.0, "muted": False, "locked": False, "sync_locked": True, "magnetic": False},
        {"id": "A2", "name": "Áudio B-Roll", "kind": "audio", "order": 4, "volume": 1.0, "muted": False, "locked": False, "sync_locked": True, "magnetic": False},
    ]

    @staticmethod
    def save_timeline(
        conn: sqlite3.Connection,
        project_id: int,
        name: str,
        description: str,
        cuts: List[Dict[str, Any]],
        tracks: Optional[List[Dict[str, Any]]] = None,
        fps: float = 24.0,
        width: Optional[int] = 1920,
        height: Optional[int] = 1080,
        kind: str = "sequence",
        parent_timeline_id: Optional[int] = None,
        is_open: bool = False,
        tab_order: int = 0,
        is_active: bool = False,
        ui_state_json: Optional[str] = None,
    ) -> int:
        """Salva uma timeline no formato v2 multipista (tracks + clips com posição absoluta)."""
        payload = {
            "version": 2,
            "fps": fps,
            "width": width,
            "height": height,
            "tracks": tracks if tracks else ProjectRepository.DEFAULT_TRACKS,
            "clips": cuts
        }
        active_flag = int(bool(is_active))
        open_flag = 1 if active_flag else int(bool(is_open))
        cursor = conn.cursor()
        if active_flag:
            cursor.execute(
                "UPDATE timeline SET is_active = 0 WHERE project_id = ? AND is_active = 1",
                (project_id,),
            )
        cursor.execute("""
            INSERT INTO timeline (
                project_id, name, description, sequence_json,
                kind, parent_timeline_id, is_open, tab_order, is_active, ui_state_json, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        """, (
            project_id,
            name,
            description,
            json.dumps(payload),
            kind,
            parent_timeline_id,
            open_flag,
            int(tab_order),
            active_flag,
            ui_state_json,
        ))
        return cursor.lastrowid

    @staticmethod
    def list_timelines(
        conn: sqlite3.Connection,
        project_id: int,
        *,
        open_only: bool = False,
        include_sequence: bool = False,
    ) -> List[Dict[str, Any]]:
        """Retorna timelines cadastradas em um projeto (todas ou apenas abas abertas).

        Inclui `clip_count` para o diálogo de exportação poder mostrar o que sai em
        cada arquivo e, na lista completa, duração, clipes offline e miniatura das
        pistas (painel Abrir timeline). Quando `open_only=True`, ordena por `tab_order ASC, id ASC`.
        Quando `include_sequence=True`, inclui o dict `sequence` normalizado v2.
        """
        cursor = conn.cursor()
        if open_only:
            cursor.execute("""
                SELECT id, project_id, name, description, kind, parent_timeline_id,
                       is_open, tab_order, is_active, ui_state_json,
                       created_at, updated_at, sequence_json
                FROM timeline
                WHERE project_id = ? AND is_open = 1
                ORDER BY tab_order ASC, id ASC
            """, (project_id,))
        else:
            cursor.execute("""
                SELECT id, project_id, name, description, kind, parent_timeline_id,
                       is_open, tab_order, is_active, ui_state_json,
                       created_at, updated_at, sequence_json
                FROM timeline
                WHERE project_id = ?
                ORDER BY id DESC
            """, (project_id,))

        timelines = []
        for row in cursor.fetchall():
            item = dict(row)
            raw = item.pop("sequence_json", None)
            item["clip_count"] = ProjectRepository._count_clips(raw)
            if not open_only:
                item.update(ProjectRepository._resumo_listagem(raw))
            if include_sequence:
                try:
                    item["sequence"] = ProjectRepository.parse_sequence(raw) if raw else {
                        "version": 2,
                        "fps": 24.0,
                        "tracks": ProjectRepository.DEFAULT_TRACKS,
                        "clips": [],
                    }
                except Exception:
                    item["sequence"] = {
                        "version": 2,
                        "fps": 24.0,
                        "tracks": ProjectRepository.DEFAULT_TRACKS,
                        "clips": [],
                    }
            timelines.append(item)
        return timelines

    @staticmethod
    def _resumo_listagem(sequence_json: Optional[str]) -> Dict[str, Any]:
        """Duração, clipes offline e miniatura para o painel Abrir timeline (nunca levanta)."""
        from src.services.timeline_resumo import resumir_sequencia
        try:
            return resumir_sequencia(ProjectRepository.parse_sequence(sequence_json))
        except Exception:
            return {"duracao_s": 0.0, "offline_count": 0, "miniatura": []}

    @staticmethod
    def _count_clips(sequence_json: Optional[str]) -> int:
        """Conta os clipes de um sequence_json em qualquer versão, sem nunca levantar.

        v1 é uma lista simples de cortes; v2 é um dict com a lista em 'clips'. Contagem
        é informação de tela: um JSON corrompido devolve 0 em vez de derrubar a listagem.
        """
        if not sequence_json:
            return 0
        try:
            data = json.loads(sequence_json)
        except (ValueError, TypeError):
            return 0
        if isinstance(data, dict):
            clips = data.get("clips")
            return len(clips) if isinstance(clips, list) else 0
        if isinstance(data, list):
            return len(data)
        return 0

    @staticmethod
    def parse_sequence(sequence_json: str) -> Dict[str, Any]:
        """Interpreta o sequence_json em qualquer versão e normaliza para o formato v2.

        v1 (legado): lista simples [{video_id, in, out, track}] — posições são
        reconstruídas sequencialmente por trilha.
        v2: {version: 2, fps, tracks: [...], clips: [{..., timeline_start}]}
        """
        data = json.loads(sequence_json)

        if isinstance(data, dict) and data.get("version") == 2:
            data.setdefault("tracks", ProjectRepository.DEFAULT_TRACKS)
            data.setdefault("clips", [])
            data.setdefault("fps", 24.0)
            return data

        # Migração v1 → v2: layout sequencial por trilha
        clips = []
        track_cursor: Dict[str, float] = {}
        for cut in (data if isinstance(data, list) else []):
            track = cut.get("track", "V1")
            in_s = float(cut.get("in", 0.0))
            out_s = float(cut.get("out", 0.0))
            start = track_cursor.get(track, 0.0)
            novo = {
                "type": cut.get("type", "video"),
                "video_id": cut.get("video_id"),
                "photo_id": cut.get("photo_id"),
                "in": in_s,
                "out": out_s,
                "track": track,
                "timeline_start": start
            }
            # A migracao monta um dicionario NOVO, entao tudo que nao for copiado
            # aqui e perdido em silencio. effects carrega os ajustes de audio e
            # video do clipe (inclusive o ponteiro audio_render, que o export usa
            # para trocar a referencia de midia); link_id e o que amarra o clipe de
            # audio ao de video. Sem estas duas linhas, uma timeline v1 perde os
            # dois na primeira leitura.
            for chave, val in cut.items():
                if chave not in novo and val is not None:
                    novo[chave] = val
            clips.append(novo)
            track_cursor[track] = start + (out_s - in_s)

        return {
            "version": 2,
            "fps": 24.0,
            "tracks": ProjectRepository.DEFAULT_TRACKS,
            "clips": clips
        }

    @staticmethod
    def get_timeline(conn: sqlite3.Connection, timeline_id: int) -> Optional[Dict[str, Any]]:
        """Retorna os dados detalhados e cortes de uma timeline pelo ID (normalizado para v2)."""
        cursor = conn.cursor()
        cursor.execute("""
            SELECT id, project_id, name, description, kind, parent_timeline_id,
                   is_open, tab_order, is_active, ui_state_json,
                   created_at, updated_at, sequence_json
            FROM timeline
            WHERE id = ?
        """, (timeline_id,))
        row = cursor.fetchone()
        if not row:
            return None
        result = dict(row)
        try:
            result["sequence"] = ProjectRepository.parse_sequence(result.pop("sequence_json"))
        except Exception:
            result["sequence"] = {"version": 2, "fps": 24.0, "tracks": ProjectRepository.DEFAULT_TRACKS, "clips": []}
        return result

    @staticmethod
    def update_timeline(
        conn: sqlite3.Connection,
        timeline_id: int,
        *,
        name: Any = _UNSET,
        description: Any = _UNSET,
        cuts: Any = _UNSET,
        tracks: Any = _UNSET,
        fps: Any = _UNSET,
        width: Any = _UNSET,
        height: Any = _UNSET,
        kind: Any = _UNSET,
        parent_timeline_id: Any = _UNSET,
        is_open: Any = _UNSET,
        tab_order: Any = _UNSET,
        is_active: Any = _UNSET,
        ui_state_json: Any = _UNSET,
    ) -> bool:
        """Atualiza seletivamente campos de metadados e/ou sequence_json de uma timeline existente."""
        cursor = conn.cursor()
        seq_fields_given = any(x is not _UNSET for x in (cuts, tracks, fps, width, height))
        sets: List[str] = []
        params: List[Any] = []

        if seq_fields_given:
            cursor.execute("SELECT sequence_json FROM timeline WHERE id = ?", (timeline_id,))
            row = cursor.fetchone()
            if not row:
                return False
            try:
                seq = ProjectRepository.parse_sequence(row["sequence_json"])
            except Exception:
                seq = {"version": 2, "fps": 24.0, "tracks": ProjectRepository.DEFAULT_TRACKS, "clips": []}
            seq["version"] = 2
            if cuts is not _UNSET:
                seq["clips"] = cuts
            if tracks is not _UNSET:
                seq["tracks"] = tracks if tracks else ProjectRepository.DEFAULT_TRACKS
            if fps is not _UNSET:
                seq["fps"] = fps
            if width is not _UNSET:
                seq["width"] = width
            if height is not _UNSET:
                seq["height"] = height
            sets.append("sequence_json = ?")
            params.append(json.dumps(seq))

        if name is not _UNSET:
            sets.append("name = ?")
            params.append(name)
        if description is not _UNSET:
            sets.append("description = ?")
            params.append(description)
        if kind is not _UNSET:
            sets.append("kind = ?")
            params.append(kind)
        if parent_timeline_id is not _UNSET:
            sets.append("parent_timeline_id = ?")
            params.append(parent_timeline_id)
        if is_open is not _UNSET:
            open_bool = bool(is_open)
            if is_active is not _UNSET and bool(is_active):
                open_bool = True  # ativa implica aberta
            sets.append("is_open = ?")
            params.append(int(open_bool))
            if not open_bool and is_active is _UNSET:
                sets.append("is_active = ?")
                params.append(0)
        if tab_order is not _UNSET:
            sets.append("tab_order = ?")
            params.append(int(tab_order))
        if is_active is not _UNSET:
            active_bool = bool(is_active)
            if active_bool:
                cursor.execute("SELECT project_id FROM timeline WHERE id = ?", (timeline_id,))
                owner = cursor.fetchone()
                if not owner:
                    return False
                cursor.execute(
                    "UPDATE timeline SET is_active = 0 WHERE project_id = ? AND id != ? AND is_active = 1",
                    (owner["project_id"], timeline_id),
                )
                if is_open is _UNSET:
                    sets.append("is_open = ?")
                    params.append(1)
            sets.append("is_active = ?")
            params.append(int(active_bool))
        if ui_state_json is not _UNSET:
            sets.append("ui_state_json = ?")
            params.append(ui_state_json)

        if not sets:
            cursor.execute("SELECT 1 FROM timeline WHERE id = ?", (timeline_id,))
            return cursor.fetchone() is not None

        sets.append("updated_at = CURRENT_TIMESTAMP")
        params.append(timeline_id)
        cursor.execute(f"UPDATE timeline SET {', '.join(sets)} WHERE id = ?", params)
        return cursor.rowcount > 0

    @staticmethod
    def duplicate_timeline(
        conn: sqlite3.Connection,
        timeline_id: int,
        *,
        name: Optional[str] = None,
        kind: Optional[str] = None,
        parent_timeline_id: Any = _UNSET,
        is_open: bool = True,
        tab_order: Optional[int] = None,
        is_active: bool = True,
    ) -> Optional[int]:
        """Duplica uma timeline existente (sequência ou clone isolado) preservando sequence_json e ui_state_json."""
        cursor = conn.cursor()
        cursor.execute("""
            SELECT project_id, name, description, sequence_json, kind, parent_timeline_id,
                   tab_order, ui_state_json
            FROM timeline
            WHERE id = ?
        """, (timeline_id,))
        row = cursor.fetchone()
        if not row:
            return None

        project_id = row["project_id"]
        target_kind = kind if kind in ("sequence", "ai_clone") else (row["kind"] or "sequence")
        if name and name.strip():
            target_name = name.strip()
        elif target_kind == "ai_clone":
            target_name = f"{row['name']} (Clone)"
        else:
            target_name = f"{row['name']} (Cópia)"

        if parent_timeline_id is _UNSET:
            target_parent = timeline_id if target_kind == "ai_clone" else row["parent_timeline_id"]
        else:
            target_parent = parent_timeline_id

        if tab_order is None:
            max_row = cursor.execute(
                "SELECT COALESCE(MAX(tab_order), -1) AS mx FROM timeline WHERE project_id = ? AND is_open = 1",
                (project_id,),
            ).fetchone()
            target_order = int(max_row["mx"]) + 1 if max_row else 0
        else:
            target_order = int(tab_order)

        active_flag = int(bool(is_active))
        open_flag = 1 if active_flag else int(bool(is_open))
        if active_flag:
            cursor.execute(
                "UPDATE timeline SET is_active = 0 WHERE project_id = ? AND is_active = 1",
                (project_id,),
            )

        cursor.execute("""
            INSERT INTO timeline (
                project_id, name, description, sequence_json,
                kind, parent_timeline_id, is_open, tab_order, is_active, ui_state_json, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        """, (
            project_id,
            target_name,
            row["description"] or "",
            row["sequence_json"],
            target_kind,
            target_parent,
            open_flag,
            target_order,
            active_flag,
            row["ui_state_json"],
        ))
        return cursor.lastrowid

    @staticmethod
    def sync_open_tabs_state(
        conn: sqlite3.Connection,
        project_id: int,
        open_timeline_ids: List[int],
        active_timeline_id: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        """Sincroniza atomicamente quais abas estão abertas, a ordem (`tab_order`) e qual está ativa no projeto."""
        cursor = conn.cursor()
        owned = {
            int(r["id"])
            for r in cursor.execute("SELECT id FROM timeline WHERE project_id = ?", (project_id,)).fetchall()
        }
        seen: List[int] = []
        seen_set = set()
        for raw_id in open_timeline_ids or []:
            tid = int(raw_id)
            if tid in owned and tid not in seen_set:
                seen_set.add(tid)
                seen.append(tid)

        active_int: Optional[int] = None
        if active_timeline_id is not None:
            cand = int(active_timeline_id)
            if cand in owned:
                active_int = cand
                if cand not in seen_set:
                    seen_set.add(cand)
                    seen.append(cand)
        if active_int is None and seen:
            active_int = seen[0]

        cursor.execute(
            "UPDATE timeline SET is_open = 0, is_active = 0 WHERE project_id = ?",
            (project_id,),
        )
        for idx, tid in enumerate(seen):
            cursor.execute(
                """
                UPDATE timeline
                SET is_open = 1, tab_order = ?, is_active = ?
                WHERE id = ? AND project_id = ?
                """,
                (idx, 1 if (active_int is not None and tid == active_int) else 0, tid, project_id),
            )
        return ProjectRepository.list_timelines(conn, project_id, open_only=True)

    @staticmethod
    def delete_timeline(conn: sqlite3.Connection, timeline_id: int) -> bool:
        """Remove uma timeline pelo ID e retorna True se alguma linha foi apagada."""
        cursor = conn.cursor()
        cursor.execute("DELETE FROM timeline WHERE id = ?", (timeline_id,))
        return cursor.rowcount > 0
