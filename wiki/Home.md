# CapIAu-Talho: wiki

<div align="center">

**Ilha de pré-edição e decupagem com IA para documentários e grandes acervos**

[![Site](https://img.shields.io/badge/Site-fernangcortes.github.io-2ea44f)](https://fernangcortes.github.io/capiau-talho-v03/)
[![Licença: GPL v3](https://img.shields.io/badge/Licen%C3%A7a-GPL%20v3-blue.svg)](https://github.com/fernangcortes/capiau-talho-v03/blob/main/LICENSE)
[![Python 3.12](https://img.shields.io/badge/Python-3.12%20(%3C%203.14)-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![Roda local](https://img.shields.io/badge/Roda-local%2C%20sem%20GPU-success.svg)](01.-Visao-Geral-e-Conceito)

[Site](https://fernangcortes.github.io/capiau-talho-v03/) · [README](https://github.com/fernangcortes/capiau-talho-v03#readme) · [Manual do usuário](https://github.com/fernangcortes/capiau-talho-v03/blob/main/USER_MANUAL.md) · [Plano Vivo](https://fernangcortes.github.io/capiau-talho-v03/plano.html)

</div>

---

## O que é

O **CapIAu-Talho** é uma ilha de **pré-edição, decupagem e logging** para documentaristas, editores de making-of e quem cuida de grandes acervos audiovisuais. Ele junta transcrição, busca por significado, reconhecimento de rostos e tratamento de áudio a uma **timeline multipista** própria, e entrega o corte para o seu editor de vídeo.

### Os três pilares

1. **Local e sem GPU.** Banco, busca vetorial, embeddings visuais e reconhecimento facial rodam na sua máquina, na CPU. Rostos e embeddings faciais não saem do computador. Recursos de nuvem são opcionais e avisam o que enviam (áudio para transcrição, quadros para descrição de cena, textos para o chat).
2. **Edição guiada por texto e por imagem.** Depoimentos transcritos palavra por palavra viram clipes pelo botão **Inserir na Timeline**; a busca em linguagem natural acha falas e planos.
3. **Sem prisão a um programa.** Monte o primeiro corte no Talho, gere **legendas profissionais** (`Alt+Shift+C`, karaokê, refino pela voz e acessibilidade CC/LSE) e exporte para **Kdenlive** (OpenTimelineIO), **Premiere** e **DaVinci Resolve** (XML FCP7), **EDL**, **8 formatos de legenda** (SRT, VTT, ASS, SRV3, DCP SMPTE/Interop e `_REVISAO.md`) ou renderize o MP4 direto.

---

## Comece aqui

1. Instale: [02. Instalação e Configuração](02.-Instalacao-e-Configuracao) (Python 3.12; versões abaixo de 3.14; ou Docker).
2. Faça o roteiro de [19. Primeiros 15 Minutos e Receitas](19.-Primeiros-15-Minutos-e-Receitas): ingerir, transcrever, buscar, montar e exportar.
3. Problemas? [16. Solução de Problemas e FAQ](16.-Solucao-de-Problemas-e-FAQ). Termo desconhecido? [18. Glossário](18.-Glossario-Visual-e-Terminologia).

> [!WARNING]
> O servidor escuta só a própria máquina (`127.0.0.1`) e aceita só a origem local. As ações sensíveis pedem um token local, que a interface busca sozinha; a cobertura do token ainda é parcial e não há login de usuário. Não exponha a porta na rede. Detalhes em [02. Instalação e Configuração](02.-Instalacao-e-Configuracao).

---

## Mapa da wiki

| Seção | Página | O que tem |
| :--- | :--- | :--- |
| Início | [01. Visão Geral e Conceito](01.-Visao-Geral-e-Conceito) | Para quem é, como funciona por dentro, status de cada recurso. |
| Instalação | [02. Instalação e Configuração](02.-Instalacao-e-Configuracao) | Requisitos, Docker, Windows e Linux/macOS, `.env`, modelos e segurança local. |
| Interface | [03. Design System e Interface NLE](03.-Design-System-e-Interface-NLE) | Layout, painéis, docks, janelas destacadas e regras visuais. |
| Acervo | [04. Ingestão e Gestão de Acervos](04.-Ingestao-e-Gestao-de-Acervos) | Ingestão sem cópia, pasta `watch/`, proxies, fotos e formatos de câmera. |
| Edição | [05. Timeline e Edição Multipista](05.-Timeline-e-Edicao-Multipista) | Pistas, ferramentas, montagem de 3 pontos, transições, sequências em abas e clone isolado (IA). |
| Visão | [06. Decupagem Inteligente e Visão](06.-Decupagem-Inteligente-e-Visao) | Detecção de planos, descrição de cena, títulos e embeddings visuais. |
| Texto | [07. Transcrição e Edição por Texto](07.-Transcricao-ASR-e-Edicao-por-Texto) | Transcrição, diarização, edição por texto e inserção de falas. |
| Busca | [08. Busca Híbrida e Semântica](08.-Busca-Hibrida-e-Semantica) | Busca por significado e por palavra, similares visuais e filtros. |
| Rostos | [09. Reconhecimento Facial e Elenco](09.-Reconhecimento-Facial-e-Elenco) | Detecção e agrupamento local, rotulação, fusão e caixas manuais. |
| Áudio | [10. Áudio: Diagnóstico e Restauração](10.-Audio-Diagnostico-e-Restauracao) | Diagnóstico, cadeia ao vivo, presets, IA local (DPDFNet), Auphonic, volume por pontos e Auto-Ducking. |
| Cor | [11. Cor, Grading e Transformações](11.-Cor-Grading-e-Transformacoes-Visuais) | Perfil de câmera, ajustes de cor, camada de ajuste, transformação e recorte. |
| Títulos e Legendas | [12. Titler, Legendas e Animação](12.-Titler-NLE-Legendas-e-Animacao) | Lower thirds, **assistente de legendas (`Alt+Shift+C`)**, modo karaokê, refino pela voz, **8 formatos** (`SRT`/`VTT`/`ASS`/`SRV3`/DCP/`_REVISAO.md`) e keyframes. |
| Exportação | [13. Exportação e Interoperabilidade](13.-Exportacao-e-Interoperabilidade-NLE) | OTIO, XML FCP7, EDL, render MP4 e recibo de exportação. |
| Atalhos | [14. Guia Completo de Atalhos](14.-Guia-Completo-de-Atalhos) | Todos os atalhos por perfil (CapIAu, Premiere, Resolve, Final Cut, Kdenlive). |
| Técnica | [15. Arquitetura Técnica e API REST](15.-Arquitetura-Tecnica-e-API-REST) | Camadas, banco, filas e as rotas da API. |
| Suporte | [16. Solução de Problemas e FAQ](16.-Solucao-de-Problemas-e-FAQ) | Sintomas comuns, logs e perguntas frequentes. |
| Futuro | [17. Roadmap e Guia de Contribuição](17.-Roadmap-e-Guia-de-Contribuicao) | O que está pronto, o que vem e como contribuir. |
| Glossário | [18. Glossário Visual e Terminologia](18.-Glossario-Visual-e-Terminologia) | Termos de edição, IA, rostos, áudio e intercâmbio. |
| Comece aqui | [19. Primeiros 15 Minutos e Receitas](19.-Primeiros-15-Minutos-e-Receitas) | Do primeiro clipe ao arquivo exportado, mais receitas prontas. |
| Triagem | [20. Triagem Automática e Sistema 1](20.-Triagem-Automatica-e-Sistema-1) | Como as mídias recebem um papel no projeto. Experimental, em calibração. |
| Índice | [21. Índice de Sequência](21.-Indice-de-Sequencia) | Tabela da timeline com alertas, filtros, lote, To-Do e CSV. |
| Agentes | [22. Agente de IA, MCP e WebMCP](22.-Agente-IA-MCP-e-WebMCP) | Chat do editor e como ligar Claude Code, Cursor ou Gemini CLI ao Talho. |

---

## Fluxo rápido

![Fluxo rápido do CapIAu-Talho](images/quickstart-workflow.svg)

1. **Ingestão:** coloque vídeos, áudios ou fotos na pasta `watch/` (eles são copiados para o acervo e saem da pasta) ou vincule uma pasta ou HD externo no lugar, sem copiar.
2. **Indexação:** no menu **Importar**, clique em **Escanear a pasta watch/**. O Talho lê os metadados, gera proxies leves e indexa as imagens.
3. **Transcrição:** selecione uma entrevista e clique em **Transcrever Áudio (ASR)**. As falas aparecem separadas por pessoa, palavra a palavra.
4. **Montagem:** selecione trechos do texto e use **Inserir na Timeline**, ou marque `I` e `O` no Source e use os botões de inserir e sobrescrever.
5. **Exportação:** clique em **Exportar Timeline** e escolha `.otio` (Kdenlive 25.04+), `.xml` (Premiere e Resolve) ou `.edl`.

Passo a passo completo em [19. Primeiros 15 Minutos e Receitas](19.-Primeiros-15-Minutos-e-Receitas).

---

## Para onde exportar

| Programa | Formato | Mídias | Guia |
| :--- | :--- | :--- | :--- |
| **Kdenlive (25.04+)** | `.otio` (OpenTimelineIO) | Originais ou proxies | [13](13.-Exportacao-e-Interoperabilidade-NLE) |
| **Adobe Premiere Pro** | `.xml` (Final Cut Pro 7 XML) | Religa pelos caminhos | [13](13.-Exportacao-e-Interoperabilidade-NLE) |
| **DaVinci Resolve** | `.xml` ou `.otio` | Religa pelo timecode | [13](13.-Exportacao-e-Interoperabilidade-NLE) |
| **Final Cut Pro X** | Não há FCPXML; o `.xml` é FCP7 e precisa de conversor, ou use a EDL | Manual | [13](13.-Exportacao-e-Interoperabilidade-NLE) |
| **Qualquer editor** | `.edl` (CMX 3600), só uma pista de vídeo (as pistas são achatadas) | Manual | [13](13.-Exportacao-e-Interoperabilidade-NLE) |
| **Render direto** | `.mp4` (H.264 e AAC), com recibo `.receipt.json` | Render local com FFmpeg | [13](13.-Exportacao-e-Interoperabilidade-NLE) |
| **Legendas e Acessibilidade** | `.srt`, `.vtt`, `.ass`, `.srv3` (YouTube), DCP (`_DCP24.srt`, `_SMPTE.xml`, `_Interop.xml`), CC/LSE e `_REVISAO.md` | Geradas no servidor (`4B`) | [12](12.-Titler-NLE-Legendas-e-Animacao) |
