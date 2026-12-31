> **⚠️ AVISO PARA AGENTES DE IA (ECONOMIA DE CONTEXTO):**
> Este documento foi escrito exclusivamente para **leitura humana** (editores de vídeo, leigos e colaboradores humanos).
> **Não leia este arquivo durante tarefas normais de programação, debug ou execução de planos.** O roteiro técnico enxuto fica em [`docs/planos/GRANDE_PLANO_UNIFICADO_2026-11.md`](../docs/planos/GRANDE_PLANO_UNIFICADO_2026-11.md). Só atualize este arquivo quando o usuário pedir explicitamente para registrar uma nova entrega no diário vivo.

---

# Guia Didático do Grande Plano Unificado — CapIAu-Talho (Nov/2026)

**Versão interativa no site:** abra [`site/plano.html`](./plano.html) (ou *Plano Vivo* no site publicado) para explorar mapas clicáveis, diagramas SVG, seletor de lente (*Montador* vs *Programador*) e trechos de código com tooltips.

**Data-base do acompanhamento:** 31/12/2026 (`main` @ `909d568` — **Trem 1 e Trem 2 100% encerrados na `main`**, mais **Gate `H3` (`SCHEMA_VERSION = 4`)**, **`4G` (Vocabulário do Projeto)**, **mini-item `4F` (Inserir fala na agulha ou no fim)**, **`5J` (Leitor de Documentos)** — com revisão cruzada `T4` pendente no Claude Code — e **`5N` itens 2, 3 e 4 (`537ae90`, `1d61574`: amostra espalhada, `sem_tema`, centroide limpo/ponderado e matching por modalidade + recálculo real do *Making of Monstro*: `17 → 33` temas, `ID 25` limpo com `383` imagens e `0` falas, `64/64` falas antigas em `sem_tema`)**. Anteriormente em 22–26/12: importação de timelines de outros editores, volume até +15 dB, primeira parte do `4G`, busca por palavras exatas, trabalhos em lote, lotes de análise que não repetem trabalho, motivo de vídeo sem transcrição, defeitos achados gravando os vídeos, lista **Para conferir**, exportação sem quadro preto e planos novos `4H`, `4I`, `4J`, `5J` e `6E`. Integrados: **Gate `H3` `SCHEMA_VERSION = 2` (`13d5e7a`) e `4` (`06c2873`)**, **`2B` (`4d0f65e`, rev. `T4` backend `a6b92eb`)**, **`2D` (`8afde06`, rev. `T4` integrada)**, **`4A` (`56115a8`, rev. `T4` `fd93a24`)**, **`4C` (`ea752a2`, rev. `T4` `8f76089`, M5/M9 `6df44f0`, H4 `0808d66`)** e **`4B` (`9785ae5`, rev. `T4` lotes 1–4 OK)**). **Próximo passo:** fazer a revisão cruzada `T4` de `06c2873` (`4G`, mini-item `4F`, `5J`) no Claude Code, bancada `4H.0`, itens 1 e 5 do `5N` ou abrir o **Trem 3** (`3B` Timeline "Clone" da IA + `D1–D6` + `Frente H`, `2B-idx` e `4D`).

---

## 1. O que é este plano e o que ele vai entregar?

Imagine que o **CapIAu-Talho** nasceu com vários cadernos de obras separados:
- um caderno de **ferramentas clássicas de edição** (timeline, abas, rótulos de cor, VU meter, borracha de volume);
- um caderno de **paridade de render** (as 9 frentes *HyperFrames*, garantindo que o que você ouve e vê no Player do editor saia exatamente igual no vídeo exportado pelo FFmpeg);
- um caderno de **busca inteligente, roteiro e cor** (CLIP, faces, OCR, OCIO);
- um caderno de **segurança, banco de dados e nuvem**;
- e **5 levantamentos novos de IA** (como abrir o editor com segurança para assistentes externos como Claude Code, Antigravity, Cursor, Gemini CLI e Hermes Agent).

Se tentássemos construir tudo ao mesmo tempo ou na ordem errada, um recurso quebraria o outro. O **Grande Plano Unificado** pega mais de 15 documentos, corrige informações desatualizadas descobertas por auditoria no código real e organiza a obra inteira em **8 Estágios (44 frentes, de `0A` a `7D`)** — do conserto mais urgente até a nuvem e IA adaptativa.

### O que o CapIAu-Talho entrega ao final do plano

| Bloco da Obra | O que muda para quem edita (Sala de Corte) | Status em 30/12/2026 |
|---|---|---|
| **Estágio 0 (`0A`–`0C`)** | Conserta bugs que atrapalham hoje (arraste de alças, Crop seguro, cores nos clipes, áudio mono/EQ no export, segurança XSS e preflight real). | ✅ **100% Concluído** |
| **Estágio 1 (`1A`–`1C`)** | Prepara o chassi: transforma a timeline única em várias "bandejas" independentes, blinda o banco/sync/segurança local e entrega o navegador único, Video Receipts e a suíte de regressão do render (18 cenários). | ✅ **100% Concluído** (`1A`, `1B` e `1C`) |
| **Estágio 2 (`2A`–`2E`)** | Fecha a **Suíte NLE Clássica**: Índice de Sequência pesquisável (`2A` ✅), paridade multi-track/viewport/reverso (`2C` ✅), VU Meter, Borracha de Volume, Auto-Ducking com som idêntico no export e **Recuperação de Áudio com IA Local (`DPDFNet 48 kHz` offline + sliders + Explicações liga/desliga)** (`2B` ✅ na `main`) e **Abas de Múltiplas Timelines** (`2D` ✅ na `main`). | 🟡 **Em andamento** (`2A` e `2B` sem rev. `T4`; `2D` com revisão `T4` integrada; `2C` ✅ na `main`; opcional: `2E`) |
| **Estágio 3 (`3A`–`3D`)** | Abre o Talho para **6 IAs externas via MCP + WebMCP (`3A` ✅)** sem travar o banco, incluindo **controle ao vivo via SSE**, seguido pela **Timeline "Clone" isolada**, painel *Changes*, *Undo* em 1 clique e revisão visual (`3B`–`3C`) e, por fim, **propostas de limpeza de fala** (silêncio, hesitação, repetição) revisadas uma a uma na mesa clone (`3D`). | 🟡 **Em andamento** (`3A + 3A-web` ✅; próximos: `3B`–`3D`) |
| **Estágio 4 (`4A`–`4J`)** | Cor técnica fiel (`BT.709`, HDR→SDR no proxy e master, e `.CR2` sem auto-brilho, `4A` ✅), **legendas profissionais com karaokê, refino pela voz, 8 formatos server-side, MCP e `4B-idx` (`4B` ✅)**, transcrição local **Parakeet** + alinhamento palavra a palavra (`4C` ✅), **vocabulário do projeto (`4G`, na `main` em `06c2873`)**, **cirurgia de diálogo e room tone (`4H`, CPU-first + GPU/Foley, decisões UX ✅)**, **relatório de proveniência e uso de IA (`4I`, jurídico + trabalho)**, prova final (**Proofcut** + *Smart Cut*), **aba Exportar com fila (`4E`)**, **roteiro de papel (`4F`, mini-item de inserção de fala na `main` em `06c2873`)** e **limpeza automática com quarentena (`4J`)**. | 🟡 **Em andamento** (`4A`–`4C` ✅; **`4G` ✅ na `main` `06c2873`, rev. `T4` pendente**; **`4F` mini-item 🟡 na `main` `06c2873`, rev. `T4` pendente**; `4H` decisões UX ✅; `4E`/`4F` completo/`4I`/`4J` com Fase 0) |
| **Estágio 5 (`5A`–`5N`)** | Busca por objetos e barras pretas corrigida, leitura de **claquetes por OCR local**, capítulos automáticos de cena, **5 mapas visuais do acervo**, busca com Gemma 2 int8, reconhecimento facial real (**ArcFace 512-d**), **campos de catálogo criados por você** (direitos, autorização de imagem, local) e **catálogo exportável em planilha e PBCore** (`5F`–`5G`), planos-sequência por trechos (`5H`), **leitor de documentos** que abre o roteiro no ponto achado (`5J`, na `main` em `06c2873`) e **agrupamento temático mais limpo** (`5N` itens 2–4 na `main` em `537ae90` e `1d61574`). | 🟡 **Em andamento** (**`5J` ✅ na `main` `06c2873`, rev. `T4` pendente**; **`5N` itens 2–4 🟡 na `main` `537ae90` · `1d61574`**; `5F`–`5I` com Fase 0; busca exata e por pessoa já na `main`) |
| **Estágio 6 (`6A`–`6E`)** | Decisão inteligente calibrada com gabarito (`talho-bench`), cor criativa (LUT `.cube`, curvas PCHIP), animações HTML nativas (WAAPI), rampas de áudio, conciliação com o banco principal (~506 vídeos) e **motores de animação externos com documentos do projeto (`6E`)**. | ⏳ **Planejado** |
| **Estágio 7 (`7A`–`7D`)** | Nuvem criptografada (Cloudflare R2 + cofre de chaves), *Editorial DNA* (o programa aprende seu estilo de corte), micro-renders em GPU na nuvem e satélites (Blender MCP, Resolve, proxies Wi-Fi). | ⏳ **Sob Demanda** |

---

## 2. O Mapa das Conexões: Onde as coisas se conectam e por que esta ordem?

Muita gente pergunta: *"Por que não fazer logo as abas de timeline, o MCP ou o VU meter antes de mexer em infraestrutura?"*
Porque existem **4 correntes físicas** dentro do código. Se você puxar um elo sem ter travado o anterior, precisa jogar fora o trabalho depois (**retrabalho**).

```text
==============================================================================================
   MAPA DE CONEXÕES DO GRANDE PLANO UNIFICADO (AS 4 CORRENTES QUE DEFINEM A ORDEM)
==============================================================================================

[CORRENTE 1] DA MESA ÚNICA ÀS MÚLTIPLAS SEQUÊNCIAS E CLONES DA IA
----------------------------------------------------------------------------------------------
  (0A) Fixes UI + Task 22
         │
         ▼
  (1A) TimelineSequenceState + Fachada Proxy  ✅ FEITO (5e05296)
         │  "Em vez de uma mesa fixa no chão, cada sequência vira uma bandeja móvel.
         │   A fachada Proxy engana as 1.555 referências antigas para nada quebrar."
         ├──────────────────────────┬────────────────────────────┐
         ▼                          ▼                            ▼
  (2A) Índice de Sequência   (2D) Task 25: Abas          (3B) IA edita em Timeline
       ✅ FEITO (2cac41f)         de Sequência + Escopo       "Clone" isolada + Undo
       (sequenceIndex.js)         do renderCache por aba      atômico por turno
                                          │                      ▲
                                          └──────────────────────┘

[CORRENTE 2] DO PLAYER AO FFMPEG (PARIDADE DE SOM, IMAGEM E NAVEGADOR INVISÍVEL)
----------------------------------------------------------------------------------------------
  (0B) EQ/Mono + -1 frame + dip_white + gblur + OTIO  ✅ FEITO
         │
         ▼
  (1C) Rede de Segurança: src/navegador/ (D1 E0-E3) + Regressão FFV1 (18 cen.) + Video Receipts  ✅ FEITO (da91a0c)
         │  "Cria um mini-servidor seguro 127.0.0.1 e controla 1 único Chromium limpo."
         ├──────────────────────────┬────────────────────┬───────────────────┐
         ▼                          ▼                    ▼                   ▼
  (2B) Áudio Completo:       (3B) Frente H:       (4B) Legendas      (6C) Animações
       ✅ FEITO (d3f6d9b..a074521 · T4 backend a6b92eb · H1/H2 7139d65 + 989923a)
       audioCadeia + VU Meter     IA tira foto         Karaokê            HTML WAAPI
       OfflineAudio + Frente F    do título            via D1             + Regressão
         │
         ▼
  (2C) 3+ pistas no Program + Reverso + Fit/Crop ✅ FEITO (0fbef6a..712f51f) ──► (4D) Proofcut + Smart Cut GOP

[CORRENTE 3] PORTA TRANCADA, BANCO CONFIÁVEL E PORTARIA ÚNICA PARA 5 IAS (MCP)
----------------------------------------------------------------------------------------------
  (0C) CORS + XSS + face.embedding + preflight  ✅ FEITO
         │
         ▼
  (1B) Token Bearer + Sync 30 tabelas + WAL + sem eval()  ✅ FEITO
         │  "Garante que ninguém de fora da máquina mexa nos arquivos nem corrompa o banco."
         ▼
  (3A) Registro Único src/tools/ + Servidor /mcp DENTRO do FastAPI + stdio_bridge + WebMCP + SSE  ✅ FEITO (1f829cb)
         │  "Por que DENTRO do FastAPI? Porque o banco vetorial Qdrant embutido tranca o
         │   arquivo se dois programas tentarem abri-lo ao mesmo tempo!"
         ▼
  (3C) Contratos entre Personas (Diretora → Montadora → Sound Designer) + Testes MCP
         │
         ▼
  (7A) Nuvem Completa: Vault AES-256 + Cloudflare R2 (reaproveita o sync corrigido em 1B)

[CORRENTE 4] OLHOS E OUVIDOS NO ACERVO (COR → FALA → BUSCA → OCR → CAPÍTULOS → DECISÃO)
----------------------------------------------------------------------------------------------
  (4A) Cor Técnica (BT.709 + HDR→SDR no proxy + CR2) ──────────────────────► (6B) Cor Criativa
                                                                                  LUT .cube +
  (4C) Parakeet TDT v3 (fala) + fa-models (palavra exata) ──┐                     curvas PCHIP
         │                                                  ▼
         └──► (5A) Saneamento Qdrant + VideoSeek ──► (5B) OCR Claquete + visual_memory
                                                            │
                                                            ▼
              (5C) Capítulos + scene_media ──► (5D) 5 Visualizações + Grafo
                                                            │
                                                            ▼
              (5E) ArcFace + VoxLock ──────► (6A) talho-bench + Decisões ──► (6D) Banco Casa
                                                                                    │
                                                                                    ▼
                                                                             (7B/7C/7D) DNA/GPU
==============================================================================================
```

### Tabela Rápida: "Por que X tem que vir antes de Y?"

| O que vem antes | O que vem depois | Metáfora simples: o que quebraria se invertêssemos? |
|---|---|---|
| **0A–0C (Estancar sangramento)** | **1A–1C (Base arquitetural)** | Não adianta reformar o motor com o pneu furado e a porta destrancada. Resolver bugs rápidos e falhas de XSS/CORS limpa o terreno em poucos dias. |
| **1A (`TimelineSequenceState`)** | **2A, 2D e 3B (Índice, Abas, Clone IA)** | Se a timeline fosse uma única variável global espalhada em 21 arquivos, cada aba nova ou clone da IA atropelaria os cortes do editor. |
| **1C (`src/navegador/` + Regressão FFV1)** | **2B, 3B (Frente H), 4B, 6C** | Sem o navegador único em `127.0.0.1` e a "prova dos nove" automática (`ffv1`), mexer no compressor de áudio ou em animações criaria processos zumbis e regressões invisíveis no export. |
| **`audioCadeia.js` (dentro do 2B)** | **Task 19 (VU Meter)** | O navegador só permite conectar **um** nó de leitura (`createMediaElementSource`) por `<audio>`/`<video>`. Se o VU Meter fosse feito antes de extrair a cadeia de áudio única, o som ficaria mudo ou duplicado. |
| **`Frente F` (dentro do 2B)** | **Task 20 e Task 21** | O plano antigo de Task 20/21 usava parâmetros incompatíveis com o FFmpeg. Seguir a `Frente F` garante que a borracha de volume e o auto-ducking soem idênticos no Player e no vídeo exportado. |
| **1B (Bearer) + 3A (`/mcp` no FastAPI)** | **3B e 3C (5 IAs operando o editor)** | O Qdrant embutido **não aceita dois processos abrindo a mesma pasta**. Se o MCP fosse um processo solto no terminal, o Talho aberto travaria na hora com erro de lock. |
| **4E (Central de Exportação) + 5F (Campos de Catálogo)** | **5G (Catálogo CSV + PBCore)** | O PBCore precisa de casa e de conteúdo: mora como formato dentro da aba Exportar com fila e só vale para quem recebe se levar os campos de direitos e autorização de imagem. Feito antes, viraria mais um botão solto com a ficha vazia justamente nos direitos. |
| **5C (`scene_media` + chaves estáveis)** | **5D (Matriz e Storyline)** | Não dá para desenhar um mapa ligando cenas do roteiro aos vídeos gravados enquanto a tabela que faz essa ponte (`scene_media`) não existir e os IDs das cenas mudarem a cada reimportação. |
| **6A (`talho-bench` com gabarito humano)** | **Automação de descartes/cortes** | Regra de ouro da sala de montagem: **nunca deixar a IA jogar material fora automaticamente** antes de provar contra um conjunto de provas humano que ela não erra. |

---

## 3. Estágio 0 — Quick Wins Imediatos & Estancamento (✅ CONCLUÍDO)

### 0A — Quick Wins de Interface e Ferramentas NLE (`✅ Concluído: ae252e0, a59fc02`)
- 🎬 **Na Sala de Corte (Leigo / Montador):**
  - **Metáfora:** Ajustar as dobradiças frouxas da mesa de luz e colocar etiquetas coloridas nas latas de filme.
  - **Uso prático no editor:** Você pode arrastar as 8 alças de escala/rotação direto no monitor Program sem a interface travar ou recarregar o painel; clicar em *Configurações da Sequência* abre o Inspetor mesmo se ele estiver fechado; o recorte (*Crop*) impede que você corte mais de 90% somando dois lados (evitando sumir a imagem por acidente); e você ganha **8 Rótulos de Cor** nos clipes (**Task 22**) pelo menu de contexto.
  - **Por que importa para o programa:** Fecha erros imediatos de uso diário, consolida 3 cópias repetidas de código que configuravam o 1º clipe da timeline e guarda a resolução/FPS no histórico de Desfazer (`TIMELINE_HISTORY`).
- ⚙️ **Debaixo do Capô (Programador):**
  ```text
  MouseMove nas alças (player.js:6820)
     ├── ANTES: chamava refreshClipInspector() a cada pixel ──► recriava DOM e quebrava o arraste
     └── AGORA: chama syncTransformInputsInPlace(localTf) ──► só atualiza os números nos inputs
                e só abre/atualiza o inspetor completo no mouseup!
  ```
  ```js
  // src/ui/js/player.js (trecho real pós-0A)
  STATE.activeTimelineCuts = cuts;
  this.syncVideoToPlayhead(); // agora chama syncProgramViewport() no início
  if (interaction && typeof interaction.syncTransformInputsInPlace === "function") {
      interaction.syncTransformInputsInPlace(localTf); // atualiza números sem destruir o foco
  }
  ```
- 📓 **O que mudou pelo caminho:**
  - Durante o teste da **Task 22 (Color Labels)**, notou-se que o submenu de cores cortava na borda inferior da tela quando o clipe ficava muito embaixo; isso gerou o commit extra `a59fc02` reposicionando o submenu.
  - O controle visual `--space-scale` (para aumentar/diminuir o espaçamento da UI) foi **adiado de propósito** e transformado no simulador interativo [`espacamento-space-scale.html`](../docs/planos/explicativos/espacamento-space-scale.html) para você decidir depois com calma.

---

### 0B — Quick Wins de Render e Paridade Fila 0 (`✅ Concluído: 9972298, ead9c01, 4b5c023, dbfddf3, 945b843`)
- 🎬 **Na Sala de Corte (Leigo / Montador):**
  - **Metáfora:** Afinar os alto-falantes da ilha e a balança da gráfica para que a cor, o brilho, o som e o último quadro do filme impresso batam exatamente com o que você viu na tela.
  - **Uso prático no editor:** Áudios mono não saem mais 3 dB mais baixos no arquivo exportado; a equalização (graves, médios, agudos) soa igual no Player e no MP4; o último frame do vídeo não some na exportação; a transição *Dip to White* (clarão branco) passa a existir de verdade no render; o desfoque de clipe iguala o dos títulos; e mudanças de velocidade constante agora são entendidas ao exportar para DaVinci Resolve / Kdenlive via OTIO.
  - **Por que importa para o programa:** Elimina os 5 desvios mais fáceis e graves entre o que você monta no navegador e o que o cliente recebe no arquivo final.
- ⚙️ **Debaixo do Capô (Programador):**
  ```text
  WebAudio (player.js)                     FFmpeg (grafo_audio.py / grafo_video.py / comando.py)
  ─────────────────────                    ───────────────────────────────────────────────────
  hpf / low / high Q      ═══════►         highpass width=1.122018 · shelves width=0.5
  mono -> 2 canais iguais ═══════►         pan=stereo|c0=c0|c1=c0 (compensa -3 dB do pan padrão)
  último quadro visível   ═══════►         fps=...:eof_action=pass (não corta o frame final)
  dip_white               ═══════►         ramo dedicado video_dip_white em grafo_video.py
  ```
  ```python
  # src/export/video_render/grafo_audio.py (trecho real pós-0B)
  # No WebAudio o highpass usa Q em dB (1 dB ≈ 1.122018) e shelves S=1 equivalem a width=0.5
  if params["hpf_hz"] > 0:
      filtros.append(f"highpass=f={_num(params['hpf_hz'])}:width_type=q:width=1.122018")
  if params["low_db"] != 0.0:
      filtros.append(f"bass=g={_num(params['low_db'])}:f=250:width_type=q:width=0.5")
  ```
- 📓 **O que mudou pelo caminho:**
  - Ao conferir as curvas de transição, decidiu-se **adiar** o alinhamento da curva `"bezier"` vs `"s_curve"` para não atrasar os ganhos rápidos do `0B`. Foi criado o plotter interativo [`curvas-bezier-vs-s-curve.html`](../docs/planos/explicativos/curvas-bezier-vs-s-curve.html) para resolver antes da `Frente F` e da `Frente B Nível 1`.

---

### 0C — Higiene Operacional, Segurança Básica & Schema (`✅ Concluído: 44077f0, 1c4848a, 8cc01fa, 2e57224, a1dc7b2`)
- 🎬 **Na Sala de Corte (Leigo / Montador):**
  - **Metáfora:** Fechar a porta da sala de edição por dentro para que nenhum site aleatório aberto noutra aba possa espiar seu projeto, e conferir a caixa de ferramentas antes de ligar a máquina.
  - **Uso prático no editor:** Nomes de arquivos ou mensagens no chat com símbolos especiais (`<script>`, etc.) nunca executam código indesejado; o diagnóstico de sistema (*preflight*) testa de verdade se o Chrome/Edge está funcionando em vez de assumir que sim; o painel de hardware realmente passa a obedecer à escolha CPU/GPU do usuário; e todas as dependências Python ficam declaradas corretamente.
  - **Por que importa para o programa:** Fecha brechas clássicas de segurança local (CORS aberto, XSS), evita falha silenciosa ao criar banco do zero sem a coluna `face.embedding` e remove o `--reload` automático que reiniciava o servidor no meio de uma edição se algum arquivo mudasse.
- ⚙️ **Debaixo do Capô (Programador):**
  - `server.py`: CORS restrito às origens locais permitidas; `--reload` movido apenas para `-Dev`.
  - `chat.js` e `timelineInteraction.js`: escaping seguro de HTML contra XSS (`SEC-03`).
  - `schema.py`: coluna `embedding` incluída diretamente no `CREATE TABLE face` + migração segura em `init_db`.
  - `requirements.txt` + `modelos_locais.py` + `settings_registry.py`: dependências explícitas (`pypdf`, `sherpa-onnx`, `soundfile`, `pytest`, `syrupy`), conexão real de `hardware.ai_device` e alinhamento da Wiki/`face_pipeline.py`.
- 📓 **O que mudou pelo caminho:**
  - Planos antigos mandavam apagar as chaves `assemblyai_key`, `deepgram_key` e `auphonic_key` achando que eram código morto. A verificação no código real provou que **elas têm leitores ativos**, então foram **preservadas** com segurança enquanto só as chaves realmente mortas saíram.

---

## 4. Estágio 1 — Fundação Arquitetural Sem Retrabalho

### 1A — Estado da Timeline por Instância com Fachada Compatível (`✅ Concluído: 5e05296`)
- 🎬 **Na Sala de Corte (Leigo / Montador):**
  - **Metáfora:** Antes, a mesa de montagem era uma folha gigante colada no chão: só cabia uma sequência por vez. Agora, cada sequência vira uma **bandeja removível completa** (com seus clipes, trilhas, marcadores, agulha e histórico de Ctrl+Z próprios). E colocamos um "mordomo" na porta para que os 21 departamentos antigos da oficina continuem trabalhando sem perceber que a mesa trocou de sistema.
  - **Uso prático no editor:** Prepara o programa para abrir **várias sequências em abas**, isolar o Ctrl+Z de cada sequência e permitir que a IA trabalhe em uma **Timeline Clone** sem jamais bagunçar a sua montagem original.
  - **Por que importa para o programa:** Existiam **1.555 referências diretas** a `TIMELINE_STATE`, `TIMELINE_HISTORY` e `STATE.activeTimelineCuts` espalhadas por 21 arquivos e 44 autotestes. Reescrever tudo à força quebraria o editor por semanas; a fachada compatível preserva 100% do código atual funcionando no dia 1.
- ⚙️ **Debaixo do Capô (Programador):**
  ```text
  21 arquivos do Editor (1.555 chamadas a TIMELINE_STATE / TIMELINE_HISTORY)
                         │
                         ▼ (Proxy transparente — createActiveFacadeProxy)
              SEQUENCE_MANAGER.getActiveSequence()
               ├── Aba "Principal"  ──► TimelineSequenceState { cuts, tracks, history... }
               ├── Aba "Cena 04"    ──► TimelineSequenceState { cuts, tracks, history... }
               └── Clone IA (Turno) ──► TimelineSequenceState { isolado da principal }
  ```
  ```js
  // src/ui/js/timelineState.js:9907-9969 (código real implementado em 5e05296)
  export const SEQUENCE_MANAGER = new TimelineSequenceManager();

  export const TIMELINE_STATE = createActiveFacadeProxy(
      () => SEQUENCE_MANAGER.getActiveSequence(),
      { __isTimelineFacade: true, computeAdjustmentFadeFactor, computeClipFadeFactor }
  );
  // Qualquer leitura em TIMELINE_STATE.cuts redireciona automaticamente para a aba ativa!
  ```
- 📓 **O que mudou pelo caminho:**
  - A diretriz de **Timeline Clone / Múltiplas Sequências Fantasmas para a IA** exigiu que a `TimelineSequenceState` já nascesse preparada não só para abas de usuário (Task 25), mas também para `ghostTrack`, metadados de clone e histórico independente (`TIMELINE_HISTORY` também virou Proxy para `seq.history`), validado com o protótipo [`timeline-clone-ia.html`](../docs/planos/explicativos/timeline-clone-ia.html) e coberto por `tests/autoteste_timeline_sequence_state.mjs`.

---

### 1B — Saneamento Crítico de Segurança & Banco (`✅ Concluído: 98656c7, 5561def, d4957d1, 4678990, 6b17c9c`)
- 🎬 **Na Sala de Corte (Leigo / Montador):**
  - **Metáfora:** Colocar tranca eletrônica com crachá na sala de máquinas, impedir que qualquer ferramenta passe perto do HD onde ficam os brutos originais, e consertar o caminhão de mudança do projeto para não esquecer metade das caixas no caminho.
  - **Uso prático no editor:** Se você exportar/importar um projeto entre dois computadores (`sync.py`), todas as **30 tabelas** (incluindo fotos, rostos, cenas e timelines v2) viajam juntas sem perder IDs nem deixar o buscador visual Qdrant dessincronizado; uploads de ZIP gigantes ou caminhos maliciosos são bloqueados; e o banco faz backup seguro mesmo enquanto está em uso (`WAL`).
  - **Por que importa para o programa:** Eliminou `eval()` no `ffprobe` (risco grave de execução arbitrária), removeu letras de disco `F:/` travadas no código (substituídas por guardas configuráveis em `storage_guards.py`), impediu acesso de rede externa sem token (`127.0.0.1` + Bearer) e protegeu contra *zip-bomb* e *path traversal*.
- ⚙️ **Debaixo do Capô (Programador):**
  ```text
  Requisição sensível ──► security.py (exige loopback + token Bearer local)
  Import/Export ZIP   ──► limites de taxa/tamanho (anti zip-bomb) + normalização anti "../"
  Sync de Projeto     ──► copia proxies/mídia ANTES do commit SQLite ──► remapeia IDs ──► outbox Qdrant
  Backup SQLite       ──► sqlite3.Connection.backup() + PRAGMA integrity_check + os.replace atômico
  ```
  ```python
  # src/db/backup.py:67-79 (código real implementado em 5561def)
  src_conn.backup(dst_conn)                 # Copia páginas de forma segura mesmo com WAL ativo
  _check_sqlite_integrity(dst_conn, "Backup SQLite")
  sha256_hex, size_bytes = _compute_sha256_and_size(tmp_path)
  os.replace(tmp_path, dest_path)           # Troca atômica: ou o backup inteiro existe, ou nada mudou
  ```
- 📓 **O que mudou pelo caminho:**
  - Planos antigos citavam `src/services/task_manager.py`, mas a auditoria mostrou que esse arquivo não existe — o gerenciador real é `src/core/tasks.py` (`TASK_MANAGER`).
  - A estratégia de backup/sync precisou incluir `proxy_photo_{id}.webp` e **parar de mutar hashes com prefixo `_imp_`** durante importações (o que quebrava a ligação com o Qdrant).

---

### 1C — Rede de Segurança de Render & Navegador Único (`✅ Concluído: 11efef5, 3fe1d6b, 916cf27, da91a0c`)
- 🎬 **Na Sala de Corte (Leigo / Montador):**
  - **Metáfora:** Contratar um laboratório oficial com **auditor sem perdas** e **recibo assinado** para cada filme que sai da sala de edição. Antes de mexer em efeitos complexos de áudio, legendas e animações, o programa ganha uma "prova dos nove" matemática e um navegador invisível bem-educado que nunca deixa processos fantasma comendo memória RAM.
  - **Uso prático no editor:** Os títulos e créditos já rodam pelo navegador local seguro em `127.0.0.1` com paridade visual bit-a-bit e encerramento imediato quando você cancela uma exportação; todo vídeo exportado agora gera um recibo técnico auditável (`<destino>.receipt.json`, visível também em `/api/timeline/{id}/render/ultimo`); e uma bateria com **18 cenários sintéticos** vigia quadros, cores, cortes, blend modes, áudio e títulos contra regressões.
  - **Por que importa para o programa:** Sem essa rede de segurança (`Frente B Nível 1` com vídeo sem perdas `ffv1` + `pcm_s16le`), cada melhoria futura no Player ou no FFmpeg poderia quebrar alguma coisa sem ninguém perceber até o dia da exibição. E sem o `src/navegador/` unificado, cada módulo abria um Chrome separado e deixava processos órfãos no Windows ao cancelar.
- ⚙️ **Debaixo do Capô (Programador):**
  ```text
  1) Frente D1 (E0–E3) · src/navegador/ + titulos.py + execucao.py + fidelidade.py
     ├── servidor.py (127.0.0.1/<token>/, isSecureContext, Range, PUT atômico)
     ├── lancador.py (--proxy-bypass-list=127.0.0.1;localhost;<-loopback>)
     ├── diagnostico.py (diagnostico_barato em 16,24 ms) + orfaos.py + Navegador.abortar()
     └── paridade bit-a-bit de títulos (ImageChops.difference == None)

  2) Video Receipts · src/export/video_render/recibo.py
     └── grava <destino>.receipt.json (sequence_sha256, hashes das mídias, comandos FFmpeg e ffprobe)

  3) Frente B Nível 1 · tests/render_regressao/ (18 cenários + referências douradas)
     ├── ajudantes.comando_intermediario() -> troca saída para FFV1 + PCM s16le sem perdas
     ├── fontes.py (código de barras 11 bits por frame, SMPTE HD, foto) + metricas.py + oraculos.py
     └── 2 divergências conhecidas isoladas em strict xfail: REVERSO_UM_QUADRO (2C) e HD_SEM_ETIQUETA_BT709 (4A)
  ```
  ```python
  # Fluxo unificado do Estágio 1C (11efef5..da91a0c)
  cmd = ajudantes.comando_intermediario(timeline)        # FFV1 -level 3 + pcm_s16le para medir quadros/áudio em NumPy
  recibo.gravar_recibo_export(destino, timeline, probe)  # Emite <destino>.receipt.json ao fim do render
  nav.abortar()                                          # Encerra árvore Chromium imediatamente ao cancelar
  ```
- 📓 **O que mudou pelo caminho:**
  - A entrega foi dividida em 4 marcos limpos (`11efef5` → `3fe1d6b` → `916cf27` → `da91a0c`), medindo `16,24 ms` no `diagnostico_barato()` em Windows e adicionando `--proxy-bypass-list` no Chromium para não passar `127.0.0.1` por proxies locais.
  - Os cenários `03` (`REVERSO_UM_QUADRO`, que vai para a decisão do **2C**) e `06` (`HD_SEM_ETIQUETA_BT709`, que entra no **4A**) foram isolados como `@pytest.mark.xfail(strict=True)` para a suíte já atuar 100% verde como guarda-costas automática do motor.

---

## 5. Estágio 2 — Prioridade 1: Ferramentas NLE Restantes & Fluxo de Áudio/Sequência

### 2A — Índice de Sequência (*Sequence Index*, `✅ Concluído: 2cac41f`)
- 🎬 **Na Sala de Corte:**
  - **Metáfora:** O *índice remissivo* vivo de um livro gigante de edição — você abre a folha lateral ou destaca num segundo monitor e enxerga o filme inteiro em linhas pesquisáveis.
  - **Uso prático no editor:** Uma tabela viva com todos os **clipes, transições e marcadores** da sequência atual, facilitando o dia a dia na ilha: em vez de dar zoom e varrer pista por pista procurando erro antes do export, o painel acende automaticamente **mídias offline**, ***flash frames* (`≤ 5` quadros)**, **trilhas mutadas ou ocultas**, **clipes desativados** e **dessincronia A/V** (`SYNC ±Nf`). Tem filtro rápido por diagnóstico/categoria (`Alertas`, `Offline`, `Flash`, `Sync`, `Silêncio/Desat.`), filtro por pista e por rótulo de cor, busca instantânea por nome/timecode/nota, **salto para o corte em 1 clique**, modo **Seguir agulha** acompanhando o player ao vivo, destaque em janela própria (*pop-out*) e exportação direta para planilha **`.csv`** (UTF-8 com BOM).
  - **Por que importa para o programa:** Em documentários longos com centenas de cortes, revisar continuidade, direitos, áudio mudo e *flash frames* escondidos no zoom distante caía na tentativa e erro — agora vira conferência técnica de segundos, já plugada na fachada `TIMELINE_STATE` para acompanhar cada aba de sequência quando entrar a Task 25 (`2D`).
- ⚙️ **Debaixo do Capô:**
  - `src/ui/js/sequenceIndex.js`: funções puras (`FLASH_FRAME_MAX_FRAMES = 5`, `isCutOffline`, `buildSequenceIndexRows`, `computeSequenceIndexSummary`, `filterSequenceIndexRows`, `exportSequenceIndexToCSV`, `jumpToSequenceIndexRow`) + classe controladora `SequenceIndex` e `initSequenceIndex()`, lendo estritamente via fachada `TIMELINE_STATE` e `STATE` (sem duplicar estado mutável).
  - Registrado como **aba nativa `"Índice"` (`tabpanel-index` / `#sequence-index-container`)** em `src/ui/index.html`, `src/ui/js/main.js`, `src/ui/js/dockModel.js`, `src/ui/js/tabPanels.js`, `src/ui/js/workspaceManager.js`, `src/ui/panel.html` e `src/ui/panel-group.html`, com layout responsivo via `@container seq-index` em `src/ui/styles.css` e suíte `tests/autoteste_sequence_index.mjs`.
  ```js
  // src/ui/js/sequenceIndex.js (trecho real entregue em 2cac41f)
  export const FLASH_FRAME_MAX_FRAMES = 5;

  const offline = isCutOffline(cut, mediaCatalog);
  const flashFrame = durationFrames >= 1 && durationFrames <= FLASH_FRAME_MAX_FRAMES;
  const mutedTrack = Boolean(trackObj && (trackObj.muted || trackObj.hidden));
  const syncInfo = getClipSyncStatus(cut, cuts, syncSeqAdapter);
  const outOfSync = Boolean(syncInfo && syncInfo.offset !== 0);
  // 1 clique na linha chama jumpToSequenceIndexRow() e exportSequenceIndexToCSV() gera CSV UTF-8 BOM
  ```
- 📓 **O que mudou pelo caminho:**
  - Durante a implementação, o painel foi enriquecido além da lista básica de cortes: entrou detecção integrada de **dessincronia A/V** via `getClipSyncStatus()`, diferenciação entre trilha mutada (`MUTADO`), trilha oculta (`OCULTA`) e clipe desativado (`DESAT.`), limiar prático de `<= 5` quadros para *flash frames*, modo **Seguir agulha**, filtros combinados por pista/cor/diagnóstico e layout adaptativo em container query (`@container seq-index`). Como virou a 7ª aba direita nativa (11 `tabpanel-*` no total), os autotestes `autoteste_dock_tabs.mjs` e `autoteste_dock_model.mjs` foram atualizados junto na entrega.
- 🗺️ **Evolução planejada em 5 Ondas ([`PLANO_INDICE_SEQUENCIA_EVOLUCAO.md`](../docs/planos/PLANO_INDICE_SEQUENCIA_EVOLUCAO.md)):** para acoplar novos superpoderes sem antecipar backend nem gerar retrabalho:

| Onda | Quando entra | O que acrescenta ao Índice |
|---|---|---|
| **Onda I (`2A.2`) ✅** | Entregue em `acb8198` (Estágio 2, 100% frontend) | *Micro-gaps* (`≤5f`), *Through Edits* (unir corte), *Duplicate Frames*, mismatch FPS/resolução, `fora_do_projeto`, seleção múltipla + ações em lote (1 Undo), marcadores *To-Do*, revisão de títulos e soma de duração |
| **Onda II (`2B-idx`)** | Acoplada ao `2B` (Áudio Completo) | Seção `"audio"` em `/api/timeline/index-enrich`: alertas `CLIPPING`, `SALTO LUFS`, `FALA SEM TRAT.` + preset **Music Cue Sheet (`.csv`)** |
| **Onda III (`3B-idx`)** | Junto a `3A` + `3B` (MCP & Clone IA) | Modo **Diff da IA** (unifica *Changes*), tool MCP `get_sequence_index_alerts`, **`PALAVRA CORTADA`** (`transcript`), **`ORIGINAL OFF`** no HD e **Roteiro Pós-Montagem** |
| **Onda IV (`4A–4C-idx`) ✅** | Entregue na `main` (`4A` `56115a8`, `4B` `9785ae5`, `4C` `ea752a2`) | `4A`: **`LOG SEM COR` / `HDR→SDR`** · `4B`: aba/filtro **Legendas** (`42×2 / 17 cps`, `PISCA CORTE`, `ÓRFÃ`, revisão clicável) · `4C`: **`FALA SOBREPOSTA`** |
| **Onda V (`5A–5E-idx`)** | Acoplada ao Estágio `5` | `5A`: busca semântica *dentro* da sequência + repetição · `5C`: cobertura de cenas + *jump cuts* · `5E`: **Tempo de Tela & Direitos de Imagem (`.csv`)** sobre ArcFace real |

- ✅ **Onda I entregue (`acb8198`, na `main`; revisão cruzada pendente):**
  - 🎬 **Na Sala de Corte:** o Índice deixou de só *mostrar* problemas e passou a *consertá-los*. Ele acusa **micro-gaps** (buracos de até 5 quadros), **cortes inúteis** (*through edits*: dois pedaços do mesmo plano sem mudança de quadro, com botão **Unir**), **trechos duplicados**, **FPS/resolução diferentes da sequência** e mídia **fora do projeto**. Dá para marcar várias linhas (`Ctrl`/`Shift`) e aplicar cor, desativar, unir, fechar gaps ou remover de uma vez, e **um único `Ctrl+Z` desfaz o lote inteiro**. Os marcadores ganharam o tipo **To-Do** (botão na agulha, `T` salta ao próximo pendente, `Espaço` conclui), os títulos são revisados pelas setas (`Enter` abre o Inspetor) e a barra de informações soma a duração do que está filtrado sem contar duas vezes imagem e som vinculados.
  - ⚙️ **Debaixo do Capô:** novos detectores puros em `src/ui/js/sequenceIndex.js` (`findMicroGaps`, `findThroughEdits`, `findDuplicateFrames`, `detectTechnicalMismatch`, `computeFilteredDuration`) e ações em lote embrulhadas em `runSequenceIndexBatch` → uma única transação `TIMELINE_HISTORY.record(...)`. Em `timelineState.js` (hotspot `H2`) só os marcadores mudaram, de forma aditiva: `kind: "standard" | "todo"` e `completed`, e projetos antigos carregam como marcador comum. As colunas escolhidas ficam em `localStorage` (`capiau.sequenceIndex.columns.v1`), e a miniatura é carregada só quando aparece.
  - 🔧 **Ajuste de 22/12/2026 (`fa58c4a`; revisão cruzada pendente) — legenda não é buraco:** **Metáfora:** o fiscal multava o espaço em branco entre dois parágrafos. O gerador deixa **2 quadros de respiro entre legendas** de propósito, e o Índice acusava cada um como *micro-gap*; fechá-los puxaria o texto para fora do sincronismo com a fala. Agora `findMicroGaps` ignora o espaço ao lado de uma legenda e continua verificando vídeo, áudio e títulos comuns. Numa timeline real do Making of Monstro, os avisos caíram de **20 para 1**, e o que sobrou era um buraco verdadeiro de 1 quadro na V1.
  - 📓 **O que mudou pelo caminho:** o teste manual rodado no app real (porta isolada, 11 clipes do *Making of Monstro*, prints + `estado.json`) achou 4 bugs que os autotestes não viam: o `Espaço` não concluía o To-Do (o eco de seleção da timeline trocava a linha ativa), o nome do clipe ficava espremido no painel estreito, o popover de **Colunas** era cortado por um `overflow: hidden !important` global e o botão **CSV** ficava cortado. Também apareceu um bug antigo da `main`: ao recarregar, a aba direita salva (ex.: Índice) ficava com o botão aceso, mas o painel mostrava a Transcrição, porque `main.js` restaurava a aba **antes** de registrar o ouvinte `rightTabChanged`. A correção (`c645973`) registra o ouvinte primeiro (as 7 abas voltaram a reabrir certo), e na mesma frente o cabeçalho do **Painel Lateral** e da **Biblioteca** passou a mostrar o nome e o ícone da aba ativa (`12214c1`, função única `syncPanelTitles()` em `tabPanels.js`). As duas entraram na `main` pelo merge `8f12ef0`.

### 2B — Áudio Completo com Paridade & Recuperação por IA Local (`Frente A` + `Task 19` + `Task 20` + `Task 21`, `✅ Concluído na main: d3f6d9b..2aabd37 · Merge 4d0f65e · T4 backend a6b92eb · H1/H2 7139d65, revisadas em 989923a`)
- 🎬 **Na Sala de Corte:** **Metáfora:** Uma mesa de som profissional completa com medidor de agulha ao vivo, lápis de borracha na waveform, operador automático de auto-ducking e um cirurgião acústico de **IA local 100% offline** sob controle fino. **Entregue:** (1) Medidor estéreo retrátil ao vivo no Program (`#program-audio-meter`, **Task 19**), (2) Borracha de volume editável direto sobre a waveform (`Ctrl+Hover` com cursor `+`, `Ctrl` ajuste fino 5×, `Shift` trava de eixo, `Alt` contínuo, pílula sempre no topo acima dos títulos, **F0–F3 / Task 20**), (3) Papel explícito **Voz / Música / SFX** no cabeçalho de cada pista de áudio + Auto-ducking por seleção e botão direito direto na timeline (`Abaixar sob a voz`) e nivelador RMS por frase (`Nivelar falas`, **F4–F5 / Task 21**) com selo `Desatualizado` automático, (4) dinâmica/compressão via WebAudio `OfflineAudioContext` casando 0.0 no *null test* contra a cadeia ao vivo, (5) trava impedindo que o redutor de ruído automático estrague trilhas musicais ou som ambiente, e **(6) Recuperação de Áudio com IA Local (`DPDFNet 48 kHz` via `sherpa-onnx`, 100% offline)** em **Tratamento (gera arquivo)** com prévia de 15 s, sliders de **Força (`6–18 dB`)**, checkbox **Remover limite (máximo)**, **Mistura (`Original ↔ IA`, `0–100%`)**, **Loudness alvo (`-24` a `-12 LUFS` com atalhos `-23 TV`, `-16 Web`, `-14 YT`)**, **Teto de pico (`-3` a `-0,5 dBTP`)** e botão **Explicações** liga/desliga no cabeçalho para ocultar ou exibir todas as descrições didáticas conforme a preferência do editor.
- ⚙️ **Debaixo do Capô:**
  - `src/ui/js/audioCadeia.js` centraliza o `AudioContext` único sem conflito de `createMediaElementSource`; `src/ui/render_audio.html`, `src/ui/js/renderAudio.js`, `src/export/video_render/wav_f32.py` e `cadeia_audio.py` executam a cadeia offline via `src/navegador/` (`1C`), com medições no Windows registradas em `docs/MEDICOES_AUDIO.md` (`MA1–MA12`, *null test* `0.0`).
  - `src/ui/js/automacaoFaixa.js` e `src/export/video_render/automacao.py` garantem a mesma matemática de curvas no Player (`player.js`), na timeline (`timelineFaixa.js` + `timelineRenderer.js` com camada `drawTransientOverlays()`) e no FFmpeg (`-/filter_complex` + `asetnsamples=256`); `timelineState.js` + `panels.js` persistem `audioRole` nas pistas; `src/media/audio_analise.py` e `src/api/routes/audio_automacao.py` geram ducking resiliente a clipes sem mídia quando há voz válida; `audio_denoise.py` bloqueia `CATEGORIAS_SEM_FALA`.
  - **IA Local Parametrizada:** `src/media/audio_chain.py` aceita `denoise_ia:<db|sem_limite>[:<mix>]` mantendo retrocompatibilidade em `100%`; `src/media/audio_denoise.py` executa **DPDFNet 48 kHz** offline via `sherpa-onnx` com mistura Dry/Wet (`mix * ia + (1 - mix) * orig`); `src/worker_audio.py` aplica o reparo pré-IA (`adeclip + adeclick`), IA no meio e pós-IA (`loudnorm + alimiter`); `GET /api/audio/denoise/status` expõe a disponibilidade local e a UI propaga o `detail` HTTP real + preferência `capiau.audioRenderShowHelp` em `localStorage`.
  ```text
  player.js (WebAudio) ──► audioCadeia.js ──► 1 única fonte ──► VU Meter L/R (#program-audio-meter)
                                            ├──► OfflineAudioContext via src/navegador/ ──► Null Test 0.0
                                            ├──► automacaoFaixa.js / automacao.py ──► Borracha NLE + Papel Voz/Música + Ducking
                                            └──► DPDFNet 48 kHz (sherpa-onnx local) ──► Resgate estourado/Voz limpa (Força + Mistura Dry/Wet)
  ```
- 📓 **O que mudou pelo caminho:** No FFmpeg 8 local, expressões planas acima de ~100 pontos batiam no limite de recursão (`AVERROR(ENOMEM)`); `automacao.py` passou a montar soma em árvore balanceada (`_somar_balanceado`) e `comando.py` trocou `-filter_complex_script` por `-/filter_complex`. Na validação prática em timeline real do projeto **Making of Monstro** (`timeline 62`), resolvemos o bug de erro genérico (`HTTP 400`) em `Resgate estourado com IA`, instalamos `sherpa-onnx` + modelo `dpdfnet2_48khz_hr.onnx` nesta máquina e adicionamos os sliders explicados de Força/Mistura/Loudness/Teto + botão liga/desliga **Explicações** e o verbete `mistura_ia` no glossário. Validado por 117 testes Python, 39 checks do worker, 5 autotestes Node e renders reais em áudio/MP4; integrado na `main` (`4d0f65e`) e com a worktree `wt-2b-audio` encerrada. `AUDIO_NAVEGADOR_PARIDADE_MEDIDA` permanece `False` por ora e **Onda II (`2B-idx`)** segue reservada para o **Trem 3**.
- 🔍 **Revisão cruzada `T4` (20/12/2026):** O lote backend sem conflito com o `4B` foi corrigido em **`a6b92eb`** (`tests/test_revisao_2b_t4.py`, 7 casos): broadcast mono `(N,1)` + `mix < 1.0` e captura de `AttributeError`/`TypeError` em `audio_denoise.py`; dreno assíncrono de `stderr` + `-v error -nostats` em `cadeia_audio.py`; compatibilidade de `_ducking_desatualizado` com snapshot JS (`timelineStartFrame`/`in`/`out`) e defaults/filtro de pistas mudas de `audio_dynamics` em `fidelidade.py`; fechamento do navegador antes de `_limpar(tmpdir_audio)` em `execucao.py`; e tratamento de erro/timeout do FFmpeg sem HTTP 500 em `audio_automacao.py`. **Fechados depois em `7139d65` e revisados em `989923a` (`H1`/`H2`):** gate preso na topologia ao vivo (`player.js`/`audioCadeia.js`), retenção de nós WebAudio ao remover pista (`player.js`), nivelador RMS com `speed`/`reverse`/`modo="subir"`, `require_local_auth` + `getAuthHeaders` nas rotas `POST` de áudio e botão/opção `forcar_denoise` na UI.
- ✅ **Pendências `H1`/`H2` (30/12/2026, `7139d65`; revisadas em 31/12/2026, `989923a`):** o gate volta a responder ao vivo, a pista removida solta de vez o seu som da memória, o nivelador considera velocidade e reverso, as rotas de áudio exigem o token local e o Tratamento ganhou a opção de forçar o denoise. O modo `subir` do nivelador agora é recusado com aviso. A revisão achou três defeitos pequenos, já corrigidos: a caixa de forçar o denoise aparecia em todo clipe, desmarcava a cada **Aplicar**, e o gate de uma pista removida continuava trabalhando escondido.
- ✅ **Painel Tratamento em três blocos (31/12/2026, `e426888`):** Passos, Motor e Gerar, com botões mais claros e sem texto cortado no painel estreito. Falta o autor clicar em **Prever 15 s** e **Aplicar** no painel novo.
- ✅ **Volume do clipe até +15 dB (22/12/2026, `eecb4b0`, na `main`; falta o teste de ouvido do autor):** é o botão de ganho do gravador, para levantar uma fala gravada baixa. O controle **Nível** mostra dB, gruda no 0 e volta a ele com duplo clique. O player e o vídeo exportado ficaram a no máximo 0,10 dB um do outro (medido com ruído constante). Se a soma das pistas estourar, um limitador segura os picos dos dois lados e a luz do medidor avisa. Projeto sem clipe acima de 0 dB continua com o mesmo som.

### 2C — Paridade de Viewport & Multi-Track no Player (`✅ Concluído: 0fbef6a..712f51f`)
- 🎬 **Na Sala de Corte:** **Metáfora:** Alinhar as lentes do projetor para que todas as camadas transparentes empilhadas apareçam de verdade e ninguém desapareça entre pistas. **Entregue:** Corrigido o **Defeito #8** (todas as pistas de vídeo visíveis agora compõem juntas no Program, incluindo ajustes intermediários); fechado o **Defeito #6** seguindo a Opção A (`out - 1` frame, sem vazar o quadro seguinte no reverso); consolidado `computeContentRect()` + paridade do Crop em modo `fit` sobre a imagem visível (não sobre as faixas pretas); e alinhado o slider de volume do inspetor a `0–100%` até o `2B`.
- ⚙️ **Debaixo do Capô:** Pools expansíveis (`_videoPool`, `_photoPool`, `_mattePool`) + `zIndex` dinâmico em `player.js`/`renderCache.js`; `outSec - (1 / fps) - offsetSec` + enfileiramento de `_pendingSeekTarget` no ramo reverso (bug real descoberto ao capturar 4 prints diretos na interface); `filtros_crop_em_fit` em `geometria.py`/`grafo_video.py`; remoção do `xfail` `REVERSO_UM_QUADRO` (`58 passed, 1 xfailed` em `tests/render_regressao`) e documentação do fluxo de evidência em UI real em `docs/GUIA_TESTES_EVIDENCIA_UI_E_WEBMCP.md`.

### 2D — Task 25: Múltiplas Timelines em Abas & Clone Isolado (IA) (`✅ Concluído na main: 23e464d..4fc8ecf · Merge 8afde06 · Revisão T4 integrada`)
- 🎬 **Na Sala de Corte:** **Metáfora:** Poder abrir várias mesas de corte ao mesmo tempo — uma para a entrevista, outra para o trailer, outra para o corte final — e alternar entre elas com um clique. E, ao lado delas, uma **mesa de rascunho** onde se pode desmontar tudo sem medo, porque o corte de verdade está em outra mesa. **Por que importa:** Nenhum projeto médio ou grande vive com uma sequência só, e ninguém quer testar uma ideia arriscada em cima do corte aprovado.
- 🗂️ **Como funciona na prática:**
  - Uma **barra de abas** fica acima do cabeçalho da timeline. Cada aba é uma timeline inteira e separada: pistas, clipes, transições, Ctrl+Z, cache de render e rascunho próprios. Mexer numa aba não muda as outras.
  - **Nova** com **+** ou `Ctrl+Alt+N`; **trocar** com clique ou `Ctrl+Alt+[` / `]`; **renomear** com duplo clique no nome; **salvar** com `Ctrl+S` (a bolinha na aba avisa que há algo não salvo); **fechar** com **×** ou `Ctrl+Alt+W` (sempre fica uma sequência comum aberta). O botão direito na aba traz duplicar, clone isolado, salvar como nova versão, fechar outras e excluir do banco; a seta **⌄** abre as sequências já salvas no projeto.
  - **Copiar e colar entre abas** (`Ctrl+C` numa, `Ctrl+V` na outra) cola na agulha e cuida sozinho de transições (identificador novo, metade sem par descartada), pistas (sem um clipe cair em cima do outro, respeitando pista travada) e quadros por segundo diferentes (24 → 30). Tudo vira um só passo de desfazer.
  - Ao **reabrir o projeto**, as abas voltam na mesma ordem e com a mesma aba ativa; se o editor fechou com algo não salvo, o rascunho é recuperado.
  - A barra é **retrátil**: seta **⌃** ou duplo clique no espaço vazio vira uma linha ciano de 4px; um clique na linha traz de volta, e o estado fica lembrado.
- 🤖 **Para que serve o Clone isolado (IA):** é uma cópia da sequência que **continua ligada à original** e aparece com o selo violeta **IA** na aba.
  - **Diferença para Duplicar:** duplicar cria outra sequência comum, para seguir montando uma versão nova. O clone é um **rascunho** de uma sequência existente: serve para experimentar e revisar antes de aceitar. Fechar todos os clones nunca deixa o projeto sem sequência.
  - **Hoje:** você usa o clone para testar outra ordem de cenas, uma versão mais curta ou outro ritmo. Gostou? Copie os trechos para a original. Não gostou? Feche o clone. A original nunca é tocada.
  - **No 3B:** o clone vira a **área de trabalho da IA**. A IA do editor e os agentes externos via MCP passam a editar **somente em clones**, nunca na sua sequência; você compara clone e original e aceita o que quiser, por trecho. É isso que permite deixar a IA montar à vontade sem risco para o corte aprovado.
- ⚙️ **Debaixo do Capô:** Sobre o `TimelineSequenceManager` do **1A** e o schema v2 do **Gate H3**: a tabela `timeline` ganhou `kind` (`sequence` | `ai_clone`), `parent_timeline_id`, `is_open`, `tab_order`, `is_active` e `ui_state_json`; `src/ui/js/sequenceTabs.js` desenha a barra, hidrata as abas do banco e salva com trava por aba (sem perder edição concorrente); `renderCache.js` separa o cache por sequência com geração por render e `bitmap.close()` seguro; o clipboard remapeia `transitionId` e converte fps em `timelineState.js`.
- 📓 **O que mudou pelo caminho:** Ao juntar o 2D com a `main` (que já tinha o 2B), o roteiro no editor real, com banco isolado e prints de cada ação, achou um **áudio fantasma**: ao reabrir uma aba, `migrateCutsToAV` criava um clipe de áudio na A1 para todo clipe de vídeo colado sem o par e até para fundo de cor ou camada de ajuste, e o próximo salvamento gravava esse áudio de vez. Corrigido em `0d00038` (clipe com `link_id: null` = desvinculado de propósito; geradores nunca ganham áudio; timelines antigas seguem migrando) com `autoteste_2d_migracao_av_fantasma.mjs`. A barra retrátil (`4fc8ecf`) entrou a pedido do usuário, e o duplo clique no vazio da barra passou a recolher a própria barra em vez do cabeçalho da timeline. Seguem pendentes 4 autotestes que já falhavam na `main` antes do 2D (`3point_editing`, `tema_tokens`, `timeline_io`, `video_transitions`); o 2D soma 3 cores fora de token no `tema_tokens`.
- 🔎 **Revisão T4 (18/12/2026 — integrada na `main` em 19/12/2026):** a frente de abas (`cd6e9a2`, branch `fix/2d-t4-abas`) passou a preservar edições feitas durante o save, serializar saves concorrentes sem duplicar `POST`, recuperar rascunhos locais em aba separada e impedir sincronização prematura; a exportação passou a salvar a aba ativa. O clipboard (`e19ff33`, branch `fix/2d-t4-clipboard`) corrigiu remapeamento de transições e efeitos, cross-FPS, ordem/colisão de pistas, recorte com pista travada e atalhos em campos de texto de janelas popout. A API (`ba7ad7d`, branch `fix/2d-t4-api`) ganhou autenticação nas rotas de escrita de abas/timelines, proteção contra dimensões nulas e sincronização restrita às timelines do projeto. Validação: **10/10 + 6/6** em abas, **8/8 + 6/6** em clipboard e **6 testes da API**; os três commits já estão na `main`.

### Fora do plano — Abrir e importar timeline de outros editores (`✅ Na main: 3424769`)
- 🎬 **Na Sala de Corte:** **Metáfora:** a porta de saída da ilha ganhou uma de entrada. Um corte feito no **Kdenlive**, **Premiere**, **Resolve** ou **Final Cut** agora abre no Talho, e antes de gravar você vê a miniatura das pistas, o que vem, o que fica de fora e quais mídias faltam. O que falta entra como bloco **offline**, no lugar certo, e é religado depois. Vêm cortes, transições, velocidade, volume, títulos, marcadores e legendas, conforme o que cada arquivo guarda.
- ⚙️ **Debaixo do Capô:** o projeto `.kdenlive` é lido direto (`f1a85dd`), com posição, tamanho, brilho, contraste, desfoque e zoom de foto (`d690b4a`); `.fcpxml`, `.otio`, `.xml` e `.edl` passam pelo mesmo contrato, fixado em código (`24e8dc8`). `fcp7_aninhadas.py` abre as sequências aninhadas do Premiere, que o OpenTimelineIO devolvia vazias. Marcadores também saem na exportação `.otio` e `.xml` (`192b560`).
- 📓 **O que mudou pelo caminho:** o teste com 25 arquivos públicos de outros editores achou erros que os exemplos próprios não mostravam. O que eles usam e o Talho não tem virou lista de ferramentas candidatas: sequência dentro de sequência, multicam, zoom animado em vídeo e balanço de cor.

### Fora do plano — Defeitos achados gravando os vídeos (`✅ Na main: 5143cc9, fea4616, b32eb80`)
- 🎬 **Na Sala de Corte:** **Metáfora:** gravar as aulas foi o ensaio geral da ilha, e o ensaio achou os parafusos soltos. A série "O corte por dentro" anotou **21 pontos**: 20 foram corrigidos e um não era defeito. Fechar espaço não sobrepõe planos e avisa quando sobra vão; a seta do teclado anda a agulha; **slip**, **slide** e **rolling** dizem por que pararam; no slip, a imagem acompanha a mão; e os temas arrumados à mão sobrevivem a um novo agrupamento.
- 📋 **Lista "Para conferir" (`8893bab`):** o Índice guarda os problemas que ficaram na timeline, e um clique leva a agulha até o ponto.
- ⚙️ **Debaixo do Capô:** a exportação em **29,97** tinha 121 de 800 quadros errados, 5 deles pretos, porque o relógio do arquivo e o da timeline discordavam por uma fração de milésimo; com uma folga na conta, o teste deu zero (`e72d538`). A fusão de plano invertido usa a sobra do arquivo (`04d1fc4`). O arraste não reabre o vídeo a cada movimento (`38b4c2e`) e a caixa de títulos só se reescreve quando muda (`6084929`).
- 📓 **O que mudou pelo caminho:** o quadro preto não estava na lista e apareceu ao testar a fusão. Os vídeos acharam os defeitos, e os consertos deixaram cinco vídeos velhos, já corrigidos. **Falta:** medir o arraste no uso real e exportar material de câmera em 29,97. A lista completa está em [`DEFEITOS_DO_TALHO_2026-12-25.md`](../docs/DEFEITOS_DO_TALHO_2026-12-25.md).

### 2E — *(Opcional pós-decisão)* Onda Lateral da Biblioteca (`⏳ Opcional`)
- 🎬 **Na Sala de Corte:** **Metáfora:** Uma gaveta sanfonada na lateral esquerda para espiar mídias sem cobrir o que você está olhando. **Na prática:** Só entra se você aprovar após responder às 20 perguntas do mockup interativo `onda-lateral.html`, sempre presa à barra lateral (`panelRail.js`) sem jamais sobrepor outros painéis.

---

## 6. Estágio 3 — Prioridade 2: MCP Multi-Harness, Registro Único & Sequência Fantasma

### 3A — Registro Único de Ferramentas, Servidor MCP Multi-Harness, WebMCP & Ponte SSE ao Vivo (`✅ Concluído: 1f829cb, c928eea, 615a5a3`)
- 🎬 **Na Sala de Corte:** **Metáfora:** Em vez de ter portas dos fundos improvisadas, construir **uma portaria única com crachá** por onde qualquer assistente externo (`Claude Code`, `Antigravity`, `Hermes Agent`, `Cursor`, `Gemini CLI` e `DeepSeek dsh`) entra, consulta seu acervo e opera cortes, transições, PiP, títulos, camada de ajuste e áudio ao vivo na tela — com o Talho aberto diante de você e zero conflito no Qdrant.
- ⚙️ **Debaixo do Capô:**
  ```text
  UI / Chat Interno (17) / REST / 6 Agentes MCP Externos (lite=10, full=29)
                         │
                         ▼
               [src/tools/ — Registro Único Pydantic]
                         │
            ┌────────────┼─────────────────────────┐
            ▼            ▼                         ▼
     FastAPI /mcp   stdio_bridge.py        UIBridgeBroker (SSE /api/mcp/ui-events)
     Streamable HTTP ◄── stdlib + Bearer ──► src/ui/js/webmcp.js (5 WebMCP + 6 nle_live_*)
            │                                      │
            ▼                                      ▼
     1 única instância do Qdrant (ZERO lock!)   Aba única em foco (/ui-focus) + HUD + POST /ui-ack
  ```
  - Eliminou imports privados em `chat_agent.py`, criou `src/mcp/` (`server.py`, `safety.py`, `ui_bridge.py`, `stdio_bridge.py` + `6` templates em `src/mcp/configs/`), `src/api/routes/mcp.py` e `src/ui/js/webmcp.js` (`3A-web`, em paridade estrita com `src/tools/webmcp_schemas.py`).
  - **📓 O que mudou pelo caminho:** Além do plano original (`5` harnesses + WebMCP passivo), a entrega incluiu template para o **DeepSeek Harness (`dsh`)** e a **ponte SSE/ACK ao vivo** (`nle_live_*`), endereçando os achados da revisão cruzada (`c928eea`, `615a5a3`: execução bloqueada no perfil `lite`, roteamento estrito para a aba única em foco, paginação sem salto e truncamento `capiau/*`).
  - **➡️ Próximo passo no Estágio 3:** **`3B`** (Timeline "Clone" da IA + correções `D1–D6` + `3B-idx` + revisão visual `Frente H`), disparado no **Trem 3** após mergear o Trem 1 (`80b0eda`, `2A-evid`, `2C`, `4A`), executar o Gate `H3` na `main` e entregar `2D` (Abas) no **Trem 2**.

### 3B — Edição da IA em Timeline "Clone", Fixes `D1–D6`, Bypass & Revisão Visual (`⏳ Planejado`)
- 🎬 **Na Sala de Corte:** **Metáfora:** Quando você pede para o assistente tentar uma montagem nova, ele **nunca** mexe na sua mesa principal: ele copia sua sequência para uma mesa ao lado ("Clone / Sequência Fantasma"), faz os cortes lá, mostra uma aba **Changes** com tudo o que mexeu e permite aceitar, comparar A/B ou desfazer o turno inteiro em um clique. Além disso, a IA passa a enxergar o que está exatamente debaixo da sua agulha e "olhar" uma foto real dos títulos antes de te entregar (**Frente H**).
- ⚙️ **Debaixo do Capô:**
  - Fecha **6 bugs antigos (`D1–D6`)** + **1 falha de segurança editorial**: `SET_AV_OFFSET` e `ADD_EFFECT` em `chat_agent.py:2275` hoje não estão na lista que exige `is_preview = True` (ou seja, se chamados sozinhos, alteram a timeline sem pedir confirmação!).
  - Corrige: `D1` (hit-test em todas as pistas, não só `"ai"`), `D2` (`in` vs `in_s` `NaN` e `suggestions_output`), `D3` (chamar `populateRoughCutMarkers`), `D4` (padrão `"V2"`), `D5` (aviso visível se offline) e `D6` (preservar campos de fotos/textos/mattes).
  - Expõe `get_editor_state`, `preview_compare`, Undo atômico por turno via `TIMELINE_HISTORY` (`1A`) e **Frente H (`E1–E4`)** usando `src/navegador/` (`1C`).
  - 🔎 **Gancho no Índice de Sequência (Onda III / `3B-idx`):** unifica a aba *Changes* como modo **Diff da IA** dentro do Índice, expõe a tool MCP `get_sequence_index_alerts` (`3A`), acusa **`PALAVRA CORTADA`** (*Mid-Word Cut* via `transcript`), **`ORIGINAL OFF`** no HD (preflight) e exporta **Roteiro Pós-Montagem (As-Broadcast)**.

### 3C — Contratos entre Personas, Style Skills & Testes de Contrato MCP (`⏳ Planejado`)
- 🎬 **Na Sala de Corte:** **Metáfora:** Definir o manual de passagem de bastão dentro da equipe de IA (a *Diretora* passa um roteiro estruturado para a *Montadora*, que passa marcas limpas para o *Designer de Som*), sem mensagens de recusa sem sentido.
- ⚙️ **Debaixo do Capô:** Contratos estruturados entre `TIMELINE_PERSONAS` (padrão **MASS**), remoção de `_recusa_auphonic` hardcoded quando não aplicável, *Style Skills* (`FireRed`) e suíte de contrato **MCP Inspector / `@vexyo/core`** estendendo `tests/test_f1_chat_agent.py`.

### 3D — Limpeza de Fala como Ferramenta da Sequência Fantasma (`⏳ Fase 0: pesquisa + perguntas`)
- 🎬 **Na Sala de Corte:** **Metáfora:** Um assistente que marca com lápis na transcrição cada "é…", "né", palavra repetida e pausa longa — e deixa a tesoura na sua mão. As propostas aparecem na mesa clone (`3B`) e você aceita ou recusa uma a uma.
- ⚙️ **Debaixo do Capô:** Ferramenta em `src/tools/` lendo os tempos por palavra de `transcript`/`dialogue_word` e reaproveitando a detecção de silêncio da `Frente F`. **Respeita a regra da casa:** hoje nenhuma cadeia de áudio corta silêncio ou hesitação sozinha (`silence_cutter`/`filler_cutter` travados em `audio_cloud.py`), porque cortar o arquivo de áudio tira a fala do sincronismo e apaga respiros com sentido. O `3D` não é passo de áudio: só propõe cortes de edição.
- ⚠️ **Fase 0 obrigatória:** pesquisar Descript, Text-Based Editing do Premiere, Auto-Editor e as hesitações do português, e perguntar limiares, respiro mínimo e se vale para o entrevistador — ver [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](../docs/planos/PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) §6.

---

## 7. Estágio 4 — Cor Técnica, Legendas, Transcrição Parakeet, Prova Final & Entrega

### 4A — Cor Técnica Unificada (`Frente G G0–G2c` + `OCIO §0.3/§1.2`, ✅ Concluído em `56115a8`)
- 🎬 **Na Sala de Corte:** Garantir que arquivos gravados em HDR no celular ou câmeras profissionais não saiam "lavados" ou estourados no proxy e no master (`mobius`), e impedir que fotos `.CR2` (1.092 no acervo) tenham o brilho esticado automaticamente à força.
- ⚙️ **Debaixo do Capô:** Medição no Edge (`G0`), tags `bt709` e conversão `in_color_matrix=bt709`/`gbrp` (`G1a`/`G1b`), detector `capacidades.py` (`G2a`), função única `src/color/transformacao.py::filtro_entrada` assando HDR→SDR direto no proxy 720p (descartando a ideia antiga de criar um segundo proxy), flag `color.raw_auto_bright` (`no_auto_bright` em `image_processing.py`) e revisão `T4` (`fd93a24`).
- 🔎 **Gancho no Índice (Onda IV / `4A-idx`):** selos **`LOG SEM COR` / `HDR→SDR` / `HDR→SDR · PROXY ANTIGO` / `HDR SEM CONVERSÃO`** com ações diretas na linha.

### 4B — Legendas Profissionais (`Frente C E0–E9`, `✅ Concluído na main: merge 9785ae5 · T4 lotes 1–4 OK: cbf3e56, c69bf58, e57c55f, 8d71629`)
- 🎬 **Na Sala de Corte:** Legendas que respeitam padrão profissional (máximo 42 caracteres × 2 linhas e 17 caracteres por segundo), sem frases inventadas no silêncio, exportação confiável em **8 formatos** direto do servidor (`.srt`/`.vtt`/`.ass`/`.srv3`/DCP/CC-LSE/`_REVISAO.md`) e efeito karaokê palavra por palavra idêntico ao player.
- ⚙️ **Debaixo do Capô:** Assistente **Gerar legendas (`Alt+Shift+C`)** com prévia ao vivo; modos clássico e karaokê via `src/navegador/` (`D1`); `refino_tempos.py` (respeita `speaker_id`/`tocados`), `FILTRO_AUDIO_NO_RELOGIO_DO_ARQUIVO`, `alucinacao.py`, rota `POST /api/legendas/fonte` com `require_local_auth` e decodificação única PCM (`scipy.signal.butter/sosfilt`); `subtitles_export.py` + `GET /api/timeline/{id}/export/{fmt}` (substituindo o blob JS morto de `panels.js`); **24 configurações `legendas.*`**; **3 ferramentas MCP** (`get/update/export_sequence_subtitles`, `lite=11`/`full=32`); e cenários **`21–23`** em `tests/render_regressao/`.
- 🔎 **Gancho no Índice (Onda IV / `4B-idx`):** chips `Legendas` / `Leg. c/ aviso`, selos `>17 CPS`, `>42×2`, `PISCA CORTE`, `ÓRFÃ` e selos clicáveis `ESCUTAR`/`CONFIRMAR`/`REVISADO` (1 `Ctrl+Z`).
- ✅ **Revisão `T4` concluída (21/12/2026) & merge (`9785ae5`):** além da revisão do Claude Code (18/12) e do teste manual nas timelines 69 e 70 (20/12), a revisão cruzada T4 no Antigravity fechou todos os 4 lotes com inspeção visual de prints e receipts: **Lote 1 (`cbf3e56`)**, **Lote 2 (`c69bf58`)**, **Lote 3 (`e57c55f`)** e **Lote 4 (`8d71629`)**. O **Trem 2** está encerrado e `4G.3` está destravado.

### 4G — Vocabulário do Projeto: nomes certos na transcrição e nas legendas (`✅ Na main: 6abad4a, e129a53, b6a10e5, 06c2873 · rev. T4 pendente`)
- 🎬 **Na Sala de Corte:** Evita erros repetidos de nomes próprios (como *Karin* certa 1× e errada 85× no projeto 2) usando uma única lista oficial (`vocabulario_do_projeto()`: créditos com prioridade > roteiro > cadastro confirmado), com aviso de `NOME_SUSPEITO` nas legendas/Índice, revisão com botão de desfazer (`1→1` e `N→1`) e regras de estilo padronizadas.
- ⚙️ **Debaixo do Capô:** Camadas `4G.1`–`4G.5` sobre `vocabulario_do_projeto()` + Gate `H3` (`SCHEMA_VERSION = 4`: `production_doc.doc_type='credits'`, `entity.realm='referencia'`, colunas `regra`/`nivel` em `transcript_correcao`). Plano detalhado em [`PLANO_4G_VOCABULARIO_DO_PROJETO.md`](../docs/planos/PLANO_4G_VOCABULARIO_DO_PROJETO.md).
- ✅ **Na `main` (`6abad4a`, `e129a53`, `b6a10e5` em 22/12 e entrega final `06c2873` em 30/12/2026):**
  - `vocabulario_do_projeto`, revisão e desfazer correções (`1→1` e `N→1`), 7 rotas `/api/vocabulario/*`;
  - `4G.5`: regras de estilo em fonte única JSON (`src/legendas/regras_estilo.json` + JS + Python + exportadores);
  - `4G.4`: Whisper `initial_prompt` + Parakeet *hotwords* opt-in (`asr.parakeet_hotwords = False`), somados à AssemblyAI e ao Deepgram (`6abad4a`);
  - `4G.3`: aviso `NOME_SUSPEITO` nas legendas/Índice + `vocabularioUI.js` + `realm='referencia'` em Entidades;
  - Tools MCP `revisar_nomes` / `aplicar_correcao_nome` (`lite=12`, `full=34`);
  - Créditos conferidos contra o cadastro antes de transcrever (`e129a53`) e Ficha Técnica ligada ao cadastro (`b6a10e5`).
- ⚠️ **Status de revisão:** funcional na `main` (`06c2873`) com evidências verificadas em `evidencias/2026-12-30_4g-4f-5j/` (`207/207` pytest, `15/16` Node — única falha pré-existente em `player.js:837`, prints reais e timeline ID `73`), **mas falta a revisão cruzada `T4` no Claude Code**.

### 4H — Cirurgia de Diálogo, Room Tone & Micro-Edição de Fala (`⏳ Decisões UX ✅ · bancada 4H.0`)
- 🎬 **Na Sala de Corte:** Quando falta *room tone* no set ou um corte comeu o rabicho de uma palavra (`-s`, `-r`, `-t`) ou deixou a frase com cara de "vírgula", o Talho resolve em escada: primeiro **preenche os buracos** com o silêncio real da própria cena (sem "efeito helicóptero" nem somar `+3 dB` sobre a fala), fecha a cadência em português (**"ponto final"**) e busca o rabicho verdadeiro na mesma entrevista (sob demanda no **clipe, `IN–OUT` ou timeline inteira**, com bastante atalho no botão direito). Nos computadores mais fortes com GPU entram Guia Vocal (STS), *inpainting* por texto e o futuro **Modo Foley** sincronizado ao vídeo — sem bloquear quem edita.
- ⚙️ **Debaixo do Capô:** **Trilha A CPU-first (`4H.1 → 4H.2 → 4H.3`)** reaproveitando `DPDFNet` (residual coerente em fase), `alinhamento.py` (CTC PT-BR), `audio_render` e `grafo_audio.py`/`fade.py`: `silero-vad` + PSD mediana/SCM estéreo (`Static`) e Granular Markov/WSOLA (`Complex`); snap fonético `1–3 ms`, TD-PSOLA (`praat-parselmouth`) + `silabificador` (`H+L* L%`) e *Phoneme Harvester*; Match EQ LTAS/ERB fase mínima + reverb paramétrico + QA ONNX (`speechonnxmetrics`). **Trilha B Estação GPU (`4H.4–4H.5`)** em duas vias (`ChatterboxVC` MIT / `Qwen3-TTS` Apache-2.0 e `Seed-VC` GPL / `VoiceCraft-X` & `F5-TTS PT-BR` NC — isolar não proíbe usar onde permitido). Planos em [`PLANO_4H_CIRURGIA_DIALOGO_ROOM_TONE.md`](../docs/planos/PLANO_4H_CIRURGIA_DIALOGO_ROOM_TONE.md) e série didática em [`PLANO_SERIE_VIDEOS_AUDIO_TALHO.md`](../docs/planos/PLANO_SERIE_VIDEOS_AUDIO_TALHO.md).

### 4I — Relatório de Proveniência, Uso de IA & Memória de Trabalho (`⏳ Fase 0: pesquisa + perguntas`)
- 🎬 **Na Sala de Corte:** O Talho **não bloqueia** o editor, diretor ou produtor sobre usar ou não ferramentas de IA. Em vez disso, ao final do projeto sai um relatório completo mostrando tudo que foi usado no programa — servindo tanto para o **jurídico/festivais** quanto como **memória técnica de trabalho**.
- ⚙️ **Debaixo do Capô:** Agrega proveniência e licenças (`permissiva` × `GPL` × `CC-BY-NC`) de `audio_render` (`4H`), `transcript_correcao` (`4G`), sugestões/clones da IA (`3B`), *Video Receipts* (`4D`), campos de direitos (`5F`) e renders GPU (`7C`), exportável em `PDF`/`Markdown`/`JSON`/`CSV` dentro da **Central de Exportação (`4E`)**.

### 4J — Limpeza Automática com Quarentena (`⏳ Fase 0: medição + perguntas`) *(novo em 22/12/2026)*
- 🎬 **Na Sala de Corte:** **Metáfora:** a lixeira da ilha com etiqueta de data. Cópias de exportação, temporários, proxies inativos e caches saem das listas e esperam numa quarentena; só são apagados quando o prazo vence, e até lá dá para restaurar. O padrão é desligado.
- ⚙️ **Debaixo do Capô:** chave liga/desliga e prazo por tipo em `settings_registry.py`. Mídia original nunca entra, e um proxy só é candidato se o original estiver acessível naquele momento, porque os brutos vivem em HD externo. Guardar a quarentena no banco exige Gate `H3`.

### 4C — Parakeet Local + Alinhamento Forçado (`Frente E` + Opção A PT-BR, `✅ Concluído · merge ea752a2 · rev. T4 lote sem conflito 8f76089 · M5/M9 6df44f0`)
- 🎬 **Na Sala de Corte:** Transcrição local super-rápida em português com **Parakeet TDT 0.6B v3** (670 MB, ~13–15× tempo real em entrevistas limpas) e sincronia preservada quando você edita o texto de uma fala (`LCS` + energia acústica `±80 ms`, reduzindo o erro médio de `296 ms` para `11,6 ms`).
- ⚙️ **Debaixo do Capô:** Subprocesso isolado `sherpa_worker.py` (`feature_dim=128`, `normalize_samples=False`, janelas de `25 s ±4 s` + remendo de lacunas, **gate M1–M14** em `docs/MEDICAO_PARAKEET.md`), catálogo com revisão fixada/SHA-256/`CC-BY-4.0` + `wav2vec2_ctc_ptbr` opcional sob demanda; `transcript` permanece fonte única e `dialogue_utterance` é sincronizada com `is_overlapping` (sem duplicar `dialogue_word`).
- 🔎 **Gancho no Índice (Onda IV / `4C-idx`):** badge âmbar **`FALA SOBREPOSTA`** (`dialogue_utterance.is_overlapping = 1`) entregue em `sequenceIndex.js`; `PALAVRA CORTADA` fica para `3B-idx`.
- 🧪 **Revisão `T4` & Medição `M5`/`M9` (`8f76089`, `6df44f0`):** lote sem conflito aplicado (parser de tokens com `duration=0`, partição em `emendar_trecho`, validação de arquivos/API privada em `sherpa_worker.py`, `returncode`/`pico_ram_mb`, revisão estrita e pesos em `modelos_locais.py`, quebra de `dialogue_utterance` por `is_overlapping` + sweep-line e `edit_dialogue_segment` preservando outros falantes, Viterbi vetorizado/repetições/anti-OOM e cache CTC); pendência `H4` de `narrative.py` **resolvida em `0808d66`** (já na `main`): editar fala agora exige o token local, o realinhamento desfaz tudo (`rollback`) e explica o erro quando o alinhador falha, e cai para o modo `energia` quando faltam `torch`/`transformers` ou o trecho passa de `120 s` para o CTC (13 testes em `tests/test_revisao_4c_t4_narrative.py`); as pendências `H5` e de tela foram resolvidas em `6a58194` e `2eeb532` (merge `c2a861e`). Medição oficial em bastidor `24 kbps` (`#23/#31/#25/#517`): M5 Parakeet `62,0%` (`D=35,4%`) vs Whisper `49,4%`, M9 **`17/30`** limpas (acima do Whisper `14/30`). Em 3 entrevistas limpas (`#8/#16/#18`, `128 kbps`): Parakeet vs AssemblyAI **`6,6% / 11,8% / 15,2%`** (`≤ 80 ms` caiu de `40–44%` para `10–17%`). Bancada HTML interativa offline em `scripts/gerar_teste_humano_4c.py`.
- 🎯 **Realinhar e corrigir sem quebrar a vizinha (31/12/2026, merges `c2a861e` e `909d568`):** **Metáfora:** o assistente que cola a legenda no som agora ouve a fita de verdade, e quando você acrescenta uma palavra ele aperta as da mesma pessoa em vez de empurrar a fala da outra. O botão **Realinhar** serve para uma fala ou para o vídeo inteiro, até com o HD dos originais desligado. **Dividir** muda só a fala dividida. No modo neural, a diferença mediana em 6 vídeos caiu de `0,16–0,75 s` para `0,03–0,23 s` (contra a transcrição atual, não contra marcação humana).
- 🖐️ **Fora do plano — falas em uma linha e arraste (31/12/2026, merge `e75f7e7`):** **Metáfora:** a pilha de fichas virou uma folha de decupagem, e cada linha pode ser puxada direto para a moviola. O lugar em que você solta decide: na emenda empurra, no meio sobrescreve, na parte de cima vai por cima e na pista de áudio entra só o som. A prévia e a soltura usam a mesma regra (`decidirEntrada`, em `arrasteTimeline.js`). Falta testar entre janelas destacadas e com vídeo real.
- 🔧 **Correção fora do plano (23/12/2026, `b836230`) — lotes que não repetem trabalho:** **Metáfora:** o laboratório revelava de novo um rolo que já estava pronto, porque a etiqueta da lata só dizia a última etapa. O botão **Tudo** agora pula todo vídeo com fala gravada, e o B-roll que só tinha sido transcrito entra em **Analisar Pendentes**. A tela inicial passou a dizer o que fica no computador e o que vai para a nuvem.
- ⚡ **Adiantado fora do plano (23/12/2026, `f9bb9f5`) — por que não há transcrição:** **Metáfora:** o boletim de câmera agora separa "cena muda" de "rolo com defeito". Cada tentativa fica guardada como com fala, sem fala, sem áudio ou falhou (`video.fala_resultado`), com motivo e data. Quem não tem fala sai da fila, e quem falhou continua nela. O painel vazio mostra o motivo e oferece **Transcrever mesmo assim** ou **Tentar de novo**. A checagem dos mudos sem custo (`--so-detectar`) ainda é só pelo terminal.

### 4D — Verificação Pós-Render (`proofcut`) & Smart Cut (`⏳ Planejado`)
- 🎬 **Na Sala de Corte:** Um inspetor automático que assiste ao MP4 acabado antes de dizer "Pronto!": confere se tem exatamente o número certo de quadros, a duração exata, o volume LUFS combinado e (opcionalmente) se as falas estão audíveis — além de um modo turbo (*Smart Cut*) que só recodifica as beiradas do corte quando não há efeitos nem cor.
- ⚙️ **Debaixo do Capô:** Pós-validador `proofcut` acoplado ao fluxo de Video Receipts (`1C`), e módulo `smart_cut` restrito estritamente a trechos sem efeitos/velocidade/cor (re-encode apenas nos limites do GOP).

### 4E — Central de Exportação: Aba Própria + Fila sem Travar a Edição (`⏳ Fase 0: pesquisa + perguntas`)
- 🎬 **Na Sala de Corte:** **Metáfora:** Trocar o balcão improvisado de cada laboratório por uma expedição única. Você clica com o botão direito no intervalo IN/OUT, escolhe **"Adicionar à fila de exportação"** e continua montando; vídeo, `.otio`/`.xml`/`.edl`, legendas, projeto e catálogo saem todos pela mesma aba **Exportar**, sem janela cobrindo a timeline.
- ⚙️ **Debaixo do Capô:** Hoje cada formato abre um modal diferente (`exportVideo.js` e o modal de timeline), o servidor **recusa com `409` um segundo render da mesma timeline** (`narrative.py`) e o gerenciador de tarefas (`src/core/tasks.py`) não guarda fila ao reiniciar. O `4E` cria a fila de trabalhos em segundo plano (reordenar, pausar, retomar), recebe a rota de legendas do `4B` e o `proofcut` do `4D` como etapa final, e acrescenta o item no menu da régua (`timelineInteraction.js`).
- ⚠️ **Fase 0 obrigatória:** pesquisar Media Encoder, Render Queue do Resolve, Compressor e HandBrake, e fazer as **11 perguntas** (aba no dock ou espaço inteiro, jobs simultâneos, congelar a sequência ao entrar na fila, presets próprios, notificação, visual) — ver [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](../docs/planos/PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) §2.

### 4F — Roteiro de Papel entre Entrevistas (*Paper Edit*) (`🟡 Mini-item na main: 06c2873 · rev. T4 pendente · Roteiro completo em Fase 0`)
- 🎬 **Na Sala de Corte:** **Metáfora:** A mesa de papel do documentarista — recortar falas de **várias** entrevistas, colar na ordem da história e só então levar tudo para a ilha. Você busca falas em todas as transcrições do projeto, arrasta para um documento, reordena e manda de uma vez para uma sequência nova.
- ✅ **Mini-item na `main` (`06c2873`, 30/12/2026) — Inserir fala na agulha ou no fim:** 3 modos no HUD de seleção, botão da bolha e menu de contexto (**`Na agulha / Ripple`** com Sync Lock, **`Sobrescrever / Overwrite`** e **`No fim`**), lembrando a última escolha. Funcional na `main` com evidências em `evidencias/2026-12-30_4g-4f-5j/` (`207/207` pytest, `15/16` Node — única falha pré-existente em `player.js:837`, prints reais e timeline ID `73`), **mas falta a revisão cruzada `T4` no Claude Code**.
- ⚙️ **Debaixo do Capô:** Para **uma** entrevista a inserção já existia (`panels.js`, `TIMELINE_STATE.insertSpeechCut`). O `4F` completo espera o `4C` decidir onde a transcrição mora (`transcript` × `dialogue_*`) e usa as abas do `2D`. Guardar o roteiro como tipo de sequência exigiria Gate `H3` (`timeline.kind` só aceita `'sequence'` e `'ai_clone'`). É o caminho de ida do preset **Roteiro Pós-Montagem** do Índice (`3B-idx`), que faz a volta.
- ⚠️ **Fase 0 obrigatória (Roteiro completo):** pesquisar Forscene/Blackbird, ScriptSync, Text-Based Editing do Premiere, Descript, Reduct e Trint — ver [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](../docs/planos/PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) §4.

---

## 8. Estágio 5 — Busca Híbrida, OCR Local, Conhecimento do Acervo, Visualizações & Catálogo

### 5A — Saneamento de Busca, Prompts & Busca por Objetos (`⏳ Planejado`)
- 🎬 **Na Sala de Corte:** Corrigir buscas que cortavam após 100 resultados ou só achavam nomes exatos de pessoa se você digitasse a frase inteira igual; cortar automaticamente barras pretas antes da IA analisar o quadro (*VideoSeek*) para o enquadramento não enganar a busca visual; e ativar botões/chips de filtro rápido e busca por objetos sem depender de API paga.
- ⚙️ **Debaixo do Capô:** Paginação em `semantic.py:513` (hoje trava em `limit=100`), inclusão de `video.title` no payload Qdrant, reconstrução de `capiau_images`, pré-recorte **VideoSeek**, troca do `LIKE '%query inteira%'` em `rag.py` por tokens/entidades, integração de `intent_router.py` + `E2.D3-UI`, e resolução dos 2 prompts mortos (`photo_vision`, `triage_batch_title`) no `PROMPT_REGISTRY`.
- 🔎 **Gancho no Índice (Onda V / `5A-idx`):** ativa a **Busca Semântica *dentro* da Sequência** e alertas de **Repetição Semântica** entre falas distantes.
- ⚡ **Adiantado fora do plano (21/12/2026, `9a826eb`):** **Metáfora:** para guardar uma única ficha na gaveta certa, o assistente tirava todas as fichas do arquivo, uma gaveta por vez, e só então procurava a sua. Era isso que o encaixe de cada mídia nos temas fazia: no Making of Monstro, cada vídeo ou foto analisado gastava **~7 min** só nessa etapa (o banco de vetores, o Qdrant, era consultado uma vez para cada um dos 524 vídeos de bastidor). Agora a coleta busca só a mídia analisada (`_collect_project_items` com `video_id`/`photo_id`) e leva de **0,01 a 2 s**, com resultado idêntico ao antigo. Achado medindo a reanálise com `py-spy`; o limite de 100 quadros de `semantic.py:513` continua aberto aqui no `5A`.
- ⚡ **Adiantado fora do plano (22/12/2026, `60da390`, `25f8d52`, `6abad4a`) — busca:** **Metáfora:** o bibliotecário lia só a primeira página de cada depoimento. O modelo de busca lê 128 *tokens* por vez, e nas entrevistas do Making of Monstro **54,7%** do texto ficava de fora; agora as falas longas são fatiadas, e em 200 perguntas o trecho certo entre os 10 primeiros subiu de **42% para 56%**. Também entraram a busca por **palavras exatas** (frase entre aspas, com o total de trechos) e a **busca por pessoa** (rosto, fala e citação). Trecho de roteiro agora aparece como documento (`7e3d9da`).
- ⚡ **Adiantado fora do plano (22/12/2026, `a88ad7f`, `b22f9f3`) — temas:** cada origem tem o seu limite de grupos (**40** de imagem, **20** de entrevista, **10** de conversa em B-roll), e um acervo com muita foto não deixa mais as entrevistas sem tema. Se a IA falhar ao dar os nomes, o recálculo para e os temas atuais ficam como estavam.
- ⚡ **Adiantado fora do plano (21/12/2026, `f4b3fd7`) — movimento de câmera:** **Metáfora:** o assistente que anota na claquete escrevia "andando" para quase tudo que não estava no tripé. Depois de o diretor marcar 70 trechos à mão, ele passou a separar **estável** (tripé ou mão firme), **na mão**, **provável deslocamento** e **provável REC sem querer** (movimento caótico) e acertou **79%** em trechos que nunca tinha visto, contra 24% antes. Direção do pan e zoom ficaram para uma máquina mais forte, que poderá medir muito mais quadros por trecho (`segment.motion_max_pairs`, padrão 10, até 60).

### 5B — OCR Local (`PP-OCRv6`) + `visual_memory` Cacheado (`⏳ Planejado`)
- 🎬 **Na Sala de Corte:** **Metáfora:** Um assistente que lê cada claquete, placa de rua ou letreiro que aparece na câmera e já anota sozinho a qual cena do roteiro aquele take pertence.
- ⚙️ **Debaixo do Capô:** `rapidocr_onnxruntime` (CPU, Apache-2.0) com detector `tiny` + reconhecedor `small` + `dHash` + varredura intensiva de claquete (2–3 fps nos 5s iniciais/finais). Grava **primeiro no SQLite** (`video_keyframe`/`video_ocr`) e só depois no Qdrant; gera `visual_memory.json`/`visual_memory.md` cacheado por hash para o MCP ler instantaneamente.

### 5C — Capitularização Multimodal & Cobertura de Roteiro (`⏳ Planejado`)
- 🎬 **Na Sala de Corte:** Dividir automaticamente entrevistas longas em "capítulos" por assunto e cruzar o roteiro com o acervo para responder: *"Quais cenas já têm material gravado e quais ainda estão descobertas?"*
- ⚙️ **Debaixo do Capô:** Nova tabela `media_chapter` (silêncio + falante + queda semântica MiniLM + salto visual CLIP + TF-IDF + título curto), persistência em marcadores/OTIO/`PySceneDetect save-chapters`, e criação da tabela **`scene_media`** com chaves estáveis em `replace_scenes_for_doc` para não perder vínculos ao reprocessar o roteiro.
- 🔎 **Gancho no Índice (Onda V / `5C-idx`):** adiciona coluna **Cena / Capítulo**, card *"Cenas sem cobertura"* e diagnóstico de **Ritmo Visual / *Jump Cuts*** (`shot_scale` + `motion_label`).

### 5D — 5 Visualizações Operacionais & Knowledge Graph (`⏳ Planejado`)
- 🎬 **Na Sala de Corte:** Cinco painéis visuais para enxergar o filme de helicóptero: **Swimlane** (linha do tempo de tudo), **Treemap** (proporção por categoria e confiança), **Mapa 2D CLIP** (agrupando planos visualmente parecidos), **Matriz Cena × Material** e **Storyline** (arco narrativo dos personagens).
- ⚙️ **Debaixo do Capô:** Sub-onda 1 (Swimlane, Treemap, PCA+t-SNE sobre `/api/media/similar-batch` já existente em `media.py:503`); Sub-onda 2 (Matriz e Storyline após `scene_media` do `5C`). Inclui migração da tabela `relation` (`schema.py:363-373`) removendo `CHECK` restritivo para destravar o *Evidence/Knowledge Graph*.

### 5E — ArcFace Real & Separação de Falantes (`⏳ Quando priorizar`)
- 🎬 **Na Sala de Corte:** Trocar o "quebra-galho" antigo de reconhecimento facial por um identificador facial de cinema (SCRFD + ArcFace 512-d) que realmente reconhece a mesma pessoa em ângulos e luzes diferentes e testar separação de falantes (`VoxLock`) em entrevistas com gente falando por cima.
- ⚙️ **Debaixo do Capô:** Substituir de verdade `pipeline.py`/`face_engine.py`/`local_backend.py` (que ainda caem em YuNet+SFace 128-d e fallback silencioso Sobel+histograma 512-d!) por **SCRFD + ArcFace 512-d** real e corrigir a documentação enganosa anterior. *(Em 11/12/2026 o teste do EmbeddingGemma 2 saiu daqui e virou o `5I`.)*
- 🧭 **Diretriz de 18/12/2026:** modernizar **somando**, não tirando. O ArcFace entra como motor a mais, com seletor e modo Comparar; o YuNet + SFace fica para máquinas fracas. Cada motor guarda seus próprios vetores e grupos. O mínimo de rostos por grupo passou a ser 3, a testar depois por tamanho de acervo.
- 🔎 **Gancho no Índice (Onda V / `5E-idx`):** libera sub-visão **Pessoas no Corte & Tempo de Tela**, badge **`ROSTO SEM NOME`** e preset **`Planilha de Elenco e Direitos de Imagem (.csv)`**.

### 5F — Campos de Catálogo Personalizados, estilo CatDV (`⏳ Fase 0: pesquisa + perguntas`)
- 🎬 **Na Sala de Corte:** **Metáfora:** A ficha de catalogação que o arquivista desenha do jeito do acervo dele. Você cria campos como **"Autorização de imagem assinada?"** (sim/não), **"Local"** (lista), **"Direitos"** (próprio / arquivo de terceiro / licenciado até uma data) e **"Usar no corte?"** (estrelas), preenche em lote e filtra a busca por eles — para o clipe inteiro ou só para um trecho.
- ⚙️ **Debaixo do Capô:** Hoje `video` e `photo` só têm campos fixos (título, descrição, resumo, tags, categoria). O `5F` cria tabelas de definição e de valores num **Gate `H3` na `main`** (`SCHEMA_VERSION = 3`), de preferência o mesmo que criar as tabelas do OCR (`5B`) e dos capítulos (`5C`); `sync.py` passa a levá-las; filtros em `searchParser.js` e tools MCP de leitura/escrita. Os campos de direitos alimentam o *Clearance* do `5E-idx`.
- ⚠️ **Fase 0 obrigatória:** pesquisar CatDV, iconik, Frame.io e metadados XMP do Premiere/Resolve, e perguntar se os campos valem por projeto ou como modelos, quais tipos, por clipe ou por trecho e se a IA pode sugerir valores — ver [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](../docs/planos/PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) §3.

### 5G — Catálogo Exportável CSV + PBCore (`⏳ Fase 0: pesquisa + perguntas`)
- 🎬 **Na Sala de Corte:** **Metáfora:** Imprimir a ficha do acervo num formulário oficial que qualquer cinemateca ou arquivo sabe ler, sem precisar do Talho instalado. Entregar o acervo decupado a um cliente, ao CriaLab/UEG ou a uma instituição em planilha ou em PBCore, direto da aba Exportar (`4E`).
- ⚙️ **Debaixo do Capô:** PBCore é o padrão de catalogação audiovisual criado pela TV pública dos EUA, em camadas: projeto → *Collection*; título, descrição, assuntos e direitos → *Asset*; dados técnicos do arquivo → *Instantiation*; temas e trechos → *Part*. É **formato de troca, não de armazenamento**: um mapeador de saída em `src/export/`, validado contra o XSD oficial, **sem tabelas `pbcore_*` no banco**. Mesmo mapeamento serve ao CSV.
- ⚠️ **Fase 0 obrigatória:** conferir o XSD oficial e o que instituições brasileiras pedem (se ninguém pedir PBCore, o CSV vem primeiro), e perguntar para quem é a primeira entrega real — ver [`PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md`](../docs/planos/PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md) §5.

### 5H — Planos-sequência por Trechos (`⏳ Fase 0: pesquisa + perguntas`) *(novo em 11/12/2026)*
- 🎬 **Na Sala de Corte:** **Metáfora:** em vez de uma etiqueta na lata inteira, uma anotação para cada mudança dentro do mesmo plano. Um take de dez minutos passa a ter trechos com escala, movimento e descrição próprios.
- ⚙️ **Debaixo do Capô:** o teste de outubro deixou um gabarito de **133 trechos** marcados pelo autor. O modelo de visão acertou 98% das escalas e 72% dos movimentos; o zoom foi o ponto cego (3 de 26). A Fase 0 será refeita do zero numa máquina com RTX A4000.

### 5I — Bancada e Motores de Embedding (`⏳ Fase 0: bancada`) *(novo em 11/12/2026)*
- 🎬 **Na Sala de Corte:** **Metáfora:** Uma prova cega entre bibliotecários: todos recebem as mesmas perguntas sobre o acervo e só fica quem achar o trecho certo mais vezes. Na prática, buscar uma fala, um plano ou até um **som** ("aplausos", "chuva") com uma frase só, comparando o motor de busca atual com os novos lado a lado e votando no melhor resultado (modo **Comparar A/B**). O motor atual continua sendo o padrão até os testes provarem o contrário.
- ⚙️ **Debaixo do Capô:** Fase 0 é uma bancada só-leitura (`scripts/embeddings_comparar.py`) que mede Recall@5/10, MRR@10, latência, vazão, RAM e VRAM, na CPU e na **A4000 (16 GB)**, com 64 GB de RAM. Candidatos: **EmbeddingGemma 2** (PyTorch e `onnx-community/embeddinggemma-2-ONNX` int8/q4, que substitui o `jinqiu193/trace`, não encontrado), **WeMM-Embedding-Omni-0.9B** (lê o vídeo junto com a trilha de som), **Jina v5 Omni Small** (só teste: licença não comercial), **Qwen3-VL-Embedding-2B** (sem áudio) e **Granite 97M R2** (só texto, mesma dimensão do MiniLM) contra o MiniLM + CLIP de hoje; o ranking **MTEB-BR** (português do Brasil) ajuda a pré-selecionar. Só depois de aprovado um motor vêm as coleções `__<motor>` ao lado das atuais, o seletor e o modo Comparar — a Fase 1 entra depois do `5A`, que mexe na mesma pasta `src/search/`.
- ⚠️ **Decisões:** máquina respondida (64 GB + A4000); motor global × por projeto e indexação durante a análise × noturna ficaram para depois — ver [`PLANO_EMBEDDINGGEMMA2.md`](../docs/planos/PLANO_EMBEDDINGGEMMA2.md).

### 5J — Leitor de Documentos: roteiro aberto no trecho achado (`✅ Na main: 06c2873 · rev. T4 pendente`)
- 🎬 **Na Sala de Corte:** **Metáfora:** o assistente que abre o caderno na página e põe o dedo na linha. Clicar no resultado de documento (ou em **Ver mais ocorrências** na busca) abre a nova aba acoplável **`Leitor`** (`docreader`), rolada até o trecho e destacada, com índice de cenas que se recolhe sozinho em painéis estreitos, busca interna (`Ctrl+F`) e botão para copiar trecho — conectada à **Busca**, **Docs** e **Chat**.
- ⚙️ **Debaixo do Capô:** entregue em `06c2873` (30/12/2026) com offsets exatos (`para_idx`, `part_idx`, `char_start`, `char_end`) gravados no índice Qdrant, rota `GET /api/docs/{doc_id}` devolvendo offsets de cenas e `scripts/reindexar_docs.py` (622 trechos reindexados no projeto 2, local e sem IA). O trecho escolhido servirá de fonte para as animações do `6E`.
- ⚠️ **Status de revisão:** funcional na `main` (`06c2873`) com evidências verificadas em `evidencias/2026-12-30_4g-4f-5j/` (`207/207` pytest, `15/16` Node — única falha pré-existente em `player.js:837`, prints reais e timeline ID `73`), **mas falta a revisão cruzada `T4` no Claude Code**.

### 5N — Tema decidido por fala e imagem (`🟡 Em andamento: itens 2–4 na main · 537ae90 · 1d61574`)
- 🎬 **Na Sala de Corte:** **Metáfora:** em vez de batizar um álbum olhando só as 6 primeiras figurinhas e misturar tudo que tiver o mesmo nome, o assistente espalha a amostra por todo o grupo, tem licença para responder **"sem assunto em comum"** e confere se o conteúdo combina antes de juntar.
- ⚙️ **Debaixo do Capô:** entregues em `537ae90` e `1d61574` (30–31/12/2026, sem mexer no schema): amostra espalhada (`NAMING_SAMPLE_SIZE = 8`), aceite explícito de `sem_tema` com rigor extra para falas curtas de set, centroide limpo em cascas puramente automáticas (`empty_shells`) + média ponderada exata (`run_theme_clustering_v2`, `merge_similar_themes`, `juntar_temas`), `centroid_merge_threshold` subido para `0.90` restrito à mesma modalidade (fim do efeito ralo), matching por modalidade (`visual`/`interview`/`set_speech`) e filtro de casca vazia em `merge_similar_themes` (`120 passed`).
- 🧪 **Resultado real (*Making of Monstro*, 31/12/2026, backup em `evidencias/2026-12-31_5n-recalculo-real/capiau.db.pre_5n.bak`, `$0.0403`):** `17 → 33` temas, `5.827 → 4.699` segmentos, `14/70` grupos em `sem_tema`, `ID 25` (*Maquiagem e Caracterização*) limpo com `383` imagens e `0` falas, e `64/64` falas antigas fora dele. **Pendentes:** item **1** (imagem do mesmo instante junto da fala) e item **5** (nomes de pessoas fora do embedding após o `5M.3`).

---

## 9. Estágio 6 — Qualidade de Decisão IA, Cor Criativa, WAAPI & Rodada Casa

### 6A — Grafo de Decisões Calibradas + `talho-bench` + Otimização (`⏳ Planejado`)
- 🎬 **Na Sala de Corte:** Antes de a IA sugerir quais trechos funcionam melhor numa cena, ela precisa fazer "simulado com gabarito" (`talho-bench`) e escolher os melhores títulos por torneio comparativo.
- ⚙️ **Debaixo do Capô:** Estender `system1_decisao` para granularidade por *beat*, validar portões no `talho-bench` antes de habilitar HMM/Viterbi (*RoughCut*) e rodar torneio offline **Bradley–Terry** + ajuste de prompts no `PROMPT_REGISTRY` usando feedback real de triagem.
- 🔬 **Fase 0 (18/12/2026):** antes de fixar a Laya e o Jev, pesquisar os motores de decisão no estilo do Jev lançados desde meados de 2026 (Google — incluindo `Gemini Helium` em `Minimal`/`Low` —, OpenAI, Microsoft, Fastino, Perplexity, Liquid e outros) e medir os finalistas contra o gabarito humano da triagem, na CPU e na A4000. Pesquisa inicial em `docs/Pesquisas/PESQUISA_INICIAL_SISTEMA1_2026-12.md`.
- ⚡ **Adiantado fora do plano (21/12/2026, `b5a3a1e`) — modelos de IA:** **Metáfora:** um dos assistentes tinha saído da produtora, mas continuava na escala; e outro gastava o expediente inteiro pensando e entregava a folha em branco. O **Gemini 2.5 Flash** saiu do ar e foi trocado pelo **3.1 Flash Lite** na visão (e pelo **3.5 Flash Lite** como reserva do texto), e o **DeepSeek** agora escreve resumos e reescritas sem o raciocínio longo: de **7,4 s para 2,1 s** por reescrita, cerca de **8 vezes mais barato**.
- 🧪 **Primeira prova com gabarito humano (21/12/2026):** em 24 vídeos duvidosos marcados às cegas pelo autor, a visão nova acertou **21**; o melhor modelo de decisão, **20**. Como eles costumam errar juntos, o segundo voto não entra por enquanto. Próximo passo pedido: ligar o app direto ao Gemini, com **modo lote** (feito no dia seguinte, abaixo).
- ⚡ **Adiantado fora do plano (22/12/2026, `2fa696b`, `6abad4a`) — Gemini direto e lote:** **Metáfora:** mandar a roupa para a lavanderia à noite e pagar metade. Com a chave do Google, as análises com modelos Gemini usam o crédito do AI Studio. Fotos, quadros com um engano repetido (**Refazer em lote**) e resumos podem ir em lote, com resposta em até 24 h, e nada muda no projeto até você clicar em **Aplicar**.

### 6B — Cor Criativa (`Frente G G3–G6` + `OCIO §2.1` + Facetas, `⏳ Planejado`)
- 🎬 **Na Sala de Corte:** Aplicar LUTs `.cube`, receber sugestão automática equilibrada de exposição/contraste sem depender de nuvem, ajustar curvas suaves e temperatura/tint em tempo real no player.
- ⚙️ **Debaixo do Capô:** LUT técnica `.cube` (`G3`) + `ocio_manager.py` sob demanda para ACES (`G3a`), `sugestao.py` analítica P10/P90 (`G4`, substituindo `auto_grade.py` por LLM), curvas PCHIP `lut1d`+SVG + `temperature`/`tint` (`G5`), WebGL2 após gate (`G6`) + `lighting.py`/`continuidade.py`/`otio` de cor.

### 6C — Composições HTML WAAPI (`Frente D2`), Rampas, Regressão Nível 2 & Dock F6 (`⏳ Planejado`)
- 🎬 **Na Sala de Corte:** Créditos e letreiros animados com suavidade nativa (sem bibliotecas com licença restritiva), rampas suaves de velocidade/áudio no ritmo da música e comparação visual pixel-a-pixel entre o que aparece no monitor e o arquivo final.
- ⚙️ **Debaixo do Capô:** Animações com **Web Animations API (WAAPI)** nativa (sem GSAP), detecção de batidas via numpy + rampa `rate` (`F6–F8`), `Frente B Nível 2` (Program DOM × Export), fontes da UI dentro do Canvas 2D (`timelineRenderer.js`) e acabamento Drag & Dock `F6` (Window Management API, FLIP, acessibilidade).

### 6D — Execução Pós-`E1.T9`: Banco de Casa & Calibração Real (`⏳ Bloqueado por Banco de Casa / APIs`)
- 🎬 **Na Sala de Corte:** Trazer para dentro da versão nova todo o banco histórico de casa (~506 vídeos), conciliar sem perder anotações e calibrar detectores com material real de produção.
- ⚙️ **Debaixo do Capô:** Reconciliar banco local × banco de casa (escolhendo via `ponte-banco-local-casa.html`), concluir triagem (~506 vídeos + `E1.T10`), calibrar PANNs/`visao_calibrar`, testes pagos `DINO-X`/`Jev`, integrar scripts `08_plano_sequencia` ao banco e preencher `06_gabaritos_avaliacao.md`.
- ✅ **Já pronto (10/2026):** material de áudio sai da visão e ganha tipo de som local (PANNs); a rodada só de triagem tem piloto, teto de gasto e um relatório HTML para revisar com o vídeo na tela; o Jev confere a categoria da triagem (confirma / contradiz / insuficiente). Pilotos de 20 clipes custaram US$ 0,02 cada, e o verificador apontou justamente os clipes que mudaram de categoria entre rodadas.
- ✅ **Base da triagem (05–06/10/2026, antes deste plano):** as categorias viraram dois eixos — **o que o material mostra** (Cena, Bastidor, Depoimento, Convívio, Evento, Teste, Documento, Terceiros, com categorias secundárias para vídeo misto) e a marca **fora do projeto** —, com regras de desempate e o **objetivo do projeto** (perguntado pelo Welcome Hub na criação) como contexto. A análise ganhou uma ordem que aproveita o contexto sem criar viés: a fala é transcrita antes da triagem, a triagem olha um quadro por plano, categoria incerta recebe a análise completa (**piso de esforço**), a categoria saiu do prompt da visão e o resumo final a confere (divergência vai para a fila de revisão; corrigir a categoria marca **análise desatualizada** e oferece reanálise, sem rodar nada sozinho). Rosto que você nomeou não some mais na reanálise, e fotos quase iguais viram **rajada** (limiar 0,80, uma análise a cada 10 fotos). Detalhes em [`ORDEM_DAS_ANALISES.md`](../docs/planos/ORDEM_DAS_ANALISES.md) §6 e [`REVISAO_CATEGORIAS.md`](../docs/planos/REVISAO_CATEGORIAS.md).
- 📋 **Antes da rodada grande:** revisar os 20 clipes do piloto (`2026-10-07_1450_jev.html`), trocar a chave do TypeSafe nas Configurações e conferir a versão do Jev. Detalhes em [`REVISAO_CATEGORIAS.md`](../docs/planos/REVISAO_CATEGORIAS.md) §14.

### 6E — Motores de Animação & Animações com Documentos (`⏳ Fase 0: pesquisa + perguntas`) *(novo em 22/12/2026)*
- 🎬 **Na Sala de Corte:** **Metáfora:** um estúdio de animação que recebe o roteiro grifado e devolve o plano pronto. Página do roteiro com a fala grifada enquanto o ator a diz, zoom num trecho de carta ou jornal, versões do roteiro lado a lado.
- ⚙️ **Debaixo do Capô:** porta para motores **externos** (HyperFrames, Remotion e outros), que rodam à parte e devolvem um arquivo; o `6C` continua sendo o conjunto fechado de composições dentro do Talho. A Fase 0 compara licenças diante da GPLv3, tempo de render na CPU e transparência.

---

## 10. Estágio 7 — Nuvem Completa, Aprendizado Editorial, GPU Híbrida & Satélites (⏳ Sob Demanda)

- **7A — Nuvem Completa (`PLANO_NUVEM.md` `NUV.2..NUV.63`):** Cofre criptografado AES-256-GCM (DPAPI/Keychain) para chaves de API, armazenamento em Cloudflare R2 (`s3_service.py` sem egress fee e sem bloquear pasta `"originals"`), backup incremental criptografado e worker resiliente via WebSocket.
- **7B — `Editorial DNA` (`src/patterns/`):** O programa observa a diferença (*delta*) entre o corte que a IA sugeriu e o corte que você realmente deixou na timeline, aprendendo suas preferências em camadas isoladas (*Projeto → Estilo → Editor*) até sugerir montagens com a "sua cara".
- **7C — Micro-Renders Híbridos, GPU na Nuvem (BYOK + UEG) & Blender MCP:** Mandar apenas um trechinho exato por GOP (sem subir o filme inteiro) para rodar restauração ou 3D em GPUs alugadas (RunPod/Modal/Vast) ou locais (UEG), com catálogo em duas vias (permissivos × NC isolados com aviso — isolar não proíbe usar onde permitido). A mesma Estação GPU abriga a Trilha B de áudio (**`4H.4`** reparo vocal neural e **`4H.5`** futuro Modo Foley), tudo registrado no **Relatório de Proveniência (`4I`)** sem bloquear o editor.
- **7D — Ecossistema Satélite:** Busca B-roll multi-fonte (Internet Archive, Pexels, Loki com anonimização), recebimento de proxies via Wi-Fi direto do set de filmagem, roteamento local (`Lumi-4B`), ponte para DaVinci Resolve Free e integração com `MAM CriaLab` / `CapIAu-play`.

---

## 11. As Decisões Visuais Adiadas (Central em `docs/planos/explicativos/`)

Nenhuma decisão abaixo trava o trabalho imediato; cada uma ganhou um protótipo HTML interativo em [`docs/planos/explicativos/index.html`](../docs/planos/explicativos/index.html) para você testar visualmente antes de bater o martelo:

| Decisão | Quando decidir | O que comparar visualmente |
|---|---|---|
| **Timeline Clone da IA** *(Diretriz já definida)* | Detalhar UX fina antes de `3B` | [`timeline-clone-ia.html`](../docs/planos/explicativos/timeline-clone-ia.html): Aba/Clone vs A/B Contracampo vs Sobreposição + Undo por turno. |
| **Curva `"bezier"` vs `"s_curve"`** | Antes da `Frente F` (`2B`) | [`curvas-bezier-vs-s-curve.html`](../docs/planos/explicativos/curvas-bezier-vs-s-curve.html): implementar Bezier real no Python/JS ou padronizar em `s_curve` (Hermite Smoothstep). |
| **Espaçamento `--space-scale`** | Antes de retomar Tema | [`espacamento-space-scale.html`](../docs/planos/explicativos/espacamento-space-scale.html): expor controle de densidade da UI na Aparência ou manter fixo. |
| **Política do Reverso (1 frame)** | ✅ Resolvida no `2C` (`0fbef6a`/`b4d30b5`) | [`politica-reverso.html`](../docs/planos/explicativos/politica-reverso.html): adotada Opção A — Player alinhado ao Export (`out - 1` quadro). |
| **Onda Lateral da Biblioteca** | Estágio `2E` (opcional) | Protótipo externo `onda-lateral.html` (20 perguntas) respeitando a barra lateral esquerda sem sobrepor painéis. |
| **Ponte Banco Local × Banco de Casa (`E1.T9`)** | Estágio `6D` | [`ponte-banco-local-casa.html`](../docs/planos/explicativos/ponte-banco-local-casa.html): `sync.py` corrigido (`1B`) vs dump/merge SQLite direto. |

---

## 12. Tradutor de Tecniquês (Glossário de Bolso)

| Termo Técnico | Tradução para a Sala de Corte |
|---|---|
| **Fachada / `Proxy` JS (`1A`)** | Um "mordomo" no código: todo o programa antigo continua pedindo informações ao mesmo endereço (`TIMELINE_STATE`), e o mordomo entrega os dados da aba ou clone ativo naquele momento. |
| **MCP (`Streamable HTTP` + `stdio_bridge`)** | Uma tomada padrão universal para plugar assistentes externos (Claude Code, Antigravity, Cursor, Gemini CLI, Hermes) dentro do Talho sem precisar copiar e colar texto à mão. |
| **Lock do Qdrant (`3A`)** | Como uma gaveta que só pode ser aberta por uma pessoa por vez: se o Talho e outro programa tentassem abrir o arquivo do banco vetorial ao mesmo tempo, dava erro. Colocar o `/mcp` dentro do servidor do Talho resolve isso. |
| **Bearer Token / CORS (`0C`, `1B`)** | Um crachá secreto local + porteiro que só atende ligações vindas do próprio computador (`127.0.0.1`), impedindo que páginas externas da internet enviem comandos ao seu editor. |
| **WAL (`Write-Ahead Logging`)** | Um caderno de rascunho seguro do banco SQLite que permite fazer cópia de segurança (`backup.py`) sem travar quem está editando ao mesmo tempo. |
| **FFV1 / Null Test (`1C`, `2B`)** | FFV1 é um formato de vídeo sem nenhuma perda (como guardar negativo perfeito). *Null test* é inverter a fase do áudio do Player contra o áudio do FFmpeg: se sobrar silêncio absoluto, a matemática dos dois é 100% idêntica. |
| **Video Receipts & `proofcut` (`1C`, `4D`)** | O recibo técnico do vídeo exportado (quantos quadros, qual duração, qual volume LUFS) e a conferência automática pós-render provando que nada saiu cortado ou fora de sincronia. |
| **GOP / Smart Cut (`4D`, `7C`)** | Um vídeo comprimido agrupa quadros em blocos chamados GOP. *Smart Cut* só recodifica os blocos da beirada onde você fez o corte e copia o miolo intacto (muito mais rápido e sem perda). |
| **Fase 0 (`3D`, `4E`, `4F`, `4I`, `4J`, `5F`–`5I`, `6E`)** | Antes de programar, quem pega o bloco pesquisa como os programas de referência resolvem o problema e faz a você uma rodada de perguntas com opções e recomendação. Só depois das respostas registradas começa o código. |
| **Room Tone / Production Fill & Phoneme Harvester (`4H`)** | *Production Fill* colhe o silêncio real das pausas da própria cena (sem "efeito helicóptero" e sem somar `+3 dB` sobre a fala). *Phoneme Harvester* busca rabichos reais (`-s`, `-r`, `-t`) do mesmo falante sob demanda (clipe, `IN–OUT` ou timeline inteira) — zero alucinação. |
| **Relatório de Proveniência e Uso de IA (`4I`)** | Livro de bordo exportável em `PDF`/`MD`/`JSON`/`CSV` dentro da Central `4E`, registrando cada uso de IA/DSP e licenças dos modelos para o jurídico e para a memória de trabalho — sem bloquear quem edita. |
| **PBCore (`5G`)** | Uma ficha de catálogo padrão para acervo audiovisual, em XML, com campos de nome fixo e documentado. Serve para entregar o acervo a outro sistema ou instituição sem depender do Talho. |
| **Paper Edit / Roteiro de Papel (`4F`)** | Montar a história primeiro no texto: juntar falas transcritas de várias entrevistas, reordenar no papel e só então mandar para a timeline. |
| **LUFS** | Medida de volume percebido pelo ouvido humano (diferente do pico digital simples), usada para TV, cinema e streaming não ficarem nem baixos demais nem estourados. |
| **BT.709 / OCIO / LUT `.cube`** | BT.709 é o padrão de cores de vídeo HD; OCIO é o sistema de gerenciamento de cor de cinema; LUT `.cube` é uma tabela pronta de conversão de cores/visual. |
| **Forced Alignment (`fa-models`)** | Pegar uma transcrição que você já tem e encaixar o milissegundo exato de entrada e saída de cada palavra falada no áudio. |
| **WAAPI (`6C`)** | Sistema nativo de animações dos navegadores modernos (*Web Animations API*), usado para mover títulos sem depender de bibliotecas externas com restrições de licença (como GSAP). |
| **Índice de Sequência & *Flash Frame* (`2A`)** | Tabela viva da timeline atual que acende erros antes do render — incluindo *flash frames*, sobras acidentais de 1 a 5 quadros difíceis de enxergar no zoom distante. |
| ***Through Edit*, *Micro-Gap* & Palavra Cortada (`Ondas I–III`)** | *Through Edit* é um corte acidental dividindo um clipe contínuo ao meio; *Micro-Gap* é um buraco de 1–5 frames entre clipes (o respiro entre legendas não conta); e *Palavra Cortada* detecta quando um corte mordeu o meio de uma palavra na fala (`transcript`). |
| **Worktrees Simultâneas & Hotspots (`H1–H6`)** | Pasta isolada do Git para cada agente trabalhar em paralelo sem sobrescrever outro; `status_worktrees.py` avisa se dois ramos tentarem mexer no mesmo arquivo-gargalo (`player.js`, `schema.py`, etc.). |
| **WebMCP (`3A-web`, `navigator.modelContext`)** | Tomada leve dentro da aba do Chrome Dev que deixa agentes lerem agulha, VU meter e memória de vídeo direto em JSON enxuto, sem gastar tokens lendo HTML/DOM nem substituir sua aprovação. |
| **Vitrine de Render & Relatório Conciso (`2A-evid`, `✅ Concluído: bc834ec`)** | Teste integrado via CLI/FFmpeg (0 tokens de DOM) em `19_vitrine_ampla_integrada.json` e `scripts/gerar_evidencia_entrega.py`, combinando a ferramenta nova com as antigas e entregando link do `.mp4` + prints PNG + waveform/LUFS + métricas — permitindo pular o teste manual quando já estiver perfeito. |
| **Fora do projeto (`6D`)** | Segundo eixo da triagem: em vez de ser uma categoria, é uma marca que diz "isto veio no cartão mas não tem relação com o filme" (o vídeo do cachorro de alguém no set). Material assim recebe só o mínimo de análise para continuar achável na busca. |
| **Rajada (`6D`)** | Sequência de fotos quase iguais tiradas em poucos segundos. A IA descreve só a primeira de cada grupo e as outras herdam a descrição; cada foto continua na biblioteca com seu próprio rosto e sua própria busca visual. Grupos longos recebem uma descrição nova a cada 10 fotos. |
| **Piso de esforço (`6D`)** | Quando a triagem não tem certeza da categoria (confiança vazia ou baixa, ou a Laya discorda), o vídeo recebe a análise completa em vez da econômica. Erro de triagem nunca vira decupagem pobre. |
| **Análise desatualizada (`6D`)** | Selo que aparece quando você corrige a categoria e a nova pede mais análise do que o vídeo recebeu (ex.: Convívio virou Cena). O Talho só avisa e oferece reanalisar; nada roda sozinho, e descer de categoria não apaga nada. |

---

## 13. Como Aceleramos Sem Quebrar Nada: Multiagentes, Worktrees Simultâneas & Evidências

1. **Cada modelo no seu lugar (e sem gastar cota errada):** no **Antigravity** rodam apenas modelos Gemini nativos (`Orchestrator Neon/Carbon High` no planejamento, `Neon` na programação principal `T2-core` e **`Gemini Helium`** — substituindo o `Hydrogen` — nos testes/buscas `T3` e em tarefas `D2`/UI sob contrato `T2-leve`); **Claude (`Opus 5.5` / `Sonnet 5.5` / `Haiku 5.5`)** fica exclusivo no **Claude Code**; e o **DeepSeek `dsh`** combina `deepseek-v4-pro` + `deepseek-flash`. Quando um harness implementa, outro revisa o diff (**revisão cruzada**).
2. **6 Trens de Worktrees Simultâneas:** as 25 frentes restantes foram mapeadas por dificuldade (`D1–D4`) e agrupadas em **6 trens** em [`QUADRO_WORKTREES_ATIVAS.md`](../docs/planos/QUADRO_WORKTREES_ATIVAS.md) — começando pelo **Trem 1** (`2A-evid`, `2C`, `2A.2`, `3A + 3A-web` e `4A` em paralelo sem conflito). Toda sessão começa rodando `python scripts/status_worktrees.py` seguindo [`AGENTS.md`](../AGENTS.md) e [`CLAUDE.md`](../CLAUDE.md).
3. **Relatório Conciso de Evidências (Fast-Track Pré-Commit):** toda entrega para antes do `git commit` com um relatório adaptado ao caso — **link do `.mp4` + prints PNG + métricas** em vídeo/cor, **waveform/LUFS/null-test** em áudio ou **JSON enxuto + 1–3 prints** em UI/WebMCP — para você validar rápido e só abrir o editor manualmente quando achar necessário.
