<div align="center">

# CapIAu-Talho

**Ilha de pré-edição, decupagem e assistência por IA para grandes acervos e documentários**

[![Site](https://img.shields.io/badge/Site-fernangcortes.github.io-0b7285?logo=githubpages&logoColor=white)](https://fernangcortes.github.io/capiau-talho-v03/)
[![Wiki](https://img.shields.io/badge/Wiki-manual%20completo-6f42c1?logo=github)](https://github.com/fernangcortes/capiau-talho-v03/wiki)
[![Licença: GPL v3](https://img.shields.io/badge/Licen%C3%A7a-GPL%20v3-blue.svg)](LICENSE)
[![Python](https://img.shields.io/badge/Python-3.12%20recomendado%20(%3C3.14)-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![Status](https://img.shields.io/badge/Status-em%20desenvolvimento%20ativo-orange.svg)](docs/planos/GRANDE_PLANO_UNIFICADO_2026-11.md)
[![Roda em CPU](https://img.shields.io/badge/GPU-n%C3%A3o%20necess%C3%A1ria-success.svg)](#arquitetura)

**[Site](https://fernangcortes.github.io/capiau-talho-v03/)** ·
**[Começar](https://fernangcortes.github.io/capiau-talho-v03/comecar.html)** ·
**[Wiki](https://github.com/fernangcortes/capiau-talho-v03/wiki)** ·
**[Manual do Usuário](USER_MANUAL.md)** ·
**[Plano Vivo](https://fernangcortes.github.io/capiau-talho-v03/plano.html)** ·
**[Contribuir](https://fernangcortes.github.io/capiau-talho-v03/contribuir.html)**

</div>

<!-- Capturas de tela e GIFs entrarão aqui, logo abaixo dos badges. Nomes e medidas em docs/images/README.md. -->

O **CapIAu-Talho** é uma ilha de pré-edição, logging e assistência por IA para **documentaristas,
editores de making-of e gestores de grandes acervos audiovisuais**. Ele integra modelos de linguagem
e visão a uma **timeline multipista em Canvas 2D**: você mapeia depoimentos palavra a palavra, busca
material por conceito visual, reconhece pessoas, trata o áudio e monta cortes narrativos, e depois
exporta tudo para o editor em que vai finalizar. A indexação (busca vetorial e rostos) roda na sua
CPU, sem GPU. É gratuito, sem conta e sem assinatura, e o código é aberto (GPL-3.0).

![Fluxo da arquitetura: ingestão local, análise por IA, indexação, timeline e exportação](docs/images/diagrama-fluxo-arquitetura.svg)

## Índice

- [O que é e o que não é](#o-que-e)
- [Início rápido em 5 minutos](#inicio-rapido)
- [Para quem é](#para-quem)
- [Recursos e status](#recursos)
- [Arquitetura](#arquitetura)
- [Configuração](#configuracao)
- [Segurança](#seguranca)
- [Documentação](#documentacao)
- [Roadmap](#roadmap)
- [Testes](#testes)
- [Contribuição](#contribuicao)
- [Licença](#licenca)

<a id="o-que-e"></a>
## O que é e o que não é

| É | Não é |
|---|---|
| Ferramenta de **triagem, decupagem e rough cut** com IA sobre acervos grandes | Um NLE de **finalização**: o acabamento é feito no Kdenlive, Premiere, Resolve ou Final Cut |
| Catalogação **in-place**: pastas e HDs vinculados ficam no lugar, sem cópia (a pasta `watch/` copia para o acervo) | Um serviço na nuvem: roda na sua máquina, sem conta nem assinatura própria |
| Exporta `.otio`, `.xml` (FCP 7) e `.edl` com precisão de frames, e renderiza MP4 | Um sistema multiusuário: foi feito para **um usuário, na própria máquina** (veja [Segurança](#seguranca)) |

**O que sai da sua máquina.** Os vídeos originais não são enviados. Dependendo do que você ativar,
provedores externos recebem **keyframes** (análise visual, via OpenRouter), **áudio em MP3 mono
16 kHz** (transcrição na nuvem) e o **texto** das conversas com o agente. Rostos, embeddings e o
denoise por IA local são processados na sua máquina; só o reconhecimento facial opcional em nuvem
(Azure Face) e o tratamento opcional no Auphonic enviam dados.

<a id="inicio-rapido"></a>
## Início rápido em 5 minutos

Com [Docker](https://docs.docker.com/get-docker/) instalado:

```bash
cp .env.example .env          # 1. crie o arquivo de configuração
# 2. edite o .env: preencha OPENROUTER_API_KEY (essencial)
#    e ASSEMBLYAI_API_KEY (transcrição na nuvem, que é o motor padrão)
docker compose up --build     # 3. construa e suba o servidor
```

Abra **http://localhost:8000**. Coloque mídias na pasta `watch/` ou aponte uma pasta do seu HD na
interface para a primeira ingestão.

> **O primeiro build é demorado e grande.** A imagem instala PyTorch (CPU), OpenCV e o Chromium do
> Playwright (usado nos títulos do render), então conte com vários minutos e alguns gigabytes. As
> execuções seguintes reaproveitam o cache.

Sem Docker, no Windows: `scripts/run-local.ps1` sobe o servidor com Python local
(`scripts/run-docker.ps1` faz o mesmo via Docker) e `criar-atalho.bat` cria um ícone na Área de
Trabalho. Para Linux e macOS, e para todos os detalhes, veja a
[página Começar do site](https://fernangcortes.github.io/capiau-talho-v03/comecar.html) e a
[Instalação e Configuração](https://github.com/fernangcortes/capiau-talho-v03/wiki/02.-Instalacao-e-Configuracao).
Depois da instalação, siga os
[Primeiros 15 minutos](https://github.com/fernangcortes/capiau-talho-v03/wiki/19.-Primeiros-15-Minutos-e-Receitas).

<a id="para-quem"></a>
## Para quem é

- **Documentaristas e diretores de making-of.** Transforme dezenas de horas de entrevistas em texto
  navegável, selecione frases na transcrição e leve-as à timeline (botão **Inserir na Timeline**). A IA agrupa os
  depoimentos por tema e a timeline suporta J/L-cuts nativos.
- **Gestores de acervos e arquivistas.** Catalogue centenas de gigabytes sem mover um arquivo, busque
  em linguagem natural (*"diretor gesticulando sob luz quente"*), identifique pessoas e organize por
  pastas, paletas de cor, escala de plano e falante.
- **Editores de montagem.** Faça triagem e rough cut com atalhos de NLE profissional (JKL, montagem de
  3 pontos, Match Frame, seis perfis de teclado), confira tudo no Índice de Sequência e exporte sem
  aprisionamento. O Kdenlive 25.04+ abre o `.otio` direto; veja
  [`docs/usuario/kdenlive_workflow.md`](docs/usuario/kdenlive_workflow.md).
- **Quem automatiza com agentes.** O Talho expõe suas ferramentas por **MCP** (e WebMCP no
  navegador): Claude, Gemini, Cursor e outros clientes podem consultar o acervo e propor cortes, que
  você aprova na timeline.

<a id="recursos"></a>
## Recursos e status

**Legenda:** Estável = usado no dia a dia e coberto por testes. Beta = funciona, mas ainda muda ou
tem arestas. Experimental = pode ser lento ou instável, ou está em calibração. Em desenvolvimento =
em andamento numa branch, ainda fora da `main`. Planejado = ainda não começou. Os detalhes de cada
recurso estão na [Wiki](https://github.com/fernangcortes/capiau-talho-v03/wiki) e no
[Manual do Usuário](USER_MANUAL.md).

| Área | Recurso | Status |
|---|---|---|
| Ingestão | Ingestão in-place com SHA-256, proxies 720p com etiqueta de cor correta, miniaturas e relink de caminhos | Estável |
| Ingestão | Biblioteca em árvore, modo galeria, scroll peeker e smart bins | Estável |
| Transcrição | Transcrição na nuvem (AssemblyAI; Deepgram Nova-3 como alternativa) com diarização | Estável |
| Transcrição | Edição por texto e assistente de diarização com waveform e desambiguação facial | Beta |
| Transcrição | ASR local: **NVIDIA Parakeet TDT 0.6B v3** (`sherpa-onnx`, 670 MB, ~13–15× tempo real em entrevistas limpas), alinhamento forçado PT-BR com botão **Realinhar** (por fala ou vídeo inteiro, também pelo proxy) e selo `FALA SOBREPOSTA` no Índice | Beta |
| Transcrição | Outros ASR locais (Whisper, NVIDIA Canary, SenseVoice): lentos em máquinas fracas | Experimental |
| Transcrição | **Inserir fala na agulha ou no fim** (`4F` mini-item, `06c2873`): modos `ripple` (empurrar), `overwrite` (sobrescrever) e `end` (no fim) no HUD, bolha e menu de contexto, com Sync Lock e `link_id` | Beta *(rev. `T4` pendente)* |
| Transcrição | Falas em uma linha (aba **Falas**, aba **Legenda** com edição por teclado e Vocabulário), falas simultâneas empilhadas ou lado a lado | Beta |
| Transcrição | **Vocabulário do Projeto (`4G`, `06c2873`)**: créditos (`doc_type='credits'`), `Referência (fora do projeto)`, revisão/desfazer em `transcript_correcao`, Whisper `initial_prompt`, Parakeet hotwords opt-in (`asr.parakeet_hotwords`), `vocabularioUI.js` e 7 rotas `/api/vocabulario/*` | Beta *(rev. `T4` pendente)* |
| Visão e rostos | Segmentação por shots e beats, títulos executivos e descrição por IA (OpenRouter) | Estável |
| Visão e rostos | Gemini direto no Google (chave do AI Studio, com volta à OpenRouter se falhar) e fotos em lote pela metade do preço | Beta |
| Visão e rostos | **Refazer em lote**: corrige só os quadros que citam um termo errado, ou refaz os resumos, com custo estimado antes do envio | Beta |
| Visão e rostos | Rostos locais (YuNet + SFace + DBSCAN), desambiguação em massa e autocura | Estável |
| Visão e rostos | Movimento de câmera calibrado com gabarito real (estável, na mão, deslocamento, REC caótico) como filtro de busca; desligado por padrão, com densidade de quadros ajustável para máquinas mais fortes | Beta |
| Visão e rostos | Camada de detecção facial no Source Player (`Ctrl+Alt+B`; segurar `Alt` espia as caixas) | Beta |
| Triagem | Triagem automática "Sistema 1" (Jev e Laya): categorias, rajadas, relatório da rodada e planos-sequência por trechos | Experimental |
| Busca | Busca híbrida semântica + visual (CLIP local), "Encontrar similares" e busca em lote | Estável |
| Busca | **Palavras exatas na fala**: `"som foi" "câmera foi"` lista todos os trechos em que aquilo foi dito, com o total e reprodução em sequência | Estável |
| Busca | Busca por pessoa: onde ela aparece, fala ou é citada, pelo nome, apelido ou personagem | Beta |
| Busca | **Leitor de Documentos (`5J`, `06c2873`)**: nova aba acoplável **Leitor** (`8` abas laterais / `12` totais) com índice de cenas, `Ctrl+F`, copiar trecho, filtro `Documentos`, **Ver mais ocorrências**, cards da aba Docs e links `doc_id:` no Chat | Beta *(rev. `T4` pendente)* |
| Timeline e NLE | Timeline multipista: gaps, ripple/lift/extract, snapping, Sync Lock, J/L-cuts, marcadores, color labels | Estável |
| Timeline e NLE | Ferramentas: lâmina, slip, slide, rolling, rate stretch, mão, zoom, seleção por caixa | Estável |
| Timeline e NLE | Montagem de 3 pontos (Insert e Overwrite), Match Frame bidirecional, subclipes, replace edit, freeze frame | Estável |
| Timeline e NLE | **Arrastar para a timeline**: clipes, falas, palavras selecionadas e resultados da Busca, com entrada conforme o lugar (empurrar, sobrescrever, por cima, encaixar ou só o som) e prévia na pista | Beta |
| Timeline e NLE | Trava de pista com cadeado (`Shift+L`), margens de segurança e máscaras de aspecto no Program Player | Estável |
| Timeline e NLE | Player que compõe todas as pistas de vídeo, reverso e render cache preservado no desfazer/refazer | Estável |
| Timeline e NLE | Diálogos próprios no estilo NLE, workspaces, dock de painéis, janelas destacáveis e keymap com 6 perfis | Estável |
| Timeline e NLE | **Índice de Sequência**: lista de todos os clipes, QC mecânico, seleção múltipla, edição em lote, To-Do e Onda IV completa (`4A` cor, `4B` legendas, `4C` fala sobreposta) | Beta |
| Timeline e NLE | Múltiplas timelines em abas, copiar e colar entre abas e clone isolado (IA) para experimentar sem risco | Beta |
| Legendas | Assistente **Gerar legendas (`Alt+Shift+C`)** com prévia ao vivo, modos clássico (`42×2` / `≤ 17 cps`, snap a cortes, desvio de GC e Libras) e karaokê palavra a palavra | Estável |
| Legendas | Refino de tempos pela voz respeitando falante (`speaker_id`), filtro anti-alucinação em decodificação única PCM, `24` configurações `legendas.*` e revisão clicável no Índice (`4B-idx`) | Estável |
| Legendas | **Regras de estilo e nomes suspeitos (`4G.3`/`4G.5`, `06c2873`)**: 6 regras em fonte única (`src/legendas/regras_estilo.json` JS+Python: 4 automáticas + 2 de sugestão), aviso `NOME_SUSPEITO` em legendas/Índice e revisão em `vocabularioUI.js` | Beta *(rev. `T4` pendente)* |
| Legendas | Exportação no servidor em **8 formatos** (`.srt`, `.vtt` com `por_palavra`, `.ass`, `.srv3` YouTube, DCP SRT/SMPTE/Interop, CC/LSE e `_REVISAO.md`, mais `.srt` ao lado de `.otio`/`.xml`) e **3 tools MCP** (`get/update/export_sequence_subtitles`) | Estável |
| Áudio | Diagnóstico (LUFS, pico, clipping, ruído) e presets de tratamento renderizados em WAV derivado | Beta |
| Áudio | Medidor estéreo ao vivo, volume do clipe até +15 dB, keyframes de volume, papel de pista Voz/Música e **Auto-Ducking** | Beta |
| Áudio | Recuperação de voz por IA local (DPDFNet via sherpa-onnx) com intensidade, loudness e teto; Auphonic na nuvem (opcional) | Beta |
| Cor | Detecção de perfis, HDR (`HLG`/`PQ`) → SDR Rec.709 no proxy e no master, fotos RAW (`.CR2`) sem auto-brilho, checagem FFmpeg e selos no Índice | Estável |
| Cor | Ajustes por clipe, camada de ajuste, color matte e transições de vídeo | Beta |
| Cor | Cor criativa (LUTs `.cube`, curvas e OpenColorIO — Estágio 6B) | Planejado |
| Exportação | Exportação `.otio`, `.xml` (FCP 7) e `.edl`, inclusive apontando para proxies | Estável |
| Importação | Timeline do Kdenlive (`.kdenlive` direto), Premiere, Resolve e Final Cut (`.otio`, `.xml`, `.fcpxml`, `.edl`), com conferência antes de gravar, mídia offline religável, títulos, marcadores e legendas | Beta |
| Exportação | Render de MP4 (rascunho e master) com preflight, fila, títulos, stems de áudio e **recibo JSON** de cada exportação; legendas em 8 formatos pelo servidor (`.srt`, `.vtt`, `.ass`, `.srv3`, DCP, CC/LSE, `_REVISAO.md`) | Beta |
| Agente IA | Agente editor por chat com ghost clips para aprovação e seletor de alternativas (`Alt+A`) | Beta |
| Agente IA | Servidor MCP (`/mcp`, Streamable HTTP + ponte `stdio` com `lite = 12` e `full = 34`, incluindo `revisar_nomes` e `aplicar_correcao_nome`), WebMCP e ponte ao vivo com a interface | Beta *(tools `4G` c/ rev. `T4` pendente)* |
| Agente IA | "Mesa de Montagem": timeline-clone em que a IA propõe a montagem (Estágio 3B) | Planejado |

<a id="arquitetura"></a>
## Arquitetura

O CapIAu-Talho é um servidor **FastAPI** (`src/api/server.py`) com banco **SQLite** (schema
versionado, backup consistente em WAL) e **Qdrant** locais, que serve uma interface web em
**Canvas 2D** (HTML, CSS e JS puros em `src/ui/`, sem build). A ingestão cataloga caminhos sem
copiar arquivos, o FFmpeg gera proxies, o PySceneDetect divide o vídeo em shots e beats, e
embeddings (MiniLM para texto, CLIP para imagem) alimentam a busca. Títulos são desenhados por um
Chromium local preso a `127.0.0.1` (`src/navegador/`). As ferramentas do sistema ficam num registro
único (`src/tools/`) servido à interface, ao agente de chat e aos clientes MCP. A timeline é
exportada por OpenTimelineIO. O fluxo completo está no diagrama acima e na
[Arquitetura Técnica](https://github.com/fernangcortes/capiau-talho-v03/wiki/15.-Arquitetura-Tecnica-e-API-REST).

| Roda local (sua máquina) | Usa nuvem (opcional, por configuração) |
|---|---|
| Ingestão, proxies, segmentação (FFmpeg, PySceneDetect) | Descrição de imagens e agente de texto (OpenRouter) |
| Embeddings de texto e imagem, busca vetorial (Qdrant) | Transcrição com diarização (AssemblyAI, Deepgram) |
| Rostos: detecção, embeddings e agrupamento | Reconhecimento facial alternativo (Azure Face) |
| Diagnóstico de áudio, cadeia FFmpeg e denoise DPDFNet | Tratamento de áudio avançado (Auphonic) |
| Transcrição local (Whisper, Canary, SenseVoice), **experimental** | Armazenamento de proxies em S3 |
| Render, títulos (Chromium local) e exportação (FFmpeg, OpenTimelineIO) | |

A transcrição pode ser **local (experimental) ou na nuvem**; o padrão é a nuvem (AssemblyAI).

<a id="configuracao"></a>
## Configuração

Tudo vem do arquivo `.env` (modelo em [`.env.example`](.env.example)). Boa parte também pode ser
alterada no painel de configurações da interface, sem reiniciar, e **o valor do painel tem prioridade
sobre o `.env`**.

| Variável | Para que serve |
|---|---|
| `OPENROUTER_API_KEY` | **Essencial.** Descrição visual, temas, resumos e agente de edição |
| `ASSEMBLYAI_API_KEY` | Transcrição na nuvem com diarização (motor padrão) |
| `DEEPGRAM_API_KEY` | Transcrição alternativa Nova-3 (opcional) |
| `AUPHONIC_API_KEY` | Tratamento de áudio avançado; aceita o `.env` **ou** o painel (opcional) |
| `HF_TOKEN` | Para baixar modelos locais restritos do Hugging Face, como a diarização pyannote (opcional) |
| `TEXT_MODEL`, `VISION_MODEL`, `AGENT_MODEL` | Modelos de texto, visão e agente (padrões: `deepseek/deepseek-v4.1-flash`, `google/gemini-3.1-flash-lite`, `deepseek/deepseek-v4.1-flash`) |
| `CAPIAU_DB_PATH`, `CAPIAU_WATCH`, `CAPIAU_PROXIES`, `CAPIAU_CACHE`, `CAPIAU_EXPORTS_DIR`, `CAPIAU_QDRANT_DB` | Caminhos de banco, pasta observada, proxies, cache, exportações e índice vetorial |

A lista completa (modelos reserva, desempenho, limites de upload, S3, Azure Face) está no
`.env.example` e na
[Instalação e Configuração](https://github.com/fernangcortes/capiau-talho-v03/wiki/02.-Instalacao-e-Configuracao).
O `.env` é ignorado pelo Git de propósito: **nunca faça commit dele**. Para custos, veja
[`docs/usuario/costs_and_security.md`](docs/usuario/costs_and_security.md).

<a id="seguranca"></a>
## Segurança

O Talho foi feito para **um usuário, na própria máquina**. As proteções atuais:

- **Escuta só localmente.** O `docker-compose.yml` publica a porta como `127.0.0.1:8000:8000`, e o
  CORS aceita apenas `http://127.0.0.1:<porta>` e `http://localhost:<porta>`.
- **Token local.** As rotas mais sensíveis exigem um token `Bearer`: ingestão a partir de pastas
  do disco, relink, análise do projeto inteiro, configurações e chaves, download de modelos,
  backup, chat e MCP. (A cobertura ainda é parcial: rotas de leitura e várias de edição não
  pedem token.) Ele é gerado a cada execução (ou fixado em
  `CAPIAU_LOCAL_TOKEN`) e só é entregue a clientes da própria máquina, na mesma origem; a interface
  o busca sozinha.
- **Uploads e arquivos blindados.** Limites de tamanho, proteção contra caminhos com `..` e
  zip-bomb, bloqueio de arquivos ocultos nas pastas servidas e HTML sanitizado no chat e nos popups.

> **Atenção.** Não há contas nem login: qualquer programa rodando na sua máquina consegue usar a
> interface. **Não exponha o Talho à internet nem a redes compartilhadas** (por exemplo, trocando o
> bind para `0.0.0.0`).

<a id="documentacao"></a>
## Documentação

| Onde | Conteúdo |
|---|---|
| [Site](https://fernangcortes.github.io/capiau-talho-v03/) | Apresentação, recursos com demos, como funciona, como começar e como contribuir |
| [Plano Vivo](https://fernangcortes.github.io/capiau-talho-v03/plano.html) | Acompanhamento didático do plano de desenvolvimento |
| [Wiki: Home](https://github.com/fernangcortes/capiau-talho-v03/wiki) | Manual completo por tema |
| [Wiki: Primeiros 15 minutos](https://github.com/fernangcortes/capiau-talho-v03/wiki/19.-Primeiros-15-Minutos-e-Receitas) | Do zero ao primeiro rough cut, com receitas |
| [Wiki: Instalação e Configuração](https://github.com/fernangcortes/capiau-talho-v03/wiki/02.-Instalacao-e-Configuracao) | Docker, Windows, Linux, macOS e todas as variáveis |
| [Wiki: Timeline](https://github.com/fernangcortes/capiau-talho-v03/wiki/05.-Timeline-e-Edicao-Multipista) e [Índice de Sequência](https://github.com/fernangcortes/capiau-talho-v03/wiki/21.-Indice-de-Sequencia) | Edição multipista, ferramentas e conferência da sequência |
| [Wiki: Títulos e Legendas](https://github.com/fernangcortes/capiau-talho-v03/wiki/12.-Titler-NLE-Legendas-e-Animacao) | Titler, assistente de legendas (`Alt+Shift+C`), karaokê, refino pela voz, 8 formatos e acessibilidade |
| [Wiki: Áudio](https://github.com/fernangcortes/capiau-talho-v03/wiki/10.-Audio-Diagnostico-e-Restauracao) | Diagnóstico, medidor, keyframes, ducking e recuperação por IA local |
| [Wiki: Triagem automática](https://github.com/fernangcortes/capiau-talho-v03/wiki/20.-Triagem-Automatica-e-Sistema-1) | Sistema 1, Jev e Laya |
| [Wiki: Agente IA, MCP e WebMCP](https://github.com/fernangcortes/capiau-talho-v03/wiki/22.-Agente-IA-MCP-e-WebMCP) | Chat editor e como conectar clientes MCP |
| [Wiki: Atalhos](https://github.com/fernangcortes/capiau-talho-v03/wiki/14.-Guia-Completo-de-Atalhos) | Guia completo de atalhos |
| [Wiki: Solução de problemas](https://github.com/fernangcortes/capiau-talho-v03/wiki/16.-Solucao-de-Problemas-e-FAQ) | Erros comuns e FAQ |
| [Wiki: Arquitetura e API](https://github.com/fernangcortes/capiau-talho-v03/wiki/15.-Arquitetura-Tecnica-e-API-REST) | Para desenvolvedores |
| [Manual do Usuário](USER_MANUAL.md) | Operação das funcionalidades, para quem usa a ferramenta |
| [`docs/dev/api_endpoints.md`](docs/dev/api_endpoints.md) e [`docs/dev/mcp_e_webmcp.md`](docs/dev/mcp_e_webmcp.md) | Referência das rotas HTTP e do MCP |
| [`docs/README.md`](docs/README.md) | Índice dos documentos internos (planos, propostas, guias) |

<a id="roadmap"></a>
## Roadmap

O desenvolvimento segue o
[Grande Plano Unificado](docs/planos/GRANDE_PLANO_UNIFICADO_2026-11.md), acompanhado de forma
didática no [Plano Vivo](https://fernangcortes.github.io/capiau-talho-v03/plano.html).

- **Concluído:** a Suíte NLE Clássico; a fundação da timeline por sequência (Estágio 1); o Índice de
  Sequência (2A); o bloco de áudio completo com ducking e recuperação por IA local (2B); o servidor
  MCP, o WebMCP e a ponte ao vivo com a interface (3A); a segurança local (token, CORS, uploads);
  múltiplas timelines em abas com clone isolado (2D); cor técnica unificada com HDR→SDR, RAW sem auto-brilho e selos no Índice (4A); **Parakeet TDT 0.6B v3 local, alinhamento forçado PT-BR, `dialogue_utterance` e selo `FALA SOBREPOSTA` no Índice (4C)**; **legendas profissionais, karaokê, auditoria/refino de voz, 8 formatos server-side, 24 configs `legendas.*`, 3 tools MCP e revisão clicável `4B-idx` (4B — Trem 2 encerrado)**.
- **Em andamento:** a calibração da triagem automática.
- **Próximos:** a "Mesa de Montagem", em que a IA monta numa timeline-clone (3B); o restante do vocabulário do projeto (4G: tela de sugestões, desfazer e aviso nas legendas) e checador pós-render (4D); busca em 3 passos e OCR local (Estágio 5); cor criativa com LUTs `.cube`/OCIO (Estágio 6).

<a id="testes"></a>
## Testes

```bash
pip install pytest
python -m pytest tests/ -v                         # backend (Python)
python -m pytest tests/render_regressao -k canonico  # regressão do render contra referências
node tests/autoteste_match_frame.mjs               # um autoteste da interface (Node.js ESM)
python scripts/verificar_docs.py                   # verificação da documentação (também roda no CI)
```

Os autotestes `tests/autoteste_*.mjs` são independentes. Para rodar todos em sequência:

```bash
node -e "import fs from 'node:fs'; import { execSync } from 'node:child_process'; for (const f of fs.readdirSync('tests').filter(f => f.startsWith('autoteste_') && f.endsWith('.mjs'))) execSync('node tests/' + f, { stdio: 'inherit' });"
```

<a id="contribuicao"></a>
## Contribuição

Contribuições são bem-vindas: abra uma issue para discutir a mudança e envie um pull request com
testes. O passo a passo está na
[página Contribuir do site](https://fernangcortes.github.io/capiau-talho-v03/contribuir.html) e as
convenções no
[Roadmap e Guia de Contribuição](https://github.com/fernangcortes/capiau-talho-v03/wiki/17.-Roadmap-e-Guia-de-Contribuicao).
Para problemas de instalação ou uso, consulte antes a
[Solução de problemas](https://github.com/fernangcortes/capiau-talho-v03/wiki/16.-Solucao-de-Problemas-e-FAQ).

<a id="licenca"></a>
## Licença

Distribuído sob a **GNU General Public License v3.0** (veja [`LICENSE`](LICENSE)): você pode usar,
estudar, modificar e redistribuir; versões modificadas distribuídas também devem ser GPL-3.0.

Algumas dependências têm licenças próprias, por exemplo o `ultralytics` (AGPL-3.0, usado no
detector YOLO-World experimental). Confira o `requirements.txt` antes de redistribuir o software.
