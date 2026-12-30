"""Implementações compartilhadas das ferramentas do CapIAu-Talho (Chat, MCP e REST).

Todas as operações de mutação em timeline operam exclusivamente sobre uma
`TimelineShadowCopy` em memória e retornam auditoria do gatekeeper — nunca
gravam alterações definitivas na sequência real sem confirmação humana.
"""
from __future__ import annotations

import copy
import json
import math
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

from src.config import CONFIG
from src.db.connection import get_db
from src.db.repositories.projects import ProjectRepository
from src.media import audio_analysis, audio_chain
from src.services import audio_render_cache
from src.services.rag import RAGService
from src.services.settings_service import SettingsService
from src.services.timeline_ai import TimelineAIService

AGENTE_ANALISE_TETO_S_PADRAO = 300.0
FFMPEG_VEZES_TEMPO_REAL_MIN = 31.0
FFMPEG_VEZES_TEMPO_REAL_MAX = 44.0
DENOISE_IA_VEZES_TEMPO_REAL = 0.7
AGENTE_MOMENTOS_EXEMPLO_MAX = 5


def _duracao_legivel(segundos: float) -> str:
    segundos = max(0.0, float(segundos))
    if segundos < 120.0:
        return f"{segundos:.0f} s"
    return f"{segundos / 60.0:.1f}".replace(".", ",") + " min"


AGENTE_TEXTO_PRESETS = {
    "so_entrega": (
        "preset 'so_entrega': ajusta o volume medio para o alvo da casa "
        "(-16 LUFS, o quanto o som fica alto na media) e segura o pico em "
        "-1,5 dBTP com limitador, sem mexer no timbre."
    ),
    "resgate_estourado": (
        "preset 'resgate_estourado': repara o clipping (amostras cortadas no "
        "topo da onda), tira ruido por FFT e entrega no alvo de volume com "
        "limitador. E o caso da entrevista estourada."
    ),
    "ambiencia_preservada": (
        "preset 'ambiencia_preservada': denoise leve de 6 dB (para nao matar o "
        "som do lugar) e ajuste de volume; SEM compressor de fala e SEM "
        "limitador. Para plano de rua/feira."
    ),
    "previa_rapida": (
        "preset 'previa_rapida': so o ajuste de volume (loudnorm em 2 passes); "
        "serve para ouvir rapidamente como fica a entrega."
    ),
}


@dataclass
class ToolExecutionContext:
    """Contexto compartilhado entre chamadas vindas do Chat interno, MCP ou REST."""

    project_id: int = 1
    timeline_id: Optional[int] = None
    shadow_timeline: Optional[Any] = None
    fps: float = 24.0
    source: str = "mcp"
    accumulated_ops: List[Dict[str, Any]] = field(default_factory=list)
    bulk_operations: List[Dict[str, Any]] = field(default_factory=list)
    rough_cut_markers: List[Dict[str, Any]] = field(default_factory=list)


def _load_shadow_timeline(ctx: ToolExecutionContext):
    """Garante uma `TimelineShadowCopy` carregada em memória sem mutar o banco."""
    if ctx.shadow_timeline is not None:
        return ctx.shadow_timeline

    from src.services.chat_agent import TimelineShadowCopy

    clips: List[Dict[str, Any]] = []
    tracks: List[Dict[str, Any]] = copy.deepcopy(ProjectRepository.DEFAULT_TRACKS)
    fps = float(ctx.fps or 24.0)

    try:
        with get_db() as conn:
            cursor = conn.cursor()
            if ctx.timeline_id is not None:
                cursor.execute(
                    "SELECT sequence_json FROM timeline WHERE id = ?",
                    (int(ctx.timeline_id),),
                )
            else:
                cursor.execute(
                    "SELECT sequence_json FROM timeline WHERE project_id = ? ORDER BY id DESC LIMIT 1",
                    (int(ctx.project_id),),
                )
            row = cursor.fetchone()
            if row and row["sequence_json"]:
                seq = ProjectRepository.parse_sequence(row["sequence_json"])
                clips = seq.get("clips") or []
                tracks = seq.get("tracks") or tracks
                fps = float(seq.get("fps") or fps)
    except Exception:
        pass

    ctx.shadow_timeline = TimelineShadowCopy(clips=clips, tracks=tracks, fps=fps)
    ctx.fps = fps
    return ctx.shadow_timeline


def _normalized_clips_for_context(shadow_timeline: Any) -> List[Dict[str, Any]]:
    normalized = []
    for c in shadow_timeline.serialize_cuts_to_frontend():
        normalized.append(
            {
                "id": c["id"],
                "video_id": c["video_id"],
                "in_s": c["in"],
                "out_s": c["out"],
                "timeline_start_s": c["timeline_start"],
                "track": c["track"],
                "link_id": c["link_id"],
            }
        )
    return normalized


def _wrap_shadow_mutation(
    ctx: ToolExecutionContext,
    action: str,
    params: Dict[str, Any],
    res_mut: str,
) -> str:
    """Retorna resultado direto para o loop de chat ou envelope estruturado para MCP/REST."""
    if ctx.source == "chat":
        return res_mut

    from src.services.chat_agent import ChatAgentService

    shadow = _load_shadow_timeline(ctx)
    ok = res_mut == "success"
    audit_ops = []
    if ok:
        if action in ("INSERT", "DELETE", "REPLACE", "TRIM", "SPLIT", "MOVE", "SET_AV_OFFSET", "ADD_EFFECT"):
            op_preview = {"action": action, "track": params.get("track") or params.get("to_track") or "V1"}
            if "in_s" in params and params["in_s"] is not None:
                op_preview["in_s"] = params["in_s"]
            if "out_s" in params and params["out_s"] is not None:
                op_preview["out_s"] = params["out_s"]
            audit_ops.append(op_preview)
    safety = ChatAgentService.evaluate_safety_gatekeeper(shadow, audit_ops)
    return json.dumps(
        {
            "ok": ok,
            "result": res_mut,
            "action": action,
            "preview_only": True,
            "requires_human_confirmation": True,
            "shadow_cuts_count": len(shadow.clips),
            "safety_audit": safety,
        },
        ensure_ascii=False,
    )


# ── Helpers de áudio compartilhados (zero import de routes.media) ───────────


def _contexto_clipe_audio(
    project_id: int, shadow_timeline: Any, clip_id: Optional[str]
) -> tuple:
    if not clip_id:
        return None, "clip_id e obrigatorio."
    clip = shadow_timeline.encontrar_clip(str(clip_id))
    if not clip:
        return None, f"Clipe {clip_id} nao encontrado na timeline atual."
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id, filename, filepath, duration, project_id FROM video WHERE id = ?",
            (int(clip["video_id"]),),
        )
        linha = cursor.fetchone()
    if not linha:
        return None, (
            f"O video {clip['video_id']} do clipe {clip_id} "
            "nao esta mais no banco do projeto."
        )
    video = {chave: linha[chave] for chave in linha.keys()}
    in_s = float(clip["in"])
    out_s = float(clip["out"])
    if out_s <= in_s:
        return None, (
            f"Janela invalida no clipe {clip_id}: "
            f"fim ({out_s:g}s) <= inicio ({in_s:g}s)."
        )
    return {
        "clip": clip,
        "video": video,
        "video_id": int(clip["video_id"]),
        "in_s": in_s,
        "out_s": out_s,
        "duracao_s": out_s - in_s,
        "project_id": video.get("project_id", project_id),
    }, None


def _teto_analise_agente(project_id: Optional[int]) -> float:
    try:
        return float(SettingsService.get_settings(project_id).get("audio.analise.teto_agente_s"))
    except (KeyError, TypeError, ValueError):
        return AGENTE_ANALISE_TETO_S_PADRAO


def _medidas_compactas(diag: Dict[str, Any]) -> Dict[str, Any]:
    chaves = (
        ("lufs_i", "loudness_lufs"),
        ("true_peak_db", "pico_real_dbtp"),
        ("lra", "dinamica_lra"),
        ("rms_db", "rms_db"),
        ("peak_db", "pico_amostra_db"),
        ("noise_floor_db", "piso_ruido_db"),
        ("clip_pct", "clipping_pct"),
        ("stereo_corr", "correlacao_canais"),
        ("crest_factor", "crest_factor"),
    )
    return {apelido: diag.get(chave) for chave, apelido in chaves}


def diagnostico_do_clipe(
    project_id: int, shadow_timeline: Any, clip_id: Optional[str]
) -> str:
    """Mede (ou lê do cache `audio_render`) o trecho do clipe em JSON compacto."""
    ctx, erro = _contexto_clipe_audio(project_id, shadow_timeline, clip_id)
    if erro:
        return f"Erro: {erro}"
    if ctx["duracao_s"] > _teto_analise_agente(ctx["project_id"]):
        teto = _teto_analise_agente(ctx["project_id"])
        return (
            f"Erro: o trecho do clipe tem {_duracao_legivel(ctx['duracao_s'])} e a analise "
            f"dentro do chat fica limitada a {_duracao_legivel(teto)} para nao travar a "
            f"conversa (chave audio.analise.teto_agente_s). Sugira ao usuario medir um trecho "
            f"representativo pelo painel de Ajustes de Audio, ou divida o clipe e analise "
            f"uma parte."
        )

    cached = False
    with get_db() as conn:
        chain_hash = audio_render_cache.hash_analise_audio(ctx["video_id"], ctx["in_s"], ctx["out_s"])
        linha = audio_render_cache.audio_cache_obter(conn, ctx["video_id"], chain_hash)
        diag = None
        if linha and linha["analysis_json"]:
            try:
                diag = json.loads(linha["analysis_json"])
                cached = True
            except ValueError:
                diag = None
        fonte = (diag or {}).get("fonte")
        if diag is None:
            fonte = audio_render_cache.fonte_disponivel(ctx["video"], ctx["video_id"])
            if fonte is None:
                return (
                    f"Erro: nem o original ({ctx['video'].get('filepath')}) nem o proxy local "
                    f"estao acessiveis para medir o clipe {ctx['clip']['id']}. Peca ao usuario "
                    f"ligar o HD do acervo ou gerar o proxy do video."
                )
            origem = (
                Path(ctx["video"]["filepath"])
                if fonte == "original"
                else Path(CONFIG.PROXIES_DIR) / f"proxy_vid_{ctx['video_id']}.mp4"
            )
            diag_medido = audio_analysis.analisar_intervalo(origem, ctx["in_s"], ctx["out_s"])
            if not diag_medido.get("ok"):
                return (
                    f"Erro: a medicao falhou: "
                    f"{diag_medido.get('erro') or 'ffmpeg nao devolveu dados de audio'}."
                )
            diag_medido["fonte"] = fonte
            analysis_json = json.dumps(diag_medido)
            if len(analysis_json.encode("utf-8")) <= audio_render_cache.ANALISE_AUDIO_CACHE_TETO_BYTES:
                audio_render_cache.audio_cache_gravar(
                    conn, ctx["video_id"], ctx["in_s"], ctx["out_s"], chain_hash, analysis_json
                )
            diag = diag_medido

    avaliacao = audio_analysis.avaliar(diag, audio_render_cache.limiares_audio(ctx["project_id"]))
    momentos_estouro = [
        m
        for m in (diag.get("momentos") or [])
        if isinstance(m, dict) and m.get("tipo") == "estouro"
    ]
    resposta = {
        "ok": True,
        "clipe": {
            "id": ctx["clip"]["id"],
            "video_id": ctx["video_id"],
            "filename": ctx["video"].get("filename"),
            "janela_s": [round(ctx["in_s"], 3), round(ctx["out_s"], 3)],
            "duracao_s": round(ctx["duracao_s"], 3),
        },
        "fonte": fonte,
        "cached": cached,
        "medidas": _medidas_compactas(diag),
        "avaliacao": {
            "selos": [
                {
                    "metrica": s.get("metrica"),
                    "severidade": s.get("severidade"),
                    "texto": s.get("texto"),
                }
                for s in avaliacao.get("selos", [])
            ],
            "preset_sugerido": avaliacao.get("preset_sugerido"),
            "cadeia_sugerida": avaliacao.get("cadeia_sugerida", []),
        },
        "estouros": {
            "total": len(momentos_estouro),
            "exemplos": momentos_estouro[:AGENTE_MOMENTOS_EXEMPLO_MAX],
        },
    }
    return json.dumps(audio_render_cache.json_seguro_para_resposta(resposta), ensure_ascii=False)


def _texto_custo_tempo(duracao_s: float, cadeia: List[str]) -> str:
    partes = [
        f"Tempo de processamento local: de {_duracao_legivel(duracao_s / FFMPEG_VEZES_TEMPO_REAL_MAX)} "
        f"a {_duracao_legivel(duracao_s / FFMPEG_VEZES_TEMPO_REAL_MIN)} "
        "(o ffmpeg roda a 31-44x o tempo do trecho)."
    ]
    if any(str(p).split(":")[0] == "denoise_ia" for p in cadeia):
        partes.append(
            f"A etapa de denoise por IA roda a ~0,7x o tempo real "
            f"({_duracao_legivel(duracao_s / DENOISE_IA_VEZES_TEMPO_REAL)} so ela)."
        )
    return " ".join(partes)


def sugerir_tratamento_audio_tool(
    project_id: int, shadow_timeline: Any, clip_id: Optional[str]
) -> str:
    bruto = diagnostico_do_clipe(project_id, shadow_timeline, clip_id)
    try:
        dados = json.loads(bruto)
    except ValueError:
        return bruto
    if not dados.get("ok"):
        return bruto

    av = dados["avaliacao"]
    selos = av.get("selos", [])
    graves = [s["texto"] for s in selos if s.get("severidade") == "grave"]
    atencoes = [s["texto"] for s in selos if s.get("severidade") == "atencao"]
    bons = [s["texto"] for s in selos if s.get("severidade") == "ok"]

    linhas = []
    if graves:
        linhas.append("GRAVE no material: " + "; ".join(graves) + ".")
    if atencoes:
        linhas.append("Chama atencao: " + "; ".join(atencoes) + ".")
    if bons and not graves and not atencoes:
        linhas.append("Boa noticia: " + "; ".join(bons) + ". Nada urgente aqui.")

    preset = av.get("preset_sugerido")
    if preset:
        linhas.append(
            "O que resolve: "
            + AGENTE_TEXTO_PRESETS.get(preset, f"preset '{preset}' (veja PRESETS_CADEIA).")
        )
        linhas.append(
            _texto_custo_tempo(
                float(dados["clipe"]["duracao_s"]), av.get("cadeia_sugerida") or []
            )
        )
    else:
        linhas.append(
            "Nenhum tratamento necessario agora: o material ja esta dentro do alvo da casa "
            "(-16 LUFS de loudness medio, pico abaixo de -1,5 dBTP). Se quiser conferir a "
            "entrega mesmo assim, o 'previa_rapida' custa segundos."
        )

    limites = []
    medidas = dados.get("medidas", {})
    if (medidas.get("clipping_pct") or 0.0) > 0 or (medidas.get("pico_real_dbtp") or -99) > 0:
        limites.append(
            "o reparo de clipping reconstrui as amostras cortadas, mas distorcao forte que ja "
            "ficou gravada no arquivo nao volta 100% - ouca a previa antes de apostar nela"
        )
    if (
        medidas.get("piso_ruido_db") is not None
        and medidas.get("piso_ruido_db") != float("-inf")
        and medidas.get("piso_ruido_db", -99) > -35.0
    ):
        limites.append(
            "o denoise classico segura cerca de 12 dB de ruido; ruido muito acima disso pede "
            "denoise por IA (mais lento) ou nuvem"
        )
    if medidas.get("dinamica_lra") is not None and medidas.get("dinamica_lra") < 5.0:
        limites.append("dinamica esmagada nao se recria; o tratamento evita comprimir ainda mais")
    if medidas.get("correlacao_canais") is not None and medidas.get("correlacao_canais") >= 0.95:
        limites.append("canais identicos (mono duplicado) continuam mono; nada vira estereo verdadeiro")
    if limites:
        linhas.append("O que o tratamento NAO resolve: " + "; ".join(limites) + ".")
    linhas.append(
        "Regra da casa: nenhum tratamento corta silencio ou hesitacao automaticamente "
        "(decisao editorial do documentario) - isso segue manual."
    )

    if graves or preset == "resgate_estourado":
        linhas.append(
            "Para um caso assim existe tambem o motor de nuvem (Auphonic), que costuma se sair "
            "melhor em captacao estourada/ruidosa. Mas ele gasta a cota gratuita do dono "
            "(2 horas por mes), entao eu NAO aciono por conta propria: sugira ao usuario ligar "
            "o radio 'Auphonic' no painel de Ajustes de Audio se quiser usar a nuvem."
        )

    linhas.append(
        "Decisao: peca-me 'aplica a previa' (15 s, custa segundos) para ouvir o A/B; o render "
        "completo do trecho so roda com confirmacao explicita sua."
    )
    return "\n".join(linhas)


def recusa_auphonic(preset_bruto: str) -> str:
    return (
        f"Recusado: '{preset_bruto}' e o motor de NUVEM (Auphonic) e o agente NAO pode aciona-lo - "
        "cada minuto enviado consome a cota gratuita do dono (2 horas por mes, que nao renovam "
        "por uso). Recomendacao: para material estourado ou muito ruidoso o Auphonic costuma "
        "ficar melhor que o ffmpeg local; explique isso ao usuario e peca que ELE ligue o radio "
        "'Auphonic' no painel de Ajustes de Audio (Configuracoes > Modelos & Chaves guarda a "
        "chave). Enquanto isso, ofereca um preset LOCAL (so_entrega, resgate_estourado, "
        "ambiencia_preservada, previa_rapida) - nada foi enviado para a nuvem."
    )


def aplicar_tratamento_audio_tool(
    project_id: int, shadow_timeline: Any, args: Dict[str, Any]
) -> str:
    clip_id = args.get("clip_id")
    ctx, erro = _contexto_clipe_audio(project_id, shadow_timeline, clip_id)
    if erro:
        return f"Erro: {erro}"

    preset_bruto = str(args.get("preset") or "").strip()
    if preset_bruto.lower() in ("auphonic", "nuvem", "cloud"):
        return recusa_auphonic(preset_bruto)
    presets_validos = sorted(audio_chain.PRESETS_CADEIA)
    if preset_bruto not in audio_chain.PRESETS_CADEIA:
        return (
            f"Erro: preset desconhecido '{preset_bruto}'. Validos (locais): "
            f"{', '.join(presets_validos)}. O motor de nuvem (Auphonic) nao e opcao do agente: "
            f"gasta a cota gratuita do dono - recomende e deixe o USUARIO acionar no painel."
        )

    previa = args.get("previa", True)
    previa = True if previa is None else bool(previa)

    fonte = audio_render_cache.fonte_disponivel(ctx["video"], ctx["video_id"])
    if fonte is None:
        return (
            f"Erro: nem o original ({ctx['video'].get('filepath')}) nem o proxy local estao "
            f"acessiveis para processar o clipe {ctx['clip']['id']}. Peca ao usuario ligar o HD "
            f"do acervo ou gerar o proxy."
        )
    origem = (
        Path(ctx["video"]["filepath"])
        if fonte == "original"
        else Path(CONFIG.PROXIES_DIR) / f"proxy_vid_{ctx['video_id']}.mp4"
    )

    try:
        cadeia = audio_chain.normalizar_cadeia(dict(audio_chain.PRESETS_CADEIA[preset_bruto]))
    except (KeyError, TypeError, ValueError) as err:
        return f"Erro: o montador de cadeia recusou o preset '{preset_bruto}': {err}"

    out_base = ctx["out_s"]
    in_s = ctx["in_s"]
    out_final = min(out_base, in_s + audio_render_cache.PREVIA_AUDIO_S) if previa else out_base

    if not previa and not bool(args.get("confirmacao_usuario")):
        duracao_total = out_base - in_s
        return (
            f"Confirmacao necessaria: o render completo de {_duracao_legivel(duracao_total)} ocupa "
            f"a maquina por cerca de {_duracao_legivel(duracao_total / FFMPEG_VEZES_TEMPO_REAL_MAX)} "
            f"a {_duracao_legivel(duracao_total / FFMPEG_VEZES_TEMPO_REAL_MIN)} "
            "(ffmpeg a 31-44x o tempo do trecho). Nada foi iniciado. Se o usuario ja pediu o "
            "render completo na conversa, reenvie com previa=false e confirmacao_usuario=true; "
            "senao, ofereca primeiro a previa de 15 s."
        )

    chain_hash = audio_chain.hash_cadeia(ctx["video_id"], in_s, out_final, cadeia)
    path_ref = audio_render_cache.ref_audio_tratado(ctx["video_id"], chain_hash)

    with get_db() as conn:
        linha = audio_render_cache.render_cache_obter(conn, ctx["video_id"], chain_hash)
        if linha is not None and linha["status"] == "ready":
            wav_ok = False
            if linha["path"] == path_ref:
                try:
                    wav_ok = audio_render_cache.wav_do_render(ctx["video_id"], chain_hash).exists()
                except ValueError:
                    wav_ok = False
            if wav_ok:
                return (
                    f"Ja estava pronto (cache): '{preset_bruto}' sobre "
                    f"{_duracao_legivel(out_final - in_s)} do clipe {ctx['clip']['id']} -> "
                    f"{path_ref}. Nada foi recalculado; o usuario pode ouvir o A/B pelo player."
                )
        elif linha is not None and linha["status"] in ("pending", "running"):
            return (
                f"Este render ('{preset_bruto}', hash {chain_hash[:12]}) ja esta em andamento "
                f"(status: {linha['status']}). Nao duplicuei a fila; acompanhe pela tela de Tarefas."
            )

    if previa:
        dest = audio_render_cache.wav_do_render(ctx["video_id"], chain_hash)
        dest.parent.mkdir(parents=True, exist_ok=True)
        resultado = audio_chain.renderizar(origem, dest, in_s, out_final, cadeia)
        if not resultado.get("ok"):
            erro_render = resultado.get("erro") or "ffmpeg terminou sem sucesso e sem mensagem."
            with get_db() as conn:
                audio_render_cache.render_cache_gravar(
                    conn,
                    ctx["video_id"],
                    in_s,
                    out_final,
                    chain_hash,
                    cadeia,
                    path_ref,
                    "failed",
                    json.dumps({"antes": None, "depois": None, "erro": erro_render}),
                )
            return f"Erro: a previa falhou ({erro_render}). Nada foi aplicado ao projeto."

        diag_depois = audio_analysis.analisar_intervalo(dest)
        with get_db() as conn:
            bloco = {
                "antes": audio_render_cache.diag_antes_do_cache(conn, ctx["video_id"], in_s, out_final),
                "depois": diag_depois if diag_depois.get("ok") else None,
                "render": {
                    "duracao_render_s": resultado.get("duracao_render_s"),
                    "medidas_loudnorm": resultado.get("medidas_loudnorm"),
                },
            }
            if not diag_depois.get("ok"):
                bloco["aviso_analise"] = diag_depois.get("erro")
            audio_render_cache.render_cache_gravar(
                conn,
                ctx["video_id"],
                in_s,
                out_final,
                chain_hash,
                cadeia,
                path_ref,
                "ready",
                json.dumps(bloco),
            )

        antes = bloco.get("antes") or {}
        resumo_ab = ""
        if antes.get("lufs_i") is not None and diag_depois.get("lufs_i") is not None:
            resumo_ab = (
                f" A/B desta janela: loudness {antes['lufs_i']:g} LUFS -> "
                f"{diag_depois['lufs_i']:g} LUFS; pico real "
                f"{antes.get('true_peak_db', float('nan')):g} -> "
                f"{diag_depois.get('true_peak_db', float('nan')):g} dBTP."
            )
        return (
            f"Previa de 15 s pronta: preset '{preset_bruto}' sobre o inicio do clipe "
            f"{ctx['clip']['id']} -> {path_ref}.{resumo_ab} O original nao foi tocado e a "
            f"timeline nao mudou. Para o trecho inteiro, precisa do ok explicito do usuario "
            f"(render completo) ou do botao do painel."
        )

    task_key = audio_render_cache.task_key_render(ctx["video_id"], chain_hash)
    with get_db() as conn:
        audio_render_cache.render_cache_gravar(
            conn, ctx["video_id"], in_s, out_final, chain_hash, cadeia, path_ref, "pending"
        )
    from src.core.tasks import TASK_MANAGER

    TASK_MANAGER.executor.submit(
        audio_render_cache.tarefa_render_audio,
        ctx["video_id"],
        origem,
        in_s,
        out_final,
        cadeia,
        chain_hash,
        task_key,
    )
    return (
        f"Render completo ENFILEIRADO: preset '{preset_bruto}' sobre "
        f"{_duracao_legivel(out_final - in_s)} do clipe {ctx['clip']['id']} "
        f"(tarefa {task_key}; estimativa de "
        f"{_duracao_legivel((out_final - in_s) / FFMPEG_VEZES_TEMPO_REAL_MAX)} a "
        f"{_duracao_legivel((out_final - in_s) / FFMPEG_VEZES_TEMPO_REAL_MIN)}). "
        f"Acompanhe na tela de Tarefas; o WAV sai em {path_ref}."
    )


# ── Handlers das 16 tools canônicas ─────────────────────────────────────────


# Padrão de recorte quando o chamador é um agente MCP (resposta limitada a ~32k caracteres).
MCP_TIMELINE_STATE_LIMIT_PADRAO = 50
# Carimbo de tempo a cada N palavras do mesmo falante (monólogo longo continua cortável).
TRANSCRICAO_CARIMBO_A_CADA = 40


def _janela_de_clipes(
    clips: List[Dict[str, Any]],
    start_of,
    end_of,
    start_s: Optional[float],
    end_s: Optional[float],
) -> List[Dict[str, Any]]:
    """Ordena por início e mantém só os clipes que se sobrepõem a [start_s, end_s]."""
    out = []
    for c in clips:
        ini = start_of(c)
        fim = end_of(c)
        if start_s is not None and fim <= float(start_s):
            continue
        if end_s is not None and ini >= float(end_s):
            continue
        out.append(c)
    out.sort(key=lambda c: (start_of(c), str(c.get("track", "")), str(c.get("id", ""))))
    return out


def _descricao_filtro_tempo(start_s: Optional[float], end_s: Optional[float]) -> str:
    if start_s is None and end_s is None:
        return "sem filtro de tempo"
    ini = f"{float(start_s):.2f}s" if start_s is not None else "início"
    fim = f"{float(end_s):.2f}s" if end_s is not None else "fim"
    return f"de {ini} a {fim}"


def handle_get_timeline_state(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    shadow = _load_shadow_timeline(ctx)
    start_s = args.get("start_s")
    end_s = args.get("end_s")
    offset = max(0, int(args.get("offset") or 0))
    limit = args.get("limit")
    if limit is None and ctx.source == "mcp":
        limit = MCP_TIMELINE_STATE_LIMIT_PADRAO

    todos = _normalized_clips_for_context(shadow)
    janela = _janela_de_clipes(
        todos,
        lambda c: float(c.get("timeline_start_s", 0.0)),
        lambda c: float(c.get("timeline_start_s", 0.0))
        + (float(c.get("out_s", 0.0)) - float(c.get("in_s", 0.0))),
        start_s,
        end_s,
    )
    total = len(janela)
    fatia = janela[offset: offset + int(limit)] if limit is not None else janela[offset:]
    tem_mais = offset + len(fatia) < total

    texto = TimelineAIService.build_timeline_context(
        ctx.project_id,
        fatia,
        shadow.tracks,
        shadow.fps,
    )
    recortado = start_s is not None or end_s is not None or offset > 0 or tem_mais
    if not recortado:
        return texto
    if fatia:
        faixa = f"clipes {offset + 1}–{offset + len(fatia)} de {total}"
    else:
        faixa = f"nenhum clipe a partir do offset {offset} (total na janela: {total})"
    rodape = (
        f"\n\nJANELA: {faixa} ({_descricao_filtro_tempo(start_s, end_s)}; "
        f"timeline completa tem {len(todos)} clipes). Lacunas de cobertura acima "
        "consideram só esta janela."
    )
    if tem_mais:
        rodape += (
            f" tem_mais: sim — próxima parte: get_timeline_state com offset={offset + len(fatia)}"
            + (f" e os mesmos start_s/end_s" if (start_s is not None or end_s is not None) else "")
            + "."
        )
    else:
        rodape += " tem_mais: não."
    return texto + rodape


def handle_search_media(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    q = args.get("query", "")
    mtype = args.get("media_type")
    limit = max(1, min(30, int(args.get("limit") or 8)))
    search_meta = RAGService.search_hybrid(
        ctx.project_id, q, media_type=mtype, limit=limit, return_meta=True
    )
    if search_meta["index_status"] != "ok":
        warning = search_meta["warning"] or "motivo desconhecido"
        if ctx.source == "mcp":
            return json.dumps(
                {
                    "ok": False,
                    "index_status": search_meta["index_status"],
                    "warning": warning,
                    "error": f"Índice de busca indisponível agora ({warning}).",
                    "results": [],
                },
                ensure_ascii=False,
            )
        return (
            f"Índice de busca indisponível agora ({warning}). "
            "Nenhum resultado de mídia pode ser retornado neste momento — avise o usuário."
        )
    simplified = []
    for h in search_meta["results"]:
        p = h.get("payload", {})
        m = p.get("media_type", "video")
        if m == "doc":  # trecho de roteiro ou nota: não é mídia, não tem tempo nem vai para a timeline
            simplified.append({"media_type": m, "doc_id": p.get("doc_id"), "filename": p.get("filename"), "text": p.get("text", "")[:120]})
            continue
        mid = p.get("photo_id") or p.get("video_id") or 0
        simplified.append(
            {
                "media_type": m,
                "id": mid,
                "filename": p.get("filename"),
                "start_time": p.get("start_time", 0.0),
                "end_time": p.get("end_time", 5.0),
                "text": p.get("text", "")[:120],
            }
        )
    return json.dumps(simplified, ensure_ascii=False)


def _format_cursor_ts(val: float) -> str:
    """Formata timestamp sem arredondar para cima (evita pular a próxima palavra na paginação)."""
    for casas in (2, 3, 6):
        s = f"{val:.{casas}f}"
        if float(s) <= val:
            return s
    return f"{math.floor(val * 1_000_000.0) / 1_000_000.0:.6f}"


def handle_get_transcript(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    """Transcrição paginada: cada limite de tempo vale sozinho e o corte nunca é silencioso."""
    vid = int(args.get("video_id", 0))
    s_time = args.get("start_time")
    e_time = args.get("end_time")
    offset = max(0, int(args.get("offset") or 0))
    limit = max(1, min(4000, int(args.get("limit") or 1500)))

    where = ["video_id = ?"]
    params: List[Any] = [vid]
    if s_time is not None:
        where.append("start_time >= ?")
        params.append(float(s_time))
    if e_time is not None:
        where.append("start_time < ?")
        params.append(float(e_time))
    where_sql = " AND ".join(where)

    with get_db() as conn:
        cursor = conn.cursor()
        total = int(cursor.execute(
            f"SELECT COUNT(*) AS n FROM transcript WHERE {where_sql}", params
        ).fetchone()["n"])
        # Busca limit+1 para saber, sem segunda consulta, onde começa a próxima parte.
        t_rows = cursor.execute(
            f"SELECT word, speaker_id, start_time FROM transcript WHERE {where_sql} "
            "ORDER BY start_time, id LIMIT ? OFFSET ?",
            [*params, limit + 1, offset],
        ).fetchall()

    tem_mais = len(t_rows) > limit
    proximo_start = float(t_rows[limit]["start_time"]) if tem_mais else None
    t_rows = t_rows[:limit]

    lines_grouped = []
    last_spk = None
    curr_words: List[str] = []
    palavras_desde_carimbo = 0
    for tr in t_rows:
        spk = tr["speaker_id"]
        w = tr["word"]
        ts = tr["start_time"]
        if last_spk != spk:
            if curr_words:
                lines_grouped.append(f"{last_spk}: {''.join(curr_words)}")
            last_spk = spk
            curr_words = [f" [{ts:.1f}s] {w}"]
            palavras_desde_carimbo = 0
        elif w in [".", ",", "!", "?", ";"]:
            curr_words.append(w)
        else:
            palavras_desde_carimbo += 1
            if palavras_desde_carimbo >= TRANSCRICAO_CARIMBO_A_CADA:
                curr_words.append(f" [{ts:.1f}s] {w}")
                palavras_desde_carimbo = 0
            else:
                curr_words.append(" " + w)
    if curr_words:
        lines_grouped.append(f"{last_spk}: {''.join(curr_words)}")

    if not lines_grouped:
        if total and offset >= total:
            return (
                f"(nenhuma palavra a partir do offset {offset}; o intervalo tem {total} palavras)"
            )
        return "(nenhuma transcrição encontrada)"

    texto = "\n".join(lines_grouped)
    if tem_mais or offset > 0:
        faixa = f"palavras {offset + 1}–{offset + len(t_rows)} de {total}"
        rodape = f"\n\n[{faixa} ({_descricao_filtro_tempo(s_time, e_time)})"
        if tem_mais:
            rodape += (
                f"; tem_mais: sim — próxima parte: offset={offset + len(t_rows)} com os mesmos limites "
                f"(ou start_time={_format_cursor_ts(proximo_start)}"
                + (f" e end_time={float(e_time):.2f}" if e_time is not None else "")
                + ")]"
            )
        else:
            rodape += "; tem_mais: não]"
        texto += rodape
    return texto


def handle_analyze_coverage(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    shadow = _load_shadow_timeline(ctx)
    curr_clips = _normalized_clips_for_context(shadow)
    speech_spans = []
    coverage_spans = []

    with get_db() as conn:
        cursor = conn.cursor()
        for clip in curr_clips:
            if shadow.get_track_kind(clip["track"]) != "video":
                continue
            vid = clip["video_id"]
            cursor.execute("SELECT video_type FROM video WHERE id = ?", (vid,))
            r = cursor.fetchone()
            vtype = r["video_type"] if r else "unknown"
            dur = clip["out_s"] - clip["in_s"]
            tl_start = clip["timeline_start_s"]
            tl_end = tl_start + dur
            if vtype == "interview":
                speech_spans.append((tl_start, tl_end))
            else:
                coverage_spans.append((tl_start, tl_end))

    gaps = []
    for s_start, s_end in speech_spans:
        cursor_pos = s_start
        for c_start, c_end in sorted(coverage_spans):
            if c_end <= cursor_pos or c_start >= s_end:
                continue
            if c_start > cursor_pos:
                gaps.append((cursor_pos, min(c_start, s_end)))
            cursor_pos = max(cursor_pos, c_end)
        if cursor_pos < s_end:
            gaps.append((cursor_pos, s_end))

    min_gap_s = SettingsService.get_settings(ctx.project_id).get("timeline.min_gap_s")
    significant = [g for g in gaps if (g[1] - g[0]) >= min_gap_s]
    return json.dumps(
        [{"start_s": g[0], "end_s": g[1], "duration_s": g[1] - g[0]} for g in significant],
        ensure_ascii=False,
    )


def handle_insert_clip(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    shadow = _load_shadow_timeline(ctx)
    in_s = float(args.get("in_s") if args.get("in_s") is not None else 0.0)
    out_s = args.get("out_s")
    if out_s is None:
        with get_db() as conn:
            row = conn.execute(
                "SELECT duration FROM video WHERE id = ?", (int(args["video_id"]),)
            ).fetchone()
            max_dur = float(row["duration"]) if (row and row["duration"]) else (in_s + 5.0)
        out_s = max(in_s + 0.5, max_dur)
    res_mut = shadow.insert_clip(
        project_id=ctx.project_id,
        track=args["track"],
        video_id=int(args["video_id"]),
        in_s=in_s,
        out_s=float(out_s),
        timeline_start=args.get("timeline_start"),
        mode=args.get("mode", "insert"),
        alternatives=args.get("alternatives"),
    )
    if res_mut == "success":
        ctx.accumulated_ops.append({"action": "INSERT", "params": args})
    return _wrap_shadow_mutation(ctx, "INSERT", {**args, "in_s": in_s, "out_s": float(out_s)}, res_mut)


def handle_move_clip(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    shadow = _load_shadow_timeline(ctx)
    res_mut = shadow.move_clip(
        clip_id=args["clip_id"],
        to_track=args["to_track"],
        to_s=float(args["to_s"]),
    )
    if res_mut == "success":
        ctx.accumulated_ops.append({"action": "MOVE", "params": args})
    return _wrap_shadow_mutation(ctx, "MOVE", args, res_mut)


def handle_delete_clip(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    shadow = _load_shadow_timeline(ctx)
    res_mut = shadow.delete_clip(
        clip_id=args["clip_id"],
        delete_partner=bool(args.get("delete_partner", True)),
    )
    if res_mut == "success":
        ctx.accumulated_ops.append({"action": "DELETE", "params": args})
    return _wrap_shadow_mutation(ctx, "DELETE", args, res_mut)


def handle_trim_clip(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    shadow = _load_shadow_timeline(ctx)
    res_mut = shadow.trim_clip(
        clip_id=args["clip_id"],
        edge=args["edge"],
        delta_s=float(args["delta_s"]),
    )
    if res_mut == "success":
        ctx.accumulated_ops.append({"action": "TRIM", "params": args})
    return _wrap_shadow_mutation(ctx, "TRIM", args, res_mut)


def handle_split_clip(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    shadow = _load_shadow_timeline(ctx)
    res_mut = shadow.split_clip(
        clip_id=args["clip_id"],
        at_s=float(args["at_s"]),
    )
    if res_mut == "success":
        ctx.accumulated_ops.append({"action": "SPLIT", "params": args})
    return _wrap_shadow_mutation(ctx, "SPLIT", args, res_mut)


def handle_set_av_offset(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    shadow = _load_shadow_timeline(ctx)
    res_mut = shadow.set_av_offset(
        clip_id=args["clip_id"],
        audio_lead_s=float(args["audio_lead_s"]),
    )
    if res_mut == "success":
        ctx.accumulated_ops.append({"action": "SET_AV_OFFSET", "params": args})
    return _wrap_shadow_mutation(ctx, "SET_AV_OFFSET", args, res_mut)


def handle_add_effect(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    shadow = _load_shadow_timeline(ctx)
    res_mut = shadow.add_effect(
        clip_id=args["clip_id"],
        effect_name=args["effect_name"],
        params=args["params"],
    )
    if res_mut == "success":
        ctx.accumulated_ops.append({"action": "ADD_EFFECT", "params": args})
    return _wrap_shadow_mutation(ctx, "ADD_EFFECT", args, res_mut)


def handle_propose_bulk_edit(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    shadow = _load_shadow_timeline(ctx)
    ops = [dict(op) for op in (args.get("operations") or [])]
    rationale = args.get("rationale", "")
    accepted_ops: List[Dict[str, Any]] = []
    op_errors: List[str] = []

    with get_db() as conn:
        cursor = conn.cursor()
        for op_idx, op in enumerate(ops):
            action = (op.get("action") or "INSERT").upper()
            op["action"] = action

            if action in ("DELETE", "REPLACE"):
                target_id = op.get("target_clip_id")
                target = next((c for c in shadow.clips if c["id"] == target_id), None)
                if not target:
                    op_errors.append(
                        f"op {op_idx} ({action}): target_clip_id ausente ou inexistente "
                        f"('{target_id}') — use os ids exatos do get_timeline_state"
                    )
                    continue
                op.setdefault("track", target["track"])
                if op.get("timeline_start") is None:
                    op["timeline_start"] = target["timeline_start"]
                if action == "DELETE":
                    op["in_s"] = target["in"]
                    op["out_s"] = target["out"]
                    op["video_id"] = target["video_id"]
                    accepted_ops.append(op)
                    continue

            vid_id = op.get("video_id")
            if not vid_id:
                op_errors.append(f"op {op_idx} ({action}): video_id é obrigatório")
                continue
            cursor.execute("SELECT duration FROM video WHERE id = ?", (vid_id,))
            vrow = cursor.fetchone()
            if not vrow:
                op_errors.append(f"op {op_idx} ({action}): video_id {vid_id} não existe no projeto")
                continue
            max_dur = float(vrow["duration"] or 10000.0)

            in_s = max(0.0, float(op.get("in_s") or 0.0))
            out_s = float(op.get("out_s") or 0.0)
            if out_s <= in_s:
                out_s = min(max_dur, in_s + 5.0)
            out_s = min(max_dur, out_s)
            if out_s - in_s < 0.5:
                op_errors.append(f"op {op_idx} ({action}): trecho fonte inválido ({in_s}s-{out_s}s)")
                continue
            op["in_s"] = in_s
            op["out_s"] = out_s

            if action == "INSERT" and op.get("timeline_start") is None:
                op_errors.append(
                    f"op {op_idx} (INSERT): timeline_start é obrigatório "
                    "(posição absoluta em segundos na timeline)"
                )
                continue

            accepted_ops.append(op)

    ctx.bulk_operations.extend(accepted_ops)
    if ctx.source == "chat":
        msg = f"{len(accepted_ops)} edições aceitas como sugestões (preview) para o usuário."
        if op_errors:
            msg += (
                " OPERAÇÕES REJEITADAS: "
                + "; ".join(op_errors)
                + ". Corrija os campos e reenvie SOMENTE as operações rejeitadas."
            )
        return msg

    from src.services.chat_agent import ChatAgentService

    safety = ChatAgentService.evaluate_safety_gatekeeper(shadow, accepted_ops)
    return json.dumps(
        {
            "ok": len(op_errors) == 0,
            "preview_only": True,
            "requires_human_confirmation": True,
            "accepted_count": len(accepted_ops),
            "rejected_errors": op_errors,
            "operations": accepted_ops,
            "rationale": rationale,
            "safety_audit": safety,
        },
        ensure_ascii=False,
    )


def handle_propose_rough_cut(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    from src.services.chat_agent import ChatAgentService

    shadow = _load_shadow_timeline(ctx)
    editorial_theme = args.get("editorial_theme", "Rough Cut Preliminar")
    sequence = args.get("sequence", [])
    raw_markers = args.get("markers", [])

    accepted_ops, generated_markers = ChatAgentService.build_rough_cut_operations(
        ctx.project_id, sequence, raw_markers, shadow, editorial_theme
    )
    ctx.bulk_operations.extend(accepted_ops)
    ctx.rough_cut_markers.extend(generated_markers)

    if ctx.source == "chat":
        return (
            f"Primeiro corte ('{editorial_theme}') estruturado com sucesso: "
            f"{len(accepted_ops)} cortes ordenados e {len(generated_markers)} marcadores dramáticos gerados."
        )

    safety = ChatAgentService.evaluate_safety_gatekeeper(shadow, accepted_ops)
    return json.dumps(
        {
            "ok": True,
            "preview_only": True,
            "requires_human_confirmation": True,
            "editorial_theme": editorial_theme,
            "operations": accepted_ops,
            "markers": generated_markers,
            "safety_audit": safety,
        },
        ensure_ascii=False,
    )


def handle_analisar_audio(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    shadow = _load_shadow_timeline(ctx)
    return diagnostico_do_clipe(ctx.project_id, shadow, args.get("clip_id"))


def handle_sugerir_tratamento_audio(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    shadow = _load_shadow_timeline(ctx)
    return sugerir_tratamento_audio_tool(ctx.project_id, shadow, args.get("clip_id"))


def handle_aplicar_tratamento_audio(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    shadow = _load_shadow_timeline(ctx)
    return aplicar_tratamento_audio_tool(ctx.project_id, shadow, args)


def handle_ajustar_audio_ao_vivo(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    from src.services.chat_agent import TimelineShadowCopy

    shadow = _load_shadow_timeline(ctx)
    valores = {
        campo: args[campo]
        for campo in TimelineShadowCopy.LIMITES_AUDIO_AO_VIVO
        if campo in args and args[campo] is not None
    }
    res_mut = shadow.ajustar_audio_ao_vivo(
        args.get("clip_id"), valores=valores, reverter=args.get("reverter")
    )
    return _wrap_shadow_mutation(ctx, "AJUSTAR_AUDIO_AO_VIVO", args, res_mut)


# ── Handlers das 6 tools exclusivas MCP / REST ───────────────────────────────


def handle_get_project_overview(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    project_id = int(args.get("project_id") or ctx.project_id)
    with get_db() as conn:
        cursor = conn.cursor()
        proj_row = cursor.execute(
            "SELECT id, name, description, objetivo, created_at FROM project WHERE id = ?",
            (project_id,),
        ).fetchone()
        if not proj_row:
            return json.dumps(
                {"ok": False, "error": f"Projeto {project_id} não encontrado."},
                ensure_ascii=False,
            )

        video_total = cursor.execute(
            "SELECT COUNT(*) FROM video WHERE project_id = ?", (project_id,)
        ).fetchone()[0]
        video_by_type = {
            r[0] or "unknown": r[1]
            for r in cursor.execute(
                "SELECT video_type, COUNT(*) FROM video WHERE project_id = ? GROUP BY video_type",
                (project_id,),
            ).fetchall()
        }
        video_by_status = {
            r[0] or "unknown": r[1]
            for r in cursor.execute(
                "SELECT status, COUNT(*) FROM video WHERE project_id = ? GROUP BY status",
                (project_id,),
            ).fetchall()
        }
        photos_total = cursor.execute(
            "SELECT COUNT(*) FROM photo WHERE project_id = ?", (project_id,)
        ).fetchone()[0]
        scenes_total = cursor.execute(
            "SELECT COUNT(*) FROM scene WHERE project_id = ?", (project_id,)
        ).fetchone()[0]
        themes_total = cursor.execute(
            "SELECT COUNT(*) FROM theme WHERE project_id = ?", (project_id,)
        ).fetchone()[0]
        persons_total = cursor.execute(
            "SELECT COUNT(*) FROM person WHERE project_id = ?", (project_id,)
        ).fetchone()[0]
        timelines_total = cursor.execute(
            "SELECT COUNT(*) FROM timeline WHERE project_id = ?", (project_id,)
        ).fetchone()[0]

    qdrant_ok = False
    qdrant_error = None
    try:
        from src.search.semantic import SemanticSearch

        qdrant_ok, qdrant_error = SemanticSearch.get_instance().check_health()
    except Exception as exc:
        qdrant_error = str(exc)

    payload = {
        "ok": True,
        "project": dict(proj_row),
        "counts": {
            "videos": int(video_total),
            "videos_by_type": video_by_type,
            "videos_by_status": video_by_status,
            "photos": int(photos_total),
            "scenes": int(scenes_total),
            "themes": int(themes_total),
            "persons": int(persons_total),
            "timelines": int(timelines_total),
        },
        "health": {
            "sqlite": "ok",
            "qdrant": "ok" if qdrant_ok else "unavailable",
            "qdrant_error": qdrant_error,
        },
    }
    return json.dumps(payload, ensure_ascii=False)


def handle_search_visual(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    project_id = int(args.get("project_id") or ctx.project_id)
    query = str(args["query"])
    limit = int(args.get("limit") or 12)
    try:
        from src.search.image_semantic import ImageSearch, QdrantUnavailableError

        raw_results = ImageSearch.get_instance().search_text(
            project_id,
            query,
            limit=limit,
            shot_scale=args.get("shot_scale"),
            category=args.get("category"),
            camera_motion=args.get("camera_motion"),
            palette_temp=args.get("palette_temp"),
        )
        items = []
        for r in raw_results:
            p = r.get("payload", {})
            items.append(
                {
                    "score": round(float(r.get("score", 0.0)), 4),
                    "media_type": p.get("media_type", "broll"),
                    "video_id": p.get("video_id"),
                    "photo_id": p.get("photo_id"),
                    "start_time": p.get("start_time"),
                    "end_time": p.get("end_time"),
                    "shot_scale": p.get("shot_scale"),
                    "category": p.get("category"),
                    "camera_motion": p.get("camera_motion"),
                    "palette_temp": p.get("palette_temp"),
                }
            )
        return json.dumps(
            {"ok": True, "index_status": "ok", "query": query, "results": items},
            ensure_ascii=False,
        )
    except Exception as exc:
        status = "unavailable" if "QdrantUnavailableError" in type(exc).__name__ else "error"
        return json.dumps(
            {
                "ok": False,
                "index_status": status,
                "query": query,
                "warning": str(exc),
                "results": [],
            },
            ensure_ascii=False,
        )


def handle_get_video_segments(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    video_id = int(args["video_id"])
    kind = args.get("kind")
    limit = int(args.get("limit") or 100)
    offset = max(0, int(args.get("offset") or 0))
    with get_db() as conn:
        cursor = conn.cursor()
        vrow = cursor.execute(
            "SELECT id, filename, duration, video_type FROM video WHERE id = ?",
            (video_id,),
        ).fetchone()
        if not vrow:
            return json.dumps(
                {"ok": False, "error": f"Vídeo {video_id} não encontrado."},
                ensure_ascii=False,
            )
        where = "WHERE video_id = ?"
        params: List[Any] = [video_id]
        if kind:
            where += " AND kind = ?"
            params.append(kind)
        total = int(cursor.execute(
            f"SELECT COUNT(*) AS n FROM media_segment {where}", params
        ).fetchone()["n"])
        sql = (
            "SELECT id, kind, start_time, end_time, reason, motion_label, "
            f"shot_scale, shot_scale_score FROM media_segment {where} "
            "ORDER BY start_time ASC, id ASC LIMIT ? OFFSET ?"
        )
        rows = [dict(r) for r in cursor.execute(sql, [*params, limit, offset]).fetchall()]
    tem_mais = offset + len(rows) < total
    return json.dumps(
        {
            "ok": True,
            "video": dict(vrow),
            "count": len(rows),
            "total": total,
            "offset": offset,
            "tem_mais": tem_mais,
            "proximo_offset": (offset + len(rows)) if tem_mais else None,
            "segments": rows,
        },
        ensure_ascii=False,
    )


def handle_list_timelines(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    project_id = int(args.get("project_id") or ctx.project_id)
    with get_db() as conn:
        timelines = ProjectRepository.list_timelines(conn, project_id)
    return json.dumps(
        {"ok": True, "project_id": project_id, "count": len(timelines), "timelines": timelines},
        ensure_ascii=False,
    )


def handle_get_timeline_by_id(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    timeline_id = int(args["timeline_id"])
    with get_db() as conn:
        row = conn.execute(
            "SELECT id, project_id, name, description, sequence_json, created_at FROM timeline WHERE id = ?",
            (timeline_id,),
        ).fetchone()
        if not row:
            return json.dumps(
                {"ok": False, "error": f"Timeline {timeline_id} não encontrada."},
                ensure_ascii=False,
            )
        seq = ProjectRepository.parse_sequence(row["sequence_json"])

    fps = float(seq.get("fps") or 24.0)
    start_s = args.get("start_s")
    end_s = args.get("end_s")
    offset = max(0, int(args.get("offset") or 0))
    limit = max(1, min(500, int(args.get("limit") or 40)))

    def _ini(c: Dict[str, Any]) -> float:
        if c.get("timeline_start") is not None:
            return float(c["timeline_start"])
        return float(c.get("timelineStartFrame") or 0) / fps

    def _fim(c: Dict[str, Any]) -> float:
        if c.get("in") is not None and c.get("out") is not None:
            return _ini(c) + (float(c["out"]) - float(c["in"]))
        return _ini(c) + (float(c.get("outFrame") or 0) - float(c.get("inFrame") or 0)) / fps

    todos = list(seq.get("clips", []) or [])
    janela = _janela_de_clipes(todos, _ini, _fim, start_s, end_s)
    fatia = janela[offset: offset + limit]
    tem_mais = offset + len(fatia) < len(janela)
    ids_fatia = {c.get("id") for c in fatia}
    todas_transicoes = list(seq.get("transitions", []) or [])
    transicoes = [
        t for t in todas_transicoes
        if not (t.get("clipAId") or t.get("clipBId"))
        or t.get("clipAId") in ids_fatia or t.get("clipBId") in ids_fatia
    ]
    return json.dumps(
        {
            "ok": True,
            "timeline": {
                "id": row["id"],
                "project_id": row["project_id"],
                "name": row["name"],
                "description": row["description"],
                "created_at": row["created_at"],
                "version": seq.get("version", 2),
                "fps": seq.get("fps", 24.0),
                "width": seq.get("width", 1920),
                "height": seq.get("height", 1080),
                "tracks": seq.get("tracks", []),
                "clips": fatia,
                "transitions": transicoes,
                "markers": seq.get("markers", []),
            },
            "janela": {
                "filtro_tempo": _descricao_filtro_tempo(start_s, end_s),
                "total_clips": len(todos),
                "total_clips_na_janela": len(janela),
                "offset": offset,
                "limit": limit,
                "count": len(fatia),
                "tem_mais": tem_mais,
                "proximo_offset": (offset + len(fatia)) if tem_mais else None,
                "total_transicoes": len(todas_transicoes),
            },
        },
        ensure_ascii=False,
    )


def handle_export_timeline_otio(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    timeline_id = int(args["timeline_id"])
    fmt = str(args.get("format") or "otio").lower()
    use_proxies = bool(args.get("use_proxies", False))

    with get_db() as conn:
        row = conn.execute("SELECT id, name FROM timeline WHERE id = ?", (timeline_id,)).fetchone()
        if not row:
            return json.dumps(
                {"ok": False, "error": f"Timeline {timeline_id} não encontrada."},
                ensure_ascii=False,
            )

    from src.export.otio_export import export_timeline_file

    try:
        out_path = Path(
            export_timeline_file(timeline_id, output_format=fmt, use_proxies=use_proxies)
        ).resolve()
        exports_root = Path(CONFIG.EXPORTS_DIR).resolve()
        if not out_path.is_relative_to(exports_root):
            return json.dumps(
                {"ok": False, "error": "Caminho exportado fora de CONFIG.EXPORTS_DIR."},
                ensure_ascii=False,
            )
        return json.dumps(
            {
                "ok": True,
                "timeline_id": timeline_id,
                "name": row["name"],
                "format": fmt,
                "use_proxies": use_proxies,
                "path": str(out_path),
                "filename": out_path.name,
                "size_bytes": out_path.stat().st_size if out_path.exists() else 0,
            },
            ensure_ascii=False,
        )
    except Exception as exc:
        return json.dumps(
            {"ok": False, "timeline_id": timeline_id, "format": fmt, "error": str(exc)},
            ensure_ascii=False,
        )


def _dispatch_live_ui(tool_name: str, args: Dict[str, Any], timeout: float = 35.0) -> str:
    from src.mcp.ui_bridge import UI_BRIDGE

    res = UI_BRIDGE.dispatch_and_wait(tool_name, args, timeout=timeout)
    return json.dumps(res, ensure_ascii=False)


def handle_nle_live_edit_cut(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    return _dispatch_live_ui("nle_live_edit_cut", args)


def handle_nle_live_set_clip_effects(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    return _dispatch_live_ui("nle_live_set_clip_effects", args)


def handle_nle_live_manage_transition(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    return _dispatch_live_ui("nle_live_manage_transition", args)


def handle_nle_live_insert_title(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    return _dispatch_live_ui("nle_live_insert_title", args)


def handle_nle_live_insert_generator(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    return _dispatch_live_ui("nle_live_insert_generator", args)


def handle_nle_live_transport_and_view(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    dur_ms = int(args.get("duration_ms") or 1200)
    timeout = max(25.0, (dur_ms / 1000.0) + 15.0)
    return _dispatch_live_ui("nle_live_transport_and_view", args, timeout=timeout)


# ── Ponte MCP de Legendas (Estágio 4B) ───────────────────────────────────────


def _ler_sequence_json_timeline(conn: Any, timeline_id: int) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
    row = conn.execute(
        "SELECT id, project_id, name, sequence_json FROM timeline WHERE id = ?",
        (int(timeline_id),),
    ).fetchone()
    if not row:
        return None, None
    raw = row["sequence_json"] or "{}"
    seq = json.loads(raw) if isinstance(raw, str) else dict(raw)
    if isinstance(seq, list):
        seq = {"version": 2, "fps": 24, "width": 1920, "height": 1080, "tracks": [], "clips": seq}
    return dict(row), seq


def handle_get_sequence_subtitles(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    from src.export.subtitles_export import selecionar_clipes_legenda

    tl_id = int(args["timeline_id"])
    incluir_cc = bool(args.get("incluir_cc", True))
    somente_pendentes = bool(args.get("somente_pendentes", False))
    with get_db() as conn:
        tl, seq = _ler_sequence_json_timeline(conn, tl_id)
    if not tl or seq is None:
        return json.dumps({"ok": False, "error": f"Timeline {tl_id} não encontrada."}, ensure_ascii=False)

    fps = float(seq.get("fps") or 24.0)
    clipes = [
        c for c in selecionar_clipes_legenda(seq, somente_legendas=True, incluir_cc=incluir_cc, fps=fps)
        if isinstance(c.get("legenda"), dict)
    ]
    itens = []
    pendentes = 0
    for c in clipes:
        leg = c["legenda"]
        rev = leg.get("revisao") if isinstance(leg.get("revisao"), dict) else {}
        status = rev.get("status") or "pendente"
        if status != "revisado":
            pendentes += 1
        if somente_pendentes and status == "revisado":
            continue
        ini = float(c.get("timeline_start", 0.0) or 0.0)
        dur = max(0.0, float(c.get("out", 0.0) or 0.0) - float(c.get("in", 0.0) or 0.0))
        itens.append({
            "clip_id": str(c.get("id")),
            "track": c.get("track"),
            "start_s": round(ini, 3),
            "end_s": round(ini + dur, 3),
            "text": c.get("text", ""),
            "modo": leg.get("modo", "classica"),
            "tipo": leg.get("tipo", "fala"),
            "posicao": leg.get("posicao", "centro"),
            "falante_tag": leg.get("falante_tag", ""),
            "revisao": {
                "status": status,
                "tag": rev.get("tag", ""),
                "nota": rev.get("nota", ""),
            },
        })
    return json.dumps(
        {
            "ok": True,
            "timeline_id": tl_id,
            "name": tl.get("name"),
            "fps": fps,
            "total": len(clipes),
            "pendentes": pendentes,
            "subtitles": itens,
        },
        ensure_ascii=False,
    )


def _eh_clipe_legenda(c: Dict[str, Any]) -> bool:
    """Legenda = clipe de texto com `legenda` ou categoria `subtitle`. GC/lower third não."""
    if not isinstance(c, dict) or c.get("type") != "text":
        return False
    return isinstance(c.get("legenda"), dict) or c.get("textCategory") == "subtitle"


# Invariante da timeline (igual a timelineState.addTextClips no editor): dois clipes nunca
# ocupam o mesmo tempo na mesma pista. O clipe que JÁ está lá nunca é mexido; o que chega é
# aparado se o choque for pequeno (<= 0,25 s, sobrando >= 0,5 s), senão vai para outra pista.
_APARA_MAX_S = 0.25
_DUR_MIN_S = 0.5


def _intervalo_quadros(c: Dict[str, Any], fps: float) -> Tuple[int, int]:
    s = int(round(float(c.get("timeline_start") or 0.0) * fps))
    d = max(1, int(round((float(c.get("out") or 0.0) - float(c.get("in") or 0.0)) * fps)))
    return s, s + d


def _encaixar_na_pista(
    clips: List[Dict[str, Any]], track_id: str, s: int, e: int, fps: float,
    pode_aparar_inicio: bool = True, ignorar_id: Optional[str] = None,
) -> Optional[Tuple[int, int]]:
    """Devolve (ini, fim) em quadros que cabe na pista sem sobrepor ninguém, ou None."""
    max_apara = max(1, int(round(_APARA_MAX_S * fps)))
    min_dur = max(1, int(round(_DUR_MIN_S * fps)))

    def ocupantes(a: int, b: int) -> List[Dict[str, Any]]:
        out = []
        for c in clips:
            if not isinstance(c, dict) or str(c.get("track")) != str(track_id):
                continue
            if ignorar_id is not None and str(c.get("id")) == str(ignorar_id):
                continue
            cs, ce = _intervalo_quadros(c, fps)
            if cs < b and a < ce:
                out.append(c)
        return out

    ns, ne = s, e
    for c in ocupantes(s, e):
        cs, ce = _intervalo_quadros(c, fps)
        if pode_aparar_inicio and cs <= ns < ce < ne and ce - ns <= max_apara:
            ns = ce
        elif ns < cs < ne and ce >= ne and ne - cs <= max_apara:
            ne = cs
        else:
            return None
    if ne - ns < min(min_dur, e - s):
        return None
    return (ns, ne) if not ocupantes(ns, ne) else None


def _garantir_pista_texto(tracks: List[Dict[str, Any]], nome: str) -> Dict[str, Any]:
    """Pista de texto pelo nome; cria (T<n>, logo após a última pista de texto) se faltar."""
    for t in tracks:
        if t.get("kind") == "text" and str(t.get("name") or "").strip().lower() == nome.lower():
            return t
    n = 1
    while any(t.get("id") == f"T{n}" for t in tracks):
        n += 1
    nova = {"id": f"T{n}", "name": nome, "kind": "text", "muted": False, "hidden": False, "locked": False,
            "volume": 1.0, "magnetic": False}
    ultimos = [i for i, t in enumerate(tracks) if t.get("kind") == "text"]
    tracks.insert((ultimos[-1] + 1) if ultimos else 0, nova)
    for i, t in enumerate(tracks):
        t["order"] = i
    return nova


def _listar_pistas_candidatas_legenda(
    tracks: List[Dict[str, Any]], clips: List[Dict[str, Any]]
) -> List[Tuple[str, Optional[Dict[str, Any]]]]:
    """Lista candidatas (nome, pista_ou_None) sem mutar `tracks`: Legendas, depois Legendas 2..9."""
    base = next(
        (
            t for t in tracks
            if t.get("kind") == "text"
            and str(t.get("name") or "").strip().lower() == "legendas"
        ),
        None,
    )
    if base is None:
        base = next(
            (
                t for t in tracks
                if t.get("kind") == "text"
                and any(_eh_clipe_legenda(c) and c.get("track") == t.get("id") for c in clips)
            ),
            None,
        )
    candidatas: List[Tuple[str, Optional[Dict[str, Any]]]] = [
        (str(base.get("name") or "Legendas") if base is not None else "Legendas", base)
    ]
    for k in range(2, 10):
        nome = f"Legendas {k}"
        existente = next(
            (
                t for t in tracks
                if t.get("kind") == "text"
                and str(t.get("name") or "").strip().lower() == nome.lower()
            ),
            None,
        )
        candidatas.append((nome, existente))
    return candidatas


def handle_update_sequence_subtitles(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    import time

    tl_id = int(args["timeline_id"])
    updates = list(args.get("updates") or [])
    with get_db() as conn:
        tl, seq = _ler_sequence_json_timeline(conn, tl_id)
        if not tl or seq is None:
            return json.dumps({"ok": False, "error": f"Timeline {tl_id} não encontrada."}, ensure_ascii=False)

        clips = list(seq.get("clips") or seq.get("cuts") or [])
        tracks = list(seq.get("tracks") or [])
        tracks_by_id = {
            str(t.get("id")): t
            for t in tracks
            if isinstance(t, dict) and t.get("id") is not None
        }
        by_id = {str(c.get("id")): c for c in clips if isinstance(c, dict) and c.get("id") is not None}

        atualizados = 0
        criados = 0
        nao_encontrados = []
        recusados = []
        recusados_pista_travada = []
        recusados_sobreposicao = []
        aparados = []
        realocados = []
        fps = float(seq.get("fps") or 24.0)

        for idx, upd in enumerate(updates):
            cid = upd.get("clip_id")
            alvo = by_id.get(str(cid)) if cid else None
            if cid and alvo is not None and not _eh_clipe_legenda(alvo):
                # GC, lower third, título comum ou vídeo: esta ferramenta não mexe neles.
                recusados.append(cid)
            elif cid and alvo is not None:
                pista_alvo = tracks_by_id.get(str(alvo.get("track")))
                if pista_alvo and pista_alvo.get("locked"):
                    recusados_pista_travada.append(cid)
                    continue
                c = alvo
                antes = copy.deepcopy(c)
                leg = dict(c.get("legenda") or {"v": 1, "modo": "classica", "tipo": "fala"})
                rev = dict(leg.get("revisao") or {"status": "pendente", "tag": "", "nota": ""})
                mudou_leg = False
                mudou_rev = False

                if upd.get("text") is not None:
                    novo_texto = str(upd["text"])
                    if novo_texto != str(c.get("text", "")):
                        c["text"] = novo_texto
                        leg["editada"] = True
                        mudou_leg = True
                if upd.get("falante_tag") is not None:
                    leg["falante_tag"] = str(upd["falante_tag"])
                    mudou_leg = True
                if upd.get("posicao") is not None:
                    leg["posicao"] = str(upd["posicao"])
                    leg["ancora"] = "topo" if leg["posicao"] == "topo" else "baixo"
                    novo_pos_y = -42 if leg["posicao"] == "topo" else 42
                    c["posY"] = novo_pos_y
                    if "y" in c:
                        c["y"] = novo_pos_y
                    if isinstance(c.get("effects"), list):
                        for ef in c["effects"]:
                            if isinstance(ef, dict) and ef.get("type") == "transform":
                                if "y" in ef:
                                    ef["y"] = novo_pos_y
                                if "posY" in ef:
                                    ef["posY"] = novo_pos_y
                    mudou_leg = True
                if upd.get("tipo") is not None:
                    leg["tipo"] = str(upd["tipo"])
                    mudou_leg = True
                if upd.get("revisao_status") is not None:
                    rev["status"] = str(upd["revisao_status"])
                    mudou_rev = True
                if upd.get("revisao_tag") is not None:
                    rev["tag"] = str(upd["revisao_tag"])
                    mudou_rev = True
                if upd.get("revisao_nota") is not None:
                    rev["nota"] = str(upd["revisao_nota"])
                    mudou_rev = True
                if upd.get("start_s") is not None or upd.get("duration_s") is not None:
                    novo_ini = max(0.0, float(upd["start_s"])) if upd.get("start_s") is not None \
                        else float(c.get("timeline_start") or 0.0)
                    nova_dur = max(0.1, float(upd["duration_s"])) if upd.get("duration_s") is not None \
                        else float(c.get("out") or 0.0) - float(c.get("in") or 0.0)
                    s_q = int(round(novo_ini * fps))
                    e_q = s_q + max(1, int(round(nova_dur * fps)))
                    karaoke = bool((c.get("legenda") or {}).get("palavras"))
                    faixa = _encaixar_na_pista(clips, c.get("track"), s_q, e_q, fps,
                                               pode_aparar_inicio=not karaoke, ignorar_id=c.get("id"))
                    if faixa is None:
                        # Tempo novo cairia em cima de outro clipe: não aplica o tempo (o resto do
                        # pedido, como texto e revisão, segue) e diz com quem colidiria.
                        conflito = [str(o.get("id")) for o in clips if isinstance(o, dict)
                                    and o.get("track") == c.get("track") and o.get("id") != c.get("id")
                                    and _intervalo_quadros(o, fps)[0] < e_q and s_q < _intervalo_quadros(o, fps)[1]]
                        recusados_sobreposicao.append({"clip_id": cid, "colidiria_com": conflito})
                    else:
                        if faixa != (s_q, e_q):
                            aparados.append(cid)
                        c["timeline_start"] = round(faixa[0] / fps, 6)
                        c["in"] = 0.0 if upd.get("duration_s") is not None else float(c.get("in") or 0.0)
                        c["out"] = round(float(c["in"]) + (faixa[1] - faixa[0]) / fps, 6)
                if mudou_rev:
                    leg["revisao"] = rev
                    mudou_leg = True
                if mudou_leg:
                    c["legenda"] = leg
                if c != antes:
                    atualizados += 1
            elif not cid and upd.get("text"):
                dur_s = max(0.5, float(upd.get("duration_s") or 2.0))
                s_q = int(round(max(0.0, float(upd.get("start_s") or 0.0)) * fps))
                e_q = s_q + max(1, int(round(dur_s * fps)))
                candidatas = _listar_pistas_candidatas_legenda(tracks, clips)
                pista_txt, faixa, k_escolhido = None, None, -1
                tentadas_abertas = 0
                puladas_travadas = 0
                for k, (nome_cand, pista) in enumerate(candidatas):
                    if pista is not None and pista.get("locked"):
                        puladas_travadas += 1
                        continue
                    tentadas_abertas += 1
                    if pista is None:
                        pista = _garantir_pista_texto(tracks, nome_cand)
                        tracks_by_id[str(pista["id"])] = pista
                        candidatas[k] = (nome_cand, pista)
                        faixa = (s_q, e_q)
                    else:
                        faixa = _encaixar_na_pista(clips, pista["id"], s_q, e_q, fps)
                    if faixa:
                        pista_txt = pista["id"]
                        k_escolhido = k
                        if k > 0:
                            realocados.append(pista.get("name"))
                        break
                if not faixa:
                    if tentadas_abertas == 0 and puladas_travadas > 0:
                        recusados_pista_travada.append(
                            {"novo_indice": idx, "motivo": "todas as pistas de legenda estão travadas"}
                        )
                    else:
                        recusados_sobreposicao.append({"novo_indice": idx, "colidiria_com": "Legendas 1–9 ocupadas"})
                    continue
                if faixa != (s_q, e_q):
                    aparados.append(f"novo_{idx}")
                tipo = str(upd.get("tipo") or "som")
                pos = str(upd.get("posicao") or "centro")
                if k_escolhido > 0 and tipo != "som":
                    choques_base: List[Dict[str, Any]] = []
                    for j in range(k_escolhido):
                        p_ant = candidatas[j][1]
                        if p_ant is None:
                            continue
                        col = [
                            o for o in clips
                            if _eh_clipe_legenda(o)
                            and str(o.get("track")) == str(p_ant.get("id"))
                            and _intervalo_quadros(o, fps)[0] < faixa[1]
                            and faixa[0] < _intervalo_quadros(o, fps)[1]
                        ]
                        if col:
                            choques_base = col
                            if j == 0:
                                break
                    if choques_base:
                        ocupante_no_topo = any(
                            (o.get("legenda") or {}).get("ancora") == "topo"
                            or (o.get("legenda") or {}).get("posicao") == "topo"
                            for o in choques_base
                        )
                        pos = "centro" if ocupante_no_topo else "topo"
                novo = {
                    "id": f"leg_mcp_{int(time.time() * 1000)}_{idx}",
                    "type": "text",
                    "textCategory": "subtitle",
                    "presetId": "subtitle_documentario",
                    "text": str(upd["text"]),
                    "subtext": "",
                    "track": pista_txt,
                    "timeline_start": round(faixa[0] / fps, 6),
                    "in": 0.0,
                    "out": round((faixa[1] - faixa[0]) / fps, 6),
                    "fontFamily": "Inter",
                    "fontSize": 44,
                    "fontWeight": "600",
                    "color": "#ffffff",
                    "backgroundColor": "transparent",
                    "strokeWidth": 3,
                    "strokeColor": "#000000",
                    # Mesma posição dos clipes do assistente (cuesParaClipes):
                    # -42 para topo (50% - 42% = 8%) e 42 para base (50% + 42% = 92%).
                    "posX": 0,
                    "posY": -42 if pos == "topo" else 42,
                    "scale": 1.0,
                    "rotation": 0,
                    "opacity": 1.0,
                    "alignment": "center",
                    "lineHeight": 1.2,
                    "legenda": {
                        "v": 1,
                        "modo": "classica",
                        "tipo": tipo,
                        "ancora": "topo" if pos == "topo" else "baixo",
                        "posicao": pos,
                        "falante_tag": str(upd.get("falante_tag") or ""),
                        "editada": True,
                        "revisao": {
                            "status": str(upd.get("revisao_status") or "pendente"),
                            "tag": str(upd.get("revisao_tag") or "CONFIRMAR"),
                            "nota": str(upd.get("revisao_nota") or ""),
                        },
                    },
                }
                clips.append(novo)
                criados += 1
            else:
                nao_encontrados.append(cid)

        if atualizados > 0 or criados > 0:
            seq["tracks"] = tracks
            seq["clips"] = clips
            # updated_at avança: a aba aberta no editor compara este carimbo com o do
            # rascunho local e percebe que o banco ficou mais novo (sequenceTabs).
            conn.execute(
                "UPDATE timeline SET sequence_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (json.dumps(seq, ensure_ascii=False), tl_id),
            )
            conn.commit()

    return json.dumps(
        {
            "ok": True,
            "timeline_id": tl_id,
            "atualizados": atualizados,
            "criados": criados,
            "nao_encontrados": nao_encontrados,
            "recusados_nao_legenda": recusados,
            "recusados_pista_travada": recusados_pista_travada,
            # Tempo pedido cairia em cima de outro clipe da mesma pista (nada foi sobreposto).
            "recusados_sobreposicao": recusados_sobreposicao,
            "aparados_para_nao_sobrepor": aparados,
            "criados_em_outra_pista": realocados,
        },
        ensure_ascii=False,
    )


def handle_export_sequence_subtitles(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    from src.config import CONFIG
    from src.export.subtitles_export import exportar_formato_legenda
    from src.export.video_render.comando import sanear_nome

    tl_id = int(args["timeline_id"])
    with get_db() as conn:
        tl, seq = _ler_sequence_json_timeline(conn, tl_id)
    if not tl or seq is None:
        return json.dumps({"ok": False, "error": f"Timeline {tl_id} não encontrada."}, ensure_ascii=False)

    titulo = str(tl.get("name") or f"timeline_{tl_id}")
    pasta = CONFIG.EXPORTS_DIR / "legendas"
    pasta.mkdir(parents=True, exist_ok=True)
    arquivos = []
    for fmt in args.get("formats") or ["srt", "srv3", "revisao_md"]:
        try:
            conteudo, sufixo, _ = exportar_formato_legenda(
                seq,
                fmt,
                titulo=titulo,
                somente_legendas=bool(args.get("somente_legendas", True)),
                incluir_cc=bool(args.get("cc", False)),
                por_palavra=bool(args.get("por_palavra", False)),
                fps_destino=int(args["fps_destino"]) if args.get("fps_destino") else None,
                idioma=str(args.get("idioma", "pt-BR")),
            )
        except ValueError as e:
            return json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False)
        out_path = pasta / f"{sanear_nome(titulo)}{sufixo}"
        out_path.write_text(conteudo, encoding="utf-8")
        arquivos.append({"format": fmt, "path": str(out_path), "bytes": len(conteudo.encode("utf-8"))})

    return json.dumps({"ok": True, "timeline_id": tl_id, "files": arquivos}, ensure_ascii=False)


# ── Vocabulário de nomes e revisão de transcrições (Bloco 4G) ──────────────


def _reindexar_falas_qdrant_seguro(conn: Any, video_ids: List[int]) -> None:
    from src.db.repositories.narrative import NarrativeRepository
    from src.search.semantic import SemanticSearch

    for vid in video_ids:
        try:
            row = conn.execute("SELECT project_id, video_type FROM video WHERE id = ?", (int(vid),)).fetchone()
            if not row:
                continue
            pid = int(row["project_id"])
            vtype = row["video_type"] or "interview"
            dialogos = NarrativeRepository.get_transcript_dialogues(conn, int(vid))
            SemanticSearch.get_instance().index_transcript_chunks(pid, int(vid), dialogos, vtype)
        except Exception:
            pass


def handle_revisar_nomes(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    """Relatório read-only de nomes suspeitos e correções por projeto ou vídeo."""
    from src.nlp import vocabulario

    video_id = args.get("video_id")
    incluir_aplicadas = bool(args.get("incluir_aplicadas", False))
    project_id = int(args.get("project_id") or ctx.project_id or 1)

    with get_db() as conn:
        if video_id is not None:
            row = conn.execute("SELECT id, project_id, filename FROM video WHERE id = ?", (int(video_id),)).fetchone()
            if not row:
                return json.dumps({"ok": False, "error": f"Vídeo {video_id} não encontrado."}, ensure_ascii=False)
            pid = int(args["project_id"]) if args.get("project_id") is not None else int(row["project_id"])
            alvos = [(int(row["id"]), row["filename"])]
        else:
            pid = project_id
            vrows = conn.execute(
                "SELECT DISTINCT v.id, v.filename FROM video v "
                "WHERE v.project_id = ? AND ("
                "  EXISTS (SELECT 1 FROM transcript t WHERE t.video_id = v.id) "
                "  OR EXISTS (SELECT 1 FROM transcript_correcao tc WHERE tc.video_id = v.id)"
                ") ORDER BY v.id",
                (pid,),
            ).fetchall()
            alvos = [(int(r["id"]), r["filename"]) for r in vrows]

        videos_relatorio: List[Dict[str, Any]] = []
        total_sugeridas = 0
        total_aplicadas = 0
        total_desfeitas = 0
        for vid, fname in alvos:
            info = vocabulario.detectar_nomes_suspeitos_video(conn, pid, vid)
            sugeridas = info["sugeridas"]
            aplicadas = info["aplicadas"]
            desfeitas = info["desfeitas"]
            total_sugeridas += len(sugeridas)
            total_aplicadas += len(aplicadas)
            total_desfeitas += len(desfeitas)
            if sugeridas or (incluir_aplicadas and aplicadas) or video_id is not None:
                bloco: Dict[str, Any] = {
                    "video_id": vid,
                    "filename": fname,
                    "sugeridas": sugeridas,
                    "total_sugeridas": len(sugeridas),
                    "total_aplicadas": len(aplicadas),
                }
                if incluir_aplicadas:
                    bloco["aplicadas"] = aplicadas
                videos_relatorio.append(bloco)

        sugestoes_dic = [
            {"antes": a, "depois": b, "ocorrencias": n}
            for (a, b), n in vocabulario.sugestoes(conn, pid).items()
        ]

    return json.dumps(
        {
            "ok": True,
            "project_id": pid,
            "video_id": int(video_id) if video_id is not None else None,
            "total_sugeridas": total_sugeridas,
            "total_aplicadas": total_aplicadas,
            "total_desfeitas": total_desfeitas,
            "videos": videos_relatorio,
            "sugestoes_dicionario": sugestoes_dic,
        },
        ensure_ascii=False,
    )


def handle_aplicar_correcao_nome(args: Dict[str, Any], ctx: ToolExecutionContext) -> str:
    """Executa decisão editorial (`decidir_nome_suspeito`) ou reversão (`desfazer_correcao`)."""
    from src.nlp import vocabulario

    acao = str(args["acao"])
    with get_db() as conn:
        if acao == "desfazer":
            cid = args.get("correcao_id")
            if cid is None:
                return json.dumps(
                    {"ok": False, "error": "correcao_id é obrigatório para acao='desfazer'."},
                    ensure_ascii=False,
                )
            try:
                res = vocabulario.desfazer_correcao(conn, int(cid))
            except ValueError as exc:
                return json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False)
            conn.commit()
            _reindexar_falas_qdrant_seguro(conn, [res["video_id"]])
            return json.dumps({"ok": True, "acao": "desfazer", **res}, ensure_ascii=False)

        missing = [k for k in ("video_id", "start_time", "end_time", "antes", "depois") if args.get(k) is None]
        if missing:
            return json.dumps(
                {"ok": False, "error": f"Campos obrigatórios ausentes para acao='{acao}': {', '.join(missing)}."},
                ensure_ascii=False,
            )

        vid = int(args["video_id"])
        row = conn.execute("SELECT project_id FROM video WHERE id = ?", (vid,)).fetchone()
        if not row:
            return json.dumps({"ok": False, "error": f"Vídeo {vid} não encontrado."}, ensure_ascii=False)
        pid = int(args["project_id"]) if args.get("project_id") is not None else int(row["project_id"])

        try:
            res = vocabulario.decidir_nome_suspeito(
                conn,
                project_id=pid,
                video_id=vid,
                start_time=float(args["start_time"]),
                end_time=float(args["end_time"]),
                antes=str(args["antes"]),
                depois=str(args["depois"]),
                acao=acao,
                correcao_id=int(args["correcao_id"]) if args.get("correcao_id") is not None else None,
            )
        except ValueError as exc:
            return json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False)
        conn.commit()
        if res.get("video_ids_afetados"):
            _reindexar_falas_qdrant_seguro(conn, res["video_ids_afetados"])
        return json.dumps({"ok": True, **res}, ensure_ascii=False)
