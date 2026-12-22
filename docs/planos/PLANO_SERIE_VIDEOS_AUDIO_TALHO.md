# Plano da Série de Vídeos Didáticos — "Cirurgia do Som" (Estética do Talho)

> **Criado em 22/12/2026** como companion editorial e visual de [`PLANO_4H_CIRURGIA_DIALOGO_ROOM_TONE.md`](./PLANO_4H_CIRURGIA_DIALOGO_ROOM_TONE.md) e [`GRANDE_PLANO_UNIFICADO_2026-11.md`](./GRANDE_PLANO_UNIFICADO_2026-11.md).
> **Regra do ciclo de vida:** a série **já começa agora**, explicando toda a pesquisa, o ofício de cinema, o DSP, a fonética do PT-BR e as escolhas de arquitetura — e **só termina quando o recurso estiver implementado e demonstrado ponta a ponta no CapIAu-Talho** (com fechamento na Estação GPU e gancho para o futuro Modo Foley).

---

## 1. Conceito, Tom & Estrutura em 3 Atos

- **Título de trabalho:** *Cirurgia do Som — Construindo Room Tone e Micro-Edição de Fala no CapIAu-Talho*
- **Promessa didática:** transformar uma pesquisa técnica profunda em uma série clara, visual e **auditiva** (sem jargão solto: todo conceito vem seguido de *"ouça o erro → veja na forma de onda → entenda o algoritmo → veja como vai entrar no Talho"*).
- **Formato principal:** **11 episódios enxutos (`1920×1080`, 30 fps, `4–8 min` cada)** + **20–30 cortes verticais (`1080×1920`, 45–75 s)** extraídos dos momentos "ouça a diferença com fone".
  - *Nota de duração:* os **Ep. 01–10** cabem com folga em **`4–7 min`** cada (o antigo Ep. 06 foi dividido em Ep. 06 + Ep. 07 para manter o ritmo direto). Apenas o **Ep. 11** (encerramento com cena impossível salva ponta a ponta + teaser do Modo Foley) pode pedir **`8–9 min`** se ficar melhor num final único.
- **Ritmo de lançamento:**

| Ato | Episódios | Quando Produzir | Foco |
| :--- | :--- | :--- | :--- |
| **Ato I — O Ofício e a Ciência** | **Ep. 01 a Ep. 07** | **Imediato** (sem esperar código pronto) | Toda a pesquisa, física do corte, room tone, DSP vs IA, roubo de rabichos, entonação PT-BR, TTS × Infilling × STS e *Acoustic Matching* |
| **Ato II — Construção CPU-First** | **Ep. 08 e Ep. 09** | Durante `4H.1–4H.3` | Implementação real no CapIAu-Talho, testes A/B no editor, erros enfrentados e QA automático |
| **Ato III — Estação GPU, Entrega & Futuro** | **Ep. 10 e Ep. 11** | Na Estação GPU (`4H.4`) e encerramento | Guia Vocal (STS), Inpainting PT-BR, transparência jurídica (`4I`), cena impossível salva ponta a ponta + teaser **Modo Foley (`4H.5`)** |

---

## 2. Bíblia Visual — "Estética do Talho" (Tokens Reais do App)

Todo gráfico, cartela, comparação A/B e animação em **HyperFrames** espelha literalmente o **Tema Neutro chapado** de `src/ui/theme.css`, as fontes OFL de `src/ui/fonts/` e as regras *flat & seamless* de `.agents/skills/capiau-nle-design-system/SKILL.md`.

### 2.1 Paleta de Superfícies & Linhas (Espelho Exato de `src/ui/theme.css`)

| Token / Uso no Vídeo | Valor Hex / RGBA | Aplicação em Cena |
| :--- | :--- | :--- |
| **Fundo absoluto** (`--t-surface-0`) | `#080808` | Canvas principal, fundos de fórmula, respiro de tela cheia |
| **Painel base** (`--t-surface-1`) | `#0d0d0d` | Áreas de monitor, timeline simulada, painéis laterais |
| **Cartão / Bloco** (`--t-surface-2`) | `#101010` | Cartões técnicos, comparativos A/B, caixas de código |
| **Estado ativo** (`--t-surface-3`) | `#161616` | Aba ativa, trecho selecionado, pista em solo |
| **Camada elevada** (`--t-surface-4`) | `#1e1e1e` | Badges, tooltip flutuante, pílula de `dB` |
| **Linha fraca** (`--t-line-weak`) | `rgba(255, 255, 255, 0.06)` | Divisórias internas e grades de frequência/tempo |
| **Linha forte** (`--t-line-strong`) | `rgba(255, 255, 255, 0.12)` | Splitters de `1–4 px`, contornos de painéis encostados |

- **Regra *Seamless & Flat*:** painéis contíguos têm `border-radius: 0`, encostados uns nos outros e separados apenas por linhas de `1 px` ou splitters de `4 px` — **sem** glassmorphism borrado no fundo (`backdrop-filter: none`), **sem** sombras difusas exageradas, visual cirúrgico de ilha de montagem profissional.

### 2.2 Cores Semânticas Funcionais (Únicos Acentos sobre o Preto Chapado)

| Cor | Hex | Significado Único na Série |
| :--- | :--- | :--- |
| **Ciano** | `#06b6d4` | Agulha/playhead, entrada de sinal, controles numéricos flat, **`CPU-ONLY`**, *Production Fill* |
| **Violeta** | `#8b5cf6` | Ferramentas de edição, IA, alinhamento fonético, *Phoneme Harvester*, **`ESTAÇÃO GPU`**, STS/Inpainting |
| **Esmeralda** | `#10b981` | QA aprovado, áudio 100% real preservado, oclusão pré-plosiva (ponto seguro de corte), saída master |
| **Rosa** | `#f43f5e` | Alerta crítico (`PALAVRA CORTADA`, *double noise floor*, clique/DC, zona proibida no meio de vogal) |
| **Âmbar** | `#f59e0b` | Coarticulação, crossfades/*handles*, selo **`IA SINTETIZADA`**, **`RELATÓRIO 4I`** |

### 2.3 Tipografia (Fontes OFL Embarcadas em `src/ui/fonts/`)

| Papel | Fonte | Arquivo em `src/ui/fonts/` | Uso |
| :--- | :--- | :--- | :--- |
| **Títulos, selos e cartelas** | `Outfit` | `outfit-var.woff2` | Título de episódio, capítulos, badges de trilha |
| **Texto didático e legendas** | `Inter` | `inter-var.woff2` | Explicações curtas, legendas `42×2`, rótulos |
| **Timecodes, números e tabelas** | `IBM Plex Sans Condensed` / `Barlow Semi Condensed` | `plex-sans-condensed-*.woff2` / `barlow-semi-condensed-*.woff2` | `00:01:12:04`, `-55 dBFS`, `120 ms`, `H+L* L%`, tabelas |

### 2.4 Os 6 Componentes Reutilizáveis no HyperFrames (`1920×1080 @ 30fps`)

1. **Grade Seamless de Painéis (`talho-shell`):** moldura inspirada diretamente no CapIAu-Talho com cabeçalho mínimo, divisores de `4 px` e linhas restauradoras finíssimas coloridas nas bordas quando um painel recolhe.
2. **Microscópio de Timeline (`talho-microscope`):** zoom contínuo animado da escala de vídeo (`33 ms/frame`) até a escala acústica (`1 ms`), revelando oclusão pré-plosiva (verde), fricativa `/s/` (ciano), vogal tônica (âmbar) e ciclos glotais em fase.
3. **Painel A/B "Ouça com Fone" (`talho-ab-audio`):** alternância sincronizada **A (Erro / Bruto)** × **B (Corrigido / Algoritmo)** com waveform real, espectrograma, borracha de volume e VU Meter estéreo (`dBFS` / `LUFS`).
4. **Badge de Trilha (`talho-track-badge`):** selo discreto no canto superior direito indicando o contexto técnico daquele trecho: `OFÍCIO DE CINEMA` (cinza), `CPU-ONLY` (ciano/esmeralda), `ESTAÇÃO GPU` (violeta) ou `TRANSPARÊNCIA 4I` (âmbar).
5. **Cartela de Fórmula & Gráfico (`talho-spec-card`):** gráficos vetoriais SVG minimalistas sobre `#080808` (ex.: curva PSD + `SCM`, contorno `H+L* L%`, *equal-power* vs *linear*, matriz de custo do *Harvester*).
6. **Transição "O Talho" (`talho-cut`):** corte geométrico rápido de lâmina fatiando a tela em direções e posições ancoradas na cena, detalhado na §2.5.

### 2.5 Gramática da Transição "O Talho" (Visual + Sonora)

> **Laboratório interativo (ajuste ao vivo + WebAudio):** [`explicativos/serie-audio-talho-estetica.html`](./explicativos/serie-audio-talho-estetica.html) — permite riscar qualquer ângulo na tela 16:9, comparar os 5 sons em WebAudio e decidir os elementos visuais da abertura **Híbrida C+A** antes de montar o projeto no HyperFrames.

Inspirada diretamente no nome **CapIAu-Talho**: o golpe rápido de um facão de roceiro cortando a tela — **mas apenas o corte** (minimalismo geométrico chapado; zero clipart de facão, faíscas, brilho anime ou 3D).

#### Mecânica Visual (HyperFrames)
1. **Incisão (`2–3 frames`, `65–100 ms`):** linha fina (`1,5–2,5 px`, `#f8fafc` ou a cor semântica do beat) atravessando o quadro em `expo.out`.
2. **Cisalhamento / Shear (`4–6 frames`, `130–200 ms`):** o quadro anterior é partido via `clip-path: polygon(...)` em `power4.out` com leve deslocamento assimétrico das duas metades (e *motion blur* direcional no eixo do corte), revelando a cena nova por baixo.
3. **Parcimoniosa e variada:** **poucas transições por episódio (`3–5` no máximo em `5–7 min`)**, reservadas só para viradas reais de bloco/conceito. **Nunca repetir direção nem posição seguidas** — ancorar o traço na geometria dos elementos que estão em cena:

| Variante | Ângulo / Posição | Gatilho na Cena |
| :--- | :--- | :--- |
| **Vertical na Agulha** | `90°` no `x` exato do playhead | Passa de uma cena de timeline para o zoom do corte |
| **Diagonal de Roceiro** | `-28°` a `-42°` ou `+30°` no centro | Virada principal de ato ou revelação do conceito |
| **Horizontal na Waveform** | `0°` no eixo de silêncio (`y` do centro) | Abre o microscópio/espectrograma dentro da onda |
| **Talho de Splitter A/B** | Alinhado à divisória A × B | Separa erro bruto e resultado corrigido |
| **Oblíquo de Cadência** | `+18°` acompanhando o contorno `H+L* L%` | No Ep. 05, acompanha a queda de entonação |

#### Mecânica Sonora (Específica para a Série de Áudio)
1. **Incisão seca (`60–110 ms`, 3 variações rotacionadas):** corte físico seco (lâmina no ar / *snip* cirúrgico de fita magnética — **nunca** *whoosh* genérico nem *shing* metálico exagerado). Pico posicionado **1 frame após a linha aparecer** (`+3` a `+5 dB` sobre a cama).
2. **Áudio-metáfora integrada:** o *Talho* pode **cortar fisicamente um defeito audível** (estalo seco, loop *chugging* ou trecho TTS seco) exatamente no transiente, revelando do outro lado o som limpo (*room tone* natural ou áudio corrigido), ou aplicar varredura rápida de filtro passa-faixa durante os `120 ms` do cisalhamento.
3. **Ponte J-Cut / L-Cut (`150–250 ms`):** a fala ou ambiência da próxima cena entra logo sob a incisão, aplicando no próprio vídeo o ofício ensinado.

---

## 3. Grade Detalhada dos 11 Episódios (+ Cortes Verticais 9:16)

| Ep. | Título Curto | Ato / Status | Duração | Tema Central |
| :---: | :--- | :--- | :---: | :--- |
| **01** | Por que seu corte de fala soa falso? | Ato I · **Pronto p/ produzir** | 5–6 min | Anatomia de 30 ms numa emenda, coarticulação e mapa da série |
| **02** | Não gravaram Room Tone no set! | Ato I · **Pronto p/ produzir** | 5–7 min | *Production Fill*, *chugging*, *double noise floor* e *Auditory Masking* |
| **03** | DSP em CPU bate IA no silêncio | Ato I · **Pronto p/ produzir** | 5–7 min | Silero VAD, *guard bands*, *Static* (PSD+SCM) vs *Complex* (Markov/WSOLA) |
| **04** | Roubando rabichos (`-s`, `-t`, `-r`) | Ato I · **Pronto p/ produzir** | 6–7 min | Mito do *zero-crossing*, plosivas, fricativas e o *Phoneme Harvester* |
| **05** | O segredo do "ponto final" em PT-BR | Ato I · **Pronto p/ produzir** | 4–6 min | Contorno `H+L* L%`, alongamento só em vogais e TD-PSOLA preservando formantes |
| **06** | Por que clonar voz falha em 150 ms | Ato I · **Pronto p/ produzir** | 5–7 min | TTS × *Infilling* bidirecional × Guia Vocal (STS) e janela expandida |
| **07** | A Cola Invisível & QA automático | Ato I · **Pronto p/ produzir** | 5–6 min | Match EQ (LTAS/ERB), Reverb Match, *room tone* bed e `NISQA`/`DNSMOS` |
| **08** | Mão na massa #1: Auto Room Tone | Ato II · Durante `4H.1` | 6–7 min | Implementação real de `src/audio/room_tone.py`, bugs reais e testes A/B no Talho |
| **09** | Mão na massa #2: Cirurgia & QA | Ato II · Durante `4H.2–4H.3` | 6–8 min | Snap fonético, *Fechar Frase*, *Harvester* (`IN–OUT`/timeline) e QA ONNX |
| **10** | Hora da GPU: STS, Inpainting & Relatório `4I` | Ato III · Na Estação GPU (`4H.4`) | 6–8 min | ChatterboxVC, Seed-VC, VoiceCraft-X, F5-TTS PT-BR, *Best-of-N* e transparência `4I` |
| **11** | Salvando a cena impossível + Foley | Ato III · Encerramento (`4H.5`) | 7–9 min* | Caso real ponta a ponta no CapIAu-Talho + visão do futuro **Modo Foley** |

*\*Apenas o **Ep. 11** pode passar um pouco de `8 min` (`8–9 min`) se quiser reunir a demonstração completa + teaser do Modo Foley num único encerramento.*

### Fichas de Episódio (Gancho, Blocos, Visuais & Cortes Verticais)

#### Ep. 01 — *Por que seu corte de fala soa falso? A física escondida nos 30 milissegundos de uma emenda*
- **Storyline escolhida (22/12/2026):** **Híbrida C+A** — abertura **"A Sala Cega"** (teste cego no escuro só com áudio *A × B* antes de revelar a onda) → **Talho Horizontal** → miolo **"O Microscópio do Corte"** (mergulho de `1 s` → `33 ms` → `1 ms`).
- **Gancho (0–15 s):** tocar a mesma frase cortada duas vezes — uma soa "cortada com machado", a outra invisível; revelar que a diferença inteira mora em **menos de 1 frame de vídeo (`33 ms`)**.
- **Blocos:** (1) Por que a grade do vídeo (24/30 fps) é grosseira demais para o ouvido; (2) Os 4 vilões da emenda (buraco de *room tone*, coarticulação quebrada, entonação suspensa, salto de sala); (3) Apresentação da **Escada de 4 Níveis** e da série que só acaba com tudo rodando no CapIAu-Talho.
- **Visuais obrigatórios:** `talho-microscope` dando zoom de `1 s` → `33 ms` → `2 ms`; `talho-ab-audio` com o corte real.
- **Cortes 9:16:** (a) *"1 frame de vídeo é uma eternidade pro seu ouvido"*; (b) *"Por que você percebe um corte de áudio mesmo de olho fechado"*.

#### Ep. 02 — *Não gravaram Room Tone no set! Como editores constroem silêncio infinito sem "efeito helicóptero"*
- **Gancho (0–15 s):** áudio com *loop* de 0,4 s virando um metrônomo irritante (*chugging*) e depois silêncio natural de 20 s extraído da mesma cena.
- **Blocos:** (1) O mito do *wild room tone* de set vs *Production Fill*; (2) 4 truques manuais de cinema (*Split-in-Half Swap*, pool assimétrico, palíndromo e onde ele falha, dupla camada defasada); (3) A armadilha do *Double Noise Floor* (`+3 dB`); (4) *Auditory Masking* escondendo troca de câmera sob palavra forte/PFX.
- **Visuais obrigatórios:** `talho-ab-audio` demonstrando `+3 dB` subindo no VU Meter a cada fala; diagrama `talho-spec-card` do *Split-in-Half Swap*.
- **Cortes 9:16:** (a) *"O erro nº 1 que faz o fundo da sua entrevista inchar"*; (b) *"Por que reverter som de rua vira filme de terror"*.

#### Ep. 03 — *Por dentro do algoritmo de Room Tone: por que DSP em CPU bate IA generativa no silêncio*
- **Gancho (0–15 s):** comparar lado a lado `Room Tone` de uma cena real gerado por IA pesada (chiado de codec / murmúrio estranho) vs DSP puro em CPU (`< 1 s`, indistinguível).
- **Blocos:** (1) Colheita e curadoria (Silero VAD + *guard bands* assimétricos 300–500 ms pós-fala + curtose/MAD contra estalos e roupa); (2) Fallback sem pausas: residual coerente em fase do `DPDFNet` (e por que modelo re-sintético falha); (3) *Static* (PSD mediana + **SCM estéreo**, sem Griffin-Lim) vs *Complex* (Markov + *tabu* + WSOLA + `equal-power`).
- **Visuais obrigatórios:** `talho-spec-card` mostrando *guard band* salvando a cauda de reverberação; animação `equal-power` vs `linear` (`-3 dB` dip vs `0 dB` plano).
- **Cortes 9:16:** (a) *"Por que nunca usar Griffin-Lim pra room tone"*; (b) *"Como roubar o silêncio de uma cena onde ninguém para de falar"*.

#### Ep. 04 — *Cirurgia de Fala e Frankenbites: o mito do zero-crossing, roubo de rabichos (`-s`, `-t`, `-r`) e o Phoneme Harvester*
- **Gancho (0–15 s):** palavra com final amputado ("mai...") ganhando um `-s` real roubado de outra frase da mesma entrevista — invisível no fone.
- **Blocos:** (1) Anatomia fonética do corte (oclusão de plosiva `/p,t,k/`, interior de fricativa `/s,f,ʃ/`, risco em vogal); (2) O mito do *zero-crossing* em diálogo real; (3) Hierarquia de roubo de fonemas (fácil → cirúrgico) e gestão de respirações (`-8 dB`); (4) Arquitetura do *Phoneme Harvester* (custo alvo + junção, `speaker_id`, zero alucinação).
- **Visuais obrigatórios:** `talho-microscope` colorindo oclusão (esmeralda), fricativa (ciano) e vogal (rosa/âmbar); `talho-ab-audio` comparando plosiva *só burst* vs *oclusão + burst*.
- **Cortes 9:16:** (a) *"Cortar no zero-crossing não salva seu diálogo"*; (b) *"O truque de cinema pra roubar um S que nunca foi gravado"*.

#### Ep. 05 — *O segredo do "ponto final" em Português (PT-BR): consertando entonação sem regravar nem soar robô*
- **Gancho (0–15 s):** tocar um corte que termina com cara de "vírgula/suspenso" e transformar em encerramento natural de ponto final na frente do espectador.
- **Blocos:** (1) O contorno `H+L* L%` do português do Brasil (Moraes & Frota / *InAPoP*); (2) Os 3 ingredientes juntos: queda de `F0` na tônica (`-1,5` a `-4 st`), alongamento pré-pausal `+15%–25%` **só em vogais** e decaimento de volume + *ring out*; (3) Por que preservar formantes (TD-PSOLA) evita voz de "monstro/esquilo" e por que desligar o *pitch grid* musical.
- **Visuais obrigatórios:** `talho-spec-card` com curva `F0` animada antes (alta `H%`) × depois (`H+L* L%`); `talho-ab-audio` com e sem preservação de formantes.
- **Cortes 9:16:** (a) *"Por que só baixar o pitch deixa seu corte robótico"*; (b) *"A fórmula do ponto final em português"*.

#### Ep. 06 — *Por que clonar a voz (TTS) falha num rabicho de 150 ms — Infilling vs Guia Vocal (STS)*
- **Gancho (0–15 s):** mostrar uma palavra clonada por TTS puro colada no meio de uma entrevista real (soa "estúdio seco em outro universo") vs janela expandida convertida por Guia Vocal.
- **Blocos:** (1) Os 4 motivos físicos da falha do TTS isolado (coarticulação 50–100 ms, codecs `12,5–25 Hz`, duração quebrada, microfone seco); (2) Comparativo prático: TTS × *Speech Inpainting* bidirecional (`[ant] [MASK] [seg]`) × Guia Vocal humano (STS); (3) Mapa de modelos PT-BR 2024–2026 (vias permissiva vs GPL/NC para uso transparente).
- **Visuais obrigatórios:** `talho-spec-card` da janela expandida `[anterior + alvo + seguinte]` + tabela comparativa de modelos PT-BR.
- **Cortes 9:16:** (a) *"Por que nunca gerar só 1 sílaba com IA"*; (b) *"O segredo de Hollywood: falar a frase você mesmo e trocar o timbre"*.

#### Ep. 07 — *A Cola Invisível: Match EQ, Reverb da Sala e QA Automático de Emendas*
- **Gancho (0–15 s):** o mesmo remendo soando "colado" vs "desaparecido na sala" ao ligar uma camada de cada vez (EQ → Reverb → Room Tone → Costura de Fase).
- **Blocos:** (1) Por que nunca copiar EQ de uma única palavra (LTAS em ERB + FIR de fase mínima); (2) Reverb Match paramétrico (`Mimetic`) vs *Blind RIR* neural (`FiNS`/`Rec-RIR`); (3) Injeção do *room tone* e costura fase-coerente; (4) QA Gate local (`NISQA`, `DNSMOS`, `UTMOS` em ONNX CPU + checagens DSP `< 50 ms`).
- **Visuais obrigatórios:** `talho-ab-audio` ligando as 4 camadas em tempo real; `talho-spec-card` do QA Gate verde/âmbar/vermelho.
- **Cortes 9:16:** (a) *"As 4 camadas que escondem qualquer corte de voz"*; (b) *"Deixando a própria IA detectar emendas ruins"*.

#### Ep. 08 — *Mão na massa #1: implementando o Auto Room Tone CPU-Only no CapIAu-Talho (`4H.1`)*
- **Conteúdo:** tour pela implementação real de `src/audio/room_tone.py`, integração não-destrutiva via `audio_render`, menus de botão direito na timeline do `Making of Monstro`, falhas/ajustes encontrados no caminho e medição de velocidade/CPU.
- **Visuais obrigatórios:** captura real do CapIAu-Talho + `talho-ab-audio` + tabela de métricas do `.receipt.json` / espectrograma.
- **Cortes 9:16:** (a) antes/depois real em sala ruidosa; (b) *"Quanto tempo levou pra gerar 60 s de silêncio em CPU?"*.

#### Ep. 09 — *Mão na massa #2: Snap fonético, botão "Fechar Frase", Caçador de Rabichos e QA automático (`4H.2` + `4H.3`)*
- **Conteúdo:** conectar o `PALAVRA CORTADA` (`3B-idx`) ao *Phoneme Harvester* (sob demanda: clipe, `IN–OUT` ou timeline inteira), testar o botão *Fechar Frase*, ligar o *Match EQ* / *Reverb Match* paramétrico e mostrar o QA Gate (`speechonnxmetrics`) pegando uma emenda ruim automaticamente.
- **Visuais obrigatórios:** captura real do Inspetor de Áudio + selo `verde/âmbar/vermelho` em ação + *null-test* e curvas de frequência.
- **Cortes 9:16:** (a) demo rápida do botão *Fechar Frase*; (b) *"Caçando um rabicho real só dentro do IN–OUT"*.

#### Ep. 10 — *Hora da GPU pesada: Guia Vocal (ChatterboxVC / Seed-VC), Inpainting PT-BR e Relatório `4I` (`4H.4`)*
- **Conteúdo:** benchmark real na Estação GPU (RTX A4000 / cluster UEG) comparando Guia Vocal (`ChatterboxVC` MIT vs `Seed-VC` GPL) e Inpainting por texto (`VoiceCraft-X` vs `F5-TTS PT-BR`), *Best-of-N*, diferença entre licenças permissivas e GPL/NC (sem impedir uso onde permitido) e como o Talho dá **autonomia total ao editor/diretor/produtor** registrando tudo no **Relatório Jurídico e de Trabalho (`4I`)**.
- **Visuais obrigatórios:** `talho-track-badge` violeta (`ESTAÇÃO GPU`) alternando para âmbar (`TRANSPARÊNCIA 4I`); comparativo cego A/B/C com placar de QA.
- **Cortes 9:16:** (a) *"A gente testou 4 IAs de voz em português no mesmo corte"*; (b) *"Sem censura, com recibo: o relatório de IA pro jurídico"*.

#### Ep. 11 — *Fechamento da série: salvando uma cena impossível ponta a ponta no CapIAu-Talho + o que vem aí no Modo Foley (`4H.5`)*
- **Conteúdo:** escolher a pior cena real de diálogo (corte abrupto + sem room tone + câmera trocando + rabicho perdido + palavra enrolada) e salvá-la do início ao fim aplicando `4H.1` → `4H.2` → `4H.3` → `4H.4` em sequência; gerar o **Relatório `4I`** final do episódio; balanço do que era teoria no Ep. 01 vs o que está funcionando na `main`; prévia conceitual do futuro **Modo Foley (`4H.5`)** com *Acoustic Matching*.
- **Visuais obrigatórios:** linha do tempo final colorida por proveniência (real, harvest, DSP, IA) + render final do episódio com selos transparentes.
- **Cortes 9:16:** (a) transformação completa em 60 s (*antes → depois*); (b) teaser do **Modo Foley** sincronizado ao vídeo.

---

## 4. Pipeline de Produção (HyperFrames + CapIAu-Talho)

1. **Kit Base Reutilizável (`talho-video-kit`, fora do núcleo `src/`):**
   - Criar projeto HyperFrames com `assets/fonts/` (cópia das fontes OFL de `src/ui/fonts/`), `assets/css/talho-tokens.css` (espelho de `src/ui/theme.css`) e os **6 componentes** da §2.4 (incluindo **`talho-cut`**, a transição "O Talho" da §2.5) em `compositions/`.
   - Manter 100% editável em Preview/Studio e determinístico em `1920×1080 @ 30fps` (sem `Date.now()`/`Math.random()` sem seed).
2. **Áudio Real, Não Simulado:**
   - Usar trechos reais do `Making of Monstro` (ou gravações próprias autorizadas) processados em WAV 48 kHz 24-bit e nivelados em `-16 LUFS` (YouTube/web) / `-1,5 dBTP` para que o espectador consiga ouvir no fone as diferenças sutis de `-55 dBFS` e `1–5 ms`.
   - Sempre inserir um pequeno aviso *"Use fone de ouvido nesta comparação"* nos blocos `talho-ab-audio`.
3. ***Dogfooding* no Próprio Talho:**
   - Montar os cortes, áudios, legendas (`4B`: `42×2`, `≤ 17 cps`, estilo Talho) e exportação final dentro do próprio CapIAu-Talho — e aproveitar os cortes verticais `9:16` em paralelo para divulgar o desenvolvimento.
4. **Regra de Transparência:**
   - Sempre que uma cena demonstrar áudio gerado ou convertido por IA (Ep. 06, 10 e 11), exibir o selo âmbar **`IA SINTETIZADA`** e deixar o original acessível na comparação A/B.

---

## 5. Checklist Imediato para Disparar o Episódio 1 Agora

- [ ] Ajustar visual/som da transição **"O Talho"** e os elementos da abertura Híbrida C+A no laboratório [`explicativos/serie-audio-talho-estetica.html`](./explicativos/serie-audio-talho-estetica.html) e colar o resumo exportado para gerar o `SPEC.md` + protótipo HyperFrames (`45 s`).
- [ ] Separar **3 exemplos reais de áudio** (ou gravar 1 teste dedicado): (1) corte seco com salto de fundo; (2) palavra com rabicho cortado; (3) frase com entonação suspensa.
- [ ] Definir o formato de apresentação (só locução em off + animações/capturas estilo *video essay* técnico **ou** apresentador em câmera + quadros HyperFrames).
- [ ] Criar o projeto base HyperFrames `talho-video-kit` com as fontes de `src/ui/fonts/`, os tokens de `src/ui/theme.css` e os **6 componentes** da §2.4 (incluindo **`talho-cut`** com 3 variações sonoras secas).
- [ ] Roteirizar a gravação final do **Ep. 01** (`5–6 min`, dentro da faixa `4–8 min`) + marcar os 2 cortes verticais `9:16` já dentro da escaleta.
- [ ] *(Opcional, mas recomendado)* Rodar a bancada `4H.0` em paralelo para que os Ep. 02–06 já usem resultados reais medidos do CapIAu-Talho.
