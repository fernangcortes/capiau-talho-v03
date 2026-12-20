"""Orquestrador da cadeia WebAudio E2 no navegador headless para o render.

Usa o mesmo módulo JS do player (`src/ui/js/audioCadeia.js`) via `src/ui/render_audio.html`
e `src/navegador/` (D1) em `OfflineAudioContext` 48 kHz estéreo, apenas para clipes com
gate ou compressor ativos (`precisa_cadeia`).
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence

from src.navegador import CapturaCancelada, Navegador, NavegadorIndisponivel

from . import grafo_audio, modelo, wav_f32

# ---------------------------------------------------------------------------
# Constantes espelhadas de src/ui/js/audioCadeia.js (validadas por MA15)
# ---------------------------------------------------------------------------

CADEIA_AUDIO_VERSAO = 1

LIMITES_JS: Dict[str, Any] = {
    "HPF_MAX_HZ": 20000,
    "EQ_GAIN_MIN_DB": -12,
    "EQ_GAIN_MAX_DB": 12,
    "GATE_DB_MIN": -90,
    "GATE_DB_DESLIGADO": -90,
    "COMP_RATIO_MIN": 1,
    "COMP_RATIO_MAX": 20,
    "COMP_THRESH_MIN_DB": -60,
    "COMP_THRESH_MAX_DB": 0,
    "MAKEUP_MIN_DB": -12,
    "MAKEUP_MAX_DB": 12,
    "DEFAULT_GATE_DB": -45,
    "DEFAULT_COMP_RATIO": 2.0,
    "DEFAULT_COMP_THRESH_DB": -18,
    "DEFAULT_MAKEUP_DB": 0,
    "LOW_FREQ_HZ": 250,
    "MID_FREQ_HZ": 1000,
    "MID_Q": 1.0,
    "HIGH_FREQ_HZ": 3000,
}

SAMPLE_RATE_CADEIA = 48000
LATENCIA_COMPRESSOR_48K = 288
QUANTUM = 128
JANELA_PADRAO_S = 120.0
LIMITE_JANELA_UNICA_S = 150.0
PRE_ROLAGEM_S = 8.0
POS_ROLAGEM_S = 1.0
RECRIAR_PAGINA_A_CADA_S = 1800.0

_BYTES_POR_SEGUNDO_F32_STEREO = SAMPLE_RATE_CADEIA * 2 * 4  # 384 000 B/s
_MARGEM_DISCO_BYTES = 32 * 1024 * 1024  # 32 MiB de folga operacional


# ---------------------------------------------------------------------------
# Helpers puros
# ---------------------------------------------------------------------------

def _numero(valor: Any, padrao: float) -> float:
    try:
        v = float(valor)
    except (TypeError, ValueError):
        return float(padrao)
    if v != v or v in (float("inf"), float("-inf")):
        return float(padrao)
    return v


def _clamp(valor: float, minimo: float, maximo: float) -> float:
    return max(minimo, min(maximo, valor))


def _num_ffmpeg(valor: float) -> str:
    texto = f"{float(valor):.9f}".rstrip("0").rstrip(".")
    return texto if texto not in ("", "-") else "0"


def _nome_seguro(clipe_id: str, indice: int) -> str:
    base = re.sub(r"[^A-Za-z0-9_-]+", "_", str(clipe_id or f"clipe_{indice}")).strip("_")[:48]
    dig = hashlib.sha1(str(clipe_id).encode("utf-8")).hexdigest()[:8]
    return f"{base or 'clipe'}_{indice}_{dig}"


def precisa_cadeia(clipe: modelo.Clipe, escopo: modelo.Escopo) -> bool:
    """True SOMENTE quando gate ou compressor estão ativos (EQ-only e makeup-only retornam False)."""
    if not escopo.efeito_ligado("audio_dynamics"):
        return False
    dyn = clipe.efeito("audio_dynamics")
    if dyn is None:
        return False
    gate_db = _clamp(
        _numero(dyn.get("gate_db"), LIMITES_JS["DEFAULT_GATE_DB"]),
        float(LIMITES_JS["GATE_DB_MIN"]),
        0.0,
    )
    comp_ratio = _clamp(
        _numero(dyn.get("comp_ratio"), LIMITES_JS["DEFAULT_COMP_RATIO"]),
        float(LIMITES_JS["COMP_RATIO_MIN"]),
        float(LIMITES_JS["COMP_RATIO_MAX"]),
    )
    return gate_db > float(LIMITES_JS["GATE_DB_DESLIGADO"]) or comp_ratio > 1.0


# Adaptado de HyperFrames, Copyright 2026 HeyGen, Inc., Apache-2.0; portado de TypeScript para Python
@dataclass(frozen=True)
class Janela:
    """Janela de processamento com pré/pós-rolagem e alinhamento ao quantum de 128 amostras."""

    manter_de: int
    manter_ate: int
    ler_de: int
    ler_ate: int
    ultima: bool


# Adaptado de HyperFrames, Copyright 2026 HeyGen, Inc., Apache-2.0; portado de TypeScript para Python
def planejar_janelas(
    total_frames: int,
    taxa: int = 48000,
    *,
    janela_s: float = 120.0,
    limite_unica_s: float = 150.0,
    pre_s: float = 8.0,
    pos_s: float = 1.0,
    quantum: int = 128,
) -> List[Janela]:
    """Divide `total_frames` em janelas com `ler_de % quantum == 0` e cobertura exata `[0, total_frames)`."""
    total = int(total_frames)
    if total <= 0:
        return []
    sr = max(1, int(taxa))
    q = max(1, int(quantum))

    limite_unica = int(round(float(limite_unica_s) * sr))
    if total <= limite_unica:
        return [Janela(manter_de=0, manter_ate=total, ler_de=0, ler_ate=total, ultima=True)]

    janela_frames = max(q, int(round(float(janela_s) * sr)))
    pre_frames = max(0, int(round(float(pre_s) * sr)))
    pos_frames = max(0, int(round(float(pos_s) * sr)))

    janelas: List[Janela] = []
    pos = 0
    while pos < total:
        manter_de = pos
        manter_ate = min(total, pos + janela_frames)
        ultima = manter_ate >= total
        ler_de_bruto = max(0, manter_de - pre_frames)
        ler_de = (ler_de_bruto // q) * q
        ler_ate = total if ultima else min(total, manter_ate + pos_frames)
        janelas.append(
            Janela(
                manter_de=manter_de,
                manter_ate=manter_ate,
                ler_de=ler_de,
                ler_ate=ler_ate,
                ultima=ultima,
            )
        )
        pos = manter_ate
    return janelas


def comando_prepasse(
    caminho_fonte: str | Path,
    ss: float,
    t: float,
    filtros_pre: Sequence[str],
    destino_wav: str | Path,
    *,
    multicanal: bool = False,
) -> List[str]:
    """Monta o comando FFmpeg de pré-passe (retime + volume/fade -> WAV f32le 48 kHz estéreo)."""
    cmd = ["ffmpeg", "-hide_banner", "-v", "error", "-nostats", "-nostdin", "-y"]
    if ss is not None and float(ss) > 0.0:
        cmd += ["-ss", _num_ffmpeg(float(ss))]
    if t is not None and float(t) > 0.0:
        cmd += ["-t", _num_ffmpeg(float(t))]
    cmd += ["-i", str(caminho_fonte), "-vn"]

    downmix = "aformat=channel_layouts=stereo" if multicanal else "pan=stereo|c0=FL+FC|c1=FR+FC"
    cadeia_af = [str(f).strip() for f in (filtros_pre or []) if str(f).strip()]
    cadeia_af += [f"aresample={SAMPLE_RATE_CADEIA}", downmix]
    cmd += ["-af", ",".join(cadeia_af)]
    cmd += ["-c:a", "pcm_f32le", "-ar", str(SAMPLE_RATE_CADEIA), "-ac", "2", str(destino_wav)]
    return cmd


# ---------------------------------------------------------------------------
# Processamento de WAV no navegador
# ---------------------------------------------------------------------------

def _fechar_pagina_silencioso(pagina_ctx: Dict[str, Any]) -> None:
    pg = pagina_ctx.get("pagina")
    pagina_ctx["pagina"] = None
    pagina_ctx["segundos_processados"] = 0.0
    if pg is not None:
        try:
            pg.fechar()
        except Exception:
            pass


def _obter_ou_criar_pagina(
    navegador: Navegador,
    pagina_ctx: Dict[str, Any],
    *,
    forcar_nova: bool = False,
) -> Any:
    pg = pagina_ctx.get("pagina")
    segundos = float(pagina_ctx.get("segundos_processados") or 0.0)
    precisa_nova = (
        forcar_nova
        or pg is None
        or getattr(pg, "_fechada", False)
        or segundos >= RECRIAR_PAGINA_A_CADA_S
    )
    if precisa_nova:
        recriou = pg is not None or forcar_nova
        _fechar_pagina_silencioso(pagina_ctx)
        pg = navegador.pagina(64, 64, rotulo="audio")
        pg.abrir(
            "ui/render_audio.html",
            pronto="window.RENDER_AUDIO_PRONTO === true",
            timeout_s=15.0,
        )
        pagina_ctx["pagina"] = pg
        pagina_ctx["segundos_processados"] = 0.0
        if recriou:
            pagina_ctx["recriacoes"] = int(pagina_ctx.get("recriacoes") or 0) + 1
    return pg


def _checar_cancelado(navegador: Navegador, cancelado: Optional[Callable[[], bool]]) -> None:
    if cancelado is not None and cancelado():
        raise CapturaCancelada("Processamento de áudio cancelado.")
    if hasattr(navegador, "_cancelado_ou_abortado") and navegador._cancelado_ou_abortado():
        raise CapturaCancelada("Navegador cancelado ou abortado.")


def processar_wav(
    wav_entrada: str | Path,
    wav_saida: str | Path,
    efeitos: Sequence[Dict[str, Any]],
    navegador: Navegador,
    *,
    pagina_ctx: Optional[Dict[str, Any]] = None,
    janela_s: float = JANELA_PADRAO_S,
    limite_unica_s: float = LIMITE_JANELA_UNICA_S,
    pre_s: float = PRE_ROLAGEM_S,
    pos_s: float = POS_ROLAGEM_S,
    compensar_latencia: bool = True,
    cancelado: Optional[Callable[[], bool]] = None,
    progresso: Optional[Callable[[int, int], None]] = None,
) -> Dict[str, Any]:
    """Processa um WAV f32le 48 kHz através de `render_audio.html` em janelas determinísticas."""
    _checar_cancelado(navegador, cancelado)
    entrada_path = Path(wav_entrada)
    saida_path = Path(wav_saida)
    info = wav_f32.ler_cabecalho_wav(entrada_path)
    if info.taxa != SAMPLE_RATE_CADEIA:
        raise ValueError(f"Taxa esperada {SAMPLE_RATE_CADEIA} Hz, recebida {info.taxa} Hz.")
    if info.canais not in (1, 2):
        raise ValueError(f"Canais suportados na cadeia: 1 ou 2 (recebido {info.canais}).")

    if info.total_frames == 0:
        wav_f32.escrever_wav_f32(saida_path, (), taxa=SAMPLE_RATE_CADEIA, canais=2)
        return {
            "ok": True,
            "frames": 0,
            "janelas": 0,
            "latencia": 0,
            "rmsEntradaDb": -200.0,
            "rmsSaidaDb": -200.0,
            "peakSaidaDb": -200.0,
            "recriacoes_pagina": 0,
        }

    janelas = planejar_janelas(
        info.total_frames,
        info.taxa,
        janela_s=janela_s,
        limite_unica_s=limite_unica_s,
        pre_s=pre_s,
        pos_s=pos_s,
        quantum=QUANTUM,
    )

    ctx_local = pagina_ctx is None
    ctx = pagina_ctx if pagina_ctx is not None else {}
    ctx.setdefault("recriacoes", 0)
    recriacoes_antes = int(ctx.get("recriacoes") or 0)

    url_entrada = navegador.servidor.publicar_arquivo("wav", entrada_path)
    bytes_por_frame = info.canais * 4
    caminhos_f32: List[Path] = []
    ultimo_res: Dict[str, Any] = {}
    efeitos_lista = list(efeitos or [])

    try:
        for idx, jan in enumerate(janelas):
            _checar_cancelado(navegador, cancelado)
            ler_frames = jan.ler_ate - jan.ler_de
            manter_frames = jan.manter_ate - jan.manter_de
            byte_inicio = info.offset_dados + jan.ler_de * bytes_por_frame
            byte_fim = info.offset_dados + jan.ler_ate * bytes_por_frame - 1

            limite_saida = max(1024 * 1024, manter_frames * 2 * 4 + 65536)
            saida_srv = navegador.servidor.reservar_saida(
                f"jan_{idx:04d}.f32",
                limite_bytes=limite_saida,
            )

            cfg_js = {
                "urlEntrada": url_entrada,
                "urlSaida": saida_srv.url,
                "byteInicio": byte_inicio,
                "byteFim": byte_fim,
                "canaisEntrada": info.canais,
                "totalFrames": ler_frames,
                "manterDe": jan.manter_de - jan.ler_de,
                "manterAte": jan.manter_ate - jan.ler_de,
                "efeitos": efeitos_lista,
                "compensarLatencia": bool(compensar_latencia),
            }

            res: Optional[Dict[str, Any]] = None
            for tentativa in range(2):
                _checar_cancelado(navegador, cancelado)
                pg = _obter_ou_criar_pagina(navegador, ctx, forcar_nova=(tentativa > 0))
                try:
                    res = pg.avaliar("cfg => window.RENDER_AUDIO.processar(cfg)", cfg_js)
                    break
                except CapturaCancelada:
                    raise
                except Exception:
                    _fechar_pagina_silencioso(ctx)
                    if cancelado is not None and cancelado():
                        raise CapturaCancelada("Processamento de áudio cancelado.")
                    if tentativa == 1:
                        raise

            if not isinstance(res, dict) or not res.get("ok"):
                raise RuntimeError(f"Resposta inválida de RENDER_AUDIO.processar: {res!r}")

            rms_in = float(res.get("rmsEntradaDb", -200.0))
            rms_out = float(res.get("rmsSaidaDb", -200.0))
            if rms_in > -90.0 and rms_out < -120.0:
                raise RuntimeError(
                    f"Sanidade R10 violada na janela {idx}: entrada com {rms_in:.1f} dBFS "
                    f"devolveu silêncio ({rms_out:.1f} dBFS)."
                )

            esperado_bytes = manter_frames * 2 * 4
            if not saida_srv.recebida() or saida_srv.tamanho() != esperado_bytes:
                raise RuntimeError(
                    f"Arquivo da janela {idx} incompleto ({saida_srv.tamanho()} != {esperado_bytes} bytes)."
                )

            caminhos_f32.append(saida_srv.caminho)
            ctx["segundos_processados"] = float(ctx.get("segundos_processados") or 0.0) + (
                manter_frames / float(info.taxa)
            )
            ultimo_res = res
            if progresso is not None:
                progresso(idx + 1, len(janelas))

        wav_f32.escrever_wav_f32(saida_path, caminhos_f32, taxa=SAMPLE_RATE_CADEIA, canais=2)
    finally:
        for arq_tmp in caminhos_f32:
            try:
                arq_tmp.unlink(missing_ok=True)
            except OSError:
                pass
        if ctx_local:
            _fechar_pagina_silencioso(ctx)

    return {
        "ok": True,
        "frames": info.total_frames,
        "janelas": len(janelas),
        "latencia": int(ultimo_res.get("latencia") or 0),
        "rmsEntradaDb": float(ultimo_res.get("rmsEntradaDb", -200.0)),
        "rmsSaidaDb": float(ultimo_res.get("rmsSaidaDb", -200.0)),
        "peakSaidaDb": float(ultimo_res.get("peakSaidaDb", -200.0)),
        "usouGate": bool(ultimo_res.get("usouGate")),
        "usouComp": bool(ultimo_res.get("usouComp")),
        "recriacoes_pagina": int(ctx.get("recriacoes") or 0) - recriacoes_antes,
    }


# ---------------------------------------------------------------------------
# Orquestração por timeline / job
# ---------------------------------------------------------------------------

@dataclass
class ResultadoCadeiasAudio:
    """Resultado da etapa de áudio no navegador para o grafo final do render."""

    caminhos: Dict[str, Path] = field(default_factory=dict)
    origens_s: Dict[str, float] = field(default_factory=dict)
    avisos: List[Dict[str, Any]] = field(default_factory=list)
    processados: List[str] = field(default_factory=list)
    fallbacks: List[str] = field(default_factory=list)
    modo_efetivo: str = "ffmpeg"

    def resolver(self, clipe_ou_id: Any) -> Optional[Path]:
        cid = getattr(clipe_ou_id, "id", None) or str(clipe_ou_id)
        return self.caminhos.get(str(cid))

    def resolver_entrada(self, clipe_ou_id: Any) -> Optional[Dict[str, Any]]:
        cid = str(getattr(clipe_ou_id, "id", None) or clipe_ou_id)
        cam = self.caminhos.get(cid)
        if cam is None:
            return None
        return {
            "caminho": cam,
            "inicio_wav_s": float(self.origens_s.get(cid, 0.0)),
        }


def _aviso(
    nivel: str,
    codigo: str,
    titulo: str,
    detalhe: str,
    clipes: Optional[Sequence[str]] = None,
) -> Dict[str, Any]:
    return {
        "nivel": nivel,
        "codigo": codigo,
        "titulo": titulo,
        "detalhe": detalhe,
        "clipes": list(clipes or []),
    }


def _startupinfo():
    if os.name != "nt":
        return None
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    return si


def _sondar_canais_ffprobe(caminho: Path) -> int:
    ffprobe_bin = shutil.which("ffprobe")
    if not ffprobe_bin:
        return 2
    try:
        proc = subprocess.run(
            [
                ffprobe_bin,
                "-v",
                "error",
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=channels",
                "-of",
                "json",
                str(caminho),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=10.0,
            startupinfo=_startupinfo(),
        )
        if proc.returncode != 0:
            return 2
        dados = json.loads(proc.stdout or "{}")
        streams = dados.get("streams") or []
        if streams and streams[0].get("channels") is not None:
            return max(1, int(streams[0]["channels"]))
    except Exception:
        pass
    return 2


def _executar_subprocesso(cmd: List[str], cancelado: Optional[Callable[[], bool]]) -> None:
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        startupinfo=_startupinfo(),
    )
    stderr_partes: List[bytes] = []
    stderr_bytes_lidos = 0
    _MAX_STDERR_BYTES = 64 * 1024

    def _drenar_stderr() -> None:
        nonlocal stderr_bytes_lidos
        if proc.stderr is None:
            return
        try:
            while True:
                bloco = proc.stderr.read(4096)
                if not bloco:
                    break
                if stderr_bytes_lidos < _MAX_STDERR_BYTES:
                    stderr_partes.append(bloco)
                    stderr_bytes_lidos += len(bloco)
                elif len(stderr_partes) > 1:
                    # Mantem a cauda recente sem deixar o pipe bloquear o processo filho.
                    stderr_partes.pop(0)
                    stderr_partes.append(bloco)
        except (ValueError, OSError):
            pass

    dreno = threading.Thread(target=_drenar_stderr, daemon=True)
    dreno.start()
    try:
        while proc.poll() is None:
            if cancelado is not None and cancelado():
                try:
                    proc.terminate()
                    proc.wait(timeout=3.0)
                except Exception:
                    try:
                        proc.kill()
                        proc.wait(timeout=3.0)
                    except Exception:
                        pass
                raise CapturaCancelada("Pré-passe de áudio cancelado.")
            time.sleep(0.05)
        dreno.join(timeout=5.0)
        if proc.returncode != 0:
            stderr_bytes = b"".join(stderr_partes)
            msg = stderr_bytes.decode("utf-8", errors="replace").strip()[-400:]
            raise RuntimeError(f"FFmpeg pré-passe falhou (rc={proc.returncode}): {msg}")
    finally:
        dreno.join(timeout=2.0)
        if proc.stderr is not None:
            try:
                proc.stderr.close()
            except Exception:
                pass


def _extrair_ramos_fallback(
    seq: modelo.Sequencia,
    escopo: modelo.Escopo,
    inicio_s: float,
    fim_s: float,
    resolver_tratado: Optional[Callable[[Any], Optional[Path]]],
) -> List[Dict[str, Any]]:
    """Extrai ramos das pistas de áudio compatíveis com `grafo_audio.py` antes da Etapa 3."""
    if hasattr(grafo_audio, "ramos_da_pista"):
        todos: List[Dict[str, Any]] = []
        for pista in seq.pistas_audio():
            if pista.muted or not escopo.pista_ligada(pista.id):
                continue
            todos.extend(
                grafo_audio.ramos_da_pista(
                    pista, seq, escopo, inicio_s, fim_s, resolver_tratado=resolver_tratado
                )
            )
        return todos

    ramos: List[Dict[str, Any]] = []
    ini_r = float(inicio_s)
    fim_r = float(fim_s)
    for pista in seq.pistas_audio():
        if pista.muted or not escopo.pista_ligada(pista.id):
            continue
        pares = [
            (r, b)
            for (r, b) in grafo_audio._recortes_da_pista(seq, pista)
            if not r.congelado
            and not getattr(r, "e_color_matte", False)
            and not getattr(r, "e_ajuste", False)
            and getattr(r, "tipo", "") != "text"
            and getattr(r, "kind", "") not in ("color_matte", "adjustment", "text")
            and not str(getattr(r, "id", "")).startswith(("cut_matte_", "matte_", "cut_adj_", "adj_"))
        ]
        for recorte, bruto, transicoes in grafo_audio._transicoes_da_pista(
            pares, escopo, resolver_tratado
        ):
            bordas = (recorte.inicio_s, recorte.fim_s)
            tocado = grafo_audio._estender(recorte, transicoes)
            entrada = grafo_audio._entrada_do_recorte(
                tocado, bruto, pista, ini_r, fim_r, resolver_tratado
            )
            if entrada is None:
                continue
            head = max(0.0, ini_r - tocado.inicio_s)
            tail = max(0.0, tocado.fim_s - fim_r)
            duracao = max(0.0, tocado.duracao_s - head - tail)
            _ss_local, dur_fonte = tocado.trecho_fonte(head, duracao)
            t0 = tocado.inicio_s + head
            filtros_pre: List[str] = [
                f"atrim=start=0:end={grafo_audio._num(dur_fonte)}",
                "asetpts=PTS-STARTPTS",
            ]
            filtros_pre += grafo_audio._filtros_retime(tocado)
            filtros_pre += grafo_audio._estagio_volume(
                tocado,
                pista,
                escopo,
                bordas[0] - t0,
                bordas[1] - t0,
                grafo_audio._expressoes_transicao(transicoes or [], t0),
                dur_stream=duracao,
            )
            ramos.append(
                {
                    "clipe": tocado,
                    "recorte": recorte,
                    "bruto": bruto,
                    "pista": pista,
                    "clipe_id": entrada["clipe_id"],
                    "ss": entrada["ss"],
                    "t": entrada["t"],
                    "tratado": entrada["tratado"],
                    "caminho": entrada["caminho"],
                    "filtros_pre": filtros_pre,
                    "duracao_s": duracao,
                }
            )
    return ramos


def _resolver_caminho_ramo(ramo: Dict[str, Any], rel_midia: Any) -> Optional[Path]:
    caminho_direto = ramo.get("caminho")
    if caminho_direto:
        p = Path(str(caminho_direto))
        if p.is_file():
            return p
    if rel_midia is None:
        return None
    fontes = getattr(rel_midia, "fontes", None) or {}
    cid = str(ramo.get("clipe_id") or getattr(ramo.get("clipe"), "id", "") or "")
    base_id = cid.split("__", 1)[0]
    fonte = fontes.get(cid) or fontes.get(base_id)
    if fonte is None:
        return None
    if ramo.get("tratado") and getattr(fonte, "wav_tratado", None):
        return Path(fonte.wav_tratado)
    if getattr(fonte, "caminho", None):
        return Path(fonte.caminho)
    return None


def _efeitos_para_pagina(clipe: modelo.Clipe, escopo: modelo.Escopo) -> List[Dict[str, Any]]:
    saida: List[Dict[str, Any]] = []
    for ef in clipe.effects or []:
        if not isinstance(ef, dict):
            continue
        tipo = ef.get("type")
        if tipo in ("audio_eq", "audio_dynamics") and not escopo.efeito_ligado(tipo):
            continue
        saida.append(ef)
    return saida


def montar_cadeias(
    seq: modelo.Sequencia,
    escopo: modelo.Escopo,
    inicio_s: float,
    fim_s: float,
    rel_midia: Any,
    navegador: Optional[Navegador],
    pasta_trabalho: str | Path,
    *,
    modo: str = "auto",
    paridade_medida: bool = False,
    ramos: Optional[Sequence[Dict[str, Any]]] = None,
    cancelado: Optional[Callable[[], bool]] = None,
    progresso: Optional[Callable[[int, int], None]] = None,
    log: Optional[Callable[[str], None]] = None,
) -> ResultadoCadeiasAudio:
    """Processa no navegador os clipes com gate/compressor e devolve mapa de WAVs + avisos."""
    modo_norm = str(modo or "auto").strip().lower()
    if modo_norm == "ffmpeg" or (modo_norm == "auto" and not paridade_medida):
        return ResultadoCadeiasAudio(modo_efetivo="ffmpeg")

    resolver_tratado = (
        rel_midia.callback_tratado()
        if rel_midia is not None and hasattr(rel_midia, "callback_tratado")
        else None
    )
    lista_ramos = (
        list(ramos)
        if ramos is not None
        else _extrair_ramos_fallback(seq, escopo, inicio_s, fim_s, resolver_tratado)
    )
    alvos = [r for r in lista_ramos if r.get("clipe") is not None and precisa_cadeia(r["clipe"], escopo)]
    if not alvos:
        return ResultadoCadeiasAudio(modo_efetivo="navegador")

    ids_alvos = [str(r.get("clipe_id") or r["clipe"].id) for r in alvos]
    if navegador is None:
        return ResultadoCadeiasAudio(
            avisos=[
                _aviso(
                    "warn",
                    "AUDIO_CADEIA_SEM_NAVEGADOR",
                    "Navegador indisponível para a cadeia de áudio",
                    "Sem navegador ativo para processar gate/compressor; estes clipes sairão "
                    "pela reserva FFmpeg.",
                    sorted(set(ids_alvos)),
                )
            ],
            fallbacks=list(ids_alvos),
            modo_efetivo="ffmpeg",
        )

    pasta = Path(pasta_trabalho)
    pasta.mkdir(parents=True, exist_ok=True)

    duracoes = [max(0.5, float(r.get("duracao_s") or getattr(r["clipe"], "duracao_s", 1.0) or 1.0)) for r in alvos]
    espaco_necessario = int((sum(duracoes) + max(duracoes)) * _BYTES_POR_SEGUNDO_F32_STEREO) + _MARGEM_DISCO_BYTES
    espaco_livre = shutil.disk_usage(pasta).free
    if espaco_livre < espaco_necessario:
        nec_mb = round(espaco_necessario / (1024 * 1024), 1)
        liv_mb = round(espaco_livre / (1024 * 1024), 1)
        return ResultadoCadeiasAudio(
            avisos=[
                _aviso(
                    "warn",
                    "AUDIO_ESPACO_TEMPORARIO",
                    "Espaço insuficiente para WAVs temporários da cadeia de áudio",
                    f"Necessários ~{nec_mb} MB em {pasta}, disponíveis {liv_mb} MB; "
                    "processamento caiu para a reserva FFmpeg.",
                    sorted(set(ids_alvos)),
                )
            ],
            fallbacks=list(ids_alvos),
            modo_efetivo="ffmpeg",
        )

    resultado = ResultadoCadeiasAudio(modo_efetivo="navegador")
    multicanal_ids: List[str] = []
    erros_fallback: List[str] = []
    pagina_ctx: Dict[str, Any] = {}
    total_alvos = len(alvos)

    try:
        for idx, ramo in enumerate(alvos):
            if cancelado is not None and cancelado():
                raise CapturaCancelada("Montagem de cadeias de áudio cancelada.")

            clipe: modelo.Clipe = ramo["clipe"]
            cid = str(ramo.get("clipe_id") or clipe.id)
            slug = _nome_seguro(cid, idx)
            pre_wav = pasta / f"pre_{slug}.wav"
            cad_wav = pasta / f"cad_{slug}.wav"

            try:
                caminho_fonte = _resolver_caminho_ramo(ramo, rel_midia)
                if caminho_fonte is None or not caminho_fonte.is_file():
                    raise FileNotFoundError(f"Mídia ausente para o clipe {cid!r}.")

                canais = _sondar_canais_ffprobe(caminho_fonte)
                multicanal = canais > 2
                if multicanal:
                    multicanal_ids.append(cid)

                cmd_pre = comando_prepasse(
                    caminho_fonte,
                    float(ramo.get("ss") or 0.0),
                    float(ramo.get("t") or 0.0),
                    ramo.get("filtros_pre") or (),
                    pre_wav,
                    multicanal=multicanal,
                )
                _executar_subprocesso(cmd_pre, cancelado)

                efeitos_pagina = ramo.get("efeitos")
                if efeitos_pagina is None:
                    efeitos_pagina = _efeitos_para_pagina(clipe, escopo)

                processar_wav(
                    pre_wav,
                    cad_wav,
                    efeitos_pagina,
                    navegador,
                    pagina_ctx=pagina_ctx,
                    cancelado=cancelado,
                )

                resultado.caminhos[cid] = cad_wav
                head_ramo = float(ramo.get("head") if ramo.get("head") is not None else max(0.0, float(inicio_s) - float(clipe.inicio_s)))
                resultado.origens_s[cid] = float(clipe.inicio_s) + head_ramo
                resultado.processados.append(cid)
            except CapturaCancelada:
                cad_wav.unlink(missing_ok=True)
                raise
            except (NavegadorIndisponivel, Exception) as exc:
                cad_wav.unlink(missing_ok=True)
                resultado.fallbacks.append(cid)
                erros_fallback.append(f"{cid}: {exc}")
                if log is not None:
                    log(f"[AUDIO] Fallback FFmpeg para clipe {cid}: {exc}")
            finally:
                pre_wav.unlink(missing_ok=True)

            if progresso is not None:
                progresso(idx + 1, total_alvos)
    finally:
        _fechar_pagina_silencioso(pagina_ctx)

    if multicanal_ids:
        resultado.avisos.append(
            _aviso(
                "warn",
                "AUDIO_MULTICANAL_REDUZIDO",
                "Áudio multicanal reduzido para estéreo antes da cadeia",
                "Fontes com mais de 2 canais foram reduzidas para estéreo antes do gate/compressor.",
                sorted(set(multicanal_ids)),
            )
        )
    if resultado.fallbacks:
        resultado.avisos.append(
            _aviso(
                "warn",
                "AUDIO_CADEIA_FALLBACK",
                "Clipe(s) com dinâmica caíram para a reserva FFmpeg",
                "Falha ao processar cadeia no navegador; estes clipes saíram pela reserva FFmpeg: "
                + "; ".join(erros_fallback[:5]),
                sorted(set(resultado.fallbacks)),
            )
        )
    if resultado.processados:
        resultado.avisos.append(
            _aviso(
                "info",
                "AUDIO_CADEIA_NAVEGADOR",
                "Cadeia de áudio processada pelo grafo WebAudio do player",
                f"{len(resultado.processados)} clipe(s) com gate/compressor processado(s) no navegador.",
                sorted(set(resultado.processados)),
            )
        )

    return resultado


# Alias de tipagem para evitar import circular em anotação
Tuple_Pagina = Any
