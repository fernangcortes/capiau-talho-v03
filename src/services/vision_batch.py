"""Execucao em lote da analise de visao (videos + fotos).

Extraido do endpoint analyze-all-vision para poder rodar TAMBEM fora do
processo do servidor web (ver src/worker_vision.py).

Por que a separacao existe: rodar o lote dentro do servidor via BackgroundTasks
sufoca o event loop e derruba a interface INTEIRA -- medido em 15/07/2026 na
rodada do E1.T5: servidor sem responder a nada (nem /docs) por horas, com
1,08 nucleo em uso e 3 dos 4 nucleos ociosos. A rodada em si seguia normal;
so a interface morria. Esta e a solucao paliativa ate o E4.D (fila persistente
+ worker) da Etapa 4.

Cuidado com log: o console desta maquina e cp1252 e nao codifica '->' unicode,
'<=' nem emoji. Ver a convencao em docs/planos/PLANO_IMPLEMENTACAO.md.
"""
from pathlib import Path
from typing import Any, List

from src.core.tasks import TASK_MANAGER
from src.db.connection import get_db
from src.services.burst_service import group_photo_bursts, ordenar_sem_data, replicate_to_members
from src.services.hora_midia import guardar_datas, hora_da_midia
from src.services.pipeline import PipelineService

# Chave do item que resume a rodada inteira na tela de Tarefas. Sem ele a tela so
# mostraria a midia da vez, sem nocao de "quanto falta".
BATCH_KEY = "lote-visao"


def _select_videos(conn, project_id: int, force: bool) -> List[Any]:
    """Videos no escopo da visao. As entrevistas (video_type='interview') ficam
    de fora de proposito -- elas vao por transcricao.

    'transcribed' diz que a ULTIMA etapa foi a fala, nao que a imagem ficou para
    tras: entra na fila so quem nao tem marca nenhuma de analise de imagem."""
    cursor = conn.cursor()
    if force:
        cursor.execute(
            "SELECT id, filename, filepath, duration FROM video "
            "WHERE project_id = ? AND video_type IN ('broll', 'unknown')",
            (project_id,),
        )
    else:
        cursor.execute(
            "SELECT id, filename, filepath, duration FROM video "
            "WHERE project_id = ? AND video_type IN ('broll', 'unknown') "
            "AND (status IN ('ingested', 'analyzing', 'error') "
            "     OR (status = 'transcribed' AND esforco_analisado IS NULL "
            "         AND NOT EXISTS (SELECT 1 FROM video_keyframe k WHERE k.video_id = video.id)))",
            (project_id,),
        )
    return cursor.fetchall()


def _select_photos(conn, project_id: int, force: bool) -> List[Any]:
    cursor = conn.cursor()
    if force:
        cursor.execute("SELECT id, filepath, recorded_at FROM photo WHERE project_id = ?", (project_id,))
    else:
        cursor.execute(
            "SELECT id, filepath, recorded_at FROM photo WHERE project_id = ? "
            "AND status IN ('ingested', 'pending', 'error')",
            (project_id,),
        )
    return cursor.fetchall()


def fotos_para_rajada(conn, photo_rows: List[Any]) -> List[dict]:
    """Fotos na ordem em que as rajadas sao procuradas (pasta, depois hora da foto).

    A hora vem do banco; so na falta dela o original e lido, e ai a data ja fica
    guardada para valer depois com o HD desligado. Foto sem hora conhecida leva
    mtime None e vai para o fim, na ordem do numero do arquivo: quem agrupa essas
    e a semelhanca, com mais exigencia (ver group_photo_bursts).
    """
    photos_with_time, novas = [], []
    for p in photo_rows:
        path = Path(p['filepath'])
        hora = hora_da_midia(p['recorded_at'], path, "photo")
        if hora and hora.origem != "banco":
            novas.append((hora.texto, p["id"]))
        photos_with_time.append({
            "id": p["id"],
            "filepath": path,
            "mtime": hora.instante if hora else None,
            "parent_dir": str(path.parent),
        })
    if novas:
        guardar_datas(conn, "photo", novas)

    com_data = [f for f in photos_with_time if f["mtime"] is not None]
    sem_data = [f for f in photos_with_time if f["mtime"] is None]
    if sem_data:
        print(f"[VisionBatch] ATENCAO: {len(sem_data)} de {len(photo_rows)} fotos sem data "
              f"(nem no banco, nem com o original acessivel). Serao agrupadas pelo numero do arquivo "
              f"e pela semelhanca, com limite mais alto. Conecte o drive de origem para ler as datas.")

    # O nome desempata: a hora tem precisao de segundo e uma rajada cabe num so
    com_data.sort(key=lambda x: (x["parent_dir"], x["mtime"], x["filepath"].name))
    return com_data + ordenar_sem_data(sem_data)


def run_vision_batch(project_id: int, force_videos: bool = False, force_photos: bool = False) -> None:
    """Analisa a visao de todos os videos e fotos pendentes (ou todos, se force).

    Os dois 'force' sao separados porque retomar uma rodada interrompida quase
    sempre quer regras diferentes: pular os videos ja refeitos (force_videos=False)
    mas ainda refazer as fotos (force_photos=True), ja que a fase de fotos --
    onde o agrupamento de rajadas economiza -- pode nem ter comecado.
    """
    with get_db() as conn:
        video_rows = _select_videos(conn, project_id, force_videos)
        photo_rows = _select_photos(conn, project_id, force_photos)

    print(f"[VisionBatch] Projeto {project_id}: {len(video_rows)} videos e "
          f"{len(photo_rows)} fotos na fila "
          f"(force_videos={force_videos}, force_photos={force_photos}).")

    total_units = len(video_rows) + len(photo_rows)
    done_units = 0

    def _publish(label: str, status: str = "running") -> None:
        pct = (done_units / total_units * 100.0) if total_units else 100.0
        TASK_MANAGER.update_progress(BATCH_KEY, pct, status, task_type="vision", label=label)

    # 1. Videos (b-roll)
    for idx, v in enumerate(video_rows, start=1):
        try:
            _publish(f"Lote de visão — vídeo {idx} de {len(video_rows)}: {v['filename']}")
            print(f"[VisionBatch] ({idx}/{len(video_rows)}) Video {v['id']}: {v['filename']}")
            PipelineService.analyze_video_vision(v['id'], Path(v['filepath']), v['duration'])
        except Exception as e:
            print(f"[VisionBatch] Erro no video ID {v['id']}: {e}")
        done_units += 1

    # 2. Fotos: agrupa rajadas por semelhanca visual (CLIP local) e analisa 1 por grupo
    with get_db() as conn:
        photos_with_time = fotos_para_rajada(conn, photo_rows)

    if not photos_with_time:
        print("[VisionBatch] Nenhuma foto na fila. Lote concluido.")
        _publish("Lote de visão concluído", status="finished")
        return

    sem_hora = sum(f["mtime"] is None for f in photos_with_time)
    _publish(f"Lote de visão — agrupando {len(photos_with_time)} fotos em rajadas"
             + (f" ({sem_hora} sem data, pela semelhança)" if sem_hora else ""))
    groups = group_photo_bursts(project_id, photos_with_time)
    print(f"[VisionBatch] {len(photos_with_time)} fotos agrupadas em {len(groups)} chamadas de visao.")

    for gidx, group in enumerate(groups, start=1):
        leader = group.leader
        try:
            _publish(f"Lote de visão — rajada {gidx} de {len(groups)} "
                     f"({len(photo_rows)} fotos no total)")
            print(f"[VisionBatch] ({gidx}/{len(groups)}) Foto lider {leader['id']} "
                  f"(+{len(group.members)} na rajada)")
            PipelineService.analyze_photo_vision(leader["id"], leader["filepath"])
        except Exception as ex:
            print(f"[VisionBatch] Falha na analise da foto {leader['id']}: {ex}")
            done_units += 1 + len(group.members)
            continue

        if group.members:
            for m in group.members:
                TASK_MANAGER.update_progress(f"photo-{m['id']}", 0.0, "running", task_type="vision")
            try:
                replicate_to_members(project_id, group)
            except Exception as ex:
                print(f"[VisionBatch] Falha ao replicar rajada da foto {leader['id']}: {ex}")
            for m in group.members:
                TASK_MANAGER.update_progress(f"photo-{m['id']}", 100.0, "finished", task_type="vision")

        done_units += 1 + len(group.members)

    _publish("Lote de visão concluído", status="finished")
    print("[VisionBatch] Lote concluido.")
