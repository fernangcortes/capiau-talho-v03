# Plano `4G` — Vocabulário do Projeto: nomes certos e regras de estilo na transcrição e nas legendas

> **Status:** Fase 0 concluída em 20–21/12/2026 (decisões na Seção 2). **Implementação finalizada na `main` em `06c2873` (30/12/2026)** — Gate `H3` (`SCHEMA_VERSION = 4`: `doc_type='credits'`, `realm='referencia'`, colunas `regra`/`nivel` em `transcript_correcao`, backup pré-v4 em `data/capiau.db.pre_v4_20261230_164025_508618.bak`), `src/nlp/vocabulario.py`, 7 rotas `/api/vocabulario/*`, regras de estilo em fonte única (`4G.5`: `src/legendas/regras_estilo.json`, 6 regras), Whisper `initial_prompt` e Parakeet hotwords opt-in (`4G.4`), aviso `NOME_SUSPEITO`, `vocabularioUI.js` e opção `Referência (fora do projeto)` (`4G.3`), e tools MCP `revisar_nomes`/`aplicar_correcao_nome` (`lite = 12`, `full = 34`).
> **Validação:** validado funcionalmente com evidências (`evidencias/2026-12-30_4g-4f-5j/`: `207/207` pytest, `15/16` Node — única falha pré-existente em `player.js:837`, prints reais e timeline ID `73`), **mas ainda falta a revisão cruzada `T4` no Claude Code**.
> **Entregas anteriores na `main` (22/12/2026):** nomes ensinados ao motor e grafia conferida (`6abad4a`); importar créditos, conferir contra o cadastro e avisar antes de transcrever (`e129a53`, parte do `4G.1`).
> **Evidências da Fase 0:** `evidencias/2026-12-20_nomes-contexto/` (fora do Git), com `RESUMO.md`, os scripts de medição e os pares rotulados à mão.

## 1. O problema, medido

A transcrição do projeto 2 (Making of Monstro, 106.721 palavras, 437 vídeos) tem **cerca de 290 nomes próprios escritos errado e 970 certos**, ou seja, quase 1 em cada 4.

- A personagem Karin aparece certa **1 vez** e errada **85** ("Karen", "Karine", "Karim", "Karina", "Cain").
- Mabel aparece como "Amabel": o artigo "a" grudou no nome.
- O nome certo existe nos documentos do próprio projeto:
  - o roteiro, em `production_doc` 3;
  - os créditos finais, em `makingof/CREDITOS_DO_FILME.md`;
  - o cadastro de pessoas e entidades.

**Hoje nada disso chega à transcrição nem às legendas.**

- O que já existe, `src/nlp/name_fixer.py` e `src/nlp/nomes.py`, só corrige título, descrição, resumo e tags da decupagem.
- O dicionário cadastrado (`person.aliases`) tem **regras que contradizem os créditos**. Os créditos valem (decisão de 21/12/2026), então estas regras estão **erradas**:
  - "Wambier → Zambier": o certo é **Wambier** (confirmado pelo Fernando);
  - "Johnny Schneider → Jones Schneider": os créditos trazem outro sobrenome;
  - "Emily Montenegro → Millie": apaga o sobrenome, e a grafia nos créditos é "Mille".
- O estrago é pequeno: 1 vídeo na decupagem para cada regra. A semente em `name_fixer.py` (`SEMENTE`) tem o mesmo erro e é corrigida no 4G.1.

## 2. Decisões do Fernando (21/12/2026)

| Pergunta | Decisão |
|---|---|
| Automático ou sugestão? | **Automático só no nível de certeza**; o resto vira sugestão para revisar. |
| Corrigir os 437 vídeos já transcritos? | **Sim, dentro do `4G`**, servindo de teste, **com relatório antes de gravar**. |
| Guardar a palavra original? | **Sim**: é preciso ver como o texto foi gerado e como ficou depois da revisão. Vai para uma tabela de histórico, com Gate `H3`. |
| Ficha técnica e créditos | Estão em `makingof/CREDITOS_DO_FILME.md` (fora do Git), transcritos do rolo de créditos. **São a fonte de maior autoridade para a grafia** (confirmado em 21/12/2026: "Wambier é o correto"). |
| Cadastro "Más" | **Não existe essa pessoa**: é erro e sai do cadastro. |
| Cadastro "pendrive roxo" | É **objeto**: funde com a entidade de objeto de mesmo nome. |
| Cadastro "Elvis Presley" | Disco ou quadro que aparece nos bastidores. Precisa de um jeito de marcar **"aparece na imagem, mas não é do projeto"**. |
| Cadastro "seguro equipamentos" | É uma pessoa real, o responsável pelo seguro, e o nome não é lembrado. Fica como pessoa sem nome próprio e **não entra** no vocabulário. |
| 16 personagens do roteiro (`suggested`) | Ganham uma **fase de confirmação** no `4G.1`. |
| Vocabulário nos motores | Vale para **local e nuvem**. A pergunta do Fernando sobre nuvem está respondida na Seção 4. |

## 3. Desenho em camadas, com uma fonte única de vocabulário

```
Créditos (autoridade 1) ─┐
Roteiro: personagens ────┤
Cadastro confirmado ─────┼─► vocabulario_do_projeto()  ──►  (a) motor ASR: novas transcrições
Dicionário errado→certo ─┤         │                      ──►  (b) revisão da transcrição: acervo e novas
Correções humanas ───────┘         │                      ──►  (c) aviso no painel de legendas
                                   └─ lista de palavras comuns do projeto (nunca trocar)
```

### 4G.1 — Vocabulário e curadoria (D2, sem hotspot)

- `src/nlp/vocabulario.py::vocabulario_do_projeto(project_id)` devolve, para cada nome:
  - a grafia certa;
  - de onde veio (créditos, roteiro ou cadastro);
  - o papel (equipe, personagem ou lugar);
  - as variações conhecidas ("soa como");
  - um peso.
- Ela **substitui** a leitura espalhada do `name_fixer` (contrato em código, não em texto).
- **Importar os créditos** como documento do projeto (`production_doc`), com uma lista de pares papel → pessoa. O `CHECK` de `doc_type` só aceita `script`, `outline`, `notes` e `other`: o documento entra como `other` e ganha o tipo `credits` no Gate `H3` do 4G.2.
- **Fase de confirmação**, no painel de Entidades que já existe:
  - confirmar os 16 personagens do roteiro;
  - resolver os conflitos entre fontes, como roteiro "Jonathan" × créditos "Johnatan";
  - mostrar lado a lado cadastro × créditos, com os créditos pré-selecionados, e o Fernando confirma (exemplos: "Tim" × Timm, "Rafael" × Raphael, "Suzana Mabel" × Suzana Maria, "Felipe" × Filipe, "Zambier" × Wambier);
  - limpar os 4 casos da Seção 2.
- **Revisar o dicionário errado→certo contra os créditos** antes de qualquer uso novo, para não espalhar "Zambier".
- **Lista de "nunca trocar"**: palavras que aparecem em minúscula no próprio projeto ("mais", "assim", "cara", "vamos") e nomes de terceiros que também aparecem nas falas, como Dolby Atmos e uma cantora citada numa entrevista.

### 4G.2 — Revisão da transcrição sem retranscrever (D3, Gate `H3`)

Este é o "ajuste automático opcional" que o Fernando pediu. Ele **lê a transcrição pronta** e aplica as regras novas, sem gerar o áudio de novo. Há três jeitos de rodar, e todos usam a mesma função:

| Jeito | O que faz | Custo |
|---|---|---|
| **Local** (botão "Revisar nomes", ingestão e lote) | Regras de certeza + semelhança com guardas | Zero, segundos |
| **API (LLM de texto)** | Só para os **trechos suspeitos**: manda a frase + o vocabulário + a cena do roteiro e pede "trocar / manter / não sei" | Centavos (~300 frases no projeto 2) |
| **MCP** (`revisar_nomes`, `aplicar_correcao_nome`) | Deixa um harness fazer a revisão, sempre como **proposta** que o humano aprova | O do harness |

**Níveis** (medidos na Fase 0, com rótulo humano par a par):

| Nível | Regra | Na medição | Destino |
|---|---|---|---|
| Certeza | Dicionário errado→certo **revisado** + "mesmo som" ou "artigo colado", com maiúscula, numa forma que nunca aparece em minúscula no projeto | 167 + ~50 corretas, **0 erradas** | Aplica sozinho e registra no histórico |
| Provável | Grafia parecida (≥ 0,85) com as mesmas guardas | 49 corretas, 14 erradas | Sugestão |
| Duvidoso | O resto, e casos de duas palavras em conflito ("Nunes") | — | Sugestão, ou a API decide |

- **Re-escuta dirigida (opcional e local):** para cada suspeito, recorta 4–8 s em volta e transcreve só esse trecho com o vocabulário (Whisper local). Se o motor, com o vocabulário, ouvir o nome do vocabulário, a suspeita vira prova de áudio.
  - Exemplo medido: 18 s levaram ~10 s de CPU.
  - Com ~300 suspeitos, a estimativa é de 15 a 25 minutos para o projeto inteiro, contra horas para retranscrever tudo.
- **Histórico (Gate `H3`):** tabela `transcript_correcao` com as colunas:
  - `transcript_id`, `video_id`, `antes`, `depois`, `regra`, `nivel`;
  - `origem` (local, api, mcp, humano ou motor);
  - `status` (aplicada, sugerida, rejeitada ou desfeita);
  - `criado_em`.
  - `transcript.word` passa a guardar o texto revisado e o original fica no histórico. Assim dá para ver "como foi gerado × como ficou" e desfazer.
- **No mesmo Gate:** um jeito de marcar "aparece na imagem, mas não é do projeto" (o caso "Elvis Presley").
  - Proposta: novo valor `realm = 'referencia'` em `entity`.
  - Hoje o `CHECK` só aceita `production` e `story`, então mudar exige recriar a tabela; por isso entra no Gate.
- **Acervo (437 vídeos):**
  - roda em modo **relatório**: "N trocas automáticas, M sugestões", por vídeo e por nome;
  - nada é gravado sem o "ok";
  - é o teste de aceitação do bloco.

### 4G.3 — Aviso "nome suspeito" no painel de legendas (D2, depois do `4B`)

- Cada sugestão pendente aparece como aviso na legenda, com os botões "trocar aqui", "trocar em todas", "manter" e "não é nome".
- **Toda decisão humana alimenta o vocabulário.**
  - É o que o Descript faz: depois de 3 correções iguais, o termo entra no glossário sozinho.
  - Aqui, uma correção aceita vira proposta de regra errado→certo, que precisa de confirmação.
- **"Manter" vale para aquela ocorrência**, para a próxima rodada não insistir. Exemplos:
  - a atriz discute a pronúncia "Karin ou Karen";
  - um documentarista citado com o sobrenome "Nunes" é outra pessoa, não a atriz Wol Nunnes.

### 4G.4 — Vocabulário no motor, para transcrições novas (D2, `motores.py`)

| Motor | Parâmetro | Situação |
|---|---|---|
| faster-whisper (local) | `initial_prompt` (ou `hotwords`) | **Testado na Fase 0: 4 de 4 nomes corrigidos**, com +8 % a +53 % de tempo. O `hotwords` mudou "Mas a" para "Mas na"; preferir `initial_prompt`. |
| AssemblyAI Universal-3 Pro | `keyterms_prompt` (lista de termos; não combinar com `prompt`) + `custom_spelling` (troca de/para depois da transcrição) | **Testado em 21/12/2026** (3 trechos reais, `evidencias/2026-12-20_nomes-contexto/exp_aai.json`): aceito de primeira. Sem a lista saíram "Amabel" (2×), "Karim" (2×), "Juliana", "Yasmin Santana" e "Karen", os mesmos erros do banco. Com a lista, todos saíram certos, menos "Juliane" (não "Julianne"). Efeito colateral: "Karen ou Karin?" virou "Karin ou Karin?". |
| Deepgram Nova-3 | `keyterm` (termos simples, sem peso) | Português suportado, inclusive no modo multilíngue. Os documentos falam em ~100 termos ou ~500 tokens. Não testado. |
| Parakeet (sherpa-onnx) | `hotwords_file` + `modified_beam_search` | **Não funcionou**: o sherpa pula os hotwords porque falta `bpe.vocab` na pasta do modelo. Fica para depois (gerar o `bpe.vocab` ou usar o *word boosting* GPU-PB do NeMo, que suporta TDT). |
| Canary / SenseVoice | — | Sem parâmetro de vocabulário no caminho atual. Só a camada (b). |

- **Cuidado comum a todos os motores:** o vocabulário "achata" casos legítimos (a discussão "Karin ou Karen").
- Por isso a camada (b) roda **também** sobre transcrições feitas com vocabulário, e os casos marcados como "manter" não voltam.

### 4G.5 — Regras de estilo e pontuação da legenda (D2, depois do `4B`) *(pedido do Fernando, 21/12/2026)*

O vocabulário do projeto não é só de nomes. Ele também guarda **regras de geração e revisão automática da legenda**: pontuação, estilo e erros comuns que não são nomes.

- **Ponto de partida (na branch `feat/4b-legendas`, ainda sem commit):**
  - a tabela `REGRAS_ESTILO_LEGENDA` em `src/ui/js/legendaAgrupamento.js`, em que cada regra tem `id` estável, uma regex `de` e um `para`;
  - a função `aplicarEstiloLegenda(texto, regras)`, aplicada a cada palavra em `limparEColarPontuacao`, antes do agrupamento.
  - Primeira regra, `travessao_final_reticencias`: o ASR grava fala interrompida como "de—", e a legenda mostra "de...".
  - Essa tabela é a **semente**. O `4G` não a reescreve, e o arquivo pertence à sessão do `4B` até o commit.
- **Diferença em relação aos nomes:**
  - regra de estilo **nunca altera a transcrição**: ela vale só na apresentação da legenda (preview, `.srt`/`.vtt`/`.ass` e burn-in);
  - nome errado corrige a transcrição (4G.2), porque o erro é de conteúdo e afeta busca, chat e índice.
- **Fonte única, de verdade:** hoje a regra mora no JS. A exportação no servidor (`subtitles_export.py`) e o MCP precisam do mesmo resultado, senão o preview e o arquivo exportado divergem.
  - **Proposta:** as regras viram um arquivo de dados versionado (por exemplo `src/legendas/regras_estilo.json`, com `id`, `de`, `para`, `escopo` e `exemplo`), lido pelo JS e pelo Python.
  - O projeto pode **ligar, desligar ou acrescentar** regras próprias, guardadas junto do vocabulário do projeto.
  - Um teste de paridade roda os mesmos exemplos nos dois lados e exige saída idêntica.
- **Tipos de regra:**
  - **pontuação** (fala cortada, reticências, espaço antes de sinal, aspas);
  - **estilo da casa** (números por extenso até dez, "tá" × "está" só se o projeto quiser, maiúscula depois de reticências);
  - **erros comuns do ASR** que não são nomes (palavra repetida por gagueira do motor, "né" duplicado).
- **Níveis, como no 4G.2:**
  - regra de pontuação determinística é automática;
  - regra que muda palavra (estilo ou erro comum) começa como **sugestão**, com aviso no painel de legendas (4G.3);
  - cada aplicação fica registrada, para mostrar "como o ASR escreveu × como a legenda mostra".
- **Aprender com o uso:** quando o editor corrige a mesma coisa várias vezes no painel, o sistema propõe uma regra nova de estilo ou de nome, que precisa de confirmação.

## 4. Nuvem: vocabulário antes ou correção depois?

São os dois, e eles se completam:

- **Antes (no pedido):**
  - AssemblyAI: `keyterms_prompt` para ouvir melhor e `custom_spelling` para forçar a grafia ("Wol Nunes" → "Wol Nunnes");
  - Deepgram: `keyterm`;
  - custa o mesmo que uma transcrição normal, mas só vale para áudio novo.
- **Depois (sobre o texto pronto):** a camada `4G.2` no modo API, em que um LLM de texto revisa **só as frases suspeitas**.
  - Não reenvia áudio.
  - Custa uma fração da transcrição.
  - Serve para o acervo inteiro e para qualquer motor.
- **O `custom_spelling` é o mesmo dicionário errado→certo**, aplicado pelo provedor. Ele é gerado de `vocabulario_do_projeto()`, nunca mantido à mão em outro lugar.

## 5. Para ficar "perfeito": possibilidades além do básico

1. **Re-escuta dirigida:** prova de áudio em vez de palpite de texto (Seção 4G.2).
2. **Votação entre motores:** onde Parakeet, Whisper e AssemblyAI discordam num nome, o trecho é suspeito.
   - Já se viu isso na Fase 0: no "Mabel", o Parakeet acertou onde a AssemblyAI errou.
3. **Vocabulário por cena:**
   - se o clipe é da cena 12 do roteiro, os personagens dessa cena ganham peso e os outros perdem;
   - o mesmo vale para quem está falando: diarização + reconhecimento de rosto dizem que é a Yasmim falando "eu me chamo…".
   - Isso reduz falsos positivos e deixa o `initial_prompt` curto.
4. **"Soa como" por nome**, como o `sounds_like` da Speechmatics:
   - Karin: Karen, Karine, Karim, Cain;
   - as variações vêm das correções humanas e da Fase 0.
5. **Regras de duas palavras** quando o sobrenome desempata ("Avô Nunes" → Wol Nunnes, mas o documentarista "… Walter Nunes" fica).
6. **Gabarito de regressão:**
   - os pares rotulados da Fase 0 viram fixture de teste;
   - meta: o nível de certeza continua com **0 trocas erradas**, e nenhuma mudança de regra passa sem isso.
7. **Aprender com o uso:** correção aceita 3 vezes vira proposta de regra (como no Descript).
8. **Escopo por projeto:** vocabulário de um projeto nunca vaza para outro, porque "Karin" pode ser palavra errada em outro filme.

### Programas consolidados que fazem algo parecido (referência)

| Programa | O que tem | Observação |
|---|---|---|
| Descript | Glossário de transcrição (até 1.000 termos) e aprende após 3 correções iguais | Só inglês, segundo a própria ajuda |
| Happy Scribe | Glossário anexado antes de transcrever, reaproveitável no projeto | Vocabulário vai **antes** do ASR |
| Trint | Dicionário de nomes e jargão | — |
| Speechmatics (API) | `additional_vocab` com `sounds_like` | O modelo mais próximo do nosso "soa como" |
| AssemblyAI / Deepgram (API) | `keyterms_prompt` + `custom_spelling` / `keyterm` | Seção 4G.4 |
| NVIDIA NeMo | *Word boosting* GPU-PB para CTC, RNN-T/TDT e Canary, sem retreinar | Caminho futuro para o Parakeet |
| Premiere Pro / DaVinci Resolve | Não foi confirmado vocabulário próprio na transcrição | Verificar antes de citar |

**O que nenhum deles junta**, e o Talho pode juntar:
- roteiro + créditos + cadastro como fonte de vocabulário;
- correção do **acervo já transcrito** com histórico e desfazer;
- prova por re-escuta dirigida.

## 6. Hotspots, dificuldade e ordem

| Sub | Dificuldade | Hotspots | Depende de |
|---|---|---|---|
| 4G.1 vocabulário + curadoria + créditos | D2 | nenhum (`src/nlp/`, painel de Entidades) | — |
| 4G.2 revisão da transcrição (local/API/MCP, re-escuta, histórico) | D3 | **`H3` (Gate)**: `transcript_correcao` + `realm='referencia'` + `doc_type='credits'`; MCP em `src/tools/` | 4G.1 |
| 4G.3 aviso no painel de legendas | D2 | legendas JS do `4B`; `H4` se precisar de rota | merge do `4B`, 4G.2 |
| 4G.4 vocabulário no motor | D2 | `src/transcription/motores.py` | 4G.1 |
| 4G.5 regras de estilo e pontuação da legenda (fonte única JS + Python) | D2 | legendas JS do `4B` (`legendaAgrupamento.js`), `subtitles_export.py` (`H6`) | merge do `4B`, 4G.1 |

**Critério de pronto:**
- acervo do projeto 2 revisado com relatório aprovado;
- 0 trocas erradas no nível automático contra o gabarito;
- aviso nas legendas funcionando na timeline de teste do projeto 2;
- documentação pós-merge (Seção 6.5 do Grande Plano).
