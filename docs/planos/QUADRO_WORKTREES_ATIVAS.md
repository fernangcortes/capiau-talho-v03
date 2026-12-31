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

## 3. Onda Atual Autorizada — **Trem 2 Encerrado na `main`** → Pronto para Pendências pós-`4B`, `4G` e **Trem 3**

> **Trem 1 e Trem 2 100% integrados na `main` (`9785ae5`):** `2A.2` (`acb8198`), `3A + 3A-web` (`efd3088`), `2A-evid` (`f78a287`), `2C` (`958e8df`), `4A` (`56115a8`, rev. `T4` `fd93a24`), Gate `H3` (`13d5e7a`), `2B` (`4d0f65e`, rev. `T4` backend `a6b92eb`), `2D` (`8afde06`, rev. `T4` `ba7ad7d`/`cd6e9a2`/`e19ff33`/`c9c2eed`), `4C` (`ea752a2`, rev. `T4` `8f76089`, M5/M9 `6df44f0`) e **`4B` (`9785ae5`, rev. `T4` lotes 1–4 OK: `cbf3e56`, `c69bf58`, `e57c55f`, `8d71629`)** já estão na `main`.

Todas as frentes do Trem 2 abaixo foram concluídas e todos os hotspots **`H1–H6` estão livres**:

| Worktree / Branch | Bloco | Dificuldade | Hotspots Reservados | Status |
| :--- | :---: | :---: | :--- | :--- |
| `wt-2b-audio` / `feat/2b-audio-completo` | **2B** ✅ Integrado na `main` (`4d0f65e`; revisão `T4` backend `a6b92eb`; pendências `H1`/`H2` liberadas pós-`4B`) | `D4` | `H1`, `H2` liberados | *(concluído e worktree removida)* |
| `wt-2d-abas` / `feat/2d-multi-timelines` | **2D** ✅ Integrado na `main` (`8afde06`; rev. `T4` `ba7ad7d`/`cd6e9a2`/`e19ff33`/`c9c2eed`) | `D3` | `H2`, `renderCache.js` liberados | *(concluído pós-merge na `main`)* |
| `wt-4b-legendas` / `feat/4b-legendas` | **4B** ✅ Integrado na `main` (`9785ae5`; rev. `T4` lotes 1–4 OK: `cbf3e56`, `c69bf58`, `e57c55f`, `8d71629`) | `D2/D3` | `H1`, `H2`, `H4`, `H5`, `H6` liberados | *(concluído; worktree preservada para remoção opcional)* |
| `wt-4c-parakeet` / `feat/4c-parakeet` | **4C** ✅ Integrado na `main` (`ea752a2`; revisão `T4` lote sem conflito `8f76089`; M5/M9 `6df44f0`; pendências `H4` em `0808d66` e `H5` em `c2a861e`) | `D3` | `H4`, `H5` liberados | *(concluído pós-merge na `main`)* |
| `wt-4a-cor-g2` / `feat/4a-cor-g2` | **4A** ✅ Integrado na `main` (`56115a8`, revisão `T4` `fd93a24`, docs `45d5e53`) | `D3/D4` | `H5`, `H6` liberados | *(concluído pós-merge na `main`)* |

> **Notas operacionais:**
> - **Estado atual da `main` @ `06c2873` (30/12/2026):** integrados o **Gate `H3` (`SCHEMA_VERSION = 4`)** (backup automático pré-v4 em `data/capiau.db.pre_v4_20261230_164025_508618.bak`), o **bloco `4G` (Vocabulário do Projeto — finalizado, MCP `lite=12`/`full=34`)**, o **mini-item `4F` (inserir fala na agulha, sobrescrever ou no fim)** e o **bloco `5J` (Leitor de Documentos, aba `Leitor`, `8/12` abas)**. Validado funcionalmente com evidências (`evidencias/2026-12-30_4g-4f-5j/`: `207/207` pytest, `15/16` Node — única falha pré-existente em `player.js:837`, prints reais e timeline ID `73`), **mas ainda falta a revisão cruzada `T4` no Claude Code**.
> - **Trem 2 encerrado (`9785ae5`):** `H1`, `H2`, `H3`, `H4`, `H5` e `H6` estão **todos livres** para retomar as pendências `T4` pós-`4B` de `2B` (`H1`/`H2`) e `4C` (`H4`/`H5`), revisar o commit `06c2873` (`T4` no Claude Code) ou abrir o **Trem 3** (`3B + 3B-idx`, `2B-idx`, `4D`, `5A + 5A-idx`).
> - **Revisão cruzada entre harnesses (regra de cota):** código feito no **Antigravity** (só Gemini: `Neon`, `Carbon`, `Helium`) deve ser revisado no **Claude Code** (`cross-reviewer`) ou `dsh`; código feito no **Claude Code** deve ser revisado no **Antigravity (`Gemini 4 Neon xhigh / Carbon High`)** ou `dsh`. Toda entrega deve parar antes do commit com **Relatório Conciso de Evidências** (vídeo `.mp4` + prints + métricas conforme o caso) para permitir fast-track humano.

---

## 4. Protocolo de Gate de Schema/Contrato e Fechamento

1. **Antes do Trem 2 (`2B`, `2D`, `4B`, `4C`) e do Trem 4 (`3C`, `5B`, `5C`, `5E`):** uma sessão rápida (`T1`) aplica na `main` o **Gate de Schema/Contrato** (tabelas e `PRAGMA user_version` únicos em `src/db/schema.py` + assinaturas de `src/tools/`).
2. **Durante a execução:** cada worktree exibe ao usuário apenas o plano curto da sua frente e segue o **Relatório Conciso de Evidências + Freio Pré-Commit**.
3. **Limpeza pós-merge:** após o merge do PR aprovado na `main`, remova a worktree com `git worktree remove ../.worktrees/<nome>`.
