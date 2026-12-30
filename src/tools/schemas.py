"""Schemas Pydantic v2 únicos para todas as ferramentas backend (UI, Chat, REST e MCP)."""
from __future__ import annotations

import copy
from typing import Any, Dict, List, Literal, Optional, Type

from pydantic import BaseModel, ConfigDict, Field

from src.media import audio_chain


def _inline_refs(node: Any, defs: Dict[str, Any]) -> Any:
    """Resolve referências `$ref` contra `$defs` recursivamente."""
    if isinstance(node, list):
        return [_inline_refs(item, defs) for item in node]
    if not isinstance(node, dict):
        return node

    if "$ref" in node:
        ref = node["$ref"]
        if isinstance(ref, str) and ref.startswith("#/$defs/"):
            def_name = ref[len("#/$defs/") :]
            target = copy.deepcopy(defs.get(def_name, {}))
            merged = _inline_refs(target, defs)
            for key, val in node.items():
                if key != "$ref":
                    merged[key] = _inline_refs(val, defs)
            return merged

    return {k: _inline_refs(v, defs) for k, v in node.items() if k != "$defs"}


def _simplify_nullable_anyof(node: Any) -> Any:
    """Achata `anyOf: [T, {"type": "null"}]` para um JSON Schema enxuto compatível com OpenAI/MCP."""
    if isinstance(node, list):
        return [_simplify_nullable_anyof(item) for item in node]
    if not isinstance(node, dict):
        return node

    out: Dict[str, Any] = {}
    for k, v in node.items():
        out[k] = _simplify_nullable_anyof(v)

    any_of = out.get("anyOf")
    if isinstance(any_of, list):
        non_null = [
            branch
            for branch in any_of
            if not (isinstance(branch, dict) and branch == {"type": "null"})
        ]
        if len(non_null) == 1 and isinstance(non_null[0], dict):
            replacement = copy.deepcopy(non_null[0])
            for key, val in out.items():
                if key not in ("anyOf", "default"):
                    replacement.setdefault(key, val)
            if "default" in out and out["default"] is not None:
                replacement["default"] = out["default"]
            out = replacement
        elif len(non_null) < len(any_of):
            out["anyOf"] = non_null

    if out.get("type") == "object" and "properties" in out:
        out.setdefault("additionalProperties", False)
    elif out.get("type") == "object" and "additionalProperties" not in out and "properties" not in out:
        # Campos livres como `params: Dict[str, Any]` não devem bloquear chaves internas
        pass

    return out


def pydantic_to_clean_json_schema(model_cls: Type[BaseModel]) -> Dict[str, Any]:
    """Converte um modelo Pydantic v2 em JSON Schema plano, limpo e estrito para OpenAI/MCP."""
    raw = model_cls.model_json_schema()
    defs = raw.pop("$defs", {}) if isinstance(raw, dict) else {}
    resolved = _inline_refs(raw, defs)
    cleaned = _simplify_nullable_anyof(resolved)
    if isinstance(cleaned, dict):
        cleaned.pop("title", None)
        cleaned.setdefault("type", "object")
        cleaned.setdefault("properties", {})
        cleaned["additionalProperties"] = False
    return cleaned


class _StrictToolArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ── 16 Tools canônicas compartilhadas (Chat interno + MCP + REST) ───────────


class GetTimelineStateArgs(_StrictToolArgs):
    """Estado atual da timeline; janela opcional por tempo e por quantidade de clipes."""

    start_s: Optional[float] = Field(
        None, ge=0, description="Opcional: só clipes que terminam depois deste tempo da timeline (s)."
    )
    end_s: Optional[float] = Field(
        None, ge=0, description="Opcional: só clipes que começam antes deste tempo da timeline (s)."
    )
    offset: int = Field(0, ge=0, description="Pula os N primeiros clipes da janela (ordem de início).")
    limit: Optional[int] = Field(
        None, ge=1, le=500,
        description="Máximo de clipes descritos (MCP: padrão 50). A resposta diz se há mais e o próximo offset.",
    )


class SearchMediaArgs(_StrictToolArgs):
    query: str = Field(..., min_length=1, description="Termo de busca cinematográfica ou falado.")
    media_type: Optional[Literal["interview", "broll", "photo", "doc"]] = Field(
        None, description="Filtro de mídia opcional."
    )
    limit: int = Field(8, ge=1, le=30, description="Máximo de resultados (padrão 8).")


class GetTranscriptArgs(_StrictToolArgs):
    video_id: int = Field(..., description="ID numérico do vídeo.")
    start_time: Optional[float] = Field(
        None, ge=0, description="Tempo inicial opcional em segundos (vale sozinho ou com end_time)."
    )
    end_time: Optional[float] = Field(
        None, ge=0, description="Tempo final opcional em segundos (vale sozinho ou com start_time)."
    )
    offset: int = Field(0, ge=0, description="Pula as N primeiras palavras do intervalo.")
    limit: int = Field(
        1500, ge=1, le=4000,
        description="Máximo de palavras devolvidas (padrão 1500, ~8 min de fala). "
        "Quando há mais, a resposta indica o próximo start_time/offset.",
    )


class AnalyzeCoverageArgs(_StrictToolArgs):
    """Sem parâmetros: analisa lacunas de cobertura na timeline."""


class ClipAlternativeItem(_StrictToolArgs):
    video_id: int
    in_s: float
    out_s: float
    ideal_duration_s: float
    reason: str


class InsertClipArgs(_StrictToolArgs):
    track: str = Field(..., description="Pista de destino (ex: V1, V2).")
    video_id: int = Field(..., description="ID do vídeo a inserir.")
    in_s: float = Field(0.0, ge=0.0, description="Ponto de entrada no vídeo original (segundos).")
    out_s: Optional[float] = Field(
        None, ge=0.0, description="Ponto de saída no vídeo original (segundos)."
    )
    timeline_start: Optional[float] = Field(
        None, ge=0.0, description="Início absoluto na timeline em segundos (opcional para pistas magnéticas)."
    )
    mode: Literal["insert", "overwrite"] = Field(
        "insert", description="Modo ripple (insert) ou sobreposição (overwrite). Padrão 'insert'."
    )
    alternatives: Optional[List[ClipAlternativeItem]] = Field(
        None, description="Lista de opções alternativas de mídias de fallback sugeridas."
    )


class MoveClipArgs(_StrictToolArgs):
    clip_id: str = Field(..., description="ID estável do clipe (ex: cut_...).")
    to_track: str = Field(..., description="ID da trilha de destino (V1, V2, A1, A2).")
    to_s: float = Field(..., ge=0.0, description="Nova posição em segundos na timeline.")


class DeleteClipArgs(_StrictToolArgs):
    clip_id: str = Field(..., description="ID do clipe a remover.")
    delete_partner: bool = Field(
        True, description="Se verdadeiro, remove também o áudio/vídeo linkado. Padrão True."
    )


class TrimClipArgs(_StrictToolArgs):
    clip_id: str = Field(..., description="ID do clipe.")
    edge: Literal["left", "right"] = Field(..., description="Borda a ajustar.")
    delta_s: float = Field(..., description="Delta em segundos (positivo estica, negativo encolhe).")


class SplitClipArgs(_StrictToolArgs):
    clip_id: str = Field(..., description="ID do clipe.")
    at_s: float = Field(..., ge=0.0, description="Tempo absoluto na timeline onde fazer o corte.")


class SetAvOffsetArgs(_StrictToolArgs):
    clip_id: str = Field(..., description="ID do clipe.")
    audio_lead_s: float = Field(
        ...,
        description="Delta em segundos. Positivo = J-cut (áudio antes); Negativo = L-cut (áudio depois).",
    )


class AddEffectArgs(_StrictToolArgs):
    clip_id: str = Field(..., description="ID do clipe.")
    effect_name: Literal[
        "fade_in_video",
        "fade_out_video",
        "fade_in_audio",
        "fade_out_audio",
        "volume",
        "speed",
    ] = Field(..., description="Nome do efeito suportado.")
    params: Dict[str, Any] = Field(
        ..., description="Parâmetros do efeito (ex: duration, level, speed_ratio)."
    )


class BulkEditOperationItem(_StrictToolArgs):
    action: Literal["INSERT", "DELETE", "REPLACE"]
    track: str = Field(..., description="Pista de destino (ex: V2 para b-roll).")
    video_id: Optional[int] = Field(
        None, description="ID do vídeo fonte (obrigatório em INSERT/REPLACE; use IDs retornados por search_media)."
    )
    in_s: Optional[float] = Field(
        None, description="Ponto de entrada no vídeo fonte, em segundos (obrigatório em INSERT/REPLACE)."
    )
    out_s: Optional[float] = Field(
        None, description="Ponto de saída no vídeo fonte, em segundos (obrigatório em INSERT/REPLACE)."
    )
    timeline_start: Optional[float] = Field(
        None,
        description="Posição ABSOLUTA na timeline em segundos onde a sugestão entra (obrigatório em INSERT).",
    )
    target_clip_id: Optional[str] = Field(
        None, description="ID exato do clipe alvo vindo de get_timeline_state (obrigatório em DELETE/REPLACE)."
    )
    rationale: Optional[str] = Field(None, description="Justificativa específica da operação.")


class ProposeBulkEditArgs(_StrictToolArgs):
    operations: List[BulkEditOperationItem] = Field(
        ..., description="Array contendo operações de edição em massa a propor."
    )
    rationale: str = Field(
        ..., description="Explicação narratológica de por que essas edições fazem sentido."
    )


class RoughCutSequenceItem(_StrictToolArgs):
    video_id: int = Field(..., description="ID do vídeo fonte")
    in_s: float = Field(..., description="Ponto de entrada (segundos)")
    out_s: float = Field(..., description="Ponto de saída (segundos)")
    timeline_start: Optional[float] = Field(None, description="Posição na timeline (segundos)")
    track: Literal["V1", "V2"] = Field(
        ..., description="Pista (V1 para entrevista/falas, V2 para cobertura b-roll)"
    )
    rationale: Optional[str] = Field(None, description="Justificativa dramática do corte")


class RoughCutMarkerItem(_StrictToolArgs):
    timeline_start: Optional[float] = Field(None, description="Tempo em segundos na timeline")
    label: str = Field(..., description="Rótulo do beat narrativo")
    color: Optional[str] = Field(None, description="Cor hexadecimal (ex: #8b5cf6, #06b6d4)")
    comment: str = Field(..., description="Justificativa dramática detalhada do beat")


class ProposeRoughCutArgs(_StrictToolArgs):
    editorial_theme: str = Field(..., description="Tema narrativo ou intenção dramática da montagem.")
    sequence: List[RoughCutSequenceItem] = Field(..., description="Sequência ordenada de cortes propostos.")
    markers: List[RoughCutMarkerItem] = Field(
        default_factory=list,
        description="Marcadores editoriais de timeline estruturados com justificativas dramáticas.",
    )


class AnalisarAudioArgs(_StrictToolArgs):
    clip_id: str = Field(..., description="ID do clipe na timeline (ex: cut_...).")


class SugerirTratamentoAudioArgs(_StrictToolArgs):
    clip_id: str = Field(..., description="ID do clipe na timeline (ex: cut_...).")


def _preset_schema_extra(schema: Dict[str, Any]) -> None:
    schema["enum"] = sorted(audio_chain.PRESETS_CADEIA)


class AplicarTratamentoAudioArgs(_StrictToolArgs):
    clip_id: str = Field(..., description="ID do clipe na timeline (ex: cut_...).")
    preset: str = Field(
        ...,
        json_schema_extra=_preset_schema_extra,
        description=(
            "Preset local de tratamento (fonte da verdade: PRESETS_CADEIA em "
            "src/media/audio_chain.py). 'auphonic' NAO e opcao aqui: recusa automatica."
        ),
    )
    previa: bool = Field(
        True,
        description="DEFAULT true: renderiza so 15 s a partir do inicio do clipe para o usuario ouvir o A/B.",
    )
    confirmacao_usuario: bool = Field(
        False,
        description=(
            "Deve vir true junto de previa=false SOMENTE depois que o usuario pedir "
            "explicitamente o render completo na conversa."
        ),
    )


class AjustarAudioAoVivoArgs(_StrictToolArgs):
    clip_id: str = Field(..., description="ID do clipe na timeline (ex: cut_...).")
    hpf: Optional[int] = Field(
        None, ge=0, le=300, description="Corte de graves em Hz (HPF); tira o rumble. 0 = desligado."
    )
    low: Optional[float] = Field(None, ge=-12, le=12, description="Ganho dos graves em dB (-12 a +12).")
    mid: Optional[float] = Field(None, ge=-12, le=12, description="Ganho dos medios em dB (-12 a +12).")
    high: Optional[float] = Field(None, ge=-12, le=12, description="Ganho dos agudos em dB (-12 a +12).")
    gate_db: Optional[int] = Field(
        None, ge=-90, le=-20, description="Gate em dBFS: abaixo deste nivel o som muda. -90 = desligado."
    )
    comp_ratio: Optional[float] = Field(
        None, ge=1, le=20, description="Razao do compressor (ex: 2 = 2:1, suave)."
    )
    comp_thresh_db: Optional[int] = Field(
        None, ge=-60, le=0, description="Limiar do compressor em dBFS."
    )
    makeup_db: Optional[float] = Field(
        None, ge=-12, le=12, description="Ganho de compensacao (makeup) apos comprimir, em dB."
    )
    reverter: Optional[Literal["eq", "dinamica", "todos"]] = Field(
        None, description="Remove os efeitos gravados: 'eq', 'dinamica' ou 'todos'."
    )


# ── 6 Tools exclusivas de MCP / REST (Fase 1 read-only + OTIO) ──────────────


_PROJECT_ID_DESC = (
    "ID do projeto. Opcional quando a conexão já informa o projeto "
    "(cabeçalho X-Capiau-Project-Id / ?project_id=) ou o banco tem um único projeto."
)


class GetProjectOverviewArgs(_StrictToolArgs):
    project_id: Optional[int] = Field(None, ge=1, description=_PROJECT_ID_DESC)


class SearchVisualArgs(_StrictToolArgs):
    query: str = Field(..., min_length=1, description="Descrição visual em português para busca CLIP local.")
    project_id: Optional[int] = Field(None, ge=1, description=_PROJECT_ID_DESC)
    limit: int = Field(12, ge=1, le=50, description="Máximo de resultados visuais.")
    shot_scale: Optional[str] = Field(
        None, description="Faceta opcional: detalhe|close|plano_medio|plano_americano|plano_geral|aereo"
    )
    category: Optional[str] = Field(None, description="Categoria editorial opcional.")
    camera_motion: Optional[str] = Field(
        None, description="Movimento opcional: static (estável) | handheld (na mão) | walk (provável deslocamento) | chaotic (provável REC sem querer)"
    )
    palette_temp: Optional[str] = Field(None, description="Paleta opcional: quente|neutro|frio")


class GetVideoSegmentsArgs(_StrictToolArgs):
    video_id: int = Field(..., ge=1, description="ID do vídeo.")
    kind: Optional[Literal["shot", "beat"]] = Field(None, description="Filtrar por 'shot' ou 'beat'.")
    limit: int = Field(100, ge=1, le=500, description="Máximo de segmentos retornados.")
    offset: int = Field(0, ge=0, description="Pula os N primeiros segmentos (ordem de início).")


class ListTimelinesArgs(_StrictToolArgs):
    project_id: Optional[int] = Field(None, ge=1, description=_PROJECT_ID_DESC)


class GetTimelineByIdArgs(_StrictToolArgs):
    timeline_id: int = Field(..., ge=1, description="ID numérico da timeline salva.")
    start_s: Optional[float] = Field(
        None, ge=0, description="Opcional: só clipes que terminam depois deste tempo da timeline (s)."
    )
    end_s: Optional[float] = Field(
        None, ge=0, description="Opcional: só clipes que começam antes deste tempo da timeline (s)."
    )
    offset: int = Field(0, ge=0, description="Pula os N primeiros clipes da janela (ordem de início).")
    limit: int = Field(
        40, ge=1, le=500,
        description="Máximo de clipes devolvidos (padrão 40). A resposta traz total_clips, tem_mais e proximo_offset.",
    )


class ExportTimelineOtioArgs(_StrictToolArgs):
    timeline_id: int = Field(..., ge=1, description="ID numérico da timeline salva.")
    format: Literal["otio", "xml", "edl"] = Field(
        "otio", description="Formato de intercâmbio: 'otio', 'xml' ou 'edl'."
    )
    use_proxies: bool = Field(
        False, description="Se verdadeiro, aponta mídias exportadas para proxies 720p."
    )


# ── 6 Tools MCP de Edição NLE Ao Vivo (Ponte MCP <-> UI SSE/ACK) ─────────────


class NleLiveEditCutArgs(_StrictToolArgs):
    action: Literal[
        "reset_and_seed",
        "insert",
        "split",
        "trim",
        "move",
        "delete",
        "ripple_delete",
        "set_av_offset",
        "color_label",
        "save_timeline",
    ] = Field(..., description="Operação ao vivo sobre clipes da timeline na UI ativa.")
    track: Optional[str] = Field(None, description="Pista alvo (ex: V1, V2, V3, A1, A2, T1).")
    video_id: Optional[int] = Field(None, ge=1, description="ID do vídeo fonte.")
    clip_id: Optional[str] = Field(None, description="ID do clipe alvo.")
    in_s: Optional[float] = Field(None, ge=0.0, description="Ponto In no vídeo fonte (segundos).")
    out_s: Optional[float] = Field(None, ge=0.0, description="Ponto Out no vídeo fonte (segundos).")
    timeline_start: Optional[float] = Field(None, ge=0.0, description="Posição na timeline (segundos).")
    at_s: Optional[float] = Field(None, ge=0.0, description="Posição absoluta na timeline para split (s).")
    edge: Optional[Literal["left", "right"]] = Field(None, description="Borda de trim ('left' ou 'right').")
    delta_s: Optional[float] = Field(None, description="Variação em segundos no trim.")
    to_track: Optional[str] = Field(None, description="Nova pista ao mover clipe.")
    to_s: Optional[float] = Field(None, ge=0.0, description="Nova posição absoluta ao mover (segundos).")
    audio_lead_s: Optional[float] = Field(None, description="Deslocamento A/V para J-cut (+) ou L-cut (-).")
    color_label: Optional[str] = Field(None, description="Etiqueta de cor NLE (ex: teal, amber, violet, emerald, rose).")
    timeline_name: Optional[str] = Field(None, description="Nome da versão ao salvar no banco via save_timeline.")
    cuts: Optional[List[Dict[str, Any]]] = Field(None, description="Lista completa de cortes para reset_and_seed.")
    hud_label: Optional[str] = Field(None, description="Legenda exibida no HUD ao vivo do editor.")


class NleLiveSetClipEffectsArgs(_StrictToolArgs):
    clip_id: str = Field(..., min_length=1, description="ID do clipe ou camada de ajuste alvo.")
    select_and_reveal: bool = Field(True, description="Seleciona o clipe e expande o Inspetor Ajustes & Efeitos.")
    hud_label: Optional[str] = Field(None, description="Legenda exibida no HUD ao vivo do editor.")
    transform: Optional[Dict[str, Any]] = Field(None, description="Parâmetros transform (scale, x, y, rotation, opacity, blend_mode).")
    color: Optional[Dict[str, Any]] = Field(None, description="Parâmetros color (brightness, contrast, saturation, hue, sepia, grayscale, blur).")
    crop: Optional[Dict[str, Any]] = Field(None, description="Parâmetros crop em % (top, right, bottom, left).")
    fade_in: Optional[Dict[str, Any]] = Field(None, description="Fade in (duration_s, curve, tension).")
    fade_out: Optional[Dict[str, Any]] = Field(None, description="Fade out (duration_s, curve, tension).")
    audio: Optional[Dict[str, Any]] = Field(None, description="Áudio ao vivo (volume, hpf, low, mid, high, comp_ratio, comp_thresh_db, makeup_db).")


class NleLiveManageTransitionArgs(_StrictToolArgs):
    action: Literal["add", "update_duration", "remove"] = Field(
        ..., description="Ação de transição na junção de dois clipes adjacentes."
    )
    transition_type: Literal["video_cross_dissolve", "video_dip_black", "video_dip_white"] = Field(
        "video_cross_dissolve", description="Tipo de transição de vídeo."
    )
    clip_a_id: Optional[str] = Field(None, description="ID do clipe esquerdo.")
    clip_b_id: Optional[str] = Field(None, description="ID do clipe direito.")
    track: Optional[str] = Field(None, description="Pista de vídeo da transição (ex: V1, V2).")
    duration_s: Optional[float] = Field(1.0, gt=0.0, description="Duração total da transição (segundos).")
    alignment: Literal["center", "start", "end"] = Field("center", description="Alinhamento na junção.")
    curve: Optional[str] = Field("linear", description="Curva da transição ('linear' ou 'bezier').")
    transition_id: Optional[str] = Field(None, description="ID da transição para atualizar/remover.")
    hud_label: Optional[str] = Field(None, description="Legenda exibida no HUD ao vivo do editor.")


class NleLiveInsertTitleArgs(_StrictToolArgs):
    title: str = Field(..., min_length=1, description="Texto principal do título ou Lower Third.")
    subtitle: str = Field("", description="Subtexto ou cargo exibido junto ao título.")
    preset_id: str = Field("gc_cinema_classic", description="ID do preset visual (ex: gc_cinema_classic, gc_modern_glass, chapter_cinematic_full).")
    track: str = Field("T1", description="Pista de texto destino (padrão T1).")
    start_s: Optional[float] = Field(None, ge=0.0, description="Início na timeline em segundos.")
    duration_s: Optional[float] = Field(None, gt=0.0, description="Duração personalizada em segundos.")
    hud_label: Optional[str] = Field(None, description="Legenda exibida no HUD ao vivo do editor.")


class NleLiveInsertGeneratorArgs(_StrictToolArgs):
    kind: Literal["adjustment", "matte"] = Field(
        ..., description="Tipo de camada sintética: 'adjustment' (Camada de Ajuste) ou 'matte' (Color Matte)."
    )
    name: Optional[str] = Field(None, description="Nome exibido no clipe da camada.")
    track: str = Field("V3", description="Pista de vídeo alvo (cria V3 automaticamente se não existir).")
    start_s: float = Field(0.0, ge=0.0, description="Início na timeline (segundos).")
    duration_s: float = Field(4.0, gt=0.0, description="Duração da camada (segundos).")
    color_hex: str = Field("#000000", description="Cor hexadecimal (para kind='matte').")
    blend_mode: str = Field("normal", description="Modo de mesclagem CSS (normal, multiply, screen, overlay, soft-light).")
    effects: Optional[List[Dict[str, Any]]] = Field(None, description="Lista inicial de efeitos (para kind='adjustment').")
    hud_label: Optional[str] = Field(None, description="Legenda exibida no HUD ao vivo do editor.")


class NleLiveTransportAndViewArgs(_StrictToolArgs):
    action: Literal[
        "seek",
        "scrub_range",
        "play_for",
        "pause",
        "add_marker",
        "set_ghost_suggestions",
        "clear_ghost_suggestions",
        "create_ghost_clone",
        "switch_sequence",
        "undo",
        "redo",
        "focus_ui",
    ] = Field(..., description="Controle ao vivo de playhead, playback, marcadores, ghost track, abas e histórico.")
    frame: Optional[int] = Field(None, ge=0, description="Frame alvo para seek.")
    seconds: Optional[float] = Field(None, ge=0.0, description="Tempo em segundos para seek ou add_marker.")
    from_s: Optional[float] = Field(None, ge=0.0, description="Início do scrub animado (segundos).")
    to_s: Optional[float] = Field(None, ge=0.0, description="Fim do scrub animado (segundos).")
    duration_ms: int = Field(1200, ge=50, le=30000, description="Duração em ms de scrub_range ou play_for.")
    steps: int = Field(24, ge=2, le=240, description="Número de passos intermediários em scrub_range.")
    open_tab: Optional[str] = Field(None, description="Aba lateral a focar (index, transcript, chat, search, etc.).")
    expand_inspector: Optional[bool] = Field(None, description="Se true, expande o Inspetor Ajustes & Efeitos.")
    expand_right_panel: Optional[bool] = Field(None, description="Se true, expande o painel lateral direito.")
    select_clip_id: Optional[str] = Field(None, description="ID de clipe a selecionar.")
    marker_label: Optional[str] = Field(None, description="Rótulo do marcador editorial.")
    marker_color: Optional[str] = Field(None, description="Cor hex do marcador (ex: #06b6d4).")
    marker_comment: Optional[str] = Field(None, description="Comentário do marcador editorial.")
    suggestions: Optional[List[Dict[str, Any]]] = Field(None, description="Lista de ghost suggestions para set_ghost_suggestions.")
    sequence_id: Optional[str] = Field(None, description="ID da aba de sequência alvo em switch_sequence.")
    clone_name: Optional[str] = Field(None, description="Nome do clone fantasma em create_ghost_clone.")
    project_id: Optional[int] = Field(None, ge=1, description="Opcional: seleciona projeto na UI via focus_ui.")
    dismiss_welcome_hub: bool = Field(False, description="Se true em focus_ui, fecha o Welcome Hub Overlay.")
    hud_label: Optional[str] = Field(None, description="Legenda exibida no HUD ao vivo do editor.")


# ── Ponte MCP de Legendas (Estágio 4B / integração skill legendas-youtube) ───


class GetSequenceSubtitlesArgs(_StrictToolArgs):
    timeline_id: int = Field(..., ge=1, description="ID da timeline salva no SQLite.")
    incluir_cc: bool = Field(True, description="Se true, inclui eventos de som CC/LSE (tipo='som').")
    somente_pendentes: bool = Field(False, description="Se true, retorna apenas legendas com revisao.status != 'revisado'.")


class SubtitleUpdateItem(_StrictToolArgs):
    clip_id: Optional[str] = Field(None, description="ID de um clipe de LEGENDA existente (GC, lower third e títulos são recusados); omitir para criar novo som CC/LSE.")
    text: Optional[str] = Field(None, description="Novo texto da legenda (quebra com \\n).")
    falante_tag: Optional[str] = Field(None, description="Tag CC/LSE de falante, ex.: '[Thiago]'.")
    posicao: Optional[Literal["centro", "dir", "esq", "topo"]] = Field(None, description="Posição na tela (desvio de GC/Libras).")
    tipo: Optional[Literal["fala", "som"]] = Field(None, description="fala (padrão) ou som (exclusivo CC/LSE).")
    revisao_status: Optional[Literal["pendente", "revisado"]] = Field(None, description="Status editorial de revisão.")
    revisao_tag: Optional[Literal["", "ESCUTAR", "CONFIRMAR", "AJUSTE"]] = Field(None, description="Etiqueta de revisão.")
    revisao_nota: Optional[str] = Field(None, description="Nota da lista de revisão.")
    start_s: Optional[float] = Field(None, ge=0.0, description="Início na timeline (segundos) ao criar evento CC/LSE ou ajustar tempo.")
    duration_s: Optional[float] = Field(None, gt=0.0, description="Duração (segundos) ao criar evento CC/LSE ou ajustar tempo.")


class UpdateSequenceSubtitlesArgs(_StrictToolArgs):
    timeline_id: int = Field(..., ge=1, description="ID da timeline salva no SQLite.")
    updates: List[SubtitleUpdateItem] = Field(..., min_length=1, description="Lista de alterações ou novos eventos CC/LSE.")


class ExportSequenceSubtitlesArgs(_StrictToolArgs):
    timeline_id: int = Field(..., ge=1, description="ID da timeline salva no SQLite.")
    formats: List[Literal["srt", "vtt", "ass", "srv3", "dcp_srt", "smpte_xml", "interop_xml", "revisao_md"]] = Field(
        default_factory=lambda: ["srt", "srv3", "revisao_md"],
        description="Lista de formatos a exportar.",
    )
    cc: bool = Field(False, description="Se true, inclui versão acessível CC/LSE ([Nome] e sons).")
    somente_legendas: bool = Field(True, description="Se true, ignora GCs e cartelas sem bloco legenda.")
    por_palavra: bool = Field(False, description="Se true, emite VTT com tempos por palavra no modo dinâmico.")
    fps_destino: Optional[int] = Field(None, ge=1, le=120, description="FPS destino para retemporização DCP (padrão: o mais próximo da sequência, ex. 29,97 -> 30).")
    idioma: str = Field("pt-BR", pattern=r"^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$", description="Código de idioma BCP-47 para o nome/cabeçalho do arquivo (ex.: pt-BR, en).")


# ── Vocabulário de nomes e revisão de transcrições (Bloco 4G) ──────────────


class RevisarNomesArgs(_StrictToolArgs):
    project_id: Optional[int] = Field(None, ge=1, description=_PROJECT_ID_DESC)
    video_id: Optional[int] = Field(None, ge=1, description="Opcional: restringe o relatório de nomes suspeitos a um único vídeo.")
    incluir_aplicadas: bool = Field(False, description="Se true, inclui também as correções já aplicadas em cada vídeo.")


class AplicarCorrecaoNomeArgs(_StrictToolArgs):
    acao: Literal["trocar_aqui", "trocar_todas", "manter", "nao_e_nome", "desfazer"] = Field(
        ...,
        description=(
            "Ação sobre o nome suspeito: 'trocar_aqui' (só esta ocorrência), 'trocar_todas' (projeto inteiro), "
            "'manter' (ignorar esta ocorrência), 'nao_e_nome' (adicionar a nunca_trocar) ou 'desfazer' (reverter correcao_id)."
        ),
    )
    project_id: Optional[int] = Field(None, ge=1, description=_PROJECT_ID_DESC)
    video_id: Optional[int] = Field(None, ge=1, description="ID do vídeo (obrigatório exceto em 'desfazer').")
    start_time: Optional[float] = Field(None, ge=0.0, description="Início da ocorrência em segundos.")
    end_time: Optional[float] = Field(None, ge=0.0, description="Fim da ocorrência em segundos.")
    antes: Optional[str] = Field(None, min_length=1, description="Texto atual na transcrição.")
    depois: Optional[str] = Field(None, min_length=1, description="Grafia corrigida proposta.")
    correcao_id: Optional[int] = Field(
        None, ge=1, description="ID em transcript_correcao (obrigatório em 'desfazer'; opcional nas demais ações)."
    )
