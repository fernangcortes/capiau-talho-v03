# Plano — Motores de embedding lado a lado (EmbeddingGemma 2 e candidatos)

> Criado em 06/10/2026. **Revisto em 11/12/2026** com os modelos que saíram desde outubro, a
> máquina de testes e as respostas do usuário (ver [Atualização de 11/12/2026](#atualizacao-de-11122026)).
> Objetivo: testar os candidatos **antes** de adotar qualquer um e, depois, manter os motores de
> busca convivendo, com o usuário escolhendo qual usa. Nada aqui substitui o que existe: o motor
> atual continua sendo o padrão até os testes provarem o contrário.
>
> No Grande Plano este trabalho é o bloco **`5I`** (antes estava dentro do `5E`, misturado com
> ArcFace e `VoxLock`). O nome do arquivo ficou o mesmo para não quebrar links.

---

<a id="atualizacao-de-11122026"></a>

## Atualização de 11/12/2026

### O que mudou

1. **Máquina de testes:** 64 GB de RAM e **NVIDIA RTX A4000 (16 GB)**. A memória deixou de ser
   restrição: o FP32 cabe com folga. O int8 passa a ser só uma questão de velocidade na CPU, e a
   GPU abre espaço para candidatos que antes estavam fora (os de ~1–2 B de parâmetros).
2. **`jinqiu193/trace` saiu do plano.** O repositório citado em `NOVOS_PLANOS_IAS_2026-11.md` §10
   não foi encontrado no Hugging Face nem na web em 11/12. A versão quantizada do Gemma 2 passa a
   ser a comunitária [`onnx-community/embeddinggemma-2-ONNX`](https://hf.co/onnx-community/embeddinggemma-2-ONNX)
   (Apache-2.0, ~1,1 mi de downloads), com cada parte separada:

   | Parte | fp32 | int8 (`quantized`) | q4 |
   |---|---|---|---|
   | Texto (`model`) | ~1,08 GB | ~314 MB | ~174 MB |
   | Visão (`vision_encoder`) | ~671 MB | ~195 MB | ~109 MB |
   | Áudio (`audio_encoder`) | ~1,17 GB | ~340 MB | ~189 MB |

   Também existem GGUF (`ggml-org`, `unsloth`), LiteRT (`litert-community`) e OpenVINO int8
   (comunitário), que ficam como alternativa se o ONNX não render.
3. **Novos candidatos** (tabela abaixo). A bancada da Fase 0 deixa de ser "Gemma 2 × atual" e
   passa a ser uma comparação entre vários motores.
4. **Ranking em português do Brasil:** o [MTEB-BR](https://huggingface.co/spaces/MTEB-BR/leaderboard)
   lista WeMM, Granite R2, EmbeddingGemma 1, Qwen3-Embedding e outros. Serve para pré-selecionar
   candidatos de texto; a decisão continua sendo a bancada no acervo real.
5. **Qwen4 local:** o usuário começou testes com `Qwen/Qwen4-35B-A3B` na outra máquina em 10/12.
   É um modelo de visão e linguagem (descrição de imagem), **não um modelo de embedding**: entra
   no caminho do `api.local_vlm_endpoint`, não aqui. Até 11/12 não há "Qwen4-Embedding"; o
   candidato da família Qwen para esta bancada é o `Qwen3-VL-Embedding-2B`.

### Candidatos da bancada

| Motor (chave) | Modelo | O que cobre | Licença | Onde roda bem | Observações |
|---|---|---|---|---|---|
| `classico` | MiniLM multilíngue 384d + CLIP ViT-B-32 512d | texto; imagem | Apache/MIT | CPU | referência (o que está na `main`) |
| `gemma2` | [`google/embeddinggemma-2`](https://hf.co/google/embeddinggemma-2) (740M) | texto, imagem, vídeo, áudio — 768d, MRL 512/256/128 | Apache-2.0 | CPU (ONNX int8/q4) e GPU | candidato principal; prefixos de tarefa; **nunca fp16** |
| `wemm` | [`tencent/WeMM-Embedding-Omni-0.9B`](https://hf.co/tencent/WeMM-Embedding-Omni-0.9B) (~0,96B) | texto, imagem, documento, áudio, **vídeo com a própria trilha** — 1024d, MRL 64–1024 | Apache-2.0 | GPU (instruções só CUDA; GGUF/FP8 existem) | publicado em 10/12; exige `trust_remote_code` e Transformers 5.11 / Sentence Transformers 5.7 — rodar em venv separado |
| `jina5` | [`jinaai/jina-embeddings-v5-omni-small`](https://hf.co/jinaai/jina-embeddings-v5-omni-small) (~1,6B) | texto, imagem, vídeo, áudio | **CC-BY-NC-4.0** | GPU | **só teste**: uso real depende de licença comercial da Jina (pendência 4) |
| `qwen3vl` | [`Qwen/Qwen3-VL-Embedding-2B`](https://hf.co/Qwen/Qwen3-VL-Embedding-2B) | texto, imagem, vídeo (sem áudio) | Apache-2.0 | GPU | mesma família do Qwen4 que o usuário está testando |
| `granite` | [`ibm-granite/granite-embedding-97m-multilingual-r2`](https://hf.co/ibm-granite/granite-embedding-97m-multilingual-r2) | **só texto**, 384d, contexto 32k | Apache-2.0 | CPU (ONNX/OpenVINO) | melhoria barata do texto: mesma dimensão do MiniLM, troca sem mudar o formato das coleções (só reindexar) |

Fora da bancada de vídeo, mas anotado: [`ibm-granite/granite-embedding-748m-vision-r2`](https://hf.co/ibm-granite/granite-embedding-748m-vision-r2)
(busca em documentos visuais: PDFs e páginas, multi-vetor). Útil para **documentos de produção**
(`index_production_doc`), não para imagem filmada — avaliar quando o bloco de documentos voltar.

Descartado: **Gemini Embedding 2** (só por API paga, contra a premissa de busca local).

---

## Os motores lado a lado

| | **Clássico** (hoje) | **Multimodal** (Gemma 2, WeMM, Jina, Qwen3-VL) |
|---|---|---|
| Falas, descrições, docs | MiniLM multilíngue, 384d | o modelo candidato (dimensão definida na Fase 0) |
| Imagens / keyframes | CLIP ViT-B-32, 512d | o mesmo modelo |
| Espaços vetoriais | 2 separados (não comparáveis) | 1 só (texto, imagem, vídeo e — exceto Qwen3-VL — áudio) |
| Coleções Qdrant | `capiau_making_of`, `capiau_images` | `capiau_making_of__<motor>`, `capiau_images__<motor>` |

As coleções antigas **não mudam de nome nem de conteúdo**. Cada motor novo ganha coleções
próprias, no mesmo cliente Qdrant (o modo arquivo só aceita um cliente por caminho). O `granite`
é exceção: só texto, então só `capiau_making_of__granite`, e a imagem continua no CLIP.

---

## Visão geral das fases

| Fase | Entrega | Precisa dos seus arquivos? |
|---|---|---|
| **0** | Bancada de comparação (script só-leitura + conjuntos de teste), CPU e GPU | Só para a rodada real |
| **1** | Camada de motores + indexação extra + troca por configuração | Não (testes com motor falso) |
| **2** | Interface: seletor de motor e modo "Comparar" A/B com 👍/👎 | Não |
| **3** | Recursos dos motores multimodais (busca por som, por trecho de vídeo, busca unificada) | Sim, para validar |
| **4** | (Opcional) Migrar escala de plano, rajadas e beats do CLIP | Sim |

A Fase 0 é o portão: só os motores que ganharem nos seus dados seguem para a Fase 1. Se nenhum
ganhar, as fases 1–4 não acontecem (custo zero).

---

## Fase 0 — Bancada de testes (antes de mexer no app)

### 0.1 Script `scripts/embeddings_comparar.py`

Mesmo espírito de `scripts/asr_comparar.py`: **só lê**, nunca grava no banco nem no Qdrant
do app. Monta um índice temporário em memória para cada motor e mede:

| Métrica | O que diz |
|---|---|
| Recall@5 e Recall@10 | o trecho certo apareceu entre os primeiros? |
| MRR@10 | em que posição ele apareceu (quanto mais alto, melhor) |
| Latência por consulta | tempo de resposta da busca (CPU e GPU medidos separados) |
| Vazão de indexação | itens por segundo (impacta o worker de lote) |
| Tempo de carga do modelo | impacta a carência `WORKER_HANDOFF_GRACE_S` (hoje 120 s) |
| Pico de RAM e de VRAM | se cabe junto com o resto do app e com o render |

Variações por motor:

| Motor | Variações |
|---|---|
| `gemma2` | PyTorch fp32 (CPU), PyTorch bf16 (GPU), ONNX int8 e q4 (CPU); dimensão 768 / 512 / 256. **fp16 proibido** (NaN silencioso, aviso do model card) — o `model_fp16` do ONNX também fica de fora |
| `wemm` | bf16 na GPU; dimensão 1024 / 512 / 256; vídeo com e sem `use_audio_in_video` |
| `jina5`, `qwen3vl` | bf16 na GPU, dimensão nativa e a menor recomendada |
| `granite` | ONNX na CPU, 384d |

Os motores com `trust_remote_code` ou dependências novas (`wemm`, `jina5`) rodam num **venv
separado** (`data/venv_embeddings`), chamados por subprocesso como já é feito com o
`data/venv312` do OTIO, para não mexer nas versões do app.

Saída: `data/cache/embeddings_comparacao/<data>.json` + um resumo em Markdown legível no celular.

Uso previsto:
```
set PYTHONPATH=. && .venv\Scripts\python.exe scripts\embeddings_comparar.py --conjunto sintetico --motores classico,gemma2,granite
set PYTHONPATH=. && .venv\Scripts\python.exe scripts\embeddings_comparar.py --conjunto acervo --project 2 --motores classico,gemma2,wemm,jina5,qwen3vl,granite --dispositivo cuda
set PYTHONPATH=. && .venv\Scripts\python.exe scripts\embeddings_comparar.py --conjunto ouro --arquivo tests\fixtures\embeddings_ouro\consultas.jsonl
```

### 0.2 Três conjuntos de teste

1. **Sintético** (pode ser montado já, sem seus arquivos) — `tests/fixtures/embeddings_ouro/`:
   ~60 trechos de "entrevista" fictícia em português (com gíria, oralidade, erros de ASR),
   ~20 descrições de B-roll e as poucas imagens e o vídeo curto que já existem em
   `tests/fixtures` (6 imagens, 1 mp4). Cada consulta
   aponta o trecho esperado. Serve para provar que o script funciona e dar um primeiro sinal.
   Limitação: não substitui o acervo real.

2. **Acervo (automático)** — gerado a partir do seu banco: sorteia N trechos de fala e
   descrições já existentes, pede ao LLM que já está configurado uma paráfrase curta "do jeito
   que um editor buscaria" e usa o trecho original como resposta esperada. Não precisa
   escrever nada à mão; roda na sua máquina. Projeto sugerido: `Making of Monstro` (`project_id = 2`).

3. **Ouro (manual)** — as buscas que você de fato faz. Formato de uma linha por consulta:
   ```json
   {"consulta": "diretor falando do orçamento apertado", "esperados": [{"tipo": "fala", "video_id": 517, "t": 312.0}]}
   ```
   Dá para ir anotando **do celular**, num bloco de notas, no formato simples
   `consulta → vídeo / minuto`, que eu converto depois. Vale incluir buscas **por som**
   ("aplausos", "chuva", "sirene"), que só os motores com áudio conseguem responder.

### 0.3 Critério de decisão (proposto, ajustável)

| Critério | Para seguir com um motor |
|---|---|
| Recall@10 em falas (acervo + ouro) | ≥ clássico + 5 pontos |
| Recall@10 em imagens por texto | ≥ CLIP (empate já vale, pelo espaço unificado) |
| Latência de busca | ≤ 300 ms por consulta no dispositivo em que vai rodar |
| Memória | cabe com o app aberto sem swap; na GPU, convive com o render sem estourar os 16 GB |
| Indexação | no máximo 2× mais lenta que hoje |
| Licença | permite o uso real do projeto (hoje barra o `jina5`) |

Se só a dimensão cheia passar, fica a cheia; se uma menor passar, adota a menor (economia no
Qdrant). Para o `granite`, o critério é só o de falas: ele pode ser adotado sozinho como
melhoria do motor clássico, mesmo que nenhum multimodal passe.

---

## Fase 1 — Os motores convivendo

### 1.1 Camada de motores — `src/search/motores_embedding.py` (novo)

Interface única, sem o resto do código saber qual modelo está por trás:

```python
class MotorEmbedding:
    chave: str              # "classico" | "gemma2" | "wemm" | "jina5" | "qwen3vl" | "granite"
    dim_texto: int
    dim_imagem: int | None  # None = motor só de texto (granite)
    colecao_texto: str
    colecao_imagem: str | None
    dispositivo: str        # "cpu" | "cuda", vindo de hardware.ai_device
    def consulta(self, texto) -> np.ndarray: ...
    def documento(self, texto, titulo=None) -> np.ndarray: ...
    def imagem(self, pil_img) -> np.ndarray: ...
    def consulta_para_imagem(self, texto) -> np.ndarray: ...
```

- **Clássico**: embrulha exatamente o que `SemanticSearch` e `ImageSearch` já fazem (MiniLM e
  CLIP). Comportamento idêntico, verificado por teste.
- **Gemma 2**: carga preguiçosa e por modalidade (só carrega visão/áudio quando precisa),
  ONNX int8 na CPU ou PyTorch bf16 na GPU (o que a Fase 0 escolher), vetor truncado +
  normalizado, prefixos de tarefa:
  - consulta: `prompt_name="SearchQuery"`
  - documento: `title: {nome do vídeo/doc} | text: {trecho}`
  - imagem/vídeo/áudio: sem prefixo
- **Demais motores**: só entram os que passarem na Fase 0, cada um com seus prefixos e sua
  dimensão. Os que precisam de venv separado rodam como serviço local de embeddings
  (subprocesso), nunca importados no processo do app.

### 1.2 Configurações (`settings_registry.py`)

| Chave | Valores | Padrão | Observação |
|---|---|---|---|
| `search.motor` | `classico` + motores aprovados + `comparar` | `classico` | qual motor responde às buscas |
| `search.motores_extras` | lista de motores aprovados | vazia | motores que recebem indexação além do clássico |
| `search.<motor>_dim` | dimensões aceitas pelo motor | resultado da Fase 0 | trocar exige reindexar as coleções `__<motor>` |

Se o motor escolhido tiver coleção vazia ou o modelo não carregar, a busca **cai para o
clássico** e avisa na interface — nunca devolve vazio em silêncio.

**GPU:** a A4000 é a mesma placa do render e do player. Proposta: indexação em lote na GPU (com
`hardware.ai_device`), consulta na CPU sempre que a latência da Fase 0 permitir, e o modelo
liberado da VRAM ao fim do lote. A Fase 0 mede se cabe junto com um render em andamento.

### 1.3 Indexação extra

Para cada motor em `search.motores_extras`, cada ponto que hoje vai para o Qdrant passa a ir
também para as coleções `__<motor>` (falas, descrições de B-roll, fotos, docs, anotações,
keyframes). Pontos de entrada a ajustar: `SemanticSearch.index_*`, `ImageSearch.index_*` e os
reindexadores de `sync.py`. Trocar de motor depois é instantâneo, porque os índices já existem.

Custo: tempo de indexação somado dos motores. Por isso a lista começa vazia.

### 1.4 Preencher um motor novo para o que já foi analisado — `scripts/reindexar_motor.py`

`--motor gemma2` (ou outro). Lê transcrições e descrições **do SQLite** (como o `sync.py` já
faz) e grava só nas coleções `__<motor>`. **Não chama ASR nem LLM de visão de novo: custo de
API zero.** Para imagens, usa os keyframes em cache; os que faltarem são re-extraídos com
ffmpeg localmente. Respeita a trava do Qdrant (roda como worker de lote, com
`suspend_for_worker`). Retomável: pula pontos que já existem. `--apagar` remove as coleções.

### 1.5 O que fica no CLIP de propósito (por enquanto)

`ShotScaleClassifier`, `burst_service` (rajadas) e `segment.beat_embedder=clip` têm limiares
calibrados no espaço do CLIP. Continuam no clássico independentemente do motor escolhido.
Migração só na Fase 4, com recalibração.

### 1.6 Testes automáticos (rodam sem baixar modelo nenhum)

Motor falso em `tests/embedder_falso.py` (mesmo padrão de `tests/laya_falsa.py`): vetores
determinísticos, dimensão configurável.

- `test_motores_embedding.py`
  - o motor clássico produz os mesmos vetores que o código atual
  - prefixos do Gemma 2 corretos (consulta, documento com e sem título, mídia sem prefixo)
  - vetores truncados saem com norma 1
  - fp16 é recusado com erro claro no Gemma 2
  - coleção e dimensão certas por motor/dimensão; motor só de texto não cria coleção de imagem
- `test_busca_dupla.py`
  - com indexação extra, um mesmo item aparece nas coleções de cada motor
  - `search.motor` muda a coleção consultada nas rotas de `media.py` e `narrative.py`
  - fallback para o clássico quando a coleção do motor está vazia ou o modelo falha
  - modo `comparar` devolve as duas listas, rotuladas
  - lista de motores extras vazia não toca em nenhuma coleção `__<motor>`
- Teste de fumaça opcional (marcado `@pytest.mark.modelo_real`, fora do CI): carrega o
  modelo de verdade e confere dimensão, norma e ausência de NaN.

---

## Fase 2 — Escolha na interface

- **Seletor de motor** no painel de busca (Clássico / motores aprovados / Comparar), lembrando a escolha.
- **Modo Comparar**: duas colunas, A e B, com a mesma consulta. A ordem das colunas é sorteada
  e os nomes ficam escondidos até você votar, para evitar viés. Cada resultado tem 👍/👎.
- Os votos vão para uma tabela `busca_avaliacao` (consulta, motor, item, posição, voto) e
  alimentam o **conjunto ouro** da Fase 0 automaticamente, ou seja, o uso real vira teste.
  A tabela nova passa pelo Gate `H3` (`schema.py`).
- Um painel simples em Configurações mostra o placar acumulado (vitórias de cada motor).

---

## Fase 3 — O que os motores multimodais fazem

- **Busca por som** (Gemma 2, WeMM, Jina): indexar o áudio dos clipes em janelas (ex.: 10 s,
  mono 16 kHz) para achar "aplausos", "trovão", "sirene" sem depender da transcrição.
- **Busca por trecho de vídeo**: embedar o segmento inteiro (1 quadro/s) em vez de só o
  keyframe. No WeMM, opcionalmente junto com o som do próprio clipe.
- **Busca unificada**: uma consulta só, resultados de falas, imagens e sons numa lista única,
  já que estão no mesmo espaço.
- **"Mais parecidos com este momento"** cruzando mídias (um frame encontra uma fala, e vice-versa).

Cada item entra só se o modo Comparar mostrar ganho real.

---

## Fase 4 — (Opcional) Aposentar o CLIP

Recalibrar escala de plano, rajadas e beats no espaço do motor escolhido, usando o conjunto
ouro e os votos. Só depois disso o clássico pode deixar de ser carregado. Até lá ele continua
disponível.

---

## Reversão

- Voltar `search.motor` para `classico` e esvaziar `search.motores_extras`: o app volta a ser
  exatamente o de hoje.
- Remover de vez: `scripts/reindexar_motor.py --motor <motor> --apagar`.

---

## Decisões e pendências

| # | Pergunta | Situação |
|---|---|---|
| 1 | Quanta RAM / GPU tem a máquina de edição? | **Respondido (11/12):** 64 GB de RAM + NVIDIA RTX A4000 16 GB |
| 2 | A escolha de motor é global ou por projeto? | Adiado — decidir depois (proposta: por projeto) |
| 3 | Indexação extra durante a análise ou só preenchimento noturno (`reindexar_motor.py`)? | Adiado — decidir depois |
| 4 | Se o `jina5` vencer, vale pagar/negociar licença comercial com a Jina? | Aberto — só faz sentido perguntar depois da Fase 0 |
| 5 | Usar o `granite` como motor de texto padrão mesmo sem adotar um multimodal? | Aberto — depende só do resultado em falas |

## O que dá para fazer sem os seus arquivos

- Fase 0.1 (script) + conjunto sintético (0.2.1), rodando de verdade numa sessão na nuvem com os
  motores de CPU (`classico`, `gemma2` ONNX, `granite`).
- Fase 1 inteira com o motor falso e os testes automáticos.
- Deixar o gerador do conjunto do acervo (0.2.2) e a rodada na GPU prontos para você rodar na
  máquina da A4000 num comando.
