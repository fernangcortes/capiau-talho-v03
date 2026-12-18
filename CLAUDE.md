# CLAUDE.md — Configuração Claude Code para CapIAu-Talho

@AGENTS.md
@.agents/rules/fluxo-entrega-teste-commit-diario.md
@.agents/rules/nle-parity-and-media-lifecycle.md

## Roteamento de Modelos e Worktrees (Anthropic / Claude Code)

- **Planejamento / Orquestração (`T1`, `D3–D4`):** `claude-opus-5-5` (extended thinking `high` / `ultrathink` para DSP, FFmpeg, VRAM, schema e MCP).
- **Implementação Padrão (`T2`, `D2–D3`):** `claude-sonnet-5-5` com thinking `medium` (ou `high` em `player.js`/`grafo_*`) em sessão isolada (`claude --worktree`).
- **Subagentes Rápidos (`T3`, `D1`):** `claude-haiku-5-5` (sem extended thinking) para busca de símbolos, leitura de logs grandes, `pytest` / `autoteste_*.mjs` e `verificar_docs.py`.

## Subagentes Versionados (`.claude/agents/`)

- `orchestrator-talho`: planeja contratos, verifica `scripts/status_worktrees.py` e coordena merges sem colisão de hotspots.
- `implementer-nle`: executa o plano aprovado em `isolation: worktree` respeitando paridade Player × FFmpeg e VRAM.
- `fast-tester`: roda testes automatizados e linters de documentação sem consumir tokens de Opus/Sonnet.
- `cross-reviewer`: revisor somente leitura (`Read`, `Grep`, `Glob`) para auditar o diff antes do roteiro de teste manual.

## Regra de Revisão Cruzada e Final de Turno

- **Revisão cruzada entre harnesses:** código produzido no Claude Code deve ser revisado no **Antigravity (`Gemini 4 Neon xhigh / Carbon High`)** ou no **`dsh`**; inversamente, use o `cross-reviewer` aqui no Claude Code para auditar diffs gerados no Antigravity ou no `dsh` (sem gastar cota Claude dentro do Antigravity). PR só de documentação (`docs/`, `site/`, `.md`) dispensa a revisão cruzada.
- Nunca execute `git commit` em implementação funcional antes de entregar o **Relatório Conciso de Evidências** (vídeo `.mp4` + prints PNG + métricas conforme o caso, via CLI/FFmpeg/WebMCP de baixa inferência) e o roteiro curto opcional de teste manual, recebendo aprovação explícita do usuário.
