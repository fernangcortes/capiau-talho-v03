---
always_on: true
description: "Protocolo obrigatório de pós-implementação: teste amplo integrado de baixa inferência, relatório conciso de evidências (vídeo/prints/métricas sob medida), roteiro opcional de teste manual, commit pós-aprovação e consulta para registro no Plano Vivo (site/)."
---

# Protocolo de Entrega, Teste Integrado, Relatório de Evidências, Commit e Diário Vivo

Siga este fluxo em toda implementação ou correção concluída neste repositório:

1. **Antes do commit — Teste Integrado de Baixa Inferência, Relatório de Evidências e Aprovação:**
   - Rode os testes automatizados pertinentes (`pytest`, `tests/render_regressao/`, `node tests/autoteste_*.mjs` ou linters) combinando a ferramenta nova com as ferramentas já existentes no CapIAu-Talho.
   - **Baixo custo de inferência:** priorize execução direta via CLI/Python/FFmpeg ou chamadas JSON enxutas via WebMCP (`navigator.modelContext`) em vez de varreduras caras de HTML/DOM em múltiplos turnos.
   - **Destino único das evidências (fora do GitHub):** salve todos os `.mp4`, `.wav`, prints `.png`, `.receipt.json` e resumos em `evidencias/<YYYY-MM-DD>_<bloco>/` na raiz do projeto (pasta ignorada no `.gitignore`), evitando que fiquem dispersos em diretórios efêmeros por ID de conversa.
   - Entregue um **Relatório Conciso de Evidências adaptado ao caso**:
     - **Render / Vídeo / Cor / Títulos / Legendas / Geometria:** link clicável do vídeo `.mp4` gerado + prints PNG dos quadros críticos (ou tira `referência | atual | diff ×8`) + métricas do `.receipt.json` / `ffprobe` (frames, duração, cor).
     - **Áudio (WebAudio / FFmpeg / Ducking / Denoise / VU):** links dos arquivos de áudio/vídeo (`antes` vs `depois`) + print PNG compacto de waveform / curva de ganho / espectro + `LUFS-I`, `True Peak (dBTP)` e residual de *null test*.
     - **UI / Timeline / Índice / Dock / Clone IA:** prints reais de **cada ação do roteiro executada diretamente no editor em execução** (via script Playwright headless com banco isolado e 0 tokens de DOM hoje, ou via WebMCP `navigator.modelContext` após o Estágio `3A-web`) + estado estruturado em JSON (autoteste Node ou WebMCP, sem dump de DOM) + arquivo exportado (`.csv`/`.otio`) quando houver. Ver [`docs/GUIA_TESTES_EVIDENCIA_UI_E_WEBMCP.md`](../../docs/GUIA_TESTES_EVIDENCIA_UI_E_WEBMCP.md).
     - **Backend / Busca / OCR / MCP:** tabela concisa de entradas reais → resultados/latência e validação de contrato.
   - Quando a mudança tocar a interface, player, timeline, áudio, ingestão, busca, chat ou exportação, **crie uma timeline pronta de teste manual no projeto `Making of Monstro` (`project_id = 2`)** usando os arquivos reais existentes no projeto (citando nome e ID no relatório) e entregue junto um **roteiro curto numerado de teste manual no editor CapIAu-Talho** (o usuário pode **pular o teste manual** caso o Relatório Conciso de Evidências já comprove que ficou perfeito).
   - **Peça aprovação explícita do usuário** antes de criar o `git commit`. Nunca commite código funcional sem essa aprovação (salvo ordem explícita do usuário em contrário).

2. **Após o usuário testar (ou aprovar via relatório) — Commit e Sumário:**
   - Execute imediatamente o `git commit` das alterações aprovadas (mensagens convencionais: `feat(...)`, `fix(...)`, `refactor(...)`, `docs(...)`).
   - Apresente um **sumário conciso do chat** cobrindo:
     - **Planejado:** o objetivo original / sub-estágio do plano.
     - **Realizado:** o que foi entregue (arquivos principais e hash do commit).
     - **Mudanças pelo caminho:** desvios, descobertas, bugs extras corrigidos ou itens adiados.
   - Em seguida, **pergunte ao usuário**:
     > *"Deseja que eu registre esta entrega na ferramenta de acompanhamento didático (`site/plano.html` e `site/GUIA_DIDATICO_GRANDE_PLANO.md`)?"*

3. **Fase final obrigatória — documentação depois do merge na `main`:**
   - Assim que a implementação aprovada estiver mergeada na `main`, abra uma sessão curta (`T3`, `D1`) para atualizar a documentação **onde for necessário**, conferindo cada afirmação no código: página temática da `wiki/`, tabela **Recursos e status** do `README.md`, `USER_MANUAL.md` (seção do tema + "Novidades"), `docs/usuario/`, `docs/dev/`, `.env.example` (variáveis novas) e notas de "resolvido em `<hash>`" em propostas que citavam o bug como aberto.
   - Rode os geradores que se aplicarem: `node scripts/gerar_atalhos.mjs` (atalhos), `python scripts/gerar_docs_api.py` (rotas) e `python scripts/gerar_docs_configuracoes.py` (configurações do painel).
   - Valide com `python scripts/verificar_docs.py` (0 problemas) e faça o commit `docs(<bloco>): atualizar documentação pós-merge`.
   - A wiki só vai ao ar com `python scripts/deploy_wiki.py` depois do "ok" do usuário. Tabela completa do que atualizar e mapa da wiki: Seção 6.5 do `docs/planos/GRANDE_PLANO_UNIFICADO_2026-11.md`.
   - O bloco só é considerado **concluído** depois desta fase.

4. **Registro sob confirmação e Blindagem de Tokens:**
   - **Somente se o usuário responder positivamente**, atualize:
     1. `site/assets/js/plano.js` (e `site/plano.html` caso contadores/status no HTML estático precisem refletir a mudança);
     2. `site/GUIA_DIDATICO_GRANDE_PLANO.md`;
     3. `site/contribuir.html#roadmap` (se impactar algum marco exibido ali);
     4. O cabeçalho/tabela de `docs/planos/GRANDE_PLANO_UNIFICADO_2026-11.md`;
     e faça o commit dessa atualização documental (`docs(plano): registrar entrega ...`).
   - **Regra de ouro de economia de tokens:** Durante tarefas comuns de desenvolvimento, auditoria ou correção de código, **NÃO leia** `site/GUIA_DIDATICO_GRANDE_PLANO.md`, `site/plano.html` nem `site/assets/js/plano.js` (eles são documentação humana isolada do contexto de código).
