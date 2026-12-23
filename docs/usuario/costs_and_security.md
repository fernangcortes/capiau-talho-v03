# 💰 Custos & Segurança: Melhores Práticas para APIs e Chaves

O **CapIAu-Talho** foi arquitetado sob um **Modelo Híbrido Otimizado** com o objetivo de reduzir drasticamente os custos operacionais de IA na nuvem e garantir a proteção absoluta de suas credenciais.

> **Aviso (out/2026):** preços, cotas e nomes de modelos mudam com frequência. Confira sempre no OpenRouter (https://openrouter.ai) e nos sites da AssemblyAI e da Auphonic antes de decidir. Os valores de custo deste documento são estimativas do autor.

Abaixo estão as diretrizes fundamentais de segurança e economia recomendadas para o uso do sistema em produção:

---

## 1. Diretrizes de Segurança (Proteção de Credenciais)

### 🔑 Isolamento Absoluto de Chaves de API
- Suas chaves (`OPENROUTER_API_KEY` e `ASSEMBLYAI_API_KEY`) devem ficar, de preferência, no arquivo local `.env` (modelo em [`.env.example`](../../.env.example)).
- **NUNCA comite o arquivo .env para repositórios públicos ou privados do GitHub.** O arquivo está listado no seu [`.gitignore`](../../.gitignore) para prevenção automática de vazamento, mas certifique-se de não forçar a adição do arquivo por engano.
- Se for necessário hospedar ou compartilhar o código, forneça apenas o arquivo `.env.example` com placeholders vazios.

### 🛡️ Controle e Escopo das Chaves
- **Limitação de IP e Referrer (OpenRouter):** No painel da sua conta OpenRouter, você pode configurar chaves restritas para domínios específicos (ex: `localhost:8000`) se desejar aumentar o nível de controle.
- **Rotação de Credenciais:** É uma boa prática rotacionar suas chaves de API a cada 6 meses ou imediatamente caso suspeite de vazamento de logs.
- **A Chave do Auphonic Tem Casa Própria (*secret*):** A chave da nuvem de áudio não vive no `.env`: ela pode ser cadastrada em **Configurações > Modelos & Chaves** (chave `api.auphonic_key`, tipo *secret*) ou na variável `AUPHONIC_API_KEY` do `.env`; o valor do painel tem prioridade. Sendo *secret*, aparece sempre mascarada no painel e o valor real nunca volta ao cliente.

### 🔒 Rede e Acesso Local (desde 17/11/2026)
- **Só a sua máquina.** O servidor aceita apenas a origem local (`http://127.0.0.1:<porta>` e `http://localhost:<porta>`) e o `docker-compose.yml` publica a porta como `127.0.0.1:8000:8000`. Não troque o bind para `0.0.0.0` nem exponha a porta na rede.
- **Token local.** As rotas mais sensíveis (importar pastas do disco, relink, configurações e chaves, download de modelos, backup, chat e MCP) exigem `Authorization: Bearer <token>`. O token é gerado a cada execução e gravado em `data/.local_token` (ou fixado em `CAPIAU_LOCAL_TOKEN`); a interface o obtém sozinha. Para clientes MCP externos, veja a wiki [Agente IA, MCP e WebMCP](https://github.com/fernangcortes/capiau-talho-v03/wiki/22.-Agente-IA-MCP-e-WebMCP).
- **Sem contas.** Não há login nem usuários: qualquer programa rodando na sua máquina consegue usar a interface. O Talho é para uso individual em máquina confiável.
- **Uploads limitados.** Tamanhos máximos de upload e de ZIP importado, e proteção contra caminhos com `..` e zip-bomb, ajustáveis pelas variáveis `CAPIAU_MAX_*` do [`.env.example`](../../.env.example).

---

## 2. Estratégias de Economia e Custo-Benefício

O CapIAu-Talho foi desenhado para processar 20 horas de vídeo por **menos de R$ 30,00** (estimativa do autor). Para manter o consumo no limite de economia máxima, siga as regras abaixo:

### 🎙️ Transcrição Otimizada (AssemblyAI)
- **Transcrição pronta não é paga de novo:** o lote pula todo clipe que já tem fala gravada, mesmo que a imagem tenha sido analisada depois. Para refazer de propósito, transcreva o clipe sozinho ou use `--force` no terminal.
- **Extração Monofônica Local:** O sistema extrai e converte o áudio dos vídeos para arquivos MP3 Mono de 16kHz locais antes de enviá-los à API. Isso diminui o arquivo de áudio enviado em mais de 99% em relação ao vídeo original em 4K, economizando sua banda de internet e reduzindo o tempo de transmissão para poucos segundos.
- **Ignorar B-Rolls sem fala:** A rota de transcrição em lote (`/api/project/{id}/transcribe-all`) inclui clipes de **B-Roll** e de tipo desconhecido, mas antes de chamar a API a transcrição verifica localmente, por VAD, se há voz; sem fala, o clipe é marcado como **sem fala**, nada é enviado à API e ele não volta para a fila. Se o arquivo não puder ser lido, a tentativa fica como falha, e não como "sem fala". Para fazer só essa checagem, sem transcrever nada: `python -m src.worker_transcricao --project N --so-detectar`. Certifique-se de marcar o metadado do vídeo como B-roll caso ele não possua falas.

### 👁️ Análise Visual Econômica (Gemini via Google ou OpenRouter)
- **Crédito próprio no Google:** com a chave do Google AI Studio cadastrada, os modelos Gemini usam o seu crédito do Google, e a OpenRouter fica de reserva. No plano gratuito do Google, o conteúdo enviado pode ser usado para melhorar os produtos dele; no plano pago, não. Para material sigiloso, confirme no AI Studio que o projeto da chave é pago.
- **Fotos em lote pela metade do preço:** o botão **Fotos em lote** envia as fotos pela API de lotes do Google, com resposta em até 24 h e custo estimado antes do envio.
- **Refazer só o que saiu errado:** se a IA repetiu um engano, o botão **Refazer em lote** (aba **Visão**) reenvia apenas os quadros que citam o termo, em vez de reanalisar os vídeos inteiros. A mesma faixa refaz os resumos em lote. O custo estimado aparece antes do envio.
- **Segmentação Real em vez de Relógio Fixo:** O CapIAu-Talho não extrai mais 1 frame a cada 10s de forma cega. O vídeo é primeiro segmentado localmente (PySceneDetect + deriva de conteúdo, sem custo de API) em shots e beats, e apenas **1 keyframe representativo por segmento** é enviado para o modelo de visão — respeitando um teto de `vision.frame_interval` (default 10s) apenas como limite máximo de cobertura.
- **Modelo Multimodal Correto:** O `.env` suporta o modelo `google/gemini-3.1-flash-lite` ou `google/gemini-3.5-flash-lite` que oferecem um custo-benefício insuperável para análise e tags de imagens. Evite usar modelos caros como o GPT-4o ou Claude 3.5 Sonnet para análises em massa de milhares de frames, reservando-os apenas para prompts pontuais de refino editorial no Chat.

### ✍️ Processamento de Texto Ultravantajoso (DeepSeek via OpenRouter)
- **Modelo para Textos e RAG:** O CapIAu-Talho vem pré-configurado com o modelo `deepseek/deepseek-v4.1-flash` (DeepSeek V4.1 Flash, padrão em `src/config.py`) para tarefas de chat e agrupamento de temas. Pelo preço atual do OpenRouter, é um dos modelos de texto mais baratos disponíveis (estimativa do autor).
- **Cache Inteligente do Qdrant / ChromaDB Local:** Como a busca semântica é computada 100% na CPU local usando vetores pré-salvos, você pode realizar milhares de buscas por segundo sem gerar qualquer chamada de API paga para a nuvem. O OpenRouter é consultado apenas quando você digita perguntas específicas diretamente no chat do assistente.
- **Busca Visual e "Encontrar Similares" são gratuitos:** Os embeddings CLIP (imagem e texto multilíngue) rodam localmente na CPU via Sentence-Transformers, sem nenhuma chamada de API. Use a busca visual e o botão "Encontrar Similares" à vontade — o único custo é o processamento local de indexação.

### ☁️ Tratamento de Áudio na Nuvem com Cota Fixa (Auphonic)
- **O limite é conhecido: 2 h/mês gratuitas e recorrentes (estimativa do autor; confira a cota atual no site da Auphonic):** O plano free do Auphonic renova todo mês e a cota restante fica visível no painel de tratamento (rota `/api/audio/nuvem/cota`).
- **A economia nº 1: não se manda entrevista bruta para a nuvem:** Manda-se apenas o trecho selecionado. Com ~20% de aproveitamento típico (estimativa do autor), 3,5 h de bruto viram ~45 min de material usado — o que cabe num mês inteiro de cota.
- **Guardas contra gasto acidental:** Sem chave configurada ou sem cota suficiente para o trecho, a rota recusa **antes de tocar na rede**. A leitura de cota é local, num JSON em `data/audio_cloud/` (nenhuma requisição acontece na guarda). A prévia de 15 s na nuvem é recusada de propósito: gastaria cota para responder o que o motor local responde de graça.

### 🔊 O Custo de CPU e Disco do Tratamento Local
- **CPU:** O denoise por IA local (DPDFNet) roda na CPU com RTF de cerca de 0,7 a 0,8 (medição do autor; o padrão em `audio.denoise.rtf_medido` é 0,71) — uma entrevista de 22 min leva ~15 min de máquina, contra ~43 s da cadeia clássica de ffmpeg. Use o botão "Prever 15 s" para decidir antes de comprometer o clipe inteiro.
- **Disco:** Cada WAV tratado (48 kHz, 24 bits) ocupa ~360 MB por entrevista de 22 min (estimativa do autor) em `data/audio_tratado/`. O cache por hash da cadeia evita reprocessar, mas não devolve espaço: se o disco apertar, apague os WAVs das cadeias que abandonou — o original nunca é tocado e o mesmo pedido recria o arquivo sob demanda.

### 📊 Limite de Custos e Alertas
- Recomendamos configurar **Hard Limits** (limites máximos mensais) e alertas de e-mail diretamente nas plataformas:
  - **OpenRouter:** Defina um limite de gastos mensais na aba *Settings > Limits* (ex: limitar a $5.00 USD).
  - **AssemblyAI:** Monitore o consumo através do dashboard de faturamento gratuito.
