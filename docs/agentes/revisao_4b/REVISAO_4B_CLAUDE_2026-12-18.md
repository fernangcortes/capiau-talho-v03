# Revisão do 4B (legendas) — Claude Code, 18/12/2026

- **Commit revisado:** `10d29ae` (`feat/4b-legendas`), base `1558bc0`
- **Revisor:** subagente `cross-reviewer` (Opus 5.5) no Claude Code. Os bugs 1 e 2 foram conferidos de novo à mão.
- **Atenção:** o 4B foi feito no Claude Code. Pela regra do `AGENTS.md`, a revisão `T4` oficial ainda deve ser feita no **Antigravity** ou no **`dsh`**. Este documento não a substitui.
- **Veredito:** **corrigir antes do merge.** Os itens 1 e 2 bloqueiam; os itens 3 a 5 dão resultado errado ao usuário.

## Testes executados

| Bateria | Resultado |
| --- | --- |
| `pytest` (`test_alucinacao`, `test_legenda_export`, `test_legendas_fonte`, `test_mcp_legendas`, `test_render_titulos`, `test_render_composicao_multipista_cascata`) | 34 passaram |
| `pytest tests/render_regressao -k canonico` | 1 passou |
| `node tests/autoteste_legenda_{agrupamento,avisos,clipes,projecao,ui}.mjs`, `autoteste_sequence_index`, `autoteste_titulo_render`, `autoteste_composicao_multipista_cascata` | todos OK |
| `python scripts/verificar_docs.py` | 3 problemas: docs gerados desatualizados (rotas, configurações e atalhos); resolver na fase de documentação pós-merge |

Os testes passam, mas não exercitam os caminhos dos bugs abaixo.

## Críticos (bloqueiam o merge)

1. **Exportar OTIO/XML sempre dá HTTP 500** — `src/api/routes/narrative.py:766`
   - A linha importa `get_setting` de `src.services.settings_service`, mas essa função não existe.
   - O `ImportError` não está no `except` interno (linha 779) e cai no `except Exception` de fora.
   - Quebra o export para Premiere, Resolve e Kdenlive mesmo em timeline sem legenda. Antes do 4B funcionava.
   - **Correção:** `SettingsService.get_settings().get("legendas.srt_ao_lado")`, como já fazem as linhas 1373 e 1606.

2. **O assistente "Gerar legendas" não funciona** — `src/ui/js/legendasUI.js:95` e `:104`
   - A linha 95 declara `const regMode`, mas a linha 104 usa `regenMode`, o que causa `ReferenceError` em todo `_lerOpcoes()`.
   - Falham "Gerar Prévia", o recálculo a cada opção e "Aplicar".
   - `autoteste_legenda_ui.mjs` não chama `_lerOpcoes`, por isso passa.

## Altos

3. **Karaokê com texto editado acende as palavras errado** — `src/ui/js/tituloRender.js:194-198` e `estadoTitulo` (`:57-59`)
   - O desenho usa os tempos redistribuídos, mas a chave de estado ainda usa as palavras originais.
   - No export, `titulos.py:314` reaproveita um único PNG por chave. No player, o `renderKey` (`playerTextOverlay.js:125-140`) não muda e não há redesenho.
   - Com 3 palavras editadas para 4, a quarta nunca acende.

4. **Regenerar só um trecho (IN–OUT ou uma pista) apaga as legendas do resto** — `src/ui/js/legendaClipes.js:190` e `:149`
   - `removerIds` pega todas as legendas não editadas, sem filtrar pela faixa nem pela pista.
   - As legendas editadas fora do trecho viram "órfãs" (linha 161). O Ctrl+Z desfaz, mas a perda é silenciosa.

5. **ASS e VTT por palavra ignoram a edição de texto no karaokê** — `src/export/subtitles_export.py:336` e `:240-251`
   - O texto é montado de `legenda.palavras[].t`; a edição só marca `editada: true`.
   - A correção do usuário sai no SRT e no vídeo queimado, mas não no `.ass` nem no `.vtt`.

## Médios

6. **`idioma` sem validação no nome do arquivo** — `subtitles_export.py:629`, `narrative.py:707/732`, `handlers.py:1678`
   - Com `?idioma=x/../../../evil`, no Windows grava fora de `EXPORTS_DIR`.
   - **Correção:** validar com `^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$`.
7. **21 das 22 configurações `legendas.*` não são lidas** — `settings_registry.py:644-781`
   - Só `srt_ao_lado` é usada. Mudar `max_cpl`, `max_cps`, `pre_roll_quadros` etc. no painel não tem efeito, porque `legendasUI` usa `REGRAS_*_PADRAO` fixas.
8. **Karaokê polui o filtro "Leg. c/ aviso"**
   - `agruparDinamico` fecha cada bloco em `proxIni - 1 quadro` (`legendaAgrupamento.js:578`), e o aviso de INTERVALO dispara abaixo de 2 quadros.
   - Além disso, `cuesParaClipes` grava as regras clássicas (`dur_min` 0,83 s, 17 cps) também no modo dinâmico.
9. **O índice compara cada legenda com a "próxima" errada** — `sequenceIndex.js:615-627` e `:189`
   - A ordem vem do array de clipes, não do tempo.
   - `avaliarCue` é chamado sem os cortes de vídeo, então o selo "PISCA CORTE" nunca aparece.
10. **DCP força 24 fps** (plausível) — `subtitles_export.py:437-438, 481, 504`
    - O modal (`panels.js:2670-2681`) não envia `fps_destino`. Numa sequência de 30 fps, o tempo do XML escorrega 25%.
11. **Corrida entre o MCP e o salvamento automático** (plausível) — `handlers.py:1630`
    - `update_sequence_subtitles` grava `sequence_json` direto no banco, sem atualizar `updated_at`.
    - O `clip_id` aceita qualquer clipe, inclusive GC/lower third.
12. **Legenda de fala criada pelo MCP aparece no centro da tela** — `handlers.py:1590-1630`
    - O clipe é criado sem `posY`.

## Baixos

- **ASS sem escape:** `{`, `}` e `\` no texto não são escapados (`subtitles_export.py:336-338`).
- **REVISAO.md:** um `|` no texto quebra a tabela (linha 581).
- **Máscara de desfoque do karaokê:** não neutraliza a cor dos `span.leg-pal` nem o `webkitTextStroke` (`tituloRender.js:180-215`).
- **Código morto:** `markSubtitleReviewed` (`sequenceIndex.js:233`) não é chamado e altera `STATE.activeTimelineCuts` sem passar por `_setCuts`.
- **Modal de export usa a versão salva no banco:** legendas aplicadas e ainda não salvas não saem no arquivo.
- **Cenários de render sem efeito:** `tests/render_regressao/cenarios/21..23_legenda_*.json` não têm função `test_NN_…` que os carregue nem referência aprovada. Por isso o render de legenda não tem regressão.

## Verificado sem defeito

- **Paridade de posição player × ASS × SRV3:** dir 42%, esq 58%, topo 8%, base 92%.
- **Primeira palavra do karaokê:** player e `\k` do ASS acendem no início do bloco.
- **Legendas de som (CC):** ficam fora do vídeo queimado.
- **Formatos de tempo:** SRT com vírgula, VTT/ASS com ponto; horas acima de 99 sem corte.
- **Ticks do Interop:** 0–249, corretos.
- **Undo:** `addTextClips` usa uma única transação de histórico.
- **Banco:** sem mudança de schema (`PRAGMA user_version`).
- **GPU:** nenhum `ImageBitmap` criado e nenhuma mudança em `player.js`/`renderCache.js`.
- **Segurança:** `innerHTML` passa por `_esc`; não há `eval`.

## Merge e dados

- **Hotspots com dono:** em H2, `wt-2d-t4-abas` e `wt-2d-t4-clipboard` têm `timelineState.js` e `timelineInteraction.js` modificados sem commit. Em H4, `wt-2d-t4-api` tem `narrative.py` modificado.
- **Dados reais em repo público:** `tests/fixtures/legendas_golden_ptbr.json` contém transcrições reais das entrevistas do Making of Monstro, com nomes completos de terceiros.
  - O repositório é **público** e a branch já foi enviada.
  - **Decisão pendente do Fernando:** manter ou trocar por texto sintético. Se trocar, o histórico da branch ainda guarda a versão antiga.

## Próximos passos sugeridos

1. Corrigir os itens 1 a 5.
2. Adicionar testes para a rota `/export/otio` e para `_lerOpcoes()` do diálogo.
3. Ligar os cenários 21 a 23 em `test_export_quadros.py` e aprovar as referências.
4. Fazer a revisão `T4` no Antigravity ou no `dsh`.
