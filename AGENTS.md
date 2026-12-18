# CapIAu-Talho — Instruções Universais para Agentes (Multi-Harness)

Estas regras valem para **qualquer harness** operando neste repositório (Antigravity, Claude Code, DeepSeek Harness `dsh`, OpenCode, Gemini CLI, Kimi Code, Hermes Agent ou Cursor).

## 1. Bússola Única e Estado Vivo

1. **Plano mestre:** leia `docs/planos/GRANDE_PLANO_UNIFICADO_2026-11.md` (Seção 4 para status/planos detalhados e Seção 6 para dificuldade `D1–D4`, modelo/raciocínio recomendado e Trens de Worktrees).
2. **Quadro de paralelismo:** leia `docs/planos/QUADRO_WORKTREES_ATIVAS.md` para ver hotspots (`H1–H6`) e o protocolo de Gate antes de abrir frentes simultâneas.
3. **Economia de contexto (obrigatório):** **NÃO leia** `site/plano.html`, `site/assets/js/plano.js` nem `site/GUIA_DIDATICO_GRANDE_PLANO.md` durante programação, auditoria ou debug. Eles só são atualizados após o `git commit` se o usuário confirmar explicitamente.

## 2. Check-in Obrigatório de Sessão (Antes de Editar)

Antes de alterar qualquer arquivo ou abrir um subagente:

```powershell
git fetch origin
python scripts/status_worktrees.py
```

- Verifique quais branches/worktrees estão ativas e se algum **Hotspot (`H1–H6`)** necessário já tem dono.
- **Apresente apenas o plano curto** ao usuário (bloco escolhido, arquivos/hotspots que vai tocar, worktree alvo e estratégia de subagentes) antes de iniciar implementações grandes em mais de uma frente.

## 3. Regras de Worktrees Simultâneas & Fan-Out

1. **Uma worktree por frente simultânea:** nunca trabalhe com dois agentes ou sessões no mesmo checkout.
   - Exemplo: `git worktree add ../.worktrees/wt-2c-viewport -b feat/2c-viewport origin/main`
2. **Um arquivo = um dono:** antes de paralelizar subagentes, o orquestrador (`T1`) trava o contrato em código (schemas Pydantic, assinaturas JS, rotas) na branch/worktree base.
3. **Proibido alterar `src/db/schema.py` (`PRAGMA user_version`) em paralelo:** toda mudança de schema compartilhado exige um **Gate rápido na `main`** antes de disparar o Trem seguinte.
4. **Hotspots proibidos em paralelo (`H1–H6`):**
   - `H1`: `src/ui/js/player.js` + `src/ui/js/renderCache.js`
   - `H2`: `src/ui/js/timelineState.js` + `src/ui/js/timelineInteraction.js`
   - `H3`: `src/db/schema.py` + `src/db/operations.py`
   - `H4`: `src/services/chat_agent.py` + `src/api/routes/narrative.py`
   - `H5`: `src/ui/js/sequenceIndex.js` + `src/ui/js/panels.js`
   - `H6`: `src/export/video_render/modelo.py` + `src/export/video_render/comando.py`

## 4. Guardrails Técnicos & Revisão Cruzada entre Harnesses

- Respeite `.agents/rules/nle-parity-and-media-lifecycle.md`:
  - Emparelhamento `transitionId`, handles com `tpad=clone`, proibição de dip-to-black espúrio em `cross_dissolve`.
  - Liberação explícita de GPU/VRAM: toda invalidação ou descarte de cache deve chamar `bitmap.close()`.
  - Toda refatoração de player/render exige a bateria composta multipista em cascata (`autoteste_composicao_multipista_cascata.mjs`, `test_render_composicao_multipista_cascata.py`, `pytest tests/render_regressao -k canonico`).
- **Cota e Revisão Cruzada entre Harnesses:**
  - No **Antigravity**, use **apenas modelos Gemini nativos** (`Neon`, `Carbon`, `Helium` — `Helium` substitui o `Hydrogen` em `T3` e `T2-leve`) — **nunca** gaste cota de modelos Claude lá.
  - Use **Claude (`Opus 5.5` / `Sonnet 5.5` / `Haiku 5.5`) exclusivamente no Claude Code**.
  - **Troca cruzada na revisão (`T4`):** diff feito no **Antigravity** → revisar no **Claude Code** (`cross-reviewer`) ou `dsh`; diff feito no **Claude Code** → revisar no **Antigravity** (`Gemini 4 Neon xhigh` / `Carbon High`; `Helium` não atua como juiz único de `T4`) ou `dsh`; diff feito no **`dsh`** → revisar no **Antigravity** ou **Claude Code**.
  - **Dispensa:** PR que só altera documentação (`docs/`, `site/`, arquivos `.md`) **não precisa de revisão cruzada**; basta `python scripts/verificar_docs.py` sem novos problemas.
- Em docs: siga `.agents/skills/github-docs-and-wiki-standard/SKILL.md` (GFM pipe tables, SVGs em vez de Mermaid complexo, sem blocos `env` não declarados em `.env.example`).

## 5. Teste Integrado de Baixa Inferência, Relatório de Evidências & Freio Pré-Commit

Siga estritamente `.agents/rules/fluxo-entrega-teste-commit-diario.md`:

1. Execute testes integrados combinando o recurso novo com ferramentas já existentes (`pytest`, `tests/render_regressao/`, `node tests/autoteste_*.mjs`, `python scripts/verificar_docs.py`), preferindo CLI/Python/FFmpeg ou JSON enxuto via WebMCP em vez de inspeções caras de HTML/DOM.
2. **Timeline pronta de teste manual (`Making of Monstro`, `project_id = 2`):** sempre que a entrega envolver recursos testáveis no editor (timeline, player, áudio, vídeo, cor, legendas, efeitos, IA/clones, exportação), crie uma timeline pronta no projeto **`Making of Monstro`** (`project_id = 2`) usando arquivos reais existentes desse projeto (ex.: `Teste <Bloco> — <Tema>`) e informe o nome/ID da timeline no Relatório de Evidências junto ao roteiro curto.
3. **WebMCP (`navigator.modelContext`, Chrome Dev):** quando disponível, use-o apenas para inspecionar estado vivo sem scraping de DOM e **pré-armar a cena/playhead na aba** — **nunca** aprove um teste no lugar do humano.
4. **Pasta única de evidências (`evidencias/`, fora do GitHub):** salve todos os arquivos de evidência gerados em entregas/correções (`.mp4`, `.wav`, prints `.png`, `.receipt.json`, resumos) dentro de `evidencias/<YYYY-MM-DD>_<bloco>/` na raiz do projeto (pasta ignorada no `.gitignore`) — nunca apenas em pastas temporárias por ID de conversa.
5. **PARE antes do `git commit`:** entregue o **Relatório Conciso de Evidências adaptado ao caso** (em render/vídeo: link do `.mp4` gerado + prints PNG + métricas; em áudio: links + print de waveform/LUFS/null-test; em UI: estado estruturado + 1–3 prints) junto com o roteiro curto de teste manual (que o usuário pode pular se o relatório já comprovar perfeição) e peça aprovação explícita.
6. Somente após o *"aprovado"* do usuário faça o `git commit`, entregue o sumário (`Planejado` / `Realizado` / `Mudanças pelo caminho`) e pergunte se deseja atualizar o Plano Vivo (`site/`).
7. **Fase final obrigatória — documentação depois do merge na `main`:** um bloco só está concluído depois que a documentação afetada (wiki, `README.md`, `USER_MANUAL.md`, `docs/usuario/`, `docs/dev/`, `.env.example`) foi atualizada e `python scripts/verificar_docs.py` passou com 0 problemas. Siga a Seção 6.5 do Grande Plano (`docs/planos/GRANDE_PLANO_UNIFICADO_2026-11.md`); a wiki só é publicada (`scripts/deploy_wiki.py`) com o "ok" do usuário.
