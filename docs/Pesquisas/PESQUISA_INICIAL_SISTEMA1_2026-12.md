# Pesquisa inicial: motores de decisão "Sistema 1" no estilo do Jev (18/12/2026)

> **Recorte definido pelo usuário:** só motores de decisão tipada no estilo do Jev, lançados de meados de 2026 até hoje. Ficam de fora modelos de 2025 e modelos pequenos de uso geral.
>
> **Pesquisa curta, sem nenhum teste.** Fontes lidas: o catálogo [systemonemodels.org](https://systemonemodels.org/models/) (36 modelos, com data e preço), o anúncio da OpenRouter de 15/12/2026 e a página do GLiNER2.5-multi-Decide. O catálogo é de terceiros; **licença, data e preço precisam ser conferidos na fonte de cada fabricante.** Nenhuma fonte publica número em português para nenhum modelo. Os PDFs dos artigos não abriram como texto. A pesquisa ampla é a Fase 0 do 6A no [Grande Plano](../planos/GRANDE_PLANO_UNIFICADO_2026-11.md).

**Contrato atual** (`src/services/system1_service.py`): um estado em texto (nome, pasta, duração, fala, descrição da visão) e uma pergunta `choice` com as categorias da triagem. A resposta traz categoria, confiança, probabilidades, escalação e versão. Hoje há dois motores em modo sombra: Laya (local) e Jev (TypeSafe, nuvem).

## 1. Candidatos (datas de 2026)

| Modelo | Quem | Data | Local ou nuvem | Licença | CPU | Preço de entrada | Português |
|---|---|---|---|---|---|---|---|
| Gemini Decision 1 (Decisions API do Gemini) | Google | 11/11 | Nuvem | Não publicada | Não | US$ 0,10/Mtok | Não confirmado |
| OpenAI Decisions API | OpenAI | 22/10 (beta pública desde 06/10) | Nuvem | Não publicada | Não | US$ 0,10/Mtok | Não confirmado |
| Microsoft-Decision-1 | Microsoft (Foundry) | Sem data | Nuvem | Fechada | Não | US$ 0,042/Mtok | Não confirmado |
| GLiNER2.5-Decide (340M) e GLiNER2.5-multi-Decide (287M, mDeBERTa) | Fastino | 24/09 (família aberta em 05/11) | Local ou nuvem | Apache-2.0 | Sim; mediana de 167 ms num Xeon de 48 vCPU | US$ 0,04/Mtok hospedado | Só a multi é multilíngue; no teste em inglês faz 56,7% contra 60,2% da outra |
| Laya (em uso) | Convai | Sem data no catálogo | Local | Apache-2.0 | Sim | Zero | Há checkpoint multilíngue |
| Jev 1.14 (em uso) | TypeSafe | Lançado em 15/09; versão 1.14 em 14/10 | Nuvem | Fechada | Não | US$ 0,042/Mtok | Não confirmado |
| Liquid d1, d1-ultra e D1.2 | Liquid AI | 29/09; 15/10; D1.2 na OpenRouter em 15/12 | Nuvem; alguns com pesos abertos | LFM Open License v1.0 nos abertos | Só nos abertos | US$ 0,02 a 0,042/Mtok | Não confirmado |
| pplx-decider (4B e 27B), Decider v1.3 e Flash v1.3 | Perplexity | 12/11 (v1.3 em dezembro) | Nuvem e pesos no Hugging Face | Apache-2.0 | 4B plausível, não confirmado | US$ 0,01 a 0,02/Mtok; gratuito na OpenRouter | Não confirmado |
| Clef e Clef-omni | Cloudflare | 01/10 e 09/10 | Workers AI, pesos abertos | Apache-2.0 | Não confirmado | US$ 0,24 e 0,15/Mtok | Não confirmado |
| Cicero | Butler Compute | 05/11 | Nuvem e pesos | Apache-2.0 | Não confirmado | US$ 0,01/Mtok | Não confirmado |
| Strands-Decider 2B | Strands Labs | Sem data | Local | Apache-2.0 | Sim | Zero | Não confirmado |
| Kev (0,8B a 9B) | Jared Palmer | Sem data | Local ou OpenRouter | Apache-2.0 | Sim (Mac) | US$ 0,042/Mtok (Kev-4B) | Não confirmado |
| LingDT Decision Fast 1.0 | Ant Digital | Dezembro | Nuvem (OpenRouter) | Não publicada | Não | Gratuito | Não confirmado |

Do catálogo, mas sem página aberta: Mercury Decide (Inception), Celeris Decision, Solar Decide (Upstage), Tev1 (Together), Span-02 (Respan), SubQ Snap, Decider 1 (meraGPT) e Torchcast 27B (CC BY-NC, não comercial). Não apareceu nada nesse formato da Anthropic, Mistral, Meta, NVIDIA, Alibaba nem DeepSeek, mas isso não foi verificado empresa por empresa.

## 2. Integrações

- **OpenRouter:** em 15/12/2026 a rota `/api/alpha/decisions` deu lugar a `POST /api/v1/decisions`. O corpo antigo funciona só trocando a URL. O formato novo tem 16 tipos de pergunta e um mapa único `questions`. Lista de modelos: `GET /api/v1/models?output_modalities=decisions`. Não há campo próprio de escalação: vira uma pergunta nossa ou um corte na confiança.
- **Spring AI:** documenta o protocolo `/v1/systemone` (página não aberta).
- **Hugging Face:** teria adicionado `/v1/systemone` ao `transformers serve` (só visto em resultado de busca).

## 3. Como entram no Talho

- **Migrar a rota do Jev pela OpenRouter:** `system1_service.py` (`JEV_OPENROUTER_ENDPOINT`) ainda aponta para a rota alpha; trocar para `/api/v1/decisions`, com o mesmo corpo.
- **No lugar do Jev, ou como verificador na nuvem:** Gemini Decision 1, OpenAI Decisions API, Perplexity Decider e Liquid D1.2 pela OpenRouter. Aceitam o mesmo estado e a mesma pergunta `choice`; cada um é só mais um adaptador.
- **No lugar da Laya, na CPU:** GLiNER2.5-multi-Decide, Strands-Decider 2B ou um Kev pequeno, no mesmo contrato `choice`.
- **Terceiro voto barato:** os de US$ 0,01/Mtok (Cicero, Perplexity 4B) ou os gratuitos da OpenRouter, votando junto com Laya e Jev.

## 4. Os três para testar primeiro

1. **GLiNER2.5-multi-Decide (Fastino):** o único aberto, com CPU confirmada e feito para várias línguas. Pode substituir ou acompanhar a Laya.
2. **Gemini Decision 1 (Google):** US$ 0,10/Mtok; mede o teto de qualidade na nuvem contra o Jev.
3. **Perplexity Decider v1.3 pela OpenRouter:** gratuito, no mesmo endpoint que o Talho já usa; terceiro voto sem custo.

Logo atrás: Liquid D1.2, que também aceita perguntas de valor.

## 5. Perguntas para a pesquisa ampla

- **Bancada:** acerto, macro-F1 por categoria, calibração e taxa de escalação de cada motor sobre o gabarito humano da triagem, com o mesmo estado (`talho-bench`).
- **Português:** nenhum modelo tem número publicado; medir no acervo real. O artigo do [MTEB-PT](https://arxiv.org/pdf/2607.04071) lembra que média multilíngue não substitui avaliação em português.
- **Latência** na máquina atual (CPU) e na A4000 para GLiNER2.5-multi-Decide, Strands e Kev. O único número visto é o do fabricante, num Xeon de 48 vCPU.
- **Custo por ~500 vídeos,** nuvem contra local, com a fala e a descrição da visão.
- **Licença comercial,** porque a produtora vai licenciar o CapIAu: Google, OpenAI e Microsoft não publicam; Liquid e Fastino têm licença própria nos pesos; Torchcast é não comercial.
- **Versão:** o Jev passou de 1.13 para 1.14; comparar as decisões gravadas como `jev-latest` entre versões antes de calibrar.
- **Artigos de avaliação** a ler: [2609.37647](https://arxiv.org/pdf/2609.37647), [2610.35826](https://arxiv.org/pdf/2610.35826), [2610.33775](https://arxiv.org/pdf/2610.33775).
- Confirmar se Anthropic, Mistral, Meta, NVIDIA, Alibaba e DeepSeek lançaram algo nesse formato.

Fontes: [catálogo systemonemodels.org](https://systemonemodels.org/models/), [anúncio da OpenRouter](https://openrouter.ai/blog/announcements/decisions-api-v1/), [GLiNER2.5-multi-Decide](https://huggingface.co/fastino/GLiNER2.5-multi-Decide), [MarkTechPost sobre o GLiNER2.5-Decide](https://www.marktechpost.com/2026/09/24/fastino-releases-gliner2-5-decide-a-340m-open-weight-decision-model-that-runs-on-cpu/), [awesome-decision-models](https://github.com/AnotiaWang/awesome-decision-models), [Spring AI](https://docs.spring.io/spring-ai/reference/2.1/api/decision/systemone-decision.html) e [guia da OpenRouter](https://openrouter.ai/docs/guides/features/decisions) (os dois últimos só vistos em resultado de busca).
