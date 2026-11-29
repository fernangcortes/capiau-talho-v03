# MCP Multi-Harness, WebMCP (`3A-web`) e Controle ao Vivo da UI

Guia técnico de arquitetura e operação do **Estágio 3A + 3A-web** (entregue em `1f829cb`): registro único Pydantic em `src/tools/`, servidor **MCP Streamable HTTP** (`/mcp`) dentro do processo FastAPI, ponte **`stdio_bridge.py`** para **6 harnesses externos**, ferramentas client-side **WebMCP** (`src/ui/js/webmcp.js`) e **ponte SSE/ACK ao vivo** para operar a timeline no navegador.

---

## 1. Arquitetura Anti-Lock (`/mcp` dentro do FastAPI)

O Qdrant embutido do CapIAu-Talho mantém lock exclusivo de arquivo no diretório `data/qdrant.db`. Se um servidor MCP rodasse em processo separado abrindo o banco diretamente, causaria erro imediato de lock sempre que o editor estivesse aberto.

```text
  6 Harnesses Externos (Claude Code, Antigravity, Hermes, Cursor, Gemini CLI, dsh)
         │
         │  stdio JSON-RPC 2.0 (stdlib pura, boot instantâneo, retry 401)
         ▼
  src/mcp/stdio_bridge.py ──► Authorization: Bearer <token_local>
         │
         │  Streamable HTTP (POST / GET / DELETE /mcp?profile=lite|full)
         ▼
  FastAPI (src/api/server.py + src/api/routes/mcp.py + src/mcp/server.py)
         │
         ├──► TOOL_REGISTRY (src/tools/) ──► Chat interno (17) · MCP lite (10) · MCP full (29)
         │          └── Mesmo processo Qdrant + SQLite + RenderCache de áudio (ZERO lock)
         │
         └──► UIBridgeBroker (src/mcp/ui_bridge.py)
                    ├── GET  /api/mcp/ui-events (SSE broadcast multi-aba + HUD ao vivo)
                    ├── POST /api/mcp/ui-ack    (ACK atômico de execução na UI)
                    └── GET  /api/mcp/ui-status (contagem de abas conectadas)
```

---

## 2. Registro Único `src/tools/` e Perfis de Segurança

Todas as definições tipadas residem em [`src/tools/schemas.py`](../../src/tools/schemas.py), [`src/tools/handlers.py`](../../src/tools/handlers.py) e [`src/tools/registry.py`](../../src/tools/registry.py). O `ChatAgentService` (`src/services/chat_agent.py`) consome diretamente os mesmos schemas e handlers, eliminando imports privados de rotas REST.

| Superfície / Perfil | Quantidade | Escopo de Ferramentas | Proteção |
| :--- | :---: | :--- | :--- |
| **Chat interno (`target="chat"`)** | `17` | Leituras, edições e sugestões na ghost track (`16` canônicas + áudio/timeline) | Loopback + token Bearer (`src/api/security.py`) |
| **MCP `lite` (`?profile=lite`)** | `10` | `get_timeline_state`, `search_media`, `get_transcript`, `analyze_coverage`, `propose_bulk_edit`, `analisar_audio`, `get_project_overview`, `search_visual`, `get_video_segments`, `list_timelines` | Somente leitura + proposta fantasma |
| **MCP `full` (`?profile=full`)** | `29` | Todas as `10` do `lite` + `13` ações de corte/ácido/áudio/`export_timeline_otio` + **`6` tools `nle_live_*`** | `src/mcp/safety.py` + caminhos restritos |

---

## 3. Ponte `stdio_bridge.py` e Clientes Configurados

A ponte [`src/mcp/stdio_bridge.py`](../../src/mcp/stdio_bridge.py) usa exclusivamente a biblioteca padrão do Python (e `__init__.py` lazy via PEP 562 em `src/mcp/__init__.py`) para responder imediatamente ao handshake `initialize` do cliente sem carregar dependências pesadas no processo CLI.

| Cliente | Template em `src/mcp/configs/` | Subcomando `--print-config` |
| :--- | :--- | :--- |
| Claude Code | `claude_code.mcp.json` | `python -m src.mcp.stdio_bridge --print-config claude` |
| Antigravity | `antigravity.mcp.json` | `python -m src.mcp.stdio_bridge --print-config antigravity` |
| Hermes Agent | `hermes_agent.yaml` | `python -m src.mcp.stdio_bridge --print-config hermes` |
| Cursor | `cursor.mcp.json` | `python -m src.mcp.stdio_bridge --print-config cursor` |
| Gemini CLI | `gemini_cli.settings.json` | `python -m src.mcp.stdio_bridge --print-config gemini` |
| DeepSeek Harness (`dsh`) | `dsh.cordis.patch.yml` | `python -m src.mcp.stdio_bridge --print-config dsh` |

Checagem rápida de saúde e resolução de token local (`CAPIAU_LOCAL_TOKEN` → `.local_token` → `/api/auth/local-token`):

```powershell
python -m src.mcp.stdio_bridge --healthcheck
```

---

## 4. Sub-bloco `3A-web`: WebMCP Client-Side (`src/ui/js/webmcp.js`)

Sob detecção progressiva (`document.modelContext.registerTool` → `navigator.modelContext.registerTool` → `navigator.modelContext.provideContext`), o arquivo [`src/ui/js/webmcp.js`](../../src/ui/js/webmcp.js) registra `5` ferramentas client-side em paridade estrita com [`src/tools/webmcp_schemas.py`](../../src/tools/webmcp_schemas.py) (expostas em `GET /api/tools/schemas` e verificadas por `tests/autoteste_webmcp.mjs`):

| Ferramenta WebMCP | Função na Aba Conectada | Modo |
| :--- | :--- | :--- |
| `get_live_player_state` | Lê agulha, sequência ativa, canais de áudio e camadas visíveis no Program sem raspar DOM | Somente leitura |
| `get_vram_cache_stats` | Inspeciona `RenderCacheManager` (`ImageBitmap`s e snapshots) sem invalidar texturas | Somente leitura |
| `get_active_selection` | Retorna corte/gap/transição selecionado, marcadores e resumo de efeitos no Inspector | Somente leitura |
| `list_sequence_tabs` | Lista sequências e clones fantasmas gerenciados pelo `SEQUENCE_MANAGER` | Somente leitura |
| `prepare_manual_test_scene` | Pré-arma sequência, playhead, seleção, zoom e painéis antes da revisão humana | Pré-armação UI |

---

## 5. Ponte ao Vivo MCP ↔ UI (`SSE /api/mcp/ui-events` + `nle_live_*`)

Para permitir que agentes externos via `/mcp` operem a interface real do CapIAu-Talho no navegador em tempo real:

1. `UIBridgeBroker` (`src/mcp/ui_bridge.py`) recebe a chamada de uma ferramenta `nle_live_*` e transmite o evento `mcp_command` em **broadcast** para todas as abas inscritas em `GET /api/mcp/ui-events`.
2. O cliente em `src/ui/js/webmcp.js` executa `executeLiveMcpCommand()`, atualiza player/timeline/inspector/HUD (`#capiau-mcp-live-hud`) e envia `POST /api/mcp/ui-ack`.
3. O broker resolve atomicamente a requisição pendente no primeiro ACK válido.

| Ferramenta `nle_live_*` | Operações Cobertas |
| :--- | :--- |
| `nle_live_edit_cut` | `reset_and_seed`, `insert`, `split`, `trim`, `move`, `delete`, `ripple_delete`, `set_av_offset` (J/L-cut), `color_label`, `save_timeline` |
| `nle_live_set_clip_effects` | Transform/PiP/Blend, Color Grading, Crop, Fades Bézier e EQ/Dinâmica de áudio (`E1`) |
| `nle_live_manage_transition` | `video_cross_dissolve`, `video_dip_black` e `video_dip_white` |
| `nle_live_insert_title` | Títulos e Lower Thirds animados em `T1` via `TEXT_AI_ENGINE` |
| `nle_live_insert_generator` | Camada de Ajuste cumulativa (`adjustment`) e Color Matte em `V2`/`V3` |
| `nle_live_transport_and_view` | `seek`, `scrub_range`, `play_for`, `pause`, `add_marker`, `set_ghost_suggestions`, `create_ghost_clone`, `switch_sequence`, `undo`, `redo` e `focus_ui` |
