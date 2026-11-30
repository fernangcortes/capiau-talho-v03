# Revisão cruzada — Estágio 3A (correções `c928eea`) no Antigravity

> **Para quem:** Antigravity com **Gemini 4 Carbon High** (regra de cota: código feito no Claude Code é revisado no Antigravity ou no `dsh`; não use modelos Claude aqui).
> **Modo:** somente leitura. Não edite código, não faça commit, não faça push. O único arquivo que você pode criar é o relatório no fim deste documento.
> **Economia de contexto:** não leia `site/plano.html`, `site/assets/js/plano.js` nem `site/GUIA_DIDATICO_GRANDE_PLANO.md`.

## 1. O que revisar

- **Worktree:** `C:\Users\Programação\Desktop\.worktrees\wt-3a-mcp`
- **Branch:** `feat/3a-mcp-webmcp`
- **Commit a revisar:** `c928eea` — `fix(mcp): perfil lite na execucao, ponte ao vivo para uma aba e recorte sinalizado nas leituras`
- **Base de contexto:** `bf1f600` (entrega original do 3A, já revisada no Claude Code; não é o alvo agora).

```powershell
git -C "C:\Users\Programação\Desktop\.worktrees\wt-3a-mcp" show --stat c928eea
git -C "C:\Users\Programação\Desktop\.worktrees\wt-3a-mcp" diff bf1f600 c928eea -- src tests
```

Arquivos de código do commit: `src/mcp/server.py`, `src/mcp/safety.py`, `src/mcp/ui_bridge.py`, `src/api/routes/mcp.py`, `src/tools/handlers.py`, `src/tools/schemas.py`, `src/ui/js/webmcp.js`, `tests/test_mcp_3a.py`, `tests/autoteste_webmcp.mjs`. Hotspot tocado: `H4` (dono: esta worktree). Nenhum de `H1`, `H2`, `H3`, `H5`, `H6`.

## 2. O que o commit pretende corrigir

| # | Problema encontrado na 1ª revisão | Correção | Onde |
| :--- | :--- | :--- | :--- |
| 1 | Perfil `lite` (leitura) executava tools exclusivas do `full`; `tools/list` aceitava subir de `lite` para `full` | `tools/call` recusa com `-32602` se o perfil da conexão não está em `spec.profiles`; `params.profile` só reduz | `server.py` `_execute_method`, `_handle_tools_call` |
| 2 | Ponte ao vivo mandava cada comando para **todas** as abas: edição duplicada e `save_timeline` criando N timelines | Broker entrega a **uma** aba (foco mais recente, senão a última conectada); evento SSE `hello` com `client_id`; `POST /api/mcp/ui-focus` | `ui_bridge.py`, `routes/mcp.py`, `webmcp.js` (`_installUiFocusReporter`, parser do `hello`) |
| 3 | Falha do handler (`{"ok": false}`) saía `isError: false` | `isError` derivado da saída do handler (`ok: false` ou texto iniciado por `Erro`/`Error`) | `server.py` `_handler_reported_failure`, `_format_tool_success` |
| 4 | `delete` ao vivo filtrava só o próprio clipe: sobrava o áudio do `link_id` e a face da transição (`transitionId`) no vizinho | Usa `TIMELINE_STATE.liftDeleteClip` + `validateTransitions` | `webmcp.js` `_execLiveEditCut` (ação `delete`) |
| A | Limite de 32k cortava só o texto; `structuredContent` ia inteiro | Limite em `CAPIAU_MCP_MAX_OUTPUT_CHARS`; acima dele sem `structuredContent`, com `_meta.truncado` e dica de continuação | `safety.py`, `server.py` |
| B | `project_id` lido de `arguments` (os schemas recusam) e default calado no projeto 1; nas 3 tools com `project_id` no schema, o default 1 vencia o cabeçalho | Resolução: argumento do schema → cabeçalho/query → timeline → único projeto; sem nenhum, `isError` explicando | `server.py` `_resolve_project_for_call`; `schemas.py` |
| C | `get_transcript`: só `start_time` ou só `end_time` era ignorado; sem intervalo, 200 palavras sem aviso; com intervalo, sem teto | Limites soltos, `offset`/`limit` (padrão 1500), rodapé `tem_mais` com próximo `start_time`; carimbo a cada 40 palavras | `handlers.py` `handle_get_transcript` |
| D | Timelines inteiras estouravam o limite | Janela `start_s`/`end_s` + `offset`/`limit` com `tem_mais`/`proximo_offset` | `handlers.py` `handle_get_timeline_state`, `handle_get_timeline_by_id` |
| E | `search_media` fixo em 8; `get_video_segments` sem `offset` | `limit` (até 30); `offset` + `total`/`tem_mais` | `handlers.py`, `schemas.py` |

## 3. Pontos em que o autor tem menos certeza (olhe primeiro)

1. **Escolha da aba alvo (`ui_bridge.py`).** A aba só se anuncia ao ganhar foco ou visibilidade, ou no `hello` se `document.hasFocus()`. Sem nenhum foco, vence a última conectada, que pode ser uma aba em segundo plano. Há cenário real (painel Browser da IDE + Chrome) em que o comando cai na aba errada? A aba **não** confere se está na timeline certa, porque a UI não guarda o id da timeline carregada.
2. **Corrida no broker.** `dispatch_and_wait` monta o payload por aba antes de `call_soon_threadsafe` e grava `target_client_id` no pendente depois do envio. Confira locks, ACK de uma aba que não era o alvo e a desinscrição durante a espera.
3. **`isError` por texto.** `_ERRO_TEXTUAL_RE` marca como erro qualquer saída que comece com `Erro`/`Error`. Algum handler devolve texto legítimo começando assim?
4. **Projeto `0` quando dispensado.** Para `get_transcript`, `get_video_segments`, `get_timeline_by_id`, `export_timeline_otio` e `nle_live_*`, o contexto pode sair com `project_id=0`. Confirme que nenhum desses handlers usa `ctx.project_id`.
5. **Mudança de comportamento no chat interno.** `GetTranscriptArgs` é compartilhado com o chat: sem intervalo, o chat recebia 200 palavras e agora recebe até 1500. `get_timeline_state` só limita por padrão quando `ctx.source == "mcp"`. Isso é aceitável para o contexto do chat?
6. **Paginação da transcrição por `start_time`.** O filtro é `start_time >= próximo`. Se duas palavras têm o mesmo `start_time` na fronteira, pode repetir? O filtro `end_time <= end_time` exclui a palavra que cruza o limite final: isso é o desejado?
7. **Janela da timeline.** Com `offset`/`limit`, o clipe de vídeo e o seu áudio (`link_id`) podem cair em páginas diferentes, e as lacunas de cobertura passam a ser calculadas só na janela (o rodapé avisa). Isso confunde o agente?
8. **`_meta` com chaves em português** (`truncado`, `caracteres_originais`, `como_continuar`). A especificação MCP aceita chaves livres em `_meta`, mas recomenda prefixo. Vale prefixar (ex.: `capiau/truncado`)?
9. **Delete ao vivo e histórico.** O `delete` agora grava o histórico pelo `ts.history` interno (`liftDeleteClip`), não pelo global `TIMELINE_HISTORY`. O Desfazer (Ctrl+Z) continua desfazendo o delete feito pela ponte?

## 4. Checagens obrigatórias do repositório

- Paridade NLE (`.agents/rules/nle-parity-and-media-lifecycle.md`): o `delete` ao vivo não pode deixar face órfã de `transitionId` nem causar dip-to-black espúrio.
- VRAM: o commit não deveria tocar em cache de frames; se tocar, todo descarte precisa de `bitmap.close()`.
- Segurança: todas as rotas novas (`/api/mcp/ui-focus`) exigem `require_local_auth` (Host/Origin locais + Bearer).
- Docs: `.env.example` declara `CAPIAU_MCP_MAX_OUTPUT_CHARS`; `docs/dev/mcp_e_webmcp.md` descreve o comportamento novo.

## 5. Testes para rodar (na worktree)

```powershell
python -m pytest tests/test_mcp_3a.py -q -p no:cacheprovider
```

```powershell
node tests/autoteste_webmcp.mjs
```

```powershell
node tests/autoteste_composicao_multipista_cascata.mjs
```

Resultado do autor: `11 passed`, `6/6 baterias`, cascata sem falha. Os testes novos (`test_mcp_perfil_lite_*`, `test_mcp_ui_bridge_entrega_a_uma_aba_so`, `test_mcp_falha_do_handler_vira_isError`, `test_mcp_transcricao_paginada_*`, `test_mcp_limite_de_saida_*`, `test_mcp_timeline_com_janela_*` e a bateria 6 do Node) falharam contra o código de `bf1f600` antes da correção.

Avisos conhecidos que **não** são achados: `verificar_docs.py` acusa os atalhos gerados por causa de CRLF na cópia de trabalho (o repositório guarda LF; acontece também na `main`). A branch tem conflito com a `main` só em `docs/planos/GRANDE_PLANO_UNIFICADO_2026-11.md` e `site/plano.html`, vindo do `bf1f600`; fora do escopo.

## 6. Como entregar o resultado

Crie **somente** o arquivo `docs/agentes/REVISAO_CRUZADA_3A_GEMINI_RESULTADO.md` (não faça commit dele) com:

1. Linha de veredito: `APROVADO`, `APROVADO COM RESSALVAS` ou `REPROVADO`.
2. Tabela de achados, do mais grave ao menos grave:

| Gravidade | Arquivo:linha | Achado | Cenário concreto (entrada → resultado errado) | Sugestão |
| :--- | :--- | :--- | :--- | :--- |
| `importante` / `médio` / `menor` | `src/...:123` | ... | ... | ... |

3. Para cada item da seção 3, uma linha: `ok`, `problema (ver achado N)` ou `não verificado`.
4. Saída resumida dos três testes da seção 5.

Só aponte o que você conseguiu confirmar lendo o código ou rodando algo; se for suspeita, marque como `provável`.
