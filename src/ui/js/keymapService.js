// Motor de Gerenciamento de Atalhos e Perfis NLE do CapIAu-Talho
// Suporta múltiplos perfis da indústria (CapIAu, Kdenlive, Premiere, DaVinci Resolve, Final Cut Pro e Personalizado),
// detecção de conflitos, gravação interativa de teclas, exportação/importação JSON e persistência em localStorage.

import { STATE } from "./state.js";

export const PRESET_NAMES = {
    capiau: "CapIAu Padrão",
    kdenlive: "Kdenlive",
    premiere: "Adobe Premiere Pro",
    resolve: "DaVinci Resolve",
    finalcut: "Apple Final Cut Pro",
    custom: "Personalizado"
};

export const COMMAND_CATEGORIES = {
    playback: { label: "1. Reprodução & Navegação", icon: "fa-play" },
    tools: { label: "2. Ferramentas & Modos", icon: "fa-toolbox" },
    edit: { label: "3. Edição, Cortes & Trims", icon: "fa-scissors" },
    markers: { label: "4. Marcadores", icon: "fa-bookmark" },
    ai: { label: "5. Assistência de IA & Tomadas", icon: "fa-wand-magic-sparkles" },
    canvas_history: { label: "6. Canvas, Zoom & Histórico", icon: "fa-sliders" },
    workspace_numpad: { label: "7. Layout & Workspace (Numpad)", icon: "fa-table-columns" }
};

export const COMMANDS_CATALOG = [
    // ── REPRODUÇÃO & NAVEGAÇÃO ──────────────────────────────────────────────
    {
        id: "playback.play_pause",
        category: "playback",
        label: "Play / Pause",
        description: "Inicia ou pausa a reprodução no player ativo (Source ou Program)"
    },
    {
        id: "playback.shuttle_reverse",
        category: "playback",
        label: "Shuttle Reverso (J)",
        description: "Reproduz para trás. Pressionar repetidamente acelera a velocidade (1x, 2x, 4x, 8x)"
    },
    {
        id: "playback.shuttle_stop",
        category: "playback",
        label: "Shuttle Play / Pause (K)",
        description: "Alterna entre reproduzir e pausar a reprodução (segure K com J ou L para avançar/recuar quadro a quadro)"
    },
    {
        id: "playback.shuttle_forward",
        category: "playback",
        label: "Shuttle Avanço (L)",
        description: "Reproduz para frente. Pressionar repetidamente acelera a velocidade (1x, 2x, 4x, 8x)"
    },
    {
        id: "playback.shuttle_fast_forward",
        category: "playback",
        label: "Shuttle Acelerado / Avanço Rápido (Shift + →)",
        description: "Reproduz acelerado para frente. Toques repetidos aumentam a velocidade (igual JKL); segurar reproduz acelerado enquanto pressionado"
    },
    {
        id: "playback.shuttle_fast_reverse",
        category: "playback",
        label: "Shuttle Acelerado / Recuo Rápido (Shift + ←)",
        description: "Reproduz acelerado para trás. Toques repetidos aumentam a velocidade reversa; segurar reproduz acelerado enquanto pressionado"
    },
    {
        id: "playback.shuttle_slow_forward",
        category: "playback",
        label: "Câmera Lenta Avanço (Ctrl + →)",
        description: "Reproduz em câmera lenta para frente (0.25x). Segurar reproduz enquanto pressionado"
    },
    {
        id: "playback.shuttle_slow_reverse",
        category: "playback",
        label: "Câmera Lenta Recuo (Ctrl + ←)",
        description: "Reproduz em câmera lenta reversa (-0.25x). Segurar reproduz enquanto pressionado"
    },
    {
        id: "playback.jog_prev_frame",
        category: "playback",
        label: "Jog Recuar 1 Frame (K + J)",
        description: "Segure K e pressione J para recuar exatamente 1 frame"
    },
    {
        id: "playback.jog_next_frame",
        category: "playback",
        label: "Jog Avançar 1 Frame (K + L)",
        description: "Segure K e pressione L para avançar exatamente 1 frame"
    },
    {
        id: "playback.mark_in",
        category: "playback",
        label: "Marcar Ponto de Entrada (IN)",
        description: "Define o ponto inicial de corte no Player ou Linha do Tempo"
    },
    {
        id: "playback.mark_out",
        category: "playback",
        label: "Marcar Ponto de Saída (OUT)",
        description: "Define o ponto final de corte no Player ou Linha do Tempo"
    },
    {
        id: "playback.clear_in",
        category: "playback",
        label: "Limpar Ponto IN",
        description: "Remove o ponto de entrada (IN) no Player ou Linha do Tempo"
    },
    {
        id: "playback.clear_out",
        category: "playback",
        label: "Limpar Ponto OUT",
        description: "Remove o ponto de saída (OUT) no Player ou Linha do Tempo"
    },
    {
        id: "playback.clear_in_out",
        category: "playback",
        label: "Limpar Pontos IN e OUT",
        description: "Remove ambos os pontos de entrada e saída (IN e OUT)"
    },
    {
        id: "playback.mark_clip",
        category: "playback",
        label: "Marcar Clipe (IN / OUT)",
        description: "Define pontos IN e OUT nos limites do clipe selecionado ou sob a agulha"
    },
    {
        id: "playback.goto_in",
        category: "playback",
        label: "Ir para o Ponto IN",
        description: "Move a agulha de reprodução diretamente para o ponto IN"
    },
    {
        id: "playback.goto_out",
        category: "playback",
        label: "Ir para o Ponto OUT",
        description: "Move a agulha de reprodução diretamente para o ponto OUT"
    },
    {
        id: "playback.play_in_to_out",
        category: "playback",
        label: "Tocar de IN até OUT",
        description: "Reproduz o trecho delimitado entre os pontos IN e OUT e pausa"
    },
    {
        id: "playback.toggle_loop",
        category: "playback",
        label: "Alternar Reprodução em Loop",
        description: "Liga ou desliga a reprodução contínua em loop entre os pontos IN e OUT"
    },
    {
        id: "playback.append_timeline",
        category: "playback",
        label: "Inserir na Timeline (Append)",
        description: "Insere o trecho marcado (IN ➔ OUT) na timeline"
    },
    {
        id: "playback.step_prev",
        category: "playback",
        label: "Navegar 1 Frame para Trás",
        description: "Move a agulha 1 frame para trás (quando nenhum clipe estiver selecionado)"
    },
    {
        id: "playback.step_next",
        category: "playback",
        label: "Navegar 1 Frame para Frente",
        description: "Move a agulha 1 frame para frente (quando nenhum clipe estiver selecionado)"
    },
    {
        id: "playback.prev_edit_point",
        category: "playback",
        label: "Pular para Ponto Anterior / Início",
        description: "Program: move a agulha para o corte anterior; Source: vai para IN ou Início"
    },
    {
        id: "playback.next_edit_point",
        category: "playback",
        label: "Pular para Próximo Ponto / Fim",
        description: "Program: move a agulha para o corte seguinte; Source: vai para OUT ou Fim"
    },
    {
        id: "navigation.goto_timecode",
        category: "playback",
        label: "Ir para Timecode / Navegação Numérica",
        description: "Ativa a entrada de timecode para salto absoluto ou navegação relativa (+/- frames)"
    },

    // ── FERRAMENTAS & MODOS ─────────────────────────────────────────────────
    {
        id: "tools.select",
        category: "tools",
        label: "Ferramenta de Seleção",
        description: "Ativa a ferramenta de seleção padrão da timeline (Seta)"
    },
    {
        id: "tools.marquee",
        category: "tools",
        label: "Seleção por Caixa / Retângulo (Marquee)",
        description: "Ativa a ferramenta de seleção por retângulo (arraste para selecionar clipes e marcadores)"
    },
    {
        id: "tools.blade",
        category: "tools",
        label: "Ferramenta Lâmina / Gilete (Blade)",
        description: "Ativa a ferramenta de corte de precisão por cursor na trilha"
    },
    {
        id: "tools.blade_global",
        category: "tools",
        label: "Lâmina Global na Agulha",
        description: "Fatia todas as pistas destravadas na coordenada da agulha de reprodução"
    },
    {
        id: "tools.slip",
        category: "tools",
        label: "Deslizar Conteúdo Interno (Slip Tool)",
        description: "Desliza os pontos IN e OUT da mídia bruta mantendo a posição e duração na timeline"
    },
    {
        id: "tools.slide",
        category: "tools",
        label: "Deslizar Posição na Timeline (Slide Tool)",
        description: "Move o clipe na timeline mantendo seu conteúdo intacto e compensando nos vizinhos adjacentes"
    },
    {
        id: "tools.rolling",
        category: "tools",
        label: "Corte Contínuo Adjacente (Rolling Edit)",
        description: "Ajusta o ponto de corte entre dois clipes contíguos sem alterar a duração total da sequência"
    },
    {
        id: "tools.rate_stretch",
        category: "tools",
        label: "Esticar / Comprimir Taxa de Velocidade (Rate Stretch)",
        description: "Altera a velocidade do clipe arrastando suas bordas para esticar ou comprimir a taxa temporal"
    },
    {
        id: "tools.track_forward",
        category: "tools",
        label: "Selecionar Faixa para Frente",
        description: "Ativa a ferramenta de seleção de todos os clipes à direita"
    },
    {
        id: "tools.track_backward",
        category: "tools",
        label: "Selecionar Faixa para Trás",
        description: "Ativa a ferramenta de seleção de todos os clipes à esquerda"
    },
    {
        id: "tools.snapping",
        category: "tools",
        label: "Alternar Snapping Magnético",
        description: "Liga ou desliga o alinhamento magnético inteligente de bordas e agulha"
    },
    {
        id: "tools.hand",
        category: "tools",
        label: "Ferramenta Mão / Pan",
        description: "Ativa a ferramenta de navegação e arrasto contínuo da timeline (Pan)"
    },
    {
        id: "tools.zoom",
        category: "tools",
        label: "Ferramenta Zoom / Lupa",
        description: "Ativa a ferramenta de aproximação e afastamento por clique"
    },
    {
        id: "tools.escape",
        category: "tools",
        label: "Desmarcar Seleção / Fechar Caixas",
        description: "Limpa a seleção de clipes ou fecha pop-ups contextuais e modais"
    },
    {
        id: "tools.rotate_media",
        category: "tools",
        label: "Girar Mídia sob Cursor (+90°)",
        description: "Rotaciona a mídia sob o cursor (hover) na biblioteca ou no monitor de origem"
    },

    // ── EDIÇÃO, CORTES & TRIMS ──────────────────────────────────────────────
    {
        id: "edit.insert",
        category: "edit",
        label: "Inserir na Agulha (Ripple Insert)",
        description: "Insere o trecho marcado no monitor Source na coordenada da agulha empurrando os clipes subsequentes"
    },
    {
        id: "edit.overwrite",
        category: "edit",
        label: "Sobrescrever na Agulha (Overwrite Edit)",
        description: "Insere o trecho marcado no monitor Source na coordenada da agulha substituindo o material sob o intervalo"
    },
    {
        id: "edit.toggle_source_audio",
        category: "edit",
        label: "Alternar Canais na Inserção (AV / V / A)",
        description: "Alterna os canais transferidos do monitor Source para a Timeline: Áudio+Vídeo (AV), Somente Vídeo (V) ou Somente Áudio (A)"
    },
    {
        id: "edit.match_frame",
        category: "edit",
        label: "Localizar Quadro Original na Fonte (Match Frame)",
        description: "Localiza a mídia bruta correspondente ao quadro sob a agulha da timeline e abre no Source Player marcando os pontos IN–OUT originais"
    },
    {
        id: "edit.reverse_match_frame",
        category: "edit",
        label: "Localizar Quadro na Timeline (Reverse Match Frame)",
        description: "Localiza onde o quadro atual sob a agulha do Source Player está sendo utilizado na timeline ativa e salta a agulha para a posição correspondente"
    },
    {
        id: "edit.replace_clip",
        category: "edit",
        label: "Substituir Clipe na Timeline (Replace Edit)",
        description: "Substitui a mídia do clipe alvo (selecionado, sob a agulha ou sob o cursor com Alt no arraste) preservando duração exata, efeitos (Ken Burns), cor e velocidade"
    },
    {
        id: "edit.create_subclip",
        category: "edit",
        label: "Criar Subclipe na Biblioteca (Make Subclip)",
        description: "Gera um novo item virtual na biblioteca a partir do intervalo [IN–OUT] delimitado no monitor Source"
    },
    {
        id: "edit.freeze_frame",
        category: "edit",
        label: "Congelar Quadro (Freeze Frame)",
        description: "Captura o quadro sob a agulha e insere um segmento estático na timeline (Ctrl+Shift+F)"
    },
    {
        id: "edit.clip_speed",
        category: "edit",
        label: "Velocidade / Duração do Clipe (Speed / Duration)",
        description: "Abre o diálogo de velocidade percentual, duração proporcional e reversão do clipe selecionado (Ctrl+R)"
    },
    {
        id: "edit.fit_to_gap",
        category: "edit",
        label: "Preencher Espaço na Trilha (Fit to Gap)",
        description: "Estende a duração do clipe ajustando a velocidade para preencher automaticamente o espaço vazio adjacente na pista (Ctrl+Alt+R)"
    },
    {
        id: "edit.apply_audio_crossfade",
        category: "edit",
        label: "Crossfade de Áudio (Potência Constante)",
        description: "Aplica transição de crossfade de áudio de potência constante (Equal-Power) na emenda entre clipes contíguos ou no clipe selecionado (Ctrl+Shift+D)"
    },
    {
        id: "edit.apply_video_transition",
        category: "edit",
        label: "Transição de Vídeo Padrão (Cross Dissolve)",
        description: "Aplica transição de vídeo (Cross Dissolve, Dip to Black ou Dip to White) na emenda contígua sob a agulha ou entre os clipes selecionados (Ctrl+D)"
    },
    {
        id: "timeline.render_in_to_out",
        category: "edit",
        label: "Renderizar Efeitos In para Out (Cache NLE)",
        description: "Pré-renderiza o intervalo da timeline (In-Out ou trechos pesados) para playback suave em cache (Enter)"
    },
    {
        id: "edit.split",
        category: "edit",
        label: "Dividir Clipe no Playhead (Split)",
        description: "Fatia o clipe sob a agulha de reprodução (ou o clipe selecionado)"
    },
    {
        id: "edit.ripple_trim_head",
        category: "edit",
        label: "Ripple Trim Início (Até a Agulha)",
        description: "Corta o início do clipe até a agulha e fecha o espaço na timeline"
    },
    {
        id: "edit.ripple_trim_tail",
        category: "edit",
        label: "Ripple Trim Fim (Da Agulha ao Fim)",
        description: "Corta da agulha até o final do clipe e fecha o espaço na timeline"
    },
    {
        id: "edit.lift_delete",
        category: "edit",
        label: "Lift Delete (Apagar Clipe)",
        description: "Apaga o clipe selecionado deixando o espaço vazio (gap) intacto"
    },
    {
        id: "edit.ripple_delete",
        category: "edit",
        label: "Ripple Delete (Apagar e Fechar Espaço)",
        description: "Apaga o clipe e puxa todos os clipes posteriores para fechar a lacuna"
    },
    {
        id: "edit.lift_in_out",
        category: "edit",
        label: "Lift no Intervalo IN–OUT",
        description: "Apaga o conteúdo dentro do intervalo IN–OUT nas pistas ativas deixando o espaço vazio (gap)"
    },
    {
        id: "edit.extract_in_out",
        category: "edit",
        label: "Extract (Ripple Delete) no Intervalo IN–OUT",
        description: "Apaga o conteúdo dentro do intervalo IN–OUT e puxa os clipes posteriores para fechar o espaço"
    },
    {
        id: "edit.delete_single_stream",
        category: "edit",
        label: "Apagar Faixa Única (Desvincular Par)",
        description: "Apaga apenas o vídeo ou o áudio selecionado, preservando o outro fluxo"
    },
    {
        id: "edit.unlink_av",
        category: "edit",
        label: "Desvincular Par Áudio/Vídeo",
        description: "Quebra a vinculação estrita entre o vídeo e seu par de áudio correspondente"
    },
    {
        id: "edit.nudge_left",
        category: "edit",
        label: "Nudge: Deslocar 1 Frame para Trás",
        description: "Move o clipe selecionado 1 frame para a esquerda na timeline"
    },
    {
        id: "edit.nudge_right",
        category: "edit",
        label: "Nudge: Deslocar 1 Frame para Frente",
        description: "Move o clipe selecionado 1 frame para a direita na timeline"
    },
    {
        id: "edit.trim_in_nudge_left",
        category: "edit",
        label: "Trim Ponto IN: Recuar 1 Frame",
        description: "Expande ou contrai a ponta inicial do clipe selecionado em 1 frame"
    },
    {
        id: "edit.trim_in_nudge_right",
        category: "edit",
        label: "Trim Ponto IN: Avançar 1 Frame",
        description: "Avança a ponta inicial do clipe selecionado em 1 frame"
    },
    {
        id: "edit.trim_out_nudge_left",
        category: "edit",
        label: "Trim Ponto OUT: Recuar 1 Frame",
        description: "Recua a ponta final do clipe selecionado em 1 frame"
    },
    {
        id: "edit.trim_out_nudge_right",
        category: "edit",
        label: "Trim Ponto OUT: Avançar 1 Frame",
        description: "Avança a ponta final do clipe selecionado em 1 frame"
    },
    {
        id: "edit.select_clip_at_playhead",
        category: "edit",
        label: "Selecionar Clipe sob a Agulha",
        description: "Seleciona o clipe na trilha ativa posicionado sob a agulha de reprodução (D)"
    },
    {
        id: "edit.select_clips_multi",
        category: "edit",
        label: "Multi-Seleção na Agulha (Adicionar à Seleção)",
        description: "Seleciona todos os clipes sob a agulha em todas as pistas e adiciona à seleção existente (Shift+D)"
    },
    {
        id: "edit.toggle_clip_disable",
        category: "edit",
        label: "Ativar / Desativar Clipe (Mute / Bypass)",
        description: "Alterna se o clipe selecionado (ou sob a agulha) está ativo ou desativado"
    },

    // ── MARCADORES ──────────────────────────────────────────────────────────
    {
        id: "markers.add_edit",
        category: "markers",
        label: "Adicionar / Editar Marcador",
        description: "Cria um novo marcador ou abre o popover de edição rápida no playhead"
    },
    {
        id: "markers.next",
        category: "markers",
        label: "Pular para o Próximo Marcador",
        description: "Avança a agulha de reprodução até o marcador seguinte na timeline"
    },
    {
        id: "markers.prev",
        category: "markers",
        label: "Pular para o Marcador Anterior",
        description: "Recua a agulha de reprodução até o marcador anterior na timeline"
    },
    {
        id: "markers.toggle_crucial",
        category: "markers",
        label: "Alternar Momento Crucial (Player / Galeria)",
        description: "Marca ou desmarca o quadro atual como Momento Crucial para reprodução rápida em hover"
    },

    // ── ASSISTÊNCIA DE IA & TOMADAS ─────────────────────────────────────────
    {
        id: "ai.toggle_source_face_overlay",
        category: "ai",
        label: "Alternar Detecção Facial no Source",
        description: "Exibe ou oculta a camada visual de caixas de detecção facial e grounding no Monitor de Origem (Source)"
    },
    {
        id: "ai.toggle_alternatives",
        category: "ai",
        label: "Alternar Tomadas / Alternativas de IA",
        description: "Abre o seletor de tomadas alternativas em clipes gerados por IA / Inspetor"
    },
    {
        id: "ai.accept_ghost",
        category: "ai",
        label: "Aceitar Sugestão de IA",
        description: "Aprova a sugestão da faixa fantasma de IA, tornando-a clipe real na trilha"
    },
    {
        id: "ai.reject_ghost",
        category: "ai",
        label: "Rejeitar Sugestão de IA",
        description: "Descarta e remove a sugestão fantasma da timeline"
    },

    // ── CANVAS, ZOOM & HISTÓRICO ────────────────────────────────────────────
    {
        id: "timeline.zoom_fit",
        category: "canvas_history",
        label: "Ajustar Sequência na Tela (Zoom to Fit)",
        description: "Enquadra perfeitamente todos os clipes na timeline ou restaura o zoom anterior (Toggle)"
    },
    {
        id: "timeline.zoom_in",
        category: "canvas_history",
        label: "Aumentar Zoom na Linha do Tempo",
        description: "Aproxima o zoom horizontal da régua e clipes da timeline"
    },
    {
        id: "timeline.zoom_out",
        category: "canvas_history",
        label: "Diminuir Zoom na Linha do Tempo",
        description: "Afasta o zoom horizontal da régua e clipes da timeline"
    },
    {
        id: "timeline.zoom_reset",
        category: "canvas_history",
        label: "Restaurar Zoom Padrão (1:1 / 0.5 px/f)",
        description: "Restaura a escala da régua e dos clipes para o zoom padrão de 0.5 pixels por frame"
    },
    {
        id: "timeline.toggle_selection_follows_playhead",
        category: "canvas_history",
        label: "Alternar 'Seleção Acompanha a Agulha'",
        description: "Ativa ou desativa a seleção automática do clipe sob a agulha ao se mover"
    },
    {
        id: "timeline.toggle_follow_playhead",
        category: "canvas_history",
        label: "Alternar 'Timeline Segue a Agulha' (Auto-Scroll)",
        description: "Ativa ou desativa a rolagem automática da timeline para acompanhar o cursor de reprodução"
    },
    {
        id: "timeline.toggle_track_lock",
        category: "canvas_history",
        label: "Travar / Destravar Pista Ativa (Track Lock)",
        description: "Ativa ou desativa o cadeado físico de proteção total na pista selecionada"
    },
    {
        id: "timeline.toggle_all_tracks_lock",
        category: "canvas_history",
        label: "Travar / Destravar Todas as Pistas",
        description: "Alterna o cadeado físico em todas as pistas de vídeo, áudio e texto da timeline"
    },
    {
        id: "timeline.toggle_safe_margins",
        category: "canvas_history",
        label: "Alternar Margens de Segurança & Guias no Player (Safe Margins)",
        description: "Exibe ou oculta o overlay vetorial de Action Safe (90%), Title Safe (80%), Cruz Central e Máscaras de Proporção no Monitor de Programa"
    },
    {
        id: "legendas.gerar",
        category: "canvas_history",
        label: "Gerar Legendas da Sequência (Transcrição)",
        description: "Abre o assistente de legendas profissionais (clássico 42×2 / karaokê) com auditoria de sincronia"
    },
    {
        id: "timeline.cycle_aspect_mask",
        category: "canvas_history",
        label: "Alternar Máscara de Proporção no Player (16:9 / 9:16 / 1:1 / 2.39:1)",
        description: "Alterna ciclicamente entre as máscaras de proporção de aspecto (16:9, 9:16, 1:1, 2.39:1, 4:5, 4:3, Sem Máscara) no Monitor de Programa"
    },
    {
        id: "edit.copy_clips",
        category: "edit",
        label: "Copiar Clipes Selecionados (Entre Abas)",
        description: "Copia os clipes selecionados (com vínculo A/V e transições internas) para o clipboard compartilhado entre sequências"
    },
    {
        id: "edit.cut_clips",
        category: "edit",
        label: "Recortar Clipes Selecionados (Entre Abas)",
        description: "Copia os clipes selecionados para o clipboard compartilhado e os remove da sequência atual"
    },
    {
        id: "edit.paste_clips",
        category: "edit",
        label: "Colar Clipes na Agulha (Entre Abas)",
        description: "Cola os clipes copiados na posição atual da agulha na sequência ativa, adaptando FPS e evitando sobreposições"
    },
    {
        id: "timeline.save_sequence",
        category: "canvas_history",
        label: "Salvar Sequência Ativa",
        description: "Persiste a sequência da aba ativa no banco de dados do projeto"
    },
    {
        id: "timeline.new_sequence",
        category: "canvas_history",
        label: "Nova Aba de Sequência",
        description: "Cria e ativa uma nova sequência vazia em uma nova aba da timeline"
    },
    {
        id: "timeline.close_sequence_tab",
        category: "canvas_history",
        label: "Fechar Aba de Sequência Ativa",
        description: "Fecha a aba ativa mantendo a sequência salva no banco de dados para reabertura posterior"
    },
    {
        id: "timeline.prev_sequence_tab",
        category: "canvas_history",
        label: "Aba de Sequência Anterior",
        description: "Alterna instantaneamente para a sequência aberta à esquerda na barra de abas"
    },
    {
        id: "timeline.next_sequence_tab",
        category: "canvas_history",
        label: "Próxima Aba de Sequência",
        description: "Alterna instantaneamente para a sequência aberta à direita na barra de abas"
    },
    {
        id: "history.undo",
        category: "canvas_history",
        label: "Desfazer Ação (Undo)",
        description: "Desfaz a última alteração realizada na timeline"
    },
    {
        id: "history.redo",
        category: "canvas_history",
        label: "Refazer Ação (Redo)",
        description: "Refaz a edição desfeita anteriormente"
    },
    {
        id: "workspace.save",
        category: "canvas_history",
        label: "Salvar Preset de Workspace",
        description: "Abre o diálogo para salvar o layout visual atual da interface"
    },

    // ── LAYOUT & WORKSPACE (NUMPAD & SLOTS) ──────────────────────────────────
    {
        id: "layout.undo",
        category: "workspace_numpad",
        label: "Desfazer Mudança de Layout",
        description: "Desfaz a última mudança na disposição dos painéis (histórico separado do da timeline)"
    },
    {
        id: "layout.redo",
        category: "workspace_numpad",
        label: "Refazer Mudança de Layout",
        description: "Refaz a mudança de layout desfeita anteriormente"
    },
    {
        id: "layout.reset",
        category: "workspace_numpad",
        label: "Restaurar Layout do Workspace",
        description: "Volta à versão salva do workspace carregado (ou ao Padrão); pode ser desfeito"
    },
    {
        id: "workspace.numpad_1",
        category: "workspace_numpad",
        label: "Timeline: Expansão Direcional Esquerda",
        description: "Alterna a expansão da timeline sob a sidebar esquerda (bottom-left ↔ center)"
    },
    {
        id: "workspace.alt_numpad_1",
        category: "workspace_numpad",
        label: "Timeline: Toggle Cabeçalho de Pistas",
        description: "Oculta ou exibe a área de faixas e timecode da timeline (Track Headers)"
    },
    {
        id: "workspace.numpad_2",
        category: "workspace_numpad",
        label: "Timeline: Alternar Centro ↔ Faixa Total",
        description: "Alterna a timeline entre os menus (center) e largura total na base (bottom-full)"
    },
    {
        id: "workspace.alt_numpad_2",
        category: "workspace_numpad",
        label: "Timeline: Recolher / Restaurar Verticalmente",
        description: "Recolhe ou expande o painel da timeline para a linha restauradora na base"
    },
    {
        id: "workspace.ctrl_numpad_2",
        category: "workspace_numpad",
        label: "Timeline: Destacar / Reanexar Janela",
        description: "Abre a timeline em janela flutuante para o segundo monitor ou a reanexa"
    },
    {
        id: "workspace.numpad_3",
        category: "workspace_numpad",
        label: "Timeline: Expansão Direcional Direita",
        description: "Alterna a expansão da timeline sob a sidebar direita (bottom-right ↔ center)"
    },
    {
        id: "workspace.alt_numpad_3",
        category: "workspace_numpad",
        label: "Timeline: Toggle Barra de Ferramentas",
        description: "Recolhe ou expande a barra vertical de ferramentas de corte (V, C, Trims)"
    },
    {
        id: "workspace.numpad_4",
        category: "workspace_numpad",
        label: "Biblioteca: Ocultar / Exibir",
        description: "Recolhe ou expande a sidebar esquerda (Biblioteca de mídias, temas, rostos)"
    },
    {
        id: "workspace.alt_numpad_4",
        category: "workspace_numpad",
        label: "Biblioteca: Layout Estúdio (Maximizar)",
        description: "Maximiza a biblioteca no layout estúdio com timeline e players empilhados"
    },
    {
        id: "workspace.ctrl_numpad_4",
        category: "workspace_numpad",
        label: "Biblioteca: Destacar / Reanexar Janela",
        description: "Abre a biblioteca em janela flutuante externa ou a reanexa"
    },
    {
        id: "workspace.numpad_5",
        category: "workspace_numpad",
        label: "Inspetor: Ocultar / Exibir",
        description: "Recolhe ou expande o painel de Ajustes & Efeitos (Inspetor)"
    },
    {
        id: "workspace.alt_numpad_5",
        category: "workspace_numpad",
        label: "Inspetor: Maximizar / Restaurar",
        description: "Maximiza o painel de Ajustes & Efeitos no espaço disponível"
    },
    {
        id: "workspace.ctrl_numpad_5",
        category: "workspace_numpad",
        label: "Inspetor: Destacar / Reanexar Janela",
        description: "Abre o Inspetor em janela flutuante externa ou o reanexa"
    },
    {
        id: "workspace.numpad_6",
        category: "workspace_numpad",
        label: "Painel Direito: Ocultar / Exibir",
        description: "Recolhe ou expande a sidebar direita (Transcrição, Visão IA, Tarefas, Logs)"
    },
    {
        id: "workspace.alt_numpad_6",
        category: "workspace_numpad",
        label: "Painel Direito: Maximizar / Restaurar",
        description: "Maximiza a sidebar direita no espaço disponível"
    },
    {
        id: "workspace.ctrl_numpad_6",
        category: "workspace_numpad",
        label: "Painel Direito: Destacar / Reanexar Janela",
        description: "Abre a sidebar direita em janela flutuante externa ou a reanexa"
    },
    {
        id: "workspace.numpad_7",
        category: "workspace_numpad",
        label: "Source Player: Ocultar / Exibir",
        description: "Oculta ou exibe o monitor de origem (Source Player)"
    },
    {
        id: "workspace.alt_numpad_7",
        category: "workspace_numpad",
        label: "Source Player: Maximizar / Restaurar",
        description: "Maximiza o monitor de origem no palco central"
    },
    {
        id: "workspace.ctrl_numpad_7",
        category: "workspace_numpad",
        label: "Source Player: Destacar / Reanexar Janela",
        description: "Abre o monitor de origem em janela flutuante externa ou o reanexa"
    },
    {
        id: "workspace.numpad_8",
        category: "workspace_numpad",
        label: "Header Geral: Ocultar / Exibir",
        description: "Recolhe ou expande o cabeçalho superior da aplicação para ganhar espaço vertical"
    },
    {
        id: "workspace.numpad_9",
        category: "workspace_numpad",
        label: "Program Player: Ocultar / Exibir",
        description: "Oculta ou exibe o monitor de programa (Program Player)"
    },
    {
        id: "workspace.alt_numpad_9",
        category: "workspace_numpad",
        label: "Program Player: Maximizar / Restaurar",
        description: "Maximiza o monitor de programa no palco central"
    },
    {
        id: "workspace.ctrl_numpad_9",
        category: "workspace_numpad",
        label: "Program Player: Destacar / Reanexar Janela",
        description: "Abre o monitor de programa em janela flutuante externa ou o reanexa"
    },
    {
        id: "workspace.numpad_0",
        category: "workspace_numpad",
        label: "Modo Foco / Cinema / Zen",
        description: "Macro global: recolhe ou restaura Header e todas as Sidebars simultaneamente"
    },
    {
        id: "workspace.numpad_decimal",
        category: "workspace_numpad",
        label: "Timeline: Toggle Cabeçalho Superior",
        description: "Recolhe ou restaura a barra superior de nome, zoom e sequência da timeline"
    },
    {
        id: "workspace.numpad_add",
        category: "workspace_numpad",
        label: "Timeline: Aumentar Altura das Pistas",
        description: "Aumenta a altura das faixas de áudio e vídeo na timeline (+10 pontos percentuais, até 170%)"
    },
    {
        id: "workspace.numpad_subtract",
        category: "workspace_numpad",
        label: "Timeline: Diminuir Altura das Pistas",
        description: "Diminui a altura das faixas de áudio e vídeo na timeline (-10 pontos percentuais, até 50%)"
    },
    {
        id: "workspace.numpad_divide",
        category: "workspace_numpad",
        label: "Monitores: Alternar Lado a Lado / Empilhados",
        description: "Alterna a disposição dos monitores entre horizontal e vertical"
    },
    {
        id: "workspace.numpad_multiply",
        category: "workspace_numpad",
        label: "Monitores: Swap / Alternar Foco",
        description: "Alterna o foco ativo entre o Monitor Source e o Monitor Program"
    },
    {
        id: "workspace.numpad_enter",
        category: "workspace_numpad",
        label: "Maximizar / Restaurar Painel sob Foco",
        description: "Maximiza ou restaura o painel ativo ou sob o cursor"
    },
    // Slots de Workspace 1 a 9
    ...Array.from({ length: 9 }, (_, i) => ({
        id: `workspace.load_slot_${i + 1}`,
        category: "workspace_numpad",
        label: `Workspace: Carregar Slot ${i + 1}`,
        description: `Carrega instantaneamente o layout salvo no slot numérico ${i + 1} (Ctrl + Alt + ${i + 1})`
    })),
    ...Array.from({ length: 9 }, (_, i) => ({
        id: `workspace.save_slot_${i + 1}`,
        category: "workspace_numpad",
        label: `Workspace: Salvar no Slot ${i + 1}`,
        description: `Grava a disposição atual diretamente no slot numérico ${i + 1} (Ctrl + Alt + Shift + ${i + 1})`
    }))
];

// Normaliza propriedades name e label para interoperabilidade total
COMMANDS_CATALOG.forEach(cmd => {
    if (!cmd.name && cmd.label) cmd.name = cmd.label;
    if (!cmd.label && cmd.name) cmd.label = cmd.name;
});
Object.values(COMMAND_CATEGORIES).forEach(cat => {
    if (!cat.name && cat.label) cat.name = cat.label;
    if (!cat.label && cat.name) cat.label = cat.name;
});

// Mapeamentos Padrão dos Perfis
export const KEYMAP_PRESETS = {
    // 1. CapIAu Padrão (Moderno, Híbrido, Eficiente)
    capiau: {
        "playback.play_pause": ["Space"],
        "playback.shuttle_reverse": ["KeyJ"],
        "playback.shuttle_stop": ["KeyK"],
        "playback.shuttle_forward": ["KeyL"],
        "playback.jog_prev_frame": ["KeyK+KeyJ"],
        "playback.jog_next_frame": ["KeyK+KeyL"],
        "playback.mark_in": ["KeyI"],
        "playback.mark_out": ["KeyO"],
        "playback.clear_in": ["Alt+KeyI"],
        "playback.clear_out": ["Alt+KeyO"],
        "playback.clear_in_out": ["Alt+KeyX"],
        "playback.mark_clip": ["KeyX"],
        "playback.goto_in": ["Shift+KeyI"],
        "playback.goto_out": ["Shift+KeyO"],
        "playback.play_in_to_out": ["Shift+Space", "Alt+Slash"],
        "playback.toggle_loop": ["Ctrl+KeyL", "Ctrl+Shift+Space"],
        "playback.append_timeline": ["Shift+KeyE"],
        "playback.step_prev": ["ArrowLeft"],
        "playback.step_next": ["ArrowRight"],
        "playback.shuttle_fast_forward": ["Shift+ArrowRight"],
        "playback.shuttle_fast_reverse": ["Shift+ArrowLeft"],
        "playback.shuttle_slow_forward": ["Ctrl+ArrowRight"],
        "playback.shuttle_slow_reverse": ["Ctrl+ArrowLeft"],
        "playback.prev_edit_point": ["ArrowUp", "KeyA"],
        "playback.next_edit_point": ["ArrowDown", "KeyS"],
        "navigation.goto_timecode": ["Ctrl+KeyG"],

        "tools.select": ["KeyV"],
        "tools.marquee": ["Shift+KeyV"],
        "tools.blade": ["KeyC"],
        "tools.blade_global": ["Shift+KeyC"],
        "tools.slip": ["KeyY"],
        "tools.slide": ["KeyU"],
        "tools.rolling": ["Shift+KeyN"],
        "tools.rate_stretch": ["Shift+KeyR", "KeyX"],
        "tools.track_forward": ["KeyT"],
        "tools.track_backward": ["Shift+KeyT"],
        "tools.snapping": ["KeyN", "Shift+KeyS"],
        "tools.hand": ["KeyH"],
        "tools.escape": ["Escape"],
        "tools.rotate_media": ["KeyR"],

        "edit.insert": ["Comma"],
        "edit.overwrite": ["Period"],
        "edit.toggle_source_audio": ["Ctrl+Alt+KeyA"],
        "edit.match_frame": ["Alt+KeyF"],
        "edit.reverse_match_frame": ["Shift+KeyF"],
        "edit.replace_clip": ["Ctrl+Shift+KeyR"],
        "edit.create_subclip": ["Ctrl+KeyU"],
        "edit.freeze_frame": ["Ctrl+Shift+KeyF"],
        "edit.clip_speed": ["Ctrl+KeyR"],
        "edit.fit_to_gap": ["Ctrl+Alt+KeyR"],
        "edit.apply_audio_crossfade": ["Ctrl+Shift+KeyD"],
        "edit.apply_video_transition": ["Ctrl+KeyD"],
        "timeline.render_in_to_out": ["Enter"],
        "edit.split": ["KeyE", "KeyZ", "Alt+KeyE", "Alt+KeyZ"],
        "edit.ripple_trim_head": ["KeyQ"],
        "edit.ripple_trim_tail": ["KeyW"],
        "edit.lift_delete": ["Delete", "Alt+KeyR"],
        "edit.ripple_delete": ["KeyR", "Backspace", "Shift+Delete"],
        "edit.select_clip_at_playhead": ["KeyD"],
        "edit.select_clips_multi": ["Shift+KeyD"],
        "edit.toggle_clip_disable": ["KeyF"],
        "edit.lift_in_out": ["Semicolon", "Alt+Delete"],
        "edit.extract_in_out": ["Quote", "Alt+Shift+Delete"],
        "edit.delete_single_stream": ["Alt+Delete"],
        "edit.unlink_av": ["Ctrl+KeyL", "Ctrl+Shift+KeyU"],
        // A seta sozinha anda a agulha (playback.step_*), com ou sem plano escolhido.
        // Empurrar o plano e aparar as pontas usam modificadores, como no perfil Adobe Premiere Pro.
        // "[" aparece só no Ponto IN e "]" só no Ponto OUT (antes "[" estava nos dois).
        "edit.nudge_left": ["Alt+ArrowLeft"],
        "edit.nudge_right": ["Alt+ArrowRight"],
        "edit.trim_in_nudge_left": ["Ctrl+Alt+ArrowLeft", "BracketLeft"],
        "edit.trim_in_nudge_right": ["Ctrl+Alt+ArrowRight"],
        "edit.trim_out_nudge_left": ["Alt+Shift+ArrowLeft"],
        "edit.trim_out_nudge_right": ["Alt+Shift+ArrowRight", "BracketRight"],

        "markers.add_edit": ["KeyM"],
        "markers.next": ["Shift+KeyM"],
        "markers.prev": ["Alt+KeyM"],
        "markers.toggle_crucial": ["Ctrl+Shift+KeyK", "Ctrl+Shift+KeyM"],

        "ai.toggle_source_face_overlay": ["Ctrl+Alt+KeyB"],
        "ai.toggle_alternatives": ["Alt+KeyA"],
        "ai.accept_ghost": ["Enter", "KeyY"],
        "ai.reject_ghost": ["Delete", "KeyN"],

        "history.undo": ["Ctrl+KeyZ"],
        "history.redo": ["Ctrl+Shift+KeyZ", "Ctrl+KeyY"],
        "workspace.save": ["Ctrl+Shift+KeyS"],
        "layout.undo": ["Ctrl+Alt+KeyZ"],
        "layout.redo": ["Ctrl+Alt+Shift+KeyZ"],
        "layout.reset": [],

        "timeline.zoom_fit": ["Backslash", "Shift+KeyZ"],
        "timeline.zoom_in": ["Equal", "NumpadAdd"],
        "timeline.zoom_out": ["Minus", "NumpadSubtract"],
        "timeline.zoom_reset": ["Ctrl+Digit1"],
        "timeline.toggle_selection_follows_playhead": ["Ctrl+Alt+KeyP"],
        "timeline.toggle_follow_playhead": ["Ctrl+Alt+KeyF"],
        "timeline.toggle_track_lock": ["Shift+KeyL"],
        "timeline.toggle_all_tracks_lock": ["Ctrl+Alt+Shift+KeyL"],
        "timeline.toggle_safe_margins": ["Ctrl+Shift+KeyG"],
        "legendas.gerar": ["Alt+Shift+KeyC"],
        "timeline.cycle_aspect_mask": ["Ctrl+Alt+KeyG"],
        "edit.copy_clips": ["Ctrl+KeyC"],
        "edit.cut_clips": ["Ctrl+KeyX"],
        "edit.paste_clips": ["Ctrl+KeyV"],
        "timeline.save_sequence": ["Ctrl+KeyS"],
        "timeline.new_sequence": ["Ctrl+Alt+KeyN"],
        "timeline.close_sequence_tab": ["Ctrl+Alt+KeyW"],
        "timeline.prev_sequence_tab": ["Ctrl+Alt+BracketLeft", "Alt+PageUp"],
        "timeline.next_sequence_tab": ["Ctrl+Alt+BracketRight", "Alt+PageDown"],

        // Layout & Workspace (Numpad & Slots)
        "workspace.numpad_1": ["Numpad1"],
        "workspace.alt_numpad_1": ["Alt+Numpad1"],
        "workspace.numpad_2": ["Numpad2"],
        "workspace.alt_numpad_2": ["Alt+Numpad2"],
        "workspace.ctrl_numpad_2": ["Ctrl+Numpad2"],
        "workspace.numpad_3": ["Numpad3"],
        "workspace.alt_numpad_3": ["Alt+Numpad3"],
        "workspace.numpad_4": ["Numpad4"],
        "workspace.alt_numpad_4": ["Alt+Numpad4"],
        "workspace.ctrl_numpad_4": ["Ctrl+Numpad4"],
        "workspace.numpad_5": ["Numpad5"],
        "workspace.alt_numpad_5": ["Alt+Numpad5"],
        "workspace.ctrl_numpad_5": ["Ctrl+Numpad5"],
        "workspace.numpad_6": ["Numpad6"],
        "workspace.alt_numpad_6": ["Alt+Numpad6"],
        "workspace.ctrl_numpad_6": ["Ctrl+Numpad6"],
        "workspace.numpad_7": ["Numpad7"],
        "workspace.alt_numpad_7": ["Alt+Numpad7"],
        "workspace.ctrl_numpad_7": ["Ctrl+Numpad7"],
        "workspace.numpad_8": ["Numpad8"],
        "workspace.numpad_9": ["Numpad9"],
        "workspace.alt_numpad_9": ["Alt+Numpad9"],
        "workspace.ctrl_numpad_9": ["Ctrl+Numpad9"],
        "workspace.numpad_0": ["Numpad0"],
        "workspace.numpad_decimal": ["NumpadDecimal"],
        "workspace.numpad_add": ["NumpadAdd"],
        "workspace.numpad_subtract": ["NumpadSubtract"],
        "workspace.numpad_divide": ["NumpadDivide"],
        "workspace.numpad_multiply": ["NumpadMultiply"],
        "workspace.numpad_enter": ["NumpadEnter"],

        // Slots de Workspace 1 a 9
        "workspace.load_slot_1": ["Ctrl+Alt+Digit1", "Ctrl+Alt+Numpad1"],
        "workspace.save_slot_1": ["Ctrl+Alt+Shift+Digit1", "Ctrl+Alt+Shift+Numpad1"],
        "workspace.load_slot_2": ["Ctrl+Alt+Digit2", "Ctrl+Alt+Numpad2"],
        "workspace.save_slot_2": ["Ctrl+Alt+Shift+Digit2", "Ctrl+Alt+Shift+Numpad2"],
        "workspace.load_slot_3": ["Ctrl+Alt+Digit3", "Ctrl+Alt+Numpad3"],
        "workspace.save_slot_3": ["Ctrl+Alt+Shift+Digit3", "Ctrl+Alt+Shift+Numpad3"],
        "workspace.load_slot_4": ["Ctrl+Alt+Digit4", "Ctrl+Alt+Numpad4"],
        "workspace.save_slot_4": ["Ctrl+Alt+Shift+Digit4", "Ctrl+Alt+Shift+Numpad4"],
        "workspace.load_slot_5": ["Ctrl+Alt+Digit5", "Ctrl+Alt+Numpad5"],
        "workspace.save_slot_5": ["Ctrl+Alt+Shift+Digit5", "Ctrl+Alt+Shift+Numpad5"],
        "workspace.load_slot_6": ["Ctrl+Alt+Digit6", "Ctrl+Alt+Numpad6"],
        "workspace.save_slot_6": ["Ctrl+Alt+Shift+Digit6", "Ctrl+Alt+Shift+Numpad6"],
        "workspace.load_slot_7": ["Ctrl+Alt+Digit7", "Ctrl+Alt+Numpad7"],
        "workspace.save_slot_7": ["Ctrl+Alt+Shift+Digit7", "Ctrl+Alt+Shift+Numpad7"],
        "workspace.load_slot_8": ["Ctrl+Alt+Digit8", "Ctrl+Alt+Numpad8"],
        "workspace.save_slot_8": ["Ctrl+Alt+Shift+Digit8", "Ctrl+Alt+Shift+Numpad8"],
        "workspace.load_slot_9": ["Ctrl+Alt+Digit9", "Ctrl+Alt+Numpad9"],
        "workspace.save_slot_9": ["Ctrl+Alt+Shift+Digit9", "Ctrl+Alt+Shift+Numpad9"]
    },

    // 2. Kdenlive (Linux / Open Source NLE)
    kdenlive: {
        "playback.play_pause": ["Space"],
        "playback.shuttle_reverse": ["KeyJ"],
        "playback.shuttle_stop": ["KeyK"],
        "playback.shuttle_forward": ["KeyL"],
        "playback.jog_prev_frame": ["KeyK+KeyJ", "ArrowLeft"],
        "playback.jog_next_frame": ["KeyK+KeyL", "ArrowRight"],
        "playback.mark_in": ["KeyI"],
        "playback.mark_out": ["KeyO"],
        "playback.clear_in": ["Ctrl+Shift+KeyI", "Alt+KeyI"],
        "playback.clear_out": ["Ctrl+Shift+KeyO", "Alt+KeyO"],
        "playback.clear_in_out": ["Alt+KeyX", "Ctrl+Shift+KeyA"],
        "playback.mark_clip": ["KeyX"],
        "playback.goto_in": ["Shift+KeyI"],
        "playback.goto_out": ["Shift+KeyO"],
        "playback.play_in_to_out": ["Shift+Space"],
        "playback.toggle_loop": ["Ctrl+Shift+Space", "Ctrl+KeyL"],
        "playback.append_timeline": ["KeyE"],
        "playback.step_prev": ["ArrowLeft"],
        "playback.step_next": ["ArrowRight"],
        "playback.shuttle_fast_forward": ["Shift+ArrowRight"],
        "playback.shuttle_fast_reverse": ["Shift+ArrowLeft"],
        "playback.shuttle_slow_forward": ["Ctrl+ArrowRight"],
        "playback.shuttle_slow_reverse": ["Ctrl+ArrowLeft"],
        "playback.prev_edit_point": ["Alt+ArrowLeft", "ArrowUp"],
        "playback.next_edit_point": ["Alt+ArrowRight", "ArrowDown"],
        "navigation.goto_timecode": ["Ctrl+KeyG"],

        "tools.select": ["KeyS"],
        "tools.marquee": ["Shift+KeyS"],
        "tools.blade": ["KeyC"],
        "tools.blade_global": ["Shift+KeyC"],
        "tools.slip": ["KeyY"],
        "tools.slide": ["KeyU"],
        "tools.rolling": ["KeyN"],
        "tools.rate_stretch": ["Shift+KeyR"],
        "tools.track_forward": ["KeyM"],
        "tools.track_backward": ["Shift+KeyM"],
        "tools.snapping": ["F10", "KeyS"],
        "tools.hand": ["KeyH"],
        "tools.zoom": ["KeyZ"],
        "tools.escape": ["Escape"],
        "tools.rotate_media": ["KeyR"],

        "edit.insert": ["KeyV", "Comma"],
        "edit.overwrite": ["KeyB", "Period"],
        "edit.toggle_source_audio": ["Ctrl+Alt+KeyA"],
        "edit.match_frame": ["Alt+KeyF"],
        "edit.reverse_match_frame": ["Shift+KeyF"],
        "edit.replace_clip": ["Ctrl+Shift+KeyR"],
        "edit.create_subclip": ["Ctrl+KeyU"],
        "edit.freeze_frame": ["Ctrl+Shift+KeyF"],
        "edit.clip_speed": ["Ctrl+KeyR"],
        "edit.fit_to_gap": ["Ctrl+Alt+KeyR"],
        "edit.apply_audio_crossfade": ["Ctrl+Shift+KeyD", "KeyU"],
        "edit.apply_video_transition": ["Ctrl+KeyD"],
        "timeline.render_in_to_out": ["Enter"],
        "edit.split": ["Shift+KeyR", "KeyX"],
        "edit.ripple_trim_head": ["BracketLeft", "KeyQ"],
        "edit.ripple_trim_tail": ["BracketRight", "KeyW"],
        "edit.lift_delete": ["Backspace"],
        "edit.ripple_delete": ["Delete", "Shift+Delete"],
        "edit.lift_in_out": ["Alt+Backspace", "Semicolon"],
        "edit.extract_in_out": ["Shift+Delete", "Quote"],
        "edit.delete_single_stream": ["Alt+Delete"],
        "edit.unlink_av": ["Ctrl+Shift+KeyU", "Ctrl+KeyL"],
        // A seta sozinha anda a agulha e Alt + seta vai ao ponto de corte anterior/seguinte (convenção do Kdenlive).
        // Empurrar o plano e aparar a entrada saíram dessas duas teclas.
        "edit.nudge_left": ["Ctrl+Alt+ArrowLeft"],
        "edit.nudge_right": ["Ctrl+Alt+ArrowRight"],
        "edit.trim_in_nudge_left": ["Ctrl+Shift+ArrowLeft"],
        "edit.trim_in_nudge_right": ["Ctrl+Shift+ArrowRight"],
        "edit.trim_out_nudge_left": ["Alt+Shift+ArrowLeft"],
        "edit.trim_out_nudge_right": ["Alt+Shift+ArrowRight"],

        "markers.add_edit": ["NumpadMultiply", "KeyG", "KeyM"],
        "markers.next": ["Alt+KeyG", "Shift+KeyM"],
        "markers.prev": ["Alt+Shift+KeyG", "Alt+KeyM"],
        "markers.toggle_crucial": ["Ctrl+Shift+KeyK"],

        "ai.toggle_source_face_overlay": ["Ctrl+Alt+KeyB"],
        "ai.toggle_alternatives": ["KeyA"],
        "ai.accept_ghost": ["Enter", "KeyY"],
        "ai.reject_ghost": ["Delete", "KeyN"],

        "history.undo": ["Ctrl+KeyZ"],
        "history.redo": ["Ctrl+Shift+KeyZ", "Ctrl+KeyY"],
        "workspace.save": ["Ctrl+Shift+KeyS"],

        "timeline.zoom_fit": ["Ctrl+Shift+Space"],
        "timeline.zoom_reset": ["Period"],
        "timeline.zoom_in": ["Ctrl+Equal", "Ctrl+NumpadAdd"],
        "timeline.zoom_out": ["Ctrl+Minus", "Ctrl+NumpadSubtract"],
        "timeline.toggle_track_lock": ["Shift+KeyL"],
        "timeline.toggle_all_tracks_lock": ["Ctrl+Alt+Shift+KeyL"],
        "timeline.toggle_safe_margins": ["Ctrl+Shift+KeyG"],
        "legendas.gerar": ["Alt+Shift+KeyC"],
        "timeline.cycle_aspect_mask": ["Ctrl+Alt+KeyG"],
        "edit.copy_clips": ["Ctrl+KeyC"],
        "edit.cut_clips": ["Ctrl+KeyX"],
        "edit.paste_clips": ["Ctrl+KeyV"],
        "timeline.save_sequence": ["Ctrl+KeyS"],
        "timeline.new_sequence": ["Ctrl+Alt+KeyN"],
        "timeline.close_sequence_tab": ["Ctrl+Alt+KeyW"],
        "timeline.prev_sequence_tab": ["Ctrl+Alt+BracketLeft", "Alt+PageUp"],
        "timeline.next_sequence_tab": ["Ctrl+Alt+BracketRight", "Alt+PageDown"]
    },

    // 3. Adobe Premiere Pro
    premiere: {
        "playback.play_pause": ["Space"],
        "playback.shuttle_reverse": ["KeyJ"],
        "playback.shuttle_stop": ["KeyK"],
        "playback.shuttle_forward": ["KeyL"],
        "playback.jog_prev_frame": ["KeyK+KeyJ", "ArrowLeft"],
        "playback.jog_next_frame": ["KeyK+KeyL", "ArrowRight"],
        "playback.mark_in": ["KeyI"],
        "playback.mark_out": ["KeyO"],
        "playback.clear_in": ["Ctrl+Shift+KeyI", "Alt+KeyI"],
        "playback.clear_out": ["Ctrl+Shift+KeyO", "Alt+KeyO"],
        "playback.clear_in_out": ["Ctrl+Shift+KeyX", "Alt+KeyX"],
        "playback.mark_clip": ["Slash", "KeyX"],
        "playback.goto_in": ["Shift+KeyI"],
        "playback.goto_out": ["Shift+KeyO"],
        "playback.play_in_to_out": ["Ctrl+Shift+Space", "Shift+Space", "Alt+KeyK"],
        "playback.toggle_loop": ["Ctrl+KeyL"],
        "playback.append_timeline": ["KeyE"],
        "playback.step_prev": ["ArrowLeft"],
        "playback.step_next": ["ArrowRight"],
        "playback.shuttle_fast_forward": ["Shift+ArrowRight"],
        "playback.shuttle_fast_reverse": ["Shift+ArrowLeft"],
        "playback.shuttle_slow_forward": ["Ctrl+ArrowRight"],
        "playback.shuttle_slow_reverse": ["Ctrl+ArrowLeft"],
        "playback.prev_edit_point": ["ArrowUp"],
        "playback.next_edit_point": ["ArrowDown"],
        "navigation.goto_timecode": ["Ctrl+KeyG"],

        "tools.select": ["KeyV"],
        "tools.marquee": ["Shift+KeyV"],
        "tools.blade": ["KeyC"],
        "tools.blade_global": ["Shift+KeyC", "Ctrl+Shift+KeyK"],
        "tools.slip": ["KeyY"],
        "tools.slide": ["KeyU"],
        "tools.rolling": ["KeyN"],
        "tools.rate_stretch": ["KeyR"],
        "tools.track_forward": ["KeyA"],
        "tools.track_backward": ["Shift+KeyA"],
        "tools.snapping": ["KeyS"],
        "tools.hand": ["KeyH"],
        "tools.zoom": ["KeyZ"],
        "tools.escape": ["Escape"],
        "tools.rotate_media": ["KeyR"],

        "edit.insert": ["Comma"],
        "edit.overwrite": ["Period"],
        "edit.toggle_source_audio": ["Ctrl+Alt+KeyA"],
        "edit.match_frame": ["KeyF"],
        "edit.reverse_match_frame": ["Shift+KeyF"],
        "edit.replace_clip": ["Ctrl+Shift+KeyR"],
        "edit.create_subclip": ["Ctrl+KeyU"],
        "edit.freeze_frame": ["Ctrl+Shift+KeyF"],
        "edit.clip_speed": ["Ctrl+KeyR"],
        "edit.fit_to_gap": ["Ctrl+Alt+KeyR"],
        "edit.apply_audio_crossfade": ["Ctrl+Shift+KeyD"],
        "edit.apply_video_transition": ["Ctrl+KeyD"],
        "timeline.render_in_to_out": ["Enter"],
        "edit.toggle_clip_disable": ["Shift+KeyE"],
        "edit.split": ["Ctrl+KeyK"],
        "edit.ripple_trim_head": ["KeyQ"],
        "edit.ripple_trim_tail": ["KeyW"],
        "edit.lift_delete": ["Backspace"],
        "edit.ripple_delete": ["Shift+Delete", "Alt+Backspace"],
        "edit.lift_in_out": ["Semicolon", "Alt+Delete"],
        "edit.extract_in_out": ["Quote", "Shift+Delete"],
        "edit.delete_single_stream": ["Alt+Delete"],
        "edit.unlink_av": ["Ctrl+KeyL"],
        "edit.nudge_left": ["Alt+ArrowLeft"],
        "edit.nudge_right": ["Alt+ArrowRight"],
        "edit.trim_in_nudge_left": ["Ctrl+Alt+ArrowLeft"],
        "edit.trim_in_nudge_right": ["Ctrl+Alt+ArrowRight"],
        "edit.trim_out_nudge_left": ["Ctrl+Shift+ArrowLeft"],
        "edit.trim_out_nudge_right": ["Ctrl+Shift+ArrowRight"],

        "markers.add_edit": ["KeyM"],
        "markers.next": ["Shift+KeyM"],
        "markers.prev": ["Ctrl+Shift+KeyM", "Alt+KeyM"],
        "markers.toggle_crucial": ["Ctrl+Shift+KeyK"],

        "ai.toggle_source_face_overlay": ["Ctrl+Alt+KeyB"],
        "ai.toggle_alternatives": ["Shift+KeyT", "KeyA"],
        "ai.accept_ghost": ["Enter", "KeyY"],
        "ai.reject_ghost": ["Delete", "KeyN"],

        "history.undo": ["Ctrl+KeyZ"],
        "history.redo": ["Ctrl+Shift+KeyZ", "Ctrl+KeyY"],
        "workspace.save": ["Ctrl+Shift+KeyS"],

        "timeline.zoom_fit": ["Backslash"],
        "timeline.zoom_in": ["Equal", "NumpadAdd"],
        "timeline.zoom_out": ["Minus", "NumpadSubtract"],
        "timeline.zoom_reset": ["Ctrl+Digit1"],
        "timeline.toggle_track_lock": ["Ctrl+Shift+KeyL", "Shift+KeyL"],
        "timeline.toggle_all_tracks_lock": ["Ctrl+Alt+Shift+KeyL"],
        "timeline.toggle_safe_margins": ["Ctrl+Shift+KeyG"],
        "legendas.gerar": ["Alt+Shift+KeyC"],
        "timeline.cycle_aspect_mask": ["Ctrl+Alt+KeyG"],
        "edit.copy_clips": ["Ctrl+KeyC"],
        "edit.cut_clips": ["Ctrl+KeyX"],
        "edit.paste_clips": ["Ctrl+KeyV"],
        "timeline.save_sequence": ["Ctrl+KeyS"],
        "timeline.new_sequence": ["Ctrl+Alt+KeyN"],
        "timeline.close_sequence_tab": ["Ctrl+Alt+KeyW"],
        "timeline.prev_sequence_tab": ["Ctrl+Alt+BracketLeft", "Alt+PageUp"],
        "timeline.next_sequence_tab": ["Ctrl+Alt+BracketRight", "Alt+PageDown"]
    },

    // 4. DaVinci Resolve
    resolve: {
        "playback.play_pause": ["Space"],
        "playback.shuttle_reverse": ["KeyJ"],
        "playback.shuttle_stop": ["KeyK"],
        "playback.shuttle_forward": ["KeyL"],
        "playback.jog_prev_frame": ["KeyK+KeyJ", "ArrowLeft"],
        "playback.jog_next_frame": ["KeyK+KeyL", "ArrowRight"],
        "playback.mark_in": ["KeyI"],
        "playback.mark_out": ["KeyO"],
        "playback.clear_in": ["Alt+KeyI"],
        "playback.clear_out": ["Alt+KeyO"],
        "playback.clear_in_out": ["Alt+KeyX"],
        "playback.mark_clip": ["KeyX"],
        "playback.goto_in": ["Shift+KeyI"],
        "playback.goto_out": ["Shift+KeyO"],
        "playback.play_in_to_out": ["Alt+Slash", "Shift+Space"],
        "playback.toggle_loop": ["Ctrl+Slash", "Ctrl+KeyL"],
        "playback.append_timeline": ["Shift+F12", "KeyE"],
        "playback.step_prev": ["ArrowLeft"],
        "playback.step_next": ["ArrowRight"],
        "playback.shuttle_fast_forward": ["Shift+ArrowRight"],
        "playback.shuttle_fast_reverse": ["Shift+ArrowLeft"],
        "playback.shuttle_slow_forward": ["Ctrl+ArrowRight"],
        "playback.shuttle_slow_reverse": ["Ctrl+ArrowLeft"],
        "playback.prev_edit_point": ["ArrowUp"],
        "playback.next_edit_point": ["ArrowDown"],
        "navigation.goto_timecode": ["Ctrl+KeyG"],

        "tools.select": ["KeyA"],
        "tools.marquee": ["Shift+KeyA"],
        "tools.blade": ["KeyB"],
        "tools.blade_global": ["Shift+KeyB", "Ctrl+Shift+Backslash"],
        "tools.slip": ["Shift+KeyY", "KeyY"],
        "tools.slide": ["KeyU"],
        "tools.rolling": ["KeyN", "KeyT"],
        "tools.rate_stretch": ["KeyR", "Shift+KeyR"],
        "tools.track_forward": ["KeyY"],
        "tools.track_backward": ["Ctrl+KeyY"],
        "tools.snapping": ["Shift+KeyN", "KeyS"],
        "tools.hand": ["KeyH"],
        "tools.zoom": ["KeyZ"],
        "tools.escape": ["Escape"],
        "tools.rotate_media": ["KeyR"],

        "edit.insert": ["F9", "Comma"],
        "edit.overwrite": ["F10", "Period"],
        "edit.toggle_source_audio": ["Ctrl+Alt+KeyA"],
        "edit.match_frame": ["KeyF"],
        "edit.reverse_match_frame": ["Shift+KeyF"],
        "edit.replace_clip": ["Ctrl+Shift+KeyR"],
        "edit.create_subclip": ["Ctrl+KeyU"],
        "edit.freeze_frame": ["Ctrl+Shift+KeyF"],
        "edit.clip_speed": ["Ctrl+KeyR"],
        "edit.fit_to_gap": ["Ctrl+Alt+KeyR", "Cmd+Alt+KeyR"],
        "edit.apply_audio_crossfade": ["Alt+KeyT", "Ctrl+Shift+KeyD"],
        "edit.apply_video_transition": ["Ctrl+KeyT", "Ctrl+KeyD"],
        "timeline.render_in_to_out": ["Enter"],
        "edit.toggle_clip_disable": ["KeyD"],
        "edit.split": ["Ctrl+Backslash"],
        "edit.ripple_trim_head": ["Shift+BracketLeft", "KeyQ"],
        "edit.ripple_trim_tail": ["Shift+BracketRight", "KeyW"],
        "edit.lift_delete": ["Backspace"],
        "edit.ripple_delete": ["Shift+Backspace", "Delete"],
        "edit.lift_in_out": ["Backspace", "Semicolon"],
        "edit.extract_in_out": ["Shift+Backspace", "Quote"],
        "edit.delete_single_stream": ["Alt+Delete", "Alt+Backspace"],
        "edit.unlink_av": ["Ctrl+Alt+KeyL"],
        "edit.nudge_left": ["Alt+ArrowLeft"],
        "edit.nudge_right": ["Alt+ArrowRight"],
        "edit.trim_in_nudge_left": ["Shift+Comma"],
        "edit.trim_in_nudge_right": ["Shift+Period"],
        "edit.trim_out_nudge_left": ["Ctrl+Comma"],
        "edit.trim_out_nudge_right": ["Ctrl+Period"],

        "markers.add_edit": ["KeyM"],
        "markers.next": ["Shift+KeyM"],
        "markers.prev": ["Alt+KeyM"],
        "markers.toggle_crucial": ["Ctrl+Shift+KeyK"],

        "ai.toggle_source_face_overlay": ["Ctrl+Alt+KeyB"],
        "ai.toggle_alternatives": ["KeyT", "KeyA"],
        "ai.accept_ghost": ["Enter", "KeyY"],
        "ai.reject_ghost": ["Delete", "KeyN"],

        "history.undo": ["Ctrl+KeyZ"],
        "history.redo": ["Ctrl+Shift+KeyZ", "Ctrl+KeyY"],
        "workspace.save": ["Ctrl+Shift+KeyS"],

        "timeline.zoom_fit": ["Shift+KeyZ"],
        "timeline.zoom_in": ["Ctrl+Equal", "Ctrl+NumpadAdd", "Cmd+Equal"],
        "timeline.zoom_out": ["Ctrl+Minus", "Ctrl+NumpadSubtract", "Cmd+Minus"],
        "timeline.zoom_reset": ["Shift+Digit1"],
        "timeline.toggle_track_lock": ["Alt+Shift+KeyL", "Shift+KeyL"],
        "timeline.toggle_all_tracks_lock": ["Ctrl+Alt+Shift+KeyL"],
        "timeline.toggle_safe_margins": ["Ctrl+Shift+KeyG"],
        "legendas.gerar": ["Alt+Shift+KeyC"],
        "timeline.cycle_aspect_mask": ["Ctrl+Alt+KeyG"],
        "edit.copy_clips": ["Ctrl+KeyC"],
        "edit.cut_clips": ["Ctrl+KeyX"],
        "edit.paste_clips": ["Ctrl+KeyV"],
        "timeline.save_sequence": ["Ctrl+KeyS"],
        "timeline.new_sequence": ["Ctrl+Alt+KeyN"],
        "timeline.close_sequence_tab": ["Ctrl+Alt+KeyW"],
        "timeline.prev_sequence_tab": ["Ctrl+Alt+BracketLeft", "Alt+PageUp"],
        "timeline.next_sequence_tab": ["Ctrl+Alt+BracketRight", "Alt+PageDown"]
    },

    // 5. Apple Final Cut Pro
    finalcut: {
        "playback.play_pause": ["Space"],
        "playback.shuttle_reverse": ["KeyJ"],
        "playback.shuttle_stop": ["KeyK"],
        "playback.shuttle_forward": ["KeyL"],
        "playback.jog_prev_frame": ["KeyK+KeyJ", "ArrowLeft"],
        "playback.jog_next_frame": ["KeyK+KeyL", "ArrowRight"],
        "playback.mark_in": ["KeyI"],
        "playback.mark_out": ["KeyO"],
        "playback.clear_in": ["Alt+KeyI"],
        "playback.clear_out": ["Alt+KeyO"],
        "playback.clear_in_out": ["Alt+KeyX"],
        "playback.mark_clip": ["KeyX"],
        "playback.goto_in": ["Shift+KeyI"],
        "playback.goto_out": ["Shift+KeyO"],
        "playback.play_in_to_out": ["Alt+Slash", "Shift+Space"],
        "playback.toggle_loop": ["Cmd+KeyL", "Ctrl+KeyL"],
        "playback.append_timeline": ["KeyE"],
        "playback.step_prev": ["ArrowLeft"],
        "playback.step_next": ["ArrowRight"],
        "playback.shuttle_fast_forward": ["Shift+ArrowRight"],
        "playback.shuttle_fast_reverse": ["Shift+ArrowLeft"],
        "playback.shuttle_slow_forward": ["Ctrl+ArrowRight"],
        "playback.shuttle_slow_reverse": ["Ctrl+ArrowLeft"],
        "playback.prev_edit_point": ["ArrowUp", "BracketLeft"],
        "playback.next_edit_point": ["ArrowDown", "BracketRight"],
        "navigation.goto_timecode": ["Ctrl+KeyP", "Ctrl+KeyG"],

        "tools.select": ["KeyA"],
        "tools.marquee": ["Shift+KeyA"],
        "tools.blade": ["KeyB"],
        "tools.blade_global": ["Shift+KeyB", "Cmd+Shift+KeyB", "Ctrl+Shift+KeyB"],
        "tools.slip": ["KeyY"],
        "tools.slide": ["KeyU"],
        "tools.rolling": ["KeyN", "KeyT"],
        "tools.rate_stretch": ["KeyR"],
        "tools.track_forward": ["KeyP"],
        "tools.track_backward": ["Shift+KeyP"],
        "tools.snapping": ["Shift+KeyN", "KeyS"],
        "tools.hand": ["KeyH"],
        "tools.zoom": ["KeyZ"],
        "tools.escape": ["Escape"],
        "tools.rotate_media": ["KeyR"],

        "edit.insert": ["KeyW", "Comma"],
        "edit.overwrite": ["KeyD", "Period"],
        "edit.toggle_source_audio": ["Ctrl+Alt+KeyA"],
        "edit.match_frame": ["Shift+KeyF"],
        "edit.reverse_match_frame": ["Alt+KeyF"],
        "edit.replace_clip": ["Ctrl+Shift+KeyR"],
        "edit.create_subclip": ["Ctrl+KeyU"],
        "edit.freeze_frame": ["Ctrl+Shift+KeyF"],
        "edit.clip_speed": ["Ctrl+KeyR", "Cmd+KeyR"],
        "edit.fit_to_gap": ["Ctrl+Alt+KeyR", "Cmd+Alt+KeyR"],
        "edit.apply_audio_crossfade": ["Alt+Cmd+KeyT", "Ctrl+Shift+KeyD"],
        "edit.apply_video_transition": ["Cmd+KeyT", "Ctrl+KeyD"],
        "timeline.render_in_to_out": ["Enter", "Ctrl+KeyR"],
        "edit.toggle_clip_disable": ["KeyV"],
        "edit.split": ["Cmd+KeyB"],
        "edit.ripple_trim_head": ["Alt+BracketLeft", "KeyQ"],
        "edit.ripple_trim_tail": ["Alt+BracketRight"],
        "edit.lift_delete": ["Delete"],
        "edit.ripple_delete": ["Shift+Delete", "Backspace"],
        "edit.lift_in_out": ["Delete", "Semicolon"],
        "edit.extract_in_out": ["Shift+Delete", "Quote"],
        "edit.delete_single_stream": ["Alt+Delete"],
        "edit.unlink_av": ["Cmd+Shift+KeyS", "Ctrl+Shift+KeyS"],
        "edit.nudge_left": ["Alt+ArrowLeft"],
        "edit.nudge_right": ["Alt+ArrowRight"],
        "edit.trim_in_nudge_left": ["Shift+Comma"],
        "edit.trim_in_nudge_right": ["Shift+Period"],
        "edit.trim_out_nudge_left": ["Alt+Comma"],
        "edit.trim_out_nudge_right": ["Alt+Period"],

        "markers.add_edit": ["KeyM"],
        "markers.next": ["Ctrl+Quote", "Shift+KeyM"],
        "markers.prev": ["Ctrl+Semicolon", "Alt+KeyM"],
        "markers.toggle_crucial": ["Ctrl+Shift+KeyK"],

        "ai.toggle_source_face_overlay": ["Ctrl+Alt+KeyB"],
        "ai.toggle_alternatives": ["KeyY", "KeyA"],
        "ai.accept_ghost": ["Enter", "KeyY"],
        "ai.reject_ghost": ["Delete", "KeyN"],

        "history.undo": ["Ctrl+KeyZ"],
        "history.redo": ["Ctrl+Shift+KeyZ", "Ctrl+KeyY"],
        "workspace.save": ["Ctrl+Shift+KeyS"],

        "timeline.zoom_fit": ["Shift+KeyZ"],
        "timeline.zoom_in": ["Cmd+Equal", "Ctrl+Equal"],
        "timeline.zoom_out": ["Cmd+Minus", "Ctrl+Minus"],
        "timeline.zoom_reset": ["Shift+Digit1"],
        "timeline.toggle_track_lock": ["Shift+KeyL"],
        "timeline.toggle_all_tracks_lock": ["Ctrl+Alt+Shift+KeyL"],
        "timeline.toggle_safe_margins": ["Ctrl+Shift+KeyG"],
        "legendas.gerar": ["Alt+Shift+KeyC"],
        "timeline.cycle_aspect_mask": ["Ctrl+Alt+KeyG"],
        "edit.copy_clips": ["Ctrl+KeyC"],
        "edit.cut_clips": ["Ctrl+KeyX"],
        "edit.paste_clips": ["Ctrl+KeyV"],
        "timeline.save_sequence": ["Ctrl+KeyS"],
        "timeline.new_sequence": ["Ctrl+Alt+KeyN"],
        "timeline.close_sequence_tab": ["Ctrl+Alt+KeyW"],
        "timeline.prev_sequence_tab": ["Ctrl+Alt+BracketLeft", "Alt+PageUp"],
        "timeline.next_sequence_tab": ["Ctrl+Alt+BracketRight", "Alt+PageDown"]
    }
};

const STORAGE_KEY_PRESET = "capiau_active_keymap_preset";
const STORAGE_KEY_CUSTOM = "capiau_custom_keymap";

class KeymapService {
    constructor() {
        this.activePreset = localStorage.getItem(STORAGE_KEY_PRESET) || "capiau";
        if (!KEYMAP_PRESETS[this.activePreset] && this.activePreset !== "custom") {
            this.activePreset = "capiau";
        }
        this.customBindings = this.loadCustomBindings();
        this.activeBindings = {};
        this.recalculateActiveBindings();
    }

    loadCustomBindings() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY_CUSTOM);
            if (raw) {
                const parsed = JSON.parse(raw);
                return typeof parsed === "object" && parsed !== null ? parsed : {};
            }
        } catch (e) {
            console.warn("[KeymapService] Falha ao carregar customBindings:", e);
        }
        return {};
    }

    saveCustomBindings() {
        try {
            localStorage.setItem(STORAGE_KEY_CUSTOM, JSON.stringify(this.customBindings));
        } catch (e) {
            console.error("[KeymapService] Falha ao salvar customBindings:", e);
        }
    }

    saveActivePreset() {
        try {
            localStorage.setItem(STORAGE_KEY_PRESET, this.activePreset);
        } catch (e) {
            console.error("[KeymapService] Falha ao salvar activePreset:", e);
        }
    }

    recalculateActiveBindings() {
        const base = KEYMAP_PRESETS[this.activePreset] || KEYMAP_PRESETS.capiau;
        this.activeBindings = {};

        // Inicializa com a base do perfil
        COMMANDS_CATALOG.forEach(cmd => {
            const defaultCombos = base[cmd.id] || KEYMAP_PRESETS.capiau[cmd.id] || [];
            this.activeBindings[cmd.id] = Array.isArray(defaultCombos) ? [...defaultCombos] : [defaultCombos];
        });

        // Se estiver em modo custom, aplica os overrides
        if (this.activePreset === "custom") {
            Object.keys(this.customBindings).forEach(cmdId => {
                if (this.customBindings[cmdId]) {
                    this.activeBindings[cmdId] = Array.isArray(this.customBindings[cmdId])
                        ? [...this.customBindings[cmdId]]
                        : [this.customBindings[cmdId]];
                }
            });
        }
    }

    getActivePreset() {
        return this.activePreset;
    }

    setPreset(presetId) {
        if (!KEYMAP_PRESETS[presetId] && presetId !== "custom") {
            console.warn(`[KeymapService] Preset inválido: ${presetId}`);
            return false;
        }
        this.activePreset = presetId;
        this.saveActivePreset();
        this.recalculateActiveBindings();
        STATE.emit("keymapChanged", { preset: this.activePreset, bindings: this.activeBindings });
        return true;
    }

    getBindingsForCommand(commandId) {
        return this.activeBindings[commandId] || [];
    }

    getCommand(commandId) {
        return COMMANDS_CATALOG.find(c => c.id === commandId) || null;
    }

    getCategory(categoryId) {
        return COMMAND_CATEGORIES[categoryId] || null;
    }

    getReverseBindingMap() {
        const reverseMap = {};
        Object.entries(this.activeBindings).forEach(([cmdId, combos]) => {
            const cmd = this.getCommand(cmdId);
            if (!cmd) return;
            combos.forEach(combo => {
                reverseMap[combo] = cmd;
            });
        });
        return reverseMap;
    }

    setCustomBinding(commandId, keyCombos) {
        const combosArray = Array.isArray(keyCombos) ? keyCombos : [keyCombos];
        this.customBindings[commandId] = combosArray;
        this.activePreset = "custom";
        this.saveCustomBindings();
        this.saveActivePreset();
        this.recalculateActiveBindings();
        STATE.emit("keymapChanged", { preset: "custom", bindings: this.activeBindings });
    }

    resetCommandToPreset(commandId) {
        if (this.customBindings[commandId]) {
            delete this.customBindings[commandId];
            this.saveCustomBindings();
            this.recalculateActiveBindings();
            STATE.emit("keymapChanged", { preset: this.activePreset, bindings: this.activeBindings });
        }
    }

    resetAllToDefault() {
        this.customBindings = {};
        this.activePreset = "capiau";
        this.saveCustomBindings();
        this.saveActivePreset();
        this.recalculateActiveBindings();
        STATE.emit("keymapChanged", { preset: "capiau", bindings: this.activeBindings });
    }

    // ── MOTOR DE MATCHING ───────────────────────────────────────────────────

    /**
     * Normaliza um KeyboardEvent em uma string de combinação de teclas (ex: "Ctrl+Shift+KeyZ", "Space", "KeyK+KeyJ").
     */
    serializeEvent(e, isComboHolding = false, comboPrefixKey = null) {
        const parts = [];
        if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
        if (e.shiftKey) parts.push("Shift");
        if (e.altKey) parts.push("Alt");

        let code = e.code || e.key;

        // Trata combos como K+J ou K+L
        if (isComboHolding && comboPrefixKey) {
            return `${comboPrefixKey}+${code}`;
        }

        // Mapeamentos comuns de code
        if (parts.length > 0) {
            parts.push(code);
            return parts.join("+");
        }
        return code;
    }

    /**
     * Compara se o evento disparado corresponde a algum dos atalhos cadastrados para o commandId.
     */
    matches(e, commandId, options = {}) {
        if (!e) return false;
        const bindings = this.activeBindings[commandId];
        if (!bindings || bindings.length === 0) return false;

        const { isHoldingKey = null } = options;

        const eventCtrl = !!(e.ctrlKey || e.metaKey);
        const eventShift = !!e.shiftKey;
        const eventAlt = !!e.altKey;
        const eventCode = e.code;
        const eventKey = e.key;

        for (const binding of bindings) {
            if (!binding) continue;

            // Se for um combo de 2 teclas normais (ex: "KeyK+KeyJ")
            if (binding.includes("+") && !binding.includes("Ctrl") && !binding.includes("Shift") && !binding.includes("Alt") && !binding.includes("Cmd")) {
                const [lead, follow] = binding.split("+");
                if (isHoldingKey === lead && (eventCode === follow || eventKey.toLowerCase() === follow.toLowerCase().replace("key", ""))) {
                    return true;
                }
                continue;
            }

            const parts = binding.split("+");
            const wantCtrl = parts.includes("Ctrl") || parts.includes("Cmd");
            const wantShift = parts.includes("Shift");
            const wantAlt = parts.includes("Alt");
            const targetKey = parts[parts.length - 1];

            // Verifica modificadores
            if (wantCtrl !== eventCtrl) continue;
            if (wantShift !== eventShift) continue;
            if (wantAlt !== eventAlt) continue;

            // Verifica tecla principal por code ou por key
            if (eventCode === targetKey || eventKey === targetKey) {
                return true;
            }

            // Normalização de letras (ex: targetKey="KeyA" ou "KeyZ" vs eventCode="KeyA", e.key="a" ou "A")
            if (targetKey.startsWith("Key") && eventCode === targetKey) {
                return true;
            }
            if (targetKey.startsWith("Key") && eventKey && eventKey.toLowerCase() === targetKey.substring(3).toLowerCase()) {
                return true;
            }

            // Normalização de setas e especiais
            if (targetKey === "ArrowLeft" && (eventCode === "ArrowLeft" || eventKey === "ArrowLeft")) return true;
            if (targetKey === "ArrowRight" && (eventCode === "ArrowRight" || eventKey === "ArrowRight")) return true;
            if (targetKey === "ArrowUp" && (eventCode === "ArrowUp" || eventKey === "ArrowUp")) return true;
            if (targetKey === "ArrowDown" && (eventCode === "ArrowDown" || eventKey === "ArrowDown")) return true;
            if (targetKey === "Space" && (eventCode === "Space" || eventKey === " " || eventKey === "Spacebar")) return true;
            if (targetKey === "Escape" && (eventCode === "Escape" || eventKey === "Escape" || eventKey === "Esc")) return true;
            if (targetKey === "Enter" && (eventCode === "Enter" || eventKey === "Enter")) return true;
            if (targetKey === "Delete" && (eventCode === "Delete" || eventKey === "Delete")) return true;
            if (targetKey === "Backspace" && (eventCode === "Backspace" || eventKey === "Backspace")) return true;
            if (targetKey === "BracketLeft" && (eventCode === "BracketLeft" || eventKey === "[")) return true;
            if (targetKey === "BracketRight" && (eventCode === "BracketRight" || eventKey === "]")) return true;
            if (targetKey === "Comma" && (eventCode === "Comma" || eventKey === ",")) return true;
            if (targetKey === "Period" && (eventCode === "Period" || eventKey === ".")) return true;
            if (targetKey === "F10" && (eventCode === "F10" || eventKey === "F10")) return true;
            if (targetKey === "F12" && (eventCode === "F12" || eventKey === "F12")) return true;
            if (targetKey === "F9" && (eventCode === "F9" || eventKey === "F9")) return true;
            if (targetKey === "NumpadMultiply" && (eventCode === "NumpadMultiply" || eventKey === "*")) return true;
            if (targetKey === "Backslash" && (eventCode === "Backslash" || eventKey === "\\" || eventKey === "|")) return true;
            if ((targetKey === "Equal" || targetKey === "Plus") && (eventCode === "Equal" || eventCode === "NumpadAdd" || eventKey === "=" || eventKey === "+")) return true;
            if ((targetKey === "Minus" || targetKey === "Underscore") && (eventCode === "Minus" || eventCode === "NumpadSubtract" || eventKey === "-" || eventKey === "_")) return true;

            // Normalização de Numpad e Digit
            if (targetKey.startsWith("Numpad") && eventCode === targetKey) return true;
            if (targetKey.startsWith("Digit") && (eventCode === targetKey || eventKey === targetKey.substring(5))) return true;
        }

        return false;
    }

    // ── FORMATAÇÃO HUMANA DE ATALHOS ────────────────────────────────────────

    /**
     * Converte um código técnico em formato amigável para exibição em badges (ex: "KeyZ" -> "Z", "BracketLeft" -> "[").
     */
    formatKeySingle(key) {
        if (!key) return "";
        if (key.startsWith("Key")) return key.substring(3).toUpperCase();
        if (key.startsWith("Digit")) return key.substring(5);
        if (key.startsWith("Numpad")) {
            if (key === "NumpadDecimal") return "Num .";
            if (key === "NumpadAdd") return "Num +";
            if (key === "NumpadSubtract") return "Num -";
            if (key === "NumpadMultiply") return "Num *";
            if (key === "NumpadDivide") return "Num /";
            if (key === "NumpadEnter") return "Num Enter";
            return "Num " + key.substring(6);
        }
        if (key === "ArrowLeft") return "←";
        if (key === "ArrowRight") return "→";
        if (key === "ArrowUp") return "↑";
        if (key === "ArrowDown") return "↓";
        if (key === "Space") return "Espaço";
        if (key === "Escape") return "Esc";
        if (key === "Delete") return "Del";
        if (key === "Backspace") return "Backspace";
        if (key === "BracketLeft") return "[";
        if (key === "BracketRight") return "]";
        if (key === "Comma") return ",";
        if (key === "Period") return ".";
        if (key === "Backslash") return "\\";
        if (key === "Equal" || key === "Plus") return "+ / =";
        if (key === "Minus" || key === "Underscore") return "-";
        return key;
    }

    formatCombo(combo) {
        if (!combo) return "";
        const parts = combo.split("+");
        return parts.map(p => this.formatKeySingle(p)).join(" + ");
    }

    /**
     * Texto do(s) atalho(s) de um comando no perfil ativo ("Shift + N", "E ou Z").
     * @param {string} commandId
     * @param {number} [max=Infinity] - Quantos atalhos mostrar, no máximo (dicas curtas usam 2).
     */
    getShortcutDisplay(commandId, max = Infinity) {
        const bindings = (this.activeBindings[commandId] || []).slice(0, max);
        if (bindings.length === 0) return "Nenhum";
        return bindings.map(b => this.formatCombo(b)).join(" ou ");
    }

    getShortcutBadgesHTML(commandId) {
        const bindings = this.activeBindings[commandId] || [];
        if (bindings.length === 0) {
            return `<span style="color: var(--text-muted); font-size: var(--fs-11); font-style: italic;">Nenhum</span>`;
        }
        return bindings.map(b => {
            const formatted = this.formatCombo(b);
            return `<kbd class="keymap-badge" style="background: rgba(255,255,255,0.08); border: 1px solid var(--t-line-strong, rgba(255,255,255,0.15)); padding: var(--sp-2) var(--sp-6); border-radius: 4px; font-family: monospace; font-size: var(--fs-11); color: #fff; display: inline-block;">${formatted}</kbd>`;
        }).join(" <span style='color:var(--text-muted); font-size:var(--fs-10);'>/</span> ");
    }

    // ── CONFLITOS ───────────────────────────────────────────────────────────

    findConflicts(targetCombo, currentCommandId = null) {
        const conflicts = [];
        const normalizedTarget = this.formatCombo(targetCombo);

        Object.keys(this.activeBindings).forEach(cmdId => {
            if (cmdId === currentCommandId) return;
            const combos = this.activeBindings[cmdId] || [];
            combos.forEach(c => {
                if (this.formatCombo(c) === normalizedTarget) {
                    const meta = COMMANDS_CATALOG.find(x => x.id === cmdId);
                    if (meta) {
                        conflicts.push(meta);
                    }
                }
            });
        });
        return conflicts;
    }

    // ── EXPORTAÇÃO / IMPORTAÇÃO ─────────────────────────────────────────────

    exportJSON() {
        const payload = {
            version: "1.0",
            timestamp: new Date().toISOString(),
            preset: this.activePreset,
            customBindings: this.customBindings
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `capiau-keymap-${this.activePreset}-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    importJSON(jsonString) {
        try {
            const parsed = typeof jsonString === "string" ? JSON.parse(jsonString) : jsonString;
            if (!parsed || typeof parsed !== "object") throw new Error("JSON inválido");

            const customData = parsed.customBindings || parsed.customKeymap;
            if (customData && typeof customData === "object") {
                this.customBindings = { ...customData };
            }
            const presetVal = parsed.preset || parsed.activePreset;
            if (presetVal && (KEYMAP_PRESETS[presetVal] || presetVal === "custom")) {
                this.activePreset = presetVal;
            } else {
                this.activePreset = "custom";
            }
            this.saveCustomBindings();
            this.saveActivePreset();
            this.recalculateActiveBindings();
            STATE.emit("keymapChanged", { preset: this.activePreset, bindings: this.activeBindings });
            return { success: true };
        } catch (e) {
            console.error("[KeymapService] Erro ao importar keymap JSON:", e);
            return { success: false, error: e.message };
        }
    }
}

export const KEYMAP_SERVICE = new KeymapService();
if (typeof window !== "undefined") {
    window.KEYMAP_SERVICE = KEYMAP_SERVICE;
}
