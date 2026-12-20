# Quadro de Worktrees Simultâneas & Coordenação Multiagente

> **Regra de ouro:** não atualize este arquivo manualmente a cada hora em branches paralelas (isso geraria conflito de merge no próprio quadro). O estado vivo vem do Git via `scripts/status_worktrees.py` e dos Draft PRs no GitHub; este documento fixa a **onda autorizada**, os **hotspots (`H1–H6`)** e o **protocolo de Gate**.

---

## 1. Como qualquer agente sabe o que está sendo feito agora

Ao iniciar qualquer sessão (Antigravity, Claude Code, DeepSeek Harness `dsh`, OpenCode, Gemini CLI, Kimi Code ou sessão em nuvem):

```powershell
git fetch origin
python scripts/status_worktrees.py
```

1. **Localmente:** `git worktree list` mostra todas as worktrees abertas e pastas em execução simultânea.
2. **Entre máquinas / nuvem:** branches publicadas (`feat/*`, `wt/*`, `wip/*`) e **Draft PRs** no GitHub com labels `em-andamento` ou `aguardando-teste-manual` revelam o que está travado em outro harness ou aguardando aprovação humana.
3. **Alarme automático:** se `status_worktrees.py` acusar **CONFLITO** em qualquer hotspot `H1–H6`, o agente **não deve iniciar edição** nesse módulo até o merge da frente dona atual.

---

## 2. Arquivos-Gargalo (*Hotspots* `H1–H6`) — 1 Dono por Vez

| ID | Arquivos Protegidos | Regra de Posse |
| :--- | :--- | :--- |
| **`H1`** | `src/ui/js/player.js`, `src/ui/js/renderCache.js` | Apenas 1 worktree toca por trem (`2C` antes de `2B`; depois `2D` e `6B`/`6C` sequenciados). |
| **`H2`** | `src/ui/js/timelineState.js`, `src/ui/js/timelineInteraction.js` | Reservar para `2D` (Abas) ou `3B` (Timeline Clone); nunca paralelo entre dois blocos de timeline. |
| **`H3`** | `src/db/schema.py`, `src/db/operations.py` | **Proibido alterar `PRAGMA user_version` em paralelo.** Exige Gate de Contrato de 15 min na `main` antes do Trem. |
| **`H4`** | `src/services/chat_agent.py`, `src/api/routes/narrative.py` | Exclusivo de `3A` (depois `3B`, depois `3C`). |
| **`H5`** | `src/ui/js/sequenceIndex.js`, `src/ui/js/panels.js` | Apenas 1 Onda do Índice por trem (`2A.2` no Trem 1; `3B-idx` no Trem 3; `2B-idx` após). |
| **`H6`** | `src/export/video_render/modelo.py`, `src/export/video_render/comando.py` | Exclusivo de quem altera grafo/flags de render no trem (`4A` ou `4B` ou `4D`). |

---

## 3. Onda Atual Autorizada — **Trem 2** (Pós-Fechamento do Trem 1 & Gate `H3` `SCHEMA_VERSION = 2`)

> **Trem 1 encerrado na `main`:** `2A.2` (`acb8198`), `3A + 3A-web` (`efd3088`), `2A-evid` (`f78a287`), `2C` (`958e8df`) e `4A` parcial `G0–G1b` (`c2e7aa6`) já estão integrados. O **Gate `H3`** (`SCHEMA_VERSION = 2`: colunas `timeline` para `2D`/`3B` + `video.input_transform`/`proxy_transform_hash` + tabela `lut` para `4A G2b`/`6B`) prepara o terreno único na `main` antes de abrir as worktrees do **Trem 2**.

As frentes abaixo têm **zero sobreposição de hotspots** e podem rodar em **worktrees simultâneas** após o Gate `H3`:

| Worktree / Branch | Bloco | Dificuldade | Hotspots Reservados | Comando de Criação |
| :--- | :---: | :---: | :--- | :--- |
| `wt-2b-audio` / `feat/2b-audio-completo` | **2B** ✅ Integrado na `main` (`4d0f65e`; revisão `T4` backend `a6b92eb`; pendências `H1`/`H2` pós-`4B`, worktree removida) | `D4` | `H1` (`audioCadeia.js`) liberado | *(concluído e removido pós-merge)* |
| `wt-2d-abas` / `feat/2d-multi-timelines` | **2D** (Task 25 Abas & base Clones) | `D3` | `H2` (`timelineState.js`) + `renderCache.js` *(coordenar `H1` pós `2B.1`)* | `git worktree add ../.worktrees/wt-2d-abas -b feat/2d-multi-timelines origin/main` |
| `wt-4b-legendas` / `feat/4b-legendas` | **4B** (Legendas `Frente C`) | `D2/D3` | `H6` (isolado em `subtitles_export.py`) | `git worktree add ../.worktrees/wt-4b-legendas -b feat/4b-legendas origin/main` |
| `wt-4c-parakeet` / `feat/4c-parakeet` | **4C** ✅ Integrado na `main` (`ea752a2`; revisão `T4` lote sem conflito `8f76089`; pendências `H4`/`H5` pós-`4B`, docs `d178af0`) | `D3` | Sem hotspot + `H5` (`4C-idx`) liberados | *(concluído pós-merge na `main`)* |
| `wt-4a-cor-g2` / `feat/4a-cor-g2` | **4A** ✅ Integrado na `main` (`56115a8`, revisão `T4` `fd93a24`, docs `45d5e53`) | `D3/D4` | `H5`, `H6` liberados | *(concluído pós-merge na `main`)* |

> **Notas operacionais:**
> - **`2B`, `4A` e `4C` concluídos e integrados na `main` (`4d0f65e`, `56115a8` e `ea752a2`):** `audioCadeia.js` (`H1`), `sequenceIndex.js`/`panels.js` (`H5`) e `comando.py` (`H6`) estão **livres** para **`4B`**.
> - **`2D` também integrado na `main` (`8afde06`):** `H2` e `renderCache.js` estão livres rumo ao **Trem 3 (`3B`)**. Falta apenas **`4B`** para fechar o **Trem 2**.
> - **Revisão cruzada entre harnesses (regra de cota):** código feito no **Antigravity** (só Gemini: `Neon`, `Carbon`, `Helium`) deve ser revisado no **Claude Code** (`cross-reviewer`) ou `dsh`; código feito no **Claude Code** deve ser revisado no **Antigravity (`Gemini 4 Neon xhigh / Carbon High`)** ou `dsh`. Toda entrega deve parar antes do commit com **Relatório Conciso de Evidências** (vídeo `.mp4` + prints + métricas conforme o caso) para permitir fast-track humano.

---

## 4. Protocolo de Gate de Schema/Contrato e Fechamento

1. **Antes do Trem 2 (`2B`, `2D`, `4B`, `4C`) e do Trem 4 (`3C`, `5B`, `5C`, `5E`):** uma sessão rápida (`T1`) aplica na `main` o **Gate de Schema/Contrato** (tabelas e `PRAGMA user_version` únicos em `src/db/schema.py` + assinaturas de `src/tools/`).
2. **Durante a execução:** cada worktree exibe ao usuário apenas o plano curto da sua frente e segue o **Relatório Conciso de Evidências + Freio Pré-Commit**.
3. **Limpeza pós-merge:** após o merge do PR aprovado na `main`, remova a worktree com `git worktree remove ../.worktrees/<nome>`.
