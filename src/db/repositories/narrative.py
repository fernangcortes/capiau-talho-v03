"""Repositório de acesso a dados para Transcrições, Temas e Relações Narrativas (Grafo)."""
import sqlite3
from pathlib import Path
from typing import List, Dict, Any, Optional, Sequence, Tuple


def detectar_sobreposicoes(
    segmentos_diarizacao: Optional[Sequence[Dict[str, Any]]],
    min_sobreposicao_s: float = 0.15,
) -> List[Tuple[float, float]]:
    """Encontra intervalos onde >= 2 falantes distintos falam ao mesmo tempo."""
    if not segmentos_diarizacao:
        return []
    segs: List[Tuple[float, float, str]] = []
    for s in segmentos_diarizacao:
        ini = float(s.get("inicio", s.get("start_s", 0.0)))
        fim = float(s.get("fim", s.get("end_s", 0.0)))
        fal = str(s.get("falante", s.get("speaker_id", "")))
        if fim > ini:
            segs.append((ini, fim, fal))
    if len(segs) < 2:
        return []

    brutos: List[Tuple[float, float]] = []
    segs.sort(key=lambda x: x[0])
    for i in range(len(segs)):
        ini_a, fim_a, fal_a = segs[i]
        for j in range(i + 1, len(segs)):
            ini_b, fim_b, fal_b = segs[j]
            if ini_b >= fim_a:
                break
            if fal_a == fal_b:
                continue
            ov_ini = max(ini_a, ini_b)
            ov_fim = min(fim_a, fim_b)
            if ov_fim - ov_ini >= min_sobreposicao_s:
                brutos.append((ov_ini, ov_fim))

    if not brutos:
        return []
    brutos.sort()
    mesclados: List[Tuple[float, float]] = [brutos[0]]
    for ini, fim in brutos[1:]:
        u_ini, u_fim = mesclados[-1]
        if ini <= u_fim + 0.05:
            mesclados[-1] = (u_ini, max(u_fim, fim))
        else:
            mesclados.append((ini, fim))
    return mesclados

class NarrativeRepository:
    @staticmethod
    def save_transcript_words(
        conn: sqlite3.Connection,
        video_id: int,
        words: List[Dict[str, Any]],
        raw_segments: Optional[List[Dict[str, Any]]] = None,
    ) -> None:
        """Salva palavras em ``transcript`` (fonte única) e sincroniza ``dialogue_utterance``."""
        cursor = conn.cursor()

        # Deleta transcrições legadas do vídeo
        cursor.execute("DELETE FROM transcript WHERE video_id = ?", (video_id,))

        query = """
            INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id, confidence, search_text)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """
        data = [
            (
                video_id,
                w['word'],
                w['start_time'],
                w['end_time'],
                w['speaker_id'],
                w.get('confidence', 1.0),
                w['word'].lower().strip()
            )
            for w in words
        ]
        cursor.executemany(query, data)
        NarrativeRepository.sync_dialogue_utterances(
            conn, video_id, words=words, raw_segments=raw_segments if raw_segments is not None else []
        )

    @staticmethod
    def sync_dialogue_utterances(
        conn: sqlite3.Connection,
        video_id: int,
        words: Optional[Sequence[Dict[str, Any]]] = None,
        raw_segments: Optional[Sequence[Dict[str, Any]]] = None,
    ) -> int:
        """Popula ``dialogue_utterance`` a partir de ``transcript`` sem duplicar ``dialogue_word``.

        Marca ``is_overlapping = 1`` quando ``raw_segments`` tiver falantes simultâneos
        ou quando palavras de falantes diferentes se sobrepuserem no tempo. Quando
        ``raw_segments`` não é passado (ex.: edição manual), preserva sobreposições
        já gravadas na tabela para aquele vídeo.
        """
        cursor = conn.cursor()
        if raw_segments is not None:
            overlaps = detectar_sobreposicoes(raw_segments)
        else:
            cursor.execute(
                "SELECT start_s, end_s FROM dialogue_utterance WHERE video_id = ? AND is_overlapping = 1",
                (video_id,),
            )
            overlaps = [(float(r["start_s"]), float(r["end_s"])) for r in cursor.fetchall()]

        if words is None:
            cursor.execute(
                "SELECT word, start_time, end_time, speaker_id, confidence "
                "FROM transcript WHERE video_id = ? ORDER BY start_time",
                (video_id,),
            )
            rows = [dict(r) for r in cursor.fetchall()]
        else:
            rows = sorted((dict(w) for w in words), key=lambda x: float(x["start_time"]))

        # Também detecta sobreposição direta entre palavras de falantes diferentes (sweep-line).
        for i in range(len(rows)):
            w_a = rows[i]
            ini_a = float(w_a["start_time"])
            fim_a = max(ini_a, float(w_a["end_time"]))
            spk_a = w_a.get("speaker_id")
            for j in range(i + 1, len(rows)):
                w_b = rows[j]
                ini_b = float(w_b["start_time"])
                if ini_b >= fim_a:
                    break
                if w_b.get("speaker_id") == spk_a:
                    continue
                fim_b = max(ini_b, float(w_b["end_time"]))
                ov_ini = max(ini_a, ini_b)
                ov_fim = min(fim_a, fim_b)
                if ov_fim - ov_ini >= 0.10:
                    overlaps.append((ov_ini, ov_fim))

        # Mescla intervalos de sobreposição ordenados (sobrepostos ou adjacentes até 50 ms).
        if overlaps:
            overlaps.sort()
            mesclados: List[Tuple[float, float]] = [overlaps[0]]
            for ov_ini, ov_fim in overlaps[1:]:
                u_ini, u_fim = mesclados[-1]
                if ov_ini <= u_fim + 0.05:
                    mesclados[-1] = (u_ini, max(u_fim, ov_fim))
                else:
                    mesclados.append((ov_ini, ov_fim))
            overlaps = mesclados

        cursor.execute("DELETE FROM dialogue_utterance WHERE video_id = ?", (video_id,))
        if not rows:
            return 0

        def _palavra_sobreposta(p_ini: float, p_fim: float) -> bool:
            if not overlaps:
                return False
            if p_fim == p_ini:
                return any(ov_ini <= p_ini <= ov_fim for ov_ini, ov_fim in overlaps)
            limiar_ov = min(0.05, max(0.001, p_fim - p_ini))
            return any(
                min(p_fim, ov_fim) - max(p_ini, ov_ini) >= limiar_ov
                for ov_ini, ov_fim in overlaps
            )

        turnos: List[Dict[str, Any]] = []
        atual: Optional[Dict[str, Any]] = None
        for r in rows:
            spk = str(r.get("speaker_id") or "Desconhecido")
            w = str(r.get("word") or "")
            ini = float(r["start_time"])
            fim = max(ini, float(r["end_time"]))
            conf = float(r.get("confidence", 1.0))
            word_overlapping = _palavra_sobreposta(ini, fim)

            quebra_pausa = atual is not None and (ini - float(atual["end_s"]) > 2.0)
            if (
                atual is None
                or atual["speaker_id"] != spk
                or quebra_pausa
                or atual["is_overlapping"] != word_overlapping
            ):
                if atual is not None:
                    turnos.append(atual)
                atual = {
                    "speaker_id": spk,
                    "start_s": ini,
                    "end_s": fim,
                    "text": w,
                    "confs": [conf],
                    "is_overlapping": word_overlapping,
                }
            else:
                atual["end_s"] = max(float(atual["end_s"]), fim)
                atual["text"] += w if w in [".", ",", "!", "?", ";", ":"] else (" " + w)
                atual["confs"].append(conf)
        if atual is not None:
            turnos.append(atual)

        inserts = []
        for t in turnos:
            t_ini, t_fim = float(t["start_s"]), float(t["end_s"])
            media_conf = sum(t["confs"]) / float(len(t["confs"])) if t["confs"] else 1.0
            inserts.append((
                video_id,
                t["speaker_id"],
                round(t_ini, 3),
                round(t_fim, 3),
                t["text"].strip(),
                round(media_conf, 4),
                0,
                1 if t["is_overlapping"] else 0,
            ))

        cursor.executemany(
            "INSERT INTO dialogue_utterance "
            "(video_id, speaker_id, start_s, end_s, text, confidence, audio_channel, is_overlapping) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            inserts,
        )
        return len(inserts)

    @staticmethod
    def get_overlapping_utterances_by_project(
        conn: sqlite3.Connection,
        project_id: int,
    ) -> Dict[int, List[Dict[str, Any]]]:
        """Retorna intervalos de fala sobreposta (``is_overlapping = 1``) por ``video_id``."""
        cursor = conn.cursor()
        cursor.execute(
            "SELECT du.video_id, du.start_s, du.end_s, du.speaker_id "
            "FROM dialogue_utterance du "
            "JOIN video v ON v.id = du.video_id "
            "WHERE v.project_id = ? AND du.is_overlapping = 1 "
            "ORDER BY du.video_id, du.start_s",
            (project_id,),
        )
        mapa: Dict[int, List[Dict[str, Any]]] = {}
        for r in cursor.fetchall():
            vid = int(r["video_id"])
            mapa.setdefault(vid, []).append({
                "start_s": float(r["start_s"]),
                "end_s": float(r["end_s"]),
                "speaker_id": r["speaker_id"],
            })
        return mapa

    @staticmethod
    def get_transcript_words(conn: sqlite3.Connection, video_id: int) -> List[Dict[str, Any]]:
        """Retorna todas as palavras individuais da transcrição ordenadas por tempo."""
        cursor = conn.cursor()
        cursor.execute("""
            SELECT id, word, start_time, end_time, speaker_id, confidence 
            FROM transcript 
            WHERE video_id = ? 
            ORDER BY start_time
        """, (video_id,))
        return [dict(r) for r in cursor.fetchall()]

    @staticmethod
    def get_transcript_dialogues(conn: sqlite3.Connection, video_id: int) -> List[Dict[str, Any]]:
        """Retorna os blocos agrupados de falas contínuas do mesmo falante (parágrafos)."""
        cursor = conn.cursor()
        cursor.execute("""
            SELECT word, start_time, end_time, speaker_id, confidence 
            FROM transcript 
            WHERE video_id = ? 
            ORDER BY start_time
        """, (video_id,))
        rows = cursor.fetchall()
        
        if not rows:
            return []
            
        dialogues = []
        current_speaker = None
        current_dialogue: Dict[str, Any] = {}
        
        for r in rows:
            speaker = r['speaker_id']
            word = r['word']
            start = r['start_time']
            end = r['end_time']
            
            if current_speaker != speaker:
                if current_speaker is not None:
                    dialogues.append(current_dialogue)
                current_speaker = speaker
                current_dialogue = {
                    "speaker_id": speaker,
                    "start_time": start,
                    "end_time": end,
                    "text": word
                }
            else:
                current_dialogue["end_time"] = end
                # Trata formatação de espaços e pontuação
                if word in [".", ",", "!", "?", ";", ":"]:
                    current_dialogue["text"] += word
                else:
                    current_dialogue["text"] += " " + word
                    
        if current_speaker is not None:
            dialogues.append(current_dialogue)
            
        return dialogues

    @staticmethod
    def split_transcript(
        conn: sqlite3.Connection,
        video_id: int,
        start_time: float,
        new_speaker_id: str,
        aplicar_seguintes: bool = False,
    ) -> float:
        """Divide a fala na palavra do timecode (ou na próxima) e retorna o timecode real aplicado.

        O novo falante vale só até o fim da fala dividida. Com ``aplicar_seguintes``, vale
        também para todas as falas seguintes do mesmo falante, até o fim do vídeo.
        """
        palavras = NarrativeRepository.get_transcript_words(conn, video_id)
        k = next((i for i, p in enumerate(palavras) if p["start_time"] >= start_time), None)
        if k is None:
            raise ValueError("Nenhuma palavra encontrada a partir desse timecode.")

        falante = palavras[k]["speaker_id"]
        # Ponto no meio da última palavra da fala: a próxima já é de outra pessoa.
        if k > 0 and palavras[k - 1]["end_time"] > start_time and palavras[k - 1]["speaker_id"] != falante:
            raise ValueError("Não há palavra desta fala depois desse ponto. Escolha um ponto antes da última palavra.")

        ids: List[int] = []
        for p in palavras[k:]:
            if p["speaker_id"] == falante:
                ids.append(p["id"])
            elif not aplicar_seguintes:
                break
        conn.executemany("UPDATE transcript SET speaker_id = ? WHERE id = ?", [(new_speaker_id, i) for i in ids])
        NarrativeRepository.sync_dialogue_utterances(conn, video_id)

        return palavras[k]["start_time"]

    @staticmethod
    def add_theme(conn: sqlite3.Connection, project_id: int, title: str, description: str = "") -> int:
        """Adiciona um tema narrativo ou retorna o ID se já existir."""
        cursor = conn.cursor()
        cursor.execute("SELECT id FROM theme WHERE project_id = ? AND title = ?", (project_id, title))
        row = cursor.fetchone()
        if row:
            return row['id']
            
        cursor.execute("INSERT INTO theme (project_id, title, description) VALUES (?, ?, ?)", (project_id, title, description))
        return cursor.lastrowid

    @staticmethod
    def get_themes(conn: sqlite3.Connection, project_id: int) -> List[Dict[str, Any]]:
        """Retorna todos os temas narrativos associados ao projeto."""
        cursor = conn.cursor()
        cursor.execute("SELECT id, title, description, IFNULL(pinned, 0) AS pinned FROM theme WHERE project_id = ? ORDER BY title", (project_id,))
        return [dict(r) for r in cursor.fetchall()]

    @staticmethod
    def add_relation(
        conn: sqlite3.Connection,
        project_id: int,
        subject_type: str,
        subject_id: str,
        predicate: str,
        object_type: str,
        object_id: str,
        weight: float = 1.0
    ) -> None:
        """Adiciona uma nova tripla no grafo relacional se não existir duplicata exata."""
        cursor = conn.cursor()
        cursor.execute("""
            SELECT id FROM relation 
            WHERE project_id = ? AND subject_type = ? AND subject_id = ? 
              AND predicate = ? AND object_type = ? AND object_id = ?
        """, (project_id, subject_type, str(subject_id), predicate, object_type, str(object_id)))
        if cursor.fetchone():
            return
            
        cursor.execute("""
            INSERT INTO relation (project_id, subject_type, subject_id, predicate, object_type, object_id, weight)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (project_id, subject_type, str(subject_id), predicate, object_type, str(object_id), weight))

    @staticmethod
    def add_transcript_theme(conn: sqlite3.Connection, transcript_id: int, theme_id: int, relevance: float = 1.0) -> None:
        """Associa uma palavra/bloco de transcrição a um tema narrativo."""
        conn.execute("""
            INSERT OR IGNORE INTO transcript_theme (transcript_id, theme_id, relevance)
            VALUES (?, ?, ?)
        """, (transcript_id, theme_id, relevance))

    @staticmethod
    def rename_speaker(
        conn: sqlite3.Connection,
        video_id: int,
        old_speaker_id: str,
        new_speaker_id: str,
        global_rename: bool = False,
        start_time: Optional[float] = None,
        end_time: Optional[float] = None
    ) -> None:
        """Atualiza o nome do falante na tabela transcript para o trecho indicado ou globalmente."""
        cursor = conn.cursor()
        if global_rename:
            cursor.execute("""
                UPDATE transcript 
                SET speaker_id = ? 
                WHERE video_id = ? AND speaker_id = ?
            """, (new_speaker_id, video_id, old_speaker_id))
        else:
            if start_time is None or end_time is None:
                raise ValueError("start_time e end_time são necessários para renomeação local.")
            cursor.execute("""
                UPDATE transcript 
                SET speaker_id = ? 
                WHERE video_id = ? AND speaker_id = ? AND start_time >= ? AND end_time <= ?
            """, (new_speaker_id, video_id, old_speaker_id, start_time - 0.05, end_time + 0.05))
        NarrativeRepository.sync_dialogue_utterances(conn, video_id)

    @staticmethod
    def edit_dialogue_segment(
        conn: sqlite3.Connection,
        video_id: int,
        start_time: float,
        end_time: float,
        new_text: str,
        speaker_id: str,
        audio_path: Optional[Path] = None,
        usar_neural: bool = False,
    ) -> str:
        """Atualiza o trecho via alinhamento forçado (LCS + energia/CTC) e ressincroniza turnos."""
        from src.transcription.alinhamento import realinhar_trecho

        cursor = conn.cursor()
        cursor.execute("""
            SELECT id, word, start_time, end_time, speaker_id, confidence
            FROM transcript
            WHERE video_id = ? AND start_time >= ? AND end_time <= ?
            ORDER BY start_time
        """, (video_id, start_time - 0.05, end_time + 0.05))
        todas_no_intervalo = [dict(r) for r in cursor.fetchall()]

        mesmo_falante = [r for r in todas_no_intervalo if r["speaker_id"] == speaker_id]
        if mesmo_falante:
            antigas = mesmo_falante
            ids_apagar = [r["id"] for r in mesmo_falante]
        elif len({r["speaker_id"] for r in todas_no_intervalo}) == 1:
            antigas = todas_no_intervalo
            ids_apagar = [r["id"] for r in todas_no_intervalo]
        else:
            antigas = []
            ids_apagar = []

        if ids_apagar:
            placeholders = ",".join("?" for _ in ids_apagar)
            cursor.execute(f"DELETE FROM transcript WHERE id IN ({placeholders})", ids_apagar)

        # Até onde o áudio pode corrigir as bordas: a palavra vizinha de cada lado (as desta
        # fala já saíram). Vizinha que se sobrepõe à fala não deixa folga nenhuma.
        fala_ini = min([float(start_time)] + [float(r["start_time"]) for r in antigas])
        fala_fim = max([float(end_time)] + [float(r["end_time"]) for r in antigas])
        limite_ini = cursor.execute(
            "SELECT MAX(end_time) FROM transcript WHERE video_id = ? AND start_time < ?", (video_id, fala_ini)
        ).fetchone()[0]
        limite_fim = cursor.execute(
            "SELECT MIN(start_time) FROM transcript WHERE video_id = ? AND end_time > ?", (video_id, fala_fim)
        ).fetchone()[0]

        alinhadas, modo = realinhar_trecho(
            audio_path=audio_path,
            palavras_antigas=antigas,
            novo_texto=new_text,
            start_time=start_time,
            end_time=end_time,
            speaker_id=speaker_id,
            usar_neural=usar_neural,
            limite_ini=0.0 if limite_ini is None else limite_ini,
            limite_fim=float("inf") if limite_fim is None else limite_fim,
        )
        if alinhadas:
            cursor.executemany("""
                INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id, confidence, search_text)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            """, [
                (
                    video_id,
                    p["word"],
                    p["start_time"],
                    p["end_time"],
                    p["speaker_id"],
                    p.get("confidence", 1.0),
                    p["word"].lower().strip(),
                )
                for p in alinhadas
            ])
        NarrativeRepository.sync_dialogue_utterances(conn, video_id)
        return modo

    @staticmethod
    def add_theme_segment_manual(conn: sqlite3.Connection, theme_id: int, project_id: int, video_id: int, start_time: float, end_time: float, speaker_id: str, text_excerpt: str) -> int:
        """Cria uma associação manual entre vídeo e tema (origem 'manual'; desfaz a exclusão do trecho)."""
        from src.db.repositories import theme_links
        return theme_links.adicionar_vinculo_manual(
            conn, theme_id, project_id, video_id, start_time, end_time, speaker_id, text_excerpt)

    @staticmethod
    def delete_theme_segment(conn: sqlite3.Connection, segment_id: int) -> None:
        """Remove a associação entre trecho e tema e lembra que a pessoa o tirou (não volta no reagrupamento)."""
        from src.db.repositories import theme_links
        theme_links.remover_vinculo(conn, segment_id)

