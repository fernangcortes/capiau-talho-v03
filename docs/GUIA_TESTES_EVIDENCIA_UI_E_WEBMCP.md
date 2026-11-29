# Guia de Testes Visuais e Evidência Direta na UI (Hoje vs. Pós `3A + 3A-web`)

Este documento padroniza **como os testes visuais de UI são executados e comprovados** no desenvolvimento do **CapIAu-Talho** antes de cada `git commit`, diferenciando o fluxo atual (**Pré-`3A + 3A-web`**) do fluxo definitivo após a entrega do servidor MCP e do **WebMCP** (**Estágios `3A` + `3A-web`**).

---

## 1. Por que a Evidência Direta na UI Real é Obrigatória

Testes unitários em Node (`node tests/autoteste_*.mjs`) e renderizações em Python/FFmpeg (`pytest tests/render_regressao/`) validam a matemática e a paridade do motor de exportação, mas **não substituem a execução no editor real** com decodificador de mídia assíncrono (`<video>`), CSS compositor, `ResizeObserver` e gerenciamento de painéis (`workspaceManager` / `panelRail`).

### Caso Real Observado no Estágio `2C`

Durante a validação do Estágio `2C`, todos os testes síncronos em Node e `pytest` passaram (`48/48` unitários, `58/58` regressão e `5/5` no `autoteste_2c_viewport_multitrack_reverso.mjs`). Porém, ao capturar os prints diretamente no editor real rodando na worktree `wt-2c-viewport`, a inspeção na UI expôs **um bug real assíncrono** em [`src/ui/js/player.js`](../src/ui/js/player.js):

1. Ao trocar para um corte com `reverse: true` e mover o playhead no mesmo ciclo (`el.seeking === true`), o ramo `isClipReversed || this.playbackSpeed < 0` zerava `el._pendingSeekTarget = null` e ignorava o novo seek.
2. Na tela do Program, o quadro exibido permanecia travado em `F37` (`1.5417s`) em vez de convergir para `F47` (`1.9583s`, `out - 1` frame).
3. A correção — enfileirar `el._pendingSeekTarget` durante `el.seeking === true` com limiar `minStep = Math.min(0.03, 0.5 / fps)` — resolveu o defeito em tempo real no navegador e garantiu `F47` exato no quadro 0.

---

## 2. Como os Testes de UI São Feitos Hoje (Pré-`3A + 3A-web`)

Para não desperdiçar tokens com agentes de browser varrendo HTML/DOM em múltiplos turnos, a verificação visual direta na UI usa **automação headless de baixa inferência (0 tokens de DOM)**:

1. **Ambiente e Banco Isolados:** um script Python em diretório temporário define `CAPIAU_DB_PATH`, `CAPIAU_QDRANT_DB`, `CAPIAU_ORIGINALS_DIR`, `CAPIAU_PROXIES_DIR`, `CAPIAU_CACHE_DIR` e `CAPIAU_EXPORTS_DIR`, inicializando um SQLite limpo via `src.db.schema.init_db()` — **nunca** tocando o banco de produção do usuário.
2. **Mídias Sintéticas All-Intra (`-g 1`) Autoexplicativas:** o FFmpeg gera vídeos MP4 H.264/AAC com keyframe em todo quadro (`-g 1`) e rótulos `drawtext` legíveis (ex.: nome da pista, contador gigante de quadros `F00..F95`, faixa percentual colorida para validar `crop`), permitindo busca exata ao quadro no `<video>` do navegador.
3. **Servidor Isolado da Worktree:** o processo `uvicorn src.api.server:app` sobe em porta dedicada (ex.: `127.0.0.1:8022`) dentro de `try/finally` com encerramento garantido ao fim do script.
4. **Playwright Headless Direto nas APIs do Editor:** o Playwright abre a interface real (`--no-proxy-server`, `localStorage.activeProjectId` pré-populado), posiciona cada cena diretamente via `window.STATE`, `window.TIMELINE_STATE`, `window.player.programPlayer`, `window.timelineInteraction` e `window.panelRail`, aguarda `readyState >= 2 && !seeking && _pendingSeekTarget == null` + 2 `requestAnimationFrame`, coleta o resumo estruturado em JSON e salva **um print real por ação do roteiro manual** (Program + Timeline + Inspector).
5. **Freio Pré-Commit:** os prints reais e métricas acompanham o **Relatório Conciso de Evidências**; o usuário pode aprovar o commit imediatamente sem precisar abrir o editor manualmente.

### Limitações do Fluxo Atual

| Ponto | Situação Atual (Pré-`3A + 3A-web`) |
| :--- | :--- |
| **Descoberta de estado** | Cada script de verificação precisa conhecer nomes internos de globais (`window.TIMELINE_STATE`, `window.panelRail`, seletores de seção do Inspector). |
| **Reuso na aba do usuário** | O script roda em navegador headless descartável; não pré-arma a cena na aba já aberta pelo humano no Chrome Dev. |
| **Padronização de contrato** | Sem contrato Pydantic único compartilhado entre UI, REST, Chat e ferramentas externas. |

---

## 3. Como os Testes Serão Depois de `3A + 3A-web` (MCP + WebMCP)

Com a entrega dos Estágios **`3A`** (Registro Único Pydantic `src/tools/` + servidor **MCP Streamable HTTP** `/mcp` + `src/mcp/stdio_bridge.py`) e **`3A-web`** (`src/ui/js/webmcp.js` via `navigator.modelContext`), o fluxo passa a operar sobre contratos tipados sem scraping de HTML:

1. **Canal Backend (`/mcp`):** testes e agentes externos manipulam sequência, cortes, efeitos, busca e renders pelos mesmos schemas Pydantic usados pela UI e pelo Chat interno.
2. **Canal Browser (`navigator.modelContext` em `src/ui/js/webmcp.js`):** sob detecção progressiva (`if ('modelContext' in navigator)`), a aba aberta do CapIAu-Talho expõe ferramentas de leitura enxuta e pré-armação determinística de cena:
   - `get_live_player_state`: retorna playhead, elementos `<video>`/`<img>`/`matte`/`adjustment` no ar, `zIndex`, `currentTime`, `readyState` e `clipPath` em JSON compacto.
   - `get_vram_cache_stats`: reporta frames em cache e desalocações `ImageBitmap.close()`.
   - `get_active_selection`: informa clipe, pista e propriedades no Inspector.
   - `list_sequence_tabs`: lista abas/clones ativos (Estágios `2D` e `3B`).
   - `prepare_manual_test_scene`: posiciona sequência, playhead, seleção e painéis exatos para captura instantânea de print ou inspeção humana.

### Comparativo: Fluxo Atual vs. Pós `3A + 3A-web`

| Dimensão | Hoje (Pré-`3A + 3A-web`) | Depois (`3A + 3A-web`) |
| :--- | :--- | :--- |
| **Transporte de inspeção** | Playwright Python injetando JS em `window.*` | Chamadas JSON tipadas via `/mcp` + `navigator.modelContext` (WebMCP) |
| **Custo de inferência (LLM)** | **0 tokens de DOM** no script headless | **0 tokens de DOM** também na aba viva do navegador |
| **Acoplamento** | Acoplado a assinaturas internas de `main.js`/`player.js` | Contrato estável compartilhado em `src/tools/` + `webmcp.js` |
| **Captura de evidência** | 1 print real por ação em banco/porta isolados | 1 print real por ação (headless CI **ou** na aba ativa pré-armada) + JSON WebMCP |
| **Teste manual pelo humano** | Usuário recria o cenário ou usa relatório visual | Cena já fica **pré-armada na aba aberta** via `prepare_manual_test_scene` |
| **Aprovação de commit** | Exclusiva do usuário após o Relatório de Evidências | Exclusiva do usuário (WebMCP **nunca** auto-aprova testes) |

---

## 4. Regra Prática para Entregas de Interface

Sempre que uma alteração tocar **Player, Timeline, Inspector, Viewport, Render Cache, Índice ou Dock**:

1. Execute as baterias automatizadas pertinentes (`node tests/autoteste_*.mjs` e `pytest`).
2. Execute as ações do roteiro manual **diretamente no editor CapIAu-Talho rodando** (com banco isolado antes de `3A-web`, ou via WebMCP/`prepare_manual_test_scene` após `3A-web`) e capture **1 print real por ação comprovada**, inspecionando cada imagem antes de entregá-la.
3. Apresente os prints reais e métricas no **Relatório Conciso de Evidências** antes de solicitar autorização para o `git commit`.
