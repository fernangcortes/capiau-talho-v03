/* =============================================================================
   CapIAu-Talho — site de apresentação
   plano.js: dados didáticos e interatividade do Plano Vivo (Estágios 0 a 7):
   - Seletor de lente global (Completa · Montador · Programador)
   - Mapa interativo de dependências em 4 pistas estilo timeline NLE
   - Diário de obra (Planejado × Realizado × Mudanças pelo caminho em 0A–2A e 3A)
   - Raio-X completo das 44 frentes (0A–7D) com esquemas SVG e código com tooltips
   - Tradutor de tecniquês filtrável
   ========================================================================== */
(() => {
    "use strict";

    const TRACKS = [
        { id: "v1", code: "V1", name: "Mesa & Clones", sub: "UI, abas e timeline", tone: "cyan" },
        { id: "v2", code: "V2", name: "Player, Som & Render", sub: "Paridade e navegador", tone: "emerald" },
        { id: "a1", code: "A1", name: "Banco, Segurança & MCP", sub: "Token, sync e 5 IAs", tone: "violet" },
        { id: "a2", code: "A2", name: "Cor, Busca, OCR & IA", sub: "Acervo e decisão", tone: "amber" },
    ];

    const DIARY = [
        {
            id: "0A",
            title: "Estágio 0A — Quick Wins UI/NLE + Color Labels",
            status: "done",
            statusLabel: "✅ Concluído",
            commits: "ae252e0 · a59fc02",
            planned: "Corrigir arraste manual das alças no Player, abrir Inspetor pelo botão da Sequência, travar Crop em ≤90%, ajustar Drag & Dock e entregar a Task 22 (8 cores nos clipes) mais controle de densidade (--space-scale).",
            delivered: "Todos os ajustes de UI/alças/Crop/Dock entregues, FPS/resolução salvos no histórico de Desfazer, eliminação de bloco triplicado de auto-config do 1º clipe, Task 22 concluída com autotestes (autoteste_color_labels.mjs e autoteste_transform_overlay_manual_ctrl.mjs).",
            changed: "Ao testar a Task 22, descobriu-se que o submenu de cores cortava na borda inferior em clipes baixos — corrigido no commit extra a59fc02. Já o controle --space-scale foi adiado de propósito para virar um simulador HTML próprio (espacamento-space-scale.html) e evitar retrabalho visual.",
        },
        {
            id: "0B",
            title: "Estágio 0B — Quick Wins Render & Paridade Fila 0",
            status: "done",
            statusLabel: "✅ Concluído",
            commits: "9972298 · ead9c01 · 4b5c023 · dbfddf3 · 945b843",
            planned: "Igualar EQ e ganho mono no FFmpeg (Frente A E0), corrigir perda de 1 quadro no export, implementar Dip to White no grafo de vídeo, alinhar desfoque de clipe aos títulos, suportar velocidade no OTIO e alinhar a curva 'bezier'.",
            delivered: "EQ com width exato de WebAudio + compensação -3 dB em mono, eof_action=pass preservando o último frame, ramo dedicado video_dip_white, gblur com FATOR_SIGMA_DESFOQUE = 1.05 (steps=4) e LinearTimeWarp no otio_export.py.",
            changed: "A decisão entre implementar a curva 'bezier' real ou padronizar os testes em 's_curve' foi separada em um comparador visual interativo (curvas-bezier-vs-s-curve.html) antes de mexermos na Frente F e nos testes de regressão.",
        },
        {
            id: "0C",
            title: "Estágio 0C — Higiene Operacional, Segurança Básica & Schema",
            status: "done",
            statusLabel: "✅ Concluído",
            commits: "44077f0 · 1c4848a · 8cc01fa · 2e57224 · a1dc7b2",
            planned: "Fechar CORS local, tirar --reload automático do padrão, escapar HTML contra XSS, adicionar face.embedding no schema, limpar chaves mortas de configuração e alinhar dependências/wiki.",
            delivered: "CORS restrito, --reload isolado sob -Dev, XSS blindado em chat.js e timelineInteraction.js (SEC-03), coluna face.embedding no CREATE TABLE, preflight real de Edge/Chrome, hardware.ai_device conectado, requirements.txt completo e docs/wiki sincronizadas.",
            changed: "Durante a limpeza de chaves antigas, a auditoria provou que assemblyai_key, deepgram_key e auphonic_key têm leitores reais no código — por isso foram preservadas em vez de apagadas às cegas.",
        },
        {
            id: "1A",
            title: "Estágio 1A — Estado da Timeline por Instância + Fachada Proxy",
            status: "done",
            statusLabel: "✅ Concluído",
            commits: "5e05296 · d2a3437",
            planned: "Extrair uma classe de estado por sequência (TimelineSequenceState) para destravar as abas de timeline (Task 25) sem quebrar o editor inteiro.",
            delivered: "TimelineSequenceState, TimelineSequenceManager (SEQUENCE_MANAGER) e fachada Proxy transparente (TIMELINE_STATE e TIMELINE_HISTORY) preservando todas as 1.555 referências em 21 arquivos e todos os autotestes + novo autoteste_timeline_sequence_state.mjs.",
            changed: "Com a nova diretriz do usuário para permitir que a IA edite diretamente em timelines 'clone' (múltiplas sequências fantasmas), o 1A já nasceu com suporte a ghostTrack, histórico isolado por instância e protótipo visual dedicado (timeline-clone-ia.html).",
        },
        {
            id: "1B",
            title: "Estágio 1B — Saneamento Crítico de Segurança & Banco",
            status: "done",
            statusLabel: "✅ Concluído",
            commits: "98656c7 · 5561def · d4957d1 · 4678990 · 6b17c9c",
            planned: "Trocar eval() do ffprobe, remover hardcodes F:/, corrigir sync.py, versionar schema SQLite e colocar autenticação local + proteção contra zip-bomb e path traversal.",
            delivered: "Guardas configuráveis em src/core/storage_guards.py, schema versionado (PRAGMA user_version) + backup consistente em WAL (src/db/backup.py), sync.py cobrindo todas as 30 tabelas + v2 + proxy_photo_ + outbox Qdrant, e token Bearer local + limites de upload em src/api/security.py.",
            changed: "A auditoria revelou que o arquivo 'src/services/task_manager.py' citado em planos antigos não existe no projeto (o real é src/core/tasks.py). Além disso, corrigimos o sync.py para parar de mutar hashes com prefixo '_imp_' e copiar os arquivos físicos antes do commit.",
        },
        {
            id: "1C",
            title: "Estágio 1C — Rede de Segurança de Render & Navegador Único",
            status: "done",
            statusLabel: "✅ Concluído",
            commits: "11efef5 · 3fe1d6b · 916cf27 · da91a0c",
            planned: "Criar navegador headless centralizado em 127.0.0.1 (Frente D1 E0–E3), montar suíte de regressão de render sem perdas (Frente B Nível 1 com ffv1) e registrar Video Receipts por exportação.",
            delivered: "Frente D1 E0–E3 completa (src/navegador/ em 127.0.0.1 + migração bit-a-bit de titulos.py/execucao.py/fidelidade.py com abort imediato no cancelamento e diagnostico_barato em 16,24 ms); Video Receipts em src/export/video_render/recibo.py (<destino>.receipt.json + GET /api/timeline/{id}/render/ultimo); e suíte tests/render_regressao/ (FFV1 + PCM s16le, mídias sintéticas com código de barras 11 bits, oráculos NumPy e 18 cenários Nível 1).",
            changed: "A entrega foi fatiada em 4 commits verificados, comprovou paridade bit-a-bit dos títulos contra o legado (ImageChops.difference == None), contornou proxies locais com --proxy-bypass-list=127.0.0.1;localhost;<-loopback>, e isolou 2 divergências já conhecidas (REVERSO_UM_QUADRO para o 2C e HD_SEM_ETIQUETA_BT709 para o 4A) via @pytest.mark.xfail(strict=True) para manter a suíte 100% verde como guarda-costas do render.",
        },
        {
            id: "2A",
            title: "Estágio 2A — Índice de Sequência (Sequence Index)",
            status: "done",
            statusLabel: "✅ Concluído",
            commits: "2cac41f",
            planned: "Criar nova aba nativa somente leitura sobre a fachada TIMELINE_STATE (1A) listando clipes, mídias offline, flash frames, transições, trilhas mutadas e marcadores, com filtros, salto direto ao corte e exportação CSV.",
            delivered: "Módulo src/ui/js/sequenceIndex.js integrado como aba nativa 'Índice' (tabpanel-index) em dockModel.js, tabPanels.js e workspaceManager.js; tabela com busca textual, chips de resumo e filtros combinados (categoria/alerta, pista e rótulo de cor), badges automáticos (OFFLINE, FLASH <=5f, MUTADO/OCULTA, DESAT., SYNC ±Nf), modo Seguir agulha, destaque em janela própria, layout responsivo @container seq-index e exportação CSV UTF-8 BOM + suíte autoteste_sequence_index.mjs.",
            changed: "O painel foi além da listagem básica prevista: incluiu detecção de dessincronia A/V via getClipSyncStatus(), diferenciação entre trilha mutada/oculta e clipe desativado, limiar prático de 5 quadros para flash frames, acompanhamento da agulha em tempo real (Seguir agulha) e atualização das contagens de abas nativas nos testes de dock.",
        },
        {
            id: "2C",
            title: "Estágio 2C — Paridade de Viewport, Multi-Track & Reverso",
            status: "done",
            statusLabel: "✅ Concluído",
            commits: "0fbef6a · 1aa393e · b4d30b5 · 069843a · 712f51f",
            planned: "Corrigir Defeito #8 (compor todas as pistas de vídeo visíveis no Program sem esconder a pista do meio), fechar o Defeito #6 (divergência de 1 quadro no reverso), consolidar computeContentRect() + paridade de Crop em modo fit e alinhar o slider de volume #adj-volume-slider.",
            delivered: "Composição dinâmica de N pistas visíveis com pools expansíveis (_videoPool, _photoPool, _mattePool) e camadas de ajuste intermediárias em player.js/renderCache.js; alinhamento do reverso Player ↔ Export em out - 1 frame (_targetSecondsFor, oraculos.py e remoção do xfail REVERSO_UM_QUADRO); helpers computeContentRect e normalizeCropInset + filtros_crop_em_fit em geometria.py/grafo_video.py; slider #adj-volume-slider em 0–100% com clamp em timelineInteraction.js; autoteste_2c_viewport_multitrack_reverso.mjs (5/5 cenários), test_11_crop_em_fit_midia_vertical (58 passed, 1 xfailed na render_regressao) e 4 prints reais capturados no editor.",
            changed: "Além do planejado, a captura direta de prints na UI real (0 tokens de DOM) revelou e corrigiu um bug assíncrono em player.js onde _pendingSeekTarget era descartado no ramo isClipReversed quando el.seeking === true; o novo fluxo de evidência visual pré e pós 3A + 3A-web foi documentado em docs/GUIA_TESTES_EVIDENCIA_UI_E_WEBMCP.md e integrado à regra de entrega.",
        },
        {
            id: "3A",
            title: "Estágio 3A + 3A-web — MCP Multi-Harness, WebMCP & Controle ao Vivo",
            status: "done",
            statusLabel: "✅ Concluído",
            commits: "1f829cb · c928eea · 615a5a3",
            planned: "Unificar todas as ferramentas em src/tools/ (Pydantic), servir MCP Streamable HTTP (/mcp) dentro do FastAPI (sem lock do Qdrant), entregar ponte stdio_bridge.py + configs para harnesses externos e implementar WebMCP (3A-web) em src/ui/js/webmcp.js.",
            delivered: "Registro único Pydantic em src/tools/ (17 tools de chat, perfil MCP lite com 10 tools e full com 29 tools), servidor Streamable HTTP embutido (/mcp em src/mcp/server.py + src/api/routes/mcp.py + src/mcp/safety.py), ponte stdio_bridge.py em stdlib com 6 templates (Claude Code, Antigravity, Hermes Agent, Cursor, Gemini CLI e DeepSeek dsh), WebMCP client-side em webmcp.js (5 tools em paridade com webmcp_schemas.py) e ponte SSE/ACK para aba única em foco (src/mcp/ui_bridge.py + HUD + 6 tools nle_live_*).",
            changed: "Além do escopo inicial, entregamos o 6º template (dsh), a ponte SSE/ACK ao vivo (6 tools nle_live_*) e fechamos a revisão cruzada (c928eea, 615a5a3: perfil lite estrito na execução, roteamento à aba única em foco via /api/mcp/ui-focus, paginação sem salto e metadados capiau/*). Próximo passo: mergear o Trem 1 na main, rodar Gate H3 e disparar o Trem 2 (2B, 2D, 4B, 4C) para destravar o 3B (Timeline Clone) no Trem 3.",
        },
        {
            id: "H3",
            title: "Fechamento Trem 1 (4A G0–G1b) & Gate H3 (SCHEMA_VERSION = 2)",
            status: "done",
            statusLabel: "✅ Concluído",
            commits: "6005e77 · 13d5e7a · 6890ae8",
            planned: "Integrar as frentes do Trem 1 na main (3A, 2A-evid, 2C, 4A G0–G1b), limpar worktrees encerradas e executar o Gate de Schema/Contrato H3 (SCHEMA_VERSION = 2) para destravar o Trem 2.",
            delivered: "Trem 1 100% integrado na main (incluindo composição RGB gbrp e etiquetas bt709/tv de 4A G0–G1b); migração versionada 0 -> 1 -> 2 em src/db/schema.py (colunas de abas/clones em timeline, video.input_transform/proxy_transform_hash e tabela lut); CRUD update_timeline/delete_timeline em projects.py; sync.py com tabela lut excluída e remapeamento em 2 passes de parent_timeline_id; revisão 3A arquivada em docs/agentes/arquivo/revisao_3a/ e 5 worktrees do Trem 2 preparadas.",
            changed: "Os índices idx_timeline_project_tabs e idx_timeline_parent foram movidos para _migrate_v1_to_v2 (após ALTER TABLE) para suportar migração direta de bancos v0/v1, e 3 asserções estáticas de autoteste_conformacao_fit.mjs foram alinhadas às mudanças de 1A/2C/color_matte.",
        },
        {
            id: "P19",
            title: "Triagem da Pesquisa de 19/08 → 5 blocos novos (3D, 4E, 4F, 5F, 5G)",
            status: "done",
            statusLabel: "✅ Registrado no plano",
            commits: "b307a63",
            planned: "Aproveitar o que ainda importa da pesquisa de mercado de 19/08 (MAMs como CatDV, Axle.ai e Forscene, padrão PBCore, WebCodecs) conferindo cada ideia contra o código atual, registrar no Grande Plano e descartar o arquivo bruto da pesquisa, que estava desatualizado.",
            delivered: "Cinco blocos novos no Grande Plano com trem, hotspots e modelos: 4E Central de Exportação (aba própria com fila que não trava a edição e 'Adicionar à fila' no botão direito do IN/OUT), 5F Campos de Catálogo Personalizados (direitos, autorização de imagem, local), 4F Roteiro de Papel entre entrevistas, 5G Catálogo Exportável CSV + PBCore e 3D Limpeza de Fala. Plano detalhado com ponto de partida no código e perguntas em docs/planos/PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md. Todos exigem Fase 0 (pesquisa + perguntas ao usuário) antes de qualquer código.",
            changed: "Descobrimos que a edição pela transcrição de uma entrevista já existia (botão 'Inserir fala na Timeline' e seleção de palavras em panels.js), então o Roteiro de Papel ficou só com o que falta: juntar várias entrevistas. Também apareceu a regra da casa que proíbe cortar silêncio e hesitação automaticamente (audio_cloud.py), e a Limpeza de Fala foi desenhada para só propor cortes. WebCodecs, Jina CLIP v2, Grounding DINO/Florence-2 e EBUCore ficaram registrados como adiados ou descartados.",
        },
        {
            id: "2B",
            title: "Estágio 2B — Áudio Completo com Paridade & Recuperação com IA Local (DPDFNet)",
            status: "done",
            statusLabel: "✅ Concluído na main · T4 backend a6b92eb · H1/H2 revisadas",
            commits: "d3f6d9b..2aabd37 · merge 4d0f65e · T4 backend a6b92eb",
            planned: "Extrair audioCadeia.js (Frente A Etapa 1), ligar VU Meter estéreo ao vivo (Task 19), implementar render WebAudio offline via src/navegador/ com null tests (Frente A Etapas 2–5), entregar borracha editável, ducking e nivelador (Frente F / Tasks 20–21), trava anti-denoise e tratamento por IA local confiável.",
            delivered: "Entregue na main (merge 4d0f65e): audioCadeia.js + VU Meter estéreo retrátil #program-audio-meter; render offline WebAudio com null-test 0.0; borracha NLE (Ctrl +, ajuste fino, Shift trava eixo, Alt contínuo, pílula na camada superior) + papel Voz/Música/SFX + Auto-Ducking por botão direito e nivelador RMS; trava CATEGORIAS_SEM_FALA; e Recuperação de Áudio com IA Local offline (DPDFNet 48 kHz via sherpa-onnx) em Tratamento (gera arquivo) com sliders de Força (6–18 dB / Remover limite), Mistura Original ↔ IA (0–100%), Loudness alvo (-24..-12 LUFS + atalhos -23 TV / -16 Web / -14 YT), Teto (-3..-0,5 dBTP), botão liga/desliga Explicações persistido no navegador, rota GET /api/audio/denoise/status e propagação de detail HTTP 400. Validado no app real com timeline de teste no Making of Monstro.",
            changed: "FFmpeg 8 exigiu soma em árvore balanceada (_somar_balanceado) e -/filter_complex; o bug inicial em 'Resgate estourado com IA' (HTTP 400 genérico + alinhamento de Loudness) foi corrigido junto com a instalação/validação do DPDFNet 48 kHz local e dos sliders explicados com toggle ligar/desligar. Na revisão cruzada T4 (20/12/2026), o lote backend sem conflito com o 4B foi corrigido em a6b92eb (broadcast mono em mix < 1.0 e AttributeError/TypeError no audio_denoise.py, dreno assíncrono de stderr + -v error -nostats no cadeia_audio.py, compatibilidade de _ducking_desatualizado com snapshot JS e defaults/filtro de pistas mudas em fidelidade.py, ordem fechar() antes de _limpar(tmpdir_audio) em execucao.py e erro/timeout do FFmpeg sem HTTP 500 em audio_automacao.py, com 7 testes em tests/test_revisao_2b_t4.py). As 5 pendências em H1/H2 foram fechadas em 7139d65 (30/12/2026) e revisadas em 989923a (31/12/2026): gate preso na topologia ao vivo (player.js/audioCadeia.js), vazamento de nós WebAudio ao descartar pista (player.js), nivelador RMS com speed/reverse/modo 'subir', require_local_auth + getAuthHeaders nas rotas POST de áudio e opção forcar_denoise na UI (além de higiene menor e 2B-idx no Trem 3).",
        },
        {
            id: "TRI",
            title: "Áudio por camadas, Rodada de Triagem com relatório e Verificador do Jev (preparação do 6D)",
            status: "done",
            statusLabel: "✅ Concluído na main · rodada grande fica no 6D",
            commits: "e12e23e · f86c6e4 · e1f8135 · ebf7df9 · a14214b · d97d4c4 · 306832a · 0c37baa",
            planned: "Retomar a reorganização das análises: reconhecer material de áudio e tirá-lo da visão (camada 1), classificar o tipo de som localmente (camada 2), montar a rodada só de triagem com custo mostrado antes e calibrar a triagem com revisão humana.",
            delivered: "Coluna video.natureza (sem imagem ou imagem parada = áudio, fora da visão); classificador local PANNs Cnn10 de 25 MB (trilha, depoimento, locução, efeito, ambiente, room tone) e só fala vai ao ASR; scripts/triagem_rodada.py (piloto espalhado pela duração, teto de gasto, gasto real pela OpenRouter); relatório HTML de revisão com vídeo, falas clicáveis, votos da Laya e do Jev e revisão exportável em JSON; triagem com probabilidade por categoria; nomes corrigidos pela grafia do cadastro; e scripts/jev_verificar.py com o Jev como verificador da categoria (confirma / contradiz / insuficiente), TypeSafe como padrão e OpenRouter como opção. Pilotos de 20 clipes a US$ 0,02 cada.",
            changed: "A confiança declarada pela triagem não separou casos difíceis, nem com a distribuição; o melhor sinal foi o verificador do Jev, que contradisse 5 clipes, entre eles os 3 que mudaram de categoria entre as duas rodadas. A chave do TypeSafe salva nas Configurações é recusada (só a do .env funciona). A rodada dos ~506 vídeos, a revisão do piloto e a calibração do áudio com exemplos reais ficaram como pré-requisitos no 6D.",
        },
        {
            id: "2D",
            title: "Estágio 2D — Múltiplas Timelines em Abas & Clone Isolado (IA) (Task 25)",
            status: "done",
            statusLabel: "✅ Concluído na main · Revisão T4 integrada",
            commits: "23e464d..25b7e69 · 0d00038 · 4fc8ecf · merge 8afde06 · T4 cd6e9a2 / e19ff33 / ba7ad7d / c9c2eed",
            planned: "Sobre o TimelineSequenceState (1A) e o schema v2 (Gate H3): várias sequências por projeto em abas, autosave isolado por aba, cache de render separado por sequence_id e a base dos clones em que a IA vai editar no 3B.",
            delivered: "Barra de abas de sequência acima da timeline: nova (+ ou Ctrl+Alt+N), trocar (Ctrl+Alt+[ / ]), renomear com duplo clique, salvar (Ctrl+S, bolinha de não salvo), salvar como nova versão, duplicar, fechar (Ctrl+Alt+W, sempre fica uma sequência comum), excluir do banco e abrir sequências salvas. Abas abertas, ordem e aba ativa voltam ao reabrir o projeto, com recuperação de rascunho. Copiar e colar entre abas com transitionId refeito, pistas sem colisão, conversão de fps e desfazer atômico. Clone isolado (IA): cópia com kind ai_clone e parent_timeline_id, selo IA na aba, para experimentar sem risco hoje e para a IA/MCP editar no 3B. A barra de abas é retrátil (seta ou duplo clique no vazio, linha ciano de 4px, estado salvo).",
            changed: "Na junção com a main (2B) o roteiro no editor real achou um áudio fantasma: migrateCutsToAV criava áudio na A1 para clipe colado sem par e para geradores (fundo de cor, ajuste, texto) ao reabrir a aba. Corrigido em 0d00038 com autoteste próprio. A barra retrátil (4fc8ecf) entrou a pedido, e o duplo clique no vazio da barra passou a recolher a própria barra em vez do cabeçalho da timeline. A revisão T4 de 18/12/2026 foi integrada na main em 19/12/2026 (saves concorrentes e rascunhos cd6e9a2, clipboard/transições/pistas e19ff33, autenticação/sincronização da API ba7ad7d e botão Salvar do export c9c2eed), restando apenas 2 pendências menores anotadas em a95b887 (4 rotas de escrita ainda sem Bearer e ordem vertical de pistas novas ao colar).",
        },
        {
            id: "DOC",
            title: "Documentação de dez/2026 — README, Wiki (22 páginas), Manual e Pesquisa do Sistema 1",
            status: "done",
            statusLabel: "✅ Concluído na main",
            commits: "c7da1ee · a6df36c · 34406a5 · 3006394 · 6d284a4 · 7ad0d37 · 0032272 · a9e09d6 · cd04bcf · e3c6f24 · fb159ff · a3bf820",
            planned: "Fora do plano, a pedido: atualizar o README (com o site na página do GitHub e na descrição do repositório), revisar a wiki inteira com agentes Haiku conferindo cada afirmação no código e listar os outros documentos desatualizados.",
            delivered: "README reescrito com badges do site e da wiki, recursos por status e segurança real; descrição, site e tópicos do repositório no GitHub; wiki revisada nas 22 páginas, com três novas (20 Triagem Automática e Sistema 1, 21 Índice de Sequência, 22 Agente de IA, MCP e WebMCP), Home e Sidebar refeitas; Manual com novidades de dez/2026, áudio (medidor, volume por pontos, Auto-Ducking, IA local), Índice de Sequência e agentes MCP; gerador da referência das 164 configurações; fase final obrigatória de documentação depois do merge (Grande Plano 6.5, AGENTS.md e regra de entrega); pesquisa inicial dos motores de decisão no estilo do Jev de 2026; textos e dicas do código que não batiam com o comportamento corrigidos.",
            changed: "A revisão achou que a pasta watch/ copia e apaga o original (a documentação dizia que nada era copiado), que a rota de decisões da OpenRouter usada pelo Jev mudou em 15/12 e que o plano de rostos trocaria o SFace em vez de somar motores: virou diretriz no 5E manter o SFace para CPU fraca. Mínimo de amostras de rosto unificado em 3. Ficaram anotados no plano: rotas de escrita sem token nem checagem de Host/Origin, testes de triagem quebrados (duplicate column embedding — resolvido em 88b8d17), formatos de ingestão a ampliar e as regras de auditoria do Sistema 1 sem uso.",
        },
        {
            id: "4A",
            title: "Estágio 4A — Cor Técnica Unificada (G2a–G2c, RAW CR2 e 4A-idx)",
            status: "done",
            statusLabel: "✅ Concluído na main · Revisão T4 OK",
            commits: "6005e77 · 588d9a4 · fd93a24 · merge 56115a8 · docs 45d5e53",
            planned: "Fechar G2a–G2c sobre o schema v2 (Gate H3): sondar filtros de cor do FFmpeg (capacidades.py), usar uma única função filtro_entrada para converter HDR→SDR no proxy 720p e no master sem converter duas vezes, desligar auto-brilho nas fotos RAW (.CR2) e acender os selos de cor no Índice (4A-idx).",
            delivered: "Sondagem de capacidades do FFmpeg (GET /api/cor/capacidades, recusa master com FILTRO_AUSENTE e avisa no rascunho); src/color/transformacao.py::filtro_entrada convertendo HLG/PQ para SDR Rec.709 com tonemap mobius (param=0.5, pico 1000/203), hash assado em video.proxy_transform_hash (?v=<hash>), fallback ao original quando proxy está desatualizado e rotas GET/PUT /api/video/{id}/cor* + POST /api/video/{id}/proxy/regenerar (com guarda 409 e cancelamento); revelação única revelar_raw para fotos .CR2 (color.raw_auto_bright padrão False + scripts/revelar_fotos_raw.py); e selos HDR→SDR / PROXY ANTIGO / HDR SEM CONVERSÃO / LOG SEM COR com ações diretas no Índice. Validado com IMG_2367.MOV (HLG real, PSNR proxy×master 39,57 dB) e IMG_2826.CR2.",
            changed: "A revisão T4 pegou um bug crítico em src/api/routes/media.py: cor_estado_proxy havia sido inserido entre o if e o else do S3 em list_videos, zerando proxy_path para None em todo vídeo SDR comum. Corrigido com teste de regressão em test_cor_transformacao_entrada.py, além de guarda 409 contra regeneração concorrente, registro do processo FFmpeg para cancelamento e recarga automática do Índice após concluir proxy_cor.",
        },
        {
            id: "4C",
            title: "Estágio 4C — Parakeet TDT v3 Local, Alinhamento Forçado PT-BR e 4C-idx",
            status: "done",
            statusLabel: "✅ Concluído na main · rev. T4 8f76089 · M5/M9 6df44f0 · H4 0808d66",
            commits: "470bc9e · merge ea752a2 · docs d178af0 · rev. T4 8f76089 · M5/M9 6df44f0 · H4 0808d66",
            planned: "Entregar motor local nvidia_parakeet em subprocesso isolado (sherpa_worker.py), revisão fixa com SHA-256 e créditos CC-BY-4.0, gate PT-BR M1..M14, alinhamento forçado PT-BR em 2 níveis (Opção A), destino único transcript × dialogue_utterance e badge FALA SOBREPOSTA no Índice (4C-idx).",
            delivered: "sherpa_worker.py + sherpa_palavras.py (janelas 25 s ±4 s + remendo de lacunas), catálogo com revisão/SHA-256/CC-BY-4.0 (modelos_locais.py + modelosLocais.js + CREDITOS_TERCEIROS.md), alinhamento.py (Nível 1 lcs_energia −96,1% erro médio na edição; Nível 2 wav2vec2_ctc_ptbr opcional sob demanda), rota POST /api/video/{id}/transcript/realign, sync_dialogue_utterances com is_overlapping (sem duplicar dialogue_word e sem mexer no schema), badge âmbar FALA SOBREPOSTA em sequenceIndex.js, extensão de asr_comparar.py (S/D/I, LCS tempo, --gabarito, --silencio) e docs/MEDICAO_PARAKEET.md. Na revisão T4 (8f76089, lote sem conflito + tests/test_revisao_4c_t4.py): corrigido TypeError em pontuação após duration=0, partição de emendar_trecho, validação de arquivos/API privada no worker, returncode/pico_ram_mb, revisão estrita/pesos em modelos_locais.py, quebra de dialogue_utterance por is_overlapping + sweep-line e edit_dialogue_segment preservando outros falantes, Viterbi vetorizado/repetições/anti-OOM e cache CTC. Bancada HTML interativa (scripts/gerar_teste_humano_4c.py, 6df44f0) + M5/M9 oficiais: bastidor 24 kbps fez 17/30 limpas (acima de whisper_turbo 14/30) e 3 entrevistas limpas 128 kbps (#8/#16/#18) marcaram 6,6% / 11,8% / 15,2% vs AssemblyAI.",
            changed: "A sonda no sherpa-onnx 1.13.8 revelou que OfflineRecognizer.from_transducer fixa feature_dim=80 e normalize_samples=True, zerando áudios [-1, 1]; resolvido montando OfflineRecognizerConfig com feature_dim=128 e normalize_samples=False. Janelas ajustadas para 25 s (mitigando bug #4509 do encoder int8) com remendo leve de lacunas já incluído. Como fa-models exige sherpa-onnx v2.0.3+ (quebrando o pin do denoise) e não tem pacote PT-BR pronto, adotamos a Opção A em src/transcription/alinhamento.py. Pendências H4/H5 da revisão T4 (narrative.py, sequenceIndex.js, settings_registry.py, api.js, library.js) aguardam merge do 4B.",
        },
        {
            id: "4B",
            title: "Estágio 4B — Legendas Profissionais, Karaokê, Auditoria de Voz e 4B-idx",
            status: "done",
            statusLabel: "✅ Concluído na main · Revisão T4 lotes 1–4 OK",
            commits: "merge 9785ae5 · T4 lotes 1–4: cbf3e56 · c69bf58 · e57c55f · 8d71629",
            planned: "Frente C (E0–E9): legendas no padrão de cinema/streaming (42×2, 17 cps, 5/6–7 s), karaokê palavra a palavra com a tipografia do player, trava contra palavras inventadas no silêncio, exportação pelo servidor (matando o gerador JS solto em panels.js) e o gancho 4B-idx no Índice.",
            delivered: "Assistente Gerar legendas (Alt+Shift+C) com prévia ao vivo, modo clássico e karaokê via src/navegador/, IN–OUT, escolha de pistas e regeneração preservando legendas editadas e falas paralelas/CC; agrupamento com snap a cortes, desvio de GC e janela de Libras (posY -42 arrastável no monitor), diálogo com travessão e opção legendas.descartar_migalhas_corte; auditoria e refino de voz em decodificação única PCM (scipy.signal butter/sosfilt, POST /api/legendas/fonte com require_local_auth, speaker_id/tocados em refino_tempos.py, FILTRO_AUDIO_NO_RELOGIO_DO_ARQUIVO e alucinacao.py); exportação server-side em 8 formatos (SRT, VTT com por_palavra, ASS com variantes/topo/escape seguro, SRV3 YouTube, DCP SRT/SMPTE/Interop XML, CC/LSE, _REVISAO.md e SRT ao lado de OTIO/XML); 24 configurações legendas.*; 3 ferramentas MCP (get/update/export_sequence_subtitles; lite=11, full=32); aba/filtro Legendas no Índice (4B-idx) com selos CPS, 42×2, PISCA CORTE, ÓRFÃ e clique em ESCUTAR/CONFIRMAR/REVISADO (1 Ctrl+Z); e cenários 21–23 em tests/render_regressao/.",
            changed: "A revisão do Claude Code (18/12) e o teste manual (20/12, timelines 69 e 70) foram seguidos pela revisão cruzada T4 em 4 lotes aprovados e verificados visualmente no Antigravity: Lote 1 (cbf3e56: regenMode, speed, falas paralelas, realocação oposta, migalhas); Lote 2 (c69bf58: geometria topo posY -42, legenda desativada oculta no monitor, máscara de desfoque, clique em revisão no Índice e aviso de não salvo no export); Lote 3 (e57c55f: ASS por variante/topo/escape seguro, VTT por palavra CC, _REVISAO.md e MCP no-op/pista travada/lado oposto); Lote 4 (8d71629: refino respeitando speaker_id e tocados, FILTRO_AUDIO_NO_RELOGIO_DO_ARQUIVO, require_local_auth + decodificação única PCM 2×→1× FFmpeg e cenários 21–23 com receipts). Integrado na main em 9785ae5 (Trem 2 encerrado; 4G.3 destravado).",
        },
        {
            id: "TEMAS",
            title: "Correção fora do plano — Temas: encaixar só a mídia analisada (21/12/2026)",
            status: "done",
            statusLabel: "✅ Na main (revisão cruzada dispensada pelo usuário)",
            commits: "9a826eb",
            planned: "Não estava no plano: durante a reanálise completa do Making of Monstro, cada vídeo gastava ~250 s fixos depois da visão, até vídeo sem nenhum quadro. A ideia era medir o processo rodando (py-spy) e corrigir a causa no app.",
            delivered: "assign_media_to_themes coletava os itens do projeto inteiro (uma consulta ao Qdrant embutido por vídeo de b-roll, cada uma varrendo a coleção) para filtrar uma única mídia: ~417 s por vídeo ou foto no projeto 2, com 524 b-rolls. _collect_project_items (src/nlp/theme_engine.py) agora aceita video_id/photo_id e filtra na fonte: coleta em 0,01–2 s, resultado idêntico em 11 casos reais (entrevistas, b-roll, fotos) numa cópia do banco, e teste novo tests/test_theme_coleta_filtrada.py (3 casos).",
            changed: "O custo era maior nas fotos: a análise de cada foto também chama essa atribuição, então cada uma pagava ~7 min só nessa etapa. Ficaram anotados, sem corrigir: semantic.py ainda devolve no máximo 100 quadros por vídeo (deixa incompletos nos temas os vídeos mais longos, segue no 5A) e tests/test_ordem_analises.py continua quebrando na preparação (coluna face.embedding duplicada; com a linha removida, 58 testes passam — resolvido em 88b8d17).",
        },
        {
            id: "MOVIMENTO",
            title: "Adiantado fora do plano — Movimento de câmera calibrado com gabarito real (21/12/2026)",
            status: "done",
            statusLabel: "✅ Na main (revisão cruzada dispensada pelo usuário)",
            commits: "f4b3fd7",
            planned: "Não estava no plano: na reanálise do Making of Monstro o movimento de câmera não era medido (a opção vem desligada) e a regra antiga, testada em 120 trechos, chamava 52% de 'andando' e qualquer pan na mão de 'chicote'. A ideia era calibrar com o autor antes de rodar no acervo.",
            delivered: "Duas páginas de marcação com clipes em loop: 40 trechos para ajustar e 30 de outros vídeos para validar. classify_motion (src/vision/segmentation.py) virou motion_signals + classify_motion_signals, com 4 rótulos: estável (tripé ou mão firme), na mão, provável deslocamento e provável REC sem querer (caótico). Validação: 23/29 contra 7/29 da regra antiga. O 2º quadro do par passou a ser lido adiante, sem novo seek (metade do tempo, mesmos rótulos). Nova configuração segment.motion_max_pairs (padrão 10, até 60) para máquinas mais fortes. 13 testes novos com o gabarito em números.",
            changed: "As observações do autor mostraram que um rótulo por trecho perde a sequência interna (estável, depois pan, depois zoom): direção do pan (8/14) e zoom (5 falsos) ficaram de fora, para o bloco 5H numa máquina melhor, com rótulo por janela curta. Também apareceu REC invertido com a câmera parada, que o movimento sozinho não acha. Princípio registrado: o Talho roda sem GPU, mas em máquina melhor oferece ajustes para usar todo o potencial dela.",
        },
        {
            id: "MODELOS",
            title: "Correção fora do plano — Modelo aposentado e raciocínio do DeepSeek (21/12/2026)",
            status: "done",
            statusLabel: "✅ Na main (revisão cruzada dispensada pelo usuário)",
            commits: "b5a3a1e · a0611eb",
            planned: "Não estava no plano: na reanálise do Making of Monstro, 54 reescritas de descrição esgotaram as tentativas no DeepSeek. A ideia era descobrir a causa e trocar a reserva, que apontava para um modelo antigo.",
            delivered: "O Gemini 2.5 Flash saiu da OpenRouter (erro 404) e foi aposentado: a visão usa o Gemini 3.1 Flash Lite, a reserva de texto usa o 3.5 Flash Lite, e quem tinha o modelo antigo salvo passa sozinho para o substituto. Nova configuração de raciocínio em resumos e reescritas, desligado por padrão no DeepSeek: 12 de 12 reescritas válidas, de 7,4 s para 2,1 s e cerca de 8 vezes mais barato. Teste novo tests/test_modelos_aposentados.py.",
            changed: "A visão do app principal também dependia do modelo morto. O nível 'baixo' quase não economiza no DeepSeek, e o Claude Sonnet 5.5 recusa raciocínio desligado (vai em 'baixo'). Ficaram para depois: ligação direta com o Gemini e modo lote (6A), e os objetos marcados em excesso pela visão ('Lente 33mm' em 1.303 quadros da reanálise).",
        },
        {
            id: "VOLUME",
            title: "Adiantado fora do plano — Volume do clipe até +15 dB (22/12/2026)",
            status: "done",
            statusLabel: "✅ Na main · falta o teste de ouvido do autor",
            commits: "eecb4b0 · merge 3424769",
            planned: "Veio da lista de ferramentas que a importação de timelines mostrou faltar: arquivos de outros editores traziam clipes a +13 dB, e o volume do clipe parava em 0 dB. A ideia era deixar o clipe passar de 0 dB com o mesmo som no player e no vídeo exportado.",
            delivered: "O controle Nível mostra dB, vai até +15, gruda no 0 e volta a ele com duplo clique; o clipe reforçado ganha etiqueta na timeline. O teto é o mesmo em JS e Python, garantido por teste. Com ruído constante, player e MP4 ficaram a no máximo 0,10 dB um do outro em −6, 0, +6 e +13 dB, com fade, automação e cruzamento. O player ganhou um limitador igual ao do export (audioLimitadorWorklet.js), ligado só quando há clipe acima de 0 dB. Projeto sem reforço exporta áudio idêntico ao de antes.",
            changed: "O FFmpeg fazia degraus de até 2 dB em fades e cruzamentos com reforço; o passo ficou mais fino só nesse caso. Rascunhos de agosto salvos em 200% subiriam 6 dB: o autor mandou apagá-los, junto com as timelines de menos de 6 clipes (33 no total, com backup). Ficaram anotados, sem corrigir: num cruzamento com fala real, meio segundo divergiu 5,8 dB, provavelmente por atraso do segundo clipe no player; e timelines antigas podem tocar corte seco no player e cruzar só no export.",
        },
        {
            id: "IMPORTAR",
            title: "Adiantado fora do plano — Abrir e importar timeline de outros editores (22/12/2026)",
            status: "done",
            statusLabel: "✅ Na main",
            commits: "bb0792b · 2c89165 · f1a85dd · 82aa2e1 · d690b4a · 192b560 · f188087 · 45eb372 · merge 3424769",
            planned: "Não estava no plano. O Talho já levava a timeline para outros editores, mas o caminho de volta era frágil, e o diálogo de abrir pedia o ID digitado. A ideia era trazer cortes prontos do Kdenlive, Premiere, Resolve e Final Cut, conferindo tudo antes de gravar.",
            delivered: "O painel Importar timeline lê .kdenlive direto, .otio, .xml, .fcpxml e .edl. Antes de gravar, mostra a miniatura das pistas, o que vem, o que fica de fora e a situação de cada mídia; o que falta entra como bloco offline, no lugar certo, e pode ser religado depois. Vêm cortes, pistas, transições, velocidade, volume, títulos, marcadores e legendas, conforme o que cada arquivo guarda; do .kdenlive vêm também posição, tamanho, brilho, contraste, desfoque e o zoom animado das fotos. O painel Abrir timeline ganhou busca, miniatura, renomear, duplicar e excluir, com as cópias de exportação em aba própria. Marcadores passaram a sair no .otio e no .xml.",
            changed: "Testar com 25 exportações públicas de outros editores mudou o trabalho: sequências aninhadas do Premiere chegavam vazias, clipes desligados voltavam ligados e o .xml exportado deixava vazio o clipe repetido. Tudo corrigido. O que os arquivos usam e o Talho não tem virou lista de ferramentas candidatas no plano: sequência dentro de sequência, multicam, zoom animado em vídeo e balanço de cor. O 'Text+' do Resolve chega sem o texto e entra desligado. Falta abrir no Premiere ou no Resolve um arquivo exportado com marcadores.",
        },
        {
            id: "NOMES",
            title: "Primeira parte do 4G — Nomes certos na fala, elenco antes de transcrever e ficha técnica (22/12/2026)",
            status: "wip",
            statusLabel: "🟡 Parte do 4G na main",
            commits: "88b8d17 · 6abad4a · e129a53 · b6a10e5",
            planned: "Do plano 4G: ensinar os nomes do projeto ao transcritor, corrigir sem retranscrever e importar os créditos. No Making of Monstro, a personagem Karin saía certa 1 vez e errada 85.",
            delivered: "Os nomes do cadastro vão junto com o áudio para a AssemblyAI e o Deepgram, e a fala transcrita é corrigida quando a palavra soa igual a um nome do elenco; troca que mudaria o nome fica como dúvida, sem alterar nada. A tela Preparar nomes para transcrever lê os créditos colados no próprio computador, compara com o cadastro e só grava depois da conferência. A Ficha Técnica passou a ler o cadastro do projeto. Nomear um rosto troca 'Pessoa Desconhecida' nas descrições, nos resumos e na busca.",
            changed: "A Ficha Técnica guardava a lista só na memória do navegador: sumia ao recarregar e passava de um projeto para outro. A correção de GCs mexia também em legendas e capítulos, e agora só troca palavra inteira. Uma regra antiga trocava 'Wambier', o nome certo, por 'Zambier'. Faltam do 4G: o aviso de nome suspeito nas legendas, as regras de estilo, o botão para desfazer uma correção e os nomes no Whisper e no Parakeet.",
        },
        {
            id: "BUSCA",
            title: "Adiantado fora do plano — Palavras exatas, busca por pessoa e falas longas inteiras no índice (22/12/2026)",
            status: "done",
            statusLabel: "✅ Na main",
            commits: "60da390 · fa2534f · 1193280 · 62bacfc · 25f8d52 · 8da192e · 7e3d9da",
            planned: "Não estava no plano: a busca por significado não achava falas que o autor sabia existir. A ideia era descobrir por quê e oferecer um jeito de reunir todas as vezes em que algo foi dito.",
            delivered: "Frases entre aspas listam todos os trechos em que aquilo foi dito, com o total, sem IA e sem depender do índice. O filtro Pessoas reúne rosto, falas da pessoa e falas que a citam. O modelo de busca só lê 128 tokens por vez, e nas entrevistas do Making of Monstro 54,7% do texto ficava de fora; agora as falas longas são fatiadas em pedaços que cabem inteiros. Em 200 perguntas sobre falas, o trecho certo entre os 10 primeiros subiu de 42% para 56%.",
            changed: "A fala dos B-rolls era gravada no índice com a mesma etiqueta dos quadros, e a limpeza de um apagava o outro; agora ficam separados. Trechos de roteiro apareciam como se fossem vídeo e hoje têm cartão de documento, ainda sem abrir o texto: isso virou o bloco 5J. Acervo indexado antes de 22/12 precisa rodar scripts/reindexar_falas.py uma vez.",
        },
        {
            id: "LOTE",
            title: "Adiantado fora do plano — Gemini direto no Google e trabalhos em lote (22/12/2026)",
            status: "done",
            statusLabel: "✅ Na main",
            commits: "2fa696b · 4b1cea5 · 6abad4a · a8ea7ed",
            planned: "Pedido do autor em 21/12, anotado no 6A: usar o crédito do Google AI Studio e pagar metade do preço nas análises sem pressa.",
            delivered: "Com a chave do Google cadastrada, visão, resumos e reescritas com modelos Gemini vão direto ao Google; se falhar, voltam para a OpenRouter. As fotos podem ir em lote, pela metade do preço, com resposta em até 24 h, e nada muda no projeto até você aplicar. Refazer em lote corrige um engano repetido da IA: você escreve o termo e só os quadros que o citam são refeitos. Os resumos dos vídeos também podem ir em lote.",
            changed: "O limite de fala lido por um resumo subiu de 25 mil para 200 mil letras; acima disso vai uma amostra do vídeo inteiro, e não só o começo. A primeira análise de um vídeo ainda não vai em lote. O lote da OpenRouter só aceita imagem por link público, então os quadros e as fotos usam o do Google.",
        },
        {
            id: "TEMAS-2",
            title: "Adiantado fora do plano — Temas com espaço para entrevistas e protegidos de falha (22/12/2026)",
            status: "done",
            statusLabel: "✅ Na main",
            commits: "a88ad7f · 99b5ef6 · b22f9f3 · 92f33d1",
            planned: "Não estava no plano: com um teto único de 40 grupos, quadros e fotos ocupavam quase todas as vagas, e as entrevistas ficavam sem tema.",
            delivered: "Cada origem ganhou o seu limite: 40 grupos de imagem, 20 de fala de entrevista e 10 da conversa gravada nos B-rolls, ajustáveis nas Configurações. Se a IA não der nome a algum grupo, o Talho pede de novo só os que faltaram, em até 3 rodadas; se ainda faltar, o recálculo para, os temas atuais ficam como estavam e o motivo aparece na aba Tarefas.",
            changed: "A proteção nasceu de um susto: com a chave da OpenRouter no limite de gasto, o recálculo apagava os trechos e gravava 'Tema 1', 'Tema 2' por cima dos nomes bons.",
        },
        {
            id: "FILAS",
            title: "Correção fora do plano — Lotes que não repetem trabalho e aviso do que vai para a nuvem (23/12/2026)",
            status: "done",
            statusLabel: "✅ Na main",
            commits: "b836230 · 674a96e",
            planned: "Não estava no plano: o botão Tudo, na transcrição, mandava de novo vídeos que já tinham fala gravada, e isso custa dinheiro na transcrição em nuvem.",
            delivered: "O lote pula todo vídeo que já tem fala gravada, mesmo que a imagem tenha sido analisada depois. O B-roll que foi transcrito e nunca teve a imagem analisada agora entra em Analisar Pendentes. A tela inicial diz o que fica no computador e o que sai dele, conforme o motor de transcrição escolhido.",
            changed: "Os dois enganos tinham a mesma causa: o status do vídeo guarda só a última etapa, e uma análise apagava o sinal da outra. A tela inicial dizia que a análise rodava toda nesta máquina, e não é assim: alguns quadros e as fotos sempre vão para a nuvem.",
        },
        {
            id: "FALA",
            title: "Adiantado fora do plano — O painel diz por que não há transcrição (23/12/2026)",
            status: "done",
            statusLabel: "✅ Na main",
            commits: "f9bb9f5 · cae7fea",
            planned: "Continuação da correção das filas: um vídeo sem fala e um vídeo em que a transcrição falhou ficavam iguais, e os dois voltavam sempre para a fila.",
            delivered: "O Talho guarda o resultado de cada tentativa: com fala, sem fala, sem áudio ou falhou, com o motivo e a data. Quem não tem fala sai da fila; quem falhou continua nela. O painel vazio mostra o motivo e oferece Transcrever mesmo assim ou Tentar de novo. Com o HD dos originais desligado, a transcrição usa a cópia leve, desde que ela esteja inteira.",
            changed: "Um arquivo que não abria, por exemplo com o HD desligado, passava por vídeo sem fala; agora fica como falha. A checagem que separa os mudos sem gastar nada (--so-detectar) existe só pelo terminal, ainda sem botão na tela.",
        },
        {
            id: "DEFEITOS",
            title: "Correção fora do plano — Defeitos achados gravando os vídeos (25 e 26/12/2026)",
            status: "done",
            statusLabel: "✅ Na main",
            commits: "c2a01ac · d792687 · aeec851 · d786e67 · dc7f679",
            planned: "Não estava no plano: a produção dos seis vídeos de 'O corte por dentro' usou o Talho de verdade e anotou 21 pontos, da fusão às teclas.",
            delivered: "Fechar espaço não sobrepõe mais os planos e avisa quando sobra um vão. A seta do teclado anda a agulha em vez de empurrar o plano. Slip, slide e rolling dizem por que pararam. No slip, a imagem acompanha a mão. Os temas arrumados à mão sobrevivem a um novo agrupamento e podem ser renomeados, fixados e juntados pela tela. A prévia da fusão mostra o que sai no arquivo.",
            changed: "Dos 21, 20 foram corrigidos e um não era defeito. O lado do slip foi decidido depois que Fernando conferiu num vídeo do YouTube como outros editores fazem. Cinco vídeos já prontos ficaram com falas ou telas velhas e foram corrigidos.",
        },
        {
            id: "CONFERIR",
            title: "Adiantado fora do plano — Lista 'Para conferir' no Índice (25 e 26/12/2026)",
            status: "done",
            statusLabel: "✅ Na main",
            commits: "8893bab",
            planned: "Ideia de Fernando ao comentar a página de decisões: o aviso que some da tela precisa ficar guardado em algum lugar.",
            delivered: "O Índice ganhou uma lista com os problemas que ficaram na timeline. Clicar num item leva a agulha até o ponto.",
            changed: "O pedido começou como um aviso na hora do corte e virou uma lista que se consulta depois.",
        },
        {
            id: "EXPORTA2997",
            title: "Correção fora do plano — Exportação sem quadro preto, fusão invertida e arraste mais leve (26/12/2026)",
            status: "done",
            statusLabel: "✅ Na main",
            commits: "04d1fc4 · e72d538 · 38b4c2e · 6084929",
            planned: "Continuação dos consertos: a conferência da fusão de plano invertido mostrou quadros pretos no filme exportado, e a medição das miniaturas mostrou outros pesos no arraste.",
            delivered: "No teste em 29,97 quadros por segundo, a exportação saía com 121 de 800 quadros errados, 5 deles pretos; agora nenhum. A fusão de plano invertido usa a sobra do arquivo em vez de congelar a imagem. O slip e o slide não reabrem mais o vídeo a cada movimento, e a miniatura já pronta aparece em 0,07 s, e não em 1,6 s.",
            changed: "O quadro preto não estava na lista: apareceu ao testar outra correção. As medidas são de uma cópia de teste. Falta medir o arraste no uso real e repetir a exportação com material de câmera.",
        },
        {
            id: "06c2873",
            title: "Gate H3 (v4) + Blocos 4G, mini-item 4F e 5J — Vocabulário, Inserção de Fala e Leitor de Documentos (30/12/2026)",
            status: "wip",
            statusLabel: "🟡 Na main (06c2873) · rev. T4 pendente",
            commits: "06c2873",
            planned: "Fechar o Gate H3 (SCHEMA_VERSION = 4) para destravar o restante do 4G (Vocabulário do Projeto: aviso nas legendas, desfazer, regras de estilo e Whisper/Parakeet), adiantar o mini-item 4F (inserir fala na agulha ou no fim) e entregar o 5J (Leitor de Documentos).",
            delivered: "Gate H3 (SCHEMA_VERSION = 4): production_doc.doc_type='credits', entity.realm='referencia' e colunas regra/nivel em transcript_correcao. 4G: vocabulario_do_projeto, revisão e desfazer correções (1→1 e N→1), 7 rotas /api/vocabulario/*, 4G.5 regras de estilo em fonte única JSON (src/legendas/regras_estilo.json + JS + Python + exportadores), 4G.4 Whisper initial_prompt + Parakeet hotwords opt-in (asr.parakeet_hotwords = False), 4G.3 aviso NOME_SUSPEITO nas legendas/Índice + vocabularioUI.js + realm='referencia' em Entidades, e tools MCP revisar_nomes/aplicar_correcao_nome (lite=12, full=34). Mini-item 4F: 3 modos no HUD de seleção, botão da bolha e menu de contexto (Na agulha / Ripple com Sync Lock, Sobrescrever / Overwrite, No fim), lembrando a última escolha. 5J: offsets exatos (para_idx, part_idx, char_start, char_end) no índice Qdrant, Ver mais ocorrências em documentos na busca, GET /api/docs/{doc_id} com offsets de cenas, scripts/reindexar_docs.py (622 trechos reindexados no projeto 2) e nova aba acoplável Leitor (docreader, índice de cenas auto-recolhível em painéis estreitos, Ctrl+F, copiar trecho) conectada à Busca, Docs e Chat.",
            changed: "Os três itens estão funcionais na main (06c2873) com evidências verificadas em evidencias/2026-12-30_4g-4f-5j/ (207/207 pytest, 15/16 Node — única falha pré-existente em player.js:837, prints reais e timeline ID 73), MAS FALTA A REVISÃO CRUZADA T4 NO CLAUDE CODE. No 4F, apenas o mini-item de inserção de fala entrou; o Roteiro de Papel entre várias entrevistas segue pendente (Fase 0).",
        },
        {
            id: "TESTES-SUITE",
            title: "Limpeza da suíte de testes — Fixtures de timeline, overlaps, Tier 0 e conferência da Seção 1.3 (30/12/2026)",
            status: "done",
            statusLabel: "✅ Na main",
            commits: "88b8d17 · c115524",
            planned: "Consertar os dois testes marcados como quebrados na Seção 1.3 (test_ordem_analises.py e test_taxonomia_categorias.py), executar test_mcp_3a.py e corrigir as suítes Python listadas em docs/DEFEITOS_DO_TALHO_2026-12-25.md.",
            delivered: "Confirmados verdes sem alteração: test_ordem_analises.py + test_taxonomia_categorias.py (101/101, já corrigidos em 88b8d17), test_mcp_3a.py (11/11) e test_render_in_out_proxies_matte.py (6/6). Corrigidos em c115524 (72 passed, 3 subtests passed): criações manuais de timeline sem kind em test_render_recursos_editor.py e test_f11_export.py trocadas por SCHEMA_SQL; mock de NarrativeRepository.get_overlapping_utterances_by_project em test_cor_transformacao_entrada.py; e asserção de docstring do Tier 0 em test_bloco_0c_higiene_seguranca.py alinhada a a3bf820 (YuNet + SFace 128-d). Atualizados GRANDE_PLANO_UNIFICADO_2026-11.md e DEFEITOS_DO_TALHO_2026-12-25.md.",
            changed: "A anotação de duplicate column embedding (18/12) já estava resolvida desde 88b8d17 (22/12). Em test_cor_transformacao_entrada.py, o erro atual não era proxy vs original, e sim AttributeError com conn=None após a adição da busca de falas sobrepostas (4C-idx) em list_videos. Ficam fora deste lote os itens de ambiente/tempo/UI (test_modelos_locais.py, test_navegador_lancador.py, test_render_titulos_regressao.py, test_f0_otio_export.py, 3point_editing, tema_tokens e timeline_io).",
        },
        {
            id: "5N-234",
            title: "Estágio 5N (itens 2, 3 e 4) — Amostra espalhada, sem tema, centroide limpo e matching por modalidade (30–31/12/2026)",
            status: "wip",
            statusLabel: "🟡 Parcial na main (itens 2–4)",
            commits: "537ae90 · 1d61574",
            planned: "Corrigir no motor de temas (sem alterar o schema do banco) a amostragem viciada nos 6 primeiros trechos, permitir que a IA marque grupos como 'sem assunto em comum' e impedir que nome repetido some conteúdos incompatíveis.",
            delivered: "Amostra espalhada por mídia e posição (NAMING_SAMPLE_SIZE = 8); suporte a sem_tema sem retry e sem vazar para existing_titles; bloqueio de soma/fusão só por nome repetido; separação de cascas puramente automáticas (empty_shells) para não herdar centroide poluído; média ponderada exata em run_theme_clustering_v2, merge_similar_themes e juntar_temas; centroid_merge_threshold em 0.90 restrito à mesma modalidade; regras por modalidade (visual/interview/set_speech); rótulo de origem e rigor para falas curtas de set no prompt; filtro de casca vazia em merge_similar_themes (120 passed). Chave antiga limpa de app_setting['api.openrouter_key'] e recálculo real do Making of Monstro concluído com backup ($0.0403): 17 → 33 temas, 5.827 → 4.699 segmentos, 14/70 sem_tema, ID 25 limpo (383 imagens, 0 falas) e 64/64 falas antigas fora dele.",
            changed: "A auditoria em cópia revelou o centroide poluído de theme.id = 25 (sobrescrito por cid=66), o efeito 'ralo' do atalho antigo 0.75 (20 → 0 capturas com título diferente), a separação visual × entrevista pelo estilo no MiniLM e uma casca vazia fundida em merge_similar_themes. Itens 1 (imagem junto da fala) e 5 (nomes fora do embedding após 5M.3) seguem pendentes.",
        },
        {
            id: "4C-FALAS",
            title: "Estágio 4C — Realinhar as falas e corrigir sem quebrar a vizinha (31/12/2026)",
            status: "done",
            statusLabel: "✅ Na main",
            commits: "6a58194 · 2eeb532 · merge c2a861e · fe82cff · 3c51c4d · merge 909d568",
            planned: "Fechar as pendências de tela do 4C: botão para acertar o tempo das palavras com o som, escolha do alinhador nas configurações e aviso de fala sobreposta correto no Índice.",
            delivered: "Botão Realinhar na aba Falas, no Inspetor de Falas e na aba Legenda, para uma fala ou para o vídeo inteiro, inclusive com o HD dos originais desligado (usa o proxy local). Texto digitado e não salvo continua na tela. Palavra acrescentada no começo ou no fim fica dentro da própria fala, sem partir a da outra pessoa. Dividir muda o falante só da fala dividida; aplicar às seguintes virou opção, desmarcada. No modo neural, a diferença mediana em 6 vídeos caiu de 0,16–0,75 s para 0,03–0,23 s (comparação com a transcrição atual, não com marcação humana).",
            changed: "A revisão achou que o modelo neural nunca tinha ouvido o áudio direito: recebia letras minúsculas, mas só conhece maiúsculas, e usava o código errado para silêncio. Também mostrou que dividir uma fala renomeava todas as seguintes daquela pessoa até o fim do vídeo. Trechos acima de 2 minutos ainda caem para o modo comum.",
        },
        {
            id: "FALAS-ARRASTE",
            title: "Fora do plano — Falas em uma linha e arraste para a timeline (31/12/2026)",
            status: "done",
            statusLabel: "✅ Na main",
            commits: "42f0751 · add4fab · e35b8ea · merge e75f7e7",
            planned: "Pedido do autor: as caixas de fala ocupavam espaço demais. Mostrar mais conversa na mesma tela e corrigir mais rápido, sem bagunça.",
            delivered: "Uma fala por linha na aba Legenda, na aba Falas, no Vocabulário, nos capítulos e na Busca. Na aba Legenda, Enter salva e segue, e Ctrl+Enter divide no cursor. Falas, palavras selecionadas e resultados da Busca são arrastados direto para a timeline, e o lugar decide como entram: empurrar na emenda, sobrescrever no meio, por cima na parte de cima e só o som nas pistas de áudio. A prévia usa a mesma regra da soltura (decidirEntrada, em arrasteTimeline.js).",
            changed: "O pedido era só o layout; o arraste nasceu na segunda etapa. No caminho, dois consertos: soltar sobrescrevendo volta inteiro num Ctrl+Z e não deixa som escondido por baixo. Falta o autor testar o arraste entre janelas destacadas e com vídeo real.",
        },
        {
            id: "2B-H1H2",
            title: "Estágio 2B — Pendências de áudio da revisão T4 (30/12/2026)",
            status: "done",
            statusLabel: "✅ Na main · revisado",
            commits: "7139d65 · 989923a · e426888",
            planned: "Fechar os itens do áudio que esperavam o fim do 4B: gate, nivelador, segurança das rotas e a opção de forçar o tratamento de ruído.",
            delivered: "Gate volta a responder ao vivo, os nós de áudio de uma pista removida são descartados de vez, o nivelador considera velocidade e reverso, as rotas de áudio exigem o token local e o Tratamento ganhou a opção de forçar o denoise. Evidências e a timeline 74 no Making of Monstro.",
            changed: "O modo 'subir' do nivelador passou a ser recusado com aviso, em vez de gerar um resultado errado. A revisão (31/12) aprovou com três ressalvas, já corrigidas: a caixa de forçar o denoise aparecia em todo clipe, desmarcava a cada Aplicar, e o gate de uma pista removida continuava trabalhando. O painel Tratamento também foi reorganizado em três blocos: Passos, Motor e Gerar. Falta o autor clicar em Prever 15 s e Aplicar no painel novo.",
        },
    ];

    const STAGES = [
        {
            id: "0A", stage: 0, track: "v1", status: "done", statusLabel: "✅ Concluído",
            meta: "Commits ae252e0, a59fc02 · ~1–1,5 d",
            origin: "09_quick_wins_estagio_0.md · Task 22 · Viewport/Transform/Dock",
            title: "Quick Wins UI/NLE & Rótulos de Cor (Task 22)",
            deps: [], unlocks: ["1A", "2A", "2C"],
            whyOrder: "Corrige bugs que atrapalham o uso imediato da interface e unifica trechos duplicados antes de refatorar o estado da timeline.",
            whatBreaks: "Se deixássemos as alças destruindo o Inspetor no mousemove ou 3 cópias do auto-config de clipe, o Estágio 1A herdaria código duplicado e instável.",
            metaphor: "Consertar as dobradiças frouxas da mesa de luz e colar etiquetas coloridas nas latas de filme.",
            practical: "Arrastar alças no Player ficou fluido; o botão Configurações da Sequência abre o Inspetor fechado; o Crop trava em 90% por eixo; e cada clipe ganha 8 cores pelo menu de contexto.",
            importance: "Elimina frustrações diárias do editor e reduz duplicação antes de mexer no coração da timeline.",
            diagram: [
                { t: "Arraste / Crop", s: "player.js + interaction", c: "cyan" },
                { t: "Update in-place", s: "sem recriar DOM", c: "emerald" },
                { t: "8 Color Labels", s: "Task 22 + autoteste", c: "violet" },
            ],
            code: {
                lang: "JavaScript", label: "src/ui/js/player.js (arraste manual sem travar)",
                lines: [
                    "STATE.activeTimelineCuts = cuts;",
                    "this.{{syncVideoToPlayhead()::Atualiza o frame no monitor; agora chama syncProgramViewport() no início para enquadramento fiel.}};",
                    "const interaction = window.timelineInteraction;",
                    "if (interaction && interaction.syncTransformInputsInPlace) {",
                    "    interaction.{{syncTransformInputsInPlace(localTf)::Atualiza apenas os números no Inspetor sem reconstruir os inputs — evita perder o foco durante o arraste!}};",
                    "}",
                ],
            },
            files: ["src/ui/js/player.js", "src/ui/js/timelineInteraction.js", "src/ui/js/main.js", "tests/autoteste_color_labels.mjs"],
            journey: "Desvio útil no caminho: ao testar a Task 22 na parte baixa da tela, o submenu cortava fora da janela; corrigido no commit a59fc02. Controle --space-scale foi adiado para simulador visual próprio.",
        },
        {
            id: "0B", stage: 0, track: "v2", status: "done", statusLabel: "✅ Concluído",
            meta: "Commits 9972298..945b843 · ~1,5 d",
            origin: "09_quick_wins_estagio_0.md · Frente A E0 · HyperFrames",
            title: "Quick Wins de Render & Paridade Fila 0",
            deps: [], unlocks: ["1C", "2B", "2C"],
            whyOrder: "Resolve desvios óbvios e pontuais entre o Player e o FFmpeg sem precisar esperar pela suíte completa de testes visuais.",
            whatBreaks: "Sem esses ajustes, o vídeo final continuaria perdendo o último quadro, saindo 3 dB mais baixo em áudios mono e ignorando velocidade constante no OTIO.",
            metaphor: "Calibrar a agulha e a balança da gráfica para o filme impresso bater com o monitor da ilha.",
            practical: "Áudio mono mantém o mesmo volume no arquivo final, EQ soa igual, o último frame não some, o clarão branco (Dip to White) funciona e velocidade constante exporta para o Resolve/Kdenlive.",
            importance: "Fecha 5 divergências críticas entre prévia e exportação logo na largada.",
            diagram: [
                { t: "Player WebAudio", s: "Q em dB + mono", c: "cyan" },
                { t: "Grafos FFmpeg", s: "width + pan + dip_white", c: "emerald" },
                { t: "Export / OTIO", s: "eof_action=pass + Warp", c: "violet" },
            ],
            code: {
                lang: "Python", label: "src/export/video_render/grafo_audio.py (paridade EQ WebAudio)",
                lines: [
                    "if params['hpf_hz'] > 0:",
                    "    filtros.append(f'{{highpass::Filtro passa-altas equivalente ao BiquadFilterNode do navegador.}}=f={hz}:width_type=q:{{width=1.122018::No WebAudio o Q padrão de 1 dB equivale matematicamente a 10^(1/20) ≈ 1.122018 linear.}}')",
                    "if params['low_db'] != 0.0:",
                    "    filtros.append(f'bass=g={db}:f=250:{{width_type=q:width=0.5::Converte slope S=1 de shelf no navegador para o formato aceito pelo filtro af_biquads do FFmpeg.}}')",
                ],
            },
            files: ["src/export/video_render/grafo_audio.py", "src/export/video_render/grafo_video.py", "src/export/video_render/comando.py", "src/export/otio_export.py"],
            journey: "Decisão consciente: o alinhamento da curva 'bezier' vs 's_curve' foi isolado em curvas-bezier-vs-s-curve.html para não segurar os fixes imediatos do 0B.",
        },
        {
            id: "0C", stage: 0, track: "a1", status: "done", statusLabel: "✅ Concluído",
            meta: "Commits 44077f0..a1dc7b2 · ~1–2 d",
            origin: "09_quick_wins_estagio_0.md · Plano Refatoração · Auditoria Docs",
            title: "Higiene Operacional, Segurança Básica & Schema",
            deps: [], unlocks: ["1B", "3A"],
            whyOrder: "Tranca portas óbvias (CORS/XSS) e corrige dependências quebradas antes de erguer autenticação e servidores novos.",
            whatBreaks: "Qualquer banco criado do zero quebraria ao buscar face.embedding, nomes de arquivo maliciosos podiam injetar HTML e o servidor reiniciava sozinho no meio da edição.",
            metaphor: "Trancar a porta da ilha por dentro e conferir a caixa de ferramentas antes de ligar o computador.",
            practical: "Nomes estranhos de mídia não quebram a tela do chat/timeline; o preflight testa se o Edge/Chrome abre de verdade; a chave CPU/GPU finalmente funciona.",
            importance: "Estabiliza o ambiente local e protege a interface contra falhas de segurança e schema.",
            diagram: [
                { t: "server.py / scripts", s: "CORS local + sem --reload", c: "amber" },
                { t: "chat.js / timeline", s: "Escape HTML (SEC-03)", c: "emerald" },
                { t: "schema.py + config", s: "face.embedding + ai_device", c: "cyan" },
            ],
            code: {
                lang: "JavaScript / SQL", label: "Proteção XSS + Schema completo (0C)",
                lines: [
                    "// 1) Interface escapa qualquer nome vindo de arquivo ou IA:",
                    "row.innerHTML = {{escapeHtml(clip.title)::Converte <, >, &, \" em entidades seguras — impede que um nome de arquivo rode JavaScript escondido (SEC-03).}};",
                    "",
                    "// 2) Banco já nasce com a coluna de vetor facial:",
                    "CREATE TABLE IF NOT EXISTS face ( id INTEGER PRIMARY KEY, {{embedding BLOB::Antes só existia em migração tardia; bancos novos falhavam ao gravar vetores de rosto.}} );",
                ],
            },
            files: ["src/api/server.py", "src/ui/js/chat.js", "src/db/schema.py", "requirements.txt", "scripts/launch_capiau.ps1"],
            journey: "Auditoria salvou chaves úteis: assemblyai_key, deepgram_key e auphonic_key tinham leitores reais no código e foram preservadas (só chaves realmente mortas saíram).",
        },
        {
            id: "1A", stage: 1, track: "v1", status: "done", statusLabel: "✅ Concluído",
            meta: "Commit 5e05296 · ~1,5–2 sem",
            origin: "PLANO_SUITE_NLE_CLASSICO.md · PROPOSTA_SEQUENCIA_FANTASMA_IA.md",
            title: "Timeline por Instância com Fachada Compatível",
            deps: ["0A"], unlocks: ["2A", "2D", "3B"],
            whyOrder: "Impossível ter várias abas ou clones de IA sem antes transformar a timeline global única em objetos independentes.",
            whatBreaks: "Sem a fachada Proxy compatível, seria preciso reescrever 1.555 referências em 21 arquivos de uma vez, quebrando os 44 autotestes.",
            metaphor: "Trocar uma mesa colada no chão por bandejas removíveis, mantendo um mordomo na porta para os antigos departamentos.",
            practical: "Visualmente tudo continua igual hoje, mas por baixo cada sequência agora tem cortes, trilhas, marcadores e histórico de Ctrl+Z próprios.",
            importance: "É a fundação que destrava Índice de Sequência (2A), Múltiplas Abas (2D) e Timeline Clone da IA (3B) sem retrabalho.",
            diagram: [
                { t: "21 arquivos NLE", s: "1.555 refs TIMELINE_STATE", c: "cyan" },
                { t: "Fachada Proxy", s: "createActiveFacadeProxy()", c: "amber" },
                { t: "SEQUENCE_MANAGER", s: "Aba 1 · Aba 2 · Clone IA", c: "emerald" },
            ],
            code: {
                lang: "JavaScript", label: "src/ui/js/timelineState.js:9962-9976 (código real)",
                lines: [
                    "export const SEQUENCE_MANAGER = new {{TimelineSequenceManager()::Guarda todas as sequências abertas (abas e clones da IA) e sabe qual está ativa na tela.}};",
                    "",
                    "export const TIMELINE_STATE = {{createActiveFacadeProxy(::Cria um Proxy JavaScript transparente: quem lê TIMELINE_STATE.cuts recebe os cortes da sequência ativa sem saber da troca!}}",
                    "    () => SEQUENCE_MANAGER.getActiveSequence(),",
                    "    { __isTimelineFacade: true, computeAdjustmentFadeFactor }",
                    ");",
                    "export const {{TIMELINE_HISTORY::Cada sequência agora possui sua própria pilha de Ctrl+Z (seq.history), isolando o Undo humano do Undo da IA.}} = createActiveFacadeProxy(() => SEQUENCE_MANAGER.getActiveSequence()?.history);",
                ],
            },
            files: ["src/ui/js/timelineState.js", "tests/autoteste_timeline_sequence_state.mjs"],
            journey: "Evolução importante: ganhou suporte a ghostTrack e sequências clones para a IA desde o nascimento, com protótipo em docs/planos/explicativos/timeline-clone-ia.html.",
        },
        {
            id: "1B", stage: 1, track: "a1", status: "done", statusLabel: "✅ Concluído",
            meta: "Commits 98656c7..6b17c9c · ~4–5 d",
            origin: "plano-de-refatoracao-capiau-talho.md · PLANO_NUVEM.md (NUV.43)",
            title: "Saneamento Crítico de Segurança, Sync & Banco",
            deps: ["0C"], unlocks: ["3A", "5B", "5C", "5F", "7A"],
            whyOrder: "Garante que o banco não corrompa, o sync leve o projeto inteiro sem quebrar IDs e a API local exija token antes de conectar agentes MCP.",
            whatBreaks: "Sem 1B, exportar/importar projetos perdia fotos, rostos e timelines v2, e qualquer programa na rede podia disparar rotas do sistema.",
            metaphor: "Instalar catraca com crachá, trancar o cofre dos brutos originais e revisar o caminhão de mudança do projeto.",
            practical: "Transferir um projeto entre máquinas leva todas as 30 tabelas e proxies intactos; uploads/ZIPs gigantes não travam o PC; backups ocorrem com segurança mesmo editando.",
            importance: "Remove riscos graves (eval() no ffprobe, F:/ fixo, zip-bomb, path traversal) e garante confiança absoluta nos dados.",
            diagram: [
                { t: "security.py", s: "127.0.0.1 + Bearer + anti-ZIP", c: "rose" },
                { t: "backup.py + WAL", s: "user_version + integrity_check", c: "emerald" },
                { t: "sync.py (30 tabs)", s: "mídia antes + outbox Qdrant", c: "violet" },
            ],
            code: {
                lang: "Python", label: "src/db/backup.py:67-79 (backup atômico WAL-safe)",
                lines: [
                    "{{src_conn.backup(dst_conn)::Copia as páginas do SQLite via API oficial, seguro mesmo se o editor estiver gravando dados em modo WAL.}}",
                    "_check_sqlite_integrity(dst_conn, 'Backup SQLite')",
                    "sha256_hex, size_bytes = _compute_sha256_and_size(tmp_path)",
                    "{{os.replace(tmp_path, dest_path)::Substituição atômica no sistema de arquivos: ou o backup inteiro válido vai para o lugar, ou o anterior fica intacto.}}",
                ],
            },
            files: ["src/api/security.py", "src/api/sync.py", "src/db/backup.py", "src/core/storage_guards.py", "src/media/ffmpeg.py"],
            journey: "Auditoria corrigiu falso caminho de planos antigos (task_manager.py não existe; real é src/core/tasks.py) e impediu o sync.py de mutar hashes com prefixo '_imp_'.",
        },
        {
            id: "1C", stage: 1, track: "v2", status: "done", statusLabel: "✅ Concluído",
            meta: "Commits 11efef5, 3fe1d6b, 916cf27, da91a0c",
            origin: "B_regressao_render.md · D1_navegador.md · NOVOS_PLANOS_IAS (§10) · 11_estagio_1c",
            title: "Rede de Segurança de Render + Navegador 127.0.0.1",
            deps: ["0B"], unlocks: ["2B", "3B", "4B", "4D", "6C"],
            whyOrder: "Cria um navegador único limpo e testes de vídeo sem perdas (FFV1) antes de mexer no áudio offline, revisão visual de títulos ou legendas.",
            whatBreaks: "Cada módulo continuaria abrindo Chromiums zumbis no Windows e qualquer bug de cor ou áudio no export passaria sem alarme.",
            metaphor: "Contratar um laboratório oficial com auditor sem perdas e recibo técnico assinado para cada filme.",
            practical: "Títulos renderizam via navegador seguro em 127.0.0.1 com cancelamento imediato e paridade bit-a-bit; todo export emite um recibo JSON (Video Receipt) com hashes, parâmetros FFmpeg e probe real; e 18 cenários lossless protegem o motor contra regressões.",
            importance: "Elimina processos zumbis, documenta o que saiu em cada render e protege futuras mudanças de áudio, cor e composição.",
            diagram: [
                { t: "src/navegador/ (D1)", s: "127.0.0.1 + titulos/abort", c: "emerald" },
                { t: "recibo.py (Receipts)", s: "<destino>.receipt.json", c: "cyan" },
                { t: "Frente B (18 cenários)", s: "FFV1 + PCM + oráculos", c: "violet" },
            ],
            code: {
                lang: "Python", label: "Navegador 127.0.0.1 + Recibo + Harness FFV1 (1C completo)",
                lines: [
                    "cmd = {{ajudantes.comando_intermediario(timeline)::Preserva o filter_complex real e troca só a saída para ffv1 + pcm_s16le sem perdas para medir pixels/áudio via NumPy.}}",
                    "recibo.{{gravar_recibo_export(destino, timeline, ffprobe_info)::Grava <destino>.receipt.json com sequence_sha256, hashes das mídias e dados reais do arquivo exportado.}}",
                    "nav.{{abortar()::Encerra imediatamente a árvore de processos Playwright no Windows ao cancelar o render — zero Chromium órfão.}}",
                ],
            },
            files: ["src/navegador/servidor.py", "src/export/video_render/titulos.py", "src/export/video_render/recibo.py", "tests/render_regressao/", "scripts/render_regressao.py"],
            journey: "Concluído em 4 commits: D1 E1–E2 (11efef5), D1 E0/E3 com bypass de proxy local e 16,24 ms no diagnostico_barato (3fe1d6b), Video Receipts + abort no cancelamento (916cf27) e suíte Frente B Nível 1 com 18 cenários + 2 xfail explícitos para 2C/4A (da91a0c).",
        },
        {
            id: "2A", stage: 2, track: "v1", status: "done", statusLabel: "✅ Concluído",
            meta: "Commit 2cac41f · Onda I acb8198",
            origin: "NOVOS_PLANOS_IAS_2026-11.md (§3) · PLANO_INDICE_SEQUENCIA_EVOLUCAO.md",
            title: "Índice de Sequência (Sequence Index)",
            deps: ["1A"], unlocks: ["2D"],
            whyOrder: "Precisa do TIMELINE_STATE do 1A para ler os cortes da sequência ativa em formato de tabela e já ficar pronto para trocar de aba na Task 25.",
            whatBreaks: "Se fosse ligado direto a arrays soltos antes do 1A, mostraria a lista da sequência errada ao abrir múltiplas abas.",
            metaphor: "O índice remissivo vivo de um livro gigante de edição — pesquisável, destacável e sempre apontando a página certa.",
            practical: "Aba nativa pesquisável com todos os clipes, transições e marcadores: acende mídias offline, flash frames (≤5 quadros), trilhas mutadas/ocultas, clipes desativados e dessincronia A/V; filtra por pista, cor ou alertas; salta a agulha em 1 clique, segue a reprodução e exporta CSV. Com a Onda I (2A.2) também acusa micro-gaps, cortes inúteis (through edits), trechos duplicados, FPS/resolução divergentes e mídia fora do projeto; seleciona várias linhas (Ctrl/Shift) e aplica cor, desativar, unir, fechar gaps ou remover em lote com 1 único Ctrl+Z; cria marcadores To-Do (T salta, Espaço conclui), revisa títulos pelas setas e soma a duração do que está filtrado.",
            importance: "Transforma a revisão técnica antes de renderizar num trabalho de segundos em vez de ficar dando zoom por dezenas de minutos.",
            diagram: [
                { t: "TIMELINE_STATE", s: "leitura pura via fachada 1A", c: "cyan" },
                { t: "sequenceIndex.js", s: "alertas + filtros + sync", c: "violet" },
                { t: "Salto / .csv", s: "playhead, seguir ou planilha", c: "emerald" },
            ],
            code: {
                lang: "JavaScript", label: "src/ui/js/sequenceIndex.js (código real entregue em 2cac41f)",
                lines: [
                    "export const {{FLASH_FRAME_MAX_FRAMES = 5::Detecta cortes acidentais de 1 a 5 quadros que passam despercebidos quando o editor está com zoom aberto.}};",
                    "export function buildSequenceIndexRows(timelineState = {{TIMELINE_STATE::Lê estritamente pela fachada Proxy do Estágio 1A — ao alternar abas ou clones, o Índice muda junto automaticamente.}}, mediaCatalog = STATE) {",
                    "    const offline = {{isCutOffline(cut, mediaCatalog)::Confere flags e existência da mídia no catálogo (sem marcar texto, ajuste ou cor sólida como offline).}};",
                    "    const syncInfo = {{getClipSyncStatus(cut, cuts, syncSeqAdapter)::Detecta deslocamento A/V em frames entre imagem e som vinculados antes do export.}};",
                    "    // {{exportSequenceIndexToCSV()::Gera CSV UTF-8 com BOM pronto para Excel/Sheets com timecodes, fonte, alertas e notas.}} & {{jumpToSequenceIndexRow()::Move a agulha e seleciona o item na timeline em 1 clique.}}",
                    "}",
                ],
            },
            files: ["src/ui/js/sequenceIndex.js", "src/ui/js/tabPanels.js", "src/ui/js/dockModel.js", "src/ui/styles.css", "tests/autoteste_sequence_index.mjs"],
            journey: "Entregue com leitor puro sobre TIMELINE_STATE, container query (@container seq-index), suporte a janela destacada (pop-out), modo Seguir agulha e cobertura completa por autoteste_sequence_index.mjs. Evolução futura já mapeada em 5 ondas (Onda I / 2A.2 até Onda V / 5E-idx) acopladas aos Estágios 2B–5E em PLANO_INDICE_SEQUENCIA_EVOLUCAO.md. Onda I (2A.2) entregue em acb8198 (na main desde a2b7770; revisão cruzada pendente): testada no app real com 11 clipes do Making of Monstro (7 passos, prints e estado.json), o que revelou e corrigiu 4 bugs de interface que os autotestes não pegavam (Espaço no To-Do, nome espremido, popover de Colunas cortado e CSV cortado no painel estreito). O mesmo teste achou um bug antigo da main — a aba direita salva não reabria ao recarregar — corrigido à parte junto com o título dos painéis acompanhando a aba ativa (c645973 + 12214c1, merge 8f12ef0). Ajuste de 22/12/2026 (fa58c4a, revisão cruzada pendente): o espaço de 2 quadros que o gerador deixa de propósito entre legendas não é mais acusado como micro-gap, nem entra no Fechar em lote, que tiraria o texto do sincronismo com a fala. Numa timeline real do Making of Monstro, os gaps acusados caíram de 20 para 1, e o que sobrou era um buraco verdadeiro de 1 quadro na V1.",
        },
        {
            id: "2B", stage: 2, track: "v2", status: "done", statusLabel: "✅ Concluído na main (T4 backend a6b92eb · H1/H2 revisadas)",
            meta: "Commits d3f6d9b..2aabd37 · Merge 4d0f65e · T4 backend a6b92eb · H1/H2 7139d65 + 989923a",
            origin: "A_audio_paridade.md · F_audio_avancado_rampas.md · Tasks 19–21 · Recuperação IA Local (DPDFNet)",
            title: "Áudio Completo com Paridade & Recuperação por IA Local (DPDFNet)",
            deps: ["0B", "1C"], unlocks: ["4C", "6C"],
            whyOrder: "O VU Meter (Task 19) precisava do audioCadeia.js único, o compressor offline dependia de src/navegador/ (1C), e a recuperação de captações estouradas precisava fechar o ciclo completo com IA local sem depender da nuvem.",
            whatBreaks: "Ligar AnalyserNode antes de unificar audioCadeia.js causa conflito de createMediaElementSource; sem mistura Dry/Wet e força ajustável, o denoise por IA pode soar seco demais e apagar a ambiência da cena.",
            metaphor: "Uma mesa de som profissional completa com medidor de agulha ao vivo, lápis de borracha na waveform, operador de auto-ducking e um cirurgião acústico de IA local sob seu controle.",
            practical: "Entrega VU Meter estéreo ao vivo (Task 19), render WebAudio offline + null-test 0.0, borracha de volume NLE, papel Voz/Música/SFX e Auto-Ducking por botão direito (Frente F), além da Recuperação de Áudio com IA Local (DPDFNet 48 kHz offline via sherpa-onnx): sliders explicados de Força (6–18 dB), Remover limite, Mistura Original ↔ IA (0–100%), Loudness (-23 TV / -16 Web / -14 YT), Teto dBTP, prévia de 15 s e botão liga/desliga Explicações. (Marcado sem revisão cruzada T4 após testes manuais; Onda II 2B-idx vai no Trem 3.)",
            importance: "Recupera entrevistas com ruído pesado ou clipping 100% offline na máquina do editor com controle fino, mantendo paridade exata entre Player e MP4 exportado.",
            diagram: [
                { t: "audioCadeia + VU ✅", s: "Null test 0.0 + Borracha F", c: "cyan" },
                { t: "DPDFNet 48 kHz ✅", s: "IA local offline (sherpa-onnx)", c: "emerald" },
                { t: "Sliders + Explicações ✅", s: "Força · Mix · Loudness · main", c: "violet" },
            ],
            code: {
                lang: "JavaScript / Python", label: "Recuperação por IA Local (DPDFNet) + Cadeia Parametrizada (merge 4d0f65e)",
                lines: [
                    "// 1) Cadeia local parametrizada com Força (dB ou sem_limite) + Mistura Dry/Wet (%):",
                    "const cadeia = {{_montarCadeiaLocal(op)::Gera denoise_ia:10:70 (10 dB + 70% IA / 30% original), loudnorm:-16:-1.5 e alimiter:-1.5 sem quebrar hashes antigos em 100%.}};",
                    "// 2) Motor local offline (DPDFNet 48 kHz via sherpa-onnx) + mix e toggle UI:",
                    "audio_out = {{denoisar(wav, max_atenuacao_db, mix=0.70)::Aplica rede DPDFNet 48 kHz offline e mistura com o sinal original quando mix < 100%; UI oferece botão 'Explicações' liga/desliga.}};",
                ],
            },
            files: ["src/ui/js/audioCadeia.js", "src/ui/js/automacaoFaixa.js", "src/ui/js/timelineFaixa.js", "src/ui/js/timelineInteraction.js", "src/ui/js/timelineState.js", "src/ui/js/panels.js", "src/export/video_render/automacao.py", "src/export/video_render/cadeia_audio.py", "src/media/audio_chain.py", "src/media/audio_denoise.py", "src/worker_audio.py", "src/api/routes/media.py", "src/api/routes/audio_automacao.py", "tests/autoteste_audio_tratamento_ui.mjs", "docs/MEDICOES_AUDIO.md"],
            journey: "Após entregar audioCadeia.js, VU Meter, offline parity (null test 0.0) e Borracha/Ducking da Frente F com somas balanceadas no FFmpeg 8, a validação real no Making of Monstro resolveu o HTTP 400 genérico em Resgate estourado com IA (nova rota GET /api/audio/denoise/status + propagação de detail), instalou o DPDFNet 48 kHz (sherpa-onnx) offline nesta máquina e elevou o Tratamento com IA local a ferramenta completa: sliders de Força (6–18 dB), Remover limite, Mistura Original ↔ IA (0–100%), Volume alvo/Teto com atalhos TV/Web/YT, explicações dinâmicas no Inspetor e botão Explicações liga/desliga. Validado por 117 testes Python, 39 checks do worker, 5 suítes Node, renders reais em timeline 62 e prints no Playwright; mergeado na main em 4d0f65e com wt-2b-audio encerrada. Na revisão cruzada T4 (20/12/2026), o lote backend foi corrigido em a6b92eb (mix mono, deadlock pré-passe, ducking preflight, finally no Windows, erro 500 e 7 testes em tests/test_revisao_2b_t4.py). As pendências em H1/H2 foram fechadas em 7139d65 (30/12/2026) e revisadas em 989923a (31/12/2026): gate preso na topologia ao vivo, vazamento de nós WebAudio ao remover pista, nivelador RMS com speed/reverse/modo 'subir', require_local_auth nas rotas POST de áudio e opção forcar_denoise na UI.",
        },
        {
            id: "2C", stage: 2, track: "v2", status: "done", statusLabel: "✅ Concluído",
            meta: "Commits 0fbef6a · 1aa393e · b4d30b5 · 069843a · 712f51f",
            origin: "plano_hyperframes/README.md (#6, #8) · PLANO_VIEWPORT_TRANSFORM_CROP.md",
            title: "Paridade de Viewport & Multi-Track no Player",
            deps: ["0A", "0B"], unlocks: ["4A", "4D"],
            whyOrder: "Resolve divergências visuais do próprio monitor Program que enganam o editor sobre o que vai sair no render.",
            whatBreaks: "Com 3 ou mais pistas de vídeo ocupadas, a pista do meio simplesmente desaparecia na tela do Program (Defeito #8), além do reverso vazar 1 quadro fora do corte.",
            metaphor: "Alinhar as lentes do projetor para mostrar todas as camadas transparentes empilhadas sem apagar nenhuma.",
            practical: "Composição real de N pistas no Program, reverso exato em out - 1 frame (F47 no corte [24, 48)), paridade Player × Export do Crop sobre o content rect em modo fit e slider de volume alinhado em 0–100%.",
            importance: "Garante confiança visual: o que você vê empilhado nas pistas é exatamente o que sai no arquivo final.",
            diagram: [
                { t: "V1 + V2 + Ajustes + V4", s: "pools dinâmicos em player.js", c: "cyan" },
                { t: "Composição N pistas", s: "z-index dinâmico sem ocultar pista", c: "emerald" },
                { t: "Reverso out - 1 & Crop fit", s: "computeContentRect + geometria.py", c: "emerald" },
            ],
            code: {
                lang: "JavaScript", label: "src/ui/js/player.js (multi-track, computeContentRect e reverso out - 1)",
                lines: [
                    "// Defeito #8: compor TODAS as pistas de vídeo visíveis de baixo para cima",
                    "const pool = this._videoPool(Math.max(4, videoLayers.length + 2));",
                    "const { elWPct, elHPct } = this.{{computeContentRect(el, media, fitMode, rotation, pW, pH)::Helper único compartilhado entre applyMediaEffects e syncTransformOverlay (Fase 4) + paridade filtros_crop_em_fit no export.}};",
                    "// Defeito #6: reverso alinhado ao Export (out - 1 frame) com fila de seek",
                    "let rawSec = cut.reverse ? (outSec - (1 / fps) - offsetSec) : (inSec + offsetSec);",
                ],
            },
            files: ["src/ui/js/player.js", "src/ui/js/renderCache.js", "src/ui/js/timelineInteraction.js", "src/export/video_render/geometria.py", "src/export/video_render/grafo_video.py", "tests/autoteste_2c_viewport_multitrack_reverso.mjs", "docs/GUIA_TESTES_EVIDENCIA_UI_E_WEBMCP.md"],
            journey: "Decisões aprovadas (out - 1 no reverso e slider 0–100% até o Estágio 2B). Validado por 4 prints reais diretamente na UI do editor, 5/5 cenários no autoteste 2C, 48/48 unitários e 58 passed / 1 xfailed em tests/render_regressao (xfail REVERSO_UM_QUADRO removido) + fix de _pendingSeekTarget no reverso e guia de evidência visual.",
        },
        {
            id: "2D", stage: 2, track: "v1", status: "done", statusLabel: "✅ Concluído na main · T4 integrada",
            meta: "merge 8afde06 · 23e464d..4fc8ecf · T4 cd6e9a2 / e19ff33 / ba7ad7d",
            origin: "PLANO_SUITE_NLE_CLASSICO.md (Task 25)",
            title: "Task 25: Múltiplas Timelines em Abas",
            deps: ["1A", "2A"], unlocks: ["3B", "4E", "4F"],
            whyOrder: "Depende diretamente do TimelineSequenceState (1A) para cada aba ter estado próprio e do escopo por sequence_id no cache de render.",
            whatBreaks: "Sem isolar o renderCache.js por sequence_id, ao trocar de aba você veria frames pré-renderizados fantasmas da outra sequência.",
            metaphor: "Ter várias mesas de corte abertas no mesmo estúdio — Entrevista, Trailer e Corte Final — alternando em 1 clique.",
            practical: "Abas de sequência no topo da timeline (retráteis), autosave separado no banco SQLite por aba, copiar e colar entre abas e o Clone isolado (IA): uma cópia ligada à original, com selo IA, para experimentar sem risco hoje e para a IA editar no 3B sem tocar na sua sequência.",
            importance: "Recurso essencial de qualquer ilha de edição profissional para organizar documentários e versões.",
            diagram: [
                { t: "SQLite (sequences)", s: "múltiplas por projeto", c: "violet" },
                { t: "SEQUENCE_MANAGER", s: "troca aba + autosave", c: "cyan" },
                { t: "renderCache.js", s: "isolado por sequence_id", c: "emerald" },
            ],
            code: {
                lang: "JavaScript", label: "Escopo por sequência no cache e autosave",
                lines: [
                    "const seqId = SEQUENCE_MANAGER.getActiveSequenceId();",
                    "renderCache.{{setActiveScope(seqId)::Impede que quadros em cache da 'Entrevista A' apareçam na aba 'Corte Final' e mantém bitmap.close() seguro.}};",
                    "await api.saveSequence({{project_id, sequence_id: seqId, payload::Migra da tabela antiga única para múltiplas linhas na tabela sequence do SQLite.}});",
                ],
            },
            files: ["src/ui/js/timelineState.js", "src/ui/js/renderCache.js", "src/ui/js/player.js", "src/db/schema.py"],
            journey: "Garantir que todas as trocas de aba preservem a regra de fechamento atômico de ImageBitmap (bitmap.close()) em VRAM. A revisão T4 de 18/12/2026 corrigiu saves concorrentes e rascunhos, clipboard/transições/pistas e autenticação/sincronização da API; commits cd6e9a2, e19ff33 e ba7ad7d integrados na main em 19/12/2026, validados por 10/10 + 6/6 (abas), 8/8 + 6/6 (clipboard) e 6 testes da API.",
        },
        {
            id: "2E", stage: 2, track: "v1", status: "plan", statusLabel: "⏳ Opcional pós-decisão",
            meta: "Condicionado às 20 perguntas de design",
            origin: "NOVOS_PLANOS_IAS_2026-11.md (§3) · onda-lateral.html",
            title: "Onda Lateral da Biblioteca (Opcional)",
            deps: ["2D"], unlocks: [],
            whyOrder: "Não é prioridade estrutural; entra somente após Task 25 se o desenho respeitar o design system de painéis sem sobreposição.",
            whatBreaks: "Se colocada por cima de painéis existentes, violaria a regra máxima do design system NLE do Talho (painel nunca cobre outro).",
            metaphor: "Uma gaveta lateral dobrável para espiar o acervo sem tampar a bancada de trabalho.",
            practical: "Navegação rápida por arquivos presa estritamente à barra esquerda (panelRail.js).",
            importance: "Melhora conforto visual apenas se passar na revisão de usabilidade.",
            diagram: [
                { t: "20 Perguntas UX", s: "decisão do usuário", c: "amber" },
                { t: "panelRail.js", s: "coluna esquerda rígida", c: "cyan" },
                { t: "Zero sobreposição", s: "regra flat NLE", c: "emerald" },
            ],
            code: {
                lang: "CSS / JS", label: "Regra obrigatória de layout (panelRail.js)",
                lines: [
                    "// Restrição inegociável caso aprovada após a Task 25:",
                    "rail.{{attachDrawer('library-wave', { overlay: false })::Ocupa largura própria na coluna lateral empurrando o grid — nunca flutua cobrindo timeline ou inspetor.}};",
                ],
            },
            files: ["src/ui/js/panelRail.js", "src/ui/styles.css"],
            journey: "Aguardando revisão do artefato externo onda-lateral.html (fora da main).",
        },
        {
            id: "3A", stage: 3, track: "a1", status: "done", statusLabel: "✅ Concluído",
            meta: "Commits 1f829cb · c928eea · 615a5a3 · 30/11/2026",
            origin: "PLANO_IMPLEMENTACAO.md (E4) · NOVOS_PLANOS_IAS (§10)",
            title: "Registro Único src/tools/ + MCP Multi-Harness + WebMCP",
            deps: ["0C", "1B"], unlocks: ["3B", "3C"],
            whyOrder: "As 6 IAs externas precisam passar por uma portaria única tipada dentro do FastAPI para não baterem de frente com o Qdrant embutido.",
            whatBreaks: "Se o servidor MCP rodasse como outro processo solto no terminal, o Qdrant travaria na hora com erro de lock de arquivo enquanto a GUI estivesse aberta.",
            metaphor: "Uma portaria única com crachá para 6 assistentes externos trabalharem na mesma sala sem trancar o arquivo — e ainda enxergarem sua timeline ao vivo.",
            practical: "Claude Code, Antigravity, Hermes Agent, Cursor, Gemini CLI e dsh se conectam com segurança para consultar acervo/transcrições, pré-armar cenas via WebMCP (3A-web) e até executar cortes, transições, títulos, camada de ajuste e EQ ao vivo no navegador pela ponte SSE/ACK (nle_live_*).",
            importance: "Unifica todas as ferramentas em src/tools/ (Pydantic: 17 chat, 10 MCP lite e 29 MCP full), acabando com imports privados improvisados dentro do chat_agent.py.",
            diagram: [
                { t: "6 IAs (stdio_bridge)", s: "Claude, Antigravity, Cursor, dsh...", c: "violet" },
                { t: "/mcp + SSE + WebMCP", s: "FastAPI + navigator.modelContext", c: "cyan" },
                { t: "src/tools/ + Qdrant", s: "1 único dono sem lock!", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Arquitetura MCP Anti-Lock (FastAPI + stdio_bridge.py)",
                lines: [
                    "@app.post('/mcp') # Roda DENTRO do processo FastAPI!",
                    "async def mcp_endpoint(request: Request, _=Depends({{require_local_token::Exige o token Bearer criado no Estágio 1B para bloquear acessos externos.}})):",
                    "    return await {{TOOL_REGISTRY.dispatch::Registro único Pydantic em src/tools/ compartilhado por UI, Chat, REST e MCP.}}(await request.json())",
                    "# Para CLIs que só falam stdio: src/mcp/stdio_bridge.py -> http://127.0.0.1:8000/mcp",
                ],
            },
            files: ["src/tools/", "src/mcp/", "src/api/routes/mcp.py", "src/services/chat_agent.py", "src/ui/js/webmcp.js", "tests/test_mcp_3a.py", "tests/autoteste_webmcp.mjs"],
            journey: "Entregue em 1f829cb e endurecido na revisão cruzada (c928eea, 615a5a3): bloqueio de execução no perfil lite, roteamento para aba única em foco (/api/mcp/ui-focus), paginação sem salto, metadados capiau/* e TimelineShadowCopy seguro com camadas sem video_id. Próximo passo: mergear na main com as irmãs do Trem 1, rodar Gate H3 e executar 2D (Abas) no Trem 2 para liberar o 3B (Clone IA) no Trem 3.",
        },
        {
            id: "3B", stage: 3, track: "v1", status: "plan", statusLabel: "⏳ Planejado (Prioridade 2)",
            meta: "Estimativa: ~1–1,5 semana",
            origin: "PROPOSTA_SEQUENCIA_FANTASMA_IA.md · H_revisao_agente.md · Bypass chat_agent",
            title: "Timeline 'Clone' da IA, Fixes D1–D6 & Revisão Visual",
            deps: ["1A", "1C", "2D", "3A"], unlocks: ["3C", "3D"],
            whyOrder: "Usa o TimelineSequenceState (1A), as abas (2D), a portaria MCP (3A) e o navegador único (1C) para revisar títulos visualmente.",
            whatBreaks: "Hoje D1–D6 estão 100% quebrados e há um bypass grave em chat_agent.py:2275 onde SET_AV_OFFSET e ADD_EFFECT aplicam edições sem confirmação!",
            metaphor: "Dar à IA uma cópia da sua mesa ('Clone') onde ela testa cortes, mostra a lista de alterações e nunca toca no seu original sem OK.",
            practical: "A IA enxerga sua agulha e seleção (get_editor_state), edita numa sequência clone, mostra Diff/Changes + comparação A/B + Desfazer em 1 clique por turno, e tira foto dos títulos para revisar erros visuais (Frente H). Gancho Onda III do Índice: Changes vira modo Diff integrado, com PALAVRA CORTADA, ORIGINAL OFF no HD e Roteiro Pós-Montagem.",
            importance: "Fecha 6 bugs antigos de sugestão fantasma, tapa o bypass de edição sem confirmação e cria UX segura de co-edição com IA.",
            diagram: [
                { t: "Fix Bypass + D1–D6", s: "is_preview em todas ações", c: "rose" },
                { t: "Clone Sequência", s: "preview_compare + Undo turno", c: "cyan" },
                { t: "Frente H (via 1C)", s: "IA vê frame/título real", c: "violet" },
            ],
            code: {
                lang: "Python", label: "chat_agent.py:2275 + ferramentas WeftCut/CutVoke",
                lines: [
                    "# Fechar bypass crítico descoberto na auditoria:",
                    "ACTIONS_REQUIRING_PREVIEW = {..., {{'SET_AV_OFFSET', 'ADD_EFFECT'::Antes faltavam nesta lista; se a IA chamasse sozinha, alterava o clipe do usuário sem aprovação!}}}",
                    "# Novo ciclo seguro em sequência clone (base 1A + 2D):",
                    "clone_id = sequence_manager.{{clone_for_ai_turn::Cria uma sequência fantasma isolada; o editor compara na aba Changes ou desfaz o turno inteiro.}}(active_seq_id)",
                ],
            },
            files: ["src/ai/chat_agent.py", "src/ui/js/timelineInteraction.js", "src/ui/js/chat.js", "src/ui/js/api.js", "src/export/video_render/modelo.py"],
            journey: "UX fina da comparação Clone vs Original detalhada em timeline-clone-ia.html. Gancho Índice (Onda III / 3B-idx): integra Changes como modo Diff da IA no Índice e adiciona tool MCP get_sequence_index_alerts, PALAVRA CORTADA (transcript), ORIGINAL OFF (preflight) e preset Roteiro Pós-Montagem.",
        },
        {
            id: "3C", stage: 3, track: "a1", status: "plan", statusLabel: "⏳ Planejado",
            meta: "Estimativa: ~1 semana",
            origin: "NOVOS_PLANOS_IAS_2026-11.md (§1, §10) · PLANO_IMPLEMENTACAO.md",
            title: "Contratos entre Personas, Style Skills & Testes MCP",
            deps: ["3A", "3B"], unlocks: ["3D", "6A"],
            whyOrder: "Padroniza a conversa entre os papéis da IA e valida o servidor MCP inteiro com testes automáticos de contrato.",
            whatBreaks: "Sem contratos tipados, a Diretora manda texto livre que a Montadora interpreta mal, e o chat solta recusas hardcoded de Auphonic fora de hora.",
            metaphor: "Criar o roteiro oficial de passagem de bastão entre Diretora, Montadora e Designer de Som — com auditoria automática.",
            practical: "Respostas da equipe de IA mais consistentes, aprendizado de estilo via Style Skills (FireRed) e garantia de que atualizações não quebrem clientes MCP.",
            importance: "Profissionaliza o pipeline de agentes internos/externos com testes de contrato (MCP Inspector / @vexyo/core).",
            diagram: [
                { t: "Diretora → Montadora", s: "contrato JSON MASS", c: "violet" },
                { t: "Style Skills", s: "padrão FireRed", c: "cyan" },
                { t: "Suite MCP Contract", s: "test_f1_chat_agent + golden", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Contratos estruturados entre TIMELINE_PERSONAS",
                lines: [
                    "class {{MontadoraHandoff(BaseModel)::Schema Pydantic obrigatório entre personas (padrão MASS): elimina ambiguidade de texto livre.}}:",
                    "    beat_goals: list[str]",
                    "    style_skill: Optional[str]  # FireRed style skill aplicada",
                    "    {{allow_destructive::Sempre False por padrão — protege contra descarte sem revisão humana.}}: bool = False",
                ],
            },
            files: ["src/ai/chat_agent.py", "tests/test_f1_chat_agent.py"],
            journey: "Remover também _recusa_auphonic hardcoded quando não pertinente à tarefa atual.",
        },
        {
            id: "3D", stage: 3, track: "v1", status: "plan", statusLabel: "⏳ Fase 0: pesquisa + perguntas",
            meta: "Estimativa: ~1 semana (após a Fase 0)",
            origin: "PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md (§6) · Pesquisa 19/08",
            title: "Limpeza de Fala: propostas de corte de silêncio e hesitação",
            deps: ["3B", "3C"], unlocks: [],
            whyOrder: "Precisa da timeline clone, do painel Changes e do Desfazer por turno (3B) para que cada corte proposto seja revisado e aceito ou recusado, nunca aplicado sozinho.",
            whatBreaks: "Cortar silêncios e hesitações direto na sequência principal apagaria respiros com sentido dramático e quebraria a regra da casa que proíbe corte automático de silêncio no documentário.",
            metaphor: "Um assistente que marca com lápis na transcrição cada 'é…', 'né' e pausa longa, e deixa a tesoura na sua mão.",
            practical: "Entrevistas longas chegam com propostas de limpeza prontas para revisar uma a uma na mesa clone, economizando horas de corte fino sem perder o controle editorial.",
            importance: "Transforma a transcrição palavra a palavra que já existe em ferramenta de montagem, sem mexer na cadeia de áudio.",
            diagram: [
                { t: "transcript / dialogue_word", s: "tempo de cada palavra", c: "violet" },
                { t: "Propostas no clone (3B)", s: "silêncio · hesitação · repetição", c: "cyan" },
                { t: "Changes + Undo", s: "aceitar ou recusar um a um", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Regra da casa que o 3D respeita (src/services/audio_cloud.py)",
                lines: [
                    "# documentario -> silence_cutter False e filler_cutter False, SEMPRE.",
                    "{{CAMPOS_NUNCA_AJUSTAVEIS = ('silence_cutter', 'filler_cutter')::Trava atual: nenhuma cadeia de áudio corta silêncio ou hesitação sozinha. O 3D não muda isso — só propõe cortes de edição na timeline clone.}}",
                ],
            },
            files: ["src/tools/registry.py", "src/services/chat_agent.py", "src/services/audio_cloud.py"],
            journey: "Fase 0 obrigatória: pesquisar Descript, Text-Based Editing do Premiere, Auto-Editor e hesitações do PT-BR, e perguntar ao usuário limiares, respiro mínimo e se vale para o entrevistador. Mudar a regra contra corte automático só por decisão explícita do usuário.",
        },
        {
            id: "4A", stage: 4, track: "a2", status: "done", statusLabel: "✅ Concluído",
            meta: "Commits 6005e77 · 588d9a4 · fd93a24 · merge 56115a8 · docs 45d5e53",
            origin: "G_cor.md (G0–G2c) · PLANO_COR_OCIO.md (§0.3/§1.2)",
            title: "Cor Técnica Unificada (BT.709, HDR→SDR & RAW CR2)",
            deps: ["2C"], unlocks: ["6B"],
            whyOrder: "Conserta a cor na base (entrada HDR e padrão BT.709) antes de oferecer ferramentas criativas (LUTs e curvas) em 6B.",
            whatBreaks: "Aplicar LUT criativa em cima de vídeo HDR sem mapeamento HDR→SDR gera cores estouradas e lavadas no proxy.",
            metaphor: "Regular o revelador químico e a lâmpada da sala escura antes de escolher os filtros artísticos.",
            practical: "Vídeos HDR (iPhone/drone) chegam com cor natural já no proxy e batem com o master (39,57 dB em HLG real); export HD marca bt709 corretamente; fotos .CR2 preservam a exposição real e o Índice traz botões de cor.",
            importance: "Substitui a ideia cara de gerar um segundo proxy derivado: assa a entrada direto no proxy 720p via filtro_entrada.",
            diagram: [
                { t: "capacidades.py (G2a)", s: "sonda zscale/tonemap", c: "amber" },
                { t: "filtro_entrada() (G2b)", s: "mobius no proxy e master", c: "cyan" },
                { t: "CR2 no_auto_bright", s: "revelar_raw único", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "src/color/transformacao.py::filtro_entrada (Frente G2)",
                lines: [
                    "def {{filtro_entrada(spec, alvo='master')::Função única compartilhada entre criação do proxy 720p e render master (descarta segundo proxy de cadeia.py).}}(spec, alvo='master'):",
                    "    # zscale entrada explícita -> linear npl=203 -> gbrpf32le -> bt709 -> mobius (param=0.5, peak=1000/203)",
                    "    partes.append('format=yuv420p' if alvo == 'proxy' else '{{format=gbrp::Evita deslocamento de matriz na conversão RGBA do master (G1a/G2c).}}')",
                    "    return ','.join(partes + [SETPARAMS_BT709])",
                ],
            },
            files: ["src/color/transformacao.py", "src/media/capacidades.py", "src/media/image_processing.py", "src/services/settings_registry.py", "src/api/routes/cor.py", "src/ui/js/sequenceIndex.js"],
            journey: "Concluído e validado com HLG real (IMG_2367.MOV, 39,57 dB proxy×master) e IMG_2826.CR2. A revisão T4 corrigiu bug crítico em media.py (proxy_path SDR virava None), adicionou guarda 409 contra regeneração concorrente e cancelamento em ingest.py/panels.js.",
        },
        {
            id: "4B", stage: 4, track: "v2", status: "done", statusLabel: "✅ Concluído na main · Revisão T4 lotes 1–4 OK",
            meta: "Merge 9785ae5 · T4 cbf3e56 / c69bf58 / e57c55f / 8d71629",
            origin: "C_legendas.md (E0–E9) · REVISAO_4B_CLAUDE_2026-12-18.md",
            title: "Legendas Profissionais, Karaokê, Refino de Voz & 8 Formatos",
            deps: ["1C"], unlocks: ["4C", "4E", "4G"],
            whyOrder: "Usa o navegador único (1C) para quebrar texto em tela e renderizar karaokê com tipografia idêntica ao player.",
            whatBreaks: "O código antigo exportava legendas por um blob JS solto em panels.js:2631 deixando subtitles_export.py morto.",
            metaphor: "Substituir legendas improvisadas por uma oficina tipográfica de cinema, YouTube e TV (42×2, 17 cps, karaokê e acessibilidade).",
            practical: "Assistente Alt+Shift+C com prévia ao vivo, quebra elegante 42×2 / 17 cps, snap a cortes, desvio de GC/Libras (posY -42), refino pela voz respeitando cada falante, anti-alucinação em decodificação única PCM, 24 configs legendas.*, revisão clicável 4B-idx no Índice, 3 tools MCP (lite=11, full=32) e exportação server-side em 8 formatos (SRT, VTT, ASS, SRV3, DCP SRT/SMPTE/Interop, CC/LSE, _REVISAO.md).",
            importance: "Traz padrão profissional de exibição/streaming/cinema para legendagem e mata a lógica duplicada no cliente.",
            diagram: [
                { t: "Assistente Alt+Shift+C", s: "42×2 · 17 cps · voz", c: "cyan" },
                { t: "/export/{8 formatos}", s: "subtitles_export.py", c: "emerald" },
                { t: "Karaokê + 4B-idx + MCP", s: "src/navegador/ + 3 tools", c: "violet" },
            ],
            code: {
                lang: "Python", label: "src/api/routes/narrative.py (rotas unificadas do 4B)",
                lines: [
                    "@router.get('/api/timeline/{timeline_id}/export/{export_format}')",
                    "def export_timeline(timeline_id: int, export_format: str, cc: bool = False, por_palavra: bool = False):",
                    "    conteudo, sufixo, media_type = {{exportar_formato_legenda::Gera srt, vtt, ass, srv3, dcp_srt, smpte_xml, interop_xml e revisao_md no servidor (zero blob morto em panels.js).}}(seq, fmt, incluir_cc=cc, por_palavra=por_palavra)",
                    "",
                    "@router.post('/api/legendas/fonte', dependencies=[Depends({{require_local_auth::Exige token Bearer local e valida faixas Pydantic (video_ids <= 100, silencio_db [-80, 0]).}})])",
                    "def legendas_fonte(payload: LegendasFontePayload): ... # decodificacao unica PCM (scipy butter/sosfilt)",
                ],
            },
            files: ["src/export/subtitles_export.py", "src/services/legendas_fonte.py", "src/transcription/refino_tempos.py", "src/ui/js/legendasUI.js", "src/ui/js/sequenceIndex.js", "src/tools/handlers.py"],
            journey: "Concluído e integrado na main em 9785ae5 após revisão do Claude Code (18/12), teste manual nas timelines 69 e 70 (20/12) e revisão cruzada T4 em 4 lotes no Antigravity (cbf3e56, c69bf58, e57c55f, 8d71629). Coberto pelos cenários 21–23 em tests/render_regressao/ (needs_browser).",
        },
        {
            id: "4C", stage: 4, track: "a2", status: "done", statusLabel: "✅ Concluído",
            meta: "Commits 470bc9e · merge ea752a2 · docs d178af0 · rev. T4 8f76089 · M5/M9 6df44f0",
            origin: "E_parakeet.md · MEDICAO_PARAKEET.md · NOVOS_PLANOS_IAS_2026-11.md (§10)",
            title: "Parakeet Local + Alinhamento Forçado PT-BR",
            deps: ["2B", "4B"], unlocks: ["4F", "4H", "5A", "5C"],
            whyOrder: "Precisa das regras de legenda (4B) e alimenta o auto-ducking fino (2B) além de preparar texto confiável para busca e capítulos (5A/5C).",
            whatBreaks: "Sem o gate PT-BR M1..M14, modelos novos podiam entrar piorando o português falado; e as tabelas dialogue_utterance/dialogue_word hoje são fantasmas.",
            metaphor: "Um estenógrafo ultrarrápido rodando na sua máquina que marca o milissegundo exato de cada sílaba.",
            practical: "Transcrição veloz sem nuvem com NVIDIA Parakeet TDT v3 (670 MB, ~13–15× tempo real em entrevistas limpas), realinhamento LCS + energia (±80 ms) ao editar falas e selo FALA SOBREPOSTA no Índice.",
            importance: "Resolve o desalinhamento de transcrição editada (-96,1% erro médio) e unifica transcript como fonte única com dialogue_utterance.is_overlapping.",
            diagram: [
                { t: "sherpa_worker.py", s: "dim=128 · 25s ±4s", c: "violet" },
                { t: "Gate PT-BR M1–M14", s: "RTF 0,07 · 0 loops", c: "amber" },
                { t: "alinhamento.py", s: "LCS+RMS · CTC opc.", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Subprocesso isolado sherpa_worker.py + alinhamento.py",
                lines: [
                    "rec = {{criar_reconhecedor_parakeet::feature_dim=128 e normalize_samples=False evitam saída vazia no sherpa-onnx 1.13.8.}}(pasta, threads=8)",
                    "palavras, _ = {{reconhecer_longo::Janelas de 25 s cortadas no silêncio + remendo de lacunas perdidas.}}(rec, amostras, alvo_s=25.0)",
                    "alinhadas, modo = {{realinhar_trecho::Preserva tempos de palavras inalteradas via LCS e refina bordas por energia RMS (±80 ms).}}(audio_path, antigas, novo_texto, ini, fim, falante)",
                ],
            },
            files: ["src/transcription/sherpa_worker.py", "src/transcription/sherpa_palavras.py", "src/transcription/alinhamento.py", "src/ui/js/sequenceIndex.js"],
            journey: "Concluído na main (ea752a2; docs d178af0; revisão T4 lote sem conflito 8f76089; medição M5/M9 e bancada HTML 6df44f0; pendência H4 de narrative.py resolvida em 0808d66 — edit-dialogue com token local, realign com rollback/erro legível e fallback para energia sem torch/transformers ou com trecho > 120 s —, já na main; H5 e tela resolvidas em 6a58194 e 2eeb532, merge c2a861e, com o botão Realinhar; palavra nova não invade a fala vizinha e dividir muda só a fala dividida, merge 909d568). transcript segue fonte única, dialogue_utterance é sincronizada por trecho com is_overlapping (sem duplicar dialogue_word) e badge FALA SOBREPOSTA acende no Índice (4C-idx). M9 bastidor: 17/30 limpas (vs Whisper 14/30); entrevistas limpas 128 kbps (#8/#16/#18): 6,6% / 11,8% / 15,2% vs AssemblyAI. AssemblyAI segue padrão global.",
        },
        {
            id: "4D", stage: 4, track: "v2", status: "plan", statusLabel: "⏳ Planejado",
            meta: "Estimativa: ~4–5 dias",
            origin: "NOVOS_PLANOS_IAS_2026-11.md (§10) · proofcut + ffmpeg-skill",
            title: "Verificação Pós-Render (proofcut) & Smart Cut",
            deps: ["1C", "2C"], unlocks: ["4E"],
            whyOrder: "Apoia-se nos Video Receipts do 1C e na paridade visual fechada em 2C para auditar o MP4 acabado.",
            whatBreaks: "Rodar Smart Cut em clipes com cor, velocidade ou efeitos causaria saltos de cor/tempo na junção dos GOPs.",
            metaphor: "O inspetor de qualidade que confere o rolo finalizado quadro a quadro — mais atalho sem recodificar cortes simples.",
            practical: "Após exportar, o proofcut verifica total de quadros, duração, LUFS e até confere falas por ASR; cortes retos sem efeitos exportam muito mais rápido por Smart Cut.",
            importance: "Transforma a entrega final em processo verificável e reduz drasticamente tempo de export em cortes secos.",
            diagram: [
                { t: "Export MP4", s: "Smart Cut se corte seco", c: "cyan" },
                { t: "proofcut", s: "nb_read_frames + LUFS", c: "emerald" },
                { t: "Video Receipt", s: "selo aprovado ou alerta", c: "violet" },
            ],
            code: {
                lang: "Python", label: "Guarda do Smart Cut + auditoria proofcut",
                lines: [
                    "if {{clip.has_no_effects_or_speed()::Smart Cut só é seguro em cortes diretos; qualquer filtro de cor, crop ou speed exige re-encode limpo.}}:",
                    "    export_smart_cut_gop_edges(clip) # recodifica só as bordas do GOP",
                    "receipt = {{proofcut.verify(output_mp4, expected_frames, target_lufs)::Conta quadros reais com ffprobe (nb_read_frames) e checa loudness final antes de dar OK.}}",
                ],
            },
            files: ["src/export/video_render/comando.py", "src/export/proofcut.py"],
            journey: "Smart Cut estritamente proibido em trechos com efeitos, transformação ou alteração de velocidade.",
        },
        {
            id: "4E", stage: 4, track: "v2", status: "plan", statusLabel: "⏳ Fase 0: pesquisa + perguntas",
            meta: "Estimativa: ~1,5–2 semanas (após a Fase 0)",
            origin: "PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md (§2) · Pesquisa 19/08",
            title: "Central de Exportação: aba própria + fila sem travar a edição",
            deps: ["2D", "4B", "4D"], unlocks: ["5G"],
            whyOrder: "Junta num lugar só formatos que ainda estão nascendo: a rota de legendas (4B), o proofcut como etapa final do job (4D) e as abas de sequência (2D).",
            whatBreaks: "Fazer a fila antes do 4B e do 4D obrigaria a refazer a aba quando legendas e proofcut chegassem; e o PBCore (5G) sem a Central viraria mais um botão solto.",
            metaphor: "Trocar o balcão improvisado de cada laboratório por uma expedição única, com fila de entregas que anda sozinha enquanto você continua montando.",
            practical: "Clique direito no intervalo IN/OUT, 'Adicionar à fila', e siga editando: vídeo, .otio/.xml/.edl, legendas, projeto e catálogo saem pela mesma aba, sem modal cobrindo a timeline.",
            importance: "Hoje o servidor recusa um segundo render da mesma timeline e não existe fila de verdade; a Central resolve isso e reorganiza o visual da exportação.",
            diagram: [
                { t: "Botão direito no IN/OUT", s: "Adicionar à fila", c: "cyan" },
                { t: "Fila em segundo plano", s: "reordenar · pausar · retomar", c: "violet" },
                { t: "Aba Exportar", s: "vídeo · timeline · legenda · catálogo", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Ponto de partida: src/api/routes/narrative.py (render_timeline_video)",
                lines: [
                    "if em_andamento:",
                    "    raise HTTPException(",
                    "        {{status_code=409::Hoje um segundo render da mesma timeline é recusado. A fila do 4E aceita vários trabalhos e os executa em ordem, sem travar a edição.}},",
                    "        detail=f'Já existe um render desta timeline em andamento ({pedido.chave_tarefa}).')",
                ],
            },
            files: ["src/ui/js/exportVideo.js", "src/core/tasks.py", "src/api/routes/narrative.py", "src/ui/js/timelineInteraction.js"],
            journey: "Fase 0 obrigatória: pesquisar Media Encoder, Render Queue do Resolve, Compressor e HandBrake, e fazer as 11 perguntas ao usuário (aba no dock ou espaço inteiro, quantos jobs simultâneos, congelar a sequência ao entrar na fila, persistência, presets próprios, notificação, visual). H4 compartilhado com 3C no Trem 4: sequenciar.",
        },
        {
            id: "4F", stage: 4, track: "v1", status: "wip", statusLabel: "🟡 Mini-item na main · rev. T4 pendente",
            meta: "Mini-item em 06c2873 (30/12/2026) · Roteiro completo: ~1–1,5 sem após Fase 0",
            origin: "PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md (§4) · Pesquisa 19/08 (Forscene)",
            title: "Roteiro de Papel entre Entrevistas (Paper Edit)",
            deps: ["2D", "4C"], unlocks: [],
            whyOrder: "Espera o 4C decidir onde a transcrição vai morar (transcript ou dialogue_*) e as abas do 2D para enviar o roteiro a uma sequência nova.",
            whatBreaks: "Construir o roteiro sobre a tabela de transcrição antes do 4C obrigaria a refazê-lo quando o destino único das palavras for decidido.",
            metaphor: "A mesa de papel do documentarista: recortar falas de várias entrevistas, colar na ordem da história e só então levar para a ilha.",
            practical: "Buscar falas em todas as entrevistas do projeto, arrastar para um documento, reordenar e mandar tudo de uma vez para a timeline. (Mini-item já na main: escolher se a fala entra na agulha empurrando o resto, sobrescrevendo ou no fim.)",
            importance: "A inserção de falas de uma entrevista já existe; o 4F acrescenta a montagem entre várias, o fluxo central do documentário.",
            diagram: [
                { t: "Busca nas transcrições", s: "todas as entrevistas", c: "violet" },
                { t: "Roteiro de papel", s: "reordenar blocos de fala", c: "cyan" },
                { t: "Sequência nova (2D)", s: "envio em lote", c: "emerald" },
            ],
            code: {
                lang: "JavaScript", label: "Ponto de partida: src/ui/js/panels.js (botão 'Inserir fala na Timeline')",
                lines: [
                    "TIMELINE_STATE.{{insertSpeechCut::Já insere uma fala de UMA entrevista, em A1 ou A2 conforme o falante. O roteiro de papel vai chamar isso em lote, na ordem do documento.}}(STATE.activeVideo.id, d.start_time, d.end_time, {",
                    "    speakerId: d.speaker_id, isSecondary, audioTrackId: targetTrack",
                    "});",
                ],
            },
            files: ["src/ui/js/panels.js", "src/ui/js/timelineState.js"],
            journey: "Mini-item entregue e funcional na main em 06c2873 (30/12/2026): inserir fala na agulha ou no fim com 3 modos no HUD de seleção, botão da bolha e menu de contexto (Na agulha / Ripple com Sync Lock, Sobrescrever / Overwrite, No fim), lembrando a última escolha. Evidências verificadas em evidencias/2026-12-30_4g-4f-5j/ (207/207 pytest, 15/16 Node — única falha pré-existente em player.js:837, prints reais e timeline ID 73), MAS FALTA A REVISÃO CRUZADA T4 NO CLAUDE CODE. Para o Roteiro de Papel completo entre várias entrevistas, a Fase 0 segue obrigatória (pesquisar Forscene/Blackbird, ScriptSync, Text-Based Editing do Premiere, Descript, Reduct e Trint; perguntar onde o roteiro mora, se mistura notas de B-roll, granularidade e folgas; guardar como tipo de sequência exige Gate H3).",
        },
        {
            id: "4G", stage: 4, track: "a2", status: "done", statusLabel: "✅ Na main (06c2873) · rev. T4 pendente",
            meta: "Commits 6abad4a, e129a53, b6a10e5, 06c2873 · Gate H3 (SCHEMA_VERSION = 4)",
            origin: "PLANO_4G_VOCABULARIO_DO_PROJETO.md (4G.1–4G.5) · teste AssemblyAI keyterms_prompt (5f6e43d)",
            title: "Vocabulário do Projeto: nomes certos na transcrição e nas legendas",
            deps: ["4B", "4C"], unlocks: [],
            whyOrder: "Usa a base de legendas do 4B (aviso 4G.3) e os motores/transcrição do 4C para corrigir nomes próprios sem retranscrever o acervo.",
            whatBreaks: "Sem uma fonte única (créditos + roteiro + cadastro), ~290 nomes próprios saem errados na transcrição (ex.: 'Karin' certa 1× e errada 85×) e regras antigas em person.aliases chegam a contradizer os créditos do filme.",
            metaphor: "Entregar ao estenógrafo e ao legendador o caderno oficial de elenco e equipe antes — e um revisor ortográfico de nomes próprios depois.",
            practical: "Fonte única vocabulario_do_projeto() priorizando os créditos, curadoria do cadastro, revisão sem retranscrever (automática só com 0 falsos; resto como sugestão com histórico e desfazer 1→1 e N→1), aviso 'NOME_SUSPEITO' nas legendas e no Índice, regras de estilo em fonte única JSON, keyterms_prompt / initial_prompt / hotwords no ASR e tools MCP.",
            importance: "Resolve nomes próprios em todo o acervo (teste de aceitação: 437 vídeos do projeto 2) com relatório antes de gravar.",
            diagram: [
                { t: "vocabulario_do_projeto()", s: "créditos > roteiro > cadastro", c: "amber" },
                { t: "Revisão 4G.2 (H3 v4)", s: "transcript_correcao + desfazer", c: "cyan" },
                { t: "4G.3–4G.5 + ASR + MCP", s: "NOME_SUSPEITO · JSON único · hotwords", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Camadas do 4G sobre fonte única de vocabulário",
                lines: [
                    "vocab = {{vocabulario_do_projeto(project_id)::Une créditos (prioridade máxima), roteiro, cadastro confirmado e dicionário errado→certo em uma única fonte.}}",
                    "sugestoes = revisar_transcricao_sem_retranscrever(conn, vocab)  # revisão e desfazer 1→1 e N→1",
                    "params = {'keyterms_prompt': {{vocab.termos_chave()::Injetado na AssemblyAI, Deepgram, Whisper (initial_prompt) e Parakeet hotwords opt-in (asr.parakeet_hotwords = False).}}}",
                ],
            },
            files: ["src/nlp/name_fixer.py", "src/transcription/motores.py", "src/db/schema.py", "src/legendas/regras_estilo.json", "src/ui/js/legendasUI.js", "src/ui/js/vocabularioUI.js"],
            journey: "Fase 0 concluída em 21/12/2026 (5f6e43d). Em 22/12/2026 entraram AssemblyAI/Deepgram + transcript_correcao (6abad4a), créditos conferidos antes de transcrever (e129a53) e ficha técnica ligada ao cadastro (b6a10e5). Em 30/12/2026 (06c2873) o bloco foi concluído na main junto ao Gate H3 (SCHEMA_VERSION = 4: production_doc.doc_type='credits', entity.realm='referencia', colunas regra/nivel em transcript_correcao): vocabulario_do_projeto, revisão e desfazer correções (1→1 e N→1), 7 rotas /api/vocabulario/*, 4G.5 regras de estilo em fonte única JSON (src/legendas/regras_estilo.json + JS + Python + exportadores), 4G.4 Whisper initial_prompt + Parakeet hotwords opt-in (asr.parakeet_hotwords = False), 4G.3 aviso NOME_SUSPEITO nas legendas/Índice + vocabularioUI.js + realm='referencia' em Entidades e tools MCP revisar_nomes/aplicar_correcao_nome (lite=12, full=34). Funcional na main com evidências em evidencias/2026-12-30_4g-4f-5j/ (207/207 pytest, 15/16 Node — única falha pré-existente em player.js:837, prints reais e timeline ID 73), MAS FALTA A REVISÃO CRUZADA T4 NO CLAUDE CODE.",
        },
        {
            id: "4H", stage: 4, track: "v2", status: "plan", statusLabel: "⏳ Decisões UX ✅ · bancada 4H.0",
            meta: "CPU-first (4H.1–4H.3) + Estação GPU/Foley (4H.4–4H.5)",
            origin: "PLANO_4H_CIRURGIA_DIALOGO_ROOM_TONE.md · PLANO_SERIE_VIDEOS_AUDIO_TALHO.md",
            title: "Cirurgia de Diálogo, Room Tone & Micro-Edição de Fala",
            deps: ["2B", "4C"], unlocks: ["4I"],
            whyOrder: "Usa o alinhamento forçado CTC PT-BR do 4C e a cadeia não-destrutiva audio_render/DPDFNet do 2B para preencher lacunas e remendar falas sem quebrar a paridade Player × Export.",
            whatBreaks: "Sem Production Fill (gaps), cortes em cenas ruidosas caem para silêncio digital ou somam +3 dB (double noise floor); e TTS isolado falha em rabichos < 300 ms por falta de coarticulação e descasamento de sala.",
            metaphor: "Um cirurgião de som: colhe o silêncio real da própria sala, conserta o ponto final e rouba um '-s' verdadeiro da entrevista — deixando a IA pesada só para quando o take realmente não tem salvação.",
            practical: "Trilha CPU-first (ordem 4H.1 → 4H.2 → 4H.3): Auto Room Tone (Static PSD+SCM e Complex Markov+WSOLA) em modo Preencher Gaps, snap fonético 1–3 ms, botão Fechar Frase (H+L* L%), Phoneme Harvester sob demanda (clipe, IN–OUT ou timeline inteira) com botão direito forte, Acoustic Matching CPU e QA ONNX. Trilha Estação GPU (4H.4–4H.5): STS (ChatterboxVC/Seed-VC), Inpainting PT-BR (VoiceCraft-X/F5-TTS) em duas vias sem proibir uso GPL/NC onde permitido nem bloquear o editor, e futuro Modo Foley.",
            importance: "Resolve cortes secos, rabichos perdidos e Frankenbites dentro do próprio Talho com transparência total ligada ao relatório 4I — e gera uma série didática de 11 episódios na estética do app.",
            diagram: [
                { t: "4H.1 Auto Room Tone", s: "CPU · Static/Complex · Gaps", c: "cyan" },
                { t: "4H.2–4H.3 Cirurgia & QA", s: "TD-PSOLA · Harvester · ONNX", c: "emerald" },
                { t: "4H.4–4H.5 GPU & Foley", s: "STS/Inpainting · 2 vias · 4I", c: "violet" },
            ],
            code: {
                lang: "Python", label: "Contratos não-destrutivos sobre audio_render (4H.1–4H.4)",
                lines: [
                    "wav = {{gerar_room_tone(clipe, modo='auto', alvo='gaps')::Colhe ilhas limpas (Silero VAD + guard bands) ou residual do DPDFNet; evita double noise floor (+3 dB).}}",
                    "cands = {{harvester.buscar(escopo='in_out', speaker_id=sid, fone='s')::Busca sob demanda por clipe, IN–OUT ou timeline inteira no mesmo falante (zero alucinação).}}",
                    "audio_render.proveniencia = 'real_harvest'  # ou 'dsp_prosodia' | 'ia_sts' | 'ia_inpainting' | 'ia_foley' → alimenta o 4I",
                ],
            },
            files: ["src/audio/room_tone.py", "src/audio/snap_fonetico.py", "src/audio/cadencia.py", "src/audio/phoneme_harvester.py", "src/audio/acoustic_match.py", "src/audio/qa_emenda.py"],
            journey: "Pesquisa técnica e 7 decisões de UX fechadas em 22/12/2026 (PLANO_4H_CIRURGIA_DIALOGO_ROOM_TONE.md §5). Pendente bancada auditiva 4H.0 no Making of Monstro antes de abrir a worktree de código. Acompanhada pela série didática 'Cirurgia do Som' (PLANO_SERIE_VIDEOS_AUDIO_TALHO.md).",
        },
        {
            id: "4I", stage: 4, track: "a1", status: "plan", statusLabel: "⏳ Fase 0: pesquisa + perguntas",
            meta: "Novo em 22/12/2026 · Exportável na Central 4E",
            origin: "Decisão do usuário no 4H (22/12/2026) · GRANDE_PLANO_UNIFICADO_2026-11.md",
            title: "Relatório de Proveniência, Uso de IA & Memória de Trabalho",
            deps: ["4D", "4E", "4H"], unlocks: [],
            whyOrder: "Em vez de bloquear o editor/diretor/produtor sobre usar ou não IA, agrega automaticamente os registros de proveniência (4H, 4G, 3B, 4D, 5F, 7C) e sai como formato dentro da Central de Exportação (4E).",
            whatBreaks: "Sem um relatório único consolidado, na hora de entregar a festivais, emissoras ou jurídico, ninguém lembra qual modelo/licença (permissiva × GPL × CC-BY-NC) foi aplicado em cada corte.",
            metaphor: "O livro de bordo e certidão do filme: você decide livremente cada recurso na ilha, e no fim sai um relatório pronto pro jurídico e pra memória técnica do trabalho.",
            practical: "Gera dossiê exportável (PDF, Markdown, JSON, CSV) listando cada intervenção de IA/DSP, áudios/vídeos afetados, revisões humanas, Video Receipts e licenças dos modelos usados — com zero bloqueio criativo.",
            importance: "Garante segurança jurídica/clearance em entregas comerciais e transparência total em documentários sem engessar quem monta.",
            diagram: [
                { t: "Fontes do Projeto", s: "4H · 4G · 3B · 4D · 5F · 7C", c: "cyan" },
                { t: "Agregador 4I", s: "proveniência + licenças", c: "amber" },
                { t: "Central 4E", s: "PDF · MD · JSON · CSV", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Agregação de proveniência e licenças (esboço Fase 0)",
                lines: [
                    "dossie = {{compilar_relatorio_proveniencia(project_id, timeline_id)::Lê audio_render (4H), transcript_correcao (4G), receipts (4D), campos de direitos (5F) e jobs GPU (7C).}}",
                    "# Sem bloqueio ao editor: só registra e destaca modelos GPL / CC-BY-NC para o jurídico e memória de trabalho",
                ],
            },
            files: ["src/export/"],
            journey: "Criado em 22/12/2026 a partir da decisão #5 do 4H: o Talho não bloqueia o uso de IA; registra tudo para o jurídico e para o relatório final de trabalho. Fase 0 obrigatória antes de codar.",
        },
        {
            id: "4J", stage: 4, track: "a1", status: "plan", statusLabel: "⏳ Fase 0: medição + perguntas",
            meta: "Novo em 22/12/2026 · ~1 sem",
            origin: "Pedido do usuário (22/12/2026) · GRANDE_PLANO_UNIFICADO_2026-11.md, Estágio 4J",
            title: "Limpeza Automática com Quarentena",
            deps: ["2D"], unlocks: [],
            whyOrder: "Parte da aba de cópias de exportação do painel Abrir timeline, que já reconhece o que é cópia. Guardar a quarentena no banco pede um Gate H3.",
            whatBreaks: "Apagar sem prazo e sem conferência pode levar o único arquivo utilizável: com o HD dos originais desligado, o proxy é a única cópia que toca.",
            metaphor: "A lixeira da ilha com etiqueta de data: o que sobra vai para uma caixa, fica lá um tempo e só depois é jogado fora.",
            practical: "Cópias de exportação, temporários, proxies inativos e caches viram candidatos, saem das listas e esperam em quarentena. Dá para restaurar até o prazo vencer, ver quanto espaço cada tipo ocupa e liberar na hora, com confirmação.",
            importance: "Recupera espaço em disco sem risco: o padrão é desligado, e mídia original nunca entra na limpeza.",
            diagram: [
                { t: "Candidato", s: "sobra reconhecida", c: "amber" },
                { t: "Quarentena", s: "fora da lista · restaurável", c: "cyan" },
                { t: "Apagado", s: "só com prazo vencido", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Regra de segurança dos proxies (esboço da Fase 0)",
                lines: [
                    "def proxy_pode_sair(proxy):",
                    "    return {{original_acessivel_agora(proxy)::Os brutos vivem em HD externo: com ele desligado, o proxy fica.}} and not {{em_uso(proxy)::Usado por timeline, aba aberta ou tarefa em andamento.}}",
                ],
            },
            files: ["src/ui/js/timelineCatalogo.js", "src/worker_audio.py"],
            journey: "Fase 0 obrigatória: medir, só lendo, quanto cada tipo ocupa e perguntar os prazos, o que nasce ligado e onde aparece o aviso. Nada é apagado antes disso.",
        },
        {
            id: "5A", stage: 5, track: "a2", status: "plan", statusLabel: "⏳ Planejado",
            meta: "Estimativa: ~1–1,5 semana",
            origin: "ORDEM_DAS_ANALISES.md · PROPOSTA_BUSCA_OBJETOS.md · Chats 03/04",
            title: "Saneamento de Busca, VideoSeek & Busca por Objetos",
            deps: ["4C"], unlocks: ["5B", "5C"],
            whyOrder: "Conserta falhas silenciosas da busca atual (limite 100, LIKE inteiro, barras pretas) antes de indexar OCR e gerar mapas visuais.",
            whatBreaks: "Vídeos verticais ou com tarja preta distorcem a pontuação CLIP; buscas visuais truncavam em 100 itens; e capiau_images local precisava de reconstrução.",
            metaphor: "Limpar as lentes e tirar as molduras pretas das fotos antes de catalogar todo o arquivo.",
            practical: "Chips clicáveis de filtro por facetas na busca, busca por objetos/finalidade roteada sem API paga e resultados completos sem corte arbitrário em 100.",
            importance: "Multiplica a precisão da busca local com custo zero de API externa.",
            diagram: [
                { t: "VideoSeek Crop", s: "remove tarjas pretas", c: "amber" },
                { t: "Qdrant + SQLite", s: "pagina + video.title + tokens", c: "cyan" },
                { t: "intent_router", s: "objetos + chips facetas", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Saneamento semantic.py + rag.py + VideoSeek",
                lines: [
                    "# Antes: semantic.py:513 travava em limit=100 e rag.py fazia LIKE '%query inteira%'",
                    "clean_frame = {{videoseek.crop_static_black_bars(frame)::Remove letterbox/pillarbox estático antes do CLIP e do dHash para não comparar barras pretas!}}",
                    "results = {{qdrant.scroll_paginated::Pagina resultados em vez de cortar no item 100 e injeta video.title direto no payload.}}(collection='capiau_images')",
                ],
            },
            files: ["src/search/semantic.py", "src/search/rag.py", "src/search/intent_router.py", "src/ai/prompt_registry.py"],
            journey: "Resolver também os 2 prompts mortos detectados pela auditoria no PROMPT_REGISTRY (photo_vision e triage_batch_title). Gancho Índice (Onda V / 5A-idx): busca semântica filtrada só aos clipes já montados na sequência e alerta de Repetição Semântica.",
        },
        {
            id: "5B", stage: 5, track: "a2", status: "plan", statusLabel: "⏳ Planejado",
            meta: "Estimativa: ~1 semana",
            origin: "NOVOS_PLANOS_IAS_2026-11.md (§4) · 05_continuidade_C.md",
            title: "OCR Local (PP-OCRv6) + visual_memory Cacheado",
            deps: ["1B", "5A"], unlocks: ["5C"],
            whyOrder: "Usa RapidOCR em CPU gravando primeiro no SQLite para alimentar o vínculo automático com cenas do roteiro (5C) e a leitura pelo MCP.",
            whatBreaks: "Se o OCR gravasse direto só no Qdrant ou sem hash de invalidação, o visual_memory ficaria obsoleto após novas triagens.",
            metaphor: "Um assistente que lê cada claquete e placa na imagem e cola um resumo sempre em dia na mesa da IA.",
            practical: "Identifica número de cena/take na claquete (varredura de 2–3 fps nos 5s iniciais/finais) e acha textos que aparecem em tela nas buscas.",
            importance: "Automatiza vínculo de takes ao roteiro sem depender de visão em nuvem paga.",
            diagram: [
                { t: "RapidOCR (CPU)", s: "2-3 fps nas pontas (claquete)", c: "cyan" },
                { t: "SQLite (primeiro)", s: "video_keyframe + video_ocr", c: "emerald" },
                { t: "visual_memory", s: ".json/.md cache por hash", c: "violet" },
            ],
            code: {
                lang: "Python", label: "Pipeline OCR + memória visual cacheada",
                lines: [
                    "ocr_hits = {{rapidocr.scan_clapper(video_path, fps=2.5, edge_seconds=5)::Detector tiny + reconhecedor small em CPU (Apache-2.0) focado nos 5s iniciais e finais.}}",
                    "db.save_ocr_first(video_id, ocr_hits) # SQLite sempre antes do Qdrant",
                    "{{compile_visual_memory_if_hash_changed::Só recompila visual_memory.json/.md quando o estado do projeto muda — leitura instantânea pelo MCP!}}(project_id)",
                ],
            },
            files: ["src/vision/ocr_pipeline.py", "src/db/schema.py", "src/ai/visual_memory.py"],
            journey: "Nota da auditoria: o .venv atual já possui onnxruntime instalado para rodar RapidOCR 3.9 em CPU.",
        },
        {
            id: "5C", stage: 5, track: "a2", status: "plan", statusLabel: "⏳ Planejado",
            meta: "Estimativa: ~1 semana",
            origin: "NOVOS_PLANOS_IAS_2026-11.md (§8) · PLANO_IMPLEMENTACAO.md (P3)",
            title: "Capitularização Multimodal & Cobertura de Roteiro",
            deps: ["1B", "4C", "5A", "5B"], unlocks: ["5D"],
            whyOrder: "Funde silêncio, falantes, texto e saltos visuais em capítulos reais e cria a tabela scene_media com chaves estáveis antes das matrizes 5D.",
            whatBreaks: "A tabela media_segment atual bloqueia kind='chapter' por constraint, e replace_scenes_for_doc apagaria vínculos se não usar chaves estáveis.",
            metaphor: "Dividir entrevistas longas em capítulos de DVD e cruzar cada cena do roteiro com os takes já gravados.",
            practical: "Mostra automaticamente os tópicos de uma entrevista (marcadores exportáveis em OTIO) e gera relatório de quais cenas do roteiro ainda estão sem cobertura.",
            importance: "Liga finalmente o roteiro escrito ao material filmado de forma duradoura.",
            diagram: [
                { t: "Sinais Multimodais", s: "silêncio + speaker + CLIP", c: "cyan" },
                { t: "media_chapter", s: "tabela dedicada + OTIO", c: "emerald" },
                { t: "scene_media (P3)", s: "chaves estáveis de cena", c: "violet" },
            ],
            code: {
                lang: "SQL / Python", label: "Nova tabela dedicada + estabilidade de cenas",
                lines: [
                    "CREATE TABLE media_chapter ( id TEXT PRIMARY KEY, video_id INT, start_s REAL, title TEXT ); -- {{não força media_segment.kind::Evita violar a constraint CHECK existente em media_segment.}}",
                    "def replace_scenes_for_doc(doc_id, new_scenes):",
                    "    # {{Chave estável de scene::Preserva os vínculos existentes em scene_media mesmo quando o roteiro é reimportado ou revisado!}}",
                ],
            },
            files: ["src/db/schema.py", "src/narrative/chapters.py", "src/narrative/script_extract.py"],
            journey: "Integrar também PySceneDetect save-chapters / FFmetadata e os 5 scripts de 08_plano_sequencia. Gancho Índice (Onda V / 5C-idx): coluna Cena/Capítulo, alerta de cenas sem cobertura e diagnóstico de Ritmo Visual / Jump Cuts (shot_scale + motion_label).",
        },
        {
            id: "5D", stage: 5, track: "a2", status: "plan", statusLabel: "⏳ Planejado",
            meta: "Estimativa: ~1,5–2 semanas",
            origin: "NOVOS_PLANOS_IAS_2026-11.md (§7)",
            title: "5 Visualizações Operacionais & Knowledge Graph",
            deps: ["5C"], unlocks: ["6A"],
            whyOrder: "As 3 primeiras visualizações rodam sobre a rota já existente similar-batch; Matriz e Storyline dependem da tabela scene_media do 5C.",
            whatBreaks: "A rota citada em rascunhos antigos ('batch-similar') não existe (a real é /api/media/similar-batch em media.py:503), e relation tem um CHECK restritivo.",
            metaphor: "Olhar o acervo inteiro de helicóptero através de 5 painéis: linha do tempo, mapa de cores/temas, constelação visual e grafo narrativo.",
            practical: "Swimlane Temporal, Treemap por categoria/confiança, Mapa 2D CLIP (PCA+t-SNE), Matriz Cena×Material e Storyline de personagens (com sync opcional curado com Obsidian).",
            importance: "Ajuda montador e diretor a enxergarem buracos narrativos e acervos repetidos num relance.",
            diagram: [
                { t: "Onda 1 (imediata)", s: "Swimlane · Treemap · CLIP 2D", c: "cyan" },
                { t: "Onda 2 (pós-5C)", s: "Matriz Cena · Storyline", c: "violet" },
                { t: "Migra relation", s: "destrava Knowledge Graph", c: "emerald" },
            ],
            code: {
                lang: "Python / JS", label: "Rota real media.py:503 + migração Knowledge Graph",
                lines: [
                    "# Rota verificada no código real (media.py:503), invalidada em /api/search/reindex:",
                    "GET /api/media/{{similar-batch::Rascunhos citavam 'batch-similar', mas o endpoint real no backend é 'similar-batch'!}} -> calcula coordenadas PCA + t-SNE",
                    "-- Migração em schema.py:363-373 para o Evidence/Knowledge Graph:",
                    "ALTER TABLE relation ... -- remove CHECK restritivo para aceitar relações semânticas entre cenas, pessoas e evidências",
                ],
            },
            files: ["src/api/routes/media.py", "src/db/schema.py", "src/ui/js/visualizations.js"],
            journey: "Obsidian entra apenas como sincronização opcional do grafo curado após migrar o CHECK da tabela relation, nunca substituindo a busca vetorial.",
        },
        {
            id: "5E", stage: 5, track: "a2", status: "plan", statusLabel: "⏳ Quando priorizar",
            meta: "Evolução real de reconhecimento facial e separação de vozes",
            origin: "PLANO_MODERNIZACAO_ANALISES_IA_2026.md",
            title: "ArcFace 512-d Real & VoxLock",
            deps: ["0C"], unlocks: ["6D"],
            whyOrder: "Soma um reconhecimento facial mais forte (SCRFD + ArcFace 512-d) ao YuNet + SFace 128-d atual, que fica como motor leve para CPU fraca; só o fallback silencioso por histograma Sobel sai. Planos antigos achavam a troca já feita.",
            whatBreaks: "Confiar no estado atual sem corrigir local_backend.py mistura embeddings reais com fallback de histograma 512-d inútil para faces.",
            metaphor: "Trocar uma lupa embaçada de brinquedo por biometria facial real de cinema.",
            practical: "Escolher o motor de rostos: o leve de hoje (YuNet + SFace) para máquinas fracas ou o ArcFace 512-d, mais fiel em ângulos e luzes ruins, com modo Comparar; e teste de separação de vozes sobrepostas (VoxLock).",
            importance: "Corrige a maior divergência encontrada entre documentação antiga e código em produção.",
            diagram: [
                { t: "Remove fallback Sobel", s: "local_backend.py", c: "rose" },
                { t: "SCRFD + ArcFace 512-d", s: "face_engine + pipeline", c: "emerald" },
                { t: "VoxLock", s: "vozes sobrepostas", c: "violet" },
            ],
            code: {
                lang: "Python", label: "Substituição genuína no FacePipeline / LocalBackend",
                lines: [
                    "# Antes: planos diziam ArcFace ativo, mas face_engine.py ainda rodava SFace 128-d e Sobel!",
                    "embedding = {{arcface_engine.extract_512d(aligned_face)::Extrator ArcFace genuíno de 512 dimensões sem fallback silencioso para histograma Sobel.}}",
                ],
            },
            files: ["src/vision/face_engine.py", "src/vision/face_pipeline.py", "src/search/local_backend.py"],
            journey: "Auditoria expôs 5 divergências graves no PLANO_MODERNIZACAO_ANALISES_IA_2026.md que serão saneadas aqui. Em 11/12/2026 o teste do EmbeddingGemma 2 saiu deste bloco e virou o 5I. Diretriz de 18/12/2026: modernizar somando motores, não tirando (cada motor com seus embeddings e agrupamentos); mínimo de amostras do agrupamento unificado em 3. Gancho Índice (Onda V / 5E-idx): após ArcFace 512-d real, libera sub-visão Tempo de Tela por pessoa, badge ROSTO SEM NOME e Planilha de Elenco/Direitos de Imagem (.csv).",
        },
        {
            id: "5F", stage: 5, track: "a1", status: "plan", statusLabel: "⏳ Fase 0: pesquisa + perguntas",
            meta: "Estimativa: ~1,5 semana (após a Fase 0) · Gate H3",
            origin: "PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md (§3) · Pesquisa 19/08 (CatDV)",
            title: "Campos de Catálogo Personalizados (estilo CatDV)",
            deps: ["1B"], unlocks: ["5G"],
            whyOrder: "Mexe no banco (Gate H3) e deve entrar no mesmo Gate que criar as tabelas do OCR (5B) e dos capítulos (5C), para não abrir três migrações seguidas.",
            whatBreaks: "Sem os campos de direitos e autorização, o catálogo PBCore (5G) e a planilha de direitos de imagem do Índice (5E-idx) sairiam vazios justamente no que a produtora mais precisa.",
            metaphor: "A ficha de catalogação que o arquivista desenha do jeito do acervo dele, em vez de aceitar só as colunas que vieram de fábrica.",
            practical: "Criar campos como 'Autorização de imagem assinada?', 'Local', 'Direitos' e 'Usar no corte?' (estrelas), preencher em lote e filtrar a busca por eles.",
            importance: "Leva para o Talho o controle de direitos e autorizações que uma produtora precisa para entregar e licenciar material.",
            diagram: [
                { t: "Definir campo", s: "texto · lista · sim/não · data", c: "amber" },
                { t: "Preencher", s: "clipe inteiro ou trecho", c: "cyan" },
                { t: "Filtrar e exportar", s: "busca · Índice · PBCore", c: "emerald" },
            ],
            code: {
                lang: "SQL", label: "Ponto de partida: campos fixos de video em src/db/schema.py",
                lines: [
                    "CREATE TABLE video (",
                    "    ..., title, description, summary, {{tags::Hoje só existem campos fixos. O 5F deixa o usuário criar os próprios, sem programador e sem nova migração a cada campo.}}, category, ...",
                    ");",
                ],
            },
            files: ["src/db/schema.py", "src/db/operations.py", "src/ui/js/library.js", "src/ui/js/searchParser.js"],
            journey: "Fase 0 obrigatória: pesquisar CatDV, iconik, Frame.io e metadados XMP do Premiere/Resolve, e perguntar se os campos valem por projeto ou como modelos, quais tipos, por clipe ou por trecho, se a IA pode sugerir valores e quais campos acendem alerta. sync.py precisa levar as tabelas novas.",
        },
        {
            id: "5G", stage: 5, track: "v2", status: "plan", statusLabel: "⏳ Fase 0: pesquisa + perguntas",
            meta: "Estimativa: ~3–5 dias (após a Fase 0)",
            origin: "PLANO_EXPORTACAO_CATALOGO_ROTEIRO.md (§5) · triagem arquivada PLANO_PESQUISA_19082026.md",
            title: "Catálogo Exportável CSV + PBCore",
            deps: ["4E", "5F"], unlocks: [],
            whyOrder: "Mora dentro da Central de Exportação (4E) e precisa dos campos de direitos do 5F para ter valor para quem recebe o catálogo.",
            whatBreaks: "Criar tabelas pbcore_* no banco duplicaria o schema e criaria dois lugares para a mesma verdade; PBCore é formato de troca, não de armazenamento.",
            metaphor: "Imprimir a ficha do acervo num formulário oficial que qualquer cinemateca ou arquivo sabe ler, sem precisar do Talho instalado.",
            practical: "Entregar o acervo decupado a um cliente, ao CriaLab/UEG ou a uma cinemateca em planilha ou em PBCore, direto da aba Exportar.",
            importance: "Argumento de venda do licenciamento: o catálogo do cliente nunca fica preso ao Talho.",
            diagram: [
                { t: "Projeto → Collection", s: "o conjunto", c: "amber" },
                { t: "Vídeo → Asset + Instantiation", s: "metadados + arquivo", c: "cyan" },
                { t: "CSV · PBCore XML", s: "validado no XSD", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Esboço do mapeador (a decidir na Fase 0)",
                lines: [
                    "{{asset::Camada intelectual do PBCore: título, descrição, assuntos e direitos, vindos de video e dos campos do 5F.}} = {'title': video.title, 'description': video.summary, 'rights': campos['Direitos']}",
                    "{{instantiation::Camada física: o arquivo em si, com dados técnicos que o Talho já guarda.}} = {'identifier': video.hash, 'duration': video.duration, 'frameRate': video.fps}",
                ],
            },
            files: ["src/export/catalogo.py", "src/api/routes/projects.py"],
            journey: "Fase 0 obrigatória: conferir o XSD oficial do PBCore e o que instituições brasileiras pedem (se ninguém pedir PBCore, o CSV vem primeiro), e perguntar para quem é a primeira entrega, um arquivo por mídia ou por projeto e o que nunca deve sair.",
        },
        {
            id: "5H", stage: 5, track: "a2", status: "plan", statusLabel: "⏳ Fase 0: pesquisa + perguntas",
            meta: "Novo em 11/12/2026 · teste offline em 07–08/10/2026",
            origin: "08_plano_sequencia.md · GRANDE_PLANO_UNIFICADO_2026-11.md, Estágio 5H",
            title: "Planos-sequência por Trechos",
            deps: [], unlocks: ["6D"],
            whyOrder: "Pesquisar e medir não dependem de nada; só gravar os trechos no banco principal espera o Gate H3 e a conciliação do 6D.",
            whatBreaks: "Um rótulo só para um take de dez minutos esconde o que muda dentro dele: estável, depois pan, depois zoom.",
            metaphor: "Em vez de uma etiqueta na lata inteira, uma anotação para cada mudança dentro do mesmo plano.",
            practical: "Takes contínuos longos divididos em trechos, cada um com escala, movimento e descrição, mais um relatório para revisar com o vídeo na tela e sinais na timeline.",
            importance: "Making of e documentário vivem de planos longos; achar o trecho certo dentro deles economiza horas.",
            diagram: [
                { t: "Take contínuo", s: "detector 10/10 no teste", c: "cyan" },
                { t: "Trechos", s: "escala · movimento · texto", c: "amber" },
                { t: "Revisão humana", s: "gabarito de 133 trechos", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Medida contra o gabarito (esboço da Fase 0)",
                lines: [
                    "gabarito = {{carregar_gabarito()::133 trechos marcados pelo autor em 08/10/2026.}}",
                    "acerto = {{medir(metodo, gabarito)::Toda mudança de método é medida aqui antes de valer.}}",
                ],
            },
            files: ["scripts/plano_sequencia_teste_relatorio.py", "src/vision/segmentation.py"],
            journey: "No teste de outubro, o modelo de visão acertou 98% das escalas e 72% dos movimentos, e o zoom ficou como ponto cego (3 de 26). A Fase 0 será refeita do zero numa máquina com RTX A4000. A base do movimento de câmera já foi recalibrada em 21/12 (f4b3fd7).",
        },
        {
            id: "5I", stage: 5, track: "a2", status: "plan", statusLabel: "⏳ Fase 0: bancada",
            meta: "Fase 0 só-leitura a qualquer momento · Fase 1 depois do 5A",
            origin: "PLANO_EMBEDDINGGEMMA2.md (revisto em 11/12/2026) · NOVOS_PLANOS_IAS_2026-11.md (§10)",
            title: "Bancada e Motores de Embedding (busca local multimodal)",
            deps: ["5A"], unlocks: [],
            whyOrder: "A bancada (Fase 0) só lê o banco e pode rodar já; colocar um motor novo no app (Fase 1) mexe em src/search/, a mesma pasta do saneamento do 5A, então vem depois dele.",
            whatBreaks: "Trocar o motor de busca sem medir no acervo real pode piorar justamente as buscas que o montador mais faz, e índices de modelos diferentes não se misturam.",
            metaphor: "Uma prova cega entre bibliotecários: cada um recebe as mesmas perguntas sobre o acervo e só fica quem achar o trecho certo mais vezes.",
            practical: "Buscar uma fala, um plano ou até um som ('aplausos', 'chuva') com uma frase só, comparando o motor atual com os novos lado a lado e votando no melhor resultado.",
            importance: "Os modelos multimodais novos (texto, imagem, vídeo e áudio num espaço só) podem unificar duas buscas que hoje não conversam, sem custo de API.",
            diagram: [
                { t: "Bancada", s: "6 motores · CPU e A4000", c: "amber" },
                { t: "Motores lado a lado", s: "coleções __motor", c: "cyan" },
                { t: "Comparar A/B", s: "votos viram teste", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Esboço da bancada (scripts/embeddings_comparar.py)",
                lines: [
                    "MOTORES = [",
                    "    {{'classico'::MiniLM + CLIP, o que roda hoje: é a régua.}},",
                    "    {{'gemma2'::EmbeddingGemma 2, em PyTorch e no onnx-community/embeddinggemma-2-ONNX int8/q4 (substitui o jinqiu193/trace, não encontrado).}},",
                    "    {{'wemm'::WeMM-Embedding-Omni-0.9B: lê o vídeo junto com a própria trilha de som.}},",
                    "    {{'jina5'::Jina v5 Omni: só teste, licença não comercial.}},",
                    "    {{'qwen3vl'::Qwen3-VL-Embedding-2B: texto, imagem e vídeo, sem áudio.}},",
                    "    {{'granite'::Granite 97M R2: só texto, mesma dimensão do MiniLM.}},",
                    "]",
                    "relatorio = {{medir(motor, conjunto)::Recall@5/10, MRR@10, latência, vazão, RAM e VRAM — no acervo Making of Monstro e nas buscas anotadas pelo usuário.}}",
                ],
            },
            files: ["scripts/embeddings_comparar.py", "src/search/motores_embedding.py", "src/search/semantic.py", "src/search/image_semantic.py"],
            journey: "Plano de 06/10 revisto em 11/12/2026: separado do 5E, jinqiu193/trace trocado pelo ONNX comunitário, máquina de testes com 64 GB de RAM e A4000 16 GB, e bancada ampliada com WeMM, Jina v5 Omni, Qwen3-VL-Embedding e Granite R2. Motor global × por projeto e indexação durante a análise × noturna ficaram para depois. Zero código até aqui.",
        },
        {
            id: "5J", stage: 5, track: "a2", status: "done", statusLabel: "✅ Na main (06c2873) · rev. T4 pendente",
            meta: "Commit 06c2873 (30/12/2026) · rev. T4 pendente",
            origin: "Pedido do usuário (22/12/2026) · GRANDE_PLANO_UNIFICADO_2026-11.md, Estágio 5J",
            title: "Leitor de Documentos: roteiro aberto no trecho achado",
            deps: ["5A"], unlocks: ["6E"],
            whyOrder: "Mexe na mesma pasta de busca do 5A, então vem depois dele. O trecho escolhido no leitor serve de fonte para as animações do 6E.",
            whatBreaks: "Antes a busca achava o trecho do roteiro, mas o cartão terminava ali: para ler o que vinha antes e depois, era preciso abrir o arquivo fora do Talho.",
            metaphor: "O assistente que não só diz que está no roteiro, mas abre o caderno na página e põe o dedo na linha.",
            practical: "Clicar no cartão de roteiro abre o documento na aba acoplável Leitor (docreader), rolado até o trecho e com ele destacado; traz índice de cenas com auto-recolhimento em painéis estreitos, Ver mais ocorrências na busca, Ctrl+F e cópia de trecho. Conectada à Busca, Docs e Chat.",
            importance: "Liga o que foi escrito ao que foi filmado, sem sair do editor.",
            diagram: [
                { t: "Busca / Docs / Chat", s: "Ver mais ocorrências", c: "cyan" },
                { t: "Offsets Qdrant + API", s: "para/part/char + cenas", c: "amber" },
                { t: "Aba Leitor (docreader)", s: "Ctrl+F · copiar trecho", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Offsets exatos gravados no índice Qdrant e expostos em GET /api/docs/{doc_id}",
                lines: [
                    "payload = {'doc_id': doc_id, 'filename': nome, 'text': trecho,",
                    "           {{'para_idx': p, 'part_idx': i, 'char_start': a, 'char_end': b::Offsets exatos do trecho no documento, usados pela aba Leitor (docreader) para rolar e destacar.}}}",
                ],
            },
            files: ["src/search/semantic.py", "scripts/reindexar_docs.py", "src/ui/js/main.js"],
            journey: "Implementado e funcional na main em 06c2873 (30/12/2026): offsets exatos (para_idx, part_idx, char_start, char_end) no índice Qdrant, Ver mais ocorrências em documentos na busca, GET /api/docs/{doc_id} com offsets de cenas, scripts/reindexar_docs.py (622 trechos reindexados no projeto 2) e nova aba acoplável Leitor (docreader, índice de cenas com auto-recolhimento em painéis estreitos, Ctrl+F e copiar trecho) conectada à Busca, Docs e Chat. Evidências verificadas em evidencias/2026-12-30_4g-4f-5j/ (207/207 pytest, 15/16 Node — única falha pré-existente em player.js:837, prints reais e timeline ID 73), MAS FALTA A REVISÃO CRUZADA T4 NO CLAUDE CODE.",
        },
        {
            id: "5N", stage: 5, track: "a2", status: "wip", statusLabel: "🟡 Em andamento (itens 2–4 na main)",
            meta: "Commits 537ae90 · 1d61574 (30–31/12/2026)",
            origin: "Pedido do usuário (26/12/2026) · GRANDE_PLANO_UNIFICADO_2026-11.md, Estágio 5N",
            title: "Tema decidido por fala e imagem",
            deps: [], unlocks: [],
            whyOrder: "Os itens 2, 3 e 4 não mexem no banco e entraram antes; o item 1 cruza fala com quadros do instante e o item 5 melhora após o 5M.3.",
            whatBreaks: "Antes, 64 falas soltas de set entraram em 'Maquiagem e Caracterização': a IA via só os 6 primeiros trechos, o nome repetido somava ignorando similaridade 0,23 e o centroide do tema era sobrescrito pelo último cluster.",
            metaphor: "Em vez de dar nome ao álbum olhando só as 6 primeiras figurinhas e enfiar tudo numa pasta com o mesmo nome, o assistente espalha a amostra, pode dizer 'sem assunto em comum' e confere se o conteúdo combina antes de juntar.",
            practical: "Amostra espalhada por mídia/posição (8 trechos), opção 'sem assunto em comum', centroide limpo/ponderado, fim do efeito ralo (0.90 na mesma modalidade) e união imagem + entrevista com mesmo título. No Making of Monstro real (31/12): 17 → 33 temas, 5.827 → 4.699 segmentos, ID 25 limpo (383 imagens, 0 falas) e 64/64 falas antigas fora dele.",
            importance: "Evita que temas úteis virem balaiões com falas desconexas e preserva o que foi curado à mão.",
            diagram: [
                { t: "Amostra espalhada (8)", s: "mídia + posição + origem", c: "cyan" },
                { t: "IA com sem_tema", s: "rigor em falas curtas", c: "amber" },
                { t: "Matching por modalidade", s: "centroide limpo + 0.90", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Matching por modalidade e centroide limpo sem alterar o schema",
                lines: [
                    "theme_id = _match_existing_theme(centroid, title, active_existing, project_id, {{modality=cluster_mod::visual, interview ou set_speech; corta o efeito ralo em 0.90 na mesma modalidade.}})",
                    "if theme_id is None and norm_title in empty_shells:",
                    "    shell = empty_shells.pop(norm_title)  # {{reaproveita ID com centroide limpo::não herda vetor antigo poluído de tema puramente automático.}}",
                ],
            },
            files: ["src/nlp/theme_engine.py", "src/db/repositories/theme_links.py", "src/nlp/prompt_registry.py", "src/services/settings_registry.py", "tests/test_temas_5n_amostra_sem_tema_merge.py"],
            journey: "Itens 2, 3 e 4 na main (537ae90 e 1d61574, 120 passed): amostra espalhada, sem_tema, centroide limpo (empty_shells) + média ponderada, centroid_merge_threshold em 0.90 restrito à mesma modalidade, matching por modalidade e filtro de casca vazia em merge_similar_themes. Validado em duas rodadas pagas na cópia ($0.0474 e $0.0222) e recalculado no projeto real com backup (evidencias/2026-12-31_5n-recalculo-real/capiau.db.pre_5n.bak, $0.0403): 17 → 33 temas, 5.827 → 4.699 segmentos, 14/70 sem_tema, ID 25 limpo e 64/64 falas antigas fora dele. Pendentes: item 1 (imagem junto da fala) e item 5 (nomes fora do embedding após 5M.3).",
        },
        {
            id: "6A", stage: 6, track: "a2", status: "plan", statusLabel: "⏳ Planejado",
            meta: "Calibração obrigatória antes de automatizar",
            origin: "NOVOS_PLANOS_IAS_2026-11.md (§1, §5) · REVISAO_CATEGORIAS.md",
            title: "Grafo de Decisões por Beat + talho-bench + MASS",
            deps: ["3C", "5D"], unlocks: ["6D", "7B"],
            whyOrder: "Nenhuma sugestão automática de descarte pode ligar antes de provar acurácia num conjunto de provas calibrado (talho-bench).",
            whatBreaks: "Em pilotos anteriores, Laya em sombra marcou apenas 2/23 e 3/20; automatizar sem gabarito jogaria takes preciosos fora.",
            metaphor: "A IA precisa fazer simulado com gabarito oficial e vencer torneios antes de opinar na sua seleção de takes.",
            practical: "Decisões granuladas por 'beat' (unidade dramática), pré-montagem estatística (HMM/Viterbi) validada no benchmark e títulos escolhidos por torneio comparativo.",
            importance: "Garante rigor científico e confiança editorial nas sugestões automáticas.",
            diagram: [
                { t: "system1_decisao", s: "granularidade por beat", c: "cyan" },
                { t: "talho-bench Gate", s: "trava contra falso descarte", c: "amber" },
                { t: "HMM/Viterbi + MASS", s: "RoughCut + Bradley–Terry", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Trava ética/técnica no talho-bench",
                lines: [
                    "score = {{talho_bench.evaluate(model_cfg, golden_set)::Compara decisões da IA contra gabarito humano por segmento antes de liberar na UI.}}",
                    "assert score.false_discard_rate <= MAX_TOLERANCE, 'Bloqueado: risco de descartar take bom!'",
                    "best_title = {{bradley_terry_tournament(candidates)::Torneio em pares para ranquear os melhores títulos e temas no PROMPT_REGISTRY.}}",
                ],
            },
            files: ["src/ai/system1_service.py", "src/ai/prompt_registry.py", "tests/talho_bench/"],
            journey: "Laya em sombra marcou 2/23 e 3/20 nos testes — reforçando a regra de jamais automatizar descarte sem calibragem no bench. Em 18/12/2026 entrou uma Fase 0 obrigatória: pesquisa ampla dos motores de decisão no estilo do Jev lançados desde meados de 2026 (Google Gemini Decision 1, Gemini Helium em Minimal/Low, OpenAI Decisions API, GLiNER2.5-multi-Decide na CPU, Perplexity Decider e outros) antes de fixar Laya e Jev; a rota da OpenRouter do Jev precisa migrar para /api/v1/decisions.",
        },
        {
            id: "6B", stage: 6, track: "a2", status: "plan", statusLabel: "⏳ Planejado",
            meta: "Após fechar Cor Técnica no Estágio 4A",
            origin: "G_cor.md (G3–G6) · PLANO_COR_OCIO.md (§1.4–§3.2)",
            title: "Cor Criativa (.cube, P10/P90, Curvas PCHIP & WebGL2)",
            deps: ["4A"], unlocks: [],
            whyOrder: "Depende da cor técnica normalizada no 4A; usa estatística P10/P90 no lugar de LLM para sugerir exposição/contraste sem custo.",
            whatBreaks: "Pedir ajuste de cor para LLM (auto_grade.py antigo) é lento e caro; a sugestão analítica P10/P90 responde na hora localmente.",
            metaphor: "Agora que a sala escura está calibrada, entram as tabelas de cor de cinema, curvas suaves e visualização imediata.",
            practical: "Importar LUTs .cube (inclusive ACES via ocio_manager sob demanda), auto-ajuste determinístico rápido, curvas suaves PCHIP sem quebras e análise de iluminação/continuidade entre planos.",
            importance: "Entrega colorização respeitável dentro do Talho e exportável em OTIO para acabamento final no Resolve.",
            diagram: [
                { t: "sugestao.py (P10/P90)", s: "substitui auto_grade LLM", c: "emerald" },
                { t: "LUT .cube + PCHIP", s: "ocio_manager + lut1d/SVG", c: "violet" },
                { t: "WebGL2 + Continuidade", s: "preview rápido + OTIO", c: "cyan" },
            ],
            code: {
                lang: "Python", label: "Sugestão analítica + LUT ACES sob demanda",
                lines: [
                    "# G4: sugestao.py substitui auto_grade.py baseado em LLM:",
                    "params = {{sugestao.analyze_percentiles(frame, low=10, high=90)::Calcula exposição e contraste ideais usando estatística de pixels local, sem chamar nuvem.}}",
                    "cube = ocio_manager.{{generate_aces_cube_on_demand::Só gera arquivo .cube ACES quando o projeto pede espaço de cor avançado (G3a).}}(src_cs, dst_cs)",
                ],
            },
            files: ["src/color/sugestao.py", "src/color/ocio_manager.py", "src/color/lighting.py", "src/color/continuidade.py"],
            journey: "Atualizar wiki/11 (que já avisa o que ainda não está pronto) somente ao concluir a Frente G.",
        },
        {
            id: "6C", stage: 6, track: "v2", status: "plan", statusLabel: "⏳ Planejado",
            meta: "Sem GSAP · Regressão Nível 2 · Dock F6",
            origin: "D2_composicoes_html.md · F_audio (F6–F8) · B_regressao · HANDOFF F6",
            title: "Composições HTML WAAPI, Rampas, Regressão N2 & Dock F6",
            deps: ["1C", "2B"], unlocks: [],
            whyOrder: "Usa o navegador único (1C) para gravar animações HTML frame a frame e validar o Program inteiro DOM × Export (Nível 2).",
            whatBreaks: "Usar GSAP traria incompatibilidade de licença com GPL-3.0; usar WAAPI nativa do navegador é 100% livre e determinístico.",
            metaphor: "Gerador de créditos animados suaves, música sincronizada à batida e inspetor fotográfico comparando tela × arquivo.",
            practical: "Letreiros animados nativos em HTML, detecção automática de batidas para rampas de velocidade, fontes da interface desenhadas direto na timeline Canvas 2D e janelas multi-monitor (Dock F6).",
            importance: "Fecha o ciclo de acabamento visual, acessibilidade por teclado e paridade pixel-a-pixel do editor.",
            diagram: [
                { t: "WAAPI Nativa (D2)", s: "animações sem GSAP", c: "cyan" },
                { t: "Batidas + Rampas", s: "F6–F8 via numpy", c: "amber" },
                { t: "Regressão Nível 2", s: "Program DOM × MP4 Export", c: "emerald" },
            ],
            code: {
                lang: "JavaScript", label: "Animação frame-exata com WAAPI nativa (sem GSAP)",
                lines: [
                    "const anim = element.{{animate(keyframes, { duration: 2000, fill: 'both' })::Web Animations API nativa do navegador: zero licença restritiva e controle exato do tempo.}};",
                    "anim.pause();",
                    "anim.{{currentTime = frameIndex * (1000 / fps)::Avança o relógio da animação exatamente quadro por quadro para o src/navegador/ capturar sem perder frames.}};",
                ],
            },
            files: ["src/ui/js/timelineRenderer.js", "src/export/video_render/composicoes_html.py", "src/ui/js/workspaceManager.js"],
            journey: "Decisão firme: GSAP proibido por questão de licença/GPL; usar somente WAAPI nativa.",
        },
        {
            id: "6D", stage: 6, track: "a2", status: "plan", statusLabel: "⏳ Bloqueado por Banco Casa / APIs",
            meta: "Quando retomar banco principal + orçamento API",
            origin: "PLANO_IMPLEMENTACAO.md (E1.T9–T10) · 06_gabaritos · 07_pendencias",
            title: "Reconciliação Banco de Casa (~506 vídeos) & Calibração Real",
            deps: ["5E", "6A"], unlocks: ["7B"],
            whyOrder: "Exige o banco real de casa disponível e as ferramentas de decisão/face/sync já maduras antes de rodar lotes pagos ou conciliar 506 vídeos.",
            whatBreaks: "Misturar o banco local de testes com o banco de casa sem usar o fluxo decidido no comparador ponte-banco-local-casa.html causaria conflito de IDs.",
            metaphor: "Trazer todo o arquivo histórico do estúdio (~506 fitas) para o novo sistema catalogado e testar contra a régua real.",
            practical: "Conciliação segura entre máquina local e banco de casa, triagem final dos ~506 vídeos, calibragem real de classificadores de áudio/visão e preenchimento dos gabaritos humanos. As ferramentas já estão prontas (triagem_rodada.py, triagem_relatorio.py, jev_verificar.py, audio_calibrar.py); antes da rodada grande: revisar os 20 clipes do piloto, trocar a chave do TypeSafe nas Configurações e conferir a versão do Jev.",
            importance: "Valida o sistema em escala de longa-metragem documental real.",
            diagram: [
                { t: "Banco Casa (E1.T9)", s: "~506 vídeos reais", c: "amber" },
                { t: "Ponte Sync vs Merge", s: "decidido via HTML 6D", c: "cyan" },
                { t: "Calibração Real", s: "PANNs + gabaritos 06", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Fluxo de reconciliação (decidir via ponte-banco-local-casa.html)",
                lines: [
                    "# Opção A: usar sync.py corrigido no Estágio 1B (30 tabelas + remapeamento de IDs)",
                    "# Opção B: dump/merge controlado em SQLite + reindex seletivo no Qdrant",
                    "{{verify_no_id_collisions_before_merge(local_db, home_db)::Checa hashes de mídia e sequence_json v2 antes de consolidar o acervo de ~506 vídeos.}}",
                ],
            },
            files: ["src/api/sync.py", "docs/agentes/proximos_chats/06_gabaritos_avaliacao.md", "scripts/triagem_rodada.py", "scripts/jev_verificar.py", "docs/planos/REVISAO_CATEGORIAS.md"],
            journey: "Depende da disponibilidade do banco de casa e definição de orçamento de APIs pagas (DINO-X / Jev). Em 10/2026 os pilotos de 20 clipes custaram US$ 0,02 cada e o verificador do Jev apontou os 3 clipes instáveis entre rodadas; a revisão humana do piloto decide se ele vira a regra da fila de revisão.",
        },
        {
            id: "6E", stage: 6, track: "v2", status: "plan", statusLabel: "⏳ Fase 0: pesquisa + perguntas",
            meta: "Novo em 22/12/2026",
            origin: "Pedido do usuário (22/12/2026) · PESQUISA_HYPERFRAMES.md · D2_composicoes_html.md",
            title: "Motores de Animação & Animações com Documentos",
            deps: ["5J", "6C"], unlocks: [],
            whyOrder: "O 6C define como uma composição animada vira clipe; o 5J fornece o trecho do documento. O 6E abre essa porta para motores externos.",
            whatBreaks: "Embutir um motor sem conferir a licença pode chocar com a GPL do Talho, e exigir Node de todo mundo pesaria para quem não usa.",
            metaphor: "Contratar um estúdio de animação que recebe o roteiro grifado e devolve o plano pronto para a ilha.",
            practical: "Página do roteiro com a fala grifada enquanto o ator a diz, zoom num trecho de carta ou jornal, versões do roteiro lado a lado, tudo feito com o material do projeto.",
            importance: "Documentos, fotos e dados viram imagem de filme sem sair do Talho.",
            diagram: [
                { t: "Material", s: "texto · fotos · dados", c: "cyan" },
                { t: "Motor externo", s: "HyperFrames, Remotion…", c: "violet" },
                { t: "Clipe", s: "com transparência", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Contrato a decidir na Fase 0 (esboço)",
                lines: [
                    "clipe = {{renderizar_composicao(motor, composicao, variaveis)::O motor roda à parte e devolve um arquivo; se ele continua editável na timeline é pergunta da Fase 0.}}",
                ],
            },
            files: ["src/navegador/"],
            journey: "Fase 0 obrigatória: comparar motores, licenças, tempo de render na CPU e transparência, e perguntar quais animações vêm primeiro e quem escreve a composição.",
        },
        {
            id: "7A", stage: 7, track: "a1", status: "plan", statusLabel: "⏳ Sob demanda",
            meta: "PLANO_NUVEM.md NUV.2..NUV.63",
            origin: "PLANO_NUVEM.md",
            title: "Nuvem Completa: Cofre AES-256, R2 & Worker Resiliente",
            deps: ["1B"], unlocks: ["7C"],
            whyOrder: "Constrói em cima do sync.py (1B) e de NUV.1 já pronto, guardando chaves em cofre criptografado local.",
            whatBreaks: "Subir proxies ou backups sem criptografia ou bloqueando a pasta originals quebraria o contrato de privacidade e baixo custo.",
            metaphor: "Um cofre trancado para suas senhas e um depósito na nuvem sem taxa de saída para compartilhar proxies.",
            practical: "Backup incremental criptografado, URLs assinadas temporárias no Cloudflare R2 (zero custo de egress), cofre AES-256-GCM (DPAPI/Keychain) e worker conectado por WebSocket.",
            importance: "Permite colaboração remota e backup seguro sem nunca subir os brutos pesados se você não quiser.",
            diagram: [
                { t: "Vault AES-256-GCM", s: "DPAPI / Keychain local", c: "rose" },
                { t: "s3_service.py (R2)", s: "presigned URLs · egress 0", c: "cyan" },
                { t: "Worker WebSocket", s: "backup incremental cifrado", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Configuração R2 + Cofre criptografado",
                lines: [
                    "client = boto3.client('s3', {{endpoint_url=CONFIG.R2_ENDPOINT::Hoje s3_service.py ainda não passa endpoint_url para R2; 7A corrige e ativa URLs assinadas.}})",
                    "api_key = {{vault.unseal_secret('OPENROUTER_KEY')::Lê chave cifrada com AES-256-GCM protegida pelo cofre nativo do sistema operacional.}}",
                ],
            },
            files: ["src/cloud/s3_service.py", "src/cloud/vault.py", "src/cloud/worker_ws.py"],
            journey: "NUV.1 já está em src/config.py:109-116; os itens NUV.2..NUV.63 entram sob demanda aqui.",
        },
        {
            id: "7B", stage: 7, track: "a2", status: "plan", statusLabel: "⏳ Sob demanda",
            meta: "Aprendizado editorial em 5 níveis",
            origin: "NOVOS_PLANOS_IAS_2026-11.md (§2)",
            title: "Editorial DNA (src/patterns/)",
            deps: ["6A", "6D"], unlocks: [],
            whyOrder: "Só faz sentido aprender o estilo do montador depois que a timeline de clones, a IA e os gabaritos estiverem estáveis.",
            whatBreaks: "Misturar regras de um projeto experimental com o estilo geral do editor poluirá futuras montagens se não houver isolamento estrito.",
            metaphor: "Um caderno onde o assistente anota tudo o que você mudou nas sugestões dele para entender seu ritmo de corte.",
            practical: "Compara os deltas entre o corte sugerido pela IA e o corte final que você deixou, evoluindo em 5 níveis até montar rough cuts com o seu estilo.",
            importance: "Diferencia estilo por Projeto → Estilo → Editor sem vazar preferências entre obras distintas.",
            diagram: [
                { t: "Sugestão IA vs Final", s: "calcula deltas de corte", c: "cyan" },
                { t: "Isolamento 3 camadas", s: "Projeto → Estilo → Editor", c: "amber" },
                { t: "src/patterns/", s: "Rough Cut adaptativo (5 nv)", c: "violet" },
            ],
            code: {
                lang: "Python", label: "Registro isolado de deltas editoriais",
                lines: [
                    "delta = extract_editorial_delta(ai_clone_cuts, human_final_cuts)",
                    "dna_store.record(delta, {{scope=(project_id, style_id, editor_id)::Isolamento rigoroso: estilo de um videoclipe nunca contamina o corte de um documentário observacional.}})",
                ],
            },
            files: ["src/patterns/"],
            journey: "Implementar somente quando as fases de edição assistida (3B/6A) já estiverem consolidadas em uso real.",
        },
        {
            id: "7C", stage: 7, track: "v2", status: "plan", statusLabel: "⏳ Sob demanda",
            meta: "BYOK GPU · UEG · Blender MCP · Trava APA",
            origin: "NOVOS_PLANOS_IAS_2026-11.md (§6, §9)",
            title: "Micro-Renders Híbridos, GPU Nuvem & Blender MCP",
            deps: ["7A"], unlocks: [],
            whyOrder: "Usa a nuvem R2 (7A) e o recorte GOP exato para processar trechos pesados em GPU alugada sem subir o filme inteiro.",
            whatBreaks: "Misturar modelos de licença comercial restritiva (NC) no mesmo catálogo que modelos livres geraria risco jurídico para produtoras.",
            metaphor: "Mandar só 4 segundos exatos do filme para uma placa de vídeo gigante na nuvem limpar e devolver com selo ético.",
            practical: "Probe de 10 MB + microbenchmark 8–16 frames para estimar custo antes de rodar; container BYOK (RunPod/Modal/Vast) ou cluster UEG; catálogo em duas vias (Permissivo vs NC isolado, sem proibir o uso onde permitido); Blender MCP; e abrigo da Trilha B de áudio (4H.4 reparo vocal neural e 4H.5 futuro Modo Foley), tudo registrado no relatório 4I sem bloquear o editor.",
            importance: "Traz restauração/geração pesada com transparência total de custo, integridade SHA-256 e ética documental.",
            diagram: [
                { t: "Recorte GOP + SHA-256", s: "probe 10MB + 8-16 frames", c: "cyan" },
                { t: "R2 + Worker GPU", s: "BYOK (RunPod/Modal) · UEG", c: "violet" },
                { t: "2 Vias + Trava APA", s: "Permissivo × NC isolado", c: "amber" },
            ],
            code: {
                lang: "Python", label: "Microbenchmark + separação de licença no catálogo",
                lines: [
                    "est = {{microbenchmark_8_16_frames::Roda uma amostra minúscula e informa tempo e custo exatos antes de enviar o trecho real.}}(gop_slice_path)",
                    "if model.license == 'NC': {{require_explicit_noncommercial_banner()::Mantém modelos não-comerciais isolados com aviso obrigatório e respeita diretrizes da Archival Producers Alliance.}}",
                ],
            },
            files: ["src/cloud/hybrid_render.py", "src/cloud/blender_bridge.py"],
            journey: "Catálogo em duas vias (permissiva vs NC isolada com aviso — isolar não impede usar onde permitido) + proveniência exportável no Relatório 4I; abriga também 4H.4 (STS/inpainting/RIR) e 4H.5 (futuro Modo Foley).",
        },
        {
            id: "7D", stage: 7, track: "a1", status: "plan", statusLabel: "⏳ Sob demanda",
            meta: "Ecossistema externo & integrações de set",
            origin: "NOVOS_PLANOS_IAS_2026-11.md (§11)",
            title: "Ecossistema Satélite (B-Roll, Wi-Fi Set & Resolve)",
            deps: ["3A", "7A"], unlocks: [],
            whyOrder: "Integrações satélite externas ficam para o fim para não dispersar esforço antes de fechar o coração do editor.",
            whatBreaks: "Integrar pontes externas antes de estabilizar o formato de sequência v2 e o MCP exigiria refazer as integrações várias vezes.",
            metaphor: "Construir as estradas ligando o estúdio ao set de filmagem, arquivos públicos e outras ilhas.",
            practical: "Busca B-roll multi-fonte (Internet Archive, Pexels, Loki com anonimização), recepção de proxies Wi-Fi direto do set, roteamento local UEG (Lumi-4B/needle2), ponte DaVinci Resolve Free e integração MAM CriaLab / CapIAu-play / Communicator Set.",
            importance: "Conecta o CapIAu-Talho ao fluxo completo de campo, arquivo público e finalização externa.",
            diagram: [
                { t: "Acervos + Wi-Fi Set", s: "Archive · Pexels · proxies", c: "cyan" },
                { t: "Roteamento UEG", s: "Lumi-4B / needle2", c: "violet" },
                { t: "Pontes Externas", s: "Resolve · CriaLab · CapIAu-play", c: "emerald" },
            ],
            code: {
                lang: "Python", label: "Satélites plugáveis após núcleo estável",
                lines: [
                    "# Só acoplado após o núcleo NLE (E2) e MCP (E3) estarem maduros:",
                    "broll = {{search_public_archives(query, sources=['archive_org', 'pexels', 'loki'], anonymize=True)::Busca imagens de cobertura em múltiplas fontes públicas anonimizando consultas quando ativado.}}",
                ],
            },
            files: ["src/satellites/"],
            journey: "Execução sob demanda, sem interferir na estabilidade da linha principal do editor.",
        },
    ];

    const GLOSSARY = [
        { term: "Fachada / Proxy JS (1A)", aka: "TIMELINE_STATE, TIMELINE_HISTORY", def: "Um 'mordomo' no código: 21 arquivos antigos continuam pedindo dados no mesmo lugar de sempre, e o Proxy entrega os cortes da aba ou clone ativo sem ninguém quebrar." },
        { term: "MCP (Streamable HTTP + stdio)", aka: "Estágio 3A · 5 Harnesses", def: "Uma tomada universal para assistentes externos (Claude Code, Antigravity, Cursor, Gemini CLI, Hermes) operarem ferramentas do Talho com segurança, sem copiar/colar texto à mão." },
        { term: "Lock do Qdrant", aka: "Por que /mcp roda no FastAPI", def: "O banco vetorial Qdrant embutido tranca sua pasta se dois programas tentarem abri-la ao mesmo tempo. Rodar o /mcp dentro do próprio servidor do Talho mantém 1 único dono e zero erro." },
        { term: "Token Bearer & CORS", aka: "Segurança local (0C, 1B)", def: "Crachá secreto local + porteiro que só atende requisições do próprio computador (127.0.0.1), impedindo que sites abertos em outras abas disparem comandos no seu editor." },
        { term: "WAL (Write-Ahead Logging)", aka: "Backup consistente (1B)", def: "Modo do SQLite que anota mudanças num caderno de rascunho paralelo, permitindo fazer backup íntegro (backup.py) mesmo enquanto você continua editando." },
        { term: "FFV1 & Null Test", aka: "Frente B · Prova do Render", def: "FFV1 é um formato de vídeo sem perdas (negativo perfeito). Null Test inverte a fase do som do Player contra o export: se o resultado der silêncio absoluto, a paridade é 100%." },
        { term: "Video Receipts & proofcut", aka: "Estágios 1C e 4D", def: "Recibo JSON gerado a cada exportação com frames, duração e LUFS reais, conferido pelo proofcut após o render para garantir que nada saiu cortado." },
        { term: "GOP & Smart Cut", aka: "Estágios 4D e 7C", def: "Vídeos comprimidos guardam quadros em blocos chamados GOP. Smart Cut só recodifica as beiradas do corte e copia o miolo intacto quando não há filtros de cor ou velocidade." },
        { term: "LUFS", aka: "Loudness perceptual", def: "Medida de volume percebido pelo ouvido humano (padrão de cinema, TV e streaming), muito mais confiável do que apenas olhar o pico digital em dBFS." },
        { term: "BT.709 / OCIO / LUT .cube", aka: "Estágios 4A e 6B", def: "BT.709 é o padrão oficial de cor HD; OCIO é o padrão de gerenciamento de cor de cinema; LUT .cube é uma tabela pronta de transformação de cor." },
        { term: "Forced Alignment (fa-models)", aka: "Estágio 4C", def: "Alinha milissegundo a milissegundo uma transcrição já escrita contra o áudio real — essencial para legendas editadas e auto-ducking exato." },
        { term: "WAAPI", aka: "Estágio 6C (Frente D2)", def: "Sistema nativo de animação do navegador (Web Animations API). Permite animar títulos HTML frame a frame sem usar bibliotecas como GSAP que trazem conflito de licença GPL." },
        { term: "SCRFD + ArcFace 512-d", aka: "Estágio 5E (Faces)", def: "Dupla moderna de detecção e assinatura facial (512 números únicos por rosto) que reconhece a mesma pessoa sob iluminação e ângulos difíceis." },
        { term: "Timeline Clone / Sequência Fantasma", aka: "Estágios 1A, 2D e 3B", def: "Cópia isolada da sua timeline onde a IA testa edições sem tocar na sequência original. Você compara A/B, revisa a aba Changes e aceita ou desfaz tudo em 1 clique." },
        { term: "Índice de Sequência & Flash Frame", aka: "Estágio 2A · sequenceIndex.js", def: "Tabela viva com cada corte, transição e marcador da sequência ativa. Também acusa 'flash frames' — sobras minúsculas de 1 a 5 quadros deixadas por engano entre dois clipes e difíceis de enxergar no zoom aberto." },
        { term: "Through Edit, Micro-Gap & Palavra Cortada", aka: "Evolução do Índice (Ondas I–V)", def: "Through Edit é um corte acidental bem no meio de um clipe contínuo; Micro-Gap é um buraco preto de 1 a 5 quadros entre clipes (o respiro entre legendas não conta); e Palavra Cortada avisa na Onda III quando a ponta de um clipe cortou no meio de uma sílaba falada." },
        { term: "Worktrees Simultâneas & Hotspots (H1–H6)", aka: "Execução paralela · Trens 1 a 6 · status_worktrees.py", def: "Permite tocar até 4–5 frentes do plano ao mesmo tempo em pastas isoladas do Git. O script status_worktrees.py vigia os 6 arquivos-gargalo (como player.js e schema.py) para dois agentes nunca colidirem na mesma peça." },
        { term: "WebMCP (navigator.modelContext)", aka: "Sub-bloco 3A-web · Chrome Dev", def: "Ponte leve dentro da própria aba do navegador: enxerga agulha, VU meter, seleção e ImageBitmaps em VRAM sem gastar tokens lendo HTML/DOM, deixando a cena pronta na tela para conferência." },
        { term: "Vitrine de Render & Relatório Conciso (2A-evid)", aka: "Concluído (bc834ec) · Fast-track pré-commit · 0 tokens de DOM", def: "Entregue em 19_vitrine_ampla_integrada.json e scripts/gerar_evidencia_entrega.py: roda um teste integrado combinando a ferramenta nova com as que já existem e entrega link do vídeo .mp4 + prints PNG + waveform/LUFS + métricas sob medida." },
        { term: "Room Tone / Production Fill & Phoneme Harvester (4H)", aka: "Estágio 4H · CPU-first + Estação GPU/Foley", def: "Production Fill colhe o silêncio real das pausas da própria cena (sem o 'efeito helicóptero' de loops curtos e sem somar +3 dB sobre a fala). Phoneme Harvester busca rabichos reais ('-s', '-r', '-t') do mesmo falante sob demanda (clipe, IN–OUT ou timeline inteira) — zero alucinação." },
        { term: "Mídia offline & Religar", aka: "Importar timeline (22/12/2026)", def: "Clipe que veio de outro editor, mas cujo arquivo ainda não está no projeto. Ele ocupa o lugar certo na timeline e, depois que você ingere a mídia, Religar offline liga um ao outro." },
        { term: "Busca exata × por significado", aka: "Aspas no campo de busca", def: "Por significado, a busca entende a ideia e ordena por semelhança, sem garantir que mostrou tudo. Exata, entre aspas, conta: ou a frase foi dita, ou não foi." },
        { term: "Processamento em lote (batch)", aka: "Fotos em lote · Refazer em lote", def: "Mandar muitos pedidos de uma vez à IA e aceitar a resposta em até 24 h, por metade do preço. Nada muda no projeto até você clicar em Aplicar." },
        { term: "Relatório de Proveniência e Uso de IA (4I)", aka: "Estágio 4I · Jurídico + Memória de Trabalho", def: "Sem bloquear o editor/diretor/produtor sobre usar IA, o Talho registra cada intervenção (áudio 4H, nomes 4G, cortes 3B, GPU 7C e licenças dos modelos) e exporta um dossiê completo em PDF/MD/JSON/CSV pela Central de Exportação (4E)." },
    ];

    /* ── Helpers ──────────────────────────────────────────────────────────── */
    const esc = (s) => String(s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

    const stageMap = new Map(STAGES.map((s) => [s.id, s]));

    let activeLens = "both";
    let selectedMapId = "3A";
    let filterStage = "all";
    let filterStatus = "all";
    let filterQuery = "";
    const collapsedSet = new Set();

    // Inicia estágios 4–7 recolhidos para a página abrir leve e focada, mas 0–3 abertos (e buscas/expand-all abrem tudo)
    STAGES.forEach((s) => {
        if (s.stage >= 4) collapsedSet.add(s.id);
    });

    /* ── 1. Seletor de Lente Global ───────────────────────────────────────── */
    function initLens() {
        const app = document.querySelector("[data-plano-app]");
        const buttons = Array.from(document.querySelectorAll("[data-lens-value]"));
        if (!app || !buttons.length) return;

        const apply = (val) => {
            activeLens = val;
            app.setAttribute("data-lens", val);
            buttons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lensValue === val)));
        };

        buttons.forEach((b) => {
            b.addEventListener("click", () => apply(b.dataset.lensValue));
        });
    }

    /* ── 2. Mapa Interativo em 4 Pistas ───────────────────────────────────── */
    function renderMap() {
        const tracksEl = document.getElementById("pl-map-tracks");
        const inspectorEl = document.getElementById("pl-map-inspector");
        if (!tracksEl || !inspectorEl) return;

        const current = stageMap.get(selectedMapId) || STAGES[0];
        const deps = new Set(current.deps);
        const unlocks = new Set(current.unlocks);

        tracksEl.innerHTML = TRACKS.map((tr) => {
            const items = STAGES.filter((s) => s.track === tr.id);
            const nodesHtml = items.map((item) => {
                const cls = ["pl-node", `pl-node--${item.status}`];
                if (item.id === current.id) cls.push("is-selected");
                else if (deps.has(item.id)) cls.push("is-dep");
                else if (unlocks.has(item.id)) cls.push("is-unlock");
                else cls.push("is-dim");

                return `<button type="button" class="${cls.join(" ")}" data-map-id="${esc(item.id)}" aria-pressed="${item.id === current.id}">
                    <span class="pl-node__id">${esc(item.id)}</span>
                    <span>${esc(item.title.split(":")[0].split("(")[0].trim().slice(0, 24))}</span>
                </button>`;
            }).join("");

            return `<div class="pl-track-row">
                <div class="pl-track-head pl-track-head--${esc(tr.id)}">
                    <span class="pl-track-head__code">${esc(tr.code)}</span>
                    <span class="pl-track-head__name">${esc(tr.name)}</span>
                    <span class="pl-track-head__sub">${esc(tr.sub)}</span>
                </div>
                <div class="pl-track-lane">${nodesHtml}</div>
            </div>`;
        }).join("");

        const depPills = current.deps.length
            ? current.deps.map((id) => `<button type="button" class="pl-dep-pill pl-dep-pill--amber" data-map-jump="${esc(id)}">← ${esc(id)}</button>`).join("")
            : `<span class="muted" style="font-size:0.84rem">Nenhum (ponto de partida)</span>`;

        const unlockPills = current.unlocks.length
            ? current.unlocks.map((id) => `<button type="button" class="pl-dep-pill pl-dep-pill--violet" data-map-jump="${esc(id)}">${esc(id)} →</button>`).join("")
            : `<span class="muted" style="font-size:0.84rem">Entrega final deste ramo</span>`;

        inspectorEl.innerHTML = `
            <div class="pl-inspector__top">
                <div>
                    <div class="cluster" style="--cluster-gap:8px;">
                        <span class="pl-code-badge pl-code-badge--${esc(current.status)}">${esc(current.id)}</span>
                        <span class="chip ${current.status === "done" ? "chip--emerald" : current.status === "wip" ? "chip--cyan" : "chip--violet"}">${esc(current.statusLabel)}</span>
                        <span class="pl-stage-card__origin" style="margin:0">${esc(current.meta)}</span>
                    </div>
                    <h3 class="pl-inspector__title">${esc(current.title)}</h3>
                </div>
                <button type="button" class="btn btn--cyan btn--sm" data-open-stage="${esc(current.id)}">Ver explicação completa + código ↓</button>
            </div>
            <div class="pl-inspector__grid">
                <div class="pl-inspector__box">
                    <div class="pl-inspector__label">Por que vem nesta posição?</div>
                    <p>${esc(current.whyOrder)}</p>
                </div>
                <div class="pl-inspector__box">
                    <div class="pl-inspector__label">O que quebraria se invertêssemos?</div>
                    <p>${esc(current.whatBreaks)}</p>
                </div>
                <div class="pl-inspector__box">
                    <div class="pl-inspector__label">Metáfora da sala de corte</div>
                    <p>${esc(current.metaphor)}</p>
                </div>
            </div>
            <div class="pl-inspector__links">
                <div class="pl-dep-group"><span class="pl-dep-group__lbl">Precisa antes:</span>${depPills}</div>
                <div class="pl-dep-group"><span class="pl-dep-group__lbl">Destrava depois:</span>${unlockPills}</div>
            </div>
        `;
    }

    function initMapEvents() {
        const wrap = document.querySelector(".pl-map-wrap");
        if (!wrap) return;
        wrap.addEventListener("click", (e) => {
            const btn = e.target.closest("[data-map-id], [data-map-jump]");
            if (btn) {
                selectedMapId = btn.dataset.mapId || btn.dataset.mapJump;
                renderMap();
                return;
            }
            const openBtn = e.target.closest("[data-open-stage]");
            if (openBtn) {
                jumpToStageCard(openBtn.dataset.openStage);
            }
        });
    }

    /* ── 3. Diário de Obra (0A–2A) ────────────────────────────────────────── */
    function renderDiary() {
        const grid = document.getElementById("pl-diary-grid");
        if (!grid) return;

        grid.innerHTML = DIARY.map((d) => `
            <article class="card pl-diary-card ${d.status === "wip" ? "pl-diary-card--wip" : ""}" data-reveal data-glow>
                <div class="pl-diary-card__head">
                    <div class="cluster" style="--cluster-gap:8px">
                        <span class="pl-diary-card__code">${esc(d.id)}</span>
                        <span class="chip ${d.status === "wip" ? "chip--cyan" : "chip--emerald"}">${esc(d.statusLabel)}</span>
                    </div>
                    <span class="pl-diary-card__commits">${esc(d.commits)}</span>
                </div>
                <h3 class="card__title">${esc(d.title)}</h3>
                <div class="pl-diary-cols">
                    <div class="pl-diary-step">
                        <div class="pl-diary-step__kicker">1. O que estava previsto no plano</div>
                        <p>${esc(d.planned)}</p>
                    </div>
                    <div class="pl-diary-step">
                        <div class="pl-diary-step__kicker">2. O que foi entregue de fato</div>
                        <p>${esc(d.delivered)}</p>
                    </div>
                    <div class="pl-diary-step pl-diary-step--shift">
                        <div class="pl-diary-step__kicker">3. O que mudou ou foi descoberto no caminho</div>
                        <p>${esc(d.changed)}</p>
                    </div>
                </div>
            </article>
        `).join("");
    }

    /* ── 4. Gerador de Diagrama SVG + Código Anotado com Tooltips ─────────── */
    function toneStroke(c) {
        if (c === "emerald") return "#34d399";
        if (c === "violet") return "#a78bfa";
        if (c === "amber") return "#fbbf24";
        if (c === "rose") return "#f472b6";
        return "#22d3ee";
    }

    function buildDiagramSvg(nodes, stageId) {
        const boxes = nodes.slice(0, 3);
        const xs = [12, 224, 436];
        const parts = [];
        boxes.forEach((b, i) => {
            const x = xs[i];
            const col = toneStroke(b.c);
            parts.push(`
                <rect x="${x}" y="12" width="172" height="62" rx="10" fill="rgba(255,255,255,0.03)" stroke="${col}" stroke-opacity="0.55" stroke-width="1.3"/>
                <text x="${x + 12}" y="35" fill="#f2f1f6" font-family="Inter, sans-serif" font-size="12" font-weight="600">${esc(b.t)}</text>
                <text x="${x + 12}" y="55" fill="#9ca3af" font-family="monospace" font-size="10.2">${esc(b.s)}</text>
            `);
            if (i < boxes.length - 1) {
                const ax = x + 176;
                parts.push(`
                    <line x1="${ax}" y1="43" x2="${ax + 28}" y2="43" stroke="#64748b" stroke-width="1.6" stroke-dasharray="3 3"/>
                    <polygon points="${ax + 34},43 ${ax + 26},38 ${ax + 26},48" fill="#22d3ee"/>
                `);
            }
        });
        return `<svg viewBox="0 0 620 86" role="img" aria-label="Fluxo de módulos do sub-estágio ${esc(stageId)}">${parts.join("")}</svg>`;
    }

    function renderAnnotatedLine(line) {
        // Substitui {{texto::explicacao}} ou {{texto::titulo::explicacao}} por botões interativos de tooltip
        let out = "";
        let lastIndex = 0;
        const re = /\{\{(.+?)::(.+?)\}\}/g;
        let m;
        while ((m = re.exec(line)) !== null) {
            out += esc(line.slice(lastIndex, m.index));
            const codeToken = m[1];
            const rest = m[2];
            const sepIdx = rest.indexOf("::");
            const tipTitle = sepIdx !== -1 ? rest.slice(0, sepIdx) : codeToken;
            const tipBody = sepIdx !== -1 ? rest.slice(sepIdx + 2) : rest;
            out += `<button type="button" class="pl-tip-token" data-tip-title="${esc(tipTitle)}" data-tip-body="${esc(tipBody)}">${esc(codeToken)}</button>`;
            lastIndex = re.lastIndex;
        }
        out += esc(line.slice(lastIndex));
        return out;
    }

    function renderStages() {
        const listEl = document.getElementById("pl-cards-list");
        const countEl = document.getElementById("pl-results-count");
        if (!listEl) return;

        const q = filterQuery.trim().toLowerCase();
        const filtered = STAGES.filter((s) => {
            if (filterStage !== "all" && String(s.stage) !== filterStage) return false;
            if (filterStatus !== "all" && s.status !== filterStatus) return false;
            if (q) {
                const hay = [
                    s.id, s.title, s.origin, s.metaphor, s.practical, s.importance,
                    s.journey, s.files.join(" "), s.code.lines.join(" "),
                ].join(" ").toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        if (countEl) {
            countEl.textContent = `Mostrando ${filtered.length} de ${STAGES.length} frentes`;
        }

        if (!filtered.length) {
            listEl.innerHTML = `<div class="pl-empty">
                <p>Nenhuma frente encontrada para esse filtro ou busca. Limpe a caixa de busca ou escolha <strong>Todos (${STAGES.length})</strong>.</p>
            </div>`;
            return;
        }

        listEl.innerHTML = filtered.map((s) => {
            const isCollapsed = !q && collapsedSet.has(s.id);
            const codeHtml = s.code.lines.map(renderAnnotatedLine).join("\n");
            const filesHtml = s.files.map((f) => `<code>${esc(f)}</code>`).join("");
            const depLinks = s.deps.length
                ? s.deps.map((d) => `<button type="button" class="pl-dep-pill pl-dep-pill--amber" data-card-jump="${esc(d)}">← ${esc(d)}</button>`).join("")
                : `<span class="muted">Sem pré-requisito</span>`;
            const unLinks = s.unlocks.length
                ? s.unlocks.map((d) => `<button type="button" class="pl-dep-pill pl-dep-pill--violet" data-card-jump="${esc(d)}">${esc(d)} →</button>`).join("")
                : `<span class="muted">Final deste ramo</span>`;

            return `
            <article class="pl-stage-card ${isCollapsed ? "is-collapsed" : ""}" id="stage-${esc(s.id)}" data-stage-id="${esc(s.id)}">
                <header class="pl-stage-card__top">
                    <div>
                        <div class="pl-stage-card__idwrap">
                            <span class="pl-code-badge pl-code-badge--${esc(s.status)}">${esc(s.id)}</span>
                            <span class="chip ${s.status === "done" ? "chip--emerald" : s.status === "wip" ? "chip--cyan" : "chip--violet"}">${esc(s.statusLabel)}</span>
                            <span class="pl-stage-card__origin" style="margin:0">${esc(s.meta)}</span>
                        </div>
                        <h3 class="pl-stage-card__title">${esc(s.title)}</h3>
                        <p class="pl-stage-card__origin">Origem no plano: ${esc(s.origin)}</p>
                    </div>
                    <button type="button" class="pl-stage-card__toggle" data-toggle-card="${esc(s.id)}" aria-expanded="${!isCollapsed}">
                        ${isCollapsed ? "Expandir detalhes ↓" : "Recolher ↑"}
                    </button>
                </header>

                <div class="pl-stage-card__body">
                    <div class="pl-dual">
                        <section class="pl-pane pl-pane--editor" data-lens-panel="editor" aria-label="Visão da Sala de Corte para ${esc(s.id)}">
                            <div class="pl-pane__kicker">🎬 Na Sala de Corte (Leigo / Montador)</div>
                            <div class="pl-fact">
                                <div class="pl-fact__lbl">Metáfora</div>
                                <p class="pl-fact__txt">${esc(s.metaphor)}</p>
                            </div>
                            <div class="pl-fact">
                                <div class="pl-fact__lbl">Na prática, o que entrega ao editor</div>
                                <p class="pl-fact__txt">${esc(s.practical)}</p>
                            </div>
                            <div class="pl-fact">
                                <div class="pl-fact__lbl">Por que é vital para o programa</div>
                                <p class="pl-fact__txt">${esc(s.importance)}</p>
                            </div>
                        </section>

                        <section class="pl-pane pl-pane--dev" data-lens-panel="dev" aria-label="Visão Técnica para ${esc(s.id)}">
                            <div class="pl-pane__kicker">⚙️ Debaixo do Capô (Código + Esquema)</div>
                            <div class="pl-diagram">${buildDiagramSvg(s.diagram, s.id)}</div>
                            <div class="pl-codebox">
                                <div class="pl-codebox__bar">
                                    <span>${esc(s.code.lang)} · ${esc(s.code.label)}</span>
                                    <span class="pl-codebox__hint">Passe o mouse ou clique nos destaques</span>
                                </div>
                                <pre><code>${codeHtml}</code></pre>
                                <div class="pl-tip-readout" data-tip-readout>
                                    <strong>Dica interativa:</strong> selecione qualquer trecho sublinhado em ciano acima para ler o que ele faz.
                                </div>
                            </div>
                        </section>
                    </div>

                    <div class="pl-stage-foot">
                        <div class="callout ${s.status === "done" ? "callout--emerald" : s.status === "wip" ? "" : "callout--amber"}">
                            <p><strong>${s.status === "plan" ? "Cuidado de percurso / Auditoria:" : "O que mudou pelo caminho:"}</strong> ${esc(s.journey)}</p>
                        </div>
                        <div class="pl-inspector__links" style="margin-top:0">
                            <div class="pl-dep-group"><span class="pl-dep-group__lbl">Depende de:</span>${depLinks}</div>
                            <div class="pl-dep-group"><span class="pl-dep-group__lbl">Destrava:</span>${unLinks}</div>
                        </div>
                        <div class="pl-files"><span>Arquivos-chave:</span>${filesHtml}</div>
                    </div>
                </div>
            </article>`;
        }).join("");
    }

    function jumpToStageCard(stageId) {
        if (!stageMap.has(stageId)) return;
        // Garante que o card estará visível mesmo se filtros anteriores estivessem ocultando
        filterStage = "all";
        filterStatus = "all";
        filterQuery = "";
        const input = document.getElementById("pl-search-input");
        if (input) input.value = "";
        syncFilterPills();
        collapsedSet.delete(stageId);
        renderStages();

        const card = document.getElementById(`stage-${stageId}`);
        if (card) {
            card.scrollIntoView({ behavior: window.Talho?.motion?.on ? "smooth" : "auto", block: "start" });
            card.classList.add("is-flash");
            setTimeout(() => card.classList.remove("is-flash"), 1600);
        }
    }

    function syncFilterPills() {
        document.querySelectorAll("[data-stage-filter]").forEach((btn) => {
            btn.classList.toggle("is-active", btn.dataset.stageFilter === filterStage);
        });
        document.querySelectorAll("[data-status-filter]").forEach((btn) => {
            btn.classList.toggle("is-active", btn.dataset.statusFilter === filterStatus);
        });
    }

    function initExplorerEvents() {
        document.querySelectorAll("[data-stage-filter]").forEach((btn) => {
            btn.addEventListener("click", () => {
                filterStage = btn.dataset.stageFilter;
                // Se escolheu um estágio específico, expande os cards dele para facilitar leitura
                if (filterStage !== "all") {
                    STAGES.forEach((s) => {
                        if (String(s.stage) === filterStage) collapsedSet.delete(s.id);
                    });
                }
                syncFilterPills();
                renderStages();
            });
        });

        document.querySelectorAll("[data-status-filter]").forEach((btn) => {
            btn.addEventListener("click", () => {
                filterStatus = btn.dataset.statusFilter;
                if (filterStatus !== "all") {
                    STAGES.forEach((s) => {
                        if (s.status === filterStatus) collapsedSet.delete(s.id);
                    });
                }
                syncFilterPills();
                renderStages();
            });
        });

        const searchEl = document.getElementById("pl-search-input");
        searchEl?.addEventListener("input", () => {
            filterQuery = searchEl.value || "";
            renderStages();
        });

        document.getElementById("pl-expand-all")?.addEventListener("click", () => {
            collapsedSet.clear();
            renderStages();
        });

        document.getElementById("pl-collapse-all")?.addEventListener("click", () => {
            STAGES.forEach((s) => collapsedSet.add(s.id));
            renderStages();
        });

        const listEl = document.getElementById("pl-cards-list");
        listEl?.addEventListener("click", (e) => {
            const toggleBtn = e.target.closest("[data-toggle-card]");
            if (toggleBtn) {
                const id = toggleBtn.dataset.toggleCard;
                if (collapsedSet.has(id)) collapsedSet.delete(id);
                else collapsedSet.add(id);
                renderStages();
                return;
            }
            const jumpBtn = e.target.closest("[data-card-jump]");
            if (jumpBtn) {
                jumpToStageCard(jumpBtn.dataset.cardJump);
            }
        });
    }

    /* ── 5. Tooltips Interativos de Código ────────────────────────────────── */
    function initCodeTooltips() {
        const tip = document.getElementById("pl-tooltip");
        const tipTitle = document.getElementById("pl-tooltip-title");
        const tipBody = document.getElementById("pl-tooltip-body");
        if (!tip || !tipTitle || !tipBody) return;

        let activeBtn = null;

        const show = (btn) => {
            if (!btn) return;
            if (activeBtn && activeBtn !== btn) activeBtn.classList.remove("is-active");
            activeBtn = btn;
            btn.classList.add("is-active");

            const title = btn.dataset.tipTitle || "";
            const body = btn.dataset.tipBody || "";

            // Atualiza também a barra de leitura fixa dentro do bloco de código (excelente no celular)
            const readout = btn.closest(".pl-codebox")?.querySelector("[data-tip-readout]");
            if (readout) {
                readout.innerHTML = `<strong>${esc(title)}:</strong> ${esc(body)}`;
            }

            tipTitle.textContent = title;
            tipBody.textContent = body;
            tip.classList.add("is-open");
            tip.setAttribute("aria-hidden", "false");

            const r = btn.getBoundingClientRect();
            const tw = tip.offsetWidth || 300;
            const th = tip.offsetHeight || 110;
            const left = Math.max(12, Math.min(window.innerWidth - tw - 12, r.left + r.width / 2 - tw / 2));
            let top = r.top - th - 10;
            if (top < 74) top = r.bottom + 10;
            tip.style.left = `${left}px`;
            tip.style.top = `${top}px`;
        };

        const hide = () => {
            tip.classList.remove("is-open");
            tip.setAttribute("aria-hidden", "true");
            if (activeBtn) {
                activeBtn.classList.remove("is-active");
                activeBtn = null;
            }
        };

        document.addEventListener("pointerover", (e) => {
            const btn = e.target.closest(".pl-tip-token");
            if (btn) show(btn);
        });
        document.addEventListener("pointerout", (e) => {
            const btn = e.target.closest(".pl-tip-token");
            if (btn && (!e.relatedTarget || !e.relatedTarget.closest?.(".pl-tip-token"))) {
                hide();
            }
        });
        document.addEventListener("focusin", (e) => {
            const btn = e.target.closest(".pl-tip-token");
            if (btn) show(btn);
        });
        document.addEventListener("focusout", (e) => {
            if (e.target.closest?.(".pl-tip-token")) hide();
        });
        document.addEventListener("click", (e) => {
            const btn = e.target.closest(".pl-tip-token");
            if (btn) show(btn);
            else if (!e.target.closest("#pl-tooltip")) hide();
        });
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape") hide();
        });
        window.addEventListener("scroll", hide, { passive: true });
    }

    /* ── 6. Tradutor de Tecniquês (Glossário) ─────────────────────────────── */
    function renderGlossary(query = "") {
        const grid = document.getElementById("pl-glossary-grid");
        const countEl = document.getElementById("pl-glossary-count");
        if (!grid) return;

        const q = query.trim().toLowerCase();
        const items = GLOSSARY.filter((g) => {
            if (!q) return true;
            return `${g.term} ${g.aka} ${g.def}`.toLowerCase().includes(q);
        });

        if (countEl) {
            countEl.textContent = `${items.length} de ${GLOSSARY.length} termos`;
        }

        if (!items.length) {
            grid.innerHTML = `<div class="pl-empty" style="grid-column: 1 / -1;">Nenhum termo encontrado para "${esc(query)}".</div>`;
            return;
        }

        grid.innerHTML = items.map((g) => `
            <article class="card" data-glow>
                <h3 class="pl-term-card__term">${esc(g.term)}</h3>
                <p class="pl-term-card__aka">${esc(g.aka)}</p>
                <p class="pl-term-card__def">${esc(g.def)}</p>
            </article>
        `).join("");
    }

    function initGlossary() {
        renderGlossary("");
        const input = document.getElementById("pl-glossary-input");
        input?.addEventListener("input", () => renderGlossary(input.value || ""));
    }

    /* ── Inicialização ────────────────────────────────────────────────────── */
    initLens();
    renderMap();
    initMapEvents();
    renderDiary();
    renderStages();
    initExplorerEvents();
    initCodeTooltips();
    initGlossary();

    window.Talho?.observeReveal?.(document.getElementById("conteudo") || document);
})();
