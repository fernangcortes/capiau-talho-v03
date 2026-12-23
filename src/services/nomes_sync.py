"""Nome dado a um rosto chega sozinho a todos os textos da mídia.

Dois passos: (1) na hora, sem IA, troca o nome antigo ou provisório onde ele está escrito;
(2) numa fila em segundo plano, a IA põe o nome onde o texto era genérico ("um homem") e
revisa título, descrição e resumo do vídeo. A fila espera alguns segundos sem novidade, para
que nomear dez grupos seguidos vire uma tarefa só, e cada quadro seja reescrito uma vez.
"""
import sqlite3
import threading
from typing import Any, Dict, List, Optional, Sequence, Set

from src.db.connection import get_db
from src.db.repositories.entities import NON_IDENTIFYING_NAMES, PLACEHOLDER_NAME_PREFIX, is_identifying_name
from src.nlp import nomes_nos_textos as T

ESPERA_S = 20.0
_MESMO_QUADRO_S = 0.6

_trava = threading.Lock()
_rodando = threading.Lock()
_pendentes: Dict[int, Dict[str, Any]] = {}
_relogios: Dict[int, threading.Timer] = {}


def rostos(face_ids: Sequence[int], conn: Optional[sqlite3.Connection] = None) -> List[Dict[str, Any]]:
    """Situação dos rostos ANTES da mudança: chame antes de gravar o nome novo."""
    if conn is None:
        with get_db() as propria:
            return rostos(face_ids, propria)
    saida: List[Dict[str, Any]] = []
    ids = list(face_ids)
    for i in range(0, len(ids), 500):
        lote = ids[i:i + 500]
        saida += [dict(zip(("id", "nome", "photo_id", "video_id", "ts"), r)) for r in conn.execute(
            f"SELECT id, name, photo_id, video_id, timestamp FROM face WHERE id IN ({','.join('?' * len(lote))})", lote)]
    return saida


def rostos_do_grupo(project_id: int, cluster_id: int) -> List[Dict[str, Any]]:
    with get_db() as conn:
        ids = [r[0] for r in conn.execute("SELECT id FROM face WHERE project_id = ? AND cluster_id = ?", (project_id, cluster_id))]
        return rostos(ids, conn)


def apos_nomear(project_id: int, antes: List[Dict[str, Any]], novo: Optional[str]) -> None:
    """Chame depois de gravar. `novo` vazio = a identificação foi retirada. Nunca derruba a rotulagem."""
    try:
        _apos_nomear(project_id, antes, novo)
    except Exception as e:
        print(f"[Nomes] Falha ao levar o nome aos textos: {e}")


def _apos_nomear(project_id: int, antes: List[Dict[str, Any]], novo: Optional[str]) -> None:
    novo = (novo or "").strip()
    alvo = novo if is_identifying_name(novo) else None
    busca: List[Any] = []
    fotos: Set[int] = {r["photo_id"] for r in antes if r["photo_id"] is not None}
    quadros: Dict[int, Set[float]] = {}
    por_nome: Dict[str, List[Dict[str, Any]]] = {}
    for r in antes:
        if r["photo_id"] is None and r["video_id"] is not None:
            quadros.setdefault(r["video_id"], set()).add(r["ts"] or 0.0)
        velho = (r["nome"] or "").strip()
        if velho and velho != novo and velho not in NON_IDENTIFYING_NAMES:
            por_nome.setdefault(velho, []).append(r)
    with get_db() as conn:
        outros = T.nomes_do_projeto(conn, project_id) if por_nome else []
        for velho, lista in por_nome.items():
            # Mídia em que OUTRO rosto ainda tem o nome antigo: ali ele continua certo
            f_ficou: Set[int] = set()
            v_ficou: Dict[int, List[float]] = {}
            for foto, video, ts in conn.execute("SELECT photo_id, video_id, timestamp FROM face WHERE project_id = ? AND name = ?", (project_id, velho)):
                if foto is not None:
                    f_ficou.add(foto)
                elif video is not None:
                    v_ficou.setdefault(video, []).append(ts or 0.0)
            f = T.trocador(velho, alvo or "uma pessoa", outros)
            so_fotos = sorted({r["photo_id"] for r in lista if r["photo_id"] is not None} - f_ficou)
            onde: Dict[int, List[float]] = {}
            for r in lista:
                if r["photo_id"] is None and r["video_id"] is not None:
                    ts = r["ts"] or 0.0
                    if not any(abs(ts - t) <= _MESMO_QUADRO_S for t in v_ficou.get(r["video_id"], ())):
                        onde.setdefault(r["video_id"], []).append(ts)
            if so_fotos:
                T.aplicar_nas_fotos(conn, project_id, f, so_fotos)
                T.aplicar_nos_temas(conn, project_id, f, so_fotos)
                busca += [(f, {"photo_id": i}) for i in so_fotos]
            if onde:
                T.aplicar_nos_quadros(conn, project_id, f, onde)
                busca += [(f, {"video_id": v, "tempos": ts}) for v, ts in onde.items()]
                # No texto do vídeo só o provisório é troca certa: um nome real pode ter vindo da fala
                inteiros = [v for v in onde if v not in v_ficou]
                if alvo and velho.startswith(PLACEHOLDER_NAME_PREFIX) and inteiros:
                    T.aplicar_nos_videos(conn, project_id, f, inteiros)
        conn.commit()
    agendar(project_id, busca, fotos, quadros)


def renomear(conn: sqlite3.Connection, project_id: int, antigo: str, novo: str) -> Dict[str, int]:
    """Nome corrigido (ou juntado a outro) no projeto inteiro: textos na hora, busca pela fila."""
    f, feito = T.trocar_no_projeto(conn, project_id, antigo, novo)
    agendar(project_id, [(f, {})])
    return feito


def agendar(project_id: int, busca: Sequence[Any] = (), fotos: Sequence[int] = (), quadros: Optional[Dict[int, Any]] = None) -> None:
    with _trava:
        p = _pendentes.setdefault(project_id, {"busca": [], "fotos": set(), "quadros": {}})
        p["busca"] += list(busca)
        p["fotos"] |= set(fotos)
        for vid, tempos in (quadros or {}).items():
            p["quadros"].setdefault(vid, set()).update(tempos)
        velho = _relogios.pop(project_id, None)
        if velho:
            velho.cancel()
        t = _relogios[project_id] = threading.Timer(ESPERA_S, executar, (project_id,))
        t.daemon = True
        t.start()


def conferir_falas(project_id: int, task_key: Optional[str] = None) -> int:
    """Grafia dos nomes na fala e nos resumos pelo cadastro (nlp/vocabulario.py), sem IA. Devolve quantos vídeos mudaram."""
    from src.core.tasks import TASK_MANAGER
    from src.db.repositories.narrative import NarrativeRepository
    from src.nlp import vocabulario
    from src.search.semantic import SemanticSearch

    with get_db() as conn:
        r = vocabulario.corrigir_projeto(conn, project_id)
        conn.commit()
        duvidas = vocabulario.sugestoes(conn, project_id) if task_key else {}
        tipos = {i: conn.execute("SELECT video_type FROM video WHERE id = ?", (i,)).fetchone()[0] for i in r["falas"]}
        falas = {i: NarrativeRepository.get_transcript_dialogues(conn, i) for i in r["falas"]}
    for i, dialogos in falas.items():
        SemanticSearch.get_instance().index_transcript_chunks(project_id, i, dialogos, tipos[i] or "interview")
    trocas = list(dict.fromkeys(t for d in r.values() for lista in d.values() for t in lista))
    if trocas and task_key:
        TASK_MANAGER.add_log(task_key, f"[SCAN] Grafia conferida em {len(r['falas'])} falas e {len(r['textos'])} resumos: "
                                       + ", ".join(f"{a} -> {b}" for a, b in trocas[:20]), "SUCCESS")
    if duvidas:
        TASK_MANAGER.add_log(task_key, "[SCAN] Nomes na fala para você conferir (nada foi trocado): "
                                       + ", ".join(f"{a} -> {b} ({n}x)" for (a, b), n in duvidas.items()), "WARNING")
    return len(set(r["falas"]) | set(r["textos"]))


def executar(project_id: int) -> Dict[str, int]:
    """Processa o que está na fila do projeto."""
    from src.core.tasks import TASK_MANAGER
    from src.nlp import enrichment_engine as M
    from src.search.semantic import SemanticSearch
    from src.services.settings_service import SettingsService

    feito = {"trocas_na_busca": 0, "grafia": 0, "fotos": 0, "quadros": 0, "videos": 0}
    with _rodando:
        with _trava:
            p = _pendentes.pop(project_id, None)
            _relogios.pop(project_id, None)
        if not p:
            return feito
        chave = f"enrich-faces-{project_id}"
        TASK_MANAGER.remove_progress(chave)  # um cancelamento antigo não vale para esta rodada
        TASK_MANAGER.update_progress(chave, 0.0, "running", task_type="enrich", label="Nomes nas descrições")
        try:
            feito["trocas_na_busca"] = SemanticSearch.get_instance().trocar_nos_textos(project_id, p["busca"])
            feito["grafia"] = conferir_falas(project_id, chave)
            total = len(p["fotos"]) + len(p["quadros"])
            if SettingsService.get_settings(project_id).get("enrichment.auto_names"):
                n = 0
                for foto in sorted(p["fotos"]):
                    if TASK_MANAGER.is_cancelled(chave):
                        break
                    feito["fotos"] += bool(M.enrich_photo(project_id, foto, task_key=chave))
                    n += 1
                    TASK_MANAGER.update_progress(chave, round(100.0 * n / total, 1), "running", task_type="enrich")
                for vid, tempos in p["quadros"].items():
                    if TASK_MANAGER.is_cancelled(chave):
                        break
                    q = M.enrich_video_frames(project_id, vid, only_timestamps=sorted(tempos), task_key=chave)
                    feito["quadros"] += q
                    feito["videos"] += bool(q and M.revisar_texto_do_video(project_id, vid, task_key=chave))
                    n += 1
                    TASK_MANAGER.update_progress(chave, round(100.0 * n / total, 1), "running", task_type="enrich")
            if TASK_MANAGER.is_cancelled(chave):
                TASK_MANAGER.update_progress(chave, 100.0, "cancelled", task_type="enrich")
            else:
                TASK_MANAGER.update_progress(chave, 100.0, "finished", task_type="enrich", log_message=(
                    f"[FINISHED] Nomes atualizados: {feito['fotos']} fotos, {feito['quadros']} quadros, "
                    f"{feito['videos']} títulos/resumos; grafia corrigida em {feito['grafia']} vídeos."))
        except Exception as e:
            TASK_MANAGER.update_progress(chave, 0.0, "failed", task_type="enrich", log_message=f"[ERROR] Falha: {e}")
    return feito
