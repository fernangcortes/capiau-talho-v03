# Plano `4H` — Cirurgia de Diálogo, Room Tone & Micro-Edição de Fala

> **Criado em 22/12/2026** sobre a `main`, a partir de pesquisa multiagente em 5 frentes (auditoria do plano/codebase, Room Tone & DSP, Speech Editing & Clonagem 2024–2026 com foco em PT-BR, ofício profissional de edição de diálogo, e pipeline de alinhamento/harvesting/acoustic matching/QA).
> **Status:** Pesquisa técnica e **decisões de UX/escopo da Fase 0 concluídas em 22/12/2026** (§5). Pendente apenas a bancada auditiva `4H.0` no projeto `Making of Monstro` (`project_id = 2`) antes de iniciar a implementação (em outro chat).
> **Arquitetura em duas trilhas:** **Trilha A (CPU-First `4H.0–4H.3`)** — infinita, determinística, licença permissiva e 100% local sem GPU; **Trilha B (Estação GPU `4H.4–4H.5`)** — modelos pesados de reparo vocal neural e futuro **Modo Foley**, reservados para os computadores com GPU dedicada (RTX A4000 16 GB / cluster UEG 7×16 GB) sob a política de duas vias do `7C`.
> **Documentos ligados:** [`GRANDE_PLANO_UNIFICADO_2026-11.md`](./GRANDE_PLANO_UNIFICADO_2026-11.md) · [`PLANO_SERIE_VIDEOS_AUDIO_TALHO.md`](./PLANO_SERIE_VIDEOS_AUDIO_TALHO.md) · [`PLANO_INDICE_SEQUENCIA_EVOLUCAO.md`](./PLANO_INDICE_SEQUENCIA_EVOLUCAO.md) · [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md)

---

## 1. Diagnóstico, Ofício de Cinema & Síntese da Pesquisa

### 1.1 O que a auditoria do plano e do código revelou
O plano mestre e os documentos de áudio anteriores (`docs/PLANO_AJUSTES_DE_AUDIO.md`, `docs/planos/PLANO_AUDIO_CATEGORIAS.md`, `docs/plano_hyperframes/A_audio_paridade.md`, `docs/plano_hyperframes/F_audio_avancado_rampas.md`) **não previam** nem síntese de *room tone* a partir de trechos da própria cena nem clonagem/inpainting de fala para micro-ajustes de sílabas e rabichos (*word tails*). O que existia era apenas classificação passiva de `room_tone`, proteção anti-denoise, detecção de `buraco_audio` e o detector planejado de `PALAVRA CORTADA` (`3B-idx`).

### 1.2 Room Tone — Lições do Ofício Profissional (Cinema, TV & Documentário)
- ***Production Fill* vence *Wild Room Tone*:** mesmo quando a equipe grava 30–60 s de room tone no set, ele frequentemente diverge do diálogo real (posição do boom, ar-condicionado ligou/desligou, equipe se mexeu). Editores profissionais (John Purcell, *Dialogue Editing for Motion Pictures*) colhem retalhos de 0,5–3 s das pausas e *handles* **da mesma tomada e mesmo microfone** (técnica clássica: inverso do *Strip Silence*).
- **O artefato de *chugging* ("efeito helicóptero"):** repetir qualquer fragmento curto (`< 1–2 s`) em período fixo cria pulsação rítmica audível. Soluções consagradas: *Split-in-Half Swap* (`[A|B]` → `[B|A]`), pool assimétrico embaralhado (tamanhos não múltiplos de 0,7 s a 2,4 s com crossfades *equal-power* de 80–250 ms), palíndromo (só em salas estáticas — falha em exteriores porque reverte carros/passos) e dupla camada defasada (`> 1 s`, `-3 dB` cada).
- **A armadilha nº 1 — *Double Noise Floor* (`+3 dB`):** somar uma cama contínua de room tone por baixo de um diálogo que já contém ruído eleva o piso em `+3 dB` toda vez que alguém fala, fazendo o fundo "inchar". Regra de cinema: o *fill* mono **só preenche lacunas (*gaps*) e transições**, saindo em crossfade (20–50 ms) quando o diálogo entra. Cama contínua só vale quando o diálogo já foi fortemente isolado (piso próximo de silêncio digital).
- ***Auditory Masking* em trocas de ângulo/microfone:** ao cortar de câmera A para B (ou lapela para boom), usar J/L-cut de 3–6 frames (~100–200 ms) e deslocar o centro do crossfade de fundo para debaixo de uma palavra forte ou PFX (porta, passo, gesto) camufla o salto de timbre/piso.
- **Por que DSP híbrido CPU-only vence IA generativa em >90% dos casos de *room tone*:** modelos generativos (AudioLDM 2, Stable Audio Open/Small, AudioGen, RAVE, DiffWave) adicionam ruído de quantização perceptível em pisos baixos (`-55 dBFS`), podem alucinar murmúrios ou objetos inexistentes, exigem GPU e têm janelas curtas (5–47 s). Já o DSP híbrido (*Static* PSD+SCM + *Complex* Granular/Markov/WSOLA) é **CPU-only, infinito, determinístico, fiel ao microfone da cena e de licença permissiva**.

### 1.3 Micro-Edição de Fala — Por que TTS Tradicional Falha em `< 300 ms`
Gerar uma frase inteira com *voice cloning* tradicional (`texto + 5 s de referência`) quase sempre falha quando colado como uma única sílaba ou rabicho (`-s`, `-r`, `-mos`, `-ção`) no meio de uma fala gravada:
1. **Coarticulação bidirecional:** os formantes (`F1, F2, F3`) da vogal anterior já se deformam **50–100 ms antes** da consoante final. Colar um rabicho sintetizado isoladamente gera salto articulatório audível.
2. **Baixa resolução temporal dos codecs neurais:** codecs compactos operam a `12,5–25 Hz` (40–80 ms/token). Um rabicho de 120 ms vira apenas 1–3 tokens, colapsando transientes (`/s/`, `/t/`, `/k/`). Em modelos Flow Matching sem alinhador explícito (como F5-TTS), a estimativa de duração por regra de três de caracteres colapsa em textos curtíssimos.
3. **Descasamento de microfone, distância e sala:** TTS comum sai limpo e seco (estúdio); colado em lapela ou boom com sala real, denuncia imediatamente a emenda.
4. **Erro dos alinhadores automáticos:** alinhadores CTC têm grade de 20 ms e viés de início tardio (*late-start bias* de 15–40 ms) — em um alvo de 120 ms, isso contamina quase metade do trecho.

### 1.4 Escada de Intervenção Mínima (4 Níveis)

| Nível | Técnica | Hardware | Alucinação / Ética Documental | Uso Ideal |
| :---: | :--- | :--- | :--- | :--- |
| **1** | **Cirurgia de Corte + Cadência PT-BR (`H+L* L%`) + Respirações** | 100% CPU | Zero / 100% áudio real | Cortes abruptos, frases com entonação suspensa ("vírgula → ponto final"), respirações altas (`-8 dB`) |
| **2** | ***Phoneme / Syllable Harvesting* (da própria gravação)** | 100% CPU | Zero / 100% áudio real do mesmo falante | Rabichos ausentes (`-s`, `-r`, `-t`, `-m`), oclusão+burst de plosivas, sílabas/palavras repetidas em outro take |
| **3** | ***Speech-to-Speech* (STS / Voice Conversion com guia vocal humano de 3 s)** | GPU (4–8 GB) | Baixa (rastreável como `ia_sts` no Relatório `4I`) | Palavras enroladas/mal faladas em PT-BR com sotaque, emoção e *lip-sync* exatos (padrão Hollywood / Respeecher / DaVinci 20) |
| **4** | ***Neural Speech Inpainting* bidirecional por texto (`[antes] [MASK] [depois]`)** | GPU (6–16 GB) | Média (janela expandida + *Best-of-N* + rastreável como `ia_inpainting` no Relatório `4I`) | Edição estilo Descript Regenerate em PT-BR reescrevendo palavras sem microfone de guia |

### 1.5 A "Cola Invisível": Acoustic Matching em 4 Camadas + QA Gate
Qualquer remendo (real vindo de outro take, convertido por STS ou sintetizado por IA) só desaparece no corte quando passa pela mesma cadeia ordenada:
1. **Match EQ de Microfone/Canal:** razão de **LTAS** (*Long-Term Average Speech Spectrum*) calculada sobre `≥ 5–15 s` de fala ativa (nunca FFT de uma única palavra, senão copia formantes da vogal errada), suavizada em escala **ERB / 1/3 de oitava**, ganho limitado a `±9–12 dB`, convertida em **FIR de fase mínima** (`scipy.signal.minimum_phase`, evitando pré-eco em plosivas).
2. **Reverb / Sala Matching:** estimativa paramétrica de `RT60`/`DRR` em CPU (estilo `Mimetic` + `pyroomacoustics`) ou Blind RIR neural em GPU (`FiNS` / `Rec-RIR`) aplicada por convolução com slider *Wet/Dry*.
3. **Loudness Local + Injeção de Room Tone:** matching K-weighted (`pyloudnorm`, janela `±2 s`) + soma do *room tone* sintetizado no `4H.1` exatamente no piso local da cena.
4. **Costura Fase-Coerente + QA Gate:** deslocamento de `±1` período de `F0` maximizando correlação cruzada (crossfade **linear** quando ciclos glotais estão em fase; **`equal-power`** em fricativas e room tone), validado por checagens DSP de fronteira + `speechonnxmetrics` (ONNX CPU).

---

## 2. Ponto de Partida Real no Código do CapIAu-Talho

Mais de dois terços da infraestrutura de suporte já existe na `main` — o bloco `4H` reaproveita tudo sem reinventar motores:

| Recurso Já Existente | Arquivo de Referência | Como o `4H` Reaproveita |
| :--- | :--- | :--- |
| **Alinhamento forçado CTC PT-BR** | `src/transcription/alinhamento.py` (`alinhar_ctc_ptbr`, `refinar_bordas_por_energia`) | Estágio grosseiro (`±20–35 ms`) para o snap fonético sub-frame e localização de palavras/sílabas |
| **Denoise neural 48 kHz coerente em fase** | `src/media/audio_denoise.py` (`DPDFNet` via `sherpa-onnx`) | Fallback de extração de residual de ambiente `r(t) = x(t) - s(t)` quando a cena não tem pausas limpas (`< 0,5 s`) |
| **Classificador acústico + trava sem-fala** | `src/media/audio_classificador.py` (PANNs Cnn10, `CATEGORIAS_SEM_FALA`, `room_tone`) | Identifica clipes que já são `room_tone`/`ambiente` e protege ambiência real |
| **Diagnóstico acústico (`ebur128` + piso)** | `src/media/audio_analysis.py` (`lufs_i`, `true_peak_db`, `noise_floor_db`) | Calibração de piso e metas de loudness antes/depois do remendo |
| **Transcrição canônica por falante** | `src/db/schema.py` (`transcript`, `dialogue_utterance`, `dialogue_word`) | Filtro obrigatório do mesmo `speaker_id` no *Phoneme Harvester* |
| **Substituição não-destrutiva + Crossfades** | `src/export/video_render/grafo_audio.py`, `src/export/video_render/fade.py` (`transitionId`, `equal_power`, `s_curve`, `linear`) | Efeito `audio_render` troca o WAV em disco mantendo o original intacto e paridade 100% no Player, FFmpeg e OTIO |
| **Detector de palavra cortada (`3B-idx`)** | [`PLANO_INDICE_SEQUENCIA_EVOLUCAO.md`](./PLANO_INDICE_SEQUENCIA_EVOLUCAO.md) | Botão de ação rápida direto no alerta `PALAVRA CORTADA` abrindo o *Phoneme Harvester* / *Fechar Frase* |
| **Limpeza de Fala (`3D`)** | [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](./PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) | Propostas de corte na timeline clone recebem `Production Fill` (`4H.1`) e gestão de respirações (`-8 dB`) |
| **Proveniência & Relatório de IA (`4I`)** | [`NOVOS_PLANOS_IAS_2026-11.md`](./NOVOS_PLANOS_IAS_2026-11.md) + novo bloco **`4I`** | Rótulo explícito de proveniência (`real_harvest`, `dsp_prosodia`, `ia_sts`, `ia_inpainting`, `ia_foley`) sem bloqueio ao editor — exportável no **Relatório Jurídico e de Trabalho (`4I`)** |

---

## 3. Arquitetura em Duas Trilhas (CPU-First Hoje × Estação GPU & Foley Futuro)

```text
TRILHA A — CPU-FIRST (4H.0 a 4H.3 · Infinita · Determinística · Permissiva)
  [Clipe / Cena]
     ├──► 4H.1 Auto Room Tone (Silero VAD + Curadoria 40 ms + DPDFNet residual)
     │         ├─► Static: PSD mediana + SCM estéreo (+ LPC/Burg se < 0,4 s)
     │         └─► Complex: Granular Markov + Tabu + WSOLA + equal-power
     │         └─► Saída: Gaps (anti double noise floor) | Masking A->B | Clipe WAV
     │
     ├──► 4H.2 Cirurgia de Corte, Cadência PT-BR & Phoneme Harvester
     │         ├─► Snap Fonético 1–3 ms (oclusão plosiva / fricativa / alerta vogal)
     │         ├─► Fechar Frase H+L* L% (silabificador + PENN + TD-PSOLA só vogais)
     │         ├─► Respirações: Atenuar (-8 dB) / Encurtar (200 ms) / Fill
     │         └─► Harvester: índice IPA mesmo speaker_id + custo alvo/junção
     │
     └──► 4H.3 Acoustic Matching CPU + QA Gate
               ├─► Match EQ (LTAS ERB, FIR fase mínima) + Reverb paramétrico + pyloudnorm
               ├─► Injeção de Room Tone (4H.1) + Crossfade fase-coerente (corr. cruzada)
               └─► QA Gate (< 50 ms): DSP fronteira + speechonnxmetrics (NISQA/DNSMOS/UTMOS)

TRILHA B — ESTAÇÃO GPU (4H.4 e 4H.5 · RTX A4000 16 GB / Cluster UEG 7×16 GB / 7C BYOK)
     ├──► 4H.4 Reparo Vocal Neural (worker isolado, duas vias de licença)
     │         ├─► Permissiva: ChatterboxVC (MIT, STS guia 3 s), Qwen3-TTS (Apache-2.0),
     │         │                 FiNS/Rec-RIR, ProMoNet/SiFi-GAN, fine-tune ZipVoice (Apache-2.0)
     │         └─► NC / GPL opt-in: Seed-VC v2 (GPL-3.0), VoiceCraft-X (CC-BY-NC), F5-TTS PT-BR
     │         └─► Janela expandida [ant + alvo + seg] + Best-of-N -> passa por 4H.3!
     │
     └──► 4H.5 Visão Futura: Modo Foley & Ambiência Sincronizada ao Vídeo
               └─► MMAudio / Stable Audio Open-Small / FoleyCrafter -> pista role="sfx"
                   -> passa por Acoustic Matching (4H.3/4H.4) + Room Tone (4H.1)
```

### `4H.0` — Bancada Auditiva & Decisões de UX (Fase 0 Prática)
- Testar e ouvir no projeto **`Making of Monstro` (`project_id = 2`)**, salvando arquivos `.wav`, espectrogramas e métricas em `evidencias/<YYYY-MM-DD>_4h-bancada/`:
  - **5 casos de Room Tone:** sala fechada estática, externa com movimento complexo, cena com fala ininterrupta (`< 0,5 s` limpo, testando residual `DPDFNet`), troca de câmera A → B (*Auditory Masking*) e comparação *Gap Fill* vs cama contínua.
  - **10 cortes com entonação suspensa** ("vírgula → ponto final" em PT-BR com `praat-parselmouth` + `silabificador`).
  - **10 rabichos perdidos** (`-s`, `-r`, `-t`, `-m`, sílabas finais) testando colheita no mesmo `speaker_id`.
- Registrar as decisões fechadas da §5 e rodar a bancada antes de abrir a worktree `wt-4h-audio-cirurgia` (em outro chat dedicado à implementação).

### `4H.1` — Auto Room Tone (*Production Fill* · 100% CPU)
- **Módulo novo:** `src/audio/room_tone.py` (sem conflitar com hotspots na fase de núcleo).
- **Estágio 1 — Colheita & Curadoria:**
  - `silero-vad` (ONNX CPU, MIT) invertido com *guard bands* assimétricos obrigatórios: **250–600 ms pós-fala** (evita cauda de reverberação) e **150–300 ms pré-fala** (evita inspirações e cliques de boca).
  - Micro-frames de 40 ms filtrados por: RMS abaixo de `percentil_20 + k * MAD`, curtose temporal `≤ 5` (rejeita estalos/cliques), baixo *spectral flux* e distância à PSD mediana (rejeita roçar de lapela/roupa).
  - Fallback automático se total limpo `< 0,5 s`: subtração coerente em fase $r(t) = x(t) - \hat{s}(t)$ via `DPDFNet 48 kHz` (já embarcado) ou `DeepFilterNet 3` (MIT/Apache-2.0), descartando frames de pico vocal (jamais usar residual bruto direto na timeline nem modelos re-sintéticos como Adobe Enhance / VoiceFixer).
- **Estágio 2 — Classificador de Estacionariedade:** mede variância de energia em janelas de `0,3–1,0 s` e energia do espectro de modulação (`0,5–10 Hz`) para sugerir `Static` vs `Complex` (editável pelo usuário).
- **Estágio 3 — Motores de Síntese (WAV 48 kHz 24-bit, seed fixa determinística):**
  - **Modo *Static* (salas/AC):** PSD mediana robusta por bin STFT (`N_FFT = 4096` ou `8192` a 48 kHz) + preservação da **Matriz de Covariância Espacial (`SCM`)** para manter a largura estéreo original → filtragem direta de ruído branco gaussiano (**evitar Griffin-Lim**, que gera artefato metálico) + modulação AM lenta (`0,1–2 Hz`). Para sementes minúsculas (`200–400 ms`), envelope via **LPC/Burg**.
  - **Modo *Complex* (rua/vento/café, com ≥ 2 s limpos):** *Granular Patch Shuffling* Markoviano com comprimentos variáveis aleatórios (`0,4–1,4 s`), lista *tabu* anti-repetição (mata *chugging*), alinhamento **WSOLA** por correlação cruzada (`±20 ms`) e crossfade `equal-power` (`cos/sin`, `150–300 ms`). Se a amostra for curta (`1–2 s`), ancora com camada *Static* a `-15 dB`.
- **Estágio 4 — 3 Modos de Aplicação na Timeline:**
  1. **Preencher Gaps (padrão cinema):** ativa apenas em buracos e transições com crossfade `20–50 ms` (impede *double noise floor* `+3 dB`).
  2. **Mascarar Troca de Ângulo (*Auditory Masking*):** puxa *handles* A/B em J/L-cut (`100–250 ms`) e desloca o centro do crossfade para debaixo da palavra forte ou transiente PFX mais próximo.
  3. **Clipe Room Tone Reutilizável:** gera um clipe WAV de duração configurável (ex.: 10 s, 30 s, 60 s) e o insere na pista escolhida como mídia `room_tone`.

### `4H.2` — Cirurgia de Cortes, Cadência PT-BR & *Phoneme Harvester* (100% CPU)
- **Módulos novos:** `src/audio/snap_fonetico.py`, `src/audio/cadencia.py`, `src/audio/phoneme_harvester.py`.
- **Snap Fonético Sub-Frame (`1–3 ms`):** refina fronteiras vindas de `src/transcription/alinhamento.py` (`±20–35 ms`) por classe fonética:
  - Plosivas (`/p, b, t, d, k, g/`): localizar o mínimo de energia RMS na **oclusão silenciosa (20–70 ms antes do burst)**.
  - Fricativas (`/s, z, f, v, ʃ, ʒ/`): usar razão de energia `> 3,5 kHz / < 1 kHz` + ZCR (janelas 5 ms, hop 1–2 ms).
  - Vogais sustentadas: exibir alerta âmbar (risco de coarticulação/salto de fase). Sempre aplicar micro-crossfade (`3–5 ms` em ataques, `5–15 ms` em emendas) — nunca depender apenas de *zero-crossing*.
- **Botão "Fechar Frase (`H+L* L%`)":** na fonologia entoacional do PT-BR (Moraes & Frota / *InAPoP*), converte corte de entonação suspensa em ponto final natural usando `silabificador` (`stressed_index` zero-dep), `PENN` / Praat (`F0` + periodicidade) e `praat-parselmouth` (**TD-PSOLA**, preserva formantes nativamente):
  1. Queda suave de `F0` na sílaba tônica e pós-tônicas (`-1,5` a `-4 st` até o percentil 10 do falante na cena, sem grid cromático).
  2. Alongamento pré-pausal (`+15%` a `+25%`) **exclusivamente nas vogais/sonorantes**, nunca em consoantes surdas.
  3. Decaimento de amplitude (`-2` a `-4 dB` nos últimos `60–120 ms`) + cauda de sala (*ring out*).
- **Gestão Inteligente de Respirações:** ação padrão **`Atenuar (-8 dB)`** (nunca deletar por padrão para evitar efeito robótico), com opções **`Encurtar (200 ms)`** e **`Substituir por Room Tone`**.
- ***Phoneme / Syllable Harvester* (Zero Alucinação):**
  - Indexação **sob demanda**, oferecendo **3 escopos** ao editor: **(a) cena/falante do clipe selecionado**, **(b) trecho `IN–OUT`**, ou **(c) timeline inteira** (alinhamento IPA via `bournemouth-forced-aligner` ou `wav2vec2-lv-60-espeak-cv-ft` + `phonemizer`/`espeak-ng`, inicialmente em cache auxiliar `data/cache/harvester/` por `video_id + hash` para não bloquear Gate `H3` antes de validar utilidade).
  - Ranqueamento por custo clássico de seleção de unidades (alvo + junção): contexto trifônico (vogal anterior é vital para coarticulação de `/s/`), distância `F0` em semitons, razão de duração, distância RMS, distância MFCC nas bordas e penalidade de outro take.
  - Fórmula de seleção:
    $$C(u) = w_{\text{ctx}} C_{\text{ctx}} + w_{F} |\Delta F_{0}| + w_{d} |\ln(d_u / d^*)| + w_{e} |\Delta E| + w_{j} \|\text{MFCC}_b - \text{MFCC}_a\|_2 + w_{t} \mathbb{1}_{\text{outro}}$$
  - Adaptação moderada via `praat-parselmouth` (TD-PSOLA: `±3 st`, `0,75×–1,35×`), sempre trazendo **oclusão + burst** em plosivas.
  - Integração direta com o badge `PALAVRA CORTADA` do Índice (`3B-idx`) e com as propostas de corte do `3D`.

### `4H.3` — Acoustic Matching CPU & QA Gate Automatizado (100% CPU)
- **Módulos novos:** `src/audio/acoustic_match.py`, `src/audio/qa_emenda.py`.
- **Pipeline determinístico em 4 camadas:** (1) pré-limpeza opcional (`nara_wpe` ou `DPDFNet` leve) quando o doador vier de take reverberante/ruidoso; (2) **Match EQ** via LTAS em frames vozeados (suavização ERB / 1/3 de oitava, clamping `±9–12 dB`, **FIR fase mínima** `scipy.signal.minimum_phase`); (3) **Reverb Match** paramétrico leve em CPU (estimativa `RT60`/`DRR` inspirada no `Mimetic` + `pyroomacoustics`, com slider *Wet/Dry*); (4) loudness K-weighted local (`pyloudnorm`) + injeção de Room Tone (`4H.1`) + costura fase-coerente por correlação cruzada (`±1` período de `F0`).
- **QA Gate Local (`< 50 ms` em CPU):**
  - Checagens DSP na janela `±50 ms` da costura: high-pass 25 Hz anti-DC, salto de 1ª/2ª derivada (clique fora de plosiva), `ΔF0 > 1,5 st` em fronteira vozeada, degrau de sub-bandas de piso `> 2,5 dB` (4 bandas: 30–150 Hz, 150–1 kHz, 1–4 kHz, 4–12 kHz) e MCD/fluxo espectral anormal.
  - Métricas neurais ONNX CPU via `speechonnxmetrics`: **NISQA** (`Discontinuity` e `Coloration`), **DNSMOS** (`BAK` e `SIG`) e **UTMOS**.
  - Devolve selo (`verde | âmbar | vermelho`) + motivos legíveis para a UI e ranqueia automaticamente candidatos do *Harvester* e do futuro *Best-of-N*.

### `4H.4` — Trilha Estação GPU: Reparo Vocal Neural (Adiado p/ Máquinas com GPU)
> **Quando ativar:** quando estivermos trabalhando nas máquinas com GPU dedicada (**RTX A4000 16 GB** ou **cluster UEG 7×16 GB**) ou via worker remoto BYOK do Estágio `7C`. Roda em worker/venv isolado (`.venv-audio-gpu`, mesmo padrão do `.venv-nemo`), mantendo o Talho principal 100% funcional sem GPU.

Seguindo a política de **catálogo em duas vias** do Estágio `7C`:

| Via de Licença | Modelo / Ferramenta | Papel no `4H.4` | VRAM Estimada | Observações PT-BR |
| :--- | :--- | :--- | :--- | :--- |
| **Padrão Permissiva** (comercial OK) | **ChatterboxVC (`S3Gen`, MIT)** | **STS / Guia Vocal humano (3 s)** — prioridade nº 1 | 4–6 GB | Cross-lingual nativo; excelente sotaque PT-BR; saída seca passa pelo `4H.3` |
| **Padrão Permissiva** (comercial OK) | **Qwen3-TTS (Apache-2.0)** / **Chatterbox PT-BR (MIT)** | Pick-ups e frases completas | 4–8 GB | Nativos PT-BR; não usar para 1 sílaba isolada |
| **Padrão Permissiva** (comercial OK) | **FiNS / Rec-RIR** | *Blind RIR Estimation* neural para Reverb Match | 2–4 GB | Substitui o estimador paramétrico do `4H.3` com mais realismo |
| **Padrão Permissiva** (comercial OK) | **ProMoNet / SiFi-GAN** | Edição de prosódia extrema (`> ±4 st`) | 2–4 GB | Quando TD-PSOLA degradar |
| **Padrão Permissiva** (comercial OK) | **ZipVoice (Apache-2.0, `sherpa-onnx`)** | Candidato futuro p/ fine-tune próprio de infilling PT-BR | 2–4 GB | 123M params, até 30× mais rápido; roda em `sherpa-onnx` |
| **Isolada Opt-In** (GPL / NC com aviso) | **Seed-VC v2 (GPL-3.0)** | STS *in-context* (herda textura/sala melhor) | 4–8 GB | Processo/worker separado por copyleft |
| **Isolada Opt-In** (GPL / NC com aviso) | **VoiceCraft-X (CC-BY-NC-4.0)** | Inpainting bidirecional por texto (`[ant] [MASK] [seg]`) | 8–16 GB | Melhor open-source nativo PT-BR (EMNLP 2025) |
| **Isolada Opt-In** (GPL / NC com aviso) | **F5-TTS `speech_edit.py` + `firstpixel/F5-TTS-pt-br` (CC-BY-NC-4.0)** | Inpainting NAR alternativo por texto | 4–6 GB | Bom em 2+ palavras; quebra em 1 sílaba sem janela expandida |

- **Nota de licenças (isolar não é proibir de usar):** manter `Seed-VC v2` (GPL-3.0), `VoiceCraft-X` e `F5-TTS-pt-br` (CC-BY-NC-4.0) em worker/catálogo separado **não significa deixar de usá-los** — significa apenas mantê-los claramente etiquetados e instalados à parte para uso real na bancada, em pesquisa e em projetos compatíveis com a licença, deixando a via permissiva (`ChatterboxVC` MIT / `Qwen3-TTS` Apache-2.0) destacada para entregas comerciais/festivais.
- **Protocolo obrigatório anti-artefato (`< 300 ms`):** nunca mascarar/gerar apenas 1 sílaba. Expandir sempre para a tríade **`[palavra anterior + palavra alvo + palavra seguinte]`** com `left_margin = right_margin = 80–150 ms`, gerar `Best-of-N` (`N = 3–5`), ranquear pelo QA Gate (`4H.3`), passar pelo Acoustic Matching e fazer splice cirúrgico apenas no trecho necessário.
- **Transparência sem bloqueio ao editor (ligada ao bloco `4I`):** não há bloqueio artificial no software — a decisão final sobre usar ou não IA é sempre do **editor, diretor ou produtor**. Toda intervenção grava proveniência explícita (`ia_sts` ou `ia_inpainting`), mantém o original intacto, exibe selo âmbar na timeline e entra automaticamente no **Relatório de Proveniência, Uso de IA & Memória de Trabalho (`4I`)**, servindo tanto ao jurídico/clearance quanto como relatório técnico do trabalho.

### `4H.5` — Visão Futura: Modo Foley & Ambiência Sincronizada ao Vídeo (Estação GPU / `7C`)
Previsto para depois do `4H.4`, aproveitando a mesma infraestrutura de GPU e de *Acoustic Matching*:
- **Objetivo:** gerar e sincronizar efeitos de Foley/SFX e ambiências diegéticas a partir do vídeo da cena + eventos/texto (passos, porta, tecido, copo, chuva distante).
- **Candidatos de bancada futura (verificar licenças/pesos 2026+ na época):** **MMAudio**, **Stable Audio Open / Small**, **FoleyCrafter** e novos modelos open-source sincronizados a vídeo (separados no mesmo catálogo de duas vias: permissiva vs NC isolada).
- **Diferencial no Talho:** todo Foley gerado entra numa pista `role: "sfx"` com selo `IA Foley` e passa automaticamente pelo **Acoustic Matching (`4H.3`/`4H.4`)** — Match EQ + Reverb/RIR da sala + cama compatível do `4H.1` — para soar fisicamente dentro da locação real, não como áudio de biblioteca colado.

### 3.1 Contratos, Rotas, MCP e UI
- **Persistência não-destrutiva (sem quebrar `grafo_audio.py` no início):** todo reparo ou síntese exporta WAV 48 kHz 24-bit em `data/audio_tratado/<video_id>/<hash>.wav` e aplica o efeito `audio_render` já suportado pelo Player, Export FFmpeg e OTIO, acrescido dos metadados opcionais:
  - `proveniencia`: `"room_tone_static" | "room_tone_complex" | "real_harvest" | "dsp_prosodia" | "ia_sts" | "ia_inpainting" | "ia_foley"`
  - `qa_metrics`: `{ "status": "verde|ambar|vermelho", "nisqa_disc": ..., "dnsmos_bak": ..., "delta_f0_st": ..., "floor_step_db": ... }`
- **Rotas REST planejadas (todas com `Depends(require_local_auth)`):**
  - `POST /api/audio/room-tone/analyze` e `POST /api/audio/room-tone/generate`
  - `POST /api/audio/cirurgia/snap`, `POST /api/audio/cirurgia/fechar-frase`, `POST /api/audio/cirurgia/respiracao`
  - `POST /api/audio/harvester/index` e `POST /api/audio/harvester/search`
  - `POST /api/audio/match` e `POST /api/audio/qa-emenda`
- **Tools MCP (`src/tools/`):** `gerar_room_tone`, `buscar_rabicho_real`, `fechar_frase_cadencia`, `avaliar_emenda_audio` (todas com confirmação humana / undo atômico ou aplicadas na timeline clone do `3B`).
- **UI flat com uso intensivo do botão direito (seguindo `.agents/skills/capiau-nle-design-system/SKILL.md`):** controles enxutos dentro do Inspetor de Áudio (seções *Room Tone* e *Cirurgia de Fala*, sem aba fixa nova) + **menus de contexto de botão direito** diretamente nos cortes, lacunas/*gaps*, junções entre ângulos, respirações, intervalo `IN–OUT` (incluindo *Indexar Harvester no IN–OUT*) e selo `PALAVRA CORTADA` (`3B-idx`). Nenhum modal pesado bloqueando a edição.

---

## 4. Matriz de Sub-blocos, Hotspots, Dependências e Critérios de Pronto

| Sub-bloco | Dificuldade | Trilha | Hotspots | Dependências | Novas Deps / Licenças | Critério de Pronto / Evidência |
| :--- | :---: | :---: | :--- | :--- | :--- | :--- |
| **`4H.0`** Bancada auditiva & UX | `D2` | CPU | Nenhum (scripts + `evidencias/`) | `2B`, `4C` | `silero-vad` (MIT), `praat-parselmouth` (GPL*), `silabificador` | 5 room tones + 10 cadências + 10 rabichos reais do `Making of Monstro` + respostas §5 |
| **`4H.1`** Auto Room Tone (*Static* + *Complex*) | `D3` | CPU | Nenhum no núcleo (`src/audio/`); `H2` só na ação de timeline | `4H.0`, `2B` | `silero-vad` (MIT), `scipy`/`numpy` (já temos) | WAVs antes/depois, espectrograma, sem *chugging* audível, timeline de teste no `project_id = 2`, 0 regressão em `pytest tests/render_regressao -k canonico` |
| **`4H.2`** Snap fonético, `H+L* L%` & *Harvester* | `D3/D4` | CPU | `H2`/`H5` (integração `PALAVRA CORTADA` / Inspetor) | `4H.1`, `4C`, `3B-idx` | `praat-parselmouth`*, `silabificador`, `phonemizer`+`espeak-ng` ou `bournemouth-forced-aligner` | 10 rabichos + 10 frases fechadas avaliadas A/B na timeline de teste `project_id = 2`, selo `real_harvest` / `dsp_prosodia` |
| **`4H.3`** Acoustic Matching CPU & QA Gate | `D3` | CPU | Nenhum no núcleo (`src/audio/`) | `4H.1`, `4H.2` | `pyloudnorm` (MIT), `pyroomacoustics` (MIT), `speechonnxmetrics` (ONNX CPU) | Relatório antes/depois com NISQA/DNSMOS, `ΔF0`, degrau de piso `< 2,5 dB` e documentação pós-merge (Seção 6.5) |
| **`4H.4`** Reparo Vocal Neural (STS / Inpainting / RIR) | `D4` | **Estação GPU** | Worker isolado (`.venv-audio-gpu` / `7C`) | `4H.3`, `7C`, GPU dedicada | Permissiva (`ChatterboxVC` MIT, `Qwen3-TTS` Apache-2.0, `FiNS`, `ZipVoice`) + Isolada opt-in p/ uso real (`Seed-VC` GPL, `VoiceCraft-X`/`F5-TTS` NC) | Bancada PT-BR na A4000 / UEG, *Best-of-N* ranqueado pelo QA Gate, selo âmbar `IA` + proveniência exportável no Relatório `4I` (sem bloqueio ao editor) |
| **`4H.5`** Modo Foley & Ambiência Sincronizada | `D4` | **Estação GPU** | Worker isolado (`7C`) | `4H.3`, `4H.4`, GPU dedicada | Bancada futura 2026+ (MMAudio / Stable Audio / FoleyCrafter, duas vias) | Foley sincronizado ao vídeo na pista `sfx` + Acoustic Matching automático da cena |

> **Nota sobre licença do `praat-parselmouth` (GPL-3.0):** compatível com o projeto (`GPL-3.0-or-later`, conforme registrado em `docs/planos/NOVOS_PLANOS_IAS_2026-11.md` §2). Alternativa permissiva caso necessário: `maxrmorrison/psola` (MIT) ou `PyTSMod` (MIT).
> **Nota sobre Gate `H3`:** `4H.1` não altera schema SQLite. O cache do *Phoneme Harvester* (`4H.2`) começa em `data/cache/harvester/` (SQLite/JSON auxiliar descartável e reconstruível); só sobe para o banco principal num Gate `H3` futuro se for compartilhado via `sync.py`.

---

## 5. Perguntas da Fase 0 (UX & Prioridades antes de codar `4H.1`)

1. **Modo padrão de Room Tone na timeline:** começar sempre como **Preencher Gaps** (regra de cinema, evita *double noise floor*) com opção de **Gerar Clipe Reutilizável**? *(Recomendado: sim.)*
2. **Ordem de entrega na Trilha CPU:** prefere **`4H.1` (Room Tone) primeiro** — menor risco, resultado imediato em qualquer corte — ou **`4H.2` (Cadência + *Harvester*)** primeiro? *(Recomendado: `4H.1` → `4H.2` → `4H.3`.)*
3. **Gatilho do *Phoneme Harvester*:** indexar o projeto inteiro em segundo plano após a transcrição ou **sob demanda** (apenas nos vídeos/falantes da cena quando clicar em "Buscar rabicho")? *(Recomendado: sob demanda por cena/falante, evitando custo de CPU em brutos não usados.)*
4. **Onde ficam os controles na UI:** tudo compacto dentro do **Inspetor de Áudio** (seções *Room Tone* e *Cirurgia de Fala*) + atalhos no menu de contexto do corte e no badge `PALAVRA CORTADA`? *(Recomendado: sim, sem nova aba fixa.)*
5. **Trava ética por projeto (`4H.4`):** quer uma chave explícita **"Modo Documentário / Prova (bloquear IA generativa de fala)"** nas configurações do projeto, permitindo sempre `4H.1–4H.3` (áudio real/DSP) e bloqueando `4H.4`? *(Recomendado: sim.)*
6. **Vias de licença no `4H.4`:** manter `ChatterboxVC` (MIT) como padrão na Estação GPU e isolar `Seed-VC` (GPL) / `VoiceCraft-X` & `F5-TTS PT-BR` (NC) com aviso explícito de uso não-comercial, igual ao `7C`? *(Recomendado: sim.)*
7. **Série de vídeos didáticos (`PLANO_SERIE_VIDEOS_AUDIO_TALHO.md`):** usar os primeiros testes da bancada `4H.0` no `Making of Monstro` já como exemplos reais A/B dos Episódios 1 a 6? *(Recomendado: sim — ou trechos autorizados para divulgação.)*

### Decisões (22/12/2026)

| # | Tema | Decisão Fechada |
| :---: | :--- | :--- |
| **1** | Modo padrão de Room Tone na timeline | **Sim** — começar como **Preencher Gaps** (regra de cinema, evita *double noise floor*) com opção de **Gerar Clipe Reutilizável**. |
| **2** | Ordem de entrega na Trilha CPU | **Sim** — **`4H.1` (Room Tone) → `4H.2` (Cadência + *Harvester*) → `4H.3` (Acoustic Matching + QA)**. |
| **3** | Gatilho do *Phoneme Harvester* | **Sob demanda com 3 escopos:** cena/falante do clipe selecionado, **trecho `IN–OUT`**, ou **timeline inteira**. |
| **4** | Onde ficam os controles na UI | **Sim, com uso forte do botão direito:** seções compactas no Inspetor de Áudio + menus de contexto em cortes, gaps, junções, `IN–OUT` e badge `PALAVRA CORTADA` (sem nova aba fixa). |
| **5** | Bloqueio ético por projeto (`4H.4`) | **Não bloquear.** A decisão cabe ao editor, diretor ou produtor. Em contrapartida, o Talho deve gerar ao final um **relatório completo do que foi usado no programa** (**novo bloco `4I` no Grande Plano**), cobrindo todo uso de IA para o **jurídico** e como **relatório de trabalho**. |
| **6** | Vias de licença no `4H.4` | **Sim, deixando claro que isolar não significa deixar de usar:** `ChatterboxVC` (MIT) como padrão comercial e `Seed-VC` (GPL) / `VoiceCraft-X` & `F5-TTS PT-BR` (NC) separados com aviso claro, mas disponíveis para uso real em bancada e projetos compatíveis. |
| **7** | Exemplos reais na série de vídeos | **Sim** — usar os primeiros testes da bancada `4H.0` no `Making of Monstro` já como exemplos A/B dos episódios iniciais. |

---

## 6. Referências Verificadas

- **Ofício de Pós-Produção:** John Purcell (*Dialogue Editing for Motion Pictures*); Jay Rose (*Producing Great Sound for Film and Video*); Ric Viers (*The Location Sound Bible*); Transom.org / NPR Training; iZotope RX *Ambience Match* (Static vs Complex); Todd-AO *Absentia DX*; Steinberg *SpectraLayers*; Audiokids *Undertone 2*; Descript *Room Tone & Regenerate*; Premiere Pro *Generative Extend*; DaVinci Resolve Studio 20 (*AI Voice Convert*); Respeecher; Accentize *Chameleon* / *dxRevive*; Supertone *Clear*; Hush *Pro*.
- **Room Tone, DSP & Separação:** McDermott & Simoncelli (2011, *Neuron*); Diemo Schwarz (2011, DAFx-11); Lu et al. (2004, *Audio Textures*); `snakers4/silero-vad` (MIT); `Rikorose/DeepFilterNet` (MIT/Apache-2.0); `suwoncjh/multichannel-ambient-noise-synthesis` (SCM); `KAIST-MACLab/PyTSMod` (MIT); `Muges/audiotsm` (MIT).
- **Alinhamento PT-BR, Harvesting & Cadência:** `MahmoudAshraf97/ctc-forced-aligner`; `speech-industry/bournemouth-forced-aligner`; `facebook/wav2vec2-lv-60-espeak-cv-ft`; `TigreGotico/silabificador`; `bootphon/phonemizer` + `espeak-ng`; Moraes & Frota (*InAPoP* — entonação PT-BR `H+L* L%`); Jin et al. (2017, *VoCo*, SIGGRAPH); Morrison et al. (2021, *Context-Aware Prosody Correction*, ICASSP); `YannickJadoul/Parselmouth`; `interactiveaudiolab/penn`; `Dream-High/RMVPE`.
- **Acoustic Matching & QA:** `sebedard-creator/Mimetic` (alternativa CPU ao Chameleon/Dialogue Match); `kyungyunlee/fins` (FiNS); `Audio-WestlakeU/Rec-RIR`; `LCAV/pyroomacoustics`; `fgnt/nara_wpe`; `pyloudnorm`; `TigreGotico/speechonnxmetrics` (NISQA, DNSMOS, UTMOS em ONNX CPU).
- **Speech Editing / Clonagem (Estação GPU `4H.4`):** `resemble-ai/chatterbox` (`ChatterboxVC` MIT & `Chatterbox-Multilingual-pt-br`); `QwenLM/Qwen3-TTS` (Apache-2.0); `k2-fsa/ZipVoice` (Apache-2.0); `Plachtaa/seed-vc` (GPL-3.0); `zszheng147/VoiceCraft-X` (EMNLP 2025, CC-BY-NC-4.0); `SWivid/F5-TTS` + `firstpixel/F5-TTS-pt-br` (CC-BY-NC-4.0); `jasonppy/VoiceCraft` (ACL 2024).
