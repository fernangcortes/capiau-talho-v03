"""Envia ou aplica um lote (fotos, quadros ou resumos), FORA do processo do servidor web.

    python -m src.worker_lote --project 2 --enviar [--force] [--ids 1,2,3]
    python -m src.worker_lote --aplicar fotos_20261221_230000_p2
    python -m src.worker_lote --project 2 --tipo quadros --enviar --termo "lente 33mm" [--dica "..."]
    python -m src.worker_lote --project 2 --tipo resumos --enviar [--force]

Separado do servidor pelos mesmos motivos de src/worker_vision.py: CLIP, paleta e temas
ocupam a CPU, e o Qdrant embutido só aceita um processo por vez.
"""
import argparse
import sys

from src.core.tasks import TASK_MANAGER, clear_worker_pid, worker_progress_file, write_worker_pid
from src.services import lote_fotos, lote_quadros, lote_resumos

WORKER_TYPE = "lote"
TIPOS = {"fotos": lote_fotos, "quadros": lote_quadros, "resumos": lote_resumos}


def main() -> int:
    p = argparse.ArgumentParser(description="Lote de fotos, quadros de vídeo ou resumos.")
    p.add_argument("--project", type=int)
    p.add_argument("--enviar", action="store_true")
    p.add_argument("--aplicar", metavar="LOTE")
    p.add_argument("--force", action="store_true", help="Inclui as fotos já analisadas.")
    p.add_argument("--ids", help="IDs separados por vírgula.")
    p.add_argument("--tipo", choices=sorted(TIPOS), default="fotos")
    p.add_argument("--termo", default="", help="Quadros: refaz os que citam este termo.")
    p.add_argument("--dica", default="", help="Quadros: observação opcional para a IA.")
    a = p.parse_args()
    if bool(a.enviar) == bool(a.aplicar) or (a.enviar and not a.project):
        p.error("use --project N --enviar, ou --aplicar LOTE")
    if a.aplicar:
        a.tipo = a.aplicar.split("_")[0] if a.aplicar.split("_")[0] in TIPOS else a.tipo
    modulo, nome, tarefa = TIPOS[a.tipo], f"Lote de {a.tipo}", f"lote-{a.tipo}"

    TASK_MANAGER.enable_file_sink(worker_progress_file(WORKER_TYPE))
    write_worker_pid(WORKER_TYPE)

    def publicar(pct: float, texto: str, status: str = "running") -> None:
        TASK_MANAGER.update_progress(tarefa, pct, status, task_type="vision", label=texto)
    try:
        if a.enviar:
            publicar(0.0, f"{nome}: montando e enviando")
            ids = [int(x) for x in a.ids.split(",") if x.strip()] if a.ids else None
            if a.tipo == "fotos":
                lote = lote_fotos.enviar(a.project, force=a.force, ids=ids)
            elif a.tipo == "quadros":
                lote = lote_quadros.enviar(a.project, termo=a.termo, dica=a.dica)
            else:
                lote = lote_resumos.enviar(a.project, todos=a.force, ids=ids)
            publicar(100.0, f"{nome} enviado: {len(lote['itens'])} pedidos", "finished")
            print(lote["id"])
        else:
            publicar(0.0, f"{nome}: aplicando respostas")
            lote = modulo.aplicar(a.aplicar, lambda n, t: publicar(n / t * 100.0, f"{nome}: {n} de {t}"))
            publicar(100.0, f"{nome} aplicado: {len(lote['aplicados'])} ok, {len(lote['falhas'])} falhas", "finished")
        return 0
    except Exception as e:
        print(f"[Lote] {e}", file=sys.stderr)
        publicar(0.0, f"{nome}: {e}", "failed")
        return 1
    finally:
        clear_worker_pid(WORKER_TYPE, only_if_owner=True)


if __name__ == "__main__":
    sys.exit(main())
