# Pesquisa inicial: motores de decisão "Sistema 1" (18/12/2026)

> **Pesquisa curta e não exaustiva.** Foram 6 buscas na web em modo padrão, só com trechos de resultados, sem abrir as páginas. Tudo marcado "não confirmado" precisa ser checado na pesquisa ampla (Fase 0 do 6A, no [Grande Plano](../planos/GRANDE_PLANO_UNIFICADO_2026-11.md)). Não houve teste de nenhum modelo.

**Contrato atual** (`src/services/system1_service.py`): um estado em texto (nome, pasta, duração, fala, descrição da visão) e uma pergunta `choice` com as categorias da triagem. A resposta traz categoria, confiança, probabilidades, escalação e versão. Hoje há dois motores, em calibração no modo sombra: Laya (local) e Jev (TypeSafe, nuvem).

## 1. Candidatos

| Candidato | Quem | Local ou nuvem | Licença | Roda em CPU? | Português? | Custo | Fonte |
|---|---|---|---|---|---|---|---|
| Laya multilingual (em uso) | Convai Innovations | Local | Apache-2.0 | Sim; 193 a 464 ms em CPU, segundo um espelho (não verificado) | Sim (base mmBERT, 322M, mais de 100 idiomas) | Zero | [HF](https://huggingface.co/convaiinnovations/laya) |
| Laya typed-decisions (outro checkpoint do mesmo repositório) | Convai Innovations | Local | Apache-2.0 no repositório; não confirmada por checkpoint | Provavelmente | Não confirmado | Zero | [HF](https://huggingface.co/convaiinnovations/laya) |
| Jev (em uso) | TypeSafe | Nuvem; com Ollama e modelo local, segundo a doc do Spring AI | Não confirmada | Só via Ollama (não confirmado) | Não confirmado | Não confirmado | [Spring AI](https://docs.spring.io/spring-ai/reference/2.1/api/decision/systemone-decision.html) |
| Gemma 3 270M ajustado | Google | Local | Licença Gemma (termos não verificados) | Sim; feito para ajuste fino de classificação e roteamento | Multilíngue (não confirmado) | Zero | [Google](https://developers.googleblog.com/en/introducing-gemma-3-270m/) |
| EmbeddingGemma com classificador leve | Google | Local | Licença Gemma | Sim; menos de 200 MB de RAM quantizado | Multilíngue | Zero | [Google](https://ai.google.dev/gemma/docs/embeddinggemma) |
| Gemini 3.1 Flash-Lite | Google | Nuvem | Proprietária | Não se aplica | Sim | US$ 0,25 de entrada e 1,50 de saída por milhão de tokens | [Preços](https://ai.google.dev/pricing) |
| GLiClass (base ModernBERT, 151M e 399M) | Knowledgator | Local | Não confirmada | Sim; uma passada, sem GPU | Não confirmado; anunciada uma linha multilíngue sem data | Zero | [HF](https://huggingface.co/knowledgator/gliclass-modern-large-v3.0) |
| mmBERT (encoder para ajustar) | Pesquisa aberta | Local | Não confirmada | Sim | Sim (mais de 1.800 idiomas) | Zero | [arXiv](https://arxiv.org/html/2509.06888v1) |
| LFM2 / LFM2-Extract 350M | Liquid AI | Local | Não confirmada | Sim; otimizado para CPU, segundo o fabricante | Não confirmado | Zero | [Liquid](https://www.liquid.ai/lfm) |
| Granite 4.0 Nano (H-1B) | IBM | Local | Apache-2.0 | Sim | Não confirmado | Zero | [VentureBeat](https://venturebeat.com/ai/ibms-open-source-granite-4-0-nano-ai-models-are-small-enough-to-run-locally) |
| Qwen3-0.6B | Alibaba | Local | Não verificada | Sim | Provavelmente | Zero | [Prem AI](https://blog.premai.io/best-lightweight-language-models-worth-running) |

Não foram achados preços do Claude Haiku 5.5 nem dos modelos pequenos da OpenAI.

## 2. Como entrariam no Talho

- **No lugar da Laya (local, CPU):** Gemma 3 270M ou mmBERT, ajustados com o gabarito humano da triagem. É a rota mais coerente: os cards da própria Laya dizem que ela é base para ajuste fino e que, sem ajuste, pode acertar menos do que chutar sempre a categoria mais comum. O GLiClass serviria sem ajuste (zero-shot).
- **No lugar do Jev (nuvem):** Gemini 3.1 Flash-Lite com saída estruturada. Troca uma API pequena por um serviço estável. Exige um adaptador que devolva as probabilidades no mesmo formato.
- **Terceiro voto ou verificador:** EmbeddingGemma com vizinhos mais próximos (kNN) sobre os exemplos já corrigidos à mão (`triage_feedback`). É barato, explicável e não depende de prompt. LFM2-Extract e Granite Nano serviriam para conferir se a resposta é um JSON válido.
- **Atenção:** o Jev é descrito como só de texto. Isso combina com o Talho, que já manda a descrição da visão como texto.

## 3. Os três para testar primeiro

1. **Gemma 3 270M ajustado (ou mmBERT):** substituto direto da Laya na CPU, treinado com o gabarito do próprio acervo.
2. **EmbeddingGemma com kNN no gabarito:** quase sem custo para montar; entra como terceiro voto e serve de piso de comparação para qualquer motor. Combina com a bancada do bloco 5I, que já testa o EmbeddingGemma 2.
3. **Gemini 3.1 Flash-Lite:** o concorrente mais barato e estável do Jev na nuvem, e um teto de qualidade.

Logo atrás: GLiClass, para zero-shot sem treino.

## 4. Perguntas para a pesquisa ampla

- **Bancada:** quantos itens tem o gabarito humano da triagem? Medir acerto, macro-F1 por categoria, calibração da confiança e taxa de recusa de todos os motores sobre o mesmo conjunto (`talho-bench`).
- **Latência e RAM** na máquina atual (CPU) e na A4000, com modelo frio e quente. Um espelho da Laya relata 7,4 s para recarregar ao trocar de idioma.
- **Português:** nenhum candidato tem número confirmado em português. Medir no acervo real.
- **Custo por ~500 vídeos,** nuvem contra local, contando a fala (até 1.200 caracteres) e a descrição da visão.
- **Licenças:** confirmar Gemma, GLiClass, LFM2, mmBERT e Qwen3 antes de depender de qualquer um, porque a produtora vai licenciar o CapIAu.
- **Jev:** confirmar licença, versão local via Ollama e o que muda entre versões. Artigos citados nos resultados, não lidos: [viés de seleção](https://arxiv.org/pdf/2610.35826) e [avaliação independente](https://arxiv.org/pdf/2609.37647).
- **Não coberto nesta rodada:** OpenAI, Anthropic, Mistral, Microsoft, NVIDIA, concorrentes diretos da TypeSafe e rerankers.
