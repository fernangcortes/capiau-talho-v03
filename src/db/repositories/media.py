"""Repositório de acesso a dados para Mídias (Vídeos, Fotos e Reconhecimento Facial)."""
import sqlite3
import json
from pathlib import Path, PureWindowsPath
from typing import List, Dict, Any, Optional, Tuple

# Enquanto o proxy é refeito o status é 'transcribing', o mesmo do ASR. Esta nota em
# `error_message` diz o que o vídeo já era, para valer se a conversão for interrompida.
NOTA_REFAZENDO_PROXY = {
    "analyzed": "Refazendo a cópia de trabalho. A análise já feita continua valendo.",
    "transcribed": "Refazendo a cópia de trabalho. A transcrição já feita continua valendo.",
}
AVISO_ORIGINAL_AUSENTE = "Arquivo original não encontrado"

class MediaRepository:
    @staticmethod
    def add_video(
        conn: sqlite3.Connection,
        project_id: int,
        filename: str,
        filepath: str,
        file_hash: str,
        video_type: str = "unknown",
        duration: float = 0.0,
        fps: float = 0.0,
        resolution: str = "",
        codec: str = "",
        bitrate: int = 0,
        virtual_folder: str = "root",
        recorded_at: Optional[str] = None
    ) -> int:
        """Adiciona um vídeo ou retorna o ID se já existir com o mesmo hash no projeto."""
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id FROM video WHERE project_id = ? AND hash = ?",
            (project_id, file_hash),
        )
        row = cursor.fetchone()
        if row:
            return row['id']
            
        cursor.execute("""
            INSERT INTO video (project_id, filename, filepath, hash, video_type, duration, fps, resolution, codec, bitrate, virtual_folder, recorded_at, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ingested')
        """, (project_id, filename, filepath, file_hash, video_type, duration, fps, resolution, codec, bitrate, virtual_folder or "root", recorded_at))
        return cursor.lastrowid

    @staticmethod
    def list_videos(conn: sqlite3.Connection, project_id: int) -> List[Dict[str, Any]]:
        """Retorna todos os vídeos cadastrados do projeto."""
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM video WHERE project_id = ? ORDER BY id DESC", (project_id,))
        return [dict(r) for r in cursor.fetchall()]

    @staticmethod
    def get_video(conn: sqlite3.Connection, video_id: int) -> Optional[Dict[str, Any]]:
        """Retorna os metadados de um vídeo específico pelo ID."""
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM video WHERE id = ?", (video_id,))
        row = cursor.fetchone()
        return dict(row) if row else None

    @staticmethod
    def update_video_status(conn: sqlite3.Connection, video_id: int, status: str, error_message: Optional[str] = None) -> None:
        """Atualiza o status de processamento e possíveis erros de conversão do vídeo."""
        conn.execute("UPDATE video SET status = ?, error_message = ? WHERE id = ?", (status, error_message, video_id))

    @staticmethod
    def situacao_ao_interromper(video: Dict[str, Any]) -> Tuple[str, Optional[str]]:
        """(status, mensagem) de um vídeo cuja tarefa parou no meio.

        Conversão: volta ao que era antes dela, inclusive à falha já anotada. Análise ou ASR
        interrompidos: 'ingested', de volta à fila."""
        status, mensagem = video.get("status"), video.get("error_message")
        if status in NOTA_REFAZENDO_PROXY or status == "error":
            return status, mensagem
        if status == "transcribing" and mensagem:
            anterior = next((s for s, nota in NOTA_REFAZENDO_PROXY.items() if nota == mensagem), None)
            return (anterior, None) if anterior else ("error", mensagem)
        return "ingested", None

    @staticmethod
    def set_fala_resultado(conn: sqlite3.Connection, video_id: int, resultado: Optional[str], motivo: Optional[str] = None) -> None:
        """Registra como terminou a tentativa de transcrição: com_fala, sem_fala, sem_audio ou falhou.

        Uma falha não apaga o que já existia: com palavras gravadas, continua 'com_fala' e o
        motivo conta que a última tentativa falhou. None = em andamento (interrompido, volta à fila)."""
        if resultado == "falhou" and conn.execute(
                "SELECT 1 FROM transcript WHERE video_id = ? LIMIT 1", (video_id,)).fetchone():
            resultado, motivo = "com_fala", f"Última tentativa falhou: {motivo}"
        conn.execute("UPDATE video SET fala_resultado = ?, fala_motivo = ?, "
                     "fala_em = CASE WHEN ? IS NULL THEN NULL ELSE CURRENT_TIMESTAMP END WHERE id = ?",
                     (resultado, motivo, resultado, video_id))

    @staticmethod
    def set_crucial_moments(conn: sqlite3.Connection, video_id: int, moments: List[float]) -> None:
        """Define os instantes cruciais de um vídeo (lista de timestamps)."""
        moments_json = json.dumps(sorted(list(set(round(m, 2) for m in moments))))
        conn.execute("UPDATE video SET crucial_moments = ? WHERE id = ?", (moments_json, video_id))

    @staticmethod
    def set_hover_duration(conn: sqlite3.Connection, video_id: int, duration: Optional[float]) -> None:
        """Define a duração customizada do hover play para um vídeo específico (NULL = global)."""
        conn.execute("UPDATE video SET hover_loop_duration = ? WHERE id = ?", (duration, video_id))

    @staticmethod
    def set_thumbnail_time(conn: sqlite3.Connection, video_id: int, thumbnail_time: Optional[float]) -> None:
        """Define o timestamp da miniatura principal escolhida."""
        conn.execute("UPDATE video SET thumbnail_time = ? WHERE id = ?", (thumbnail_time, video_id))

    @staticmethod
    def set_media_rotation(conn: sqlite3.Connection, media_type: str, media_id: int, rotation: int) -> None:
        """Atualiza a orientação da mídia (0, 90, 180, 270 graus)."""
        table = "video" if media_type == "video" else "photo"
        valid_rotation = int(rotation) % 360
        conn.execute(f"UPDATE {table} SET rotation = ? WHERE id = ?", (valid_rotation, media_id))

    # Colunas de cor graváveis (Fase 0 de docs/planos/PLANO_COR_OCIO.md). Lista fechada
    # porque o nome da coluna entra no SQL por f-string: sem whitelist isso seria
    # injeção. Chave fora da lista é ignorada em silêncio de propósito -- o dict
    # vem do FFprobe, que ganha campos novos a cada versão.
    _COLUNAS_COR_VIDEO = (
        "color_range", "color_space", "color_transfer", "color_primaries",
        "pix_fmt", "field_order", "color_profile", "color_profile_origem",
        "proxy_color_range", "proxy_pix_fmt", "palette_temp", "palette_hex",
    )
    _COLUNAS_COR_PHOTO = (
        "color_profile", "color_profile_origem", "raw_params_json",
    )

    @staticmethod
    def _update_color(conn: sqlite3.Connection, tabela: str, colunas: tuple,
                      media_id: int, dados: Dict[str, Any]) -> bool:
        """Grava colunas de cor e carimba color_auditado_em. True se gravou.

        REGRA DO HUMANO: se a linha já tem color_profile_origem='humano' e a
        gravação nova NÃO é humana, o perfil escolhido à mão é preservado (as
        tags cruas continuam sendo atualizadas -- elas são fato do arquivo, não
        opinião). Sem isso, qualquer reauditoria apagaria a correção manual, que
        é exatamente o tipo de perda silenciosa que este plano existe para evitar.
        """
        campos = {k: v for k, v in dados.items() if k in colunas}
        if not campos:
            return False

        if campos.get("color_profile_origem") != "humano":
            cur = conn.execute(
                f"SELECT color_profile_origem FROM {tabela} WHERE id = ?", (media_id,)
            ).fetchone()
            if cur and (cur["color_profile_origem"] if isinstance(cur, sqlite3.Row) else cur[0]) == "humano":
                campos.pop("color_profile", None)
                campos.pop("color_profile_origem", None)
                if not campos:
                    return False

        sets = ", ".join(f"{c} = ?" for c in campos)
        conn.execute(
            f"UPDATE {tabela} SET {sets}, color_auditado_em = CURRENT_TIMESTAMP WHERE id = ?",
            (*campos.values(), media_id),
        )
        return True

    @staticmethod
    def update_video_color(conn: sqlite3.Connection, video_id: int, dados: Dict[str, Any]) -> bool:
        """Grava o bloco de cor de um vídeo (saída de src.color.deteccao.resolver)."""
        return MediaRepository._update_color(
            conn, "video", MediaRepository._COLUNAS_COR_VIDEO, video_id, dados
        )

    @staticmethod
    def set_proxy_transform_hash(conn: sqlite3.Connection, video_id: int, valor: Optional[str]) -> None:
        """Hash da transformacao de cor ASSADA no proxy (Frente G2b; NULL = proxy cru)."""
        conn.execute("UPDATE video SET proxy_transform_hash = ? WHERE id = ?", (valor, int(video_id)))

    @staticmethod
    def set_input_transform(conn: sqlite3.Connection, video_id: int, valor: Optional[str]) -> None:
        """Transformacao de entrada DESEJADA (JSON; NULL = automatico). Ver src/color/transformacao.py."""
        conn.execute("UPDATE video SET input_transform = ? WHERE id = ?", (valor, int(video_id)))

    @staticmethod
    def update_photo_color(conn: sqlite3.Connection, photo_id: int, dados: Dict[str, Any]) -> bool:
        """Grava o bloco de cor de uma foto."""
        return MediaRepository._update_color(
            conn, "photo", MediaRepository._COLUNAS_COR_PHOTO, photo_id, dados
        )

    # Quantas versões anteriores de decupagem manter por vídeo. Sem poda, um acervo
    # reprocessado várias vezes cresce sem limite.
    METADATA_HISTORY_KEEP = 20

    @staticmethod
    def _parse_tags(raw: Any) -> List[str]:
        """Converte a coluna `tags` (JSON em texto) para lista, tolerando lixo."""
        if isinstance(raw, list):
            return raw
        if not raw:
            return []
        try:
            valor = json.loads(raw)
            return valor if isinstance(valor, list) else []
        except (ValueError, TypeError):
            return []

    @staticmethod
    def _archive_metadata_version(
        conn: sqlite3.Connection,
        video_id: int,
        title: Optional[str],
        description: Optional[str],
        summary: Optional[str],
        tags_json: Optional[str],
        title_vazio_mantem: bool = True
    ) -> None:
        """Arquiva a decupagem CORRENTE do vídeo antes de ela ser sobrescrita.

        Os parâmetros são os valores que vão ENTRAR — servem só para decidir se
        houve mudança.

        `title_vazio_mantem` distingue os dois caminhos de escrita: em
        update_video_metadata um título vazio preserva o atual (COALESCE/NULLIF),
        enquanto update_video_title grava literalmente o que recebe — inclusive
        vazio, e nesse caso a versão anterior precisa ser arquivada.

        Duas regras de higiene: não arquiva versão totalmente vazia (evita lixo na
        primeira gravação de cada mídia) e não arquiva quando nada mudou."""
        cursor = conn.cursor()
        cursor.execute(
            "SELECT title, description, summary, tags, metadata_origem FROM video WHERE id = ?",
            (video_id,)
        )
        row = cursor.fetchone()
        if row is None:
            return

        atual_title, atual_desc, atual_summary, atual_tags, atual_origem = (
            row[0], row[1], row[2], row[3], row[4]
        )

        if not any([atual_title, atual_desc, atual_summary, atual_tags]):
            return  # nada de valor a preservar

        efetivo_title = atual_title if (title_vazio_mantem and not title) else title
        if (atual_title, atual_desc, atual_summary, atual_tags) == (
            efetivo_title, description, summary, tags_json
        ):
            return  # nada mudou

        cursor.execute("""
            INSERT INTO video_metadata_history (video_id, title, description, summary, tags, origem)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (video_id, atual_title, atual_desc, atual_summary, atual_tags, atual_origem or "ia"))

        cursor.execute("""
            DELETE FROM video_metadata_history
            WHERE video_id = ? AND id NOT IN (
                SELECT id FROM video_metadata_history
                WHERE video_id = ? ORDER BY id DESC LIMIT ?
            )
        """, (video_id, video_id, MediaRepository.METADATA_HISTORY_KEEP))

    @staticmethod
    def _try_archive(
        conn: sqlite3.Connection,
        video_id: int,
        title: Optional[str],
        description: Optional[str],
        summary: Optional[str],
        tags_json: Optional[str],
        title_vazio_mantem: bool = True
    ) -> None:
        """Chama o arquivamento sem deixar que ele derrube a gravação.

        Se o banco for antigo (sem a tabela/coluna de histórico), avisa alto no
        console e segue — uma rodada de ASR paga não pode morrer por causa disso."""
        try:
            MediaRepository._archive_metadata_version(
                conn, video_id, title, description, summary, tags_json, title_vazio_mantem
            )
        except sqlite3.OperationalError as err:
            print(f"[HISTORICO] Nao foi possivel arquivar a decupagem do video {video_id}: {err}. "
                  f"Rode init_db() para criar video_metadata_history.")

    @staticmethod
    def update_video_metadata(
        conn: sqlite3.Connection,
        video_id: int,
        description: str,
        summary: str,
        tags: List[str],
        title: Optional[str] = None,
        origem: str = "ia"
    ) -> None:
        """Atualiza a decupagem editorial, tags e título curto do vídeo.

        Toda gravação de decupagem passa por aqui — pipeline de ASR, análise de
        visão ou edição manual —, então é aqui que a versão anterior é arquivada.
        Nenhum chamador precisa saber que o histórico existe."""
        tags_json = json.dumps(tags)
        novo_title = (title or "").strip() or None
        MediaRepository._try_archive(conn, video_id, novo_title, description, summary, tags_json)
        conn.execute("""
            UPDATE video
            SET description = ?, summary = ?, tags = ?,
                title = COALESCE(NULLIF(?, ''), title),
                metadata_origem = ?
            WHERE id = ?
        """, (description, summary, tags_json, title or "", origem, video_id))

    @staticmethod
    def update_video_title(conn: sqlite3.Connection, video_id: int, title: str, origem: str = "humano") -> None:
        """Atualiza diretamente o título executivo do vídeo.

        Caminho de escrita separado de update_video_metadata (a edição inline do
        inspetor cai aqui), por isso arquiva também."""
        cursor = conn.cursor()
        cursor.execute("SELECT description, summary, tags FROM video WHERE id = ?", (video_id,))
        row = cursor.fetchone()
        if row is not None:
            MediaRepository._try_archive(
                conn, video_id, title, row[0], row[1], row[2], title_vazio_mantem=False
            )
        conn.execute(
            "UPDATE video SET title = ?, metadata_origem = ? WHERE id = ?",
            (title, origem, video_id)
        )

    @staticmethod
    def list_metadata_history(conn: sqlite3.Connection, video_id: int, limit: int = 50) -> List[Dict[str, Any]]:
        """Lista as versões anteriores da decupagem, mais recente primeiro."""
        cursor = conn.cursor()
        cursor.execute("""
            SELECT id, video_id, title, description, summary, tags, origem, created_at
            FROM video_metadata_history
            WHERE video_id = ?
            ORDER BY id DESC
            LIMIT ?
        """, (video_id, limit))
        versoes = []
        for r in cursor.fetchall():
            item = dict(r)
            item["tags"] = MediaRepository._parse_tags(item.get("tags"))
            versoes.append(item)
        return versoes

    @staticmethod
    def get_metadata_history_entry(conn: sqlite3.Connection, history_id: int) -> Optional[Dict[str, Any]]:
        """Retorna uma versão arquivada específica (tags ainda em JSON cru)."""
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM video_metadata_history WHERE id = ?", (history_id,))
        row = cursor.fetchone()
        return dict(row) if row else None

    @staticmethod
    def restore_metadata_version(conn: sqlite3.Connection, video_id: int, history_id: int) -> Dict[str, Any]:
        """Restaura uma versão arquivada como decupagem corrente do vídeo.

        A restauração é ela mesma uma gravação: passa por update_video_metadata,
        que arquiva a versão atual antes — ou seja, restaurar é reversível."""
        versao = MediaRepository.get_metadata_history_entry(conn, history_id)
        if versao is None or versao["video_id"] != video_id:
            raise ValueError("Versão de histórico não pertence a este vídeo")

        MediaRepository.update_video_metadata(
            conn,
            video_id,
            description=versao.get("description") or "",
            summary=versao.get("summary") or "",
            tags=MediaRepository._parse_tags(versao.get("tags")),
            title=versao.get("title"),
            origem="humano"
        )
        return versao

    @staticmethod
    def update_photo_title(conn: sqlite3.Connection, photo_id: int, title: str) -> None:
        """Atualiza diretamente o título da foto."""
        conn.execute("UPDATE photo SET title = ? WHERE id = ?", (title, photo_id))

    @staticmethod
    def delete_video(conn: sqlite3.Connection, video_id: int) -> None:
        """Deleta o vídeo e suas dependências."""
        conn.execute("DELETE FROM video WHERE id = ?", (video_id,))

    @staticmethod
    def replace_video_segments(
        conn: sqlite3.Connection,
        project_id: int,
        video_id: int,
        segments: List[Dict[str, Any]]
    ) -> None:
        """Substitui os segmentos (shots/beats) do vídeo pela nova segmentação.

        Grava o id inserido em cada dict de `segments` (chave 'id') para que o
        chamador possa vincular keyframes/vetores ao segmento de origem."""
        conn.execute("DELETE FROM media_segment WHERE video_id = ?", (video_id,))
        for s in segments:
            cursor = conn.execute("""
                INSERT INTO media_segment (project_id, video_id, kind, start_time, end_time, reason, motion_label)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            """, (project_id, video_id, s["kind"], s["start"], s["end"],
                  s.get("reason", ""), s.get("motion_label", "")))
            s["id"] = cursor.lastrowid

    @staticmethod
    def get_video_segments(conn: sqlite3.Connection, video_id: int) -> List[Dict[str, Any]]:
        """Retorna os segmentos do vídeo ordenados no tempo."""
        cursor = conn.cursor()
        cursor.execute(
            "SELECT * FROM media_segment WHERE video_id = ? ORDER BY start_time", (video_id,)
        )
        return [dict(r) for r in cursor.fetchall()]

    @staticmethod
    def add_photo(
        conn: sqlite3.Connection,
        project_id: int,
        filename: str,
        filepath: str,
        file_hash: str,
        description: str = "",
        tags: Optional[List[str]] = None,
        virtual_folder: str = "root",
        recorded_at: Optional[str] = None
    ) -> int:
        """Adiciona uma foto ou retorna o ID se já existir no projeto."""
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id FROM photo WHERE project_id = ? AND hash = ?",
            (project_id, file_hash),
        )
        row = cursor.fetchone()
        if row:
            return row['id']
            
        tags_str = json.dumps(tags if tags else [])
        cursor.execute("""
            INSERT INTO photo (project_id, filename, filepath, hash, description, tags, virtual_folder, recorded_at, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')
        """, (project_id, filename, filepath, file_hash, description, tags_str, virtual_folder or "root", recorded_at))
        return cursor.lastrowid

    @staticmethod
    def list_photos(conn: sqlite3.Connection, project_id: int) -> List[Dict[str, Any]]:
        """Retorna todas as fotos registradas no projeto."""
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM photo WHERE project_id = ? ORDER BY id DESC", (project_id,))
        return [dict(r) for r in cursor.fetchall()]

    @staticmethod
    def get_photo(conn: sqlite3.Connection, photo_id: int) -> Optional[Dict[str, Any]]:
        """Retorna os metadados de uma foto pelo ID."""
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM photo WHERE id = ?", (photo_id,))
        row = cursor.fetchone()
        return dict(row) if row else None

    @staticmethod
    def update_photo_status(conn: sqlite3.Connection, photo_id: int, status: str) -> None:
        """Atualiza o status de processamento da foto."""
        conn.execute("UPDATE photo SET status = ? WHERE id = ?", (status, photo_id))

    @staticmethod
    def update_photo_analysis(conn: sqlite3.Connection, photo_id: int, description: str, tags: List[str], status: str = "analyzed") -> None:
        """Salva a descrição e tags geradas pela IA para a foto."""
        conn.execute(
            "UPDATE photo SET description = ?, tags = ?, status = ? WHERE id = ?",
            (description, json.dumps(tags), status, photo_id)
        )

    @staticmethod
    def delete_photo(conn: sqlite3.Connection, photo_id: int) -> None:
        """Deleta a foto pelo ID."""
        conn.execute("DELETE FROM photo WHERE id = ?", (photo_id,))

    @staticmethod
    def add_face(
        conn: sqlite3.Connection,
        project_id: int,
        name: Optional[str],
        bounding_box: List[float],
        photo_id: Optional[int] = None,
        video_id: Optional[int] = None,
        timestamp: Optional[float] = None,
        embedding: Optional[List[float]] = None
    ) -> int:
        """Insere um registro de detecção facial e seu embedding associado na tabela de reconhecimentos."""
        cursor = conn.cursor()
        bbox_str = json.dumps(bounding_box)
        cursor.execute("""
            INSERT INTO face (project_id, name, bounding_box, photo_id, video_id, timestamp)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (project_id, name, bbox_str, photo_id, video_id, timestamp))
        face_id = cursor.lastrowid
        
        if embedding:
            emb_str = json.dumps(embedding)
            cursor.execute("""
                INSERT INTO face_recognition (face_id, tier, model, model_version, embedding, confidence, status)
                VALUES (?, 0, 'yunet_sface', 'v1.0', ?, 0.8, 'auto')
            """, (face_id, emb_str))
            
        return face_id

    @staticmethod
    def delete_faces_by_source(conn: sqlite3.Connection, photo_id: Optional[int] = None, video_id: Optional[int] = None, timestamp: Optional[float] = None) -> None:
        """Remove detecções faciais associadas a um frame ou foto específica para evitar duplicatas."""
        if photo_id:
            conn.execute("DELETE FROM face WHERE photo_id = ?", (photo_id,))
        elif video_id:
            if timestamp is not None:
                conn.execute("DELETE FROM face WHERE video_id = ? AND timestamp = ?", (video_id, timestamp))
            else:
                conn.execute("DELETE FROM face WHERE video_id = ?", (video_id,))

    @staticmethod
    def label_face(conn: sqlite3.Connection, face_id: int, name: str) -> None:
        """Define ou altera o nome (rótulo) de um rosto específico."""
        conn.execute("UPDATE face SET name = ? WHERE id = ?", (name, face_id))

    @staticmethod
    def get_video_faces(conn: sqlite3.Connection, video_id: int) -> List[Dict[str, Any]]:
        """Retorna todos os rostos identificados em frames de um vídeo."""
        cursor = conn.cursor()
        cursor.execute("SELECT id, name, bounding_box, timestamp FROM face WHERE video_id = ? ORDER BY timestamp", (video_id,))
        return [dict(r) for r in cursor.fetchall()]

    @staticmethod
    def get_photo_faces(conn: sqlite3.Connection, photo_id: int) -> List[Dict[str, Any]]:
        """Retorna todos os rostos detectados em uma foto de set."""
        cursor = conn.cursor()
        cursor.execute("SELECT id, name, bounding_box FROM face WHERE photo_id = ?", (photo_id,))
        return [dict(r) for r in cursor.fetchall()]

    @staticmethod
    def get_project_speakers_and_labeled_faces(conn: sqlite3.Connection, project_id: int) -> List[str]:
        """Agrega e ordena uma lista única de falantes, rostos rotulados e entidades do projeto."""
        cursor = conn.cursor()
        cursor.execute("""
            SELECT DISTINCT speaker_id 
            FROM transcript 
            WHERE video_id IN (SELECT id FROM video WHERE project_id = ?)
            ORDER BY speaker_id
        """, (project_id,))
        speakers = [r['speaker_id'] for r in cursor.fetchall()]
        
        cursor.execute("""
            SELECT DISTINCT name 
            FROM face 
            WHERE project_id = ? AND name IS NOT NULL AND name != ''
            ORDER BY name
        """, (project_id,))
        faces = [r['name'] for r in cursor.fetchall()]

        cursor.execute("""
            SELECT DISTINCT name 
            FROM entity 
            WHERE project_id = ? AND name IS NOT NULL AND name != ''
              AND name NOT IN ('Não Relevante', 'Não é Rosto')
            ORDER BY name
        """, (project_id,))
        entities = [r['name'] for r in cursor.fetchall()]
        
        return sorted(list(set(speakers + faces + entities)))

    @staticmethod
    def reset_stuck_tasks(conn: sqlite3.Connection) -> None:
        """Reseta status temporários causados por interrupções do servidor."""
        for v in conn.execute("SELECT id, status, error_message FROM video "
                              "WHERE status IN ('transcribing', 'analyzing')").fetchall():
            status, mensagem = MediaRepository.situacao_ao_interromper(
                {"status": v[1], "error_message": v[2]})
            MediaRepository.update_video_status(conn, v[0], status, error_message=mensagem)
        conn.execute("UPDATE photo SET status = 'error' WHERE status = 'pending'")

    # ── PASTAS VIRTUAIS / BINS ─────────────────────────────────────────
    @staticmethod
    def get_project_bins(conn: sqlite3.Connection, project_id: int) -> List[Dict[str, Any]]:
        """Retorna todas as pastas virtuais (bins) cadastradas no projeto."""
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM media_bin WHERE project_id = ? ORDER BY path ASC", (project_id,))
        return [dict(r) for r in cursor.fetchall()]

    @staticmethod
    def create_or_update_bin(conn: sqlite3.Connection, project_id: int, name: str, path: str, parent_path: str = "root", color: str = "#8b5cf6") -> Dict[str, Any]:
        """Cria ou atualiza um bin virtual."""
        cursor = conn.cursor()
        cursor.execute("""
            INSERT INTO media_bin (project_id, name, path, parent_path, color)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(project_id, path) DO UPDATE SET
                name = excluded.name,
                parent_path = excluded.parent_path,
                color = excluded.color
        """, (project_id, name, path, parent_path, color))
        conn.commit()
        cursor.execute("SELECT * FROM media_bin WHERE project_id = ? AND path = ?", (project_id, path))
        row = cursor.fetchone()
        return dict(row) if row else {"name": name, "path": path, "parent_path": parent_path, "color": color}

    @staticmethod
    def rename_bin(conn: sqlite3.Connection, project_id: int, old_path: str, new_path: str, new_name: str) -> None:
        """Renomeia um bin e atualiza em cascata subpastas e itens de mídia associados."""
        cursor = conn.cursor()
        # 1. Atualizar o próprio bin
        cursor.execute("UPDATE media_bin SET name = ?, path = ? WHERE project_id = ? AND path = ?", (new_name, new_path, project_id, old_path))
        
        # 2. Atualizar subpastas filhas em media_bin
        cursor.execute("""
            UPDATE media_bin
            SET path = ? || SUBSTR(path, LENGTH(?) + 1),
                parent_path = CASE 
                    WHEN parent_path = ? THEN ?
                    WHEN parent_path LIKE ? || '/%' THEN ? || SUBSTR(parent_path, LENGTH(?) + 1)
                    ELSE parent_path
                END
            WHERE project_id = ? AND path LIKE ? || '/%'
        """, (new_path, old_path, old_path, new_path, old_path, new_path, old_path, project_id, old_path))

        # 3. Atualizar video.virtual_folder
        cursor.execute("""
            UPDATE video
            SET virtual_folder = CASE
                WHEN virtual_folder = ? THEN ?
                WHEN virtual_folder LIKE ? || '/%' THEN ? || SUBSTR(virtual_folder, LENGTH(?) + 1)
                ELSE virtual_folder
            END
            WHERE project_id = ? AND (virtual_folder = ? OR virtual_folder LIKE ? || '/%')
        """, (old_path, new_path, old_path, new_path, old_path, project_id, old_path, old_path))

        # 4. Atualizar photo.virtual_folder
        cursor.execute("""
            UPDATE photo
            SET virtual_folder = CASE
                WHEN virtual_folder = ? THEN ?
                WHEN virtual_folder LIKE ? || '/%' THEN ? || SUBSTR(virtual_folder, LENGTH(?) + 1)
                ELSE virtual_folder
            END
            WHERE project_id = ? AND (virtual_folder = ? OR virtual_folder LIKE ? || '/%')
        """, (old_path, new_path, old_path, new_path, old_path, project_id, old_path, old_path))
        conn.commit()

    @staticmethod
    def set_bin_color(conn: sqlite3.Connection, project_id: int, path: str, color: str) -> None:
        """Define a cor de um bin."""
        conn.execute("UPDATE media_bin SET color = ? WHERE project_id = ? AND path = ?", (color, project_id, path))
        conn.commit()

    @staticmethod
    def delete_bin(conn: sqlite3.Connection, project_id: int, path: str, move_to_parent: bool = True) -> None:
        """Remove o bin. Move itens associados para o parent_path ou 'root'."""
        cursor = conn.cursor()
        cursor.execute("SELECT parent_path FROM media_bin WHERE project_id = ? AND path = ?", (project_id, path))
        row = cursor.fetchone()
        target_parent = row['parent_path'] if (row and move_to_parent) else 'root'

        # Move mídias deste bin e subpastas para o parent
        cursor.execute("""
            UPDATE video
            SET virtual_folder = ?
            WHERE project_id = ? AND (virtual_folder = ? OR virtual_folder LIKE ? || '/%')
        """, (target_parent, project_id, path, path))

        cursor.execute("""
            UPDATE photo
            SET virtual_folder = ?
            WHERE project_id = ? AND (virtual_folder = ? OR virtual_folder LIKE ? || '/%')
        """, (target_parent, project_id, path, path))

        # Remove o bin e subpastas de media_bin
        cursor.execute("""
            DELETE FROM media_bin
            WHERE project_id = ? AND (path = ? OR path LIKE ? || '/%')
        """, (project_id, path, path))
        conn.commit()

    @staticmethod
    def move_media_to_bin(conn: sqlite3.Connection, media_type: str, media_id: int, target_virtual_folder: str) -> None:
        """Move uma mídia para um bin virtual específico."""
        folder = target_virtual_folder or "root"
        table = "video" if media_type == "video" else "photo"
        conn.execute(f"UPDATE {table} SET virtual_folder = ? WHERE id = ?", (folder, media_id))
        conn.commit()

    @staticmethod
    def batch_move_media_to_bin(conn: sqlite3.Connection, items: List[Dict[str, Any]], target_virtual_folder: str) -> int:
        """Move múltiplas mídias (vídeos ou fotos) para um bin virtual em lote."""
        folder = target_virtual_folder or "root"
        count = 0
        for it in items:
            m_type = it.get("type", "video")
            m_id = it.get("id")
            if m_id is not None:
                table = "video" if m_type == "video" else "photo"
                conn.execute(f"UPDATE {table} SET virtual_folder = ? WHERE id = ?", (folder, m_id))
                count += 1
        conn.commit()
        return count

    # ── EDIÇÃO DE METADADOS EDITORAIS E DATA ───────────────────────────
    @staticmethod
    def update_media_metadata_fields(conn: sqlite3.Connection, media_type: str, media_id: int, fields: Dict[str, Any]) -> Dict[str, Any]:
        """Atualiza campos de metadados de uma mídia (vídeo ou foto) de forma genérica e segura."""
        table = "video" if media_type == "video" else "photo"
        # A tabela photo nao possui as colunas summary/metadata_origem: enviar
        # esses campos gerava "no such column" e derrubava toda a edicao de fotos.
        if table == "video":
            allowed_cols = {"title", "category", "category_confidence", "description",
                            "summary", "tags", "recorded_at", "virtual_folder", "metadata_origem"}
        else:
            allowed_cols = {"title", "category", "category_confidence", "description",
                            "tags", "recorded_at", "virtual_folder"}
        update_dict = {}
        for k, v in fields.items():
            if k in allowed_cols:
                if k == "tags" and isinstance(v, list):
                    update_dict[k] = json.dumps(v)
                else:
                    update_dict[k] = v
        if not update_dict:
            return {}

        # Se for video e atualizar decupagem/título, arquiva no histórico
        if table == "video" and ("title" in update_dict or "description" in update_dict or "summary" in update_dict or "tags" in update_dict):
            cursor = conn.cursor()
            cursor.execute("SELECT title, description, summary, tags FROM video WHERE id = ?", (media_id,))
            curr = cursor.fetchone()
            if curr:
                t = update_dict.get("title", curr["title"])
                d = update_dict.get("description", curr["description"])
                s = update_dict.get("summary", curr["summary"])
                tg = update_dict.get("tags", curr["tags"])
                MediaRepository._try_archive(conn, media_id, t, d, s, tg, title_vazio_mantem=False)

        sets = ", ".join(f"{c} = ?" for c in update_dict.keys())
        conn.execute(f"UPDATE {table} SET {sets} WHERE id = ?", (*update_dict.values(), media_id))
        conn.commit()

        cursor = conn.cursor()
        cursor.execute(f"SELECT * FROM {table} WHERE id = ?", (media_id,))
        row = cursor.fetchone()
        return dict(row) if row else {}

    # ── RELINK INTELIGENTE RECURSIVO ──────────────────────────────────
    @staticmethod
    def religar(conn: sqlite3.Connection, tabela: str, media_id: int, novo: str) -> None:
        """Aponta um vídeo ou foto para o original no novo lugar.

        Se é o mesmo arquivo, o que já foi analisado continua valendo; senão, volta à fila."""
        assert tabela in ("video", "photo")
        m = conn.execute(f"SELECT filepath, hash, status FROM {tabela} WHERE id = ?", (media_id,)).fetchone()
        conn.execute(f"UPDATE {tabela} SET filepath = ? WHERE id = ?", (novo, media_id))
        if m[2] in NOTA_REFAZENDO_PROXY and MediaRepository._mesmo_arquivo(m[0], m[1], novo):
            if tabela == "video":
                conn.execute("UPDATE video SET error_message = NULL WHERE id = ? AND error_message LIKE ?",
                             (media_id, AVISO_ORIGINAL_AUSENTE + "%"))
        elif tabela == "video":
            MediaRepository.update_video_status(conn, media_id, "ingested")
        else:
            conn.execute("UPDATE photo SET status = 'ingested' WHERE id = ?", (media_id,))

    @staticmethod
    def _mesmo_arquivo(antigo: str, hash_gravado: str, novo: str) -> bool:
        """Só a letra do HD mudou, ou o conteúdo é o mesmo. A letra vem primeiro porque o hash lê
        10 MB por arquivo, o que leva minutos num HD externo com milhares de mídias."""
        a, n = PureWindowsPath(antigo or ""), PureWindowsPath(novo)
        if a.drive and n.drive and a.relative_to(a.anchor) == n.relative_to(n.anchor):
            return True
        from src.services import ingest
        try:
            return ingest.compute_hash(Path(novo)) == hash_gravado
        except OSError:
            return False

    @staticmethod
    def relink_media_files_recursive(conn: sqlite3.Connection, project_id: int, search_folder: str) -> Dict[str, Any]:
        """Varre uma pasta no disco recursivamente para relincar mídias ausentes por nome e hash."""
        import os
        search_path = Path(search_folder)
        if not search_path.exists():
            return {"status": "error", "message": f"Pasta não encontrada: {search_folder}", "relinked_count": 0}

        # 1. Carrega todas as mídias do projeto
        cursor = conn.cursor()
        cursor.execute("SELECT id, filename, filepath, hash FROM video WHERE project_id = ?", (project_id,))
        videos = [dict(r) for r in cursor.fetchall()]
        cursor.execute("SELECT id, filename, filepath, hash FROM photo WHERE project_id = ?", (project_id,))
        photos = [dict(r) for r in cursor.fetchall()]

        # Mapeia mídias desconectadas (arquivo físico não existe mais no filepath atual)
        missing_videos = {v['filename'].lower(): v for v in videos if not Path(v['filepath']).exists()}
        missing_photos = {p['filename'].lower(): p for p in photos if not Path(p['filepath']).exists()}

        total_media = len(videos) + len(photos)
        total_missing = len(missing_videos) + len(missing_photos)
        already_connected = total_media - total_missing

        relinked_videos = 0
        relinked_photos = 0

        if not missing_videos and not missing_photos:
            return {
                "status": "success",
                "message": "Todas as mídias já estão conectadas.",
                "relinked_count": 0,
                "already_connected_count": already_connected,
                "still_missing_count": 0,
            }

        # 2. Varredura recursiva no disco
        for root, _, files in os.walk(search_path):
            for f in files:
                f_lower = f.lower()
                full_p = (Path(root) / f).resolve()
                full_str = str(full_p).replace('\\', '/')

                if f_lower in missing_videos:
                    v_item = missing_videos[f_lower]
                    MediaRepository.religar(conn, "video", v_item['id'], full_str)
                    relinked_videos += 1
                    del missing_videos[f_lower]

                elif f_lower in missing_photos:
                    p_item = missing_photos[f_lower]
                    MediaRepository.religar(conn, "photo", p_item['id'], full_str)
                    relinked_photos += 1
                    del missing_photos[f_lower]

        conn.commit()
        total_relinked = relinked_videos + relinked_photos
        return {
            "status": "success",
            "relinked_count": total_relinked,
            "relinked_videos": relinked_videos,
            "relinked_photos": relinked_photos,
            # Nomes consumidos pelo modal de relink na UI
            "already_connected_count": already_connected,
            "still_missing_count": len(missing_videos) + len(missing_photos),
            "still_missing": len(missing_videos) + len(missing_photos),
        }
