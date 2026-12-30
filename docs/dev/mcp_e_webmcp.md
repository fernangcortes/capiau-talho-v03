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
         ├──► TOOL_REGISTRY (src/tools/) ──► Chat interno (17) · MCP lite (12) · MCP full (34)
         │          └── Mesmo processo Qdrant + SQLite + RenderCache de áudio (ZERO lock)
         │
         └──► UIBridgeBroker (src/mcp/ui_bridge.py)
                    ├── GET  /api/mcp/ui-events (SSE para UMA aba alvo + HUD ao vivo)
                    ├── POST /api/mcp/ui-focus  (aba com foco vira o destino dos comandos)
                    ├── POST /api/mcp/ui-ack    (ACK atômico de execução na UI)
                    └── GET  /api/mcp/ui-status (abas conectadas + aba alvo)
```

---

## 2. Registro Único `src/tools/` e Perfis de Segurança

Todas as definições tipadas residem em [`src/tools/schemas.py`](../../src/tools/schemas.py), [`src/tools/handlers.py`](../../src/tools/handlers.py) e [`src/tools/registry.py`](../../src/tools/registry.py). O `ChatAgentService` (`src/services/chat_agent.py`) consome diretamente os mesmos schemas e handlers, eliminando imports privados de rotas REST.

| Superfície / Perfil | Quantidade | Escopo de Ferramentas | Proteção |
| :--- | :---: | :--- | :--- |
| **Chat interno (`target="chat"`)** | `17` | Leituras, edições e sugestões na ghost track (`16` canônicas + áudio/timeline) | Loopback + token Bearer (`src/api/security.py`) |
| **MCP `lite` (`?profile=lite`)** | `12` | `get_timeline_state`, `search_media`, `get_transcript`, `analyze_coverage`, `propose_bulk_edit`, `analisar_audio`, `get_project_overview`, `search_visual`, `get_video_segments`, `list_timelines`, `get_sequence_subtitles`, `revisar_nomes` | Somente leitura + proposta fantasma (`propose_bulk_edit` só propõe; não grava no SQLite) |
| **MCP `full` (`?profile=full`)** | `34` | Todas as `12` do `lite` + `13` ações de corte/ácido/áudio/`export_timeline_otio` + **`6` tools `nle_live_*`** + **`2` tools de legenda** (`update_sequence_subtitles`, `export_sequence_subtitles`) + **`1` tool de vocabulário** (`aplicar_correcao_nome`) | `src/mcp/safety.py` + caminhos restritos |

O perfil vale na **execução**, não só na listagem: em uma conexão `lite`, `tools/call` de uma tool exclusiva do `full` responde erro JSON-RPC `-32602` ("indisponível no perfil 'lite'"), e `tools/list` com `params.profile` só pode reduzir o perfil (`full` → `lite`), nunca ampliar. Quando o handler relata falha (`{"ok": false, ...}` ou texto iniciado por `Erro` / `Recusado:`), o resultado sai com `isError: true`; `structuredContent` só é enviado quando o JSON cabe inteiro no limite.

### Limite de saída e recorte (o corte nunca é silencioso)

- O limite por resposta vem de `CAPIAU_MCP_MAX_OUTPUT_CHARS` (padrão `32000`, mínimo `1000`; ver `.env.example`). Acima dele, o texto é cortado com a dica de como pedir a próxima parte, o `structuredContent` não é enviado e o resultado traz `_meta["capiau/truncado"]: true` (com `capiau/caracteres_originais`, `capiau/limite` e `capiau/como_continuar`).
- As ferramentas de leitura recortam por conta própria e dizem o que ficou de fora:

| Ferramenta | Janela / paginação | O que a resposta informa |
| :--- | :--- | :--- |
| `get_transcript` | `start_time` e `end_time` valem cada um sozinho (intervalo `[start_time, end_time)` sem lacuna na fronteira); `offset`/`limit` em palavras (padrão `1500`, máx. `4000`) | Rodapé `palavras X–Y de N` com `tem_mais`, `offset` exato e `start_time` sem arredondamento para cima; carimbo de tempo a cada `40` palavras do mesmo falante |
| `get_timeline_state` | `start_s`/`end_s` na timeline; `offset`/`limit` em clipes (no MCP, padrão `50`; no chat interno, sem limite) | Rodapé `JANELA: clipes X–Y de N` com `tem_mais` e o próximo `offset` |
| `get_timeline_by_id` | `start_s`/`end_s`; `offset`/`limit` em clipes (padrão `40`) | Bloco `janela` com `total_clips`, `tem_mais` e `proximo_offset`; transições só dos clipes devolvidos |
| `get_video_segments` | `offset`/`limit` (até `500`) | `total`, `tem_mais`, `proximo_offset` |
| `search_media` | `limit` (padrão `8`, máx. `30`) | — |

### Projeto de cada chamada

O projeto vem, nesta ordem, do argumento `project_id` (nas 3 ferramentas de leitura que o declaram: `get_project_overview`, `search_visual`, `list_timelines` — nunca injetado em `nle_live_*`), do cabeçalho `X-Capiau-Project-Id` / `?project_id=`, do projeto da timeline informada (`X-Capiau-Timeline-Id` / `?timeline_id=`) ou do único projeto do banco. Sem nenhum deles, a chamada responde `isError: true` com a instrução de como informar o projeto, em vez de cair calada no projeto `1`. Ferramentas que usam só IDs explícitos (`get_transcript`, `get_video_segments`, `get_timeline_by_id`, `export_timeline_otio` e as `nle_live_*`) dispensam o projeto.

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

Sob detecção progressiva (`document.modelContext.registerTool` → `navigator.modelContext.registerTool` → `navigator.modelContext.provideContext`), o arquivo [`src/ui/js/webmcp.js`](../../src/ui/js/webmcp.js) registra `6` ferramentas client-side em paridade estrita com [`src/tools/webmcp_schemas.py`](../../src/tools/webmcp_schemas.py) (expostas em `GET /api/tools/schemas` e verificadas por `tests/autoteste_webmcp.mjs`):

| Ferramenta WebMCP | Função na Aba Conectada | Modo |
| :--- | :--- | :--- |
| `get_live_player_state` | Lê agulha, sequência ativa, canais de áudio e camadas visíveis no Program sem raspar DOM | Somente leitura |
| `get_vram_cache_stats` | Inspeciona `RenderCacheManager` (`ImageBitmap`s e snapshots) sem invalidar texturas | Somente leitura |
| `get_active_selection` | Retorna corte/gap/transição selecionado, marcadores e resumo de efeitos no Inspector | Somente leitura |
| `list_sequence_tabs` | Lista sequências e clones fantasmas gerenciados pelo `SEQUENCE_MANAGER` | Somente leitura |
| `get_sequence_index_alerts` | Lista os itens de **Para conferir** do Índice (imagem parada na fusão, vão segurado, fusão encurtada); `include_seen` inclui os vistos | Somente leitura |
| `prepare_manual_test_scene` | Pré-arma sequência, playhead, seleção, zoom e painéis antes da revisão humana | Pré-armação UI |

---

## 5. Ponte ao Vivo MCP ↔ UI (`SSE /api/mcp/ui-events` + `nle_live_*`)

Para permitir que agentes externos via `/mcp` operem a interface real do CapIAu-Talho no navegador em tempo real:

1. Ao se inscrever em `GET /api/mcp/ui-events`, cada aba recebe o evento `hello` com o seu `client_id`. Sempre que ganha foco ou volta a ficar visível, a aba avisa `POST /api/mcp/ui-focus`.
2. `UIBridgeBroker` (`src/mcp/ui_bridge.py`) recebe a chamada de uma ferramenta `nle_live_*` e entrega o evento `mcp_command` a **uma única aba**: a usada por último (foco mais recente; sem foco, a conectada por último — abas novas ou reconectadas em segundo plano nascem com `last_active_at=0.0` para não roubar o foco ativo, e a desconexão da aba alvo encerra imediatamente comandos pendentes sem aguardar timeout). Com o painel Browser e o Chrome abertos ao mesmo tempo, só uma aba aplica a edição (antes, cada aba aplicava a sua cópia e `save_timeline` criava uma timeline por aba). O `target_client_id` volta no resultado e em `GET /api/mcp/ui-status`.
3. O cliente em `src/ui/js/webmcp.js` executa `executeLiveMcpCommand()`, atualiza player/timeline/inspector/HUD (`#capiau-mcp-live-hud`) e envia `POST /api/mcp/ui-ack`.
4. O broker resolve atomicamente a requisição pendente no ACK.

O `delete` de `nle_live_edit_cut` usa o mesmo caminho do Delete nativo (`TIMELINE_STATE.liftDeleteClip`): leva junto o par A/V do `link_id`, respeita o cadeado de pista e remove a transição que ficou órfã (as duas faces do mesmo `transitionId`), conferido pela bateria 6 de `tests/autoteste_webmcp.mjs`.

| Ferramenta `nle_live_*` | Operações Cobertas |
| :--- | :--- |
| `nle_live_edit_cut` | `reset_and_seed`, `insert`, `split`, `trim`, `move`, `delete`, `ripple_delete`, `set_av_offset` (J/L-cut), `color_label`, `save_timeline` |
| `nle_live_set_clip_effects` | Transform/PiP/Blend, Color Grading, Crop, Fades Bézier e EQ/Dinâmica de áudio (`E1`) |
| `nle_live_manage_transition` | `video_cross_dissolve`, `video_dip_black` e `video_dip_white` |
| `nle_live_insert_title` | Títulos e Lower Thirds animados em `T1` via `TEXT_AI_ENGINE` |
| `nle_live_insert_generator` | Camada de Ajuste cumulativa (`adjustment`) e Color Matte em `V2`/`V3` |
| `nle_live_transport_and_view` | `seek`, `scrub_range`, `play_for`, `pause`, `add_marker`, `set_ghost_suggestions`, `create_ghost_clone`, `switch_sequence`, `undo`, `redo` e `focus_ui` |

---

## 6. Ponte MCP de Legendas (Estágio 4B)

Três ferramentas adicionais em `src/tools/registry.py` conectam agentes externos ao fluxo profissional de legendas do Estágio `4B`:

| Ferramenta | Perfil | Modo | Contrato e Salvaguardas |
| :--- | :---: | :--- | :--- |
| `get_sequence_subtitles` | `lite` e `full` | Leitura | Lista legendas da timeline salva com tempos, texto, posição (`topo`/`base`), tag de falante e status de revisão. |
| `update_sequence_subtitles` | `full` | Escrita | Atualiza em lote texto, revisão, posição ou falante de legendas salvas ou cria eventos de som CC/LSE. Ignora no-ops reais (só incrementa `atualizados` e grava `UPDATE ... updated_at` quando há mudança efetiva), recusa edições em pistas `locked: true` (`recusados_pista_travada`) e, ao realocar `tipo == "fala"` para `Legendas 2+`, escolhe o lado oposto com `posY: -42` / `42` (nunca sobrepõe GCs). |
| `export_sequence_subtitles` | `full` | Leitura / gera texto | Exporta legendas da timeline salva nos 8 formatos suportados por `src/export/subtitles_export.py`: `srt`, `vtt`, `ass`, `srv3`, `dcp_srt`, `smpte_xml`, `interop_xml` e `revisao_md`. |

---

## 7. Ponte MCP de Vocabulário e Revisão de Nomes (Bloco 4G)

Duas ferramentas adicionadas em `06c2873` (30/12/2026) conectam agentes externos ao vocabulário e ao histórico `transcript_correcao` do Bloco `4G` (**validado funcionalmente com evidências em `evidencias/2026-12-30_4g-4f-5j/`, mas ainda falta a revisão cruzada `T4` no Claude Code**):

| Ferramenta | Perfil | Modo | Contrato e Salvaguardas |
| :--- | :---: | :--- | :--- |
| `revisar_nomes` | `lite` e `full` | Leitura | Lista nomes suspeitos sugeridos, contagem e correções aplicadas em transcrições de um projeto ou vídeo (somente leitura). |
| `aplicar_correcao_nome` | `full` | Escrita (`requires_confirmation=True`) | Aplica decisão editorial sobre nome suspeito (`trocar_aqui`, `trocar_todas`, `manter`, `nao_e_nome`) ou desfaz uma correção aplicada (`transcript_correcao`). |
