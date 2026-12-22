"""Rotas do lote de fotos pela API do Google (ver src/services/lote_fotos.py)."""
import re
import subprocess
import sys
import time
from typing import List

from fastapi import APIRouter, Depends, HTTPException, Query

from src.api.security import require_local_auth
from src.config import CONFIG
from src.core.tasks import WORKER_LOGS_DIR, worker_is_running, write_worker_pid
from src.search.semantic import SemanticSearch
from src.services import lote_fotos
from src.services.lote_fotos import LoteIndisponivel
from src.worker_lote import WORKER_TYPE

router = APIRouter()


def _lancar(args: List[str]) -> int:
    """Worker em processo separado, mesmo caminho do worker de transcrição."""
    for tipo in (WORKER_TYPE, "vision", "asr"):
        vivo = worker_is_running(tipo)
        if vivo:
            raise HTTPException(409, f"Já existe um processo em lote rodando (PID {vivo['pid']}). Espere terminar.")
    carimbo = time.strftime("%Y%m%d_%H%M%S")
    WORKER_LOGS_DIR.mkdir(parents=True, exist_ok=True)
    logs = [str(WORKER_LOGS_DIR / f"worker_{WORKER_TYPE}_{carimbo}.{s}.log") for s in ("out", "err")]
    SemanticSearch.get_instance().suspend_for_worker()
    try:
        r = subprocess.run([sys.executable, str(CONFIG.BASE_DIR / "scripts" / "launch_detached.py"),
                            sys.executable, "-m", "src.worker_lote", *args, "--stdout", logs[0], "--stderr", logs[1]],
                           capture_output=True, text=True, timeout=30)
    except Exception as e:
        raise HTTPException(500, f"Falha ao lançar o lote: {type(e).__name__}") from e
    achado = re.search(r"PID:\s*(\d+)", r.stdout or "")
    if r.returncode != 0 or not achado:
        raise HTTPException(500, f"O lançador falhou: {(r.stderr or r.stdout or 'sem mensagem').strip()[:200]}")
    pid = int(achado.group(1))
    write_worker_pid(WORKER_TYPE, pid)
    return pid


@router.get("/api/project/{project_id}/lote-fotos")
def estado_do_lote(project_id: int, force: bool = Query(False, description="Prévia incluindo as já analisadas.")):
    """Lote aberto (com o estado no Google) ou, sem lote, a prévia do que seria enviado."""
    try:
        lote = lote_fotos.aberto(project_id)
        if lote:
            google = lote_fotos.consultar(lote)
            return {"lote": lote_fotos.resumo(lote, google), "previa": None}
        ultimo = next(iter(lote_fotos.listar(project_id)), None)
        return {"lote": None, "ultimo": lote_fotos.resumo(ultimo) if ultimo else None,
                "previa": lote_fotos.previa(project_id, force)}
    except LoteIndisponivel as e:
        raise HTTPException(400, str(e)) from e


@router.post("/api/project/{project_id}/lote-fotos", dependencies=[Depends(require_local_auth)])
def enviar_lote(project_id: int, force: bool = Query(False)):
    """Envia as fotos pendentes (ou todas, com force) ao Google, com metade do preço."""
    try:
        if lote_fotos.aberto(project_id):
            raise HTTPException(409, "Já existe um lote de fotos em andamento neste projeto.")
        previa = lote_fotos.previa(project_id, force)
    except LoteIndisponivel as e:
        raise HTTPException(400, str(e)) from e
    if not previa["count"]:
        return {"status": "success", "count": 0, "message": "Nenhuma foto pendente de análise."}
    pid = _lancar(["--project", str(project_id), "--enviar", *(["--force"] if force else [])])
    return {"status": "success", "pid": pid, **previa}


@router.post("/api/project/{project_id}/lote-fotos/aplicar", dependencies=[Depends(require_local_auth)])
def aplicar_lote(project_id: int):
    """Grava nas fotos as respostas do lote que o Google já terminou."""
    lote = lote_fotos.aberto(project_id)
    if not lote:
        raise HTTPException(404, "Nenhum lote aberto neste projeto.")
    try:
        pronto = lote_fotos.consultar(lote)["pronto"]
    except LoteIndisponivel as e:
        raise HTTPException(400, str(e)) from e
    if not pronto:
        raise HTTPException(409, "O Google ainda não terminou este lote.")
    return {"status": "success", "pid": _lancar(["--aplicar", lote["id"]]), "lote": lote["id"]}


@router.delete("/api/project/{project_id}/lote-fotos", dependencies=[Depends(require_local_auth)])
def descartar_lote(project_id: int):
    """Desiste do lote aberto. As fotos ficam como estão."""
    lote = lote_fotos.aberto(project_id)
    if not lote:
        raise HTTPException(404, "Nenhum lote aberto neste projeto.")
    if worker_is_running(WORKER_TYPE):
        raise HTTPException(409, "O lote está sendo aplicado agora. Espere terminar.")
    return {"status": "success", "lote": lote_fotos.resumo(lote_fotos.descartar(lote["id"]))}
