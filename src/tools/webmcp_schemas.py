"""Schemas Pydantic v2 das ferramentas client-side WebMCP (`3A-web`)."""
from __future__ import annotations

from typing import Any, Dict, List, Optional, Union

from pydantic import BaseModel, ConfigDict, Field

from src.tools.schemas import pydantic_to_clean_json_schema


class _StrictWebMCPArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")


class GetLivePlayerStateArgs(_StrictWebMCPArgs):
    include_audio_tracks: bool = Field(
        False, description="Se verdadeiro, inclui resumo dos canais/ganhos de áudio no ar."
    )
    include_dom_rect: bool = Field(
        True, description="Se verdadeiro, inclui dimensões atuais do palco Program."
    )


class GetVramCacheStatsArgs(_StrictWebMCPArgs):
    include_tokens: bool = Field(
        False, description="Se verdadeiro, lista os IDs/tokens dos snapshots históricos de cache."
    )


class GetActiveSelectionArgs(_StrictWebMCPArgs):
    include_effects: bool = Field(
        True, description="Se verdadeiro, inclui os efeitos do clipe selecionado."
    )


class ListSequenceTabsArgs(_StrictWebMCPArgs):
    include_ghosts: bool = Field(
        True, description="Se verdadeiro, inclui sequências fantasmas/clones na listagem."
    )


class GetSequenceIndexAlertsArgs(_StrictWebMCPArgs):
    include_seen: bool = Field(
        False, description="Se verdadeiro, inclui os itens que a pessoa já marcou como vistos."
    )


class PrepareManualTestSceneArgs(_StrictWebMCPArgs):
    sequence_id: Optional[str] = Field(
        None, description="ID da sequência/aba a ativar antes do posicionamento."
    )
    playhead_frame: Optional[int] = Field(
        None, ge=0, description="Quadro exato onde posicionar a agulha (tem prioridade sobre playhead_seconds)."
    )
    playhead_seconds: Optional[float] = Field(
        None, ge=0.0, description="Posição em segundos para converter para frame quando playhead_frame omitido."
    )
    select_clip_id: Optional[str] = Field(
        None, description="ID do clipe a selecionar na timeline e abrir no Inspector."
    )
    open_tab: Optional[str] = Field(
        None, description="Nome/ID da aba lateral a focar (ex: 'library', 'search', 'index', 'chat', 'inspector')."
    )
    expand_inspector: bool = Field(False, description="Expande o painel Inspetor se recolhido.")
    expand_left_panel: bool = Field(False, description="Expande o painel esquerdo se recolhido.")
    expand_right_panel: bool = Field(False, description="Expande o painel direito se recolhido.")
    preview_zoom: Optional[Union[float, str]] = Field(
        None, description="Zoom opcional do Program ('fit' ou fator numérico como 1.0, 2.0)."
    )
    wait_media_ready_ms: int = Field(
        1500, ge=0, le=10000, description="Tempo máximo em ms aguardando decodificadores <video> saírem de seeking."
    )


WEBMCP_TOOL_DEFINITIONS: List[Dict[str, Any]] = [
    {
        "name": "get_live_player_state",
        "description": (
            "Retorna em JSON compacto o estado ao vivo do player Program (playhead, "
            "sequência ativa e camadas visíveis de vídeo/foto/matte/ajuste/título) sem scraping de DOM."
        ),
        "model": GetLivePlayerStateArgs,
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "idempotentHint": True},
    },
    {
        "name": "get_vram_cache_stats",
        "description": (
            "Inspeciona estatísticas somente-leitura do RenderCacheManager (frames em cache, "
            "snapshots e contagem de ImageBitmaps) sem invalidar ou fechar texturas."
        ),
        "model": GetVramCacheStatsArgs,
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "idempotentHint": True},
    },
    {
        "name": "get_active_selection",
        "description": (
            "Retorna seleção ativa na timeline (clipe, seleção múltipla, gap, transição, "
            "marcadores e resumo de efeitos no Inspector)."
        ),
        "model": GetActiveSelectionArgs,
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "idempotentHint": True},
    },
    {
        "name": "list_sequence_tabs",
        "description": (
            "Lista todas as sequências/abas e clones fantasmas gerenciados pelo SEQUENCE_MANAGER."
        ),
        "model": ListSequenceTabsArgs,
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "idempotentHint": True},
    },
    {
        "name": "get_sequence_index_alerts",
        "description": (
            "Lista os possíveis problemas da sequência aberta (filtro 'Para conferir' do Índice): "
            "imagem parada na fusão, vão que sobrou porque uma pista segurou e fusão encurtada. "
            "Só lê: quem marca como visto é a pessoa."
        ),
        "model": GetSequenceIndexAlertsArgs,
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "idempotentHint": True},
    },
    {
        "name": "prepare_manual_test_scene",
        "description": (
            "Pré-arma deterministicamente sequência, aba, painéis, seleção e playhead na UI "
            "para captura de evidência ou teste manual. Nunca substitui aprovação humana."
        ),
        "model": PrepareManualTestSceneArgs,
        "annotations": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True},
    },
]


def export_webmcp_tool_specs() -> List[Dict[str, Any]]:
    """Exporta as especificações canônicas WebMCP para compartilhamento via `/api/tools/schemas` e testes."""
    specs: List[Dict[str, Any]] = []
    for entry in WEBMCP_TOOL_DEFINITIONS:
        specs.append(
            {
                "name": entry["name"],
                "description": entry["description"],
                "annotations": dict(entry["annotations"]),
                "inputSchema": pydantic_to_clean_json_schema(entry["model"]),
            }
        )
    return specs
