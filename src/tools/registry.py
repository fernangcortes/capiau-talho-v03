"""Registro Único de Ferramentas Pydantic compartilhado por UI, Chat, REST e MCP."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Dict, FrozenSet, List, Optional, Tuple, Type

from pydantic import BaseModel

from src.tools import handlers, schemas


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    args_model: Type[BaseModel]
    handler: Callable[[Dict[str, Any], handlers.ToolExecutionContext], str]
    scopes: FrozenSet[str]
    profiles: FrozenSet[str]
    read_only: bool = True
    requires_confirmation: bool = False

    def input_schema(self) -> Dict[str, Any]:
        return schemas.pydantic_to_clean_json_schema(self.args_model)

    def to_openai_tool(self) -> Dict[str, Any]:
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.input_schema(),
            },
        }

    def to_mcp_tool(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "description": self.description,
            "inputSchema": self.input_schema(),
            "annotations": {
                "readOnlyHint": self.read_only,
                "destructiveHint": (self.name == "delete_clip"),
                "idempotentHint": self.read_only,
                "requiresConfirmationHint": self.requires_confirmation,
            },
        }


class ToolRegistry:
    """Catálogo único e ordenado de todas as ferramentas tipadas do CapIAu-Talho."""

    def __init__(self, specs: List[ToolSpec]):
        self._specs: List[ToolSpec] = list(specs)
        self._by_name: Dict[str, ToolSpec] = {spec.name: spec for spec in self._specs}

    def get(self, name: str) -> Optional[ToolSpec]:
        return self._by_name.get(name)

    def list_specs(
        self,
        *,
        scope: Optional[str] = None,
        profile: Optional[str] = None,
    ) -> List[ToolSpec]:
        out: List[ToolSpec] = []
        for spec in self._specs:
            if scope and scope not in spec.scopes:
                continue
            if profile and profile not in spec.profiles:
                continue
            out.append(spec)
        return out

    def to_openai_tools(self, *, scope: str = "chat") -> List[Dict[str, Any]]:
        return [spec.to_openai_tool() for spec in self.list_specs(scope=scope)]

    def to_mcp_tools(self, *, profile: str = "full") -> List[Dict[str, Any]]:
        prof = profile if profile in ("lite", "full") else "full"
        return [spec.to_mcp_tool() for spec in self.list_specs(scope="mcp", profile=prof)]

    def validate_and_execute(
        self,
        name: str,
        raw_args: Optional[Dict[str, Any]],
        ctx: Optional[handlers.ToolExecutionContext] = None,
    ) -> Tuple[bool, str]:
        spec = self.get(name)
        if not spec:
            return False, f"Erro: Ferramenta {name} desconhecida."

        args_dict = raw_args if isinstance(raw_args, dict) else {}
        validated = spec.args_model.model_validate(args_dict)
        clean_args = validated.model_dump(exclude_none=True)
        context = ctx or handlers.ToolExecutionContext()
        result = spec.handler(clean_args, context)
        return True, result


_CHAT_AND_MCP = frozenset(("chat", "mcp", "rest"))
_MCP_ONLY = frozenset(("mcp", "rest"))
_FULL_ONLY = frozenset(("full",))
_LITE_AND_FULL = frozenset(("lite", "full"))

TOOL_REGISTRY = ToolRegistry(
    [
        # ── 16 Tools Canônicas (ordem preservada para ChatAgentService.TOOLS) ──
        ToolSpec(
            name="get_timeline_state",
            description="Retorna o estado atual da timeline (pistas, clipes e lacunas de fala).",
            args_model=schemas.GetTimelineStateArgs,
            handler=handlers.handle_get_timeline_state,
            scopes=_CHAT_AND_MCP,
            profiles=_LITE_AND_FULL,
            read_only=True,
        ),
        ToolSpec(
            name="search_media",
            description="Busca mídias (entrevistas, b-rolls, fotos) no acervo através do motor RAG do projeto.",
            args_model=schemas.SearchMediaArgs,
            handler=handlers.handle_search_media,
            scopes=_CHAT_AND_MCP,
            profiles=_LITE_AND_FULL,
            read_only=True,
        ),
        ToolSpec(
            name="get_transcript",
            description="Retorna o diálogo exato transcrito de um vídeo específico (com timestamps).",
            args_model=schemas.GetTranscriptArgs,
            handler=handlers.handle_get_transcript,
            scopes=_CHAT_AND_MCP,
            profiles=_LITE_AND_FULL,
            read_only=True,
        ),
        ToolSpec(
            name="analyze_coverage",
            description="Retorna as falas da timeline que estão sem cobertura visual (jump cuts ou sem b-roll por cima).",
            args_model=schemas.AnalyzeCoverageArgs,
            handler=handlers.handle_analyze_coverage,
            scopes=_CHAT_AND_MCP,
            profiles=_LITE_AND_FULL,
            read_only=True,
        ),
        ToolSpec(
            name="insert_clip",
            description="Insere um clipe de vídeo na timeline (cria par áudio-vídeo automaticamente se houver trilha parceira).",
            args_model=schemas.InsertClipArgs,
            handler=handlers.handle_insert_clip,
            scopes=_CHAT_AND_MCP,
            profiles=_FULL_ONLY,
            read_only=False,
            requires_confirmation=True,
        ),
        ToolSpec(
            name="move_clip",
            description="Move um clipe de trilha e de início absoluto de tempo.",
            args_model=schemas.MoveClipArgs,
            handler=handlers.handle_move_clip,
            scopes=_CHAT_AND_MCP,
            profiles=_FULL_ONLY,
            read_only=False,
            requires_confirmation=True,
        ),
        ToolSpec(
            name="delete_clip",
            description="Deleta um clipe e seu parceiro A/V se vinculado.",
            args_model=schemas.DeleteClipArgs,
            handler=handlers.handle_delete_clip,
            scopes=_CHAT_AND_MCP,
            profiles=_FULL_ONLY,
            read_only=False,
            requires_confirmation=True,
        ),
        ToolSpec(
            name="trim_clip",
            description="Modifica os limites de corte (trim) da borda esquerda (in) ou direita (out) de um clipe.",
            args_model=schemas.TrimClipArgs,
            handler=handlers.handle_trim_clip,
            scopes=_CHAT_AND_MCP,
            profiles=_FULL_ONLY,
            read_only=False,
            requires_confirmation=True,
        ),
        ToolSpec(
            name="split_clip",
            description="Divide (splicing) um clipe em dois no timestamp da timeline indicado.",
            args_model=schemas.SplitClipArgs,
            handler=handlers.handle_split_clip,
            scopes=_CHAT_AND_MCP,
            profiles=_FULL_ONLY,
            read_only=False,
            requires_confirmation=True,
        ),
        ToolSpec(
            name="set_av_offset",
            description="Ajusta o delay/offset de áudio de um par vinculado para criar J-cuts ou L-cuts.",
            args_model=schemas.SetAvOffsetArgs,
            handler=handlers.handle_set_av_offset,
            scopes=_CHAT_AND_MCP,
            profiles=_FULL_ONLY,
            read_only=False,
            requires_confirmation=True,
        ),
        ToolSpec(
            name="add_effect",
            description="Aplica efeitos compatíveis com MLT XML no clipe selecionado.",
            args_model=schemas.AddEffectArgs,
            handler=handlers.handle_add_effect,
            scopes=_CHAT_AND_MCP,
            profiles=_FULL_ONLY,
            read_only=False,
            requires_confirmation=True,
        ),
        ToolSpec(
            name="propose_bulk_edit",
            description=(
                "Envia um lote de edições estruturadas como sugestões 'preview' para a ghost track da timeline. "
                "REGRAS OBRIGATÓRIAS: INSERT exige video_id + in_s + out_s + timeline_start; "
                "REPLACE exige target_clip_id + video_id + in_s + out_s; "
                "DELETE exige target_clip_id. Operações incompletas são rejeitadas."
            ),
            args_model=schemas.ProposeBulkEditArgs,
            handler=handlers.handle_propose_bulk_edit,
            scopes=_CHAT_AND_MCP,
            profiles=_LITE_AND_FULL,
            read_only=False,
            requires_confirmation=True,
        ),
        ToolSpec(
            name="propose_rough_cut",
            description=(
                "Orquestra uma montagem assistida de primeiro corte (Rough Cut / Assembly) "
                "a partir de intenção expressa em linguagem natural, criando uma sequência ordenada "
                "de cortes com justificativas dramáticas e marcadores editoriais estruturados."
            ),
            args_model=schemas.ProposeRoughCutArgs,
            handler=handlers.handle_propose_rough_cut,
            scopes=_CHAT_AND_MCP,
            profiles=_FULL_ONLY,
            read_only=False,
            requires_confirmation=True,
        ),
        ToolSpec(
            name="analisar_audio",
            description=(
                "Mede o audio REAL do trecho do clipe com ffmpeg (com cache na tabela "
                "audio_render) e devolve o diagnostico: loudness medio (LUFS), pico real "
                "(dBTP), clipping, piso de ruido, dinamica (LRA), correlacao entre canais, "
                "selos de severidade, preset sugerido e onde estourou. Somente medicao: "
                "nao altera nada no projeto."
            ),
            args_model=schemas.AnalisarAudioArgs,
            handler=handlers.handle_analisar_audio,
            scopes=_CHAT_AND_MCP,
            profiles=_LITE_AND_FULL,
            read_only=True,
        ),
        ToolSpec(
            name="sugerir_tratamento_audio",
            description=(
                "A partir da medicao do trecho, explica em portugues simples o que o material "
                "tem de problema, qual preset resolve, quanto tempo custa (ffmpeg roda a 31-44x "
                "o tempo do trecho; denoise por IA a ~0,7x) e o que o tratamento NAO resolve. "
                "NAO aplica nada. Use antes de aplicar_tratamento_audio."
            ),
            args_model=schemas.SugerirTratamentoAudioArgs,
            handler=handlers.handle_sugerir_tratamento_audio,
            scopes=_CHAT_AND_MCP,
            profiles=_FULL_ONLY,
            read_only=True,
        ),
        ToolSpec(
            name="aplicar_tratamento_audio",
            description=(
                "Dispara o tratamento de audio do trecho do clipe e gera um WAV tratado em "
                "data/audio_tratado (o original NUNCA e tocado; nada muda na timeline). REGRAS "
                "INEGOCIAVEIS: 1) previa de 15 s e o PADRAO e roda sincrona/barata; render "
                "completo so com confirmacao_usuario=true depois de pedido explicito do usuario. "
                "2) O motor de nuvem Auphonic NAO pode ser escolhido pelo agente (gasta a cota "
                "gratuita de 2 h/mes do dono): recomende e deixe o USUARIO acionar no painel. "
                "3) Nenhum preset corta silencio ou hesitacao."
            ),
            args_model=schemas.AplicarTratamentoAudioArgs,
            handler=handlers.handle_aplicar_tratamento_audio,
            scopes=_CHAT_AND_MCP,
            profiles=_FULL_ONLY,
            read_only=False,
            requires_confirmation=True,
        ),
        ToolSpec(
            name="ajustar_audio_ao_vivo",
            description=(
                "Grava no clipe os efeitos AO VIVO e REVERSIVEIS do contrato E1: audio_eq "
                "(corte de graves/HPF e bandas de grave, medio e agudo) e audio_dynamics "
                "(gate, compressor, limiar e ganho/makeup). Nao gera arquivo e nao renderiza "
                "nada; o player aplica na hora e o usuario pode reverter no painel ou pedindo "
                "'reverter'. Nunca liga corte automatico de silencio ou hesitacao."
            ),
            args_model=schemas.AjustarAudioAoVivoArgs,
            handler=handlers.handle_ajustar_audio_ao_vivo,
            scopes=_CHAT_AND_MCP,
            profiles=_FULL_ONLY,
            read_only=False,
            requires_confirmation=True,
        ),
        # ── 6 Tools Exclusivas MCP / REST (Fase 1 read-only + OTIO) ──
        ToolSpec(
            name="get_project_overview",
            description="Resumo quantitativo do projeto (vídeos, fotos, cenas, temas, pessoas, timelines e saúde SQLite/Qdrant).",
            args_model=schemas.GetProjectOverviewArgs,
            handler=handlers.handle_get_project_overview,
            scopes=_MCP_ONLY,
            profiles=_LITE_AND_FULL,
            read_only=True,
        ),
        ToolSpec(
            name="search_visual",
            description="Busca visual pura por CLIP local (texto em português -> frames/fotos) com filtros de faceta opcionais.",
            args_model=schemas.SearchVisualArgs,
            handler=handlers.handle_search_visual,
            scopes=_MCP_ONLY,
            profiles=_LITE_AND_FULL,
            read_only=True,
        ),
        ToolSpec(
            name="get_video_segments",
            description="Lista segmentos (shots e beats) decupados de um vídeo no SQLite com escala de plano e movimento de câmera.",
            args_model=schemas.GetVideoSegmentsArgs,
            handler=handlers.handle_get_video_segments,
            scopes=_MCP_ONLY,
            profiles=_LITE_AND_FULL,
            read_only=True,
        ),
        ToolSpec(
            name="list_timelines",
            description="Lista todas as timelines salvas do projeto com contagem de clipes e datas.",
            args_model=schemas.ListTimelinesArgs,
            handler=handlers.handle_list_timelines,
            scopes=_MCP_ONLY,
            profiles=_LITE_AND_FULL,
            read_only=True,
        ),
        ToolSpec(
            name="get_timeline_by_id",
            description="Lê os dados completos desserializados (tracks, clips, transitions, markers) de uma timeline salva.",
            args_model=schemas.GetTimelineByIdArgs,
            handler=handlers.handle_get_timeline_by_id,
            scopes=_MCP_ONLY,
            profiles=_FULL_ONLY,
            read_only=True,
        ),
        ToolSpec(
            name="export_timeline_otio",
            description="Exporta uma timeline salva para formato .otio, .xml ou .edl dentro de data/exports/.",
            args_model=schemas.ExportTimelineOtioArgs,
            handler=handlers.handle_export_timeline_otio,
            scopes=_MCP_ONLY,
            profiles=_FULL_ONLY,
            read_only=False,
        ),
        # ── 6 Tools MCP de Edição NLE Ao Vivo (Barramento SSE/ACK) ──
        ToolSpec(
            name="nle_live_edit_cut",
            description="Opera cortes ao vivo na UI ativa do editor (seed, insert, split, trim, move, delete, ripple_delete, set_av_offset/J-cut, color_label, save_timeline).",
            args_model=schemas.NleLiveEditCutArgs,
            handler=handlers.handle_nle_live_edit_cut,
            scopes=_MCP_ONLY,
            profiles=_FULL_ONLY,
            read_only=False,
        ),
        ToolSpec(
            name="nle_live_set_clip_effects",
            description="Aplica ao vivo Transform/PiP/Blend, Color Grading, Crop, Fades Bézier e EQ/Dinâmica de Áudio no clipe com atualização imediata do Player e Inspetor.",
            args_model=schemas.NleLiveSetClipEffectsArgs,
            handler=handlers.handle_nle_live_set_clip_effects,
            scopes=_MCP_ONLY,
            profiles=_FULL_ONLY,
            read_only=False,
        ),
        ToolSpec(
            name="nle_live_manage_transition",
            description="Adiciona, ajusta duração ou remove transições de vídeo ao vivo (video_cross_dissolve, video_dip_black, video_dip_white).",
            args_model=schemas.NleLiveManageTransitionArgs,
            handler=handlers.handle_nle_live_manage_transition,
            scopes=_MCP_ONLY,
            profiles=_FULL_ONLY,
            read_only=False,
        ),
        ToolSpec(
            name="nle_live_insert_title",
            description="Insere títulos e Lower Thirds animados com keyframes na pista de texto (T1) ao vivo via TEXT_AI_ENGINE.",
            args_model=schemas.NleLiveInsertTitleArgs,
            handler=handlers.handle_nle_live_insert_title,
            scopes=_MCP_ONLY,
            profiles=_FULL_ONLY,
            read_only=False,
        ),
        ToolSpec(
            name="nle_live_insert_generator",
            description="Insere Camada de Ajuste cumulativa (Adjustment Layer) ou Color Matte ao vivo em pistas superiores (V2/V3).",
            args_model=schemas.NleLiveInsertGeneratorArgs,
            handler=handlers.handle_nle_live_insert_generator,
            scopes=_MCP_ONLY,
            profiles=_FULL_ONLY,
            read_only=False,
        ),
        ToolSpec(
            name="nle_live_transport_and_view",
            description="Controla playhead (seek/scrub_range animado), playback real (play_for/pause), marcadores, ghost track, clones fantasmas de sequência e Undo/Redo ao vivo.",
            args_model=schemas.NleLiveTransportAndViewArgs,
            handler=handlers.handle_nle_live_transport_and_view,
            scopes=_MCP_ONLY,
            profiles=_FULL_ONLY,
            read_only=False,
        ),
        # ── Ponte MCP de Legendas (Estágio 4B / skill legendas-youtube) ──────
        ToolSpec(
            name="get_sequence_subtitles",
            description="Lista legendas da timeline salva com tempos, texto, posição, tag de falante e status de revisão.",
            args_model=schemas.GetSequenceSubtitlesArgs,
            handler=handlers.handle_get_sequence_subtitles,
            scopes=_MCP_ONLY,
            profiles=_LITE_AND_FULL,
            read_only=True,
        ),
        ToolSpec(
            name="update_sequence_subtitles",
            description="Atualiza em lote texto, revisão, posição ou falante de legendas na timeline salva, ou cria eventos de som CC/LSE.",
            args_model=schemas.UpdateSequenceSubtitlesArgs,
            handler=handlers.handle_update_sequence_subtitles,
            scopes=_MCP_ONLY,
            profiles=_FULL_ONLY,
            read_only=False,
        ),
        ToolSpec(
            name="export_sequence_subtitles",
            description="Exporta legendas da timeline salva (srt, vtt, ass, srv3, dcp_srt, smpte_xml, interop_xml, revisao_md).",
            args_model=schemas.ExportSequenceSubtitlesArgs,
            handler=handlers.handle_export_sequence_subtitles,
            scopes=_MCP_ONLY,
            profiles=_FULL_ONLY,
            read_only=True,
        ),
        # ── Vocabulário de Nomes & Revisão de Transcrições (Bloco 4G) ───────
        ToolSpec(
            name="revisar_nomes",
            description="Lista nomes suspeitos sugeridos, contagem e correções aplicadas em transcrições de um projeto ou vídeo (somente leitura).",
            args_model=schemas.RevisarNomesArgs,
            handler=handlers.handle_revisar_nomes,
            scopes=_MCP_ONLY,
            profiles=_LITE_AND_FULL,
            read_only=True,
        ),
        ToolSpec(
            name="aplicar_correcao_nome",
            description="Aplica decisão sobre nome suspeito na transcrição (trocar_aqui, trocar_todas, manter, nao_e_nome) ou desfaz uma correção aplicada.",
            args_model=schemas.AplicarCorrecaoNomeArgs,
            handler=handlers.handle_aplicar_correcao_nome,
            scopes=_MCP_ONLY,
            profiles=_FULL_ONLY,
            read_only=False,
            requires_confirmation=True,
        ),
    ]
)
