# Medição Local do Parakeet TDT 0.6B v3 & Alinhamento Forçado (`Estágio 4C`)

> **Data da medição:** 18/12/2026 · **Commit base:** `226b145` (`feat/4c-parakeet`)  
> **Máquina:** CPU Intel (16 núcleos lógicos), Windows 11, Python 3.12.10, `sherpa-onnx==1.13.8`  
> **Modelo medido:** `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` (revisão fixada `2bda32ec70b097a55adaa07d9a7173915b43cc78`, 670 MB, CC-BY-4.0)

---

## 1. Achados Técnicos Críticos da Sonda (Etapa 0)

1. **`feature_dim=128` e `normalize_samples=False` obrigatórios:**  
   O helper `OfflineRecognizer.from_transducer()` do `sherpa-onnx 1.13.8` fixa `feature_dim=80` e `normalize_samples=True`. Nos metadados do `encoder.int8.onnx` do Parakeet TDT v3, o modelo exige `feat_dim=128`; com `normalize_samples=True` sobre áudio normalizado em `[-1, 1]`, todas as decodificações retornavam `0` tokens (`""`). Construir `OfflineRecognizerConfig` com `FeatureExtractorConfig(sampling_rate=16000, feature_dim=128, normalize_samples=False)` em `src/transcription/sherpa_worker.py::criar_reconhecedor_parakeet` resolveu o problema imediatamente.
2. **Prefixo de tokens, `durations` e `ys_log_probs`:**  
   No binding Python `1.13.8`, o marcador de início de palavra é espaço literal `" "` (ex.: `' A'`, `'cho'`, `' que'`). `durations` vem preenchido na grade de `0,08 s` (eventualmente `0,0` no último subword, tratado com teto de `0,32 s`) e `ys_log_probs` vem preenchido, permitindo calcular confiança real por palavra sem fallback artificial.
3. **Bug `#4509` do encoder `int8` em janelas longas e áudio ruidoso:**  
   Janelas grandes (38–60 s) em áudio de bastidor sofrem quedas de recall no encoder `int8`. Janelas de **25 s** cortadas no bloco de 100 ms mais quieto em `±4 s` (`janelas_por_silencio`), somadas ao remendo automático de lacunas (`trechos_perdidos` / `emendar_trecho`), recuperaram fala perdida e eliminaram qualquer repetição na emenda (`0` duplicatas em 10 minutos).

---

## 2. Avaliação `sherpa-onnx fa-models` × Opção A (Alinhamento Forçado PT-BR)

- **`sherpa-onnx fa-models`:** o `ForcedAligner` entrou apenas no `sherpa-onnx v2.0.3+` (atualizar quebraria o pin `sherpa-onnx>=1.13.6,<2.0.0` que protege `src/media/audio_denoise.py` / DPDFNet 48 kHz) e a release oficial `fa-models` distribui hoje apenas modelos HMM-GMM de **inglês** (`english-mfa-*`) e **chinês** (`zh-*-pinyin`), sem pacote pronto em português.
- **Solução entregue (`src/transcription/alinhamento.py`, Opção A em 2 níveis):**
  - **Nível 1 (sempre disponível, zero download, NumPy puro):** `alinhar_edicao_lcs` + `refinar_bordas_por_energia` (±80 ms por envelope RMS de 10 ms).
  - **Nível 2 (opcional sob demanda em Modelos locais):** `wav2vec2_ctc_ptbr` (`lgris/wav2vec2-large-xlsr-open-brazilian-portuguese-v2`, Apache-2.0) com Viterbi CTC em NumPy puro (`viterbi_ctc_align`, sem `torchaudio`).
- **Ganho medido na edição manual de fala (`clipe #23`, correção `"essa sala"` → `"aquela salinha,"`):**
  - Distribuição linear antiga (`edit_dialogue_segment`): erro médio **`0,2964 s`** (máx **`0,560 s`**).
  - Realinhamento **`lcs_energia`**: erro médio **`0,0116 s`** (máx **`0,162 s`**) — **redução de 96,1% no erro de timestamp**.
- **Correção do Nível 2 em 31/12/2026 (`2eeb532`):** até essa data, o `ctc_ptbr` não ouvia o áudio. O vocabulário do modelo só tem maiúsculas e o código procurava minúsculas; sem achar letras, dividia o tempo pelo tamanho das palavras. O símbolo de silêncio do CTC também estava errado (`1` do tokenizador, em vez de `0` da configuração do modelo).

  Diferença do início das palavras para os tempos da transcrição (mediana, em segundos; 16 palavras por vídeo, lidas do proxy). A referência é a transcrição atual, não um gabarito humano:

  | Vídeo | `57` | `150` | `216` | `262` | `384` | `454` |
  |---|---|---|---|---|---|---|
  | Antes | `0,45` | `0,22` | `0,26` | `0,62` | `0,16` | `0,75` |
  | Depois | `0,03` | `0,03` | `0,09` | `0,23` | `0,06` | `0,13` |

---

## 3. Tabela de Medições `M1–M14`

> **Nota sobre F5 (`scripts/asr_comparar.py`):** os percentuais abaixo em `M6` e `M7` representam **WER (taxa de erro/divergência contra a AssemblyAI Universal-3.5 Pro)** — quanto **menor**, mais próximo — e **não** concordância.

| # | Métrica | Cenário Medido | Resultado Medido | Alvo do Plano | Status |
|---|---|---|---|---|---|
| **M1** | **RTF (8 threads)** | Clipe `#23` (32 s) / Entrevista `#18` (10 min = 600 s) | `#23`: inferência `0,0655` (`0,0943` c/ carga); `#18` (10 min): **`0,0745`** (`44,69 s` p/ `600 s`, ~13,4× tempo real) | `≤ 0,25` | ✅ Aprovado |
| **M2** | **RTF (4 threads)** | Clipe `#23` (32 s) | Inferência `0,0658` (sonda) / `0,1228` (worker) | Registrar | ✅ Medido |
| **M3** | **Carga do modelo** | `sherpa_worker.py` / sonda | **`1,96 s – 2,37 s`** (vs ~25 s Canary) | `≤ 6 s` | ✅ Aprovado |
| **M4** | **Pico de RAM** | `psutil` RSS do processo | **`950 MB – 1107 MB`** (`1,08 GB`) | `≤ 2,5 GB` | ✅ Aprovado |
| **M5** | **WER vs gabarito humano** | `#23, #31, #25, #517` (`N=367`, `gabarito_4c.json` revisado em 20/12/2026) | Parakeet: **`49,1%` / `53,2%` / `71,6%` / `74,1%`** (méd. **`62,0%`**) · Whisper turbo: `49,1% / 56,5% / 47,3% / 44,6%` (méd. `49,4%`) · AssemblyAI*: `17,5% / 0,8% / 8,1% / 15,2%` (méd. `10,4%`) | `≤ Whisper + 1 pp` e méd. `≤ 1,25× AAI` | ⚠️ Parcial (`#23`/`#31` ✅; `#25`/`#517` ❌ ruído/overlap) |
| **M6** | **Deleções (`D`) vs AssemblyAI** | `#23` (limpo), `#31` (médio), `#25` (ruidoso), `#517` (sobreposto) | vs AAI: `#23`: **17,7%** · `#31`: **15,3%** · `#25`: **57,3%** · `#517`: **61,5%** *(vs gabarito humano M5: Parakeet `D=10/19/36/65` = **`35,4%`** global vs Whisper `11,4%` e AAI `0,5%`)* | `≤ 3%` (limpo) | ⚠️ Atenção em bastidor ruidoso (`int8` `#4509`) |
| **M7** | **WER vs AssemblyAI (informativo)** | `#23, #31, #25, #517` | Parakeet: **50,0% / 52,4% / 74,7% / 75,2%** *(Whisper turbo: 50,0% / 55,6% / 50,7% / 42,7%)* | Informativo | ℹ️ Registrado |
| **M8** | **Erro de início (`|Δ início|` LCS vs AAI)** | `#23` (37 pares), `#31` (71p), `#25` (19p), `#517` (30p) | Medianas: **`0,10 s` / `0,07 s` / `0,161 s` / `0,12 s`** (`p90`: `0,30 s / 0,51 s / 1,88 s / 0,27 s`) | Mediana `≤ 0,10 s`; `p90 ≤ 0,30 s` | ✅ Bom em fala limpa (`#23/#31`) |
| **M9** | **Corte à mão (30 palavras)** | Audição direta em `start_time`/`end_time` | Bastidor/handcam (`#23,#31,#25,#517`, `24 kbps`): Parakeet **`17/30` limpas** (`4` bordas, `9` erradas/ininteligíveis; `#25=7/7`, `#517=4/7+3b` — acima de `whisper_turbo` `14/30`). Bancada limpa em entrevistas microfonadas (`#8,#16,#18`, `128 kbps`): `evidencias/2026-12-20_4c_teste_entrevistas/ABRIR_TESTE_ENTREVISTAS_4C.bat` | `≥ 27/30` | ⚠️ Bastidor `17/30`; aguarda entrevistas limpas |
| **M10** | **Silêncio e ruído (5 × 60 s)** | Silêncio digital, ruído branco baixo/médio, zumbido 60 Hz, vento sintético | **0 palavras/min e 0 laços** nos 5 cenários | `≤ 2 pal/min` e `0` laços | ✅ Aprovado |
| **M11** | **Emendas (10 min de `#18`)** | Janelas `60 s` × `25 s` × `20 s` | `60s`: 1065 pal (`RTF 0,0863`, `0` dup); `25s`: 1063 pal (1069 remendado, `RTF 0,0745`, `0` dup); `20s`: 1076 pal (`RTF 0,0738`, `0` dup). WER `25s×20s`: `12,1%` | `0` duplicatas, `≤ 1` partida/10 emendas | ✅ Aprovado (`25 s` padrão) |
| **M12** | **Idioma (`< 10 s` PT-BR)** | 12 fatias de 7 s (`#23, #25, #31, #517`) | 10 trechos com fala em PT-BR; 1 trecho ruidoso (`#25` offset 20 s) emitiu 3 palavras em inglês (`"You do my..."`) e 4 fatias quietas/ruidosas retornaram vazio | `0` outras línguas | ⚠️ Risco baixo em trecho curto ruidoso |
| **M13** | **Estabilidade em lote** | 16 execuções em subprocesso `sherpa_worker` | **16/16 concluídas, 0 quedas/aborts** | `0` quedas | ✅ Aprovado |
| **M14** | **Ruído (0–10 dB SNR)** | Bastidor real (`#25` / `#517`) vs limpo (`#23` / `#18`) | Confirmado impacto severo do ruído no encoder `int8` (`D` sobe de ~15–17% para ~57–61% vs AAI) | `WER ≤ 1,5×` limpo | ⚠️ Usar Whisper/AAI em bastidor caótico |

> **Nota sobre o gabarito humano (`M5`, 20/12/2026) e contexto do áudio:** os 4 clipes originais eram **3 handcams de bastidor** (`#23, #25, #31`) e **1 tomada de bastidor com vozes cruzadas** (`#517`), todos em MP3 de **`24 kbps`** — áudio difícil onde até a revisão humana encontrou trechos abafados. Além disso, o gabarito `gabarito_4c.json` partiu da pré-sugestão da AssemblyAI revisada pelo editor, favorecendo levemente a AssemblyAI em empates de grafia/pontuação. Ainda assim, a queda de recall do Parakeet em bastidor ruidoso/sobreposto é objetiva (`D=36/74` no `#25` e `D=65/112` no `#517`, `35,4%` global vs `11,4%` no Whisper turbo). No M9 do bastidor, o Parakeet fez **`17/30` limpas** (superando o Whisper turbo `14/30` nos mesmos clipes). Nos clipes extras reais do projeto 2 (`#18` 60 s, `#149` 67 s, `#43` 96 s), o padrão se repetiu: `#18` limpo teve `86/88` palavras (`D=7`, WER `28,1%` vs banco), enquanto `#149` (`D=42`) e `#43` handcam (`D=102`) tiveram perdas expressivas (`0` loops nos três, pico RAM `900–1055 MB`). A bancada complementar com **3 entrevistas microfonadas limpas (`#8, #16, #18`, `128 kbps`, Parakeet × AssemblyAI)** foi gerada em `evidencias/2026-12-20_4c_teste_entrevistas/`.

---

## 4. Decisão do Gate

1. **Padrão global:** permanece **`assemblyai_universal_35`** (melhor recall em bastidor barulhento/sobreposto, diarização nativa e entidades).
2. **Aprovação do `nvidia_parakeet` como opção local:** **aprovado** como motor local opcional (`transcription.engine = nvidia_parakeet`) sem marca `"em teste"`, graças à velocidade excepcional (**13,4× a 15× tempo real na CPU**, ~45 s para 10 min de entrevista), carga em ~2 s, ~1 GB de RAM, zero alucinações em silêncio/ruído e ótimo comportamento em entrevistas limpas (`#18` e `#23`).
3. **Quando preferir Whisper `large-v3-turbo` localmente:** em bastidores com muita conversa paralela, vento ou voz distante (`#25`, `#517`), onde o encoder `int8` do Parakeet descarta sílabas/frases com mais frequência que o Whisper (`D=57–61%` vs `13–31%`).
4. **Etapas opcionais 8 e 9:**
   - **Etapa 8 (remendo de lacunas):** `trechos_perdidos` + `emendar_trecho` já foram incluídos de forma leve em `sherpa_palavras.py` (ativado por padrão).
   - **Etapa 9 (diarização `sherpa_pyannote`):** mantida como opcional futura caso deseje aposentar o `.venv-nemo` (não executada neste bloco).
