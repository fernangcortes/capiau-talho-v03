## Bloco do Grande Plano
- **Estágio / Bloco:** (ex.: `2C`, `2A.2`, `3A + 3A-web`, `4A`)
- **Worktree / Branch:** (ex.: `feat/2c-viewport`)
- **Harness / Modelos usados:** (ex.: `Antigravity: Orchestrator Neon/Carbon High -> Neon Medium + Helium High`)

## Verificação de Paralelismo e Hotspots
- [ ] Rodei `python scripts/status_worktrees.py` antes do PR e confirmei zero colisão nos hotspots (`H1–H6`)
- [ ] Não alterei `PRAGMA user_version` (`src/db/schema.py`) em paralelo com outra branch ativa (ou segui o Gate na `main`)

## Checklist de Qualidade e Protocolo
- [ ] Testes automatizados integrados executados (`pytest` / `tests/render_regressao/` / `node tests/autoteste_*.mjs`)
- [ ] `python scripts/verificar_docs.py` sem novos problemas
- [ ] Guardrails NLE respeitados (`bitmap.close()`, `tpad=clone`, teste multipista em cascata quando aplicável)
- [ ] Revisão cruzada entre harnesses realizada (Antigravity ↔ Claude Code / `dsh`) — dispensada em PR só de documentação (`docs/`, `site/`, `.md`)
- [ ] **Relatório Conciso de Evidências entregue (vídeo/prints/métricas conforme o caso) e aprovado pelo usuário (via evidências ou teste manual no editor)**
