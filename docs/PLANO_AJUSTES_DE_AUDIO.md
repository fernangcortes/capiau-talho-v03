# Plano de Implementação — Ajustes de Áudio no painel "Ajustes"

> **Documento de trabalho.** Marque as tasks com `[x]` conforme concluídas.
> **Modo de trabalho:** uma etapa por vez, com **parada obrigatória para testes do usuário** ao final de cada uma. Nenhuma etapa começa sem o OK da anterior.
> Origem: medições reais feitas em 23/08/2026 sobre `entrevista-arte-julia-e-virshna.mts`.

## Convenções herdadas (valem aqui também)

- **Tudo configurável**: todo parâmetro novo entra em `settings_registry.py` com default = comportamento atual. Nada hardcoded.
- **Console cp1252**: nenhum `print`/log em Python pode ter `→`, `≤`, `≥` ou emoji. Usar `->` e `<=`. Nunca logar dentro de `try` amplo.
- **Risco de wheel no Python 3.14**: testar `pip install --dry-run --no-deps <pkg>` antes de cada etapa. Já verificado nesta máquina em 23/08/2026:

  | pacote | wheel cp314 win_amd64 | veredito |
  |---|---|---|
  | `sherpa-onnx` 1.13.6 | sim | instalado e testado, funciona |
  | `soundfile` 0.14.0 | sim | ok |
  | `pyloudnorm` 0.2.0 | sim (puro Python) | ok |
  | `pedalboard` 0.9.24 | sim | ok, mas ver ressalvas na Etapa 6 |
  | `deepfilternet` | **não** (PyPI para até 3.11) | descartado |

- **Servidor sem `--reload`**: relançar por `scripts/launch_detached.py` depois de mexer em código do servidor.
- **Lote fora do servidor**: processamento em lote roda por worker dedicado, nunca dentro do processo do FastAPI.

---

## 1. Contexto: o que as medições provaram

Trecho 6:45–8:15 da entrevista Julia + Virshna (a janela de 90 s com menor confiança média de transcrição do arquivo: 0,937 contra 0,969 da média):

| arquivo | LUFS-I | true peak | piso de ruído | LRA | amostras estouradas |
|---|---|---|---|---|---|
| original | −10,4 | **+1,5 dBTP** | −27,0 dB | 4,5 | **669** |
| DPDFNet, atenuação 6 dB | −11,9 | +0,1 | −32,7 dB | 6,6 | 332 |
| DPDFNet, atenuação 12 dB | −12,4 | +0,1 | −38,7 dB | 8,8 | 362 |
| DPDFNet, sem limite | −12,3 | +0,1 | **−∞** | 9,4 | 377 |
| declip + DPDFNet 12 + speechnorm + loudnorm | **−15,3** | **−3,7** | −41,3 dB | 5,2 | **1** |

Três conclusões que estruturam este plano:

1. **Denoise sozinho não entrega.** As três variantes de IA continuam a −12 LUFS com pico acima de 0 dBFS: fora de qualquer especificação. Quem resolveu foi a cadeia inteira.
2. **O parâmetro de atenuação é honesto.** Pedido 6 dB, entregue 5,7. Pedido 12, entregue 11,7. É controle utilizável, não um botão vago.
3. **Atenuação sem limite destrói ambiência.** Piso de ruído em −∞ é silêncio digital absoluto entre falas. Nunca deve ser o default; entra na UI apenas como modo explícito e avisado.

E o custo, medido nesta máquina (i7-8550U, 4 núcleos, sem CUDA):

| motor | RTF | velocidade | saída |
|---|---|---|---|
| DPDFNet 48 kHz | 0,82 | **1,2× tempo real** | 48 kHz |
| GTCRN | 0,28 | 3,5× tempo real | **16 kHz** (só prévia/ASR) |
| ffmpeg (loudnorm, astats, declip) | ~0,01 | ~90× tempo real | nativo |

**1,2× tempo real inviabiliza denoise automático no ingest** (o acervo inteiro seriam ~13,8 h de CPU). Vira ação sob demanda, por clipe. As ferramentas de ffmpeg, ao contrário, são praticamente instantâneas e podem rodar em qualquer lugar.

---

## 2. Princípio arquitetural: dois tipos de ajuste

Esta é a decisão que organiza tudo. Os efeitos de vídeo já existentes (`transform`, `color`, `crop`, `ken_burns`) são **ao vivo**: mudam o parâmetro e o Program redesenha. Áudio não cabe todo nesse modelo.

**Tipo A — Ao vivo (nunca gera arquivo).**
Ganho, fades, EQ, gate e compressão rodam no navegador via WebAudio, aplicados sobre o mesmo `<video>`/`<audio>` que o player já usa. Latência zero, reversível, sem worker. É a extensão natural do que `player.js:1799` já faz com `{type:"volume"}`.

**Tipo B — Renderizado (gera arquivo derivado).**
Declip, denoise por IA, dereverb, nivelamento por análise de duas passagens, Auphonic e VST rodam offline num worker, produzem um WAV tratado, e o clipe passa a apontar para ele. Irreversível na prática — por isso o original **nunca** é tocado e o clipe guarda um ponteiro, não uma substituição.

O painel precisa deixar essa fronteira visível para o usuário: o que muda na hora e o que entra numa fila.

```
Clipe de áudio selecionado
        |
        +-- Tipo A (ao vivo, WebAudio) ......... ganho, fade, EQ, gate, comp
        |
        +-- Tipo B (renderizado, worker) ....... declip, denoise, loudness, nuvem, VST
                    |
                    +-- data/audio_tratado/{video_id}/{hash_cadeia}.wav
                    |
                    +-- clip.effects += {type:"audio_render", ref:"...", chain:[...]}
```

---

## 3. Modelo de dados

Os efeitos vivem em `clip.effects`, dentro de `timeline.sequence_json`. **Não há migração de schema para os efeitos** — o JSON já é livre. Tipos novos:

```jsonc
// Tipo A — ao vivo
{ "type": "audio_eq",       "hpf": 80, "low": 0, "mid": 0, "high": 0, "disabled": false }
{ "type": "audio_dynamics", "gate_db": -45, "comp_ratio": 2.0, "comp_thresh_db": -18, "makeup_db": 0 }

// Tipo B — ponteiro para arquivo renderizado
{ "type": "audio_render",
  "engine": "local|auphonic|daw",
  "ref": "data/audio_tratado/6/a91c3f2e.wav",
  "chain": ["adeclip", "dpdfnet:12", "speechnorm", "loudnorm:-16"],
  "status": "pending|running|ready|failed",
  "analysis_before": { "lufs": -10.4, "tp": 1.5, "nf": -27.0, "lra": 4.5, "clip_pct": 0.651 },
  "analysis_after":  { "lufs": -15.3, "tp": -3.7, "nf": -41.3, "lra": 5.2, "clip_pct": 0.0 } }
```

**Cache por hash da cadeia**: `hash_cadeia = sha256(video_id + in + out + chain_normalizada)`. Reaplicar a mesma cadeia reusa o arquivo em vez de reprocessar 13 minutos. Igual à lógica de proxies.

**Migração necessária (uma só)**: tabela `audio_render` em `src/db/schema.py`, com `PRAGMA table_info` + `CREATE TABLE IF NOT EXISTS`, guardando `video_id, in_s, out_s, chain_hash, chain_json, path, status, analysis_json, created_at`. Serve para limpar cache órfão e para o painel de Tarefas saber o que está na fila.

---

## 4. Onde entra na UI

Ponto de inserção exato: `renderAdjustmentsPanel(clip)` em [timelineInteraction.js:8717](../src/ui/js/timelineInteraction.js#L8717), que já desenha as seções `transform`, `crop`, `color`, `volume` e `fades` — cada uma com o par de botões `btn-adj-bypass` / `btn-adj-reset` e `data-section`. As seções novas seguem o mesmo padrão, com `data-section="audio_eq"`, `"audio_dynamics"` e `"audio_render"`.

A condição de exibição já existe no arquivo: `isAudioTrack` (linha 996) e `partnerAudioClip` via `link_id` (linha 999). **A seção de áudio aparece quando o clipe é de áudio ou quando é vídeo com áudio vinculado** — que é exatamente o "clicamos em um vídeo com áudio na timeline" do pedido.

Layout proposto da aba:

```
┌ DIAGNÓSTICO ────────────────────────────── [Analisar] ┐
│  Loudness  -10,4 LUFS      (alvo -16)       ALTO      │
│  Pico real  +1,5 dBTP                       ESTOUROU  │
│  Clipping   0,65% das amostras              GRAVE     │
│  Ruído     -27,0 dB                         ALTO      │
│  Dinâmica   LRA 4,5                         ESMAGADA  │
│  > Sugestão: "Resgate de captação estourada"          │
└───────────────────────────────────────────────────────┘

┌ AO VIVO ─────────────────────── [bypass] [reset] ─────┐
│  Ganho      [────●─────]  0,0 dB                      │
│  Corte grave (HPF) [──●───] 80 Hz                     │
│  Graves / Médios / Agudos  [-][0][+]                  │
│  Gate  [──●──] -45 dB     Compressor [──●──] 2:1      │
└───────────────────────────────────────────────────────┘

┌ TRATAMENTO (gera arquivo) ────────────────────────────┐
│  Preset: [ Resgate de captação estourada        ▾ ]   │
│    [x] Reparo de clipping (adeclip + adeclick)        │
│    [x] Redução de ruído IA  atenuação [──●──] 12 dB   │
│    [ ] Sem limite de atenuação  (destrói ambiência)   │
│    [x] Nivelar fala (speechnorm)                      │
│    [x] Loudness alvo [-16 LUFS ▾]  teto [-1,5 dBTP ▾] │
│  Motor: (•) Local  ( ) Auphonic  ( ) Enviar para DAW  │
│  Estimativa: 1,2x tempo real -> ~1 min 50 s           │
│                          [ Prever 15 s ]  [ Aplicar ] │
└───────────────────────────────────────────────────────┘

┌ RESULTADO ────────────────────────────────────────────┐
│  A/B: (•) Tratado  ( ) Original      [Descartar]      │
│  -15,3 LUFS · -3,7 dBTP · ruído -41,3 dB · clip 0%    │
└───────────────────────────────────────────────────────┘
```

O botão **"Prever 15 s"** é o que torna isso usável a 1,2× tempo real: processa só 15 segundos a partir do playhead (~18 s de espera) para o usuário decidir antes de comprometer 13 minutos.

---

## 5. Pré-análise inline

Roda sobre o intervalo in/out do clipe, não sobre o arquivo inteiro. Um único passe de ffmpeg com dois filtros:

```bash
ffmpeg -v error -ss <in> -t <dur> -i <src> -map 0:a:0 -af ebur128=peak=true,astats -f null -
```

Medido a ~90× tempo real: um clipe de 90 s analisa em ~1 s; a entrevista inteira, em ~10 s. Cabe numa chamada síncrona da API sem worker.

Extrai: `LUFS-I`, `LRA`, `true peak`, `Noise floor dB`, `Abs Peak count`, `Crest factor`, `RMS level`. Mais dois derivados úteis:

- **`clip_pct`** — fração de amostras em fundo de escala. Acima de 0,05% já é audível.
- **`estereo_real`** — correlação L/R. Na entrevista deu 0,99937, ou seja, mono duplicado: somar para mono é seguro. Abaixo de ~0,95 significa duas fontes distintas e **cada canal precisa ser processado separadamente** — o modelo é mono e processar o par junto borra as duas vozes.

Rota nova: `GET /api/video/{id}/audio/analysis?in=&out=` em `src/api/routes/media.py`, com cache em `audio_render.analysis_json`.

---

## 6. Catálogo de ajustes

| Ajuste | Ferramenta | Tipo | Custo | Observação |
|---|---|---|---|---|
| Ganho / volume | já existe (`el.volume`) | A | zero | manter |
| Fade in/out | já existe (`crossfade`) | A | zero | manter |
| Corte de graves (HPF) | WebAudio `BiquadFilter` | A | zero | 80 Hz mata ruído de mesa e vento |
| EQ 3 bandas | WebAudio `BiquadFilter` | A | zero | |
| Gate | WebAudio (custom) | A | zero | |
| Compressor | WebAudio `DynamicsCompressor` | A | zero | |
| De-esser | ffmpeg `deesser` | B | instantâneo | |
| Reparo de clipping | ffmpeg `adeclip` + `adeclick` | B | instantâneo | **antes** do denoise, sempre |
| Remoção de zumbido | ffmpeg `anlmdn` / notch `biquad` | B | instantâneo | 50/60 Hz de rede elétrica |
| Denoise clássico | ffmpeg `afftdn` | B | instantâneo | fallback sem IA |
| Denoise RNNoise | ffmpeg `arnndn` | B | instantâneo | já embutido no ffmpeg local |
| **Denoise IA** | **sherpa-onnx + DPDFNet 48 kHz** | B | **1,2× tempo real** | com `attenuation_limit_db` |
| Denoise leve (prévia) | sherpa-onnx + GTCRN | B | 3,5× tempo real | sai em 16 kHz, só prévia |
| Nivelar fala | ffmpeg `speechnorm` | B | instantâneo | |
| Normalizar loudness | ffmpeg `loudnorm` **2 passes** | B | instantâneo | 1 passe errou 0,7 LU na medição |
| Teto de pico | ffmpeg `alimiter` | B | instantâneo | |
| Dereverb / AutoEQ / BWE | Auphonic (nuvem) | B | 2 h/mês grátis | não há equivalente local decente |

Nada nessa lista precisa ser instalado além do `sherpa-onnx` + `soundfile`. Todo o resto já está no `ffmpeg 7.1.4` desta máquina — verificado.

---

## 7. Presets automáticos a partir da pré-análise

Regras derivadas das medições reais, não de chute. Ficam em `settings_registry.py` como limiares editáveis:

| Condição medida | Consequência |
|---|---|
| `true_peak > 0` **ou** `clip_pct > 0,05%` | liga `adeclip`+`adeclick`; marca o clipe como **CLIPADO** |
| `noise_floor > -35 dB` | liga denoise IA; `atenuação = clamp(-45 - noise_floor, 6, 18)` dB |
| `noise_floor` entre −35 e −45 dB | sugere denoise leve (6 dB) como opcional |
| `LUFS-I` fora de alvo ±1 LU | liga `loudnorm` de 2 passes para o alvo do projeto |
| `LRA < 5` | **não** aplicar `speechnorm` forte — já está esmagado, comprimir de novo piora |
| `LRA > 12` | liga `speechnorm` / leveler |
| `correlação L/R < 0,95` | processa canais separados e avisa "duas fontes detectadas" |

Aplicando à entrevista: piso −27 dB dá atenuação 18 dB (o teto), clipping 0,65% liga o reparo, LRA 4,5 **bloqueia** o `speechnorm` forte. Ou seja, a regra teria sugerido sozinha quase exatamente a cadeia que funcionou.

**Presets nomeados** (em `PRESETS` de `settings_registry.py`):

- `voz_limpa` — HPF 80 + denoise 6 dB + loudnorm. Para entrevista já bem captada.
- `resgate_estourado` — adeclip + denoise 12–18 dB + loudnorm + limiter. O caso Julia + Virshna.
- `ambiencia_preservada` — denoise 6 dB, sem speechnorm, sem limiter. Para plano de rua, feira, som direto.
- `so_entrega` — apenas loudnorm 2 passes + limiter. Não toca no timbre.
- `previa_rapida` — GTCRN + loudnorm, para ouvir em segundos.

---

## 8. APIs de nuvem — pesquisa e recomendação

| Serviço | Endpoint / SDK | Free tier | Preço | Veredito |
|---|---|---|---|---|
| **Auphonic** | `POST https://auphonic.com/api/simple/productions.json`, Bearer token | **2 h/mês, recorrente** | ~US$11/mês por 9 h | **Integrar primeiro.** Único que faz leveler, AutoEQ, dereverb e BWE |
| Adobe Enhance | API corporativa (~US$0,02/min) + conector MCP `media_enhance_speech` | 1 h/dia no navegador | US$1,20/h na API | Ressintetiza a voz. Só resgate; destrói ambiência |
| Diffio | REST + SDK Python/JS | 60 min/mês, **sem download** | pay-as-you-go, US$5 de crédito | Free tier inútil (não baixa o arquivo) |
| ElevenLabs | Voice Isolator | ~20 min/mês | por crédito | Caro por hora; só isolamento |

**Recomendação: um único provedor de nuvem, Auphonic, atrás de uma interface.**

```python
# src/services/audio_cloud.py
class AudioCloudProvider(Protocol):
    def submit(self, wav: Path, algorithms: dict) -> str: ...   # -> uuid
    def poll(self, uuid: str) -> dict: ...                      # -> {status, progress}
    def fetch(self, uuid: str, dest: Path) -> Path: ...
```

Primeira implementação `AuphonicProvider`. Chave em `settings_registry` como `secret`, no mesmo padrão de `api.assemblyai_key`.

### Mapa da pré-análise para o bloco `algorithms` do Auphonic

O Auphonic aceita algoritmos explícitos no JSON API, então a pré-análise local pode montar o preset sem o usuário abrir o site:

| Medição local | Campo Auphonic |
|---|---|
| alvo de entrega do projeto | `loudnesstarget` (−13 a −31), `normloudness: true` |
| teto de pico configurado | `maxpeak` (0 a −6 dBTP) |
| `noise_floor` | `denoise: true`, `denoiseamount` = mesmos dB da regra da seção 7 |
| ruído estável × variável | `denoisemethod`: `static` (preserva música e ambiência) × `dynamic` |
| caso de resgate extremo | `denoisemethod: speech_isolation` + `filtermethod: studiovoice` |
| agudos ausentes (material de arquivo) | `filtermethod: bwe` |
| padrão de entrevista | `filtermethod: autoeq` |
| `LRA` | `leveler: true` + `levelerstrength` proporcional |
| documentário | `silence_cutter: false`, `filler_cutter: false` — **nunca cortar automático** |

O `denoisemethod: static` do Auphonic é justamente o que remove chiado e ventilador **mantendo música e ambiência** — a função que o DPDFNet não tem. É o motivo de valer a pena manter o serviço para as peças finais.

---

## 9. DAW e Waves Clarity Vx

**O Talho não é mixador, e não deve virar um.** O que ele faz é pré-tratamento por clipe e conformação. A mixagem final — equilíbrio entre voz, música e ambiência, ducking, espacialização, checagem em vários sistemas de reprodução — é trabalho de DAW (Reaper, Audition, ou a página Fairlight do Resolve). O plano prevê a ponte, não a substituição.

**Modo recomendado: ida e volta por arquivo.**

1. Botão "Enviar para DAW" exporta o áudio do clipe (ou os stems da sequência) em WAV 48 kHz 24 bits, sem tratamento, com o timecode preservado.
2. O usuário trata na DAW com o que quiser — inclusive Clarity Vx.
3. O arquivo tratado volta para uma pasta observada (`watch/audio_daw/`), com o mesmo nome-base.
4. O `src/ingest/watcher.py` reconhece, e o clipe ganha `{type:"audio_render", engine:"daw"}`.

Isso é robusto, não depende de licença de plugin dentro do Talho e funciona com qualquer ferramenta que o usuário já tenha.

**Modo avançado (opcional): hospedar o VST3 direto, via `pedalboard`.**

Tecnicamente possível — `pedalboard 0.9.24` tem wheel `cp314` para Windows, confirmado. Mas com três ressalvas reais:

- **Waves usa formato "shell"**: um `.vst3` contém vários plugins, então é obrigatório passar `plugin_name="Clarity Vx"` no `load_plugin()`, e o Waves Local Server precisa estar ativo com a licença válida.
- **Há bug conhecido de crash** ao carregar VST3 em `pedalboard >= 0.9.7`, que derruba o interpretador Python sem exceção capturável.
- Consequência de arquitetura: **isolar em subprocesso**, no mesmo padrão que o projeto já usa para o OTIO no venv 3.12. Um plugin que trava não pode levar o servidor junto.

Custo: Clarity Vx custa US$39,99; a versão Pro, US$199,99. **Não é requisito** — a cadeia local já resolve a maior parte. E vale registrar que o shootout de 2025 comparou oito ferramentas profissionais de redução de ruído em diálogo e **nenhuma venceu os quatro cenários testados**: cada uma ganhou num tipo de ruído diferente. Não existe plugin que resolva tudo, então comprar um não encerra o assunto.

---

## 10. Exportação e conformação

O OTIO já carrega os efeitos em `clip.metadata["capiau"]` ([otio_export.py:318](../src/export/otio_export.py#L318)). Duas mudanças:

- Quando o clipe tem `audio_render` com `status: ready`, o export precisa **trocar a referência de mídia do clipe de áudio** para o WAV tratado — senão o Resolve reabre o original estourado.
- Efeitos de Tipo A (EQ, gate, compressor) **não** têm equivalente em FCPXML/EDL. Devem ser exportados como metadado informativo e listados num relatório `.txt` ao lado do export, para o mixador reproduzir na DAW. Fingir que atravessam a conformação seria pior do que declarar.

---

## Etapas

### ETAPA 1 — Pré-análise e diagnóstico (sem processar nada)
- [x] `src/media/audio_analysis.py`: parser de `ebur128` + `astats`, com `clip_pct` e correlação L/R
- [x] Rota `GET /api/video/{id}/audio/analysis?in=&out=` com cache
- [x] Seção "Diagnóstico" em `renderAdjustmentsPanel`, com selo por severidade
- [x] Testes: `tests/test_audio_analysis.py` (34 casos) + fixture real de ffmpeg em `tests/fixtures/`
- [x] Extras que a etapa exigiu: tabela `audio_render` (seção 3) e os 8 limiares `audio.analise.*` (seção 7) em `settings_registry`
- **Teste do usuário:** clicar em vários clipes e conferir se o diagnóstico bate com o que se ouve.

> **Correções que a implementação impôs ao próprio plano** (23/08/2026):
>
> 1. **O comando da seção 5 não funciona como escrito.** Com `-v error` o ffmpeg devolve
>    stderr vazio: os sumários do `ebur128` e do `astats` saem em nível INFO. O comando
>    real é `ffmpeg -v info -nostats -ss <in> -t <dur> -i <src> -map 0:a:0 -af ebur128=peak=true,astats -f null -`.
> 2. **A fórmula de atenuação da seção 7 está invertida.** `clamp(-45 - noise_floor, 6, 18)`
>    com piso −27 dá −18, que satura em 6 — o oposto do exemplo que o próprio texto dá.
>    O correto é `clamp(noise_floor - (-45), 6, 18)`, que devolve os 18 dB citados.
> 3. **Dois números da tabela da seção 1 não se reproduzem.** Rodando o ffmpeg cru na mesma
>    janela 6:45–8:15 do mesmo arquivo, esta máquina devolve `I -7,4 LUFS` (não −10,4) e
>    `Peak count 2` / `Abs Peak count 1` (não 669 amostras estouradas). Os outros três batem:
>    LRA 4,5 exato, true peak +1,7 contra +1,5, piso −26,9 contra −27,0. O arquivo inteiro
>    também não explica a diferença (dá LRA 3,5 e pico +3,4). **Consequência prática:** com
>    `clip_pct` real de 0,00005%, a regra "clipping > 0,05%" não dispara neste material — o
>    selo CLIPADO só acende pela outra metade da regra, `true_peak > 0`. O preset sugerido
>    continua saindo `resgate_estourado`, mas por um caminho diferente do descrito. **Antes da
>    Etapa 3, refazer a medição da seção 1 e reconferir os limiares que dependem dela.**

### ETAPA 2 — Ajustes ao vivo (Tipo A)
- [x] Cadeia WebAudio em `player.js` sobre o elemento existente (HPF, EQ 3 bandas, gate, compressor)
- [x] Efeitos `audio_eq` e `audio_dynamics` + bypass/reset no padrão das seções atuais
- [x] Persistência via `timelineAutosave.js` — **nenhuma linha alterada**: `performAutosave` já serializa `cuts` inteiro sem filtrar por tipo de efeito
- **Teste do usuário:** mexer nos controles durante a reprodução e confirmar resposta imediata e undo funcionando.

### ETAPA 3 — Cadeia ffmpeg renderizada (Tipo B, sem IA)
- [x] `src/media/audio_chain.py`: montador de cadeia (`adeclip`, `adeclick`, `deesser`, `speechnorm`, `loudnorm` 2 passes, `alimiter`)
- [x] Cache por `chain_hash` + tabela `audio_render` em `schema.py`
- [x] Botões "Prever 15 s" e "Aplicar"; A/B tratado × original no player
- [x] Presets `so_entrega`, `resgate_estourado`, `ambiencia_preservada` e `previa_rapida` (sem IA)
- **Teste do usuário:** rodar em 3 clipes e comparar A/B.

### ETAPA 4 — Denoise por IA local
- [ ] `pip install sherpa-onnx soundfile` — **PENDENTE, decisão do dono.** Código pronto e degradando com honestidade sem eles
- [ ] Download do `dpdfnet2_48khz_hr.onnx` — **PENDENTE, decisão do dono.** `scripts/baixar_modelo_denoise.py` pronto; URL corrigida para o release `speech-enhancement-models` (o `asr-models` dava 404), 10.596.848 bytes conferidos por HEAD. Confirmado que o `checksum.txt` do release NÃO cobre este arquivo para `data/models/` — **registrar que o release do k2-fsa não publica hash desse arquivo** (o `checksum.txt` só cobre o GTCRN); fixar o hash da primeira cópia baixada e validar contra ele nas próximas
- [x] `src/media/audio_denoise.py` com `attenuation_limit_db`, processamento por canal quando correlação < 0,95
- [x] Worker `src/worker_audio.py` no padrão de `worker_vision.py`: `worker_progress_file`, `write_worker_pid`, guarda de PID
- [x] Estimativa de tempo na UI a partir do RTF medido (0,82)
- **Teste do usuário:** aplicar nas 12 entrevistas (~3,2 h de CPU, uma noite) e avaliar.

### ETAPA 5 — Auphonic
- [x] `src/services/audio_cloud.py` com o `Protocol` e o `AuphonicProvider`
- [x] Chave `api.auphonic_key` em `settings_registry` como `secret`
- [x] Montador do bloco `algorithms` a partir da pré-análise (tabela da seção 8)
- [x] Controle de cota: avisar quando as 2 h grátis do mês estiverem perto do fim
- [x] **Ligação feita** (23/08/2026): rota com `engine: auphonic` e guardas de chave e cota, worker que submete/acompanha/busca gravando o uuid antes de qualquer espera, rádio habilitado pelo servidor e cota visível no painel.
- [x] **Auditoria contra a API real**: os campos numéricos do Auphonic são SELECT, não faixa contínua. `levelerstrength` saía 53/86/36 e `denoiseamount` saía fora da grade em 55 de 210 pisos testados; `filtering` nunca era enviado, o que deixava AutoEQ/BWE/StudioVoice inertes. Corrigido e coberto por teste que exige pertinência à grade. Grades conferidas em `https://auphonic.com/api/info/algorithms.json`.
- [x] **Ajuste manual por clipe**: 17 campos sobrescrevíveis, mostrando o que a medição decidiu; só os alterados viajam; `silence_cutter`/`filler_cutter` nunca são ajustáveis (regra do documentário).
- [x] `dehum`/`dehumamount` em Auto. **Detecção local de zumbido foi tentada e descartada**: bandpass não separa 60 de 65 Hz (biquad de 2ª ordem) e a FFT deu ganho de 0,3 a 4,5 dB com falso positivo no arquivo limpo maior que o sinal no arquivo com zumbido. O detector do Auphonic decide.
- **Teste do usuário:** mandar um clipe difícil e comparar com o resultado local.

### ETAPA 6 — DAW e VST (opcional)
- [x] Export de stems WAV 48/24 com timecode (`src/export/audio_stems.py`) + pasta observada de retorno (`watcher.py`)
- [x] Relatório `.txt` dos efeitos de Tipo A junto do export
- [ ] `pedalboard` em subprocesso isolado — **NÃO IMPLEMENTADO de propósito.** É opcional no plano, tem bug conhecido de crash, e exige licença da Waves que não existe aqui. O encaixe fica documentado em `audio_stems.py`
- **Teste do usuário:** ida e volta completa com a DAW.

---

## Riscos

| Risco | Mitigação |
|---|---|
| 1,2× tempo real frustra o usuário | "Prever 15 s" obrigatório antes de aplicar; estimativa sempre visível |
| Denoise antes do ASR piora a transcrição | **Trilhas separadas.** `extract_audio_mono` ([ffmpeg.py:173](../src/media/ffmpeg.py#L173)) continua lendo o original. Nunca encadear |
| Usuário aplica atenuação sem limite e mata a ambiência | Default 12 dB; modo sem limite escondido atrás de aviso explícito |
| Crash do VST derruba o servidor | Subprocesso isolado (Etapa 6, opcional) |
| Cache de áudio tratado enche o disco | Tabela `audio_render` + rotina de limpeza de órfãos, como nos proxies |
| Modelo ONNX sem hash publicado | Fixar hash local na primeira cópia e validar depois |
