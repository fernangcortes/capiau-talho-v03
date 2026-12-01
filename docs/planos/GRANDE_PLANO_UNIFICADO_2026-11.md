# Grande Plano Unificado CapIAu-Talho (Novembro/2026)

> **Data-base da auditoria:** 16/11/2026 sobre `main` (`7e82b92`) + planos HyperFrames de `origin/ccr-a5fc9a59-3gh91p` (em *stage* no Git) + levantamentos extraídos das 5 IAs do navegador ([`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md)).
> **Status atualizado em 30/11/2026 (`main` @ `6890ae8`):** **Trem 1 encerrado** (`2A.2` `acb8198`, `2A-evid` `f78a287`, `2C` `958e8df`, `3A + 3A-web` `efd3088`, `4A` parcial `G0–G1b` `6005e77` + correções de abas `8f12ef0`) e **Gate `H3` (`SCHEMA_VERSION = 2`, `13d5e7a`) concluído** na `main` (todos os hotspots `H1–H6` livres); central e HTMLs explicativos em [`docs/planos/explicativos/index.html`](./explicativos/index.html) (`d2a3437`) + guia de evidência UI em [`GUIA_TESTES_EVIDENCIA_UI_E_WEBMCP.md`](../GUIA_TESTES_EVIDENCIA_UI_E_WEBMCP.md). **Próximo passo (próximo chat):** executar o **Trem 2** nas worktrees já preparadas (`wt-2b-audio`, `wt-2d-abas`, `wt-4b-legendas`, `wt-4c-parakeet`, `wt-4a-cor-g2`), que destrava **`3B`** (Timeline "Clone" da IA + `D1–D6` + `Frente H`) no **Trem 3**.
> **Acréscimo em 01/12/2026:** cinco blocos novos vindos da triagem da pesquisa de mercado de 19/08 — **`3D`** (Limpeza de Fala), **`4E`** (Central de Exportação com fila), **`4F`** (Roteiro de Papel), **`5F`** (Campos de Catálogo Personalizados) e **`5G`** (Catálogo Exportável CSV + PBCore). **Todos exigem Fase 0 de pesquisa + perguntas ao usuário antes de qualquer código** — ver [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md).
> **Como usar este documento:** Este é o **ponto de partida vivo** do planejamento. Ele substitui a ordenação anterior de 18/10 ([`ORDEM_DE_IMPLEMENTACAO.md`](./ORDEM_DE_IMPLEMENTACAO.md)) com o estado real verificado no código por 5 frentes de auditoria paralelas, colocando **Quick Wins fáceis primeiro**, fechando **Saneamento mínimo de base** e atacando suas duas prioridades declaradas (**Ferramentas NLE** e **MCP multi-harness**) sem gerar retrabalho com o HyperFrames nem com o acoplamento do estado global da timeline. A cada bloco iniciado, abra o plano detalhado correspondente na **Seção 4 (Lista Resumida Mestre)**, confira o nível de modelo/worktree na **Seção 6** e rode `python scripts/status_worktrees.py` antes de editar.

---

## 1. Raio-X do Projeto: Implementado × Desatualizado × Bugs Descobertos

### 1.1 O que JÁ está implementado na `main` (`7e82b92`)

* **Suite NLE Clássico (`src/ui/js/`, `src/export/video_render/`):**
  * **Tasks 0 a 18** implementadas e cobertas por suíte de autotestes (`79` arquivos `tests/autoteste_*.mjs`).
  * **Task 23 (Track Lock)** implementada no commit `0799f7e` (`panels.js:3692, 3787`, `styles.css:8768-8784`, `tests/autoteste_track_lock.mjs`).
  * **Task 24 (Safe Margins)** implementada no commit `3d5813c` (`#btn-program-safe-margins`, `computeSafeMarginsGeometry`, `syncSafeMarginsOverlay`, `tests/autoteste_safe_margins.mjs`).
* **Viewport, Transform e Crop:** Fases `0` (0.1–0.6), `1` (quase completa), `2` (parcial), `3`/`3b` (zoom 10%–1000%, pan, minimapa e scrollbars), `4` (overlay manual via `Ctrl+Clique` com 8 alças, rotação e âncora, com 1 bug ativo no arraste) e `5` parcial (sliders `data-crop`, `clipPath` e `geometria.filtros_crop`).
* **UI, Tema Neutro & Drag/Dock:**
  * Tema Neutro `F0–F3` + Rodada `3/3b` (`theme.css`, `themeBoot.js`, `themeManager.js`, `themeTokens.js`, `appearanceWindow.js`, `trackColors.js`, `headerMenus.js`, `panelRail.js`, 5 fontes OFL em `src/ui/fonts/`, chaves `ui.*` em `settings_registry.py:1045-1135`).
  * Drag & Dock `F0–F5` + `F2c` (`dockModel.js`, `dockOps.js`, `dockDrag.js`, `popoutRestore.js`, `tabPanels.js`, `panelCollapse.js`, `workspaceManager.js`).
* **Áudio, Cor e Render:**
  * Preservação de `renderCache` no undo/redo (`8cda2b4`); correções antigas `f77ce35` (janela de desfoque) e `db5e024` (camada de ajuste).
  * `PLANO_COR_OCIO.md` **Fase 0** quase completa (`COLOR_KEYS` em `src/media/ffmpeg.py:13-35`, `src/color/deteccao.py:1-186`, `scripts/auditar_cor.py`).
  * `audio_denoise.py` com dois motores ONNX via `sherpa_onnx` (`dpdfnet` 48 kHz RTF `0.82` e `gtcrn` 16 kHz RTF `0.28`) no `worker_audio.py`; `PLANO_AUDIO_CATEGORIAS.md` **Camadas 1–3** em produção (`natureza.py`, `audio_classificador.py` com PANNs, desvio de ASR em `pipeline.py:981-1060`); base Auphonic (`audio_analysis.py`, `audio_chain.py`, `audio_cloud.py`).
* **Buscas, Roteiro, Triagem & Análise IA:**
  * `PLANO_IMPLEMENTACAO.md`: Etapa 1 (`E1.T1–T8`), Etapa 2 (`segmentation.py`, `media_segment`, `ImageSearch`/CLIP, burst `0.80/10`, perfis, paletas, backend de facetas em `narrative.py:176-406`), `P0/P0.6`, `P1.1–P1.3`, `P2` (`script_format.py`, `script_extract.py`, `scene`, curadoria).
  * `ORDEM_DAS_ANALISES.md` §6, `REVISAO_CATEGORIAS.md` (Proposta B `8 + fora_do_projeto`, `triagem_rodada.py`, `triagem_relatorio.py`, `jev_verificar.py`), tabelas `detected_object`/`system1_decisao`, `spatial_grounding.py`, `detectores.py`, `system1_service.py` (pilotos Laya/Jev + `audit_timeline_mutation`), `motores.py` (`venv_nemo_worker.py`), `LocalBackend`, scripts offline de `08_plano_sequencia.md`.
* **Documentação & Build:** `git` no `Dockerfile:20` (`3d21b4a`), reorganização de `docs/`, `scripts/gerar_docs_api.py`, `scripts/gerar_atalhos.mjs`, `scripts/verificar_docs.py`, `tests/test_docs_sincronizadas.py`, `site/` e `.github/workflows/site.yml` (PR #6), `NUV.1` em `src/config.py:109-116`.
* **Entregas pós-auditoria já incorporadas na `main` (`7e82b92..2cac41f`):**
  * **Estágio 0A (`ae252e0`, `a59fc02`):** fix do arraste manual das alças (`player.js`), botão Configurações da Sequência (`expandInspectorPanel`), trava par-a-par de Crop `<= 90%`, `syncProgramViewport()`, `fps/width/height` no `TIMELINE_HISTORY`, unificação do auto-config do 1º clipe, micro-ajustes Drag & Dock (`DOCK.3, 4, 5, 9, 15, 31, 33`) e **Task 22 (Color Labels)** + autotestes (`autoteste_color_labels.mjs`, `autoteste_transform_overlay_manual_ctrl.mjs`).
  * **Estágio 0B (`9972298`, `ead9c01`, `4b5c023`, `dbfddf3`, `945b843`):** `Frente A E0` (EQ Q-factor + compensação mono `−3 dB`), fix do último quadro com `eof_action=pass`, ramo dedicado `video_dip_white`, alinhamento do `gblur` de clipe aos títulos e `LinearTimeWarp` no `otio_export.py`.
  * **Estágio 0C (`44077f0`, `1c4848a`, `8cc01fa`, `2e57224`, `a1dc7b2`):** CORS restrito à origem local, `--reload` isolado sob `-Dev`, sanitização XSS (`SEC-03`), coluna `face.embedding` no schema + migração, limpeza de chaves mortas e conexão de `hardware.ai_device`, checagem real de Edge/Chrome no preflight, dependências no `requirements.txt` e sincronia documental pós-PR #6.
  * **Estágio 1A (`5e05296`):** extração de `TimelineSequenceState` por instância, `SequenceManager` e fachada `Proxy` compatível em `timelineState.js` + `tests/autoteste_timeline_sequence_state.mjs`.
  * **Estágio 1B (`98656c7`, `5561def`, `d4957d1`, `4678990`, `6b17c9c`):** remoção de `eval()` no `ffprobe` e guardas somente leitura (`src/core/storage_guards.py`), schema versionado com `PRAGMA user_version` + backup consistente em WAL (`src/db/backup.py`), `sync.py` cobrindo todas as tabelas + timeline v2 + proxies antes do commit + outbox do Qdrant, e segurança local Bearer (`src/api/security.py`) + isolamento de `/cache` e exports + blindagem contra path traversal e zip-bomb.
  * **Estágio 1C — Frente D1 `E0–E3`, Video Receipts e Frente B Nível 1 (`11efef5`, `3fe1d6b`, `916cf27`, `da91a0c`):** pacote `src/navegador/` (`servidor.py` `127.0.0.1` com token/Range/PUT, `lancador.py`, `diagnostico.py` em `16,24 ms`, `orfaos.py` + `Navegador.abortar()` e `--proxy-bypass-list`), migração bit-a-bit de `titulos.py`/`execucao.py`/`fidelidade.py` (`test_render_titulos_regressao.py`), recibos `<destino>.receipt.json` (`src/export/video_render/recibo.py` + `/api/timeline/{id}/render/ultimo`) e suíte determinística `tests/render_regressao/` (`FFV1 + PCM s16le`, mídias sintéticas 11 bits, oráculos NumPy e 18 cenários Nível 1).
  * **Estágio 2A — Índice de Sequência (`2cac41f`):** módulo `src/ui/js/sequenceIndex.js` (`FLASH_FRAME_MAX_FRAMES = 5`, `isCutOffline`, `buildSequenceIndexRows`, `computeSequenceIndexSummary`, `filterSequenceIndexRows`, `exportSequenceIndexToCSV`, `jumpToSequenceIndexRow`, classe `SequenceIndex` e `initSequenceIndex()`), aba nativa `"Índice"` (`index` / `tabpanel-index`) integrada em `src/ui/index.html`, `main.js`, `styles.css` (`@container seq-index`), `dockModel.js`, `tabPanels.js`, `workspaceManager.js`, `panel.html` e `panel-group.html`, coberta por `tests/autoteste_sequence_index.mjs` (com contagens atualizadas em `autoteste_dock_tabs.mjs` e `autoteste_dock_model.mjs`).
  * **Bloco `2A-evid` — Vitrine Ampla & Evidências (`bc834ec`):** cenário integrado `tests/render_regressao/cenarios/19_vitrine_ampla_integrada.json` (6 s, 144 quadros, `T1` + `V3` + `V2` + `V1` + `A1` + `A2`), suporte sob demanda a `fontes_audio_sintetico` em `tests/render_regressao/ajudantes.py`, CLI `scripts/gerar_evidencia_entrega.py` (MP4 + `.receipt.json` + PNGs + folha de contato + waveform + `ebur128` LUFS/True Peak + `relatorio_evidencias.md`) e suíte `tests/render_regressao/test_vitrine_ampla_evidencias.py`.
  * **Estágio 2C — Paridade de Viewport, Multi-Track & Reverso (`0fbef6a..712f51f`):** composição dinâmica de N pistas de vídeo visíveis com pools expansíveis e camadas de ajuste intermediárias (`player.js`, `renderCache.js`), reverso alinhado ao Export em `out - 1` frame com fila de `_pendingSeekTarget` durante `el.seeking`, consolidação de `computeContentRect()` / `normalizeCropInset()` + `filtros_crop_em_fit` (`geometria.py`, `grafo_video.py`), slider `#adj-volume-slider` alinhado a `0–100%` (`timelineInteraction.js`), remoção do `xfail` `REVERSO_UM_QUADRO`, `tests/autoteste_2c_viewport_multitrack_reverso.mjs`, `test_11_crop_em_fit_midia_vertical` e documentação em [`docs/GUIA_TESTES_EVIDENCIA_UI_E_WEBMCP.md`](../GUIA_TESTES_EVIDENCIA_UI_E_WEBMCP.md).
  * **Estágio 3A + 3A-web — MCP Multi-Harness, WebMCP & Ponte UI ao Vivo (`1f829cb`, `c928eea`, `615a5a3`):** registro único Pydantic em `src/tools/` (`17` tools de chat interno, perfil MCP `lite` com `10` tools somente leitura e `full` com `29` tools, eliminando imports privados no `chat_agent.py`), servidor Streamable HTTP `/mcp` embutido no FastAPI (`src/mcp/server.py` + `src/mcp/safety.py` + `src/api/routes/mcp.py`) compartilhando a instância única do Qdrant sob token Bearer local, ponte `src/mcp/stdio_bridge.py` + `6` templates de clientes em `src/mcp/configs/` (`Claude Code`, `Antigravity`, `Hermes Agent`, `Cursor`, `Gemini CLI` e `dsh`), WebMCP client-side (`src/ui/js/webmcp.js` + `src/tools/webmcp_schemas.py`) com detecção progressiva e `5` tools, além da ponte SSE/ACK ao vivo (`src/mcp/ui_bridge.py` com broadcast multi-aba, `/api/mcp/ui-events`, `/api/mcp/ui-ack`, `/api/mcp/ui-status`, HUD `#capiau-mcp-live-hud` e `6` tools `nle_live_*`), validado por `tests/test_mcp_3a.py`, `tests/autoteste_webmcp.mjs` e montagem documental real ponta a ponta em 45 chamadas MCP.
  * **Estágio 4A (parcial `G0–G1b`, `4239841..c2e7aa6`, merge `6005e77`):** medições de cor no Edge e FFmpeg (`scripts/medir_cor.py`), composição RGB `format=gbrp` + saída/etiquetas `bt709`/`tv` (`comando.py`, `grafo_video.py`, `src/color/matriz_entrada.py`, remoção do `xfail` `HD_SEM_ETIQUETA_BT709`) e etiquetagem BSF de proxies (`src/color/etiqueta_proxy.py`, `scripts/etiquetar_proxies.py`).
  * **Gate `H3` (`SCHEMA_VERSION = 2`, `13d5e7a`) + Arquivamento Revisão `3A` (`6890ae8`):** migração versionada `0 -> 1 -> 2` em `src/db/schema.py` (colunas de abas/clones em `timeline`, `video.input_transform`/`proxy_transform_hash`, tabela `lut`), CRUD `update_timeline`/`delete_timeline` em `projects.py`, `sync.py` em 2 passes para `parent_timeline_id` + `"lut"` excluída do sync de projeto, e `tests/test_gate_h3_schema_v2.py`.

---

### 1.2 Desatualizado, Superado ou em Conflito entre Planos

| Plano / Documento | O que ficou desatualizado ou em conflito com a realidade do código (`7e82b92`) e novos planos |
|---|---|
| [`ORDEM_DE_IMPLEMENTACAO.md`](./ORDEM_DE_IMPLEMENTACAO.md) | Escrito em 18/10: não conhece as **9 frentes HyperFrames**, já concluiu Tasks 23 e 24, não inclui `plano-de-refatoracao-capiau-talho.md` nem os 11 achados das IAs. **Substituído por este documento como bússola geral.** |
| [`PLANO_SUITE_NLE_CLASSICO.md`](./PLANO_SUITE_NLE_CLASSICO.md) (Tasks 19–21) | **Conflito direto com HyperFrames `F` e `A`:** Task 20 (`audioKeyframes` em frames + WebAudio) e Task 21 (auto-ducking dinâmico ao vivo sem paridade FFmpeg) estão **superadas pela Frente F** (`clip.keyframes.volume` + ducking determinístico via `transcript`). Task 19 (VU Meter `AnalyserNode`) deve esperar a extração de `audioCadeia.js` (`Frente A` Etapa 1) para não duplicar `createMediaElementSource`. |
| [`PLANO_COR_OCIO.md`](./PLANO_COR_OCIO.md) | **Conflito parcial com Frente G:** substituir `cadeia.py` (segundo proxy derivado) por `src/color/transformacao.py::filtro_entrada` assando direto no proxy 720p (`G2b/G3b`); substituir `auto_grade.py` por LLM pela sugestão analítica P10/P90 (`sugestao.py`, `G4`). Preservar exclusivamente `§0.3/§1.2` (`CR2 no_auto_bright`), `§2.1` (`ocio_manager.py` gerando `.cube` ACES sob demanda para `G3a`), `§1.4/§1.5/§1.7/§3.2` (facetas, continuidade, OTIO). |
| [`PLANO_MODERNIZACAO_ANALISES_IA_2026.md`](../Pesquisas/PLANO_MODERNIZACAO_ANALISES_IA_2026.md) | **Divergência severa com o código:** (1) declara SFace 128-d descontinuado e SCRFD+ArcFace ativo, mas `pipeline.py:45`, `face_engine.py:1,19,141,353` e `/api/faces/*` continuam em YuNet+SFace 128-d e `local_backend.py` cai silenciosamente em Sobel+histograma 512-d; (2) cita 19 prompts vs. **20 reais** no `PROMPT_REGISTRY`, deixando `photo_vision` e `triage_batch_title` como prompts mortos; (3) tabelas `dialogue_utterance`/`dialogue_word` nunca são gravadas; (4) Laya em sombra marcou `2/23` e `3/20`; (5) Canary (`1.5x` CPU + loop), Nemotron (4 falantes em 2) e SenseVoice (sem PT) falharam nos pilotos. |
| [`PLANO_EMBEDDINGGEMMA2.md`](./PLANO_EMBEDDINGGEMMA2.md) + branch `fgc/vigorous-boyd-f45fbc` | Branch já incorporada na `main` (apenas docs + fixes antigos, zero código de Gemma 2). Modelo FP32 pesado deve ser reavaliado frente a **`jinqiu193/trace` (`EmbeddingGemma 2 int8 ONNX`)** quando entrar essa onda. |
| [`PLANO_TEMA_NEUTRO.md`](./PLANO_TEMA_NEUTRO.md) | Cabeçalho aponta branch antigo; código usa `--t-surface-0..4`, `--fs-4..--fs-32`, `localStorage["capiau.themeState"]` e 5 fontes (não `--surface-0..4` / `BroadcastChannel`). Faltam fontes no Canvas 2D (`timelineRenderer.js`) e `--space-scale` na UI. |
| [`PROPOSTA_BUSCA_OBJETOS.md`](../propostas/PROPOSTA_BUSCA_OBJETOS.md) & [`PLANO_IMPLEMENTACAO.md`](./PLANO_IMPLEMENTACAO.md) | Cita taxonomia antiga (`obra` vs `cena`, 9 chaves) e burst `0.93` (atual: `0.80/10`); nada do roteador `buscar_objeto`/`groundingSearchRequested` foi conectado. |
| [`08_plano_sequencia.md`](../agentes/proximos_chats/08_plano_sequencia.md) | Diz "nada commitado", mas os 5 scripts offline já estão na `main`; falta integração com pipeline/SQLite/timeline. |
| Docs após 29/10 ([`AUDITORIA_DOCUMENTACAO_2026-10-29.md`](../dev/AUDITORIA_DOCUMENTACAO_2026-10-29.md)) | Parte já resolvida (`Dockerfile` `git`, reorganização `docs/`, workflows), porém pós-merge restaram divergências: `README.md` vs `wiki/02` e `wiki/16` (ainda mencionam Dockerfile pendente e `--reload`), `.gitignore:53-55` ainda ignora `docs/PLANO_*.md`/`docs/Pesquisas/`, e `src/vision/face_pipeline.py:7` ainda documenta Tier 0 como YuNet+SFace. |

---

### 1.3 Bugs Ativos e Lacunas Críticas Encontradas no Código (`7e82b92` → status em `2cac41f`)

1. **Sequência Fantasma & Chat Agente (`D1–D6` 100% abertos + bug novo de bypass):**
   * **Bypass novo (`chat_agent.py:2275`):** `SET_AV_OFFSET` e `ADD_EFFECT` não constam na lista que ativa `is_preview = True`; se chamados sozinhos, aplicam edição sem confirmação.
   * **Abertos:** `D1` hit-test só na pista `"ai"` (`timelineInteraction.js:582-613`); `D2` `final_cuts`/`shadow_cuts` quebrados no front por incompatibilidade `in` vs `in_s` (`NaN`) e `suggestions_output = []`; `D3` `populateRoughCutMarkers` nunca chamado por `chat.js`; `D4` fallback `"V1"` vs `"V2"`; `D5` corte offline silencioso; `D6` fotos/textos/mattes perdem campos em `api.js:640`, `TimelineAISuggestClip` e `TimelineShadowCopy`.
2. **Paridade Player × Export (`17/17` defeitos HyperFrames abertos em `7e82b92` + bug novo):**
   * **Já resolvidos no Estágio 0B/0C:** ramo `video_dip_white` (`4b5c023`), export 1 frame a menos (`ead9c01`), EQ `highpass`/`bass`/`treble` + mono `−3 dB` (`9972298`), desfoque de clipe `gblur` (`dbfddf3`), `otio_export.py` `LinearTimeWarp` (`945b843`), CORS `*` (`44077f0`), textos/refs `requirements-opcional.txt` + `sherpa-onnx` no `requirements.txt` + preflight real Edge/Chrome (`2e57224`).
   * **Já resolvidos no Estágio 1C (`11efef5`, `3fe1d6b`, `916cf27`, `da91a0c`):** pacote completo `src/navegador/` (`D1 E0–E3`) com migração bit-a-bit de `titulos.py`/`execucao.py`/`fidelidade.py` e abort imediato no cancelamento, emissão de `Video Receipts` (`recibo.py`) e suíte de regressão `Frente B Nível 1` (`tests/render_regressao/`, 18 cenários `FFV1 + PCM s16le`, com `REVERSO_UM_QUADRO` e `HD_SEM_ETIQUETA_BT709` isolados em `xfail(strict=True)` para os Estágios `2C` e `4A`).
   * **Já resolvidos no Estágio 2C (`0fbef6a`, `b4d30b5`):** composição de 3+ pistas de vídeo no Program (Defeito #8), reverso alinhado em `out - 1` frame com remoção do `xfail` `REVERSO_UM_QUADRO` (Defeito #6) + paridade `filtros_crop_em_fit`.
   * **Ainda abertos:** HD sem `bt709` e conversão RGBA sem `in_color_matrix=bt709`/`gbrp` (`4A`); compressor `knee=8` vs `"2,1 dB"` (`2B`); curva `"bezier"` não registrada (`decisão adiada`); `SRT/VTT` preso no JS morto (`4B`).
3. **NLE / UI & Segurança (`SEC`):**
   * **Já resolvidos no Estágio 0A/0C/2C:** arraste das alças em modo manual (`player.js:6820-6823`), `#btn-seq-settings-program` (`main.js:3308`) e trava par-a-par de Crop `<= 90%` (`ae252e0`); sanitização XSS `SEC-03` em `timelineInteraction.js` e `chat.js` (`1c4848a`); `#adj-volume-slider` alinhado a `0–100%` (`1aa393e`, até o `2B` habilitar ganho via `audioCadeia.js`).
4. **Banco, Sync, Busca & Ambiente (`DATA` / `P0-P3`):**
   * **Já resolvidos no Estágio 0C/1B:** coluna `face.embedding` no `CREATE TABLE face` (`8cc01fa`); `--reload` fora do padrão nos scripts `.ps1`/Dockerfile/compose (`44077f0`); `sync.py` (30 tabelas, v2 de `sequence_json`, `proxy_photo_{id}.webp`, sem mutação `_imp_` e outbox Qdrant em `d4957d1`); `eval()` em `ffmpeg.py:62` e caminhos `F:/` hardcoded (`98656c7`).
   * **Ainda abertos:** `rag.py:205,234,288` faz `LIKE '%query inteira%'` para rostos/falantes (`5A`); `semantic.py:513` limita visão a `limit=100` sem paginação (`5A`); `s3_service.py` sem `endpoint_url` R2 (`7A`); `src/services/task_manager.py` citado em planos antigos não existe (real: `src/core/tasks.py`).

---

## 2. O que Entra das Novas IAs (e o que Fica Fora / Adiado)

* **Entra de forma prioritária (Estágios 1–4):**
  * **Arquitetura MCP Anti-Lock (5 Harnesses):** registro único de ferramentas tipadas (`src/tools/`, Pydantic, inspirado em *OpenReel/FilmCraft*) + **MCP Streamable HTTP (`/mcp`)** dentro do FastAPI (evitando o lock de arquivo do Qdrant embutido quando a GUI está aberta) + `stdio_bridge` fino + configs prontas para **Claude Code**, **Antigravity**, **Hermes Agent**, **Cursor** e **Gemini CLI**.
  * **UX de IA na Edição:** leitura do playhead/seleção (`WeftCut`), `preview_compare` + aba **Changes** (`CutVoke`), Undo atômico por turno da IA, **Frente H** de revisão de títulos (`HyperFrames`), contratos entre `TIMELINE_PERSONAS` (**MASS**) e contratos **MCP Inspector / `@vexyo/core`**.
  * **Índice de Sequência (`Sequence Index`):** painel tabular filtrável sobre a fachada `TIMELINE_STATE` + export CSV + salto para o corte (`2A` concluído; evolução futura em 5 ondas acoplada aos Estágios `2B–5E` detalhada em [`PLANO_INDICE_SEQUENCIA_EVOLUCAO.md`](./PLANO_INDICE_SEQUENCIA_EVOLUCAO.md)).
  * **Disciplina e pós-checagem de Render:** **Video Receipts** (`Kinocut`) + pré-checagem/pós-validação **`proofcut`** (frames, duração, LUFS, conferência opcional de falas no MP4 final) + **smart cut** (`ffmpeg-skill`) em cortes sem efeitos.
* **Entra nos Estágios 5–6 (Inteligência & Conhecimento do Acervo):**
  * **`VideoSeek` pré-recorte de barras pretas estáticas** antes do CLIP/dHash (quick win para verticais/letterbox).
  * **`PP-OCRv6` via `RapidOCR 3.9` (CPU)** persistido em SQLite (claquete 2–3 fps nos 5s iniciais/finais → vínculo automático de cena) + compilação cacheada por hash de **`visual_memory.json`/`visual_memory.md`**.
  * **`Capitularização Multimodal`:** tabela dedicada `media_chapter` + markers persistentes/OTIO/`PySceneDetect save-chapters`.
  * **5 Visualizações Operacionais** (em duas sub-ondas: *Swimlane, Treemap, PCA+t-SNE* com `/api/media/similar-batch` já no `.venv`; *Matriz Cena×Material* e *Storyline* após `scene_media` + vínculo personagem↔pessoa).
  * **`Grafo de Decisões + talho-bench`:** acoplado a `system1_decisao` (estendendo por beat/segmento) + HMM/Viterbi + **MASS** torneio Bradley–Terry; nenhuma decisão automática de descarte antes de calibrar no `talho-bench`.
  * **`DeepFilterNet 3 ONNX`** e **`sherpa-onnx fa-models` / `VoxLock`** após benchmark local A/B.
* **Entra da triagem da pesquisa de mercado de 19/08 (MAM / PBCore / Forscene / CatDV) — acréscimo de 01/12/2026, todos com Fase 0 obrigatória de pesquisa + perguntas** ([`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md)):
  * **Central de Exportação (`4E`):** aba própria com fila que não trava a edição + "Adicionar à fila" no botão direito do intervalo IN/OUT; recebe todos os formatos (vídeo, `.otio`/`.xml`/`.edl`, legendas, `.zip`, CSVs, catálogo).
  * **Campos de Catálogo Personalizados (`5F`, inspirado no CatDV):** direitos, autorização de imagem, local, nota — por clipe ou por trecho, com filtro na busca.
  * **Roteiro de Papel (`4F`, inspirado na Forscene):** juntar falas de várias entrevistas num documento, reordenar e enviar a uma sequência (a inserção por fala/palavras de uma entrevista já existe em `panels.js`).
  * **Catálogo Exportável CSV + PBCore (`5G`):** mapeador de saída dentro da Central de Exportação, sem tabelas `pbcore_*`.
  * **Limpeza de Fala (`3D`):** propostas de corte de silêncio/hesitação/repetição na timeline clone, sem violar a regra da casa contra corte automático (`audio_cloud.py`).
* **Adiado / Condicionado / Descartado:**
  * **Descartado:** `RNNoise` no caminho offline (`gtcrn` RTF 0.28 já supre preview em CPU); auto-ducking WebAudio ao vivo (`Frente F` substitui); Obsidian como substituto da busca vetorial global (só para grafo curado após migrar `CHECK` da tabela `relation`); da pesquisa de 19/08: **WebCodecs** e **Jina CLIP v2** (adiados), **Grounding DINO / Florence-2**, **EBUCore** e tabelas `pbcore_*` no banco (descartados) — motivos em [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) §7.
  * **Aguarda decisão de design / banco de casa:** **Onda Lateral da Biblioteca** (20 perguntas abertas + regra *painel nunca cobre outro*), **`E1.T9` + ~506 vídeos + APIs pagas** (dependem do banco de casa/chaves).
  * **Estágio 7 / Sob demanda:** `PLANO_NUVEM.md` completo (`NUV.2..NUV.63`), `Editorial DNA` (`src/patterns/`), `Micro-Renders Híbridos + GPU BYOK/UEG + Blender MCP`, e satélites (B-roll multi-fonte, proxies Wi-Fi de set, Lumi-4B/needle2, ponte Resolve, MAM CriaLab).

---

## 3. Ordem Lógica Unificada (Estágios 0 a 7)

> Lógica da sequência: **(0) Colher Quick Wins fáceis + estancar bugs ativos** → **(1) Criar a base segura sem retrabalho (`TIMELINE_STATE` por instância + Sync/Segurança mínima + Regressão Nível 1)** → **(2) Fechar Ferramentas NLE** → **(3) Entregar MCP Multi-Harness + Sequência Fantasma** → **(4) Cor Técnica + Legendas + Parakeet/Proofcut** → **(5) Busca + OCR + Visualizações + Capítulos** → **(6) Decisão IA + Cor Criativa + WAAPI** → **(7) Nuvem + GPU Híbrida + Ecossistema.**

### Estágio 0 — Quick Wins Imediatos & Estancamento (3–5 dias) — ✅ CONCLUÍDO
> Roteiro cirúrgico executado a partir de [`09_quick_wins_estagio_0.md`](../agentes/proximos_chats/09_quick_wins_estagio_0.md) (100% livre de decisões pendentes).
1. **Estágio 0A — Quick Wins UI/NLE (~1–1,5 d) — ✅ CONCLUÍDO (`ae252e0`, `a59fc02`):**
   * Corrigir bug do arraste das alças em modo manual (`player.js:6820-6823`, não chamar `refreshClipInspector()` no `mousemove`).
   * Corrigir botão Configurações da Sequência com Inspetor recolhido (`main.js:3308` → `expandInspectorPanel()`).
   * Travar Crop em `left+right <= 90` e `top+bottom <= 90` (`timelineInteraction.js:6503-6511, 11242-11288`).
   * Micro-ajustes Drag & Dock/HTML (`DOCK.3, 4, 5, 9, 15, 31, 33`, `panel.html`/`panel-group.html` `styles.css?v=94`).
   * `syncProgramViewport()` no início de `syncVideoToPlayhead()`; `fps/width/height` no `TIMELINE_HISTORY._capture/_restore`; unificar bloco triplicado de auto-config do 1º clipe. *(Obs.: `--space-scale` na `AppearanceWindow` ficou adiado para decisão futura via HTML explicativo.)*
   * **Task 22 (Color Labels)** (~1 d): 8 cores no clipe + menu de contexto + renderer + `autoteste_color_labels.mjs` (incluindo fix de clipping no submenu em `a59fc02`).
2. **Estágio 0B — Quick Wins Render / Paridade Fila 0 (~1,5 d) — ✅ CONCLUÍDO (`9972298`, `ead9c01`, `4b5c023`, `dbfddf3`, `945b843`):**
   * `Frente A Etapa 0`: EQ `highpass width=1.122018`, shelves `width=0.5`, e `pan=stereo|c0=c0|c1=c0` em mono (`grafo_audio.py:407-413, 884`).
   * Export 1 frame a menos (`comando.py:717`) + validar com `ffprobe -count_frames`.
   * Implementar ramo **`video_dip_white`** em `grafo_video.py:536-658`.
   * Alinhar desfoque de clipe (`cor.py:229`) a `FATOR_SIGMA_DESFOQUE = 1.05, steps=4` (`titulos.py:65-66`).
   * `otio_export.py:230-299`: suporte a velocidade constante (`LinearTimeWarp`). *(Obs.: alinhamento de curva `"bezier"` vs `"s_curve"` foi movido para decisão futura via HTML explicativo antes da Frente F / Regressão Nível 1.)*
3. **Estágio 0C — Higiene Operacional, Segurança Básica & Schema (~1–2 d) — ✅ CONCLUÍDO (`44077f0`, `1c4848a`, `8cc01fa`, `2e57224`, `a1dc7b2`):**
   * CORS local em `server.py:66-72`; remover `--reload` padrão de `scripts/launch_capiau.ps1:83`, `scripts/run-local.ps1:35`, `Dockerfile:60` e `docker-compose.yml:8-9`.
   * Escapar HTML no chat/timelines (`chat.js:406-408, 732-775` e `timelineInteraction.js:13608+`, `SEC-03`).
   * Adicionar `face.embedding` ao `CREATE TABLE face` (`schema.py:108-127`).
   * Limpar chaves mortas de `proximos_chats/02` e conectar `hardware.ai_device`; corrigir falsos textos/imports (`settings_registry.py:170`, `modelos_locais.py:224`, `titulos.py:76-78`, declarar `pypdf`, `sherpa-onnx`, `soundfile`, `pytest`, `syrupy` no `requirements.txt`).
   * Alinhar `.gitignore:53-55`, `wiki/02`, `wiki/16` e docstring de `face_pipeline.py:7`.

---

### Estágio 1 — Fundação Arquitetural Sem Retrabalho (~2–3 semanas) — ✅ 100% CONCLUÍDO (1A, 1B e 1C)
1. **Estágio 1A — Estado da Timeline por Instância com Fachada Compatível (~1,5–2 sem) — ✅ CONCLUÍDO (`5e05296`):**
   * Extrair classe/fábrica `TimelineSequenceState` (`cuts`, `tracks`, `transitions`, `markers`, `ghostTrack`, `fps/width/height`, `in/out`, `playheadFrame`, `history` próprio + invariante A/V).
   * Manter `TIMELINE_STATE`, `TIMELINE_HISTORY` e `STATE.activeTimelineCuts` como **fachada/proxy** para a sequência ativa — preserva os `44` autotestes e as `1.555` referências em `21` arquivos enquanto destrava **Task 25 (Abas)**, **edição da IA/MCP diretamente em timeline "clone" / múltiplas sequências fantasmas**, **Undo por turno de IA** e **motor headless**.
2. **Estágio 1B — Saneamento Crítico de Segurança & Banco (`DATA-01`, `SEC-01/02`, `NUV.43`) (~4–5 d) — ✅ CONCLUÍDO (`98656c7`, `5561def`, `d4957d1`, `4678990`, `6b17c9c`):**
   * Bind `127.0.0.1` por padrão + Bearer/token local para endpoints de sistema (ingest de path, install insightface, LLM/S3/settings) + montagem `/cache` respeitando `CONFIG.CACHE_DIR` (`server.py:167-169`) + ZIPs temporários fora de `EXPORTS_DIR`.
   * Streaming e limites contra DoS/zip-bomb em uploads (`media.py:768-794`, `projects.py:126-145, 173-188`, `narrative.py:577-594`).
   * Consertar `sync.py`: incluir todas as **30 tabelas**, corrigir leitura v2 de `sequence_json` (`:206-213`), usar `proxy_photo_{id}.webp`, parar de mutar hash (`_imp_`), copiar arquivos antes do commit mapeando novos IDs, e não engolir erros do Qdrant.
   * Adicionar `PRAGMA user_version` (`NUV.43`), `WAL + timeout` também em `db/operations.py:13-20`, remover `eval()` (`ffmpeg.py:62`) e caminhos `F:/` hardcoded (`audio_*.py`).
3. **Estágio 1C — Rede de Segurança de Render: `Frente B` (Nível 1) + `Frente D1` (E0–E3) + `Video Receipts` (~1,5–2 sem) — ✅ CONCLUÍDO (`11efef5`, `3fe1d6b`, `916cf27`, `da91a0c`):**
   * ✅ **`Frente D1 E0–E3` concluída (`11efef5`, `3fe1d6b`):** pacote `src/navegador/` (`servidor.py` `127.0.0.1`, `lancador.py` com `--proxy-bypass-list`, `diagnostico.py` em `16,24 ms`, `orfaos.py` + `Navegador.abortar()`), migração de `titulos.py`, `execucao.py` e `fidelidade.py` com paridade bit-a-bit (`tests/test_render_titulos_regressao.py`).
   * ✅ **`Video Receipts` & `Frente B Nível 1` concluídos (`916cf27`, `da91a0c`):** recibo `<destino>.receipt.json` em `src/export/video_render/recibo.py` + `GET /api/timeline/{id}/render/ultimo`; suíte `tests/render_regressao/` (`FFV1 + PCM s16le`, mídias sintéticas 11 bits, oráculos NumPy, referências douradas e 18 cenários, com `REVERSO_UM_QUADRO` e `HD_SEM_ETIQUETA_BT709` isolados em `xfail(strict=True)` para `2C` e `4A`).

---

### Estágio 2 — Prioridade 1: Ferramentas NLE Restantes & Fluxo de Áudio/Sequência — 🟡 EM ANDAMENTO (2A concluído)
1. **Estágio 2A — Índice de Sequência (*Sequence Index*) — ✅ CONCLUÍDO (`2cac41f`):**
   * Nova aba nativa `"Índice"` (`tabpanel-index` em `tabPanels.js` / `dockModel.js` / `workspaceManager.js`), alimentada somente leitura via fachada `TIMELINE_STATE` (`src/ui/js/sequenceIndex.js`: clipes, mídias offline, *flash frames* `<= 5f`, trilhas mutadas/ocultas, clipes desativados, dessincronia A/V, transições e marcadores), com busca e filtros combinados, salto direto ao corte, modo *Seguir agulha*, destaque em janela própria, layout `@container seq-index` e exportação CSV + `tests/autoteste_sequence_index.mjs`.
   * *Correção lateral achada no teste da Onda I:* a aba direita salva voltou a reabrir certa ao recarregar e o cabeçalho do Painel Lateral/Biblioteca acompanha a aba ativa (`c645973` + `12214c1`, merge `8f12ef0`; `main.js` + `tabPanels.js`).
   * **Onda I / `2A.2` — ✅ ENTREGUE (`acb8198`, na `main`):** micro-gaps, *through edits*, *duplicate frames*, mismatch FPS/resolução, `fora_do_projeto`, seleção múltipla + ações em lote (1 Undo), marcadores *To-Do*, revisão de títulos e somatório de duração — ver [`PLANO_INDICE_SEQUENCIA_EVOLUCAO.md`](./PLANO_INDICE_SEQUENCIA_EVOLUCAO.md).
2. **Estágio 2B — Áudio Completo com Paridade (`Frente A` + `Task 19` + `Task 20` + `Task 21`) (~2,5–3 sem):**
   * **`Frente A` Etapa 1:** extrair `audioCadeia.js` de `player.js:5684+`.
   * **Task 19 (VU Meter `#program-audio-meter`):** acoplar `AnalyserNode` à saída agregada do `AudioContext` único em `audioCadeia.js` (zero conflito de `createMediaElementSource`).
   * **`Frente A` Etapas 2–7:** gate/compressor em `OfflineAudioContext` via `src/navegador/` + null tests na Frente B + reescrever `fidelidade.py:47-60`.
   * **Task 20 = `Frente F` (F0–F3):** `automacaoFaixa.js`/`automacao.py`, borracha de volume em `clip.keyframes.volume` + `Ctrl+Clique` na waveform + soma plana/`asetnsamples=256` no FFmpeg.
   * **Task 21 = `Frente F` (F4–F5):** auto-ducking determinístico por `transcript` / `silencedetect` gerando pontos editáveis + `keyframes_meta.volume` + nivelador em faixa separada.
   * **Offline Denoise:** acoplar trava impedindo auto-denoise em `trilha/ambiente/efeito/room_tone`; benchmark opcional A/B de **DeepFilterNet 3 ONNX** vs `dpdfnet` no `audio_denoise.py`.
   * **Gancho Índice (Onda II / `2B-idx`):** iniciar `POST /api/timeline/index-enrich` (`audio`) com alertas `CLIPPING` / `SALTO LUFS` / `FALA SEM TRAT.` e preset `Music Cue Sheet (.csv)` ([`PLANO_INDICE_SEQUENCIA_EVOLUCAO.md`](./PLANO_INDICE_SEQUENCIA_EVOLUCAO.md)).
3. **Estágio 2C — Paridade de Viewport & Multi-Track no Player (~3–4 d) — ✅ CONCLUÍDO (`0fbef6a..712f51f`):**
   * ✅ **Defeito #8 e Defeito #6 fechados:** composição dinâmica de N pistas de vídeo visíveis com pools expansíveis (`player.js`, `renderCache.js`), reverso em `out - 1` frame com fila de `_pendingSeekTarget` e remoção do `xfail` `REVERSO_UM_QUADRO`.
   * ✅ **Viewport, Crop & Volume:** consolidado `computeContentRect()` / `normalizeCropInset()` + paridade backend `filtros_crop_em_fit` (`geometria.py`, `grafo_video.py`), `#adj-volume-slider` alinhado a `0–100%`, `autoteste_2c_viewport_multitrack_reverso.mjs` e guia de evidência UI em [`GUIA_TESTES_EVIDENCIA_UI_E_WEBMCP.md`](../GUIA_TESTES_EVIDENCIA_UI_E_WEBMCP.md).
4. **Estágio 2D — Task 25: Múltiplas Timelines em Abas (~1 sem):**
   * Sobre o `TimelineSequenceState` do Estágio 1A: migrar `timeline` → múltiplas `sequence`s por projeto no SQLite, UI de abas de sequência, autosave isolado por aba, base para **timelines "clone" / múltiplas sequências fantasmas da IA** e invalidação/escopo de `renderCache.js` e `player.js`.
5. **Estágio 2E *(Opcional pós-decisões de design)* — Onda Lateral da Biblioteca:**
   * Implementar apenas após decidir com base no HTML interativo (`onda-lateral.html`, 20 perguntas), restrita à coluna barra esquerda de `panelRail.js` sem violar sobreposição.

---

### Estágio 3 — Prioridade 2: MCP Multi-Harness, Registro Único de Ferramentas & Sequência Fantasma — 🟡 EM ANDAMENTO (`3A + 3A-web` concluído; próximo: `3B` no Trem 3 pós-Gate `H3` + `2D`)
1. **Estágio 3A + 3A-web — Registro Único, Servidor MCP Multi-Harness & WebMCP — ✅ CONCLUÍDO (`1f829cb`, `c928eea`, `615a5a3`):**
   * Criado **`src/tools/`** como registro único Pydantic (`17` tools de chat interno, MCP `lite=10` e `full=29`) compartilhado por **UI, Chat interno, REST e MCP** (eliminando imports privados em `chat_agent.py`), servidor **MCP Streamable HTTP (`/mcp`)** embutido no FastAPI sem conflito de lock do Qdrant, **`src/mcp/stdio_bridge.py`** com **6** templates (`Claude Code`, `Antigravity`, `Hermes Agent`, `Cursor`, `Gemini CLI`, `dsh`), WebMCP client-side (`src/ui/js/webmcp.js`) e ponte SSE/ACK para aba única em foco (`nle_live_*`).
2. **Estágio 3B — Diretriz de Timeline "Clone", `D1–D6`, Bypass & UX de Revisão (`WeftCut` / `CutVoke` / `Frente H`) (~1–1,5 sem) *(Próximo passo do Estágio 3 após Gate `H3` + `2D`)*:**
   * **Diretriz definida pelo usuário:** a IA/MCP poderá editar **diretamente em uma timeline "clone"** isolada (com suporte a **múltiplas sequências fantasmas / clones** ou outro sistema de comparação/decisão na hora sobre `TimelineSequenceState` do Estágio 1A + Task 25), com validação do desenho fino de UX via **HTML explicativo** antes de iniciar os Estágios 1A/3B.
   * Corrigir `D1` (hit-test em todas as pistas para `INSERT`/`REPLACE`), `D2` (`suggestions_output`, conversão `in_s`→frames, **adicionar `SET_AV_OFFSET` e `ADD_EFFECT` ao gate `is_preview`**), `D3` (`populateRoughCutMarkers`), `D4` (`V2` padrão), `D5` (aviso claro offline), `D6` (`photo_id`/`type`/`kind` preservados fim a fim).
   * Expor `get_editor_state` (playhead/seleção/aba ou clone ativo), `preview_compare` (comparar clone vs original ou antes/depois), aba/lista **Changes** e **Undo atômico por turno** usando o `TIMELINE_HISTORY` do Estágio 1A.
   * Implementar **Frente H (`E1–E4`)**: revisão visual pelo agente sobre frame/título renderizado via `D1` (`modelo.py` + `exportVideo.js` sem `innerHTML`).
   * **Gancho Índice (Onda III / `3B-idx`):** unificar a revisão **Changes / Diff da IA** dentro do Índice, expor tool MCP `get_sequence_index_alerts`, ativar **`PALAVRA CORTADA`** (`transcript`), **`ORIGINAL OFF`** no HD (preflight) e preset **`Roteiro Pós-Montagem (As-Broadcast)`** ([`PLANO_INDICE_SEQUENCIA_EVOLUCAO.md`](./PLANO_INDICE_SEQUENCIA_EVOLUCAO.md)).
3. **Estágio 3C — Contratos entre Personas, Prompts & Testes de Contrato MCP (~1 sem):**
   * Aplicar contratos estruturados entre `TIMELINE_PERSONAS` (`diretora → montadora → sound_designer`, padrão **MASS**); remover `_recusa_auphonic` hardcoded quando não pertinente; implementar **Style Skills** (`FireRed`).
   * Migrar `E4` + montar suíte de contrato **MCP Inspector** / **`@vexyo/core`** estendendo `tests/test_f1_chat_agent.py`.
4. **Estágio 3D — Limpeza de Fala como Ferramenta da Sequência Fantasma (~1 sem) *(novo em 01/12/2026; Fase 0 obrigatória)*:**
   * ⚠️ **Fase 0 obrigatória:** pesquisa (Descript, Text-Based Editing do Premiere, Auto-Editor, hesitações do PT-BR) + perguntas ao usuário **antes de codar** — ver [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) §6.
   * Tool em `src/tools/` que lê `transcript`/`dialogue_word` e **propõe** cortes de silêncio longo, hesitação e repetição **na timeline clone do `3B`**, revisados um a um via Changes/Undo; reaproveitar a detecção de silêncio da `Frente F` (`F4–F5`).
   * **Respeitar a regra da casa:** nenhum corte automático de silêncio/hesitação (`silence_cutter`/`filler_cutter` travados em `audio_cloud.py`); não é passo de cadeia de áudio. Depende de `3B` + `3C`; melhor após `4C` (`fa-models`).

---

### Estágio 4 — Cor Técnica, Legendas, ASR Local & Confiabilidade de Entrega
1. **Estágio 4A — Cor Técnica Unificada (`Frente G` G0–G2c + `OCIO §0.3/§1.2`) (~8–9 d) — 🟡 PARCIAL (`G0–G1b` ✅ `6005e77`; `G2a–G2c` + `CR2` no Trem 2 sobre schema `v2`):**
   * ✅ Medição no Edge (`G0`) + `bt709`/`in_color_matrix=bt709`/`gbrp` no master (`G1a`) + BSF nos proxies (`G1b` = `OCIO §1.1`) concluídos (`6005e77`).
   * *Restante no Trem 2:* `src/media/capacidades.py` (`G2a`) + função única `src/color/transformacao.py::filtro_entrada` (`G2b–G2c` HDR→SDR no proxy e master, usando `video.input_transform`/`proxy_transform_hash` e `lut` já preparados no Gate `H3` `13d5e7a`).
   * Expor `color.raw_auto_bright` em `settings_registry.py` + `no_auto_bright` em `image_processing.py:13, 34` (as 1.092 fotos `.CR2`).
   * **Gancho Índice (Onda IV / `4A-idx`):** seção `"color"` acendendo `LOG SEM COR` / `HDR→SDR` para clipes Log sem ajuste ([`PLANO_INDICE_SEQUENCIA_EVOLUCAO.md`](./PLANO_INDICE_SEQUENCIA_EVOLUCAO.md)).
2. **Estágio 4B — Legendas Profissionais (`Frente C` E0–E9) (~1 sem):**
   * Bloco `legenda`, quebra 42×2 / 17 cps, anti-alucinação, reescrita de `subtitles_export.py` + rota `/export/{srt|vtt|ass}` (eliminando JS cliente em `panels.js:2631`), modo karaokê via `D1`.
   * **Gancho Índice (Onda IV / `4B-idx`):** aba/filtro **Legendas** revisando quebras `> 42×2` e ritmo `> 17 cps` por teclado.
3. **Estágio 4C — Parakeet Local + Alinhamento Forçado (`Frente E` + `fa-models`) (~1 sem):**
   * `nvidia_parakeet` TDT v3 em subprocesso isolado `sherpa_worker.py` (cortes ~60 s ±5 s + **gate PT-BR M1..M14** obrigatório).
   * Explorar `sherpa-onnx fa-models` para realinhamento fino de legendas editadas e ducking (`F4`); decidir destino único das tabelas `dialogue_utterance`/`dialogue_word` vs `transcript`.
   * **Gancho Índice (Onda IV / `4C-idx`):** badge **`FALA SOBREPOSTA`** (`dialogue_utterance.is_overlapping`) e precisão em milissegundos para `PALAVRA CORTADA`.
4. **Estágio 4D — Verificação Pós-Render & Smart Cut (~4–5 d):**
   * Implementar checador **`proofcut`** pós-export (frames `nb_read_frames`, duração, LUFS/TP, conferência opcional por ASR).
   * Modo opcional de **smart cut** (`ffmpeg-skill`, re-encode só nas bordas do GOP) quando o trecho não tiver efeitos/velocidade/cor.
5. **Estágio 4E — Central de Exportação: Aba Própria + Fila sem Travar a Edição (~1,5–2 sem) *(novo em 01/12/2026; Fase 0 obrigatória)*:**
   * ⚠️ **Fase 0 obrigatória:** pesquisa (Media Encoder, Deliver/Render Queue do Resolve, Compressor, HandBrake) + **11 perguntas** ao usuário (aba no dock × espaço inteiro, jobs simultâneos, congelar sequência na fila, persistência, presets próprios, notificação, visual) **antes de codar** — ver [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) §2.
   * Substituir os modais soltos (`#btn-export-timeline`, `#btn-export-video` / `exportVideo.js`) por uma **aba Exportar** no dock com **fila de trabalhos** em segundo plano (reordenar, pausar, cancelar, sobreviver a reinício), reorganizando e redesenhando a exportação.
   * Reunir na aba todos os formatos: vídeo (render), `.otio`/`.xml`/`.edl`, legendas (`/export/{srt,vtt,ass}` do `4B`), projeto `.zip`, CSVs/presets do Índice e catálogo (`5G`); `proofcut` (`4D`) como etapa final do job.
   * Item **"Adicionar à fila de exportação"** no menu do botão direito do intervalo IN/OUT (`showRulerContextMenu` em `timelineInteraction.js`).
   * Hoje o backend recusa com `409` um segundo render da mesma timeline (`narrative.py`, `render_timeline_video`) e o `TASK_MANAGER` não tem fila persistente (`src/core/tasks.py`) — contrato do job definido pelo `T1` antes do fan-out.
6. **Estágio 4F — Roteiro de Papel entre Entrevistas (*Paper Edit*) (~1–1,5 sem) *(novo em 01/12/2026; Fase 0 obrigatória)*:**
   * ⚠️ **Fase 0 obrigatória:** pesquisa (Forscene/Blackbird, ScriptSync, Text-Based Editing do Premiere, Descript, Reduct, Trint) + perguntas ao usuário **antes de codar** — ver [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) §4.
   * Documento onde se juntam falas de **várias** entrevistas (busca textual no projeto), reordena e envia tudo a uma sequência em aba (`2D`). Parte do que já existe para **uma** entrevista: botão "Inserir fala na Timeline" e seleção de palavras com HUD em `panels.js` (`TIMELINE_STATE.insertSpeechCut`).
   * Depende de `4C` (destino único `transcript` × `dialogue_*`) e `2D`; é o caminho de ida do preset **Roteiro Pós-Montagem** (`3B-idx`), que faz a volta. Guardar como tipo de sequência exige Gate `H3` (`timeline.kind` só aceita `'sequence'`/`'ai_clone'`).

---

### Estágio 5 — Busca Híbrida, OCR Local, Conhecimento do Acervo & Visualizações Operacionais
1. **Estágio 5A — Saneamento de Busca, Prompts & Busca por Objetos (sem API paga) (~1–1,5 sem):**
   * Paginar `semantic.py:513` (`limit=100`); injetar `video.title` nos payloads Qdrant (`E2.D4`); reconstruir `capiau_images` local; pré-recorte de barras pretas estáticas (**`VideoSeek`**) antes do CLIP/dHash; corrigir `rag.py` (`LIKE` → tokens/entidades); resolver/limpar `photo_vision` e `triage_batch_title` no `PROMPT_REGISTRY`.
   * Entregar chips de facetas (`E2.D3-UI`), parser determinístico (`E4.A1`) + `intent_router.py` (`PROPOSTA_BUSCA_OBJETOS`) + `finalidade`/`vocabulario` estrutural em `pipeline.py` (`proximos_chats/03..04`).
   * **Gancho Índice (Onda V / `5A-idx`):** **Busca Semântica *dentro* da Sequência** e alerta de **Repetição Semântica** ([`PLANO_INDICE_SEQUENCIA_EVOLUCAO.md`](./PLANO_INDICE_SEQUENCIA_EVOLUCAO.md)).
2. **Estágio 5B — OCR Local (`PP-OCRv6`) + `visual_memory` Cacheado (~1 sem):**
   * Instalar `rapidocr_onnxruntime` (CPU, Apache-2.0): detector `tiny` + reconhecedor `small` + `dHash` + varredura de claquete (2–3 fps nos 5s iniciais/finais) gravados **primeiro no SQLite** (`video_keyframe`/`video_ocr`) e só depois no Qdrant.
   * Alimentar vínculo automático `scene_id` (`Chat 05`) + compilador cacheado por hash de estado (`visual_memory.json`/`visual_memory.md`) para leitura direta pelo MCP.
3. **Estágio 5C — Capitularização Multimodal & Cobertura de Roteiro (~1 sem):**
   * Criar tabela dedicada `media_chapter` (silêncio + speaker + queda MiniLM + salto visual CLIP + TF-IDF local + título curto LLM) com persistência de markers, export OTIO e `PySceneDetect save-chapters` / FFmetadata.
   * Criar tabela **`scene_media`** (`P3`) + chaves estáveis de `scene` + relatório de cobertura.
   * **Gancho Índice (Onda V / `5C-idx`):** coluna **Cena / Capítulo**, alerta **"Cenas sem cobertura"** e diagnóstico de **Ritmo Visual / *Jump Cuts*** (`shot_scale` + `motion_label`).
4. **Estágio 5D — 5 Visualizações Operacionais & Knowledge/Evidence Graph (~1,5–2 sem):**
   * *Sub-onda imediata:* **Swimlane Temporal**, **Treemap Categoria × Confiança**, **Mapa 2D CLIP (`PCA+t-SNE`)** usando `/api/media/similar-batch` (`media.py:503`) com cache invalidado em `/api/search/reindex`.
   * *Sub-onda pós-`scene_media` + vínculo personagem↔pessoa:* **Matriz Cena × Material** e **Storyline / Arc Diagram**.
   * Migrar tabela `relation` (`schema.py:363-373`) removendo `CHECK` restritivo apenas para destravar **Evidence/Knowledge Graph** (e sync curado opcional com Obsidian).
5. **Estágio 5E — Embeddings Int8, ArcFace Real & Separação de Falantes (quando priorizar):**
   * Testar **`jinqiu193/trace` (`EmbeddingGemma 2 int8 ONNX`)** como evolução realista de `PLANO_EMBEDDINGGEMMA2.md`.
   * Migrar de fato `pipeline.py`/`face_engine.py`/`local_backend.py` de SFace 128-d (e fallback Sobel) para **SCRFD + ArcFace 512-d** real (`FaceService` / `faces.py`).
   * Avaliar **`VoxLock`** para entrevistas com sobreposição severa de vozes.
   * **Gancho Índice (Onda V / `5E-idx`):** sub-visão **Pessoas no Corte & Tempo de Tela**, badge **`ROSTO SEM NOME`** e preset **`Planilha de Elenco e Direitos de Imagem (.csv)`** ([`PLANO_INDICE_SEQUENCIA_EVOLUCAO.md`](./PLANO_INDICE_SEQUENCIA_EVOLUCAO.md)).
6. **Estágio 5F — Campos de Catálogo Personalizados (estilo CatDV) (~1,5 sem) *(novo em 01/12/2026; Fase 0 obrigatória)*:**
   * ⚠️ **Fase 0 obrigatória:** pesquisa (CatDV, iconik, Frame.io, metadados XMP do Premiere/Resolve, nomes Dublin Core/PBCore, modelo de armazenamento) + perguntas ao usuário **antes de codar** — ver [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) §3.
   * Campos criados pelo usuário (direitos, autorização de imagem, local, estrelas…) por clipe ou por trecho, editáveis no inspetor, na biblioteca e em lote, com filtro em `searchParser.js` e tools MCP de leitura/escrita; hoje `video`/`photo` só têm campos fixos.
   * **Gate `H3` na `main` (`SCHEMA_VERSION = 3`)**, de preferência o **mesmo Gate** de `video_ocr` (`5B`) e `media_chapter`/`scene_media` (`5C`); `sync.py` leva as tabelas novas. Os campos de direitos alimentam o Clearance do `5E-idx`.
7. **Estágio 5G — Catálogo Exportável CSV + PBCore (~3–5 d) *(novo em 01/12/2026; Fase 0 obrigatória)*:**
   * ⚠️ **Fase 0 obrigatória:** pesquisa (XSD oficial do PBCore, o que instituições brasileiras pedem, Dublin Core) + perguntas ao usuário **antes de codar** — ver [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) §5.
   * Mapeador de saída em `src/export/` (projeto → Collection; metadados e direitos do `5F` → Asset; dados técnicos → Instantiation/Essence; temas e trechos → Part), validado contra o XSD, entregue como **formato dentro da Central de Exportação (`4E`)**, nunca como botão solto. **Sem tabelas `pbcore_*` no banco.** Depende de `4E` + `5F`.

---

### Estágio 6 — Qualidade de Decisão IA, Cor Criativa, HTML WAAPI & Rodada Casa (`E1.T9`)
1. **Estágio 6A — Grafo de Decisões Calibradas + `talho-bench` + Otimização de Prompts (`MASS`):**
   * Estender `system1_decisao` para granulação por *beat* (`segment_id` / janela temporal) → validar portões determinísticos e modelos locais no **`talho-bench`** antes de habilitar fan-out / HMM + Viterbi (`RoughCut`).
   * Laço offline de otimização no `PROMPT_REGISTRY` com feedback humano de triagem + torneio **Bradley–Terry** para nomeação de temas/títulos.
2. **Estágio 6B — Cor Criativa (`Frente G` G3–G6 + `OCIO §2.1`) + Facetas de Cor (`§1.4/§1.5/§1.7`):**
   * `.cube` + LUT técnica no proxy (`G3`) → `sugestao.py` analítica P10/P90 (`G4`) → curvas PCHIP `lut1d`+SVG + `temperature`/`tint` (`G5`) → `ocio_manager.py` sob demanda gerando `.cube` ACES para `G3a` → WebGL2 após gate (`G6`) + `lighting.py`/`continuidade.py`/`otio` de cor.
3. **Estágio 6C — Composições HTML WAAPI (`Frente D2`), Rampas de Áudio (`F6–F8`), Regressão Nível 2 & Dock F6:**
   * Composições animadas WAAPI (sem GSAP), detecção de batidas numpy + rampa `rate`, comparação Program DOM × Export (`B` Nível 2), Window Management API + FLIP + teclado/a11y (`HANDOFF_JANELAS_DRAG_DOCK` F6).
4. **Estágio 6D — Execução Pós-`E1.T9` (quando tiver Banco de Casa + APIs):**
   * Conciliar banco local vs casa (`E1.T9`), concluir triagem ~506 vídeos + `E1.T10`, calibrar PANNs e `visao_calibrar`, testes pagos `DINO-X`/`Jev`, integrar `08_plano_sequencia` ao banco e preencher `06_gabaritos_avaliacao.md`.

---

### Estágio 7 — Nuvem Completa, Aprendizado Editorial, GPU Híbrida & Satélites (Sob Demanda)
1. **Estágio 7A — `PLANO_NUVEM.md` (`NUV.2..NUV.63`):** vault AES-256-GCM (DPAPI/Keychain) para chaves de API, `s3_service.py` para Cloudflare R2 (presigned URLs/ETags/sem bloqueio `"originals"`), backup incremental criptografado + restore, worker resiliente via WebSocket.
2. **Estágio 7B — `Editorial DNA` (`src/patterns/`):** registro de *deltas* entre sugestão da IA e corte final humano com isolamento `Projeto → Estilo → Editor` e evolução em 5 níveis até Rough Cut adaptativo.
3. **Estágio 7C — Micro-Renders Híbridos, GPU na Nuvem (BYOK + UEG) & Blender MCP:** recorte GOP exato da fonte comprimida (`SHA-256`), probe de 10 MB + microbenchmark 8–16 frames, UI Topaz-like + Cloudflare R2 (egress zero), worker container BYOK (RunPod/Modal/Vast) ou cluster UEG; catálogo em duas vias (permissiva vs NC isolada com aviso); `blender-mcp` para geração de cena em container efêmero; trava ética *Archival Producers Alliance*.
4. **Estágio 7D — Ecossistema Satélite:** busca multi-fonte B-roll (`yt-dlp`, Internet Archive, Pexels, Loki + anonimização), proxies Wi-Fi em set, roteamento local UEG (`Lumi-4B` / `needle2`), ponte `DaVinci Resolve Free`, integração `MAM CriaLab` / `CapIAu-play` / `Communicator Set`.

---

## 4. Lista Resumida Mestre (Mapa de Ligação com Todos os Planos Detalhados)

| Estágio | Bloco / Frente Resumida | Status Atual (`main` @ `2cac41f`) | Planos Detalhados de Origem | Nota Obrigatória ao Refazer o Plano do Bloco |
|---|---|---|---|---|
| **0A** | Bug alças manual, botão Seq Settings, Crop ≤90%, Dock micro-fixes, Color Labels (**Task 22**) *(sem `--space-scale`)* | ✅ Concluído (`ae252e0`, `a59fc02`) | [`09_quick_wins_estagio_0.md`](../agentes/proximos_chats/09_quick_wins_estagio_0.md) · [`PLANO_VIEWPORT_TRANSFORM_CROP.md`](./PLANO_VIEWPORT_TRANSFORM_CROP.md) · [`HANDOFF_JANELAS_DRAG_DOCK.md`](../agentes/HANDOFF_JANELAS_DRAG_DOCK.md) · [`PLANO_SUITE_NLE_CLASSICO.md`](./PLANO_SUITE_NLE_CLASSICO.md) | Tasks 0–18, 22, 23 e 24 prontas; `--space-scale` adiado c/ HTML em `explicativos/` |
| **0B** | EQ/Mono (`Frente A E0`), −1 frame, `video_dip_white`, `gblur` clipe, OTIO `speed` *(sem `"bezier"`)* | ✅ Concluído (`9972298`, `ead9c01`, `4b5c023`, `dbfddf3`, `945b843`) | [`09_quick_wins_estagio_0.md`](../agentes/proximos_chats/09_quick_wins_estagio_0.md) · [`A_audio_paridade.md`](../plano_hyperframes/A_audio_paridade.md) · [`plano_hyperframes/README.md`](../plano_hyperframes/README.md) · [`F_audio_avancado_rampas.md`](../plano_hyperframes/F_audio_avancado_rampas.md) | Decisão `"bezier"` vs `"s_curve"` com HTML em `explicativos/` antes da Frente F / Nível 1 |
| **0C** | CORS, `--reload` fora do padrão, XSS `chat.js`/`timelineInteraction.js`, `face.embedding` no schema, `proximos_chats/02`, `requirements.txt`, docs divergentes | ✅ Concluído (`44077f0`, `1c4848a`, `8cc01fa`, `2e57224`, `a1dc7b2`) | [`09_quick_wins_estagio_0.md`](../agentes/proximos_chats/09_quick_wins_estagio_0.md) · [`plano-de-refatoracao-capiau-talho.md`](../plano-de-refatoracao-capiau-talho.md) · [`02_limpeza_configuracoes_dispositivo.md`](../agentes/proximos_chats/02_limpeza_configuracoes_dispositivo.md) · [`AUDITORIA_DOCUMENTACAO_2026-10-29.md`](../dev/AUDITORIA_DOCUMENTACAO_2026-10-29.md) | `assemblyai_key`/`deepgram_key`/`auphonic_key` preservadas (têm leitores reais) |
| **1A** | Extrair `TimelineSequenceState` por instância com fachada compatível (`TIMELINE_STATE` + suporte a clones/fantasmas) | ✅ Concluído (`5e05296`) | [`PLANO_SUITE_NLE_CLASSICO.md`](./PLANO_SUITE_NLE_CLASSICO.md) · [`PROPOSTA_SEQUENCIA_FANTASMA_IA.md`](../propostas/PROPOSTA_SEQUENCIA_FANTASMA_IA.md) | Fachada `Proxy` + `SequenceManager` mantêm autotestes verdes para Task 25 e clones da IA |
| **1B** | Saneamento `SEC-01/02`, `DATA-01/02` (`sync.py` 30 tabelas + v2 + `proxy_photo_`), `NUV.43` (`user_version`), `TEST-01` | ✅ Concluído (`98656c7`, `5561def`, `d4957d1`, `4678990`, `6b17c9c`) | [`plano-de-refatoracao-capiau-talho.md`](../plano-de-refatoracao-capiau-talho.md) · [`PLANO_NUVEM.md`](./PLANO_NUVEM.md) | Token Bearer local em `security.py`; gerenciador real em `src/core/tasks.py` (`TASK_MANAGER`) |
| **1C** | Regressão Nível 1 (`ffv1`, métricas numpy, Video Receipts) + Navegador comum `127.0.0.1` (`D1` E0–E3) | ✅ Concluído (`11efef5` + finalização `src/navegador/`, `recibo.py`, `tests/render_regressao/`) | [`B_regressao_render.md`](../plano_hyperframes/B_regressao_render.md) · [`D1_navegador.md`](../plano_hyperframes/D1_navegador.md) · [`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md) (§10) · [`11_estagio_1c_regressao_render_navegador.md`](../agentes/proximos_chats/11_estagio_1c_regressao_render_navegador.md) | `src/navegador/` (`127.0.0.1`) ativo em `titulos.py`/`execucao.py`/`fidelidade.py`; `recibo.py` e suíte `tests/render_regressao/` (18 cenários Nível 1) ativos |
| **2A** | Índice de Sequência (*Sequence Index*, tabela + filtro + salto + CSV) | ✅ Concluído (`2cac41f`) | [`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md) (§3) · [`PLANO_INDICE_SEQUENCIA_EVOLUCAO.md`](./PLANO_INDICE_SEQUENCIA_EVOLUCAO.md) | `src/ui/js/sequenceIndex.js` + `tabpanel-index` + `autoteste_sequence_index.mjs`; evolução em 5 ondas (`Onda I / 2A.2`..`5E-idx`) detalhada no plano dedicado; **Onda I ✅ `acb8198`** |
| **2B** | Paridade WebAudio (`audioCadeia.js`), **Task 19** (VU Meter), **Task 20** (Borracha = `F0–F3`), **Task 21** (Ducking = `F4–F5`), trava + teste `DeepFilterNet 3` | Parcial (denoise/categorias ok; A/F/19/20/21 não) | [`A_audio_paridade.md`](../plano_hyperframes/A_audio_paridade.md) · [`F_audio_avancado_rampas.md`](../plano_hyperframes/F_audio_avancado_rampas.md) · [`PLANO_SUITE_NLE_CLASSICO.md`](./PLANO_SUITE_NLE_CLASSICO.md) · [`PLANO_AUDIO_CATEGORIAS.md`](./PLANO_AUDIO_CATEGORIAS.md) · [`AUPHONIC_AUDIO_RESTORATION_GUIDE.md`](../dev/AUPHONIC_AUDIO_RESTORATION_GUIDE.md) | **Seguir `Frente F` no lugar das specs antigas de Task 20/21**, fazer **Task 19 após `audioCadeia.js`** + **Onda II (`2B-idx`)** do Índice |
| **2C** | 3+ pistas no Program (Defeito #8), reverso `out - 1` (#6), `computeContentRect()`, `fit` crop, `#adj-volume-slider` `0–100%` | ✅ Concluído (`0fbef6a..712f51f`) | [`plano_hyperframes/README.md`](../plano_hyperframes/README.md) · [`PLANO_VIEWPORT_TRANSFORM_CROP.md`](./PLANO_VIEWPORT_TRANSFORM_CROP.md) · [`GUIA_TESTES_EVIDENCIA_UI_E_WEBMCP.md`](../GUIA_TESTES_EVIDENCIA_UI_E_WEBMCP.md) | Decisão `out - 1` aplicada; `REVERSO_UM_QUADRO` removido de `xfail`; 4 prints reais na UI + `58 passed, 1 xfailed` |
| **2D** | **Task 25**: Múltiplas Timelines em Abas (`sequence` por projeto + clones da IA) | Base SQLite pronta (Gate `H3` ✅ `13d5e7a`); UI/rotas no Trem 2 | [`PLANO_SUITE_NLE_CLASSICO.md`](./PLANO_SUITE_NLE_CLASSICO.md) | Exige `TimelineSequenceState` (1A) + escopo por `sequence_id` no `renderCache.js`; colunas de abas/clones na tabela `timeline` e CRUD em `projects.py` já prontos no Gate `H3` (`SCHEMA_VERSION = 2`) |
| **2E** | *Opcional:* Onda Lateral da Biblioteca (`onda-lateral.html`) | Mockup pronto / 20 perguntas (HTML futuro) | [`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md) (§3) | Restringir à barra esquerda sem quebrar `panelRail.js` nem sobrepor painéis |
| **3A** | Registro único `src/tools/` + MCP Streamable HTTP `/mcp` no FastAPI + `stdio_bridge` para 6 harnesses + WebMCP (`3A-web`) + ponte SSE ao vivo (`nle_live_*`) | ✅ Concluído (`1f829cb`, `c928eea`, `615a5a3`) | [`PLANO_IMPLEMENTACAO.md`](./PLANO_IMPLEMENTACAO.md) (`E4`) · [`PROPOSTA_SEQUENCIA_FANTASMA_IA.md`](../propostas/PROPOSTA_SEQUENCIA_FANTASMA_IA.md) · [`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md) (§10) · [`mcp_e_webmcp.md`](../dev/mcp_e_webmcp.md) | `/mcp` no FastAPI (zero lock Qdrant, perfis `lite=10`/`full=29`), `stdio_bridge.py` (`6` configs), `webmcp.js` (`5` tools) e ponte SSE/ACK para aba única em foco; revisão cruzada fechada e sem conflito com `main` |
| **3B** | **Edição IA em timeline "clone" / múltiplas fantasmas**, corrigir `D1–D6` + bypass `SET_AV_OFFSET`/`ADD_EFFECT`, `get_editor_state`, `preview_compare`, Changes + Undo, **Frente H** | 6/6 abertos + bypass | [`PROPOSTA_SEQUENCIA_FANTASMA_IA.md`](../propostas/PROPOSTA_SEQUENCIA_FANTASMA_IA.md) · [`H_revisao_agente.md`](../plano_hyperframes/H_revisao_agente.md) · [`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md) (§10) | **Diretriz:** IA edita direto em timeline "clone" (UX fina via HTML explicativo); fechar bypass em `chat_agent.py:2275` + **Onda III (`3B-idx`)** do Índice |
| **3C** | Contratos `TIMELINE_PERSONAS` (MASS), `Style Skills` (`FireRed`), `E4`, contratos **MCP Inspector / `@vexyo/core`** | Parcial / Não iniciado | [`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md) (§1, §10) · [`PLANO_IMPLEMENTACAO.md`](./PLANO_IMPLEMENTACAO.md) | Estender `tests/test_f1_chat_agent.py` com golden fixtures |
| **3D** | **Limpeza de Fala**: propostas de corte de silêncio/hesitação/repetição na timeline clone (Changes/Undo do `3B`) | Novo (01/12) — **Fase 0 pendente** | [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) (§6) · [`PROPOSTA_SEQUENCIA_FANTASMA_IA.md`](../propostas/PROPOSTA_SEQUENCIA_FANTASMA_IA.md) · [`F_audio_avancado_rampas.md`](../plano_hyperframes/F_audio_avancado_rampas.md) | **Pesquisar + perguntar antes de codar**; nunca cortar sozinho (regra `silence_cutter`/`filler_cutter` em `audio_cloud.py`) |
| **4A** | Cor técnica unificada (`G0–G2c` + `OCIO §0.3/§1.2` para CR2) | 🟡 Parcial (`G0–G1b` ✅ `6005e77`; `G2a–G2c` + `CR2` no Trem 2 sobre schema `v2`) | [`G_cor.md`](../plano_hyperframes/G_cor.md) · [`PLANO_COR_OCIO.md`](./PLANO_COR_OCIO.md) | Adotar `filtro_entrada` da Frente G direto no proxy (descartar segundo proxy de `cadeia.py`) + gancho **Onda IV (`4A-idx`)** |
| **4B** | Legendas completas (`Frente C` E0–E9, `/export/{srt,vtt,ass}`, remover JS morto) | `subtitles_export.py` órfão | [`C_legendas.md`](../plano_hyperframes/C_legendas.md) | Substitui o blob client-side de `panels.js:2631-2679` + gancho **Onda IV (`4B-idx`)** |
| **4C** | `nvidia_parakeet` em `sherpa_worker.py` (gate M1..M14) + `fa-models` (forced alignment) | 0% | [`E_parakeet.md`](../plano_hyperframes/E_parakeet.md) · [`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md) (§10) | Unificar ou usar `dialogue_utterance`/`dialogue_word` que hoje não recebem gravação + gancho **Onda IV (`4C-idx`)** |
| **4D** | Checador pós-render **`proofcut`** + **smart cut** GOP (`ffmpeg-skill`) | Novo | [`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md) (§10) | Smart cut restrito a cortes diretos sem efeitos/cor/velocidade |
| **4E** | **Central de Exportação**: aba própria + fila sem travar a edição + "Adicionar à fila" no botão direito do IN/OUT + todos os formatos num lugar | Novo (01/12) — **Fase 0 pendente** | [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) (§2) | **Pesquisar + 11 perguntas antes de codar**; hoje `409` por timeline em `narrative.py` e sem fila persistente em `tasks.py` |
| **4F** | **Roteiro de Papel** (*paper edit*) juntando falas de várias entrevistas → sequência em aba | Novo (01/12) — **Fase 0 pendente** (inserção de 1 entrevista já existe em `panels.js`) | [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) (§4) · [`PLANO_INDICE_SEQUENCIA_EVOLUCAO.md`](./PLANO_INDICE_SEQUENCIA_EVOLUCAO.md) | **Pesquisar + perguntar antes de codar**; esperar `4C` decidir `transcript` × `dialogue_*` |
| **5A** | Saneamento Qdrant (`video.title`, `limit=100`, `capiau_images`), `VideoSeek` pré-recorte, fix `rag.py`, `intent_router` + `E2.D3-UI` + `03/04` | Pendente | [`ORDEM_DAS_ANALISES.md`](./ORDEM_DAS_ANALISES.md) · [`PLANO_IMPLEMENTACAO.md`](./PLANO_IMPLEMENTACAO.md) · [`PROPOSTA_BUSCA_OBJETOS.md`](../propostas/PROPOSTA_BUSCA_OBJETOS.md) · [`03_checagem_tecnica_B.md`](../agentes/proximos_chats/03_checagem_tecnica_B.md) · [`04_busca_objeto_A_D.md`](../agentes/proximos_chats/04_busca_objeto_A_D.md) | Executa offline sem `E1.T9`; resolver os 2 prompts mortos do `PROMPT_REGISTRY` + gancho **Onda V (`5A-idx`)** |
| **5B** | OCR local `PP-OCRv6` (`RapidOCR 3.9` + claquete 2–3 fps) → vínculo cena + `visual_memory.json/.md` | Novo (`.venv` já tem `onnxruntime`) | [`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md) (§4) · [`05_continuidade_C.md`](../agentes/proximos_chats/05_continuidade_C.md) | Persistir em SQLite antes do Qdrant; invalidar `visual_memory` por hash de estado |
| **5C** | Capitularização multimodal (`media_chapter` + markers/OTIO/`save-chapters`) + `scene_media` (`P3`) + chaves estáveis de `scene` | Parcial (P2 feito; P3/capítulos não) | [`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md) (§8) · [`PLANO_IMPLEMENTACAO.md`](./PLANO_IMPLEMENTACAO.md) (`P3`) · [`08_plano_sequencia.md`](../agentes/proximos_chats/08_plano_sequencia.md) | `media_segment.kind` bloqueia `'chapter'`; `replace_scenes_for_doc` precisa chave estável + gancho **Onda V (`5C-idx`)** |
| **5D** | **5 Visualizações Operacionais** (Swimlane, Treemap, PCA+t-SNE → Matriz, Storyline) + migração `relation` p/ Knowledge Graph | Subsuportado por `scene_media` e `CHECK` em `relation` | [`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md) (§7) | Rota existente é `/api/media/similar-batch` (`media.py:503`), não `batch-similar`; migrar `CHECK` da `relation` para Evidence Graph |
| **5E** | `EmbeddingGemma 2 int8 ONNX` (`trace`), migração genuína SCRFD + ArcFace 512-d, `VoxLock` | 0% (`LocalBackend` usa Sobel!) | [`PLANO_EMBEDDINGGEMMA2.md`](./PLANO_EMBEDDINGGEMMA2.md) · [`PLANO_MODERNIZACAO_ANALISES_IA_2026.md`](../Pesquisas/PLANO_MODERNIZACAO_ANALISES_IA_2026.md) · [`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md) (§10) | Corrigir docs enganosos e tirar fallback silencioso de `local_backend.py` + **Onda V (`5E-idx`)** |
| **5F** | **Campos de Catálogo Personalizados** (CatDV): direitos, autorização de imagem, local, estrelas — por clipe ou trecho, com filtro na busca | Novo (01/12) — **Fase 0 pendente** | [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) (§3) · [`PLANO_INDICE_SEQUENCIA_EVOLUCAO.md`](./PLANO_INDICE_SEQUENCIA_EVOLUCAO.md) | **Pesquisar + perguntar antes de codar**; Gate `H3` (`SCHEMA_VERSION = 3`) junto de `5B`/`5C` |
| **5G** | **Catálogo Exportável CSV + PBCore** como formato da Central de Exportação | Novo (01/12) — **Fase 0 pendente** | [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) (§5) · [`PLANO_PESQUISA_19082026.md`](../arquivo/PLANO_PESQUISA_19082026.md) (Ferramenta 5) | **Pesquisar + perguntar antes de codar**; mapeador de saída, sem tabelas `pbcore_*`; depende de `4E` + `5F` |
| **6A** | Grafo de Decisões por beat (`system1_decisao`) + **`talho-bench`** + HMM/Viterbi + otimização prompts/Bradley–Terry (`MASS`) | Piloto `system1_service` existe; sem granularidade por beat | [`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md) (§1, §5) · [`REVISAO_CATEGORIAS.md`](./REVISAO_CATEGORIAS.md) | Calibrar limiares no `talho-bench` antes de automatizar qualquer descarte |
| **6B** | Cor Criativa (`G3–G6` + `OCIO §2.1` + facetas `§1.4/§1.5/§1.7` + `§3.2`) | 0% (wiki/11 já avisa) | [`G_cor.md`](../plano_hyperframes/G_cor.md) · [`PLANO_COR_OCIO.md`](./PLANO_COR_OCIO.md) | `sugestao.py` (G4) substitui `auto_grade.py`; atualizar `wiki/11` apenas ao concluir G |
| **6C** | Composições HTML WAAPI (`Frente D2`), Rampas (`F6–F8`), Regressão Nível 2 (`Frente B`), Drag & Dock `F6`, fontes Canvas 2D | 0% | [`D2_composicoes_html.md`](../plano_hyperframes/D2_composicoes_html.md) · [`F_audio_avancado_rampas.md`](../plano_hyperframes/F_audio_avancado_rampas.md) · [`B_regressao_render.md`](../plano_hyperframes/B_regressao_render.md) · [`HANDOFF_JANELAS_DRAG_DOCK.md`](../agentes/HANDOFF_JANELAS_DRAG_DOCK.md) · [`PLANO_TEMA_NEUTRO.md`](./PLANO_TEMA_NEUTRO.md) | Não usar GSAP (`GPL/licença`); usar WAAPI nativa |
| **6D** | Conciliar banco de casa (`E1.T9`), ~506 vídeos + `E1.T10`, calibração PANNs/`visao`, `DINO-X`/`Jev`, gabaritos humanos (`06`) | Bloqueado por `E1.T9` / API | [`PLANO_IMPLEMENTACAO.md`](./PLANO_IMPLEMENTACAO.md) · [`REVISAO_CATEGORIAS.md`](./REVISAO_CATEGORIAS.md) · [`06_gabaritos_avaliacao.md`](../agentes/proximos_chats/06_gabaritos_avaliacao.md) · [`07_pendencias_externas.md`](../agentes/proximos_chats/07_pendencias_externas.md) | Fazer após retomar o banco principal e definir orçamento de API |
| **7A–7D** | `PLANO_NUVEM` (`NUV.2..63`), `Editorial DNA`, Micro-Renders Híbridos + GPU BYOK/UEG + `blender-mcp`, Satélites externos | `NUV.1` só; resto 0% / Futuro | [`PLANO_NUVEM.md`](./PLANO_NUVEM.md) · [`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md) (§2, §6, §9, §11) | Seguir via dois catálogos (permissivo × NC isolado) e regras Archival Producers Alliance |

---

## 5. Diretriz Definida & Decisões Adiadas (Com HTML Explicativo)

### Diretriz já definida (Estágios 1A, 2D e 3B)
* **Edição da IA / MCP em Timeline "Clone" (Múltiplas Sequências Fantasmas):** A IA/MCP **poderá editar diretamente em uma timeline "clone"** isolada da sequência ativa, com suporte a **múltiplas sequências fantasmas / clones** (ou outro mecanismo de decisão na hora, a detalhar com **HTML explicativo** antes de iniciar os Estágios 1A/3B).

### Decisões adiadas (nenhuma bloqueia o Estágio 0 — decidir depois com HTML explicativo dedicado)
> **Central de HTMLs explicativos gerada em `d2a3437`:** [`docs/planos/explicativos/index.html`](./explicativos/index.html) ([`timeline-clone-ia.html`](./explicativos/timeline-clone-ia.html), [`curvas-bezier-vs-s-curve.html`](./explicativos/curvas-bezier-vs-s-curve.html), [`espacamento-space-scale.html`](./explicativos/espacamento-space-scale.html), [`politica-reverso.html`](./explicativos/politica-reverso.html), [`ponte-banco-local-casa.html`](./explicativos/ponte-banco-local-casa.html)).

1. **Curva `"bezier"` vs `"s_curve"` (antes da Frente F / Regressão Nível 1):** usar [`curvas-bezier-vs-s-curve.html`](./explicativos/curvas-bezier-vs-s-curve.html) para decidir se `"bezier"` entra em `fade.py`/`timelineState.js` ou se os testes padronizam em `"s_curve"`.
2. **Controle de espaçamento `--space-scale` (antes de retomar tema):** usar [`espacamento-space-scale.html`](./explicativos/espacamento-space-scale.html) para decidir entre expor na janela Aparência ou manter fixo como na Rodada 3b.
3. **Política do Reverso (Estágio 2C — ✅ Resolvida em `0fbef6a`/`b4d30b5`):** adotada Opção A via [`politica-reverso.html`](./explicativos/politica-reverso.html) — Player alinhado ao Export (`out - 1` frame, corte semi-aberto `[in, out)`).
4. **Onda Lateral da Biblioteca (Estágio 2E):** revisar o HTML interativo já existente (`onda-lateral.html`, 20 perguntas) para decidir se entra após a Task 25 ou fica arquivada.
5. **Ponte Banco Local × Banco de Casa (`E1.T9`, Estágio 6D):** usar [`ponte-banco-local-casa.html`](./explicativos/ponte-banco-local-casa.html) comparando os fluxos (`sync.py` corrigido vs dump/merge SQLite) antes de executar a reconciliação.

### Blocos com Fase 0 obrigatória: pesquisa + perguntas antes de codar (acréscimo de 01/12/2026)
> Os blocos **`4E`, `5F`, `4F`, `5G` e `3D`** (nesta ordem lógica) não têm desenho fechado. Quem pegar um deles deve **(1)** pesquisar as referências listadas, **(2)** fazer ao usuário as perguntas do bloco (em lote, com opções e recomendação; HTML explicativo em `explicativos/` quando a decisão for visual), **(3)** registrar as respostas na seção "Decisões" do bloco e **(4)** só então apresentar o plano curto e abrir a worktree. Roteiro completo, ponto de partida verificado no código e perguntas mínimas em [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md).


---

## 6. Matriz de Execução Multiagente, Modelos por Harness & Trens de Worktrees Simultâneas

> **Objetivo operacional:** qualquer agente (Antigravity, Claude Code, DeepSeek Harness `dsh`, OpenCode, Gemini CLI, Kimi Code ou Hermes Agent) deve entrar em qualquer momento, rodar `python scripts/status_worktrees.py`, saber **exatamente** o que pode executar em paralelo sem conflito, qual modelo/raciocínio usar, mostrar apenas o plano curto ao usuário e parar no **freio obrigatório de teste manual** antes de commitar ([`AGENTS.md`](../../AGENTS.md)).

### 6.1 Faixas de Dificuldade (`D1–D4`) e Roteamento por Harness (`T1–T4`)

#### Níveis de Dificuldade das Tarefas
* **`D1` (Baixa):** UI isolada, ajustes CSS/layout flat, exportadores simples, escrita de `autoteste_*.mjs` / `pytest`, linters e documentação.
* **`D2` (Média):** Rotas ou serviços contidos em um subsistema, workers ONNX isolados, OCR/capítulos sem colisão de estado.
* **`D3` (Alta):** Acoplamento multi-arquivo frontend+backend, WebAudio/Canvas/FFmpeg, servidor MCP + Timeline Clone, migração de embeddings.
* **`D4` (Crítica / Arquitetural):** Paridade matemática frame/LUFS/cor Player × FFmpeg, ciclo de vida de VRAM (`ImageBitmap.close()`), schema SQLite concorrente (`PRAGMA user_version`), segurança e calibração estatística (`talho-bench` / OCIO).

#### Roteamento por Família de Harness e Nível de Raciocínio

| Faixa | Papel | Antigravity (só Gemini 4) | Claude Code (`v2.1.332`) | DeepSeek Harness (`dsh`) + `CENTRAL` |
| :---: | :--- | :--- | :--- | :--- |
| **`T1`** | **Orquestrador / Arquiteto / Juiz**<br>*(contratos, `D4`, plano, merge)* | **`Orchestrator → Gemini 4 Carbon High`**<br>(ou `Gemini 4 Carbon High` direto; `Medium` p/ `D2`) | **`Claude Opus 5.5`** (`claude-opus-5-5`)<br>Extended Thinking `high` (`ultrathink` em `D4`; `medium` em `D2`) | **`deepseek-v4-pro`** (API oficial, 1M ctx)<br>Esforço `max`/`high` *(sem visão — não auditar imagens)* |
| **`T2`** | **Especialista de Código**<br>*(implementação core `D2–D3`)* | **`Gemini 4 Neon`**<br>`High` (*xhigh* em `audioCadeia.js`, `2D`, `3A/3B`) · `Medium` padrão · `Low` CSS/UI | **`Claude Sonnet 5.5`** (`claude-sonnet-5-5`)<br>Thinking `medium` (ou `high` em FFmpeg/SQLite) + `--worktree` | **`deepseek-flash`** (API oficial, 1M ctx, **com visão**)<br>Esforço `max`/`high` + cache de prefixo |
| **`T3`** | **Subagente Rápido / Worker**<br>*(`D1`, testes, pesquisa, boilerplate)* | **`Gemini 4 Hydrogen`**<br>`Medium` (testes/boilerplate c/ contrato) · `Low` (lints/tabelas/busca) | **`Claude Haiku 5.5`** (`claude-haiku-5-5`)<br>Sem extended thinking (`low`) p/ `Explore`, logs e testes | **`deepseek-flash`** esforço `medium`/`low` (ou `deepseek/deepseek-v4.1-flash`) via `central.mjs dispatch --workdir <wt> --bg` |
| **`T4`** | **Revisor Cruzado & Mídia**<br>*(segundo par de olhos / áudio / vídeo)* | **Enviar diff p/ Claude Code (`Opus 5.5`/`Sonnet 5.5`) ou `dsh` (`deepseek-v4-pro`)** | **`Gemini 4 Carbon High`** (no Antigravity) ou **`dsh`/`opencode`** revisando diff Claude | **`moonshotai/kimi-k3.1-pro`** (revisor); **`minimax/minimax-m3.1-flash`** (vídeo) e **`xiaomi/mimo-v2.6-flash`** (áudio) |

> **Regra de cota e seletor no Antigravity:** **NUNCA selecione `Claude Opus 5.5` ou `Claude Sonnet 5.5` dentro do Antigravity** (cota mínima — reserve Claude exclusivamente para o **Claude Code**, fazendo revisão cruzada trocando de harness: *Claude Code ↔ Antigravity / dsh*). Evite também fixar fluxos em **`Gemini 4 Argon`** e **`Gemini 3.8 Flash`** (*Leaving Soon*), e use **`GPT-OSS 120B (Medium)`** só para rascunhos auxiliares. No topo, use **`Orchestrator → Gemini 4 Carbon High`** com subagentes em `Neon`/`Hydrogen` (`Workspace: "share"` ou `/swarm`).

---

### 6.2 Matriz Completa das Frentes Restantes (`2A.2` a `7D`)

| Bloco | Dificuldade | Trem Paralelo | Hotspots | Topologia Recomendada | Antigravity | Claude Code | DeepSeek Harness (`dsh`) |
| :---: | :---: | :---: | :--- | :--- | :--- | :--- | :--- |
| **`2A-evid`** (Vitrine Ampla & Evidências) ✅ `bc834ec` | `D2` | **Trem 1** | Sem hotspot (`tests/render_regressao/`, `scripts/`) | `1+2` (`T2` `19_vitrine_ampla_integrada` + `T3` `scripts/gerar_evidencia_entrega.py` + testes) | `Neon Medium` + 2× `Hydrogen Medium` | `Sonnet Medium` + `Haiku` | `flash` `high` + `flash` `low` |
| **`2A.2`** (Onda I Índice) ✅ `acb8198` | `D2` | **Trem 1** | `H5` (`sequenceIndex.js`) | `1+2` (1 `T2` lógica + 1 `T3` UI/CSS + 1 `T3` `autoteste`) | `Neon Medium` + 2× `Hydrogen Medium` | `Sonnet Medium` + `Haiku` | `flash` `high` + 2× `flash` `low` |
| **`2C`** (Multi-Track & Reverso) ✅ `958e8df` | `D2/D3` | **Trem 1** | `H1` (`player.js`) | `1+2` (`T1/T2` `player.js` + `T3` crop/`autoteste`) | `Neon High` + `Hydrogen Medium` (+ `Carbon` revisão) | `Sonnet High` + `Haiku` | `v4-pro` plano + `flash` `high` |
| **`3A` + `3A-web`** (MCP + WebMCP) | `D3` | **Trem 1** *(✅ Concluído `1f829cb` · `c928eea` · `615a5a3`)* | `H4` (`src/tools/`, `src/mcp/`, `webmcp.js`) | `1+3` (`T1` contratos + `T2` `/mcp` + `T3` `stdio_bridge` + `T3` `webmcp.js`) | `Orchestrator Carbon High` + `Neon High` + 2× `Hydrogen Medium` | `Opus High` + `Sonnet Medium` + 2× `Haiku` | `v4-pro` + `flash` `max` + 2× `flash` `medium` |
| **`4A`** (Cor Técnica `G0–G2c`) | `D4` | **Trem 1** (`G0–G1b` ✅ `6005e77`) → **Trem 2** (`G2a–G2c` + `CR2`) | `src/color/`, `capacidades.py`, `cor.py` | `1+2` (`T1` `filtro_entrada` + `T2` `capacidades`/CR2 + `T3` `pytest` Nível 1) | `Carbon High` + `Neon High` + `Hydrogen Medium` | `Opus High` + `Sonnet High` + `Haiku` | `v4-pro` `max` + `flash` `high` + `flash` `low` |
| **`2B`** (Áudio Completo + `F` + `19–21`) | `D4` | **Trem 2** | `H1` (`player.js` → `audioCadeia.js`) | `1+3` (`T1` contrato WebAudio/FFmpeg + `T2` `audioCadeia`/Task 19 + `T2` `automacao`/F4–F5 + `T3` null-tests) | `Orchestrator Carbon High` + 2× `Neon High` + `Hydrogen Medium` | `Opus High` + 2× `Sonnet High` + `Haiku` | `v4-pro` `max` + 2× `flash` `max` + `flash` `low` + `mimo-flash` |
| **`2D`** (Task 25 Abas & Clones) | `D3` | **Trem 2** *(Gate `H3` ✅ `13d5e7a`; seq `H1` pós `2B.1`)* | `H2`, `H3` (`sequence`), `renderCache.js` | `1+3` (`T1` `sequence_id` + `T2` SQLite/rotas + `T2` UI abas/`renderCache` + `T3` autotestes) | `Carbon High` + 2× `Neon High` + `Hydrogen Medium` | `Opus Medium` + 2× `Sonnet Medium` + `Haiku` | `v4-pro` + 2× `flash` `high` + `flash` `low` |
| **`4B`** (Legendas `Frente C`) | `D2/D3` | **Trem 2** | `H6` (isolado em `subtitles_export.py`) | `1+2` (`T2` motor 42×2/17 cps + `T3` rotas/UI + `T3` testes `srt/vtt/ass`) | `Neon Medium` + 2× `Hydrogen Medium` | `Sonnet Medium` + `Haiku` | `flash` `high` + `flash` `low` |
| **`4C`** (Parakeet + `fa-models`) | `D3` | **Trem 2** *(Gate `H3` ✅ `13d5e7a`)* | `sherpa_worker.py`, `dialogue_*` | `1+2` (`T2` `sherpa_worker` + `T2` `fa-models` + `T3` gate M1..M14) | `Neon High` + `Hydrogen Medium` | `Sonnet High` + `Haiku` | `flash` `high` + `flash` `medium` + `mimo-flash` |
| **`2B-idx`** (Onda II Índice Som) | `D2` | **Trem 3** *(após `3B-idx` ou em sub-branch)* | `H5` (`sequenceIndex.js`) | `1+1` (`T2` `/index-enrich` + `T3` UI/CSV Cue Sheet) | `Neon Medium` + `Hydrogen Low` | `Sonnet Medium` + `Haiku` | `flash` `medium` + `flash` `low` |
| **`3B` + `3B-idx`** (Clone IA + `D1–D6` + `H`) | `D4` | **Trem 3** | `H2`, `H4`, `H5` | `1+3` (`T1` UX Clone/Undo + `T2` `D1–D6`/bypass + `T2` `Changes`/`3B-idx` + `T3` Frente H visual) | `Orchestrator Carbon High` + 2× `Neon High` + `Hydrogen Medium` *(+ revisão no Claude Code)* | `Opus High` + 2× `Sonnet High` + `Haiku` | `v4-pro` `max` + 2× `flash` `max` + `flash` `medium` (visão) |
| **`4D`** (`proofcut` + `smart cut` GOP) | `D2` | **Trem 3** | `H6` (`recibo.py` / `ffmpeg-skill`) | `1+2` (`T2` `proofcut` + `T2` smart cut GOP + `T3` fixtures) | `Neon Medium` + `Hydrogen Medium` | `Sonnet Medium` + `Haiku` | `flash` `high` + `flash` `low` |
| **`5A` + `5A-idx`** (Busca Qdrant + `VideoSeek`) | `D3` | **Trem 3** | `src/search/`, `intent_router.py` | `1+2` (`T2` Qdrant/`VideoSeek` + `T2` `intent_router`/UI + `T3` testes busca) | `Neon High` + `Hydrogen Medium` | `Sonnet High` + `Haiku` | `flash` `high` + `flash` `medium` |
| **`3C`** (MASS Personas + Contratos MCP) | `D3` | **Trem 4** | `H4` (`timeline_ai.py`, `tests/`) | `1+2` (`T1` contratos MASS + `T2` Style Skills + `T3` suíte `@vexyo/core`) | `Carbon Medium` + `Neon Medium` + `Hydrogen Medium` | `Opus Medium` + `Sonnet Medium` + `Haiku` | `v4-pro` + `flash` `high` + `flash` `low` |
| **`5B`** (OCR `PP-OCRv6` + `visual_memory`) | `D2` | **Trem 4** *(pós Gate `H3`)* | `src/vision/`, `video_ocr` | `1+2` (`T2` `rapidocr` claquete + `T3` compilador `visual_memory` + testes) | `Neon Medium` + `Hydrogen Medium` | `Sonnet Medium` + `Haiku` | `flash` `high` + `flash` `low` |
| **`5C` + `5C-idx`** (Capítulos + `scene_media`) | `D2/D3` | **Trem 4** *(pós Gate `H3`)* | `media_chapter`, `scene_media` | `1+2` (`T2` capitularizador + `T2` `scene_media`/OTIO + `T3` testes) | `Neon Medium` + `Hydrogen Medium` | `Sonnet Medium` + `Haiku` | `flash` `high` + `flash` `low` |
| **`5E` + `5E-idx`** (Gemma 2 int8 + ArcFace 512-d) | `D3/D4` | **Trem 4** | `face_engine.py`, `local_backend.py` | `1+2` (`T1` migração embeddings + `T2` SCRFD/ArcFace + `T3` benchmark/CSV) | `Carbon Medium` + `Neon High` + `Hydrogen Medium` | `Opus Medium` + `Sonnet High` + `Haiku` | `v4-pro` + `flash` `max` + `flash` `low` |
| **`4E`** (Central de Exportação + fila) *(Fase 0 antes)* | `D3` | **Trem 4** *(sequenciar `H4` com `3C`)* | `H4` (`narrative.py`, rota de render), `H2` (`timelineInteraction.js`, só o item do menu IN/OUT), `exportVideo.js`, `tasks.py` | `1+3` (`T1` contrato do job/fila + `T2` backend fila/`tasks.py` + `T2` aba Exportar/menu IN–OUT + `T3` autotestes e evidência UI) | `Orchestrator Carbon High` + 2× `Neon High` + `Hydrogen Medium` | `Opus High` + 2× `Sonnet High` + `Haiku` | `v4-pro` + 2× `flash` `high` + `flash` `low` |
| **`5F`** (Campos de Catálogo) *(Fase 0 antes)* | `D3/D4` | **Trem 4** *(Gate `H3` v3 junto de `5B`/`5C`)* | `H3` (`schema.py`, `operations.py`), `library.js`, `searchParser.js`, `sync.py` | `1+3` (`T1` Gate `H3` na `main` + `T2` UI inspetor/biblioteca/lote + `T2` filtros e tools MCP + `T3` testes migração/`sync.py`) | `Carbon High` + 2× `Neon High` + `Hydrogen Medium` | `Opus High` + 2× `Sonnet High` + `Haiku` | `v4-pro` `max` + 2× `flash` `high` + `flash` `low` |
| **`4F`** (Roteiro de Papel) *(Fase 0 antes)* | `D3` | **Trem 4** *(pós `4C` + `2D`; sequenciar `H5` com `5C-idx`)* | `H5` (`panels.js`), módulo novo do roteiro | `1+2` (`T2` documento/envio à sequência + `T2` busca de falas no projeto + `T3` autoteste) | `Neon High` + `Hydrogen Medium` | `Sonnet High` + `Haiku` | `flash` `high` + `flash` `low` |
| **`5D`** (5 Visualizações + Graph) | `D2/D3` | **Trem 5** | `src/ui/js/` (novo módulo), `relation` | `1+3` (`T2` 3 vis iniciais + `T2` Matriz/Storyline + `T3` Knowledge Graph/testes) | `Neon Medium` + 2× `Hydrogen Medium` | `Sonnet Medium` + 2× `Haiku` | `flash` `high` + 2× `flash` `low` |
| **`6A`** (`talho-bench` + HMM + MASS) | `D4` | **Trem 5** | `system1_decisao`, `prompt_registry.py` | `1+2` (`T1` `talho-bench`/HMM + `T2` torneio Bradley–Terry + `T3` rodadas) | `Carbon High` + `Neon High` + `Hydrogen Medium` | `Opus High` + `Sonnet Medium` + `Haiku` | `v4-pro` `max` + `flash` `high` + `kimi-k3.1-pro` |
| **`6B`** (Cor Criativa `G3–G6` + OCIO) | `D4` | **Trem 5** | `src/color/`, `H1` (p/ `G6` WebGL2) | `1+2` (`T1` PCHIP/OCIO + `T2` `sugestao.py`/WebGL2 + `T3` regressão cor) | `Carbon High` + `Neon High` + `Hydrogen Medium` | `Opus High` + `Sonnet High` + `Haiku` | `v4-pro` `max` + `flash` `high` + `flash` `low` |
| **`6C`** (WAAPI `D2` + `F6–F8` + B Nível 2) | `D3/D4` | **Trem 5** *(sequenciar `H1` pós `6B`)* | `H1`, `H6`, `dockDrag.js` | `1+3` (`T1` contratos + `T2` WAAPI + `T2` rampas `F6–F8` + `T3` B Nível 2/Dock `F6`) | `Orchestrator Carbon High` + 2× `Neon High` + `Hydrogen Medium` | `Opus High` + 2× `Sonnet High` + `Haiku` | `v4-pro` + 2× `flash` `max` + `minimax-flash` |
| **`5G`** (Catálogo CSV + PBCore) *(Fase 0 antes)* | `D2` | **Trem 5** *(pós `4E` + `5F`)* | Sem hotspot (`src/export/` novo) | `1+1` (`T2` mapeador CSV/PBCore + validação XSD + `T3` testes/fixtures) | `Neon Medium` + `Hydrogen Medium` | `Sonnet Medium` + `Haiku` | `flash` `high` + `flash` `low` |
| **`3D`** (Limpeza de Fala) *(Fase 0 antes)* | `D3` | **Trem 5** *(pós `3B` + `3C`)* | `H4` (`src/tools/`, `chat_agent.py`) | `1+2` (`T2` detector sobre `transcript`/`dialogue_word` + `T2` tool gravando propostas no clone + `T3` fixtures PT-BR) | `Neon High` + `Hydrogen Medium` | `Sonnet High` + `Haiku` | `flash` `high` + `flash` `low` |
| **`2E`** *(Opcional)* (Onda Lateral) | `D2` | *Sob decisão* | `panelRail.js`, `styles.css` | `1+1` (`T2` rail esquerdo + `T3` autoteste UI) | `Neon Medium` + `Hydrogen Low` | `Sonnet Medium` + `Haiku` | `flash` `medium` + `flash` `low` |
| **`6D`** (Pós-`E1.T9` Banco Casa) | `D2/D3` | **Trem 6** | Banco local/casa + `06_gabaritos` | `1+2` (`T1` reconciliação + `T2` scripts + `T3` checagens) | `Carbon Medium` + `Neon Medium` + `Hydrogen Low` | `Opus Medium` + `Sonnet Medium` + `Haiku` | `v4-pro` + `flash` `medium` |
| **`7A–7D`** (Nuvem, DNA, GPU, Satélites) | `D3/D4` | **Trem 6** *(4 worktrees livres)* | `s3_service.py`, `src/patterns/`, workers | 4× (`1+2` independentes por módulo) | `Carbon High` + `Neon High` + `Hydrogen` | `Opus High` + `Sonnet` + `Haiku` | `v4-pro` + `flash` |

---

### 6.3 Receitas Práticas de Execução ("1 Topo + 3 Subagentes" e Sessões Simultâneas)

#### Exemplo A — **Estágio `2B` (Áudio Completo)** com 1 Orquestrador + 3 Subagentes
1. **Fase 0 (`T1` — Orquestrador na worktree `wt-2b-audio`):**
   - Antigravity: `Orchestrator → Gemini 4 Carbon High` | Claude: `Opus 5.5 (high)` | DSH: `deepseek-v4-pro (max)`.
   - Lê `A_audio_paridade.md` + `F_audio_avancado_rampas.md`, extrai a interface pública de `src/ui/js/audioCadeia.js` e congela o formato de `clip.keyframes.volume` + `keyframes_meta.volume`. Apresenta apenas o plano curto ao usuário.
2. **Fan-out paralelo (3 subagentes com donos exclusivos de arquivo):**
   - **Subagente 1 (`T2` — `Neon High` / `Sonnet High` / `flash max`):** extrai `audioCadeia.js` de `player.js`, conecta `AnalyserNode` da **Task 19** (`#program-audio-meter`) e `OfflineAudioContext` para parity check.
   - **Subagente 2 (`T2` — `Neon High` / `Sonnet High` / `flash max`):** implementa **Task 20/21** (`Frente F`: `automacaoFaixa.js`, borracha na waveform, `src/audio/automacao.py`, `asetnsamples=256` em `grafo_audio.py`, trava de auto-denoise por natureza).
   - **Subagente 3 (`T3` — `Hydrogen Medium` / `Haiku` / `flash low`):** cria `autoteste_audio_automacao.mjs`, null-tests na suíte `tests/render_regressao/` e benchmarks opcionais de `DeepFilterNet 3`.
3. **Fechamento & Freio Humano:** `T1`/`T4` revisa o diff integrado, roda a bateria composta multipista (`nle-parity-and-media-lifecycle.md`), **para antes do `git commit`** e entrega o roteiro numerado de teste manual no editor.

#### Exemplo B — **Estágio `3A + 3A-web + 3B` (MCP Multi-Harness + WebMCP + Timeline Clone)**
1. **Orquestrador (`T1`):** define os schemas Pydantic em `src/tools/` (contrato único de UI, Chat, REST, `/mcp` FastAPI e `webmcp.js`).
2. **3 Subagentes simultâneos:**
   - **Subagente 1 (`T2`):** implementa servidor Streamable HTTP `/mcp` dentro do FastAPI + `src/mcp/stdio_bridge.py` + configs prontas para os 5 harnesses.
   - **Subagente 2 (`T2`):** implementa Timeline Clone sobre `TimelineSequenceState` + correções `D1–D6`, bypass `SET_AV_OFFSET`/`ADD_EFFECT` e revisão `Changes` / `3B-idx`.
   - **Subagente 3 (`T3`):** cria `src/ui/js/webmcp.js` (`navigator.modelContext`) + suíte `tests/test_mcp_contracts.py`.
3. **Revisão Cruzada (`T4` — troca de harness):** código feito no **Antigravity** (Gemini 4) → enviar o diff para o **Claude Code** (`.claude/agents/cross-reviewer.md`) ou `dsh`; código feito no **Claude Code** → enviar o diff para o **Antigravity (`Gemini 4 Carbon High`)** ou `dsh` (`kimi-k3.1-pro`) antes do relatório final.

#### Disparando o **Trem 1** Hoje em Worktrees Simultâneas
```powershell
git worktree add ../.worktrees/wt-2a-evid     -b feat/2a-evidencia-render origin/main
git worktree add ../.worktrees/wt-2c-viewport  -b feat/2c-viewport         origin/main
git worktree add ../.worktrees/wt-2a2-indice   -b feat/2a2-indice-onda1    origin/main
git worktree add ../.worktrees/wt-3a-mcp       -b feat/3a-mcp-webmcp       origin/main
git worktree add ../.worktrees/wt-4a-cor       -b feat/4a-cor-tecnica      origin/main
```

---

### 6.4 Arquitetura de Verificação de Baixa Inferência: Vitrine de Render + WebMCP + Relatório Conciso de Evidências

Para evitar inspeções lentas e caras via HTML/DOM e permitir que você pule testes manuais quando o resultado visual/técnico já estiver comprovado, toda entrega segue uma pirâmide de verificação em 3 camadas:

| Camada | Transporte & Custo de Inferência | O que Valida | Saída para o Relatório |
| :--- | :--- | :--- | :--- |
| **1. Vitrine Ampla de Render & CLI (`2A-evid` ✅ Concluído `bc834ec` / `tests/render_regressao/`)** | Python + FFmpeg + `scripts/gerar_evidencia_entrega.py` + `scripts/render_regressao.py` (**0 tokens de DOM**) | Combina a ferramenta nova com as ferramentas já prontas do Talho (`V1..V3`, dissolve, dip, ajuste, cor, crop, título HTML, `speed`, EQ/J-L cut) em um único render curto (`19_vitrine_ampla_integrada.json`). | Vídeo `.mp4` gerado + prints PNG dos quadros-chave + folha de contato + waveform/LUFS + métricas do `.receipt.json`. |
| **2. Autotestes Node & WebMCP (`3A-web`)** | `node tests/autoteste_*.mjs` ou `navigator.modelContext` no Chrome Dev (JSON enxuto) | Lógica de timeline/índice e estado vivo da aba aberta (agulha, `AudioContext`/VU, seleção, `ImageBitmap`s na VRAM, abas/clones) sem scraping de DOM. | Resumo JSON enxuto + 1–3 prints cirúrgicos antes/depois + pré-armação da aba se você quiser testar no editor. |
| **3. Relatório Conciso Sob Medida (Fast-Track Humano)** | Markdown enxuto antes do `git commit` | Prova fim a fim adaptada ao tipo de mudança para decisão imediata (aprovar commit direto ou abrir o editor). | Ver tabela de formato obrigatório abaixo. |

#### Como deve ser o Relatório Conciso de Evidências para cada caso

| Tipo de Mudança | O que o Relatório Conciso DEVE Entregar antes do `git commit` |
| :--- | :--- |
| **Render / Vídeo / Cor / Títulos / Legendas / Geometria** | Link clicável do **vídeo `.mp4` gerado** + **prints PNG dos quadros críticos** (ou tira `referência \| atual \| diff ×8`) + resumo do `.receipt.json` / `ffprobe` (frames, duração, perfil de cor). |
| **Áudio (WebAudio / FFmpeg / Ducking / Denoise / VU)** | Links dos arquivos de áudio/vídeo (`antes` vs `depois`) + print PNG compacto de **waveform / curva de ganho / espectro** + `LUFS-I`, `True Peak (dBTP)` e residual de *null test*. |
| **UI / Timeline / Índice / Dock / Clone IA** | Estado estruturado (autoteste Node ou JSON WebMCP, sem dump de DOM) + **1 a 3 prints objetivos** antes/depois + arquivo exportado (`.csv`/`.otio`) quando houver. |
| **Backend / Busca / OCR / Banco / MCP** | Tabela concisa de **query/entrada real → top resultados e latência** + validação de contrato/schema. |

> **Regra de ouro:** `src/ui/js/webmcp.js` (`3A-web`) roda sob `if ('modelContext' in navigator)` com degradação graciosa zero-erro e **nunca** auto-aprova um commit; apenas o usuário decide, diante do **Relatório Conciso de Evidências**, se aprova direto ou se executa o roteiro curto no editor.
