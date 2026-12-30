# Defeitos do Talho achados na produção dos vídeos

Lista de 25/12/2026, com 21 itens. **18 corrigidos, aprovados por Fernando e juntados na `main` em 25/12/2026.** O 17 não era defeito. O 18 foi invertido e entrou na `main` em 26/12. O 19 foi medido e corrigido em 26/12.

## Decisões de Fernando (25/12/2026)

| Assunto | Decisão |
|---|---|
| As 18 correções | Aprovadas: commits, `main`, documentação e timeline de teste no Making of Monstro (nº 72) |
| Setas (item 9) | A seta sozinha anda a agulha, `Alt` + seta empurra o plano, `Ctrl` + `Alt` + seta ajusta a entrada |
| Lado do slip (item 18) | Inverter: arrastar para a direita mostra um momento anterior. Fernando conferiu num vídeo do YouTube que é assim nos outros programas |
| Miniaturas (item 19) | Medir numa próxima sessão. Medido na cópia e corrigido em 26/12; Fernando mede no programa de verdade |
| Fusão de plano invertido | Usar a sobra do arquivo. Feito em `04d1fc4` |
| Vídeos 1 e 6 da série 2 | Cortar as falas que ficaram erradas |
| Vídeos 3, 4 e 5 da série 2 | Refazer as cenas com os textos novos |

**Ideia de Fernando, feita em `8893bab`:** os avisos dos itens 2, 5 e 10 ficam na lista **Para conferir** do Índice de Sequência. O clique leva a agulha ao lugar e marca o trecho por 3 segundos. A leitura por programas de fora, pelo `/mcp`, ficou registrada no Grande Plano.

## Onde está o conserto

| Commit | Itens |
|---|---|
| `c2a01ac` e `ea65a35` | 1 e 14, e o plano invertido na prévia |
| `d792687` | 2 a 13 |
| `d786e67` | textos das setas e do rolling (12 e 13) |
| `aeec851` | 15, 16, 20 e 21 |
| `fa0b03e` | manual, wiki e atalhos |
| `dc7f679` | 18, o lado do slip |
| `04d1fc4` | plano invertido usando a sobra, na exportação e na prévia |
| `8893bab` | lista **Para conferir** no Índice |
| `38b4c2e` e `6084929` | 19, a demora no arraste e na abertura |
| `e72d538` | quadro preto e atraso de um quadro na exportação, achado ao testar a fusão invertida (fora dos 21) |

- Provas: `evidencias/2026-12-25_correcao-defeitos/`, começando pelo `RELATORIO.md`.
- As linhas de código citadas abaixo valem para `af033b8`, antes do conserto.

**Como ler "Prova":** **visto** aconteceu na tela de uma cópia; **teste** foi reproduzido chamando as funções; **código** foi só lido. É a prova do defeito, antes do conserto.

## Resumo

| Nº | Defeito | Gravidade | Prova | Lote | Situação |
|---|---|---|---|---|---|
| 1 | A prévia da fusão, tocando, não mostra o que sai no arquivo | alta | visto, e filme exportado | 1 | corrigido |
| 2 | Fusão sem sobra de imagem não avisa | média | visto | 1 | corrigido |
| 3 | `W` com imagem e música escolhidas põe um plano sobre o outro | alta | teste | 2 | corrigido |
| 4 | `R` com planos separados fecha só o último vão | alta | visto | 2 | corrigido |
| 5 | `R`, `W` e `Q` deixam vão quando falta espaço em outra pista, sem avisar | alta | visto (`R`), teste (`W`, `Q`) | 2 | corrigido |
| 6 | `R` com o cursor na galeria apaga o plano da timeline | alta | visto | 2 | corrigido |
| 7 | Ctrl + arrastar a borda sobrepõe planos ou deixa vão | alta | teste | 3 | corrigido |
| 8 | Inserir (`,`) não empurra as outras pistas | alta | código | 3 | corrigido |
| 9 | A seta do teclado empurra o plano em vez de andar a agulha | alta | visto | 4 | corrigido |
| 10 | O rolling não pega a emenda que tem fusão, e não avisa | média | visto | 4 | corrigido |
| 11 | Slip, slide e rolling chegam ao limite sem avisar | média | visto (slide) | 4 | corrigido |
| 12 | Dicas e avisos com a tecla errada | baixa | visto | 5 | corrigido |
| 13 | Textos em inglês e recusa técnica | baixa | visto | 5 | corrigido |
| 14 | Autoteste de transições desatualizado | baixa | rodado hoje | 1 | corrigido |
| 15 | Cortes falsos na análise de depoimentos | média | dados do banco | 6 | corrigido |
| 16 | Agrupar temas de novo apaga o que foi arrumado à mão | alta | código | 6 | corrigido |
| 17 | Exportar logo depois do Ctrl + D, sem salvar | a conferir | só por script | 1 | não era defeito |
| 18 | Lado do arraste no slip | a conferir | visto | 4 | invertido |
| 19 | Miniaturas atrasam no arraste, e o monitor demora a abrir | a conferir | medido na cópia | 4 | corrigido |
| 20 | Corrigir a fala não avisa que o resumo ficou velho | melhoria | visto | 6 | corrigido |
| 21 | Não dá para renomear, fixar ou juntar temas pela tela | melhoria | código | 6 | corrigido |

## Lote 1: a fusão (`player.js`)

### 1. A prévia da fusão, tocando, não mostra o que sai no arquivo
**Corrigido.** Tocando, a prévia segura os mesmos quadros que o arquivo exportado: 15 na fusão de 1 segundo e 45 na de 3 segundos. Antes segurava 1 ou 2. A fusão com sobra não mudou. Desde `04d1fc4`, o plano invertido também usa a sobra do arquivo, na exportação e na prévia, e só congela onde ela acaba.

**O que acontece.** Uma fusão em que o plano que entra começa no primeiro quadro do arquivo não tem imagem sobrando.
- No filme exportado, esse plano fica congelado durante a primeira metade da fusão. É o certo.
- Na prévia parada, também congela.
- Na prévia tocando, o plano já entra andando, de 8 a 13 quadros adiantado. Em fusão de 3 segundos, a imagem pula para trás.

**Reproduzir.**
1. Encoste dois planos; o segundo começa no quadro 0 do arquivo.
2. `Ctrl` + `D` na emenda.
3. Toque a passagem e compare com a agulha arrastada devagar.

**Causa.** `_targetSecondsFor` (`player.js:4746` a `4766`) segura o tempo certo no primeiro quadro. Só que a parte que toca (`player.js:4858` a `4866` e `4894`) dá play assim mesmo. Ela só corrige com salto quando a diferença passa de 1 segundo.

**Conserto provável.** Enquanto o tempo pedido estiver no limite do arquivo, manter o vídeo pausado naquele quadro, e dar play quando a agulha passar do ponto. Vale também para o fim do plano que sai e para `hard_boundaries`.

**Pronto quando:**
- a prévia tocando segura o mesmo número de quadros que o arquivo (15, na fusão de 1 segundo a 29,97);
- a fusão de 3 segundos não pula;
- a fusão com sobra continua igual.

**Prova guardada.** Em `evidencias/2026-12-23_serie-videos/producao/capitulo-26/`: `prova/fusao-congela.mp4`, `prova/quadros-58-93.jpg`, `apura/mede_prova.py`.

**Cuidado.** É regra de paridade do projeto (`.agents/rules/nle-parity-and-media-lifecycle.md`). Rode a bateria multipista em cascata.

### 2. Fusão sem sobra não avisa
**Corrigido.** O aviso diz qual plano congela e por quantos quadros. O comando de aplicar fusão pelo WebMCP não ganhou esse aviso.

A mensagem é a mesma com ou sem sobra: "Transição de Vídeo (Cross Dissolve) aplicada na emenda" (`timelineInteraction.js:13940`). Os limites da fusão olham só o tamanho dos planos (`getTransitionLimits`, `timelineState.js:9155`).

**Pronto quando:** a fusão continua entrando, mas o aviso diz qual plano vai congelar e por quantos quadros. As funções `folgaCabecaFrames` e `folgaCaudaFrames` já calculam a sobra.

### 14. Autoteste de transições desatualizado
**Corrigido.** O teste procura a camada pelo nome atual.

`node tests/autoteste_video_transitions.mjs` falha na bateria 10. O teste procura a camada pelo nome antigo, `_layerShown.base` (linha 775), e o player hoje usa `track_V1_a`. O defeito é do teste, não do programa. Conserte antes do item 1, para ter em que confiar.

### 17. A conferir: exportar logo depois do Ctrl + D, sem salvar
**Não era defeito.** Uma fusão nova, sozinha, já faz o painel Exportar avisar que a tela está diferente da versão salva. Prova: `fusao/item17_aviso.png`.

Por script, o filme saiu sem a fusão, porque a exportação lê a versão salva. **Talvez não seja defeito:** o painel Exportar compara a tela com a versão salva e avisa (`_avaliarDesatualizacao`, `exportVideo.js:1472`). Confira só se uma fusão nova, sozinha, faz esse aviso aparecer. A comparação olha número de planos, número de ajustes e duração.

## Lote 2: fechar espaço (`timelineState.js`)

Os itens 3, 4 e 5 passam pela mesma função, `applyRippleShift` (`timelineState.js:3957`). Pense neles juntos.

### 3. `W` com imagem e música escolhidas põe um plano sobre o outro
**Corrigido.** Imagem e música são aparadas sem que um plano caia sobre o outro, com `W` e com `Q`.

**Reproduzir.**
1. Plano de vídeo e música longa, sem vínculo entre si, os dois sob a agulha.
2. Selecione os dois (`Shift` + `D` faz isso).
3. Aperte `W`.

O plano seguinte anda o tamanho da sobra **maior**, a da música, e cai em cima do que foi aparado. No exemplo medido, o plano seguinte foi parar no quadro 75, e o aparado vai de 75 a 165. O mesmo pode ocorrer sem nada selecionado e sem pista ativa.

**Causa.** `rippleTrimToPlayhead` (`timelineState.js:4192`) usa `maxTrimDuration`, a maior sobra, para todas as pistas. Além disso, passa os planos aparados como ignorados, e por isso eles não servem de parede para quem anda. O trecho do `Q` tem o mesmo desenho: teste também.

**Pronto quando:** nenhum plano se sobrepõe, em nenhuma combinação de pistas escolhidas.

**Prova guardada.** `evidencias/2026-12-23_serie-videos/producao/capitulo-22/apura/prova_w.mjs`.

### 4. `R` com planos separados fecha só o último vão
**Corrigido.** Todos os vãos fecham, e um `Ctrl` + `Z` desfaz tudo.

**Reproduzir.** Cinco planos encostados. Com `Shift` + clique, escolha o segundo e o quarto. Aperte `R`. O vão do segundo fica aberto, sem aviso.

**Causa.** `rippleDeleteSelectedClips` (`timelineState.js:3787` a `3839`) faz um deslocamento só, do começo do primeiro ao fim do último. O plano que ficou no meio barra o resto.

**Conserto provável.** Fechar um trecho de cada vez, do fim para o começo.

**Pronto quando:** todos os vãos fecham, e um `Ctrl` + `Z` desfaz tudo.

### 5. `R`, `W` e `Q` deixam vão quando falta espaço em outra pista
**Corrigido.** O Talho continua segurando as pistas para manter a sincronia, mas agora diz qual pista segurou e quantos quadros sobraram.

**Reproduzir.** Numa pista sincronizada, dois sons encostados, com o primeiro passando por baixo do corte. O segundo som não tem para onde ir, e o Talho segura todas as pistas. O vão fica aberto por inteiro ou em parte.

**Causa.** Segurar para não perder a sincronia é escolha do programa. O defeito é calar: `applyRippleShift` devolve `blocked`, `fullyClosed` e `actualDelta`, mas o `R` com plano escolhido e o `W`/`Q` ignoram a resposta. `W` e `Q` ainda mostram mensagem de sucesso (`timelineInteraction.js:13707` a `13724`). Ao fechar um vão clicado, o Talho já avisa certo (`:14203`): use o mesmo aviso.

**Pronto quando:** toda vez que sobra vão, a mensagem diz isso e qual pista segurou.

### 6. `R` com o cursor na galeria apaga o plano da timeline
**Corrigido.** Com o cursor na galeria, `R` só gira a mídia. Com o cursor na timeline, só apaga.

Na galeria, `R` gira a mídia sob o cursor (`library.js:5608`). A timeline recebe a mesma tecla e apaga o plano selecionado (`timelineInteraction.js:14228`). `Ctrl` + `Z` desfaz, mas a pessoa pode nem perceber, porque está olhando para a galeria.

**Falta ver:** se a mídia também gira, ou se só o plano some.

**Pronto quando:** com o cursor sobre a galeria, `R` só gira a mídia. Com o cursor na timeline, só apaga.

## Lote 3: arrastar a borda e inserir

### 7. Ctrl + arrastar a borda sobrepõe planos ou deixa vão
**Corrigido.** O resultado depende só de onde o mouse foi solto, nos dois lados, sem vão nem sobreposição.

O manual recomenda esse gesto. Reproduzido na análise de 24/12:
- **Borda esquerda, encurtando:** o plano seguinte passa por cima do aparado (um vai de 124 a 200, e o outro começa em 176), e sobra vão antes.
- **Esticando com vizinho encostado:** nada acontece. O vizinho barra, mesmo no modo que deveria empurrar.
- **Arraste com vários movimentos do mouse:** o deslocamento se acumula. O plano termina em 176, e o seguinte vai para 192.

**Onde.** `trimClipLeft` (`timelineInteraction.js:14700`) e quem a chama (`:2984` a `:3015`). O estado do começo do arraste não é restaurado a cada movimento.

**Pronto quando:** o resultado depende só de onde o mouse foi solto, sem vão nem sobreposição, nos dois lados.

### 8. Inserir (`,`) não empurra as outras pistas
**Corrigido.** Inserir empurra todas as pistas destravadas com Sync Lock. Um plano que atravessa o ponto é dividido, inclusive música. Para evitar, desligue o Sync Lock da pista.

`insertSourceClipAtPlayhead` empurra só a pista de vídeo e a de som que recebem o material (`timelineState.js:5891` a `5899`). Um plano em V2 fica parado e sai de sincronia. A wiki promete o contrário: com Sync Lock ligado, "a pista acompanha as operações de Ripple e Inserção" (`wiki/05`, linha 61).

**Pronto quando:** inserir empurra toda pista destravada com Sync Lock ligado, e respeita as desligadas.

## Lote 4: agulha e ferramentas de corte

### 9. A seta do teclado empurra o plano em vez de andar a agulha
**Corrigido, com a decisão de Fernando (25/12).** A seta anda a agulha, `Alt` + seta empurra o plano e o par vinculado, e `Ctrl` + `Alt` + seta ajusta a entrada. Também foi corrigido um defeito antigo: ajustar com as setas jogava o plano para o quadro errado. `Ctrl` + `Alt` + seta pode girar a tela em computadores com vídeo Intel; não testado neste.

**Reproduzir.** Pare a agulha sobre um plano e aperte a seta direita. A dica do botão promete "Próximo Frame (Seta Direita)".

**Causa.** No perfil Padrão, a mesma tecla serve a dois comandos: andar um quadro (`playback.step_next`, `keymapService.js:896`) e empurrar o plano (`edit.nudge_right`, `:947`). Como "Seleção Acompanha a Agulha" vem ligada (`timelineState.js:4763`), quase sempre há um plano escolhido, e empurrar ganha. É perigoso: a pessoa quer olhar e muda a montagem.

**Sugestão original (aprovada):** a seta sozinha anda a agulha, e empurrar vai para `Alt` + seta. Só que, no Padrão, `Alt` + seta hoje apara a entrada do plano, e essa função teria de mudar de tecla. Confira os quatro perfis.

### 10. O rolling não pega a emenda que tem fusão
**Corrigido.** Arrastar a emenda leva a fusão junto. Se ela não couber mais, é encurtada, com aviso.

Com a fusão no lugar, o clique escolhe a fusão (`timelineInteraction.js:1148`), e a ferramenta de rolling não faz nada nem avisa. Hoje é preciso desfazer a fusão, mover a emenda e aplicar de novo.

**Pronto quando:** com o rolling ativo, arrastar a emenda move o corte e leva a fusão junto. No mínimo, avisa.

### 11. As ferramentas chegam ao limite sem avisar
**Corrigido.** Slip, slide e rolling dizem no contador por que pararam.

No slide, o arraste para quando acaba o arquivo do vizinho, e nada é dito. O vizinho que encolhe pode chegar a **um quadro**, também em silêncio (`timelineState.js:9575` a `9626`). Slip e rolling: conferir se fazem o mesmo.

**Pronto quando:** o contador do arraste mostra o motivo da parada, por exemplo "fim do arquivo da janela".

### 18. A conferir: lado do arraste no slip
**Invertido em `dc7f679`, por decisão de Fernando em 25/12.** Arrastar para a direita mostra um momento anterior do arquivo. Os manuais do Premiere se contradizem ([CS3](https://www.manualslib.com/manual/233470/Adobe-65021048.html?page=119) e [CS6](https://www.manualsdir.com/manuals/753889/adobe-premiere-pro-cs6.html?page=226)).

Antes, arrastar para a direita avançava no arquivo. No Premiere parece ser o contrário, mas não achamos fonte que confirme. Fernando conferiu num vídeo do YouTube. O vídeo 4 da série 2 está sendo refeito por causa disso.

### 19. A conferir: demora
**Corrigido em `38b4c2e` e `6084929`.** A causa suposta para o arraste estava errada: o problema não era o número de miniaturas.

- **Arraste:** cada movimento reabria o vídeo já aberto e buscava de novo transcrição, visão e rostos. A espera por uma miniatura pronta caiu de cerca de 1,6 s para 0,07 s. A caixa de sugestão da aba Títulos também era reescrita à toa; sem isso, o slip foi de 11 para 19 movimentos por segundo (uma rodada).
- **Abertura:** as miniaturas de rosto passavam na frente quando os recortes ainda não existiam. Caiu de 30,5 s para cerca de 7,5 s. A abertura do dia a dia quase não muda.
- **Falta:** medir no programa de verdade. Medidas em `evidencias/2026-12-25_miniaturas/RELATORIO.md`.

O que se via antes:

- As miniaturas da pista ficam atrás do arraste no slip e no slide.
- Na abertura, a imagem do monitor pode demorar até uns 20 segundos, porque centenas de miniaturas de rosto passam na frente.

As duas coisas foram vistas só na cópia de teste.

## Lote 5: textos da tela

### 12. Tecla errada nas dicas
**Corrigido.** As dicas leem a tecla do perfil ativo.

| Onde | Diz | No perfil Padrão é |
|---|---|---|
| Botão do rolling, `index.html:1441` | (N) | `Shift` + `N` |
| Aviso ao ligar o rolling, `timelineInteraction.js:13818` | (N) | `Shift` + `N` |
| Botão de velocidade, `index.html:1442` | (Shift+R / R) | `Shift` + `R` ou `X`; `R` sozinho apaga e fecha |

**Conserto melhor:** a dica ler a tecla do perfil ativo, em vez de trazê-la escrita.

### 13. Inglês e recusa técnica
**Corrigido.** Os textos estão em português. Slip, slide e rolling continuam como nomes das ferramentas.

- "OUTGOING (TAIL)" e "INCOMING (HEAD)" nos dois quadros do rolling e do slide (`player.js:7479`, `7488`, `7507`, `7508`). Sugestão: "Fim do plano que sai" e "Começo do plano que entra".
- "Slip Tool", "Slide Tool", "Rolling Edit" e "Rate Stretch Tool" nas dicas (`index.html:1439` a `1442`). Os vídeos ensinam os nomes slip, slide e rolling: mantenha-os junto do português e tire só "Tool".
- "Ferramenta Slide requer clipes adjacentes anterior e posterior." (`timelineInteraction.js:1522`). Sugestão: "Para usar o slide, o plano precisa ter um vizinho de cada lado, na mesma pista."
- "Ripple Trim Agulha até o Fim" (`timelineInteraction.js:13724`) e "Ripple Trim Início até a Agulha" (`:13710`). Sugestão: "Aparado da agulha até o fim" e "Aparado do início até a agulha".

## Lote 6: análise e temas

### 15. Cortes falsos em depoimentos
**Corrigido, só para as próximas análises.** O 551 caiu de 174 para 11 cortes, e o 554, de 163 para 49. Os 8 cortes verdadeiros conferidos quadro a quadro continuam lá. Um corte muito sutil que caia no quadro-chave pode ser descartado; o limite se ajusta nas configurações. Nenhuma análise foi refeita.

No vídeo 551, 164 dos 174 cortes caem exatamente nos quadros-chave da compressão do proxy. Outros depoimentos têm o mesmo desenho em parte. A câmera não cortou: o detector viu o salto da compressão. Cada corte falso virou uma descrição paga.

**Onde.** `src/vision/segmentation.py` (PySceneDetect) e o limite em `src/services/settings_registry.py:411`.

**Pronto quando:** o vídeo 551 fica sem os cortes falsos, e um vídeo com cortes de verdade continua com os dele. Meça com o banco só para leitura. Refazer análises custa dinheiro: só com o ok de Fernando.

### 16. Agrupar temas de novo apaga o que foi arrumado à mão
**Corrigido.** O que foi posto ou tirado à mão fica. A tela mostra quantos vínculos serão refeitos antes de agrupar. O banco passa da versão 2 para a 3 na primeira abertura, com backup automático (testado em cópia). Os vínculos feitos antes disso contam como automáticos, porque não havia registro de quem os fez.

A nova rodada apaga todos os vínculos do projeto (`theme_engine.py:455`). O que a pessoa tirou ou pôs num tema se perde, sem aviso, mesmo com o tema fixado.

**Pronto quando:** os vínculos manuais sobrevivem. No mínimo, a tela diz quantos serão perdidos e pede confirmação. Se exigir coluna nova no banco, passa pelo Gate de `src/db/schema.py`.

### 20. Melhoria: avisar que o resumo ficou velho
**Feito.** O inspetor marca o resumo como desatualizado depois da correção. Refazer o resumo tira o aviso.

Corrigir a fala atualiza a transcrição e a busca, mas não o resumo nem as etiquetas (`edit_dialogue`, `src/api/routes/narrative.py:917`). A tela só diz "Fala atualizada com sucesso!". Já existe a marca `analise_desatualizada`, usada quando a categoria muda.

### 21. Melhoria: cuidar dos temas pela tela
**Feito.** A aba Temas tem Fixar, Renomear e Juntar em….

Não há como renomear, fixar ou juntar dois temas pela tela. O campo `pinned` existe no banco, sem botão.

## Já resolvido, não refazer
A regra velha que desfazia o nome corrigido ("Wambier" virava "Zambier") foi consertada em `af033b8`. Há continuação de outra sessão, ainda sem commit.

## Testes do conjunto
- **Interface:** 123 de 126 autotestes passaram. `3point_editing`, `tema_tokens` e `timeline_io` já falhavam antes.
- **Servidor e exportação:** 2.165 testes passaram e 38 falharam. Desses, 36 já falhavam antes, e `test_atalhos_em_dia` falha só pelo fim de linha do Windows. `test_navegador_lancador` mede tempo: falhou com a máquina carregada e depois passou 3 de 3.
- O ajuste do plano invertido entrou depois dessa rodada. A bateria da interface, a cascata multipista e o render canônico passaram com ele.
- **Não rodou:** `test_f0_otio_export`, porque falta instalar o `opentimelineio`.
- Cada conserto ganhou o próprio teste.

## Para investigar depois: testes que já falhavam (26/12/2026)
Pedido do usuário: salvar para investigar depois. Rodada em `21e0f34`, comparada com `c91cede`. Nenhuma falha é nova.

| Teste | O erro | Suspeita |
|---|---|---|
| `test_render_recursos_editor.py` (27) e `test_render_in_out_proxies_matte.py` (1) | `table timeline has no column named kind` | **Resolvido em 30/12/2026:** `test_render_in_out_proxies_matte.py` já passava (`6/6`); em `test_render_recursos_editor.py`, as 2 criações manuais de `timeline` passaram a usar `SCHEMA_SQL` (`27` falhas → `0`) |
| `test_f11_export.py`, listagem de timelines (4) | `no such column: kind` | **Resolvido em 30/12/2026:** `TestListagemDeTimelines.setUp` passou a usar `SCHEMA_SQL` (`4` falhas → `0`) |
| `test_cor_transformacao_entrada.py` (1) | Esperava `proxy`, veio `original` (em 30/12: `AttributeError: 'NoneType' object has no attribute 'cursor'` em `get_overlapping_utterances_by_project`) | **Resolvido em 30/12/2026:** mock de `NarrativeRepository.get_overlapping_utterances_by_project` adicionado em `test_list_videos_preserva_proxy_path_sdr_e_expoe_cor_estado` (`1` falha → `0`) |
| `test_bloco_0c_higiene_seguranca.py` (1) | Procura um texto que não está mais no arquivo | **Resolvido em 30/12/2026:** `test_docs_sincronia_bloco_0c` atualizado para refletir a docstring fiel do Tier 0 corrigida em `a3bf820` (`YuNet + SFace 128-d`) |
| `test_modelos_locais.py` (1) | Pede o `.venv-nemo` antes | Ambiente deste computador |
| `test_navegador_lancador.py` (1) e `test_render_titulos_regressao.py` (1) | Tempo acima de 100 ms; falha só na rodada inteira | Computador carregado |
| Interface: `3point_editing`, `tema_tokens`, `timeline_io` | `addEventListener is not a function`; 20 cores fora do padrão; `Unexpected token 'export'` | O primeiro e o último parecem do teste; o do meio é cor escrita direto |
| `test_f0_otio_export.py` | Não roda | Falta o pacote `opentimelineio` neste Python |

## Vídeos que mudam depois do conserto
| Item | Vídeo da série 2 | O que fazer |
|---|---|---|
| 1 | 6, em 3:23 | Tirar a frase sobre a prévia. Está entre pausas: sai sem regravar |
| 4 | 1, de 3:57 a 4:12 | Tirar o aviso sobre apagar dois planos. Também sai sem regravar |
| 12 e 13 | 3, 4 e 5 | A tela mostra os textos antigos. Refazer as cenas (decisão de 25/12) |

O manual, a wiki e os atalhos já estão atualizados em `fa0b03e`. A wiki só vai ao ar com o ok de Fernando.
