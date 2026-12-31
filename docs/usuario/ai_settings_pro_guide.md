# Masterclass & Guia Avançado --- Painel de Configurações da IA (Modo Profissional)

Este guia serve como um manual técnico e conceitual aprofundado para
editores seniores, diretores de pós-produção e engenheiros de workflow
trabalhando com o **CapIAu-Talho**. No Modo Profissional, o sistema
expõe todas as engrenagens internas de inteligência artificial, visão
computacional, agrupamento semântico e orquestração de agentes.

> **Aviso (dez/2026):** a [seção 9](#9-referência-completa-das-configurações) lista todas as configurações do painel, geradas do código. Nomes de modelos e preços mudam com frequência. Os slugs citados aqui batem com `src/config.py` na data desta revisão; confira os preços no OpenRouter antes de escolher um modelo.

## 1. Filosofia de Controle e a Herança de Configurações

O CapIAu-Talho foi desenhado sob o princípio de que **IA não é uma caixa
preta de tamanho único**. Sets de filmagem reais variam drasticamente em
iluminação, acústica, estilo de montagem e ritmo narrativo. Um threshold
de reconhecimento facial excelente para um set de estúdio superexposto
gera ruído insustentável em um documentário intimista gravado à luz de
velas.

Para balancear flexibilidade com robustez, o sistema implementa um
**Motor de Resolução Hierárquica**:

graph TD

A\[\"Padrão de Fábrica (Código Python)\"\] \--\> B\[\"Configurações
Globais (SQLite: app_setting)\"\]

B \--\> C\[\"Personalizações do Projeto (SQLite: project_setting)\"\]

C \--\> D\[\"Configuração Resolvida em Runtime\"\]

### O Ciclo de Precedência

- Quando um serviço da IA solicita o valor de uma configuração (ex:
  faces.detector_score), o SettingsService verifica primeiro se existe
  um override gravado especificamente para o projeto ativo.

- Se não houver, verifica se há um override global para o aplicativo.

- Se nenhum override existir, o sistema faz o fallback automático para a
  constante codificada no registro padrão do sistema.

- Toda alteração nas tabelas de banco de dados invalida instantaneamente
  o cache interno da RAM (utilizando travas threading.Lock para
  segurança em threads de processamento concorrente de vídeo).

## 2. Módulo 1: O Coração dos Modelos (Models & Keys)

Nesta seção, configuram-se as chaves de acesso a serviços de nuvem e os
modelos principais de processamento cognitivo.

### Parâmetros e Impacto no Workflow

- **llm.text_model (Modelo de Texto Principal)**

  - *O que faz:* Define o cérebro que interpretará o chat-agente,
    formulará as sugestões de corte físico na timeline, fará resumos
    editoriais e nomeará os temas.

  - *Escolha Estratégica:*

    - **deepseek/deepseek-v4.1-flash / google/gemini-3.5-flash**: Modelos
      rápidos de baixa latência. Excelentes para diálogos comuns de chat
      e tarefas de NLP leves como resumos.

    - **anthropic/claude-sonnet-5.5**: Maior capacidade de raciocínio
      espacial e estrutural. Recomendado se você estiver delegando ao
      agente grandes reestruturações de timeline multipista em lote
      (rough cuts automáticos de B-roll), pois ele comete menos erros
      sintáticos em arrays JSON complexos.

- **Chaves de API (OpenRouter/AssemblyAI/Auphonic)**

  - *Mecânica de Máscara:* Ao serem salvas no banco SQLite
    (completamente local), o backend nunca as expõe de volta à
    interface. O endpoint de leitura retorna apenas uma assinatura
    mascarada (ex: sk-or-...-1234 ou ••••). Se o campo for limpo na UI,
    o backend volta a herdar a constante definida no arquivo .env
    físico.

  - **api.auphonic_key (Chave Auphonic):** secret como as demais, mesma
    política de máscara. Sem ela, os recursos de nuvem de áudio ficam
    desligados. A cota mensal que ela desbloqueia é controlada pelas
    chaves audio.nuvem.* do Módulo 6 — chave aqui, contabilidade lá.

## 3. Módulo 2: Otimização de Transcrição e Diarização (ASR & VAD)

O processamento de depoimentos e entrevistas envolve converter o áudio
das mídias ingeridas em texto pontuado e mapeado cronologicamente por
falante.

### O que é VAD (Voice Activity Detection)?

O VAD é o algoritmo local que analisa o sinal bruto de áudio para
determinar onde há atividade humana de voz e onde há silêncio. Ajustar
estes parâmetros dita o tamanho físico dos balões de diálogo que
aparecem na tela do editor.

### Parâmetros sob a Lupa

- **asr.vad_threshold (Sensibilidade do VAD)**

  - *Padrão:* 0.50 (faixa de 0.0 a 1.0).

  - *Ação física:* Define a energia necessária na onda de áudio para
    classificar um som como voz humana.

  - *Calibração:*

    - **Aumentar (ex: 0.65 - 0.75):** Para entrevistas gravadas em
      ambientes com alto ruído de fundo (ex: vento na praia, trânsito
      pesado, gerador de energia do set próximo). Impede que barulhos de
      metal ou vento sejam transcritos como \"fala\" ou criem blocos
      vazios de áudio.

    - **Diminuir (ex: 0.35 - 0.40):** Para depoimentos íntimos com tom
      de voz sussurrado ou entrevistados muito tímidos. Garante que
      falas em voz baixa não sejam ignoradas.

- **asr.max_silence_s (Silêncio Máximo para Agrupamento)**

  - *Padrão:* 2.0 segundos.

  - *Ação física:* Tempo máximo de silêncio permitido antes de forçar a
    criação de um novo balão de fala. Se o entrevistado parar por mais
    de \$N\$ segundos, o balão de transcrição atual fecha e um novo se
    inicia.

  - *Calibração:*

    - **Curtos (0.8s - 1.2s):** Para documentários dinâmicos com falas
      rápidas e diretas. Cria blocos curtos, fáceis de cortar e mover na
      timeline.

    - **Longos (2.5s - 3.5s):** Para documentários reflexivos, onde o
      entrevistado faz longas pausas dramáticas sem mudar de assunto.
      Evita retalhar o pensamento em dezenas de pequenos blocos na tela.

## 4. Módulo 3: Visão Computacional e YuNet (O Pipeline de Rostos)

O reconhecimento facial e decupagem automática de vídeo do CapIAu-Talho
ocorrem em cascata. O **Tier 0** é executado de forma 100% local na CPU
(ou GPU se disponível) do computador utilizando o par de redes neurais
ultra-leves **YuNet** (detecção) e **SFace** (extração de embeddings e
similaridade cosseno).

### A Matemática da Nitidez e Nitidez Laplaciana

Antes de enviar o crop de um rosto para o banco vetorial ou agrupamento, o sistema calcula o **Filtro Laplaciano** da imagem para extrair sua variância:

$$\text{Nitidez} = \sigma^2(\nabla^2 I)$$

Se o valor for inferior ao threshold, o rosto é considerado borrado (desfocado pelo movimento da câmera ou profundidade de campo rasa) e descartado para não poluir o banco de dados.

### Parâmetros sob a Lupa

| Chave | Default | Comportamento em Produção |
| :--- | :---: | :--- |
| `faces.detector_score` | `0.60` | Confiança mínima da YuNet |
| `faces.nms_threshold` | `0.30` | Supressão de Caixas Duplicadas |
| `faces.blur_threshold` | `10.0` | Filtro de nitidez Laplaciana |
| `faces.dbscan_eps` | `0.38` | Similaridade cosseno (distância máxima) |
| `faces.dbscan_min_samples` | `3` | Amostras mínimas por personagem |

#### faces.detector_score (Sensibilidade de Detecção)

- **Ajuste:** Se abaixado para 0.45, a YuNet detectará rostos de perfil, na penumbra do set, ou cobertos por bonés/cabelo. Útil em sets de iluminação dramática (ex: chiaroscuro).
- **Risco:** Valores baixos demais geram falsas detecções (ex: texturas de madeira ou roupas sendo identificadas como rostos).

#### faces.nms_threshold (Supressão de Não-Máximos)

- **Ajuste:** Controla a sobreposição de retângulos na imagem. Se o detector colocar duas caixas de tamanhos ligeiramente diferentes no mesmo rosto, o NMS elimina a de menor confiança. Aumentar este valor permite caixas mais sobrepostas; diminuir força caixas mais separadas.

#### faces.blur_threshold (Variância Laplaciana Mínima)

- **Ajuste:** Para filmagens com câmeras de cinema com profundidade de campo muito curta (lentes anamórficas abertas em f/1.8 onde apenas os olhos estão em foco e o resto do rosto sofre bokeh sutil), abaixe para 5.0 ou 6.0 para não descartar crops válidos.
- **Sets de Ação/Handheld:** Em filmagens de bastidores dinâmicas com câmera na mão (*shaky cam*), aumente para 15.0 para descartar agressivamente frames borrados por movimento, mantendo na biblioteca de rostos apenas fotos nítidas.

#### faces.dbscan_eps (Epsilon do DBSCAN)

- **Ajuste:** É o raio de busca do algoritmo de clustering. A distância cosseno máxima para considerar que duas faces pertencem ao mesmo ator:

$$\text{Distância Cosseno} = 1.0 - \frac{\mathbf{u} \cdot \mathbf{v}}{\|\mathbf{u}\|_2 \|\mathbf{v}\|_2}$$

  - **EPS Alto (ex: 0.45):** O algoritmo fica mais tolerante. Juntará o
    mesmo ator sob luz amarela quente de estúdio e luz azul externa fria
    no mesmo grupo.

  - **EPS Baixo (ex: 0.32):** O algoritmo fica exigente. Útil se você
    tiver gêmeos no elenco ou atores com características muito
    parecidas, impedindo a fusão acidental de personagens.

## 5. Módulo 4: Mecânica Narrativa & Agrupamento Temático (Themes)

Após a decupagem física de mídias e transcrições, a IA agrupa os trechos
(soundbites de entrevistas, visual descriptions de B-roll, metadados de
fotos) em categorias narrativas chamadas **Temas**. O CapIAu-Talho v2
realiza isso através de um algoritmo de **Clustering Híbrido** (MiniLM
local para agrupar vetores + LLM em nuvem apenas para dar nome aos
grupos formados).

### Os Parâmetros Narrativos

- **themes.cluster_distance (Distância Limite de Agrupamento)**

  - *Padrão:* 0.45 (Distância cosseno, 1.0 - similaridade).

  - *Impacto:* Dita a coesão de assunto dentro do mesmo tema.

    - **Diminuir (ex: 0.35):** Cria temas ultraespecíficos e focados.
      Ex: em vez de um único tema \"Fotografia\", o sistema separará em
      \"Lentes Anamórficas\", \"Iluminação de Set\" e \"Filtros de
      Lente\".

    - **Aumentar (ex: 0.55):** Agrupa os trechos em macrotemas amplos.
      Reduz o número total de temas do projeto, ideal para rough cuts
      rápidos de longas-metragens.

  - Vale para quadros, fotos e fala de B-roll. As entrevistas usam
    `themes.cluster_distance_interview` (padrão 0.50).

- **themes.max_clusters, themes.max_clusters_interview e
  themes.max_clusters_broll_speech (Vagas por Origem)**

  - *Padrão:* 40 (quadros e fotos), 20 (entrevistas) e 10 (fala de B-roll).

  - *Impacto:* Imagem, entrevista e fala de B-roll são agrupadas em
    separado, e cada uma mantém só os seus maiores grupos. Com 0, a fala
    daquela origem não cria temas. Mais vagas significam mais temas na
    lista e mais chamadas à IA para dar nomes.

- **themes.match_threshold (Similaridade para Atribuição Incremental)**

  - *Padrão:* 0.60 (Similaridade cosseno).

  - *Impacto:* Quando uma nova mídia é inserida no projeto (ex: você
    importou mais duas entrevistas no meio da edição), o sistema extrai
    os embeddings de suas falas e tenta encaixá-las nos temas já
    existentes comparando-as com o centroide de cada tema. Se a maior
    similaridade for inferior a 0.60, o trecho permanece \"sem tema\"
    até a próxima rodada completa de re-clustering.

- **themes.title_merge_threshold (Mesclagem por Título)**

  - *Padrão:* 0.71

  - *Impacto:* Durante a consolidação de temas redundantes (função
    merge_similar_themes), a IA gera embeddings locais para os títulos
    criados pelo LLM. Se dois títulos forem semanticamente idênticos ou
    muito próximos (ex: \"Direção de Atores\" vs \"Orientação do
    Elenco\"), o algoritmo *Union-Find* mescla fisicamente os dois
    temas, migrando todos os segmentos, relações de chat e anotações
    para o tema canônico mais antigo ou com mais clipes associados.

## 6. Módulo 5: O Guia Definitivo de Prompts Editáveis

Os prompts determinam as regras cognitivas do assistente. Abaixo está a
tabela detalhada do catálogo padrão, suas variáveis requeridas e como
customizá-las no Modo Profissional.

### Mapa das Variáveis por Prompt

  ---------------------------------------------------------------------------------------
  **ID do Prompt**         **Descrição de    **Variáveis Obrigatórias  **Significado no
                           Uso**             no Texto**                Código**
  ------------------------ ----------------- ------------------------- ------------------
  vision                   Prompt que        {context_block}           Injeta o roster de
                           analisa imagens                             atores e objetos
                           do set/frames.                              conhecidos para
                                                                       forçar a
                                                                       identificação
                                                                       literal das
                                                                       coordenadas do
                                                                       frame.

  enrichment_rewrite       Reescreve         {original_description},   Junta a visão
                           descrições        {entities_block},         genérica com os
                           visuais           {replacements_block}      nomes confirmados
                           genéricas.                                  de rostos do Tier
                                                                       0.

  timeline_suggestion      Gera sugestões de {persona_block},          Injeta as mídias
                           corte (V1, V2,    {timeline_context},       da biblioteca e a
                           A1, A2).          {candidates_context},     estrutura física
                                             {brief_block}             da timeline para a
                                                                       tomada de decisões
                                                                       de edição.

  theme_naming             Nomeia os temas   {clusters_block},         Envia amostras de
                           resultantes dos   {existing_block}          diálogos agrupadas
                           vetores.                                    para o LLM gerar
                                                                       títulos adequados
                                                                       e profissionais.

  interview_summary        Sumariza          {formatted_transcript}    Cria resumos
                           depoimentos.                                editoriais por
                                                                       parágrafos para o
                                                                       motor RAG.

  broll_summary            Sumariza clipes   {formatted_visuals}       Transforma a
                           de cobertura                                sequência de
                           B-roll.                                     frames de 10s em
                                                                       um resumo
                                                                       narrativo
                                                                       coerente.

  theme_clustering         Identifica temas  {formatted_transcript}    Analisa
                           de falas no                                 transcrições
                           acervo.                                     brutas para
                                                                       sugerir temas
                                                                       estruturais do
                                                                       documentário.

  chatbot_system           Prompt de sistema {context_str}             Delimita a base
                           do chat                                     vetorial e ensina
                           contextual.                                 a IA a injetar
                                                                       links clicáveis de
                                                                       mídias (video_id,
                                                                       photo_id).

  agent_system             Prompt do Agente  {timeline_context},       Guia o
                           de Edição ativo.  {context_str}             function-calling
                                                                       de modificações
                                                                       físicas na
                                                                       timeline.

  rag_categorize           Agrupa categorias *(Nenhuma)*               Utilizado na barra
                           de termos de                                de buscas para
                           busca.                                      desambiguar e
                                                                       categorizar
                                                                       resultados
                                                                       semânticos.

  persona.montadora        Persona focada em *(Nenhuma)*               Injetado na
                           ritmo de cortes.                            variável
                                                                       {persona_block} de
                                                                       sugestões da
                                                                       timeline.

  persona.diretora         Persona focada em *(Nenhuma)*               Injetado na
                           estrutura                                   variável
                           narrativa.                                  {persona_block} de
                                                                       sugestões da
                                                                       timeline.

  persona.sound_designer   Persona focada em *(Nenhuma)*               Injetado na
                           trilha sonora.                              variável
                                                                       {persona_block} de
                                                                       sugestões da
                                                                       timeline.

  persona.colorista        Persona focada em *(Nenhuma)*               Injetado na
                           cobertura e                                 variável
                           jump-cuts.                                  {persona_block} de
                                                                       sugestões da
                                                                       timeline.
  ---------------------------------------------------------------------------------------

### Validação de Placeholders e Código 422

Se você tentar atualizar o prompt vision e esquecer de digitar
{context_block}, a chamada de API retornará um código de erro 422
Unprocessable Entity com a mensagem:

> \"Placeholder obrigatório \'{context_block}\' não foi encontrado no
> template.\"

Isso evita travamentos em background (erros silenciosos de Python do
tipo KeyError ou falhas na chamada render_prompt), garantindo que o
software continue funcionando mesmo se o usuário errar a edição.

## 7. Módulo 6: Tratamento de Áudio (Categoria Audio)

A categoria **Audio** é a mais recente do painel e traz 26 chaves `audio.*`,
todas em nível Profissional (a 27ª novidade, `api.auphonic_key`, mora no
Módulo 1, como veremos). Ela cobre duas frentes que o painel separa à vista:
o que é **renderizado** (reparo, denoise, loudness e limitador geram um WAV
derivado em `data/audio_tratado/` e o clipe guarda só um ponteiro para ele) e o
que é **ao vivo** (EQ, gate, compressor e ganho rodam no navegador via
WebAudio, reversíveis, e nunca geram arquivo). Antes de mexer, decida de qual
lado da fronteira você está.

### A Régua do Diagnóstico (audio.analise.*)

Estes oito limiares mais o teto de intervalo **não alteram nenhum som**: eles
dizem ao diagnóstico de áudio (um passe de ffmpeg, ~3 s por clipe) quando
acender cada selo de severidade e qual preset a cadeia sugerida deve montar.
Mudar aqui muda o *julgamento* do acervo, não o áudio dele.

- **audio.analise.alvo_lufs (Alvo de loudness)**

  - *Padrão:* -16.0 LUFS (faixa de -31.0 a -9.0).

  - *Ação física:* É o volume final desejado: referência do loudnorm de dois
    passes e do diagnóstico — loudness fora de ±1 LU desse alvo marca o clipe
    como "fora de alvo".

  - *Calibração:* -16 LUFS é o uso comum na web. Baixar (ex: -23) deixa a
    entrega mais baixa e "sobrando" headroom; subir além de -14 aproxima o som
    do teto e faz o limitador trabalhar mais.

- **audio.analise.teto_dbtp (Teto de pico real)**

  - *Padrão:* -1.5 dBTP (faixa de -6.0 a 0.0).

  - *Ação física:* Teto do alimiter aplicado após o loudnorm; pico real medido
    acima disso faz o diagnóstico cravar o selo "ESTOUROU".

  - *Calibração:* -1,5 dBTP evita distorção em qualquer aparelho. Só baixe
    (ex: -3.0) se a cadeia de broadcast exigir margem maior.

- **audio.analise.clip_pct_grave (Clipping grave)**

  - *Padrão:* 0.05% das amostras (faixa de 0.0 a 5.0).

  - *Ação física:* Percentual de amostras estouradas que já configura dano real
    de captação. Acima disso, o reparo de clipping (adeclip + adeclick) entra
    no INÍCIO da cadeia sugerida, antes de qualquer outro ajuste.

- **audio.analise.piso_ruido_alto / piso_ruido_medio (Piso de ruído)**

  - *Padrões:* -35.0 dB (alto) e -45.0 dB (moderado), ambos de -90.0 a 0.0.

  - *Ação física:* São a régua de dois degraus do silêncio entre falas. Acima
    de -35 dB, o local era barulhento e o diagnóstico recomenda denoise forte,
    pedindo uma atenuação igual à distância até o piso moderado (limitada a
    6–18 dB). Entre -45 e -35 dB, sugere apenas uma limpeza leve de 6 dB,
    opcional, que preserva a ambiência.

  - *Calibração:* Abrir a janela (ex: alto em -30) torna o diagnóstico mais
    alarmista e sugere limpeza agressiva cedo demais; fechá-la demais deixa
    gravações sujas passarem limpas.

- **audio.analise.lra_esmagado / lra_amplo (Faixa de loudness, LRA)**

  - *Padrões:* 5.0 (esmagado) e 12.0 (amplo), passos de 0.5.

  - *Ação física:* LRA abaixo do piso significa áudio já muito comprimido — o
    diagnóstico então BLOQUEIA speechnorm forte, porque recomprimir piora o
    som. LRA acima do teto significa diferença grande demais entre falas baixas
    e altas — e liga o leveler para nivelar.

- **audio.analise.correlacao_estereo (Semelhança entre canais)**

  - *Padrão:* 0.95 (faixa de 0.0 a 1.0).

  - *Ação física:* Mede se os dois canais tocam a mesma coisa. Correlação abaixo
    disso = duas fontes distintas (duas pessoas, dois microfones): o sistema
    avisa "duas fontes detectadas" e trata cada canal separadamente. Acima =
    mono gravado duas vezes, tratado mixado.

- **audio.analise.teto_intervalo_s (Trecho máximo por análise)**

  - *Padrão:* 2400 s = 40 min (faixa de 60 a 7200, passo de 60).

  - *Ação física:* O diagnóstico roda sincronamente, enquanto você espera
    (~31x tempo real nesta máquina: 90 s de áudio saem em ~2,9 s; o teto cheio
    custa ~80 s de chamada). Intervalos maiores recebem HTTP 400 e o pedido de
    analisar por partes.

### Defaults do Ajuste ao Vivo (audio.aovivo.*)

ATENÇÃO À FRONTEIRA: **o valor real de cada clipe vive no próprio clipe**
(`clip.effects`), não aqui. Estas nove chaves são só o ponto de partida
carregado quando você LIGA o ajuste num clipe novo; alterá-las não muda nenhum
clipe já ajustado, e voltar ao padrão aqui não "desfaz" nada na timeline.

- **audio.aovivo.hpf_hz (Corte de graves):** highpass na entrada do grafo;
  padrão 80 Hz tira mesa batendo, vento e passadas sem tocar a voz; 0 desliga.
- **audio.aovivo.eq_low_db / eq_mid_db / eq_high_db (Graves/Médios/Agudos):**
  EQ de 3 bandas, -12 a +12 dB, todos nascendo em 0 dB (neutros). Negativos nos
  médios resolvem fala "nariz tapado"; positivos nos agudos tiram o véu.
- **audio.aovivo.eq_mid_hz (Centro dos médios):** padrão 1000 Hz. É centro FIXO
  do grafo — não é salvo por clipe. Raramente precisa mudar.
- **audio.aovivo.gate_db (Portão de ruído):** fecha o som entre frases; padrão
  -45 dB, quanto mais perto de zero mais agressivo (engole pedaços da própria
  fala); -90 desliga. Sem o AudioWorklet, o gate fica fora e a UI avisa.
- **audio.aovivo.comp_ratio / comp_thresh_db (Compressão):** taxa padrão 2:1
  (leve; 1 = sem compressão) com limiar em -18 dB. Taxas altas com limiar bem
  negativo esmagam a naturalidade.
- **audio.aovivo.makeup_db (Ganho de compensação):** +0 dB por padrão; devolve
  a força que gate e compressor tiraram (ou baixa o resultado final).

Consequência prática: tudo aqui é latência zero e reversível, mas o export
declara EQ, gate e compressor num `<nome>_efeitos_audio.txt` — eles NÃO
atravessam FCPXML nem EDL. Quem depende de conformação precisa do WAV tratado
(renderizado), não do ajuste ao vivo.

### Denoise por IA Local (audio.denoise.*)

> **Atenção (conferido em 11/12/2026):** hoje o código **não lê** `audio.denoise.atenuacao_db`,
> `audio.denoise.atenuacao_sem_limite` nem `audio.denoise.por_canal_auto`. A força da limpeza vem
> dos sliders do painel de tratamento, e a interface usa o motor DPDFNet. O GTCRN só existe pela
> linha de comando do worker (`src/worker_audio.py --motor`) e exige copiar
> `data/models/gtcrn_simple.onnx` à mão. As descrições abaixo valem como intenção de projeto.

- **audio.denoise.motor:** `dpdfnet` (padrão; 48 kHz, qualidade cheia — o único
  indicado para entrega final) ou `gtcrn` (muito mais rápido, mas devolve o som
  em 16 kHz: restrito a prévia e ASR, nunca na entrega).
- **audio.denoise.atenuacao_db (Força da limpeza):** padrão 12 dB, operação de
  6 a 18. Perto do máximo, a IA já engolde pedaços da ambiência — e em excesso,
  da própria voz. O diagnóstico sugere o valor dentro desta faixa.
- **audio.denoise.atenuacao_sem_limite (Remover sem limite):** padrão
  DESLIGADO, e deve continuar. Ligado, a IA persegue o ruído sem teto e leva o
  fundo a silêncio digital absoluto: a ambiência do lugar (sala, rua, vento,
  clima) é DESTRUÍDA sem volta. Presets automáticos nunca o ligam; é uma
  válvula de escape para caso extremo, consciente.
- **audio.denoise.por_canal_auto (Canais separados):** padrão ligado. Com
  correlação L/R abaixo de `audio.analise.correlacao_estereo`, processa um
  modelo mono POR CANAL, para a limpeza de um lado não apagar o som do outro.
- **audio.denoise.rtf_medido (Velocidade medida):** padrão 0,71 — o RTF medido
  nesta máquina, ou seja, a limpeza leva ~1,2x a duração do áudio (um clipe de
  10 min fica pronto em uns 12). Serve só para a estimativa de tempo da UI ser
  honesta antes de você comprometer o clipe; trocou de computador, meça de novo
  e atualize.

### Nuvem Auphonic (audio.nuvem.*)

- **audio.nuvem.alvo_minutos_mes:** padrão 120.0 — o plano gratuito do Auphonic
  dá 2 horas por mês, recorrentes. Este número é a cota que o programa controla.
- **audio.nuvem.avisar_em_pct:** padrão 80% — ao consumir essa fração da cota,
  o programa passa a avisar antes de cada submissão (com 80%, sobram ~24 min de
  folga no free tier).

A CHAVE em si não está nesta categoria: `api.auphonic_key` mora no **Módulo 1
(Models & Keys)**, tipo secret, junto das demais — mascarada na leitura, nunca
devolvida ao cliente. Sem chave ou sem cota, a rota de nuvem recusa ANTES de
tocar na rede; e a prévia de 15 s na nuvem é recusada de propósito (gastaria
cota para responder o que o motor local responde de graça).

### Ponte com DAW (audio.daw.*)

- **audio.daw.pasta_retorno:** padrão `watch/audio_daw`. Você manda o stem para
  tratar no Reaper/Audition e salva o resultado DE VOLTA nesta pasta vigiada,
  com o mesmo nome-base: o watcher reconhece o arquivo e o clipe ganha o
  tratamento sozinho. Trocar a pasta aqui troca onde a ponte olha.
- **audio.daw.formato_stem:** padrão `wav48_24` (WAV PCM 48 kHz, 24 bits, com
  timecode preservado — formato de estúdio recomendado). `wav48_16` gera
  arquivos mais leves para ferramentas menos exigentes.

## 8. Caderno de Receitas da Vida Real (Playbook)

### Receita A: O Set Noturno / Fantasia (Iluminação Dramática e Sombras)

- **Cenário:** Bastidores de um filme de terror ou drama intimista. Há
  muita penumbra, pouca luz de contorno e sombras fortes sobre os rostos
  dos atores. O detector padrão gera poucos personagens e não agrupa as
  aparições de forma consistente.

- **Configurações Profissionais a Aplicar:**

  1.  Selecione o **Escopo de Projeto** no painel de configurações.

  2.  Ajuste faces.detector_score para 0.45 (permite detectar rostos em
      subexposição).

  3.  Ajuste faces.blur_threshold para 4.5 (a granulação do ISO alto
      gera falso ruído que o filtro de blur descarta. Abaixar este
      threshold preserva esses rostos).

  4.  Ajuste faces.dbscan_eps para 0.42 (permite agrupar rostos do mesmo
      ator mesmo quando metade de sua face está sombreada na cena).

  5.  Salve e dispare o reprocessamento de mídias na aba de IA do
      Inspetor.

### Receita B: O Documentário Comercial de Ritmo Acelerado (Fast-paced Editing)

- **Cenário:** Prazos apertados para entregar um vídeo de bastidores
  ultra-curto (ex: Reels/TikTok). Você quer que a IA monte cortes
  rápidos, sem pausas e com sobreposição abundante de B-rolls cobrindo
  qualquer pausa de fala do entrevistado.

- **Configurações Profissionais a Aplicar:**

  1.  Selecione o **Escopo de Projeto** no painel de configurações.

  2.  Altere asr.max_silence_s para 0.8 (força o fatiamento de falas a
      qualquer leve pausa de respiração do entrevistado).

  3.  Altere timeline.max_suggestions (nas configurações avançadas) para
      12.

  4.  Vá para a aba **Prompts** ➔ Edite **Sugestões: Persona
      Montadora**:

> Você é uma MONTADORA sênior especialista em cortes rápidos para redes
> sociais.
>
> Seu foco é dinamismo: aplique cortes na trilha de falas V1 a cada
> respiro,
>
> nunca deixe o entrevistado falar por mais de 2.5 segundos sem cobrir
> com b-roll
>
> dinâmico (pista V2). Proponha ações INSERT frequentes em V2 para
> cobrir transições.

5.  Salve e peça sugestões de timeline ao assistente de chat usando a
    persona Montadora.

### Receita C: O Documentário de Arquivo Histórico (Restauração e Acervos Antigos)

- **Cenário:** O documentário utiliza fitas VHS de arquivo de baixa
  resolução (480p ou menos), com ruído de áudio analógico e gravações
  caseiras tremidas.

- **Configurações Profissionais a Aplicar:**

  1.  Selecione o **Escopo de Projeto**.

  2.  Altere asr.vad_threshold para 0.30 (o ruído de fita cassete
      analógica pode confundir a voz. Reduzir a sensibilidade do VAD
      ajuda a rastrear a voz mesmo com chiado de fundo).

  3.  Altere faces.blur_threshold para 2.0 (como a resolução máxima é de
      fita magnética antiga, o algoritmo de nitidez clássico laplaciano
      descartaria todos os rostos por parecerem borrados. Reduzir a 2.0
      permite catalogar as faces).

  4.  Altere faces.dbscan_eps para 0.45 (compensar a perda de qualidade
      do sensor antigo agrupando os rostos mesmo com baixa variação de
      cor).

  5.  Salve e execute as indexações de ASR e Rostos.

---

## 9. Referência completa das configurações

As seções acima explicam as configurações mais importantes com contexto e receitas. A tabela
abaixo lista **todas** as configurações do painel, por categoria, exatamente como estão no
catálogo do código. Os modelos locais (categoria **Modelos locais**) e os prompts (categoria
**Prompts**) têm telas próprias e não entram aqui.

<!-- GERADO:CONFIG:INICIO -->

Gerado de `src/services/settings_registry.py` por `scripts/gerar_docs_configuracoes.py`: 206 configurações. Não edite à mão. **Nível**: simples aparece sempre; pro só no Modo Profissional. **Escopo**: global vale para tudo; ambos aceita valor por projeto. **Reprocessa**: a mudança só afeta análises novas.

#### Modelos & Chaves (`models_keys`)

| Chave | Nome no painel | Padrão | Faixa / opções | Nível | Escopo | Reprocessa | O que faz |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `api.openrouter_key` | Chave OpenRouter | (segredo) |  | simple | global |  | Chave de API usada por toda a IA de texto e visão (chat, resumos, sugestões). Armazenada localmente no banco do app; se vazia, usa a do arquivo .env. |
| `api.assemblyai_key` | Chave AssemblyAI | (segredo) |  | simple | global |  | Chave de API do serviço de transcrição de falas. Armazenada localmente; se vazia, usa a do arquivo .env. |
| `api.deepgram_key` | Chave Deepgram | (segredo) |  | simple | global |  | Chave do Deepgram (transcrição Nova-3 em nuvem). Armazenada localmente; se vazia, usa DEEPGRAM_API_KEY do .env. |
| `api.auphonic_key` | Chave Auphonic | (segredo) |  | simple | global |  | Chave de API do serviço de nuvem Auphonic, que faz o que falta aqui dentro: tira reverb, equilibra o timbre e melhora voz de arquivo (plano gratuito de 2 h por mês). Fica guardada só neste computador; se ficar vazia, os recursos de nuvem ficam desligados. |
| `api.gemini_key` | Chave Google Gemini | (segredo) |  | simple | global |  | Chave do Google AI Studio. Com ela, as análises com modelos Gemini gastam o seu crédito do Google, e o lote de fotos (metade do preço) fica disponível. |
| `api.deepseek_key` | Chave DeepSeek | (segredo) |  | simple | global |  | Chave da própria DeepSeek (platform.deepseek.com/api_keys). Só é usada se 'Modelos DeepSeek: por onde chamar' estiver em 'Direto na DeepSeek'. |
| `api.typesafe_key` | Chave TypeSafe AI | (segredo) |  | simple | global |  | Chave para o Jev (Sistema 1 comercial de baixa latência e safety gatekeeper). |
| `llm.text_model` | Modelo de texto | `CONFIG.TEXT_MODEL` |  | simple | both |  | Modelo de IA usado para resumos, temas, sugestões de timeline e a conversa do Welcome Hub, via OpenRouter. Padrão: DeepSeek V4.1 Flash (rápido e barato); DeepSeek V4 Pro entrega mais qualidade a um custo maior. |
| `llm.gemini_route` | Modelos Gemini: por onde chamar | `auto` | `auto`, `openrouter` | simple | global |  | Com a chave do Google cadastrada, visão, resumos, reescritas e detecção de objetos com modelos Gemini usam o seu crédito do AI Studio. Se o Google falhar, a chamada vai pela OpenRouter. |
| `llm.deepseek_route` | Modelos DeepSeek: por onde chamar | `openrouter` | `openrouter`, `direta` | simple | global |  | Vale para resumos, reescritas e nomes. Direto na DeepSeek custa quase o mesmo, mas dobra de preço em dias úteis das 22h à 1h e das 3h às 7h (Brasília). Se ela falhar, a chamada vai pela OpenRouter. |
| `llm.text_reasoning` | Modelo de texto: raciocínio em resumos e reescritas | `none` | `none`, `low`, `medium`, `high`, `padrao` | pro | both |  | Quanto o modelo 'pensa' antes de escrever um resumo ou pôr os nomes numa descrição. Pensar é cobrado e gasta o limite da resposta: no padrão do DeepSeek, parte das descrições voltava vazia. Não afeta a conversa nem o agente de edição. |
| `llm.vision_model` | Modelo de visão | `CONFIG.VISION_MODEL` |  | simple | both |  | Modelo de IA que descreve imagens (frames de B-roll e fotos de set). As opções ':free' não custam nada, mas têm limite de pedidos por dia da OpenRouter (1000/dia só se a conta já tiver US$10+ em compras acumuladas, senão 50/dia) e podem falhar com timeout sob carga — por isso o 'Modelo de reserva' abaixo existe. |
| `llm.vision_model_fallback` | Modelo de visão: reserva | `CONFIG.VISION_MODEL_FALLBACK` |  | simple | both |  | Entra em ação só depois que o modelo principal falhar 'Tentativas antes da reserva' vezes seguidas. Pensado para um modelo grátis como principal e um pago e confiável como rede de segurança. |
| `agent.model` | Modelo do Agente de Edição | `CONFIG.AGENT_MODEL` |  | simple | both |  | Modelo de IA usado pelo agente que edita a timeline por comandos de chat. |
| `llm.text_model_fallback` | Modelo de texto: reserva | `CONFIG.TEXT_MODEL_FALLBACK` |  | simple | both |  | Entra em ação para reescritas de enriquecimento (nomes reais nas descrições) quando o modelo de texto principal falha 'Tentativas antes da reserva' vezes seguidas. |

#### Objetos & Props (`objects_props`)

| Chave | Nome no painel | Padrão | Faixa / opções | Nível | Escopo | Reprocessa | O que faz |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `object.detector_engine` | Motor de Detecção de Props | `none` | `gemini_spatial`, `yolo_world`, `owlv2`, `grounding_dino`, `florence_2`, `dino_x`, `none` | simple | both | sim | Modelo que procura na imagem os objetos da lista de classes. Os locais rodam na CPU; baixe o modelo antes em Configurações > Modelos locais. |
| `object.min_confidence` | Confiança Mínima | `0.5` | 0.1 a 0.95 | pro | both | sim | Score mínimo para aceitar um objeto detectado. |
| `object.classes_filter` | Classes Alvo Padrão | `camera,microfone boom,claquete,monitor,tripé,figurino,prop` |  | pro | both |  | Lista separada por vírgula de classes prioritárias para catalogação. |

#### Transcrição (`transcription`)

| Chave | Nome no painel | Padrão | Faixa / opções | Nível | Escopo | Reprocessa | O que faz |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `transcription.engine` | Motor de Transcrição Primária | `assemblyai_universal_35` | `assemblyai_universal_35`, `nvidia_parakeet`, `nvidia_canary`, `whisper`, `sensevoice`, `deepgram_nova_3` | simple | both | sim | Motor de reconhecimento de fala. Os locais precisam do modelo baixado em Modelos locais; sem ele, a transcrição para com erro e instrução de download (apenas idioma sem suporte cai na AssemblyAI). |
| `diarization.engine` | Motor de Diarização de Vozes | `mesmo_motor` | `mesmo_motor`, `nemotron_3_diarization`, `pyannote_40`, `none` | simple | both | sim | Separa e identifica quem está falando. Nemotron e pyannote rodam no computador e precisam do modelo baixado em Modelos locais. |
| `diarization.max_speakers` | Número Máximo de Locutores | `8` | 1 a 16 | pro | both | sim | Limite superior de vozes distintas a procurar. |
| `asr.whisper_model` | Modelo do Whisper | `large-v3-turbo` | `tiny`, `base`, `small`, `medium`, `large-v1`, `large-v2`, `large-v3`, `large-v3-turbo`, `tiny.en`, `base.en`, `small.en`, `medium.en`, `distil-small.en`, `distil-medium.en`, `distil-large-v2`, `distil-large-v3`, `distil-large-v3.5` | simple | both | sim | Tamanho do Whisper local: maior acerta mais e demora mais. Os terminados em .en e os distil só transcrevem inglês. Cada um é baixado em Modelos locais. |
| `asr.language` | Idioma da transcrição | `pt` | `pt`, `en`, `es` | simple | both | sim | Idioma falado nos vídeos. Afeta apenas transcrições novas. |
| `asr.speaker_labels` | Identificar falantes (diarização) | ligado |  | pro | both | sim | Separa automaticamente quem está falando (Falante A, Falante B...). Afeta apenas transcrições novas. |
| `asr.entity_detection` | Detectar nomes e lugares na fala | ligado |  | pro | both | sim | Marca nomes de pessoas, lugares e organizacoes ditos na entrevista. Ajuda a conferir grafia de nome proprio, que a transcricao costuma errar. Custa +$0,08 por hora de audio. Afeta apenas transcricoes novas. |
| `asr.vocabulary` | Ensinar os nomes do projeto ao transcritor | ligado |  | simple | both | sim | Manda junto com o áudio os nomes de pessoas, apelidos e personagens do projeto, para saírem com a grafia certa. Vale na AssemblyAI (+US$ 0,05 por hora de áudio) e no Deepgram. Com qualquer motor, a grafia também é conferida depois, sem custo. |
| `asr.parakeet_hotwords` | Parakeet: usar hotwords de vocabulário (CPU pesada) | desligado |  | pro | both | sim | Desligado por padrão (greedy_search rápido). Ligado, ativa modified_beam_search com bpe.vocab para priorizar os nomes do projeto no Parakeet TDT — melhora grafia de nomes, mas tem alto custo em CPU. |
| `asr.forced_aligner` | Alinhamento forçado de palavras | `lcs_energia` | `lcs_energia`, `ctc_ptbr` | pro | both |  | Como os tempos das palavras são ajustados ao editar o texto de uma fala ou ao acionar Realinhar tempos. O modo híbrido LCS + energia (±80 ms) funciona imediatamente sem baixar nada; o modo neural Wav2Vec2 CTC usa o modelo opcional de Modelos locais (1,3 GB) e cai automaticamente para energia com aviso se não estiver baixado. |
| `vocabulario.nunca_trocar` | Vocabulário: palavras que nunca devem ser trocadas | `[]` |  | pro | both |  | Lista de palavras ignoradas pela revisão automática de grafia e pelas sugestões de nomes suspeitos. |
| `vad.energy_floor` | VAD: piso de energia | `250.0` | 50.0 a 1000.0 | pro | both | sim | Sensibilidade mínima de volume para considerar que há fala num B-roll. Valores menores detectam falas mais baixas (mais transcrições). |
| `vad.speech_ratio_min` | VAD: proporção mínima de fala | `0.04` | 0.0 a 0.5 | pro | both | sim | Fração mínima do vídeo com fala para o B-roll ser transcrito. |
| `vad.max_energy_min` | VAD: pico mínimo de energia | `350.0` | 50.0 a 2000.0 | pro | both | sim | Volume de pico mínimo para o B-roll ser considerado com fala. |

#### Visão & Resumos (`vision`)

| Chave | Nome no painel | Padrão | Faixa / opções | Nível | Escopo | Reprocessa | O que faz |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `vision.max_retries` | Visão: tentativas antes da reserva | `CONFIG.VISION_MAX_RETRIES` | 1 a 5 | pro | both |  | Quantas vezes tenta o modelo principal antes de cair para o modelo de reserva. |
| `triage.system1_enabled` | Triagem Local (Sistema 1 - Laya) | ligado |  | simple | both | sim | Roda a Laya na CPU (~0,2 s por mídia, sem gastar crédito) antes da triagem por visão. Baixe antes em Configurações > Modelos locais (~650 MB). |
| `triage.system1_mode` | Modo da Triagem Local | `sombra` | `sombra`, `decide` | pro | both |  | Em sombra a Laya só é registrada para comparar e treinar. Em decide, quando ela está segura, a triagem por visão (que gasta crédito) não roda. |
| `triage.jev_via` | Jev: por onde chamar | `typesafe` | `typesafe`, `openrouter` | pro | both |  | TypeSafe (padrão) usa a chave e o crédito do TypeSafe, sempre na versão mais nova (a versão que respondeu fica registrada). OpenRouter usa a chave e o crédito da OpenRouter, na versão fixa jev-1.13, e informa o custo de cada chamada. |
| `triage.system1_compare_jev` | Comparar com o Jev (TypeSafe) | desligado |  | pro | both |  | Manda a mesma pergunta ao Jev em nuvem e registra as duas respostas lado a lado. Gasta crédito do TypeSafe (ou da OpenRouter, uns US$ 0,00003 por mídia, se escolhida em Jev: por onde chamar). |
| `triage.escalation_threshold` | Limiar de Confiança da Triagem Local | `0.88` | 0.5 a 0.98 | pro | both |  | No modo decide, abaixo deste valor a triagem por visão decide. A Laya sem treino costuma ficar abaixo. |
| `vision.frame_interval` | Intervalo entre frames analisados (s) | `10` | 2 a 60 | simple | both | sim | A cada quantos segundos a IA analisa um frame do B-roll. Menor = mais detalhe e mais custo. Afeta apenas análises novas. |
| `context.script_block_enabled` | Injetar universo do roteiro nas análises | desligado |  | simple | both | sim | Inclui um resumo curto (logline + personagens/locações/objetos confirmados na curadoria do roteiro) nos prompts de triagem e visão, como referência de nomes — nunca afirma que o material É uma cena do filme. Desligado até você validar numa reanálise A/B que ajuda mais do que confunde. |
| `context.script_block_max_chars` | Roteiro: tamanho máximo do bloco de contexto | `6000` | 1000 a 12000 | pro | both | sim | Teto de caracteres do resumo do roteiro injetado nas análises (~1,5-2k tokens no valor padrão). Menor = mais barato por chamada, mas cita menos personagens/locações. |
| `vision.use_segments` | Visão: usar segmentação real (shots/beats) | ligado |  | simple | both | sim | Analisa 1 frame por trecho detectado (corte ou mudança visual) em vez do relógio fixo. Menos chamadas de API e janelas de busca precisas. |
| `segment.detect_threshold` | Segmentação: sensibilidade a cortes | `27.0` | 5.0 a 60.0 | pro | both | sim | Menor = mais cortes detectados (mais sensível). O padrão 27 funciona para a maioria do material. |
| `segment.keyframe_cut_min_diff` | Segmentação: conferir cortes colados na compressão | `8.0` | 0.0 a 40.0 | pro | both | sim | O vídeo comprimido renova o grão da imagem de tempos em tempos, e isso pode parecer um corte. Um corte nesse ponto só vale se a imagem mudar de verdade. Maior = descarta mais; 0 = desliga a conferência e aceita todos os cortes. |
| `segment.min_beat_shot_s` | Segmentação: duração mín. p/ dividir em beats (s) | `20` | 5 a 120 | pro | both | sim | Planos mais longos que isso são subdivididos quando o conteúdo visual muda (câmera na mão, plano-sequência). |
| `segment.beat_embedder` | Segmentação: método de deriva dos beats | `hsv` | `hsv`, `clip` | pro | both | sim | Como medir a mudança visual dentro de planos longos. 'hsv' (cor) é rápido na CPU e é o padrão; 'clip' (IA visual) é mais preciso, porém bem mais lento. Você pode reanalisar um vídeo específico com CLIP sob demanda no inspetor. |
| `segment.beat_drift_threshold` | Segmentação: deriva visual p/ novo beat | `0.35` | 0.05 a 0.9 | pro | both | sim | Quanto o visual precisa mudar para abrir um novo trecho dentro do mesmo plano. Menor = mais beats. |
| `segment.beat_sample_interval_s` | Segmentação: intervalo de amostragem dos beats (s) | `1.5` | 0.5 a 5.0 | pro | both | sim | A cada quantos segundos um frame é amostrado para medir a deriva visual dentro de planos longos. |
| `segment.min_keyframe_gap_s` | Segmentação: distância mínima entre keyframes (s) | `2.0` | 0.0 a 15.0 | pro | both | sim | Keyframes mais próximos que isso são fundidos, evitando frames quase idênticos de cortes rápidos. 0 = não funde nada. |
| `segment.motion_enabled` | Segmentação: classificar movimento de câmera | desligado |  | pro | both | sim | Rotula cada trecho como estável (tripé ou mão firme), na mão, provável deslocamento ou provável REC sem querer (movimento caótico). Desligado por padrão porque o fluxo óptico é lento na CPU; ligue quando quiser as facetas de movimento. |
| `segment.motion_max_pairs` | Segmentação: pares de quadros por trecho no movimento | `10` | 2 a 60 | pro | both | sim | Quantos pares de quadros o detector de movimento mede em cada trecho. 10 é o padrão leve para computador sem placa de vídeo; numa máquina mais forte, valores maiores medem o movimento mais de perto (60 chega perto de quadro a quadro). Os limites foram calibrados com 10. |
| `analysis.effort_overrides` | Análise: esforço por categoria (JSON) | (vazio) |  | pro | both | sim | Quanto de análise cara cada tipo de material recebe. Vazio = padrão: cena/bastidor/depoimento/evento recebem análise completa; teste/terceiros/documento recebem 1 frame por plano; convivio recebe só 2 frames (e material marcado como fora do projeto também). Categoria incerta sempre recebe a completa. Para mudar, escreva um JSON como {"convivio": "completo", "terceiros": "triagem"}. Esforços válidos: completo \| reduzido \| triagem. |
| `clip.shot_scale_enabled` | Escala de plano automática (CLIP) | ligado |  | pro | both |  | Classifica cada quadro/foto por escala de plano (close, plano médio, plano geral...) usando o CLIP local. Custo zero de API; vira filtro na busca. |
| `triage.feedback_examples` | Triagem: exemplos de correções (few-shot) | `6` | 0 a 12 | pro | both |  | Quantas correções manuais recentes de categoria entram nos prompts de triagem como exemplos do que a IA errou neste projeto. 0 desliga. |
| `triage.min_confidence` | Triagem: confiança mínima | `0.55` | 0.0 a 1.0 | pro | both | sim | Confiança mínima da IA de triagem para definir automaticamente o tipo do vídeo (entrevista/b-roll) a partir da categoria detectada. |
| `vision.temperature` | Visão: criatividade (temperature) | `0.2` | 0.0 a 2.0 | pro | both |  | Quanto maior, mais criativa (e menos previsível) a descrição das imagens. |
| `vision.timeout` | Visão: timeout (s) | `20` | 5 a 180 | pro | both |  | Tempo máximo de espera por análise de cada imagem. |
| `vision.max_tokens` | Visão: teto de tokens da resposta | `800` | 100 a 4000 | pro | both |  | Limite de tamanho da descrição gerada pela IA. Uma descrição curta cabe em poucas centenas de tokens. |
| `summary.temperature` | Resumos: criatividade (temperature) | `0.3` | 0.0 a 2.0 | pro | both |  | Criatividade da IA ao gerar descrição, sumário e tags dos vídeos. |
| `summary.timeout` | Resumos: timeout (s) | `30` | 5 a 300 | pro | both |  | Tempo máximo de espera pela geração de resumo de cada vídeo. |
| `summary.transcript_max_chars` | Resumos: máx. de caracteres enviados | `200000` | 2000 a 400000 | pro | both |  | Limite de texto da fala (e, à parte, da descrição dos quadros) enviado à IA por resumo. O padrão comporta mais de 3 horas de entrevista; acima dele vai uma amostra do vídeo inteiro, não só o começo. Uma entrevista de 1 hora custa menos de US$ 0,01. |

#### Timeline & Sugestões (`timeline`)

| Chave | Nome no painel | Padrão | Faixa / opções | Nível | Escopo | Reprocessa | O que faz |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `export.worker_python` | Exportação: Python do worker OTIO | (vazio) |  | pro | global |  | Caminho do python.exe usado para exportar OTIO/XML/EDL quando o Python principal não tem o opentimelineio. Vazio = detectar automaticamente em data/venv312. |
| `timeline.max_suggestions` | Nº máximo de sugestões | `5` | 1 a 10 | simple | both |  | Quantas edições a IA propõe de cada vez na pista de sugestões (ghost clips). |
| `timeline.default_persona` | Persona padrão | `diretora` | `montadora`, `diretora`, `sound_designer`, `colorista` | simple | both |  | Estilo de olhar da IA pré-selecionado ao pedir sugestões de timeline. |
| `timeline.temperature` | Sugestões: criatividade (temperature) | `0.4` | 0.0 a 2.0 | pro | both |  | Quanto maior, mais ousadas as sugestões de corte. |
| `timeline.timeout` | Sugestões: timeout (s) | `60` | 10 a 300 | pro | both |  | Tempo máximo de espera pelas sugestões da IA. |
| `timeline.max_candidate_videos` | Máx. de vídeos candidatos | `25` | 5 a 100 | pro | both |  | Quantos vídeos da biblioteca a IA considera ao sugerir inserções. Mais = melhor cobertura e mais custo. |
| `timeline.max_candidate_photos` | Máx. de fotos candidatas | `15` | 0 a 60 | pro | both |  | Quantas fotos de set a IA considera ao sugerir inserções. |
| `timeline.max_frames_per_clip` | Máx. de frames descritos por clipe | `8` | 1 a 30 | pro | both |  | Quantas descrições visuais por clipe entram no contexto enviado à IA. |
| `timeline.min_gap_s` | Lacuna mínima de cobertura (s) | `3.0` | 0.5 a 30.0 | pro | both |  | Duração mínima de fala sem B-roll por cima para a IA apontar como lacuna a preencher. |
| `timeline.photo_default_duration` | Duração padrão de foto (s) | `5.0` | 0.5 a 30.0 | pro | both |  | Quanto tempo uma foto ocupa na timeline quando inserida sem duração definida. |
| `render.output_dir` | Render de vídeo: pasta de destino | `data/exports/renders` |  | simple | global |  | Onde ficam os vídeos exportados da timeline (rascunhos e finais). Você pode escolher outra pasta em cada exportação; esta aqui é a padrão, já selecionada ao abrir a janela. |
| `render.threads` | Render: núcleos usados pelo ffmpeg | `0` | 0 a 64 | pro | global |  | Quantos núcleos do processador o ffmpeg pode gastar durante um render de vídeo. Em 0 (padrão) ele usa o que houver e termina mais rápido; um número menor deixa a máquina mais livre para você continuar trabalhando enquanto renderiza. |
| `render.segment_max_clips` | Render: dividir em pedaços a partir de (clipes) | `40` | 5 a 1000 | pro | global |  | Timelines muito longas são renderizadas em pedaços e depois emendados num arquivo só, para uma falha no fim não perder tudo que já foi renderizado. Este é o número de clipes a partir do qual isso acontece. |
| `render.segment_max_seconds` | Render: dividir em pedaços a partir de (segundos) | `90.0` | 10.0 a 3600.0 | pro | global |  | O mesmo critério do ajuste acima, medido em duração: trechos mais longos que isto viram mais de um pedaço no render. Vale o primeiro gatilho que acontecer (clipes OU segundos). |
| `render.draft_height` | Rascunho: altura do vídeo (pixels) | `540` | 144 a 2160 | simple | both |  | Tamanho dos vídeos de prévia (rascunho). O padrão de 540 linhas é leve e rápido — bom para conferir cortes, cor e som antes de mandar o master, que ignora este ajuste e sai na resolução da timeline. |
| `render.draft_crf` | Rascunho: qualidade (CRF) | `30` | 0 a 51 | pro | both |  | Qualidade do vídeo de prévia. Número menor = melhor imagem e arquivo maior. Rascunho é para conferir, não para entregar: 30 já mostra tudo com arquivos pequenos e rápidos de gerar. |
| `render.master_crf` | Master: qualidade final (CRF) | `18` | 0 a 51 | simple | both |  | Qualidade do arquivo final. Número menor = melhor imagem e arquivo maior. 18 é praticamente indistinguível do original; se precisar de arquivos menores, 23 reduz bastante o tamanho com perda quase invisível. |
| `render.audio_bitrate` | Master: qualidade do som (kbps) | `192` | 64 a 512 | simple | both |  | Qualidade do som no arquivo final, em kilobits por segundo. O padrão de 192 kbps já é transparência prática para voz e música; números maiores ocupam mais espaço sem diferença que se ouça. |
| `render.supersample_kenburns` | Ken Burns: suavização do zoom (superamostragem) | `2` | 1 a 4 | pro | both |  | Panorâmicas sobre fotos podem tremer quando o zoom é lento. Este fator desenha a foto maior antes de animar a janela de corte, tirando o tremor. 2 é o equilíbrio padrão; 1 desliga (mais rápido, pode tremer); valores maiores custam mais memória. |
| `render.allow_proxy_fallback` | Permitir master usando proxy quando o original não estiver acessível | desligado |  | simple | both |  | Se o HD dos arquivos originais estiver desconectado na hora de exportar o master, permite usar as versões leves (proxies) em vez de recusar. A saída vem com aviso e marca no nome do arquivo. Deixe desligado para garantir que o master saia sempre dos originais. |
| `render.audio_cadeia` | Áudio do export: motor de EQ e dinâmica | `auto` | `auto`, `navegador`, `ffmpeg` | pro | global |  | Define como clipes com gate ou compressor são processados na exportação. No modo Automático, usa o mesmo motor de áudio do player no navegador quando validado; 'FFmpeg' força o processamento clássico sem navegador. |
| `legendas.max_cpl` | Legendas: máx. caracteres por linha | `42` | 24 a 60 | pro | global |  | Limite padrão de caracteres por linha no modo clássico (streaming/cinema: 42). |
| `legendas.max_linhas` | Legendas: máx. linhas por legenda | `2` | 1 a 3 | pro | global |  | Quantidade máxima de linhas exibidas simultaneamente no modo clássico. |
| `legendas.max_cps` | Legendas: ritmo máx. PT/ES (car./s) | `17` | 10 a 28 | pro | global |  | Velocidade máxima confortável de leitura para português e espanhol (aviso acima do limite; erro acima de 20). |
| `legendas.max_cps_en` | Legendas: ritmo máx. inglês (car./s) | `20` | 12 a 30 | pro | global |  | Velocidade máxima de leitura para faixas em inglês. |
| `legendas.dur_min_s` | Legendas: duração mínima (s) | `0.833` | 0.4 a 2.0 | pro | global |  | Permanência mínima na tela (5/6 s = 20 quadros a 24 fps). |
| `legendas.dur_max_s` | Legendas: duração máxima (s) | `7.0` | 3.0 a 10.0 | pro | global |  | Permanência máxima de uma única legenda na tela. |
| `legendas.intervalo_quadros` | Legendas: intervalo mínimo (quadros) | `2` | 1 a 6 | pro | global |  | Folga mínima entre uma legenda e a seguinte na mesma pista. |
| `legendas.pausa_dura_s` | Legendas: pausa que fecha bloco (s) | `0.8` | 0.2 a 3.0 | pro | global |  | Silêncio entre palavras que força a abertura de um novo bloco de legenda. |
| `legendas.pre_roll_quadros` | Legendas: antecipação na entrada (quadros) | `1` | 0 a 4 | pro | global |  | Quantos quadros antes da voz a legenda entra (padrão profissional: 1 quadro). |
| `legendas.pos_roll_s` | Legendas: folga após fim da fala (s) | `0.35` | 0.0 a 1.0 | pro | global |  | Tempo extra que a legenda permanece após o término da última palavra. |
| `legendas.emenda_buraco_s` | Legendas: emendar buracos curtos (s) | `0.5` | 0.0 a 1.5 | pro | global |  | Fecha lacunas menores que este valor para evitar piscadas entre legendas consecutivas. |
| `legendas.snap_cortes` | Legendas: colar nos cortes de vídeo | ligado |  | pro | global |  | Ajusta automaticamente entradas e saídas próximas aos cortes das pistas de vídeo. |
| `legendas.desviar_gcs` | Legendas: subir para o topo durante GCs | ligado |  | pro | global |  | Move a legenda para o topo (8%) quando houver um Lower Third (GC) na mesma janela. |
| `legendas.dialogo_travessao` | Legendas: diálogo com travessão em sobreposição | ligado |  | pro | global |  | Usa '- fala A / - fala B' quando duas falas curtas se sobrepõem e cabem em 2 linhas. |
| `legendas.descartar_migalhas_corte` | Legendas: descartar migalhas de corte (1–2 palavras) | ligado |  | pro | global |  | Descarta sobras incompletas de 1–2 palavras coladas em corte de vídeo abaixo da duração mínima (frases terminadas em .?! são preservadas). |
| `legendas.dinamico_max_palavras` | Legendas dinâmicas: máx. palavras | `4` | 1 a 8 | pro | global |  | Quantidade máxima de palavras por grupo no modo karaokê. |
| `legendas.dinamico_pausa_s` | Legendas dinâmicas: pausa de fechamento (s) | `0.15` | 0.05 a 1.0 | pro | global |  | Pausa mínima que encerra o grupo no modo karaokê. |
| `legendas.filtrar_alucinacao` | Legendas: filtrar alucinação no silêncio final | ligado |  | pro | global |  | Remove (reversivelmente na prévia) palavras que começam no silêncio final do arquivo. |
| `legendas.auditar_voz` | Legendas: auditar sincronia na onda de voz | ligado |  | pro | global |  | Detecta inícios adiantados (+12 dB) e fins esticados (>1,2 s) marcando como CONFIRMAR. |
| `legendas.silencio_db` | Legendas: limiar de silêncio (dB) | `-35.0` | -60.0 a -15.0 | pro | global |  | Limiar usado pelo silencedetect do FFmpeg para detectar silêncio final. |
| `legendas.silencio_min_s` | Legendas: duração mín. do silêncio final (s) | `0.6` | 0.2 a 3.0 | pro | global |  | Duração mínima do silêncio final para acionar o filtro de alucinação. |
| `legendas.preset_classico` | Legendas: preset clássico padrão | `subtitle_documentario` |  | pro | global |  | ID do preset visual aplicado às legendas geradas no modo clássico. |
| `legendas.preset_dinamico` | Legendas: preset dinâmico padrão | `subtitle_dinamica_palavra` |  | pro | global |  | ID do preset visual aplicado às legendas geradas no modo karaokê. |
| `legendas.srt_ao_lado` | Legendas: salvar SRT ao lado do OTIO/XML | ligado |  | pro | global |  | Quando ativo, gera <nome>_legendas.srt junto da exportação OTIO/XML se houver legendas. |
| `legendas.regras_estilo_desativadas` | Legendas: regras de estilo desativadas | `[]` |  | pro | both |  | IDs de regras de estilo padrão desligadas pelo usuário ou projeto. |
| `legendas.regras_estilo_ativadas` | Legendas: regras de estilo opcionais ativadas | `[]` |  | pro | both |  | IDs de regras de estilo opcionais (como palavra_repetida_asr ou ne_duplicado) ligadas manualmente. |
| `legendas.regras_estilo_extras` | Legendas: regras de estilo customizadas | `[]` |  | pro | both |  | Lista de regras de substituição extras adicionadas pelo usuário ou projeto. |

#### Áudio (`audio`)

| Chave | Nome no painel | Padrão | Faixa / opções | Nível | Escopo | Reprocessa | O que faz |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `audio.classificar_tipo` | Classificar o tipo de som do material de áudio | ligado |  | simple | both | sim | Arquivo só de som (ou vídeo de imagem parada) ganha uma categoria de áudio: trilha, depoimento, locução, efeito, ambiente ou room tone. Local, na CPU, sem gastar crédito. Precisa do modelo PANNs Cnn10 (25 MB) em Modelos locais. Trilha, efeito, ambiente e room tone não vão para a transcrição. |
| `audio.analise.alvo_lufs` | Áudio: alvo de loudness (LUFS) | `-16.0` | -31.0 a -9.0 | pro | both |  | Volume final desejado do áudio tratado. O padrão -16 LUFS é o uso comum na web; números menores deixam o som mais baixo, maiores mais alto. |
| `audio.analise.teto_dbtp` | Áudio: teto de pico real (dBTP) | `-1.5` | -6.0 a 0.0 | pro | both |  | Limite para os picos mais altos do áudio tratado. O padrão -1,5 dBTP evita distorção em qualquer aparelho, do fone de ouvido ao alto-falante da TV. |
| `audio.analise.clip_pct_grave` | Áudio: clipping grave (% das amostras) | `0.05` | 0.0 a 5.0 | pro | both |  | Porcentagem de amostras estouradas que já indica dano real na captação. Acima disso o diagnóstico recomenda reparar o clipping antes de qualquer outro ajuste. |
| `audio.analise.piso_ruido_alto` | Áudio: ruído de fundo alto (dB) | `-35.0` | -90.0 a 0.0 | pro | both |  | Se o silêncio entre falas ficar acima desse volume, o local era barulhento e o diagnóstico recomenda redução de ruído forte. |
| `audio.analise.piso_ruido_medio` | Áudio: ruído de fundo moderado (dB) | `-45.0` | -90.0 a 0.0 | pro | both |  | Faixa intermediária de barulho: entre esse valor e o limite de ruído alto, o diagnóstico sugere apenas uma limpeza leve e opcional, que preserva a ambiência do lugar. |
| `audio.analise.lra_esmagado` | Áudio: dinâmica esmagada (LRA) | `5.0` | 1.0 a 20.0 | pro | both |  | Abaixo desse alcance dinâmico, o áudio já foi muito comprimido; o diagnóstico então evita comprimir de novo, porque isso piora o som. |
| `audio.analise.lra_amplo` | Áudio: dinâmica ampla (LRA) | `12.0` | 1.0 a 30.0 | pro | both |  | Acima desse alcance dinâmico, a diferença entre falas baixas e altas fica grande demais; o diagnóstico sugere nivelar o volume da fala. |
| `audio.analise.correlacao_estereo` | Áudio: semelhança entre os canais estéreo | `0.95` | 0.0 a 1.0 | pro | both |  | Mede se os dois canais tocam a mesma coisa. Bem perto de 100% é mono gravado duas vezes (dá para somar num canal só); abaixo disso são duas fontes distintas e cada canal precisa ser tratado separadamente. |
| `audio.analise.teto_intervalo_s` | Áudio: trecho máximo que o diagnóstico aceita de uma vez (segundos) | `2400.0` | 60.0 a 7200.0 | pro | both |  | O diagnóstico roda na hora, enquanto você espera. Acima deste tamanho ele recusa e pede para analisar por partes. O padrão de 2400 s (40 min) cobre a entrevista mais longa do acervo com folga. |
| `audio.denoise.motor` | Denoise IA: motor | `dpdfnet` | `dpdfnet`, `gtcrn` | pro | both |  | Qual inteligência artificial limpa o ruído de fundo. O padrão (DPDFNet) trabalha com o áudio em qualidade cheia e é o único indicado para a versão final. O GTCRN é bem mais rápido e serve para ouvir uma prévia do resultado e ajudar na transcrição — ele entrega o som com qualidade bem reduzida, então nunca use na entrega. |
| `audio.denoise.atenuacao_db` | Denoise IA: força da limpeza (dB) | `12.0` | 6.0 a 18.0 | pro | both |  | Quanto volume de barulho constante a IA tira do fundo (chiado, ventilador, rua). O padrão de 12 dB limpa bem sem estragar o som; perto do máximo ela já começa a engolir pedaços da ambiência e, em excesso, até da própria voz. |
| `audio.denoise.atenuacao_sem_limite` | Denoise IA: remover ruído sem limite | desligado |  | pro | both |  | RISCO SÉRIO: mantenha desligado. Ligado, a IA persegue o ruído sem nenhum teto e leva o fundo ao menos infinito: entre uma fala e outra sobra silêncio digital absoluto, morto, e a ambiência do lugar (a sala, a rua, o vento, o clima da gravação) é DESTRUÍDA sem volta. O limite de força existe exatamente para impedir isso; só ligue em caso extremo, sabendo que todo o som de fundo do lugar será sacrificado por completo. |
| `audio.denoise.por_canal_auto` | Denoise IA: tratar canais separados quando necessário | ligado |  | pro | both |  | Quando os dois lados do estéreo gravam coisas diferentes (duas pessoas, dois microfones), cada canal é limpo separadamente, para o tratamento de um lado não apagar o som do outro. Quando os dois lados tocam a mesma coisa, são tratados juntos, como se fossem um canal só. |
| `audio.denoise.rtf_medido` | Denoise IA: velocidade medida do motor | `0.71` | 0.1 a 5.0 | pro | both |  | Número usado só para estimar, antes de processar, quanto tempo a limpeza vai levar. Medido nesta máquina em 23/08/2026: 0,71, ou seja a limpeza leva cerca de 70% da duração do áudio — uma entrevista de 22 minutos fica pronta em uns 16. Se trocar de computador, meça de novo e atualize aqui para a estimativa continuar honesta. |
| `audio.nuvem.alvo_minutos_mes` | Nuvem (Auphonic): minutos grátis do mês | `120.0` |  | pro | both |  | O plano gratuito do serviço de nuvem processa 120 minutos (2 horas) por mês, de graça, renovando todo mês. Este número diz ao programa qual é essa cota, para ele controlar quanto já foi usado. |
| `audio.nuvem.avisar_em_pct` | Nuvem: avisar quando a cota estiver acabando (%) | `80.0` | 50.0 a 100.0 | pro | both |  | Quando você consumir esta porcentagem dos minutos grátis do mês, o programa passa a avisar antes de mandar algo para a nuvem, para a cota não acabar sem você perceber. |
| `audio.daw.pasta_retorno` | DAW: pasta de retorno dos arquivos tratados | `watch/audio_daw` |  | pro | both |  | Pasta que o programa fica observando: você envia o áudio para tratar num programa de edição (Reaper, Audition etc.) e salva o resultado tratado nesta pasta, com o mesmo nome — ele volta sozinho para o projeto. |
| `audio.daw.formato_stem` | DAW: formato dos stems enviados | `wav48_24` | `wav48_24`, `wav48_16` | pro | both |  | Qualidade do WAV enviado para o programa de edição. O padrão (48 kHz, 24 bits) é o formato de estúdio recomendado; a opção de 16 bits gera arquivos mais leves, para quando a sua ferramenta preferir. |
| `audio.aovivo.hpf_hz` | Ajuste ao vivo: corte de graves (Hz) | `80.0` | 0.0 a 300.0 | pro | both |  | Corta a parte mais grave do som antes de você ouvir qualquer outra coisa. O padrão de 80 Hz tira ruído de mesa batendo, vento e passadas no chão sem afetar a voz, que mora bem acima disso. Zero desliga o corte. |
| `audio.aovivo.eq_low_db` | Ajuste ao vivo: graves (dB) | `0.0` | -12.0 a 12.0 | pro | both |  | Engorda ou emagrece o corpo grave da voz ao vivo. Positivo dá mais encorpado; negativo tira o peso quando a voz soa 'de peito' demais. Este número é o padrão inicial ao ligar o ajuste no clipe; o valor de cada clipe fica salvo no próprio clipe. |
| `audio.aovivo.eq_mid_db` | Ajuste ao vivo: médios (dB) | `0.0` | -12.0 a 12.0 | pro | both |  | Reforça ou atenua a região central da fala, onde fica a presença da voz. Negativo ajuda quando a fala soa abafada ou 'nariz tapado'; positivo devolve corpo a uma voz fina. É o padrão inicial de cada clipe novo com ajuste ligado. |
| `audio.aovivo.eq_mid_hz` | Ajuste ao vivo: centro dos médios (Hz) | `1000.0` | 200.0 a 6000.0 | pro | both |  | Define qual região da voz o controle de 'médios' acima mexe. O padrão de 1000 Hz cobre o miolo da fala; números maiores chegam perto dos sons de 'sss' e 'tch'. Raramente precisa mudar. |
| `audio.aovivo.eq_high_db` | Ajuste ao vivo: agudos (dB) | `0.0` | -12.0 a 12.0 | pro | both |  | Clareia ou suaviza a parte mais fina do som. Positivo tira o véu e dá definição à voz; negativo amortece chiados e sibilância excessiva. Padrão inicial ao ligar o ajuste no clipe; o valor de cada clipe fica salvo no próprio clipe. |
| `audio.aovivo.gate_db` | Ajuste ao vivo: portão de ruído (dB) | `-45.0` | -90.0 a 0.0 | pro | both |  | Fecha o som automaticamente quando ninguém está falando, cortando o barulho de fundo entre uma frase e outra. Quanto mais perto de zero, mais agressivo (corta pedaços baixos da própria fala). -90 desliga o portão. |
| `audio.aovivo.comp_ratio` | Ajuste ao vivo: compressão (taxa) | `2.0` | 1.0 a 20.0 | pro | both |  | Nivela a diferença entre as partes baixas e altas da fala ao vivo: quem fala variando muito de volume soa mais uniforme. 1 = sem compressão; o padrão 2 é leve, para nivelar sem esmagar a naturalidade. |
| `audio.aovivo.comp_thresh_db` | Ajuste ao vivo: compressão (limiar, dB) | `-18.0` | -60.0 a 0.0 | pro | both |  | A partir de que volume a compressão começa a atuar. Perto de zero, ela pega só os picos mais altos da fala; bem negativo, ela comprime quase tudo (som mais constante e mais 'apertado'). |
| `audio.aovivo.makeup_db` | Ajuste ao vivo: ganho de compensação (dB) | `0.0` | -12.0 a 12.0 | pro | both |  | Volume extra somado no final da cadeia, para devolver a força que o portão e a compressão tiraram (ou baixar o resultado se ficou alto demais). Padrão inicial ao ligar o ajuste no clipe; o valor de cada clipe fica salvo no próprio clipe. |

#### Agente & Chat (`agent_chat`)

| Chave | Nome no painel | Padrão | Faixa / opções | Nível | Escopo | Reprocessa | O que faz |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `agent.max_steps` | Agente: máx. de passos | `8` | 1 a 25 | pro | both |  | Quantas ações em sequência o agente pode executar por comando. Mais passos = tarefas mais complexas e mais custo. |
| `agent.temperature` | Agente: criatividade (temperature) | `0.3` | 0.0 a 2.0 | pro | both |  | Criatividade do agente de edição. Valores baixos deixam as ações mais previsíveis. |
| `agent.timeout` | Agente: timeout por passo (s) | `40` | 10 a 300 | pro | both |  | Tempo máximo de espera por cada passo do agente. |
| `agent.history_window` | Agente: janela de histórico | `6` | 0 a 30 | pro | both |  | Quantas mensagens anteriores do chat o agente relembra a cada comando. |
| `agent.jev_audit` | Agente: segunda opinião do Jev nos cortes | desligado |  | pro | both |  | Antes de mostrar uma proposta que remove ou substitui trechos, pergunta ao Jev (TypeSafe) se sai fala importante. Só pode subir o alerta, nunca baixar. Gasta crédito do TypeSafe. |
| `chat.temperature` | Chat: criatividade (temperature) | `0.5` | 0.0 a 2.0 | pro | both |  | Criatividade das respostas do assistente de chat (RAG). |
| `chat.timeout` | Chat: timeout (s) | `30` | 5 a 300 | pro | both |  | Tempo máximo de espera por resposta do chat. |
| `chat.history_window` | Chat: janela de histórico | `8` | 0 a 30 | pro | both |  | Quantas mensagens anteriores o chat relembra em cada resposta. |
| `chat.search_limit` | Chat: resultados de busca no contexto | `15` | 3 a 50 | pro | both |  | Quantos trechos do acervo são buscados para embasar cada resposta do chat. |
| `chat.categorize_temperature` | Categorização de busca: temperature | `0.3` | 0.0 a 2.0 | pro | both |  | Criatividade da IA ao agrupar resultados de busca em categorias. |
| `chat.categorize_timeout` | Categorização de busca: timeout (s) | `20` | 5 a 120 | pro | both |  | Tempo máximo de espera pela categorização dos resultados de busca. |

#### Temas & Busca (`themes_search`)

| Chave | Nome no painel | Padrão | Faixa / opções | Nível | Escopo | Reprocessa | O que faz |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `clip.enabled` | Busca visual local (CLIP) | ligado |  | simple | both | sim | Indexa keyframes e fotos com um modelo visual local: busca por conceito de imagem ('contraluz na janela') sem custo de API. Usa ~1GB de RAM quando ativo. |
| `burst.enabled` | Agrupar rajadas de fotos | ligado |  | simple | both | sim | Fotos quase idênticas tiradas em sequência viram um grupo: a IA analisa só uma e as demais herdam a descrição. Uma rajada de 20 fotos custa 1 chamada em vez de 20. Todas continuam visíveis na biblioteca. |
| `burst.similarity_threshold` | Rajadas: similaridade mínima | `0.91` | 0.8 a 0.999 | pro | both | sim | Quão parecidas duas fotos precisam ser para entrarem na mesma rajada. Menor = agrupa mais (e arrisca juntar fotos diferentes); maior = só quadros praticamente idênticos. |
| `burst.time_window_s` | Rajadas: janela de tempo (s) | `30` | 0 a 600 | pro | both | sim | Intervalo máximo entre duas fotos da mesma pasta para que possam formar uma rajada. 0 = ignora o tempo e agrupa só por semelhança visual. Foto sem data é agrupada pelo número do arquivo e por uma semelhança de no mínimo 0,91 (0,95 se o nome não tiver numeração). |
| `burst.max_group_size` | Rajadas: tamanho máximo do grupo | `10` | 2 a 200 | pro | both | sim | Teto de fotos por rajada. Atingido o limite, a próxima foto abre um grupo novo (e é analisada): com 10, uma sequência longa recebe uma análise a mais a cada 10 fotos. |
| `docs.version_similarity_threshold` | Documentos: limiar de nova versão | `0.9` | 0.5 a 0.99 | pro | both |  | Quão parecido um documento novo precisa ser de um já cadastrado para o upload perguntar se é uma nova versão (em vez de cadastrar duplicado). Maior = só avisa quando é quase idêntico. |
| `script.anchor_strategy` | Roteiro: como identificar o começo de cada cena | `auto` | `auto`, `fdx`, `fountain`, `sluglines`, `cena_numerada`, `markdown`, `prose` | pro | both | sim | Deixe em 'auto' para o programa descobrir sozinho o formato do roteiro. Só mude se a detecção automática errar num roteiro de formatação incomum: 'sluglines' = cabeçalhos INT./EXT., 'cena_numerada' = CENA 1/CENA 2, 'fdx' = arquivo do Final Draft, 'prose' = documento sem cenas (tratamento, escaleta). |
| `script.min_coverage` | Roteiro: cobertura mínima do texto | `0.6` | 0.1 a 1.0 | pro | both | sim | Que fração do roteiro precisa ficar dentro de alguma cena para a detecção ser aceita. Serve de alarme: se o programa só reconheceu cabeçalhos numa parte do arquivo, é sinal de que o formato não foi entendido. |
| `script.max_median_chars` | Roteiro: tamanho máximo típico de uma cena | `4000` | 800 a 20000 | pro | both | sim | Se as 'cenas' detectadas forem grandes demais, é porque o programa não reconheceu o padrão de cabeçalho e juntou várias cenas num bloco só. No roteiro deste projeto a cena mediana tem ~610 caracteres. |
| `script.max_scene_ratio` | Roteiro: desigualdade máxima entre cenas | `25.0` | 3.0 a 100.0 | pro | both | sim | Rede secundária: pega o caso de um trecho inteiro do roteiro cujos cabeçalhos não foram reconhecidos, o que produz uma cena gigante no meio de cenas normais. |
| `script.llm_format_detection` | Roteiro: pedir ajuda à IA em formato desconhecido | ligado |  | pro | both |  | Quando nenhum padrão conhecido funciona, envia um trecho do documento para a IA identificar como aquele roteiro marca as cenas. Custa uma chamada barata, uma única vez por documento. |
| `script_extract.chunk_chars` | Roteiro: tamanho do trecho enviado à IA | `24000` | 8000 a 60000 | pro | both |  | Quantos caracteres do roteiro entram em cada chamada de extração. Menor = mais chamadas (mais lento, mais caro) mas com menos risco de a resposta da IA ser cortada. No roteiro deste projeto (~130k chars), o padrão gera 6 trechos. |
| `script_extract.max_tokens` | Roteiro: teto de tokens de saída por trecho | `4000` | 1000 a 8000 | pro | both |  | Teto de tamanho da resposta da IA por trecho extraído. Se a extração falhar por corte, o sistema tenta dividir o trecho em dois automaticamente antes de desistir. |
| `script_extract.temperature` | Roteiro: criatividade da extração | `0.1` | 0.0 a 1.0 | pro | both |  | Mantenha baixo: extração estruturada deve ser fiel ao texto, não criativa. |
| `script_extract.timeout` | Roteiro: tempo limite por chamada (s) | `120` | 30 a 300 | pro | both |  | Quanto tempo esperar a resposta da IA antes de considerar falha e tentar de novo. |
| `script_extract.max_retries` | Roteiro: tentativas por trecho | `2` | 1 a 5 | pro | both |  | Quantas vezes tentar o modelo principal antes de cair no modelo de reserva. |
| `search.image_weight` | Busca: peso dos resultados visuais | `0.5` | 0.0 a 2.0 | pro | both |  | Quanto os matches visuais (CLIP) pesam na fusão com os resultados de texto. 0 = ignora busca visual. |
| `search.mmr_lambda` | Busca: relevância × diversidade (MMR) | `0.7` | 0.0 a 1.0 | pro | both |  | Equilíbrio dos resultados de busca: 1.0 = só relevância (resultados podem se repetir), 0.0 = máxima variedade. O padrão 0.7 evita listas de resultados quase idênticos. |
| `themes.match_threshold` | Temas: similaridade p/ atribuição | `0.6` | 0.3 a 0.95 | pro | both |  | Semelhança mínima para um trecho novo entrar num tema já existente. Maior = temas mais rígidos. |
| `themes.cluster_distance` | Temas: distância máx. de agrupamento | `0.45` | 0.1 a 0.9 | pro | both |  | Distância máxima entre trechos para caírem no mesmo grupo. Menor = mais temas, menores. |
| `themes.cluster_distance_interview` | Temas: distância máx. entre falas de entrevista | `0.5` | 0.1 a 0.9 | pro | both |  | Distância máxima entre falas de entrevista para caírem no mesmo grupo. Acima de 0,60 os assuntos se misturam. |
| `themes.min_item_chars` | Temas: mín. de caracteres por trecho | `40` | 0 a 500 | pro | both |  | Trechos mais curtos que isso são ignorados como ruído. |
| `themes.max_clusters` | Temas: vagas para grupos de imagem | `40` | 5 a 200 | pro | both |  | Quantos grupos de quadros e fotos viram tema a cada recálculo (ficam os maiores). |
| `themes.max_clusters_interview` | Temas: vagas para grupos de entrevista | `20` | 0 a 200 | pro | both |  | Quantos grupos de falas de entrevista viram tema a cada recálculo (ficam os maiores). 0 = entrevistas não criam temas. |
| `themes.max_clusters_broll_speech` | Temas: vagas para grupos de fala de B-roll | `10` | 0 a 200 | pro | both |  | Quantos grupos da conversa gravada nos B-rolls viram tema a cada recálculo (ficam os maiores). 0 = essa fala não cria temas. |
| `themes.naming_batch_size` | Temas: grupos por chamada de nomeação | `18` | 4 a 60 | pro | both |  | Quantos grupos são nomeados pela IA por chamada. Maior = menos chamadas e mais custo por chamada. |
| `themes.title_merge_threshold` | Temas: fusão por título | `0.82` | 0.5 a 0.99 | pro | both |  | Semelhança mínima entre títulos para dois temas serem fundidos. |
| `themes.centroid_merge_threshold` | Temas: fusão por conteúdo | `0.86` | 0.5 a 0.99 | pro | both |  | Semelhança mínima entre conteúdos para dois temas serem fundidos. |
| `themes.naming_temperature` | Temas: criatividade da nomeação | `0.3` | 0.0 a 2.0 | pro | both |  | Criatividade da IA ao dar títulos e descrições aos temas. |
| `themes.naming_timeout` | Temas: timeout da nomeação (s) | `90` | 10 a 300 | pro | both |  | Tempo máximo de espera por lote de nomeação de temas. |
| `enrichment.temperature` | Enriquecimento: temperature | `0.1` | 0.0 a 2.0 | pro | both |  | Criatividade da IA ao reescrever descrições com nomes reais. Baixo = mais fiel ao original. |
| `enrichment.max_tokens` | Enriquecimento: teto de tokens da resposta | `2000` | 100 a 4000 | pro | both |  | Limite de tamanho da descrição reescrita. É só uma frase reescrita, cabe em poucas centenas de tokens. |
| `enrichment.max_retries` | Enriquecimento: tentativas antes da reserva | `2` | 1 a 5 | pro | both |  | Quantas vezes tenta o modelo de texto principal antes de cair para o modelo de reserva. |
| `enrichment.timeout` | Enriquecimento: timeout (s) | `25` | 5 a 120 | pro | both |  | Tempo máximo de espera por reescrita de descrição. |

#### Rostos (`faces`)

| Chave | Nome no painel | Padrão | Faixa / opções | Nível | Escopo | Reprocessa | O que faz |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `enrichment.auto_names` | Levar o nome às descrições sozinho | ligado |  | simple | both |  | Ao dar nome a um rosto ou grupo, a IA reescreve em segundo plano as descrições em que a pessoa aparece, e também título e resumo do vídeo. Desligado, só o nome antigo ou provisório é trocado (sem custo), e o resto espera o botão 'Sincronizar Nomes nas Descrições'. |
| `faces.detector_score` | Confiança mínima de detecção | `0.6` | 0.1 a 0.95 | pro | both | sim | Quão confiante o detector precisa estar para registrar um rosto. Menor = detecta mais rostos (e mais falsos positivos). Afeta apenas novas detecções. |
| `faces.nms_threshold` | Supressão de detecções sobrepostas (NMS) | `0.3` | 0.1 a 0.9 | pro | both | sim | Controle técnico de como detecções sobrepostas do mesmo rosto são fundidas. Afeta apenas novas detecções. |
| `faces.blur_threshold` | Limite de desfoque | `15.0` | 1.0 a 100.0 | pro | both | sim | Rostos mais borrados que este limite podem ser descartados em cenas com multidão. Afeta apenas novas detecções. |
| `faces.dbscan_eps` | Agrupamento: distância máxima (eps) | `0.38` | 0.1 a 0.9 | pro | both |  | Distância máxima entre rostos para caírem no mesmo grupo de pessoa. Menor = grupos mais rígidos. |
| `faces.dbscan_min_samples` | Agrupamento: mín. de rostos por grupo | `3` | 1 a 15 | pro | both |  | Quantos rostos parecidos são necessários para formar um grupo de pessoa. |

#### Hardware & GPU (`hardware`)

| Chave | Nome no painel | Padrão | Faixa / opções | Nível | Escopo | Reprocessa | O que faz |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `hardware.video_encoder` | Codificador de Vídeo (Proxies / Exportação) | `auto` | `auto`, `qsv`, `amf`, `nvenc`, `cpu` | simple | global |  | Define qual chip de aceleração gráfica processará a conversão de vídeos e criação de proxies. O modo 'Automático' (recomendado) identifica sua GPU automaticamente (Intel QuickSync, AMD AMF ou Nvidia NVENC). Se a sua GPU ficar sobrecarregada ou atingir o limite de conversões simultâneas, o sistema transfere o trabalho para a CPU (libx264) de forma transparente e sem travar. |
| `hardware.hwaccel_decode` | Decodificação de Vídeo por Hardware | `auto` | `auto`, `d3d11va`, `dxva2`, `cuda`, `off` | simple | global |  | Usa a placa de vídeo para descompactar e ler vídeos pesados (1080p, 4K, arquivos RAW) durante a extração de miniaturas e visualização de frames. Isso evita que o processador (CPU) trabalhe a 100% apenas para abrir o vídeo. |
| `hardware.opencv_opencl` | Aceleração OpenCL no OpenCV | ligado |  | pro | global |  | Permite que cálculos pesados de imagem (como filtros de nitidez, realce de contraste CLAHE, detecção de cortes de cena e redimensionamentos) rodem nos núcleos paralelos da sua placa de vídeo sem consumir a memória de vídeo dedicada (VRAM). |
| `hardware.ai_device` | Dispositivo para Modelos de IA (CLIP / Embeddings) | `auto` | `auto`, `cpu`, `directml`, `cuda` | pro | global |  | Controla onde os modelos de busca semântica e visão local (CLIP para busca por texto de fotos e MiniLM para falas) serão carregados. No modo 'Automático', os modelos rodam na CPU para economizar os 2.0 GB de VRAM da GPU para a renderização de vídeo, garantindo estabilidade máxima sem riscos de estouro de memória. |

#### Aparência (`appearance`)

| Chave | Nome no painel | Padrão | Faixa / opções | Nível | Escopo | Reprocessa | O que faz |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `ui.theme` | Tema da interface | `neutro` | `neutro`, `classico`, `custom` | simple | both |  | Neutro: fundos quase pretos, sem cor, para não competir com a imagem. Clássico: o visual violeta original. Personalizado: você ajusta o brilho, o contraste entre áreas, as linhas e o tom logo abaixo. |
| `ui.custom_base` | Personalizado: brilho do fundo | `3.0` | 0.0 a 12.0 | simple | both |  | Quão escuro é o fundo mais profundo da interface. 0 é preto puro; valores maiores clareiam tudo por igual. Só vale no tema Personalizado. |
| `ui.custom_step` | Personalizado: diferença entre áreas | `1.5` | 0.0 a 5.0 | simple | both |  | Quanto um painel, um cabeçalho ou um botão se destacam do fundo. Pouco deixa tudo chapado; muito deixa as divisões bem marcadas. |
| `ui.custom_lines` | Personalizado: intensidade das linhas | `0.06` | 0.0 a 0.25 | simple | both |  | Quão visíveis ficam as linhas que separam painéis e contornam campos. 0 some com elas. |
| `ui.custom_hue` | Personalizado: tom | `0` | 0 a 360 | simple | both |  | A cor que tinge os fundos, em graus do círculo de cores (0 vermelho, 120 verde, 240 azul). Só aparece se a saturação for maior que zero. |
| `ui.custom_saturation` | Personalizado: saturação do tom | `0` | 0 a 40 | simple | both |  | Quanto de cor entra nos fundos. 0 é cinza puro, sem cor nenhuma. |
| `ui.font_family` | Fonte da interface | `padrao` | `padrao`, `inter`, `plex_condensed`, `roboto_flex`, `barlow_semi_condensed` | simple | both |  | Padrão: Inter no texto e Outfit nos títulos. As outras usam uma fonte só em tudo; as condensadas (IBM Plex Condensed, Barlow Semi Condensed) cabem mais em painéis estreitos. Não muda os títulos do vídeo. |
| `ui.font_weight` | Peso do texto | `400` | 300 a 500 | simple | both |  | Espessura do texto comum. Menos que 400 deixa a letra mais fina e leve; negritos e títulos continuam destacados. |
| `ui.font_scale` | Tamanho do texto | `1.0` | 0.9 a 1.2 | simple | both |  | Aumenta ou diminui todo o texto da interface de uma vez. 1 é o tamanho original. |
| `ui.accent` | Cor de interação | `padrao` | `padrao`, `ciano`, `azul`, `verde_agua`, `lima`, `laranja`, `gelo` | simple | both |  | A cor do que está ativo agora: aba aberta, agulha da timeline, clipe selecionado e campo em foco. Padrão mantém as cores de sempre. Violeta, verde e rosa ficam de fora porque já querem dizer outra coisa (seleção na biblioteca, ok, erro). |
| `ui.track_mode` | Cor das trilhas | `coloridas` | `coloridas`, `dessaturadas`, `mono` | simple | both |  | Coloridas: cada tipo de trilha com sua cor, como sempre. Dessaturadas: as mesmas cores, apagadas, para a imagem e a seleção saltarem. Mono: tudo em cinza, diferenciado pelo tom. |
| `ui.text_contrast` | Contraste do texto secundário | `padrao` | `padrao`, `medio`, `alto` | simple | both |  | O cinza de horários, legendas e rótulos. Padrão é o de sempre; Médio e Alto clareiam o cinza para ler melhor em texto pequeno. |
| `ui.tabs_mode` | Abas dos painéis | `linha` | `linha`, `pe` | simple | both |  | Em linha: as abas ficam no topo do painel aberto, como sempre. Em pé: o painel aberto usa a mesma barra de ícones do estado recolhido, ao lado; recolher só esconde o conteúdo e os ícones não mudam de lugar. |

#### Cor (`color`)

| Chave | Nome no painel | Padrão | Faixa / opções | Nível | Escopo | Reprocessa | O que faz |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `color.raw_auto_bright` | Clarear fotos RAW automaticamente | desligado |  | simple | global | sim | Desligado (recomendado), cada foto RAW (.CR2) aparece com a exposição real em que foi tirada, e duas fotos da mesma cena ficam iguais. Ligado, o programa clareia cada foto por conta própria, de um jeito diferente em cada uma (era o comportamento antigo). Vale para fotos importadas ou refeitas depois da mudança; as que já existem só mudam quando a pré-visualização é refeita. |

<!-- GERADO:CONFIG:FIM -->
