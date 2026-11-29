"""Helpers compartilhados de análise, renderização e cache de áudio (`audio_render`).

Extraído de `src/api/routes/media.py` para uso conjunto entre rotas REST,
`ChatAgentService` e o registro único de ferramentas (`src/tools/`), evitando
imports cruzados com módulos de rota que arrastam `fastapi` e `cv2`.
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import sqlite3
from pathlib import Path
from typing import Any, Optional

from src.config import CONFIG
from src.core.tasks import TASK_MANAGER
from src.db.connection import get_db
from src.services.settings_service import SettingsService

# Teto de tamanho do analysis_json gravado no cache (audio_render.analysis_json).
ANALISE_AUDIO_CACHE_TETO_BYTES = 262144
RE_HASH_CADEIA_AUDIO = re.compile(r"^[0-9a-f]{64}$")
PREVIA_AUDIO_S = 15.0


def audio_tratado_dir() -> Path:
    """Diretório base dos WAVs tratados derivados, resolvido dinamicamente sobre CONFIG.BASE_DIR."""
    return Path(CONFIG.BASE_DIR) / "data" / "audio_tratado"


def hash_analise_audio(video_id: int, in_s: Optional[float], out_s: Optional[float]) -> str:
    """chain_hash fixo do contrato C2 para a pré-análise pura."""
    base = f"analysis|{video_id}|{in_s}|{out_s}"
    return hashlib.sha256(base.encode("utf-8")).hexdigest()


def json_seguro_para_resposta(valor: Any) -> Any:
    """Copia dicts/listas/tuplas trocando float não-finito por None para JSON HTTP."""
    if isinstance(valor, float):
        return valor if math.isfinite(valor) else None
    if isinstance(valor, dict):
        return {chave: json_seguro_para_resposta(v) for chave, v in valor.items()}
    if isinstance(valor, (list, tuple)):
        return [json_seguro_para_resposta(v) for v in valor]
    return valor


def garantir_envelope_momentos(diag: dict) -> dict:
    """Garante envelope/momentos como listas em um diag vindo de cache legado."""
    if not isinstance(diag.get("envelope"), list):
        diag["envelope"] = []
    if not isinstance(diag.get("momentos"), list):
        diag["momentos"] = []
    return diag


def limiares_audio(project_id: Optional[int]) -> Optional[dict]:
    """Limiares de avaliação vindos das configurações audio.analise.*."""
    settings = SettingsService.get_settings(project_id)
    limiares = {}
    for nome in (
        "alvo_lufs",
        "teto_dbtp",
        "clip_pct_grave",
        "piso_ruido_alto",
        "piso_ruido_medio",
        "lra_esmagado",
        "lra_amplo",
        "correlacao_estereo",
    ):
        try:
            limiares[nome] = settings.get(f"audio.analise.{nome}")
        except KeyError:
            continue
    return limiares or None


def sem_tabela_audio_render(err: sqlite3.OperationalError) -> bool:
    return "no such table" in str(err).lower()


def audio_cache_obter(conn: sqlite3.Connection, video_id: int, chain_hash: str):
    """Lê a linha de cache na tabela audio_render."""
    try:
        return conn.execute(
            "SELECT analysis_json FROM audio_render WHERE video_id = ? AND chain_hash = ?",
            (video_id, chain_hash),
        ).fetchone()
    except sqlite3.OperationalError as err:
        if sem_tabela_audio_render(err):
            return None
        raise


def fonte_disponivel(video: dict, video_id: int) -> Optional[str]:
    """Origem acessível agora, na preferência: 'original' | 'proxy' | None."""
    if Path(video["filepath"]).exists():
        return "original"
    if (Path(CONFIG.PROXIES_DIR) / f"proxy_vid_{video_id}.mp4").exists():
        return "proxy"
    return None


def audio_cache_gravar(
    conn: sqlite3.Connection,
    video_id: int,
    in_s: Optional[float],
    out_s: Optional[float],
    chain_hash: str,
    analysis_json: str,
) -> None:
    """Grava o diagnóstico como linha 'ready' na audio_render."""
    try:
        conn.execute(
            "INSERT OR REPLACE INTO audio_render "
            "(video_id, in_s, out_s, chain_hash, chain_json, status, analysis_json) "
            "VALUES (?, ?, ?, ?, '[]', 'ready', ?)",
            (video_id, in_s, out_s, chain_hash, analysis_json),
        )
        conn.commit()
    except sqlite3.OperationalError as err:
        if sem_tabela_audio_render(err):
            print(
                f"[AudioAnalysis] Tabela audio_render ainda nao existe no banco; "
                f"analise do video {video_id} concluiu sem cache."
            )
            return
        raise


def ref_audio_tratado(video_id: int, chain_hash: str) -> str:
    """Caminho RELATIVO ao BASE_DIR no formato do contrato F3 (clip.effects.ref)."""
    return f"data/audio_tratado/{video_id}/{chain_hash}.wav"


def wav_do_render(video_id: int, chain_hash: str) -> Path:
    """Caminho ABSOLUTO do WAV derivado, com guarda estrita de confinamento."""
    if not RE_HASH_CADEIA_AUDIO.fullmatch(str(chain_hash)):
        raise ValueError(f"chain_hash invalido: {chain_hash!r}")
    base = audio_tratado_dir().resolve()
    candidato = (base / str(video_id) / f"{chain_hash}.wav").resolve()
    if not candidato.is_relative_to(base):
        raise ValueError("caminho fora de data/audio_tratado")
    return candidato


def task_key_render(video_id: int, chain_hash: str) -> str:
    """Chave do progresso na tela de Tarefas (TaskManager) para um render."""
    return f"audio-render-{video_id}-{chain_hash[:12]}"


def render_cache_obter(conn: sqlite3.Connection, video_id: int, chain_hash: str):
    """Lê a linha de render na audio_render."""
    try:
        return conn.execute(
            "SELECT * FROM audio_render WHERE video_id = ? AND chain_hash = ?",
            (video_id, chain_hash),
        ).fetchone()
    except sqlite3.OperationalError as err:
        if sem_tabela_audio_render(err):
            return None
        raise


def render_cache_gravar(
    conn: sqlite3.Connection,
    video_id: int,
    in_s: Optional[float],
    out_s: Optional[float],
    chain_hash: str,
    cadeia: list,
    path_ref: str,
    status: str,
    analysis_json: Optional[str] = None,
) -> None:
    """Upsert da linha de render na tabela audio_render."""
    try:
        conn.execute(
            "INSERT INTO audio_render "
            "(video_id, in_s, out_s, chain_hash, chain_json, path, status, analysis_json) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(video_id, chain_hash) DO UPDATE SET "
            "in_s=excluded.in_s, out_s=excluded.out_s, chain_json=excluded.chain_json, "
            "path=excluded.path, status=excluded.status, analysis_json=excluded.analysis_json, "
            "created_at=CURRENT_TIMESTAMP",
            (
                video_id,
                in_s,
                out_s,
                chain_hash,
                json.dumps(list(cadeia)),
                path_ref,
                status,
                analysis_json,
            ),
        )
        conn.commit()
    except sqlite3.OperationalError as err:
        if sem_tabela_audio_render(err):
            print(
                f"[AudioRender] Tabela audio_render ainda nao existe; render do "
                f"video {video_id} segue sem cache persistente."
            )
            return
        raise


def corrigir_ready_sem_arquivo(conn: sqlite3.Connection, video_id: int, chain_hash: str) -> None:
    """Corrige estado para 'failed' quando a linha dizia ready mas o WAV sumiu."""
    msg = (
        "Arquivo derivado ausente no disco; estado 'ready' corrigido para 'failed'. "
        "Aplique a cadeia novamente."
    )
    try:
        conn.execute(
            "UPDATE audio_render SET status = 'failed', analysis_json = ? "
            "WHERE video_id = ? AND chain_hash = ?",
            (json.dumps({"antes": None, "depois": None, "erro": msg}), video_id, chain_hash),
        )
        conn.commit()
    except sqlite3.OperationalError as err:
        if sem_tabela_audio_render(err):
            return
        raise
    print(f"[AudioRender] Video {video_id}: WAV do hash {chain_hash[:12]} sumiu; linha corrigida para failed.")


def parse_analysis_render(linha):
    """Extrai (antes, depois, erro) do analysis_json de uma linha de render."""
    bruto = linha["analysis_json"]
    if not bruto:
        return None, None, None
    dados = json.loads(bruto)
    if not isinstance(dados, dict):
        raise ValueError("analysis_json de render nao e um objeto JSON")
    if not ({"antes", "depois", "erro"} & set(dados)):
        return None, dados, None
    return dados.get("antes"), dados.get("depois"), dados.get("erro")


def diag_antes_do_cache(
    conn: sqlite3.Connection,
    video_id: int,
    in_s: float,
    out_s: Optional[float],
):
    """Reaproveita a pré-análise como 'analise_antes' do render."""
    candidatos = [(in_s, out_s)]
    if in_s == 0.0:
        candidatos.append((None, out_s))
        candidatos.append((None, None))
    for ini, fim in candidatos:
        linha = audio_cache_obter(conn, video_id, hash_analise_audio(video_id, ini, fim))
        if linha and linha["analysis_json"]:
            try:
                diag = json.loads(linha["analysis_json"])
            except ValueError:
                continue
            if isinstance(diag, dict):
                return diag
    return None


def tarefa_render_audio(
    video_id: int,
    src_path: Path,
    in_s: float,
    out_s: float,
    cadeia: list,
    chain_hash: str,
    task_key: str,
) -> None:
    """Render completo de áudio em segundo plano via TASK_MANAGER.executor."""
    from src.media.audio_chain import renderizar
    from src.media.audio_analysis import analisar_intervalo

    def _progresso(valor) -> None:
        try:
            fracao = float(valor)
        except (TypeError, ValueError):
            return
        if fracao > 1.0:
            fracao /= 100.0
        fracao = min(max(fracao, 0.0), 1.0)
        TASK_MANAGER.update_progress(task_key, fracao * 100.0, "running", "audio")

    path_ref = ref_audio_tratado(video_id, chain_hash)
    TASK_MANAGER.update_progress(
        task_key,
        0.0,
        "running",
        "audio",
        label=f"Audio tratado (video {video_id})",
        log_message=f"Render de audio iniciado: {len(cadeia)} passo(s), {max(out_s - in_s, 0.0):.0f}s de janela.",
    )

    try:
        dest = wav_do_render(video_id, chain_hash)
        dest.parent.mkdir(parents=True, exist_ok=True)
        resultado = renderizar(src_path, dest, in_s, out_s, cadeia, progresso=_progresso)
    except Exception as err:
        import traceback

        print(f"[AudioRender] Video {video_id}: render falhou: {err}")
        traceback.print_exc()
        with get_db() as conn_err:
            render_cache_gravar(
                conn_err,
                video_id,
                in_s,
                out_s,
                chain_hash,
                cadeia,
                path_ref,
                "failed",
                json.dumps({"antes": None, "depois": None, "erro": str(err)}),
            )
        TASK_MANAGER.update_progress(
            task_key, 100.0, "failed", "audio", log_message=f"Falha no render de audio: {err}"
        )
        return

    if not resultado.get("ok"):
        erro = resultado.get("erro") or "ffmpeg terminou sem sucesso e sem mensagem."
        print(f"[AudioRender] Video {video_id}: {erro}")
        with get_db() as conn_err:
            render_cache_gravar(
                conn_err,
                video_id,
                in_s,
                out_s,
                chain_hash,
                cadeia,
                path_ref,
                "failed",
                json.dumps({"antes": None, "depois": None, "erro": erro}),
            )
        TASK_MANAGER.update_progress(
            task_key, 100.0, "failed", "audio", log_message=f"Falha no render de audio: {erro}"
        )
        return

    diag_depois = analisar_intervalo(dest)
    with get_db() as conn_ok:
        analysis = {
            "antes": diag_antes_do_cache(conn_ok, video_id, in_s, out_s),
            "depois": diag_depois if diag_depois.get("ok") else None,
            "render": {
                "duracao_render_s": resultado.get("duracao_render_s"),
                "medidas_loudnorm": resultado.get("medidas_loudnorm"),
            },
        }
        if not diag_depois.get("ok"):
            analysis["aviso_analise"] = diag_depois.get("erro")
        render_cache_gravar(
            conn_ok, video_id, in_s, out_s, chain_hash, cadeia, path_ref, "ready", json.dumps(analysis)
        )
    TASK_MANAGER.update_progress(
        task_key, 100.0, "finished", "audio", log_message=f"WAV tratado pronto: {path_ref}"
    )
