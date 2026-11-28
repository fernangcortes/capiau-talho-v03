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

## 3. Onda Atual Autorizada — **Trem 1** (Imediato pós-`2A`)

As frentes abaixo têm **zero sobreposição de hotspots** e podem rodar em **worktrees simultâneas**:

| Worktree / Branch | Bloco | Dificuldade | Hotspots Reservados | Comando de Criação |
| :--- | :---: | :---: | :--- | :--- |
| `wt-2a-evid` / `feat/2a-evidencia-render` | **2A-evid** (Vitrine Ampla & Evidências) | `D2` | Sem hotspot (`tests/render_regressao/`, `scripts/`) | `git worktree add ../.worktrees/wt-2a-evid -b feat/2a-evidencia-render origin/main` |
| `wt-2c-viewport` / `feat/2c-viewport` | **2C** (Multi-Track & Reverso) | `D2/D3` | `H1` (`player.js`) | `git worktree add ../.worktrees/wt-2c-viewport -b feat/2c-viewport origin/main` |
| `wt-2a2-indice` / `feat/2a2-indice-onda1` | **2A.2** (Onda I do Índice) | `D2` | `H5` (`sequenceIndex.js`) | `git worktree add ../.worktrees/wt-2a2-indice -b feat/2a2-indice-onda1 origin/main` |
| `wt-3a-mcp` / `feat/3a-mcp-webmcp` | **3A + 3A-web** (MCP + WebMCP) | `D3` | `H4` (`src/tools/`, `src/mcp/`, `webmcp.js`) | `git worktree add ../.worktrees/wt-3a-mcp -b feat/3a-mcp-webmcp origin/main` |
| `wt-4a-cor` / `feat/4a-cor-tecnica` | **4A** (Cor Técnica `G0–G2c`) | `D4` | `src/color/`, `capacidades.py`, `cor.py` | `git worktree add ../.worktrees/wt-4a-cor -b feat/4a-cor-tecnica origin/main` |

> **Notas operacionais:**
> - `2C` entra no **Trem 1** por ser curto (~3–4 dias) e fechar os defeitos #6 e #8 do `player.js` antes de `2B` extrair `audioCadeia.js` no **Trem 2**.
> - **Revisão cruzada entre harnesses (regra de cota):** código feito no **Antigravity** (só Gemini 4) deve ser revisado no **Claude Code** (`cross-reviewer`) ou `dsh`; código feito no **Claude Code** deve ser revisado no **Antigravity (`Gemini 4 Carbon High`)** ou `dsh`. Toda entrega deve parar antes do commit com **Relatório Conciso de Evidências** (vídeo `.mp4` + prints + métricas conforme o caso) para permitir fast-track humano.

---

## 4. Protocolo de Gate de Schema/Contrato e Fechamento

1. **Antes do Trem 2 (`2B`, `2D`, `4B`, `4C`) e do Trem 4 (`3C`, `5B`, `5C`, `5E`):** uma sessão rápida (`T1`) aplica na `main` o **Gate de Schema/Contrato** (tabelas e `PRAGMA user_version` únicos em `src/db/schema.py` + assinaturas de `src/tools/`).
2. **Durante a execução:** cada worktree exibe ao usuário apenas o plano curto da sua frente e segue o **Relatório Conciso de Evidências + Freio Pré-Commit**.
3. **Limpeza pós-merge:** após o merge do PR aprovado na `main`, remova a worktree com `git worktree remove ../.worktrees/<nome>`.
