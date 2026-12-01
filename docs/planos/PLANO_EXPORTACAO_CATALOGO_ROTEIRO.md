# Plano — Central de Exportação, Catálogo do Acervo, Roteiro de Papel e Limpeza de Fala

> **Criado em 01/12/2026** sobre `main` @ `39420b5`, a partir da triagem da pesquisa de mercado de 19/08/2026 (MAM, PBCore, WebCodecs). A triagem original está arquivada em [`docs/arquivo/PLANO_PESQUISA_19082026.md`](../arquivo/PLANO_PESQUISA_19082026.md); o arquivo bruto da pesquisa foi descartado por estar desatualizado.
> **Blocos deste plano no [Grande Plano](./GRANDE_PLANO_UNIFICADO_2026-11.md):** `4E` (Central de Exportação), `5F` (Campos de Catálogo), `4F` (Roteiro de Papel), `5G` (Catálogo Exportável CSV + PBCore) e `3D` (Limpeza de Fala).

---

## 0. Regra de ouro: Fase 0 obrigatória (pesquisa + perguntas) antes de qualquer código

Nenhum dos cinco blocos tem desenho fechado. Quem pegar um deles **não escreve código antes de cumprir a Fase 0**:

1. **Pesquisar** como os programas de referência resolvem o problema (lista em cada bloco) e conferir o ponto de partida no código, que pode ter mudado depois de 01/12/2026.
2. **Fazer as perguntas ao Fernando** (lista mínima em cada bloco; acrescente as que a pesquisa levantar). Pergunte em lote, com opções concretas e uma recomendação, e, quando a decisão for visual, monte um HTML explicativo em [`explicativos/`](./explicativos/index.html), como nas decisões adiadas da Seção 5 do Grande Plano.
3. **Registrar as respostas** neste arquivo, na seção do bloco (subtítulo "Decisões"), antes de abrir a worktree.
4. Só então apresentar o plano curto (arquivos, hotspots, worktree, subagentes) e seguir o fluxo normal do [`AGENTS.md`](../../AGENTS.md).

---

## 1. Mapa dos blocos e ordem

| Ordem | Bloco | O que entrega | Depende de | Hotspots | Trem |
|---|---|---|---|---|---|
| 1 | **`4E`** Central de Exportação | Aba **Exportar** com fila que não trava a edição, todos os formatos num lugar só e **"Adicionar à fila"** no menu do botão direito do intervalo IN/OUT | `2D` (abas), `4B` (rota de legendas), `4D` (`proofcut` entra como etapa do job) | `H4` (`narrative.py`, rota de render), `H2` (`timelineInteraction.js`, só o item de menu) | Trem 4 (sequenciar `H4` com `3C`) |
| 2 | **`5F`** Campos de Catálogo Personalizados | Campos criados pelo usuário (direitos, autorização de imagem, local, nota…) por clipe ou por trecho, com filtro na busca | Gate `H3` | `H3` (`schema.py`, `operations.py`) | Trem 4 (no mesmo Gate `H3` de `5B`/`5C`) |
| 3 | **`4F`** Roteiro de Papel | Documento onde se juntam falas de várias entrevistas, reordena e manda tudo para uma sequência | `4C` (destino único da transcrição), `2D` (sequência em aba) | `H5` (`panels.js`) | Trem 4 (sequenciar `H5` com `5C-idx`) |
| 4 | **`5G`** Catálogo Exportável (CSV + PBCore) | Exportar o catálogo do acervo em planilha e em PBCore, como formato dentro da Central de Exportação | `4E` + `5F` | nenhum (módulo novo em `src/export/`) | Trem 5 |
| 5 | **`3D`** Limpeza de Fala | Ferramenta da Sequência Fantasma que **propõe** cortes de silêncio, hesitação e repetição para revisão humana | `3B` (clone + Changes + Undo), `3C`; melhor com `4C` (`fa-models`) | `H4` (`src/tools/`, `chat_agent.py`) | Trem 5 |

Por que essa ordem: a Central de Exportação é a casa onde o PBCore vai morar; os campos de catálogo trazem os dados de direitos que dão valor ao PBCore; o Roteiro de Papel precisa saber onde a transcrição vai morar depois do `4C`; a Limpeza de Fala precisa da timeline clone do `3B`.

---

## 2. Bloco `4E` — Central de Exportação (aba própria + fila)

**O que é:** tirar a exportação das janelas modais e reunir tudo numa **aba Exportar** do dock, com uma **fila de trabalhos** que roda em segundo plano enquanto o usuário continua editando, e um item **"Adicionar à fila de exportação"** no menu do botão direito sobre o intervalo IN/OUT.

**Ponto de partida no código (verificado em 01/12/2026):**

| O que existe | Onde | Limitação |
|---|---|---|
| Botões soltos no cabeçalho: "Exportar Timeline" e "Exportar Vídeo" | `src/ui/index.html` (`#btn-export-timeline`, `#btn-export-video`) | Cada formato abre um modal diferente |
| Modal de render de vídeo (presets Master, YouTube, Reels, WhatsApp; rascunho/master; IN/OUT por campos numéricos) | `src/ui/js/exportVideo.js` (1.603 linhas) | Modal cobre o editor; um job por vez |
| Modal de timeline `.otio` / `.xml` / `.edl` | `src/ui/index.html` + rota `GET /api/timeline/{id}/export/{formato}` em `src/api/routes/narrative.py` | Download direto, fora de qualquer fila |
| Exportar Projeto `.zip` (despeja o banco em `metadata.json`) | `POST /api/project/{id}/export` em `src/api/routes/projects.py` | Formato só o Talho entende |
| CSV do Índice de Sequência | botão `#btn-seq-index-export-csv` (`sequenceIndex.js`) | Isolado no Índice |
| Legendas SRT/VTT geradas no navegador | `panels.js` (JS que o `4B` vai substituir pela rota `/export/{srt,vtt,ass}`) | Fora de qualquer fila |
| Render roda no `TASK_MANAGER` (`ThreadPoolExecutor`, `MAX_CONVERSION_WORKERS = 2`) e aparece na gaveta de Tarefas | `src/core/tasks.py`, `src/config.py` | **Recusa com 409 um segundo render da mesma timeline** (`narrative.py`, `render_timeline_video`); não há fila de verdade nem persistência |
| Menu do botão direito na régua com os itens de IN/OUT (marcar, limpar, tocar, loop, lift) | `showRulerContextMenu` em `src/ui/js/timelineInteraction.js` | Não tem "Adicionar à fila" |
| Sinal de atividade do usuário | `TASK_MANAGER.report_user_activity()` / `is_user_active()` | Pode servir para a fila ceder CPU enquanto se edita |

**Fase 0 — pesquisar:**
* Filas de exportação de referência: Adobe Media Encoder (fila do Premiere), página Deliver do DaVinci Resolve (Render Queue), Compressor / "Compartilhar" do Final Cut, HandBrake. Anotar: como mostram a fila, reordenar, pausar, prioridade, o que acontece se a sequência mudar depois de entrar na fila, presets salvos pelo usuário, notificação ao terminar.
* Como fazer a fila sobreviver a reiniciar o Talho sem criar dependência nova (o banco já tem padrão de outbox, ver `qdrant_outbox`).
* Quanto o render concorre com o player no mesmo computador (i7 sem GPU dedicada): medir antes de decidir quantos jobs em paralelo.

**Fase 0 — perguntas ao Fernando (mínimo):**
1. A aba Exportar fica no dock como as outras (pode destacar em janela própria) ou vira um espaço de trabalho inteiro, como a página Deliver do Resolve?
2. Quantos trabalhos ao mesmo tempo: um por vez (cada um mais rápido) ou vários? A fila deve desacelerar ou pausar sozinha enquanto você toca e edita?
3. Ao entrar na fila, o trabalho **congela a sequência daquele momento** ou usa a versão mais nova na hora de renderizar?
4. A fila sobrevive a fechar o Talho? Ao reabrir, retoma, recomeça ou pergunta?
5. Quais exportações moram na aba: vídeo, timeline (`.otio`/`.xml`/`.edl`), legendas, projeto `.zip`, CSV do Índice, catálogo (`5G`)? Alguma continua com atalho fora dela?
6. "Adicionar à fila" no botão direito: só sobre o intervalo IN/OUT da régua, ou também na seleção de clipes e na aba da sequência? Usa o último preset direto ou abre um mini-menu de presets?
7. Presets: manter Master, YouTube, Reels e WhatsApp? Você quer criar e salvar presets próprios?
8. Ao terminar: toast, som, notificação do Windows? Manter as ações de pós-render que já existem (abrir pasta, copiar caminho, ingerir de volta)?
9. Nome e pasta dos arquivos: padrão automático (ex.: `projeto_sequencia_preset_data`)? Pergunta antes de sobrescrever?
10. Referência visual que você gosta para a aba (Resolve, Premiere, Media Encoder, HandBrake, outra)?
11. A organização e o visual atuais incomodam em quê, exatamente? (Para não refazer o que já funciona.)

**Pronto quando / evidência:** prints da aba com fila de 3+ trabalhos (vídeo IN/OUT, `.otio`, legenda) rodando enquanto a timeline é editada e tocada sem engasgo; JSON do estado da fila; arquivos exportados; teste de reiniciar o servidor no meio da fila.

### Decisões
*(registrar aqui as respostas da Fase 0)*

---

## 3. Bloco `5F` — Campos de Catálogo Personalizados (estilo CatDV)

**O que é:** o próprio usuário cria campos de catálogo, sem programador e sem mexer no banco a cada campo novo. Exemplos para documentário: "Autorização de imagem assinada?" (sim/não), "Local" (lista), "Direitos" (próprio / arquivo de terceiro / licenciado até uma data), "Usar no corte?" (1 a 5 estrelas). Os campos aparecem na biblioteca e no inspetor, viram filtro na busca e valem para o clipe inteiro ou para um trecho de tempo.

**Ponto de partida no código (verificado em 01/12/2026):**
* `video` e `photo` só têm campos fixos: `title`, `description`, `summary` (vídeo), `tags`, `category` e os campos da triagem por IA. `person.metadata` é um JSON livre sem interface. Já existe histórico em `video_metadata_history`.
* Não há tabela nem interface de campos definidos pelo usuário.
* `sync.py` precisa levar qualquer tabela nova (regra do Estágio `1B`).
* A busca já tem gramática de filtros em `src/ui/js/searchParser.js`.
* O plano do Índice já prevê a sub-visão **Pessoas no Corte & Direitos de Imagem** e o preset **Planilha de Elenco e Direitos de Imagem (.csv)** (`5E-idx` em [`PLANO_INDICE_SEQUENCIA_EVOLUCAO.md`](./PLANO_INDICE_SEQUENCIA_EVOLUCAO.md)). Os campos de direitos deste bloco são a fonte natural desses alertas.

**Gate de banco:** mexe em `H3`. Entra num **Gate `H3` na `main`** (`SCHEMA_VERSION = 3`), de preferência **o mesmo Gate** que criar `video_ocr` (`5B`) e `media_chapter`/`scene_media` (`5C`), para não abrir três migrações seguidas. Se a Fase 0 deste bloco não estiver respondida quando o Gate de `5B`/`5C` for feito, o Gate segue sem `5F` e este bloco abre o seu próprio depois.

**Fase 0 — pesquisar:**
* CatDV (campos de usuário, listas, listas hierárquicas, campos em marcadores de trecho), iconik, Frame.io, painel de metadados do Premiere (XMP) e presets de metadados do Resolve.
* Nomes de campos de padrões abertos (Dublin Core, PBCore) para que um campo "Direitos" criado aqui já mapeie para o PBCore do `5G` sem retrabalho.
* Modelo de armazenamento no SQLite: tabela de definição + tabela de valores (por mídia e por trecho) contra coluna JSON; medir filtro com milhares de clipes.

**Fase 0 — perguntas ao Fernando (mínimo):**
1. Os campos valem por projeto, para todos os projetos, ou como **modelos** reaproveitáveis ("modelo Documentário", "modelo Evento")?
2. Que tipos você precisa: texto, sim/não, lista, lista com várias escolhas, data, número, estrelas, pessoa (ligada a `person`)? Lista hierárquica (Goiás > Goiânia)?
3. Valem para o clipe inteiro, para trechos de tempo, ou os dois? E para fotos e documentos de produção?
4. Onde editar: inspetor, coluna na biblioteca, edição em lote de vários clipes de uma vez?
5. A IA pode sugerir valores (ex.: local a partir do OCR ou da descrição)? Sempre com sua confirmação?
6. Algum campo deve ser obrigatório ou acender alerta (ex.: clipe na timeline sem autorização de imagem acende no Índice)?
7. Título, descrição, tags e categoria continuam fixos ou passam a ser campos do mesmo sistema?
8. Precisa de histórico de quem mudou e quando?
9. Importar e exportar valores por planilha?

**Pronto quando / evidência:** prints de criar campo, preencher em lote e filtrar na busca; teste de migração do Gate e do `sync.py` levando os campos; JSON com contagem de clipes por valor.

### Decisões
*(registrar aqui as respostas da Fase 0)*

---

## 4. Bloco `4F` — Roteiro de Papel (paper edit entre entrevistas)

**O que é:** um documento de texto onde o editor monta a história juntando falas de **várias** entrevistas, reordena os blocos e manda tudo de uma vez para uma sequência. É o fluxo de "paper edit" da Forscene.

**Ponto de partida no código (verificado em 01/12/2026):** a edição pela transcrição de **uma** entrevista já existe:
* Botão "Inserir fala na Timeline (Text-Based Edit)" em cada fala, que manda o trecho para A1 ou A2 conforme o falante (`createBubbleDOM` em `src/ui/js/panels.js`, usando `TIMELINE_STATE.insertSpeechCut`).
* Seleção de palavras soltas com painel flutuante "Inserir na Timeline" (`#transcript-selection-hud`, `panels.js`).
* Falta o documento que junta falas de entrevistas diferentes, reordena e envia em lote.
* O que já existe no plano é o caminho inverso: o preset de exportação **Roteiro Pós-Montagem (As-Broadcast / Paper Edit)** do Índice (`3B-idx`), que gera texto a partir da timeline pronta.
* `timeline.kind` aceita só `'sequence'` e `'ai_clone'` (`CHECK` em `schema.py`): guardar o roteiro como um tipo de sequência exigiria Gate `H3`.

**Fase 0 — pesquisar:**
* Paper edit da Forscene/Blackbird, ScriptSync do Avid, Text-Based Editing do Premiere, Descript, Simon Says, Reduct e "story builder" do Trint. Anotar: como reordenam, como misturam narração e notas de B-roll, como mandam para a timeline, como mantêm roteiro e timeline em sincronia.
* Onde guardar: documento próprio, tipo de sequência (`timeline.kind`, exige Gate) ou arquivo no projeto.

**Fase 0 — perguntas ao Fernando (mínimo):**
1. O roteiro é um documento numa aba própria ou um tipo de sequência? Se você mexer na timeline depois, o roteiro deve se atualizar?
2. Pode misturar falas de várias entrevistas com notas de B-roll e narração (texto sem mídia, que vira marcador ou espaço vazio)?
3. Ao enviar: cria uma sequência nova em aba (`2D`) ou insere na atual? Mantém a regra atual de A1/A2 por falante?
4. Como achar as falas: busca textual em todas as transcrições do projeto, arrastando o resultado para o roteiro?
5. Granularidade: fala inteira, frase, ou palavras selecionadas como no painel atual?
6. Folga (handles) no começo e no fim de cada trecho? Quanto?
7. A IA (Sequência Fantasma) pode propor um roteiro de papel a partir de um tema ou pergunta?
8. Exportar o roteiro (PDF, DOCX ou planilha) para o diretor revisar antes de montar?

**Pronto quando / evidência:** prints de um roteiro com falas de 3 entrevistas reordenado e enviado para uma sequência nova; JSON da sequência gerada (ordem e tempos batendo com o texto); autoteste Node.

### Decisões
*(registrar aqui as respostas da Fase 0)*

---

## 5. Bloco `5G` — Catálogo Exportável (CSV + PBCore)

**O que é:** exportar o catálogo do acervo num formato aberto, que outro sistema lê sem depender do Talho. Entra como **formato dentro da Central de Exportação (`4E`)**, não como botão solto. Dois formatos com o mesmo mapeamento: **CSV** (planilha, o que a maioria dos clientes pede) e **PBCore** (XML padrão de catalogação audiovisual criado pela TV pública dos EUA e usado por arquivos e bibliotecas).

**Como o PBCore mapeia o que o Talho já tem:**

| Camada PBCore | Descreve | Fonte no Talho |
|---|---|---|
| Collection | o conjunto | `project` |
| Asset | a obra: título, descrição, assuntos, quem aparece, direitos | `video.title`, `description`, `summary`, `tags`, `category`, pessoas e entidades reconhecidas, campos de direitos do `5F` |
| Instantiation | o arquivo | `filename`, `hash`, `duration`, `fps`, `resolution`, `codec`, `bitrate` |
| Essence track | cada faixa de vídeo e áudio | `ffprobe` |
| Part / Annotation | trechos com início e fim | `theme_segment`, `media_segment`, falas da transcrição |

**Regra técnica (da triagem de 19/08):** PBCore é **formato de troca, não de armazenamento**. Nada de tabelas `pbcore_*` no banco; é um mapeador de saída (`src/export/`), validado contra o XSD oficial.

**Fase 0 — pesquisar:**
* XSD oficial atual do PBCore e exemplos reais de catálogos publicados.
* O que instituições brasileiras pedem na prática (cinematecas, acervos universitários, editais de preservação). Se nenhuma pede PBCore, o CSV vira a prioridade e o PBCore fica como diferencial de venda do licenciamento.
* Dublin Core como alternativa mais simples, se a pesquisa apontar.

**Fase 0 — perguntas ao Fernando (mínimo):**
1. Para quem é a primeira entrega real (cliente da produtora, CriaLab/UEG, uma cinemateca, o `bd-filmes-UEG`)? Isso decide o formato que vem primeiro.
2. Um arquivo por mídia ou um por projeto?
3. Incluir transcrição completa, pessoas nomeadas, temas e trechos? Algum dado nunca deve sair (rostos sem nome, notas internas)?
4. Caminhos dos arquivos: absolutos, relativos ou só nome e hash?
5. Dados fixos da produtora (Vozes do Asfalto como responsável/detentora de direitos) configuráveis numa ficha?
6. Colunas do CSV: fixas ou escolhidas na hora?

**Pronto quando / evidência:** CSV e XML exportados de um projeto real, XML validado contra o XSD, tabela com contagem de campos preenchidos por mídia.

### Decisões
*(registrar aqui as respostas da Fase 0)*

---

## 6. Bloco `3D` — Limpeza de Fala (ferramenta da Sequência Fantasma)

**O que é:** a partir da transcrição palavra a palavra, **propor** cortes de silêncio longo, hesitação ("é…", "hã", "né") e repetição/frase recomeçada, dentro da timeline clone do `3B`, para o editor aceitar ou recusar um a um.

**Regra da casa que este bloco precisa respeitar:** o código proíbe hoje, de propósito, qualquer **corte automático** de silêncio ou hesitação (`silence_cutter`/`filler_cutter` sempre `False` em `src/services/audio_cloud.py`; avisos em `src/services/chat_agent.py`, `src/tools/registry.py` e `src/tools/handlers.py`). A regra protege o documentário: cortar o arquivo de áudio sozinho tira a fala do sincronismo e apaga respiros que têm sentido. Este bloco **não muda essa regra**: não é passo de cadeia de áudio e nunca corta sozinho. Ele só gera **propostas de corte na timeline clone**, que passam pelo Changes/Undo do `3B`. Se a Fase 0 concluir que a regra deve mudar, isso é decisão explícita do Fernando, registrada aqui.

**Ponto de partida no código (verificado em 01/12/2026):** nenhuma detecção de silêncio ou hesitação para edição. A transcrição tem tempos por palavra (`transcript`, `dialogue_word`). A `Frente F` (`F4–F5`, Estágio `2B`) vai usar `transcript`/`silencedetect` para ducking: reaproveitar a detecção.

**Fase 0 — pesquisar:**
* Remoção de silêncio e de palavras de preenchimento no Descript, no Text-Based Editing do Premiere e no Auto-Editor (código aberto). Anotar limiares, respiro mínimo e como apresentam a revisão.
* Lista de hesitações do português do Brasil e como o ASR atual (Whisper/Parakeet) as transcreve ou omite.

**Fase 0 — perguntas ao Fernando (mínimo):**
1. O que conta como problema: silêncio acima de quantos segundos, "é/hã/né", palavra repetida, frase recomeçada?
2. Propõe tudo no clone para revisar em lote, ou marca na transcrição e na timeline para aceitar um a um?
3. Respiro mínimo a manter entre frases para não picotar?
4. Áudio com micro-fade automático nos cortes? Vídeo: aceita o jump cut ou a ferramenta sugere B-roll para cobrir?
5. Só no entrevistado, ou também no entrevistador?
6. Usa a transcrição atual ou espera o alinhamento fino do `4C` (`fa-models`)?

**Pronto quando / evidência:** entrevista de teste com propostas listadas (tempo, tipo, trecho), antes/depois em áudio com LUFS, prints do clone com Changes, e prova de que nada foi cortado sem aceite.

### Decisões
*(registrar aqui as respostas da Fase 0)*

---

## 7. Descartado da pesquisa de 19/08 (não repropor sem fato novo)

| Item | Veredito | Motivo |
|---|---|---|
| WebCodecs no player | adiado | Seis semanas para reescrever um player que funciona; o arrasto lento vinha do GOP longo dos proxies |
| Jina CLIP v2 | adiado | Exige reindexar todo o acervo (1024 dimensões); só com um conjunto de avaliação de buscas reais |
| Grounding DINO / Florence-2 | descartado | Pesado demais em CPU sem GPU; descrição pesada já vai para a nuvem com controle de custo |
| EBUCore | descartado | Sem cliente europeu; se aparecer, sai do mapeador PBCore do `5G` |
| Tabelas `pbcore_*` no banco | descartado | Duplicaria o schema; PBCore é formato de saída (`5G`) |
| HTTP Range no servidor | já existia | `FileResponse` do Starlette já responde `206` |
